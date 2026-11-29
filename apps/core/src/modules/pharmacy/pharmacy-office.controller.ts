import { Body, Controller, Get, Inject, Param, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { SodViolationError } from "../../kernel/auth/sod";
import { httpError, idSchema, parsed, toHttp } from "./pharmacy-http";
import {
  debitNoteDocument, officeBillDraft, officeDraftReturns, officePay, officeRecall, officeReturnFromRecall, officeReturns, officeToday,
  purchaseOrderDocument, writeOffManifestDocument,
} from "./office";
import { officeNeeds } from "./office-needs";
import { expiryActionList, moveExpiryBatch, runExpiryActionsNow } from "./expiry-actions";
import type { ExpiryActionList, ExpiryRunResult } from "./expiry-actions";
import { draftPurchaseOrders, orderFromRates, planPurchaseDrafts, vendorRateSheet } from "./purchase-drafts";
import { officeExecuteMerge, officeGetMerge, officeItems, officeMergePreview, officeRaiseMerge } from "./item-merge";
import type { OfficeItems } from "./item-merge";
import { approveNewItems, correctNewItem, newItemsQueue, rejectNewItem, useExistingItem } from "./item-approval";
import type { NewItemCorrection, NewItemRow } from "./item-approval";
import { catalogueQuality } from "./catalogue-quality";
import type { CatalogueQuality } from "./catalogue-quality";
import type { OfficeNeeds } from "./office-needs";
import type { ItemMergeView, MergePreview } from "../materials";
import type { OfficePay, OfficeRecall, OfficeReturns, OfficeToday } from "./office";
import type { BillDraft } from "../materials";
import type { PurchasePlan, RateSheetLine } from "./purchase-drafts";
import type { DraftReturnsResult, PoView, ReturnView } from "../materials";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { RenderedDocument } from "../../kernel/printing/render";

/**
 * PARITY P2 — `/pharmacy/office`'s routes. The office FEDERATES: the order lifecycle itself is
 * `materials.controller.ts`'s (`/materials/purchase-orders/*`); these are the office's own reads, the
 * agent's plan and the person's "make the drafts", and the order's printable page.
 *
 * Guarded on `materials.po.raise`, the grant of the people who buy (materials_head, the pharmacist);
 * the paper on `materials.stock.read`, the grant that reads an order.
 */
const assignBody = z.object({
  assign: z.array(z.object({ itemId: idSchema, vendorId: idSchema, ratePaise: z.number().int().nonnegative().optional() })).max(200).optional(),
});

const draftReturnsBody = z.object({ vendorIds: z.array(idSchema).max(200).optional() });
const moveExpiryBody = z.object({ storeResourceId: idSchema, batchId: idSchema });

const mergePairQuery = z.object({ survivorItemId: idSchema, mergedItemId: idSchema });
// #1069 — the new-item queue's acts and the data-quality counts.
const approveBody = z.object({ itemIds: z.array(idSchema).min(1).max(200) });
const correctBody = z.object({
  name: z.string().trim().min(2).max(200).optional(), medicineId: idSchema.optional(),
  pack: z.object({ uom: z.string().trim().min(1).max(40), multiplier: z.number().int().min(2).max(1000) }).optional(),
  mrpPerPackPaise: z.number().int().min(1).max(100_000_000).optional(), gstRateBps: z.number().int().min(0).max(2800).optional(),
  hsnCode: z.string().trim().regex(/^\d{4,8}$/).optional(), schedule: z.enum(["H", "H1", "X", "OTC"]).optional(),
});
const rejectBody = z.object({ reason: z.string().trim().min(3).max(500) });
const useExistingBody = z.object({ existingItemId: idSchema });
const qualityQuery = z.object({ storeId: idSchema.optional() });
const raiseMergeBody = mergePairQuery.extend({ reason: z.string().trim().min(3).max(500), source: z.enum(["agent", "manual"]).optional() });

function officeHttp(e: unknown): never {
  if (e instanceof SodViolationError) throw httpError(403, e.message, "sod_violation", { pairKey: e.pairKey });
  toHttp(e);
}

@Controller("pharmacy/office")
export class PharmacyOfficeController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * GAP-CLOSURE B2 — the office's one "needs you today" list. AUTHENTICATED-ONLY, deliberately: each
   * side inside is read only under the grant its own route above asks (`office-needs.ts`), so a person
   * sees exactly the sides they hold and somebody with none gets an empty list — never a 403 that would
   * hide the sides they do hold.
   */
  @Get("needs")
  async needs(@CurrentActor() actor: Actor): Promise<OfficeNeeds> {
    try {
      return await officeNeeds(this.db, actor, new Date());
    } catch (e) { officeHttp(e); }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Get("today")
  async today(@CurrentActor() actor: Actor): Promise<OfficeToday> {
    try {
      return await officeToday(this.db, actor, new Date());
    } catch (e) { officeHttp(e); }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Get("plan")
  async plan(): Promise<PurchasePlan> {
    try {
      return await planPurchaseDrafts(this.db, new Date());
    } catch (e) { officeHttp(e); }
  }

  /** The person's press of "make the drafts": DRAFT orders only, one per vendor. */
  @RequirePermission("materials.po.raise", "hospital")
  @Post("draft-orders")
  async draft(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ drafts: PoView[] }> {
    const b = parsed(assignBody, body ?? {});
    try {
      return { drafts: await draftPurchaseOrders(this.db, actor, new Date(), b.assign ?? []) };
    } catch (e) { officeHttp(e); }
  }

  /** Owner 2026-10-04 — a vendor's contracted rates, as the office orders from them. */
  @RequirePermission("materials.po.raise", "hospital")
  @Get("vendor-rates/:vendorId")
  async rateSheet(@CurrentActor() actor: Actor, @Param("vendorId") vendorId: string): Promise<{ lines: RateSheetLine[] }> {
    try {
      return { lines: await vendorRateSheet(this.db, actor, vendorId) };
    } catch (e) { officeHttp(e); }
  }

  /** Owner 2026-10-04 — a DRAFT order at a vendor's contracted rates; the server prices every line. */
  @RequirePermission("materials.po.raise", "hospital")
  @Post("order-from-rates")
  async fromRates(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ order: PoView }> {
    const b = parsed(z.object({
      vendorId: idSchema,
      lines: z.array(z.object({ itemId: idSchema, qtyPacks: z.number().int().min(1).max(1_000_000), freePacks: z.number().int().min(0).max(1_000_000).optional() })).min(1).max(200),
    }), body);
    try {
      return { order: await orderFromRates(this.db, actor, b.vendorId, b.lines) };
    } catch (e) { officeHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("purchase-orders/:id/document")
  async document(@CurrentActor() actor: Actor, @Param("id") poId: string): Promise<RenderedDocument> {
    try {
      return await purchaseOrderDocument(this.db, actor, poId);
    } catch (e) { officeHttp(e); }
  }

  /** PARITY P3 — the pay side of the office: bills to match, held, due, overdue, runs, the agent's plan. */
  @RequirePermission("materials.bills.manage", "hospital")
  @Get("pay")
  async pay(@CurrentActor() actor: Actor): Promise<OfficePay> {
    try {
      return await officePay(this.db, actor, new Date());
    } catch (e) { officeHttp(e); }
  }

  // ═══ PARITY P4 — the returns side: expiry, returns to the supplier, write-offs, recalls ═══

  /** Expiring 30 / 60 / 90, the agent's return plan, returns in flight, write-offs, open recalls. */
  @RequirePermission("materials.returns.manage", "hospital")
  @Get("returns")
  async returns(@CurrentActor() actor: Actor): Promise<OfficeReturns> {
    try {
      return await officeReturns(this.db, actor, new Date());
    } catch (e) { officeHttp(e); }
  }

  /**
   * The person's press of "make the drafts": at most one open agent draft per vendor (the ones ticked, or all), added
   * to when it exists (#1074). `drafts` as before; `extended` names the open drafts added to, `skipped` the vendors
   * whose open draft no longer fits the stock.
   */
  @RequirePermission("materials.returns.manage", "hospital")
  @Post("returns/draft")
  async draftReturns(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<DraftReturnsResult> {
    const b = parsed(draftReturnsBody, body ?? {});
    try {
      return await officeDraftReturns(this.db, actor, new Date(), b.vendorIds);
    } catch (e) { officeHttp(e); }
  }

  /** Our debit note (a return note before dispatch), A4 for the browser to print. */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("returns/:id/debit-note")
  async debitNote(@CurrentActor() actor: Actor, @Param("id") returnId: string): Promise<RenderedDocument> {
    try {
      return await debitNoteDocument(this.db, actor, returnId);
    } catch (e) { officeHttp(e); }
  }

  /** The BMW destruction manifest (a condemnation list before it is posted), A4. */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("write-offs/:id/manifest")
  async manifest(@CurrentActor() actor: Actor, @Param("id") writeOffId: string): Promise<RenderedDocument> {
    try {
      return await writeOffManifestDocument(this.db, actor, writeOffId);
    } catch (e) { officeHttp(e); }
  }

  /** A recall with its read-only callback list — names and phone numbers, logged as a PHI read. */
  @RequirePermission("materials.recall.manage", "hospital")
  @Get("recalls/:id")
  async recall(@CurrentActor() actor: Actor, @Param("id") recallId: string): Promise<OfficeRecall> {
    try {
      return await officeRecall(this.db, actor, recallId);
    } catch (e) { officeHttp(e); }
  }

  /** One tap: the recalled batch into a draft return to its supplier. */
  @RequirePermission("materials.returns.manage", "hospital")
  @Post("recalls/:id/return")
  async recallReturn(@CurrentActor() actor: Actor, @Param("id") recallId: string): Promise<{ return: ReturnView }> {
    try {
      return { return: await officeReturnFromRecall(this.db, actor, recallId) };
    } catch (e) { officeHttp(e); }
  }

  // ═══ #1063 — the weekly expiry action list: return, move, at risk, write off ═══

  /** The list, computed on read: four groups and NDPS apart, with the run's last, next and batches checked. */
  @RequirePermission("materials.returns.manage", "hospital")
  @Get("expiry-actions")
  async expiryActions(@CurrentActor() actor: Actor): Promise<ExpiryActionList> {
    try {
      return await expiryActionList(this.db, actor, new Date());
    } catch (e) { officeHttp(e); }
  }

  /** Run now: the Return group into one open agent draft per supplier (never approved or dispatched); the list as it now stands. */
  @RequirePermission("materials.returns.manage", "hospital")
  @Post("expiry-actions/run")
  async expiryRun(@CurrentActor() actor: Actor): Promise<{ run: ExpiryRunResult; list: ExpiryActionList }> {
    try {
      return await runExpiryActionsNow(this.db, actor, new Date());
    } catch (e) { officeHttp(e); }
  }

  /** A person's tap on Move: the batch to the other counter through the transfer writer, on the transfer's own right. */
  @RequirePermission("materials.stock.issue", "hospital")
  @Post("expiry-actions/move")
  async expiryMove(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ transferId: string; qtyBase: number; toStoreResourceId: string }> {
    const b = parsed(moveExpiryBody, body ?? {});
    try {
      return await moveExpiryBatch(this.db, actor, b, new Date());
    } catch (e) { officeHttp(e); }
  }

  // ═══ PHARMACY P6 (hygiene) — item merge: the duplicates the agent found, the sheet, the act ═══

  /** The items side: the agent's possible duplicates and the merges in flight. */
  @RequirePermission("materials.items.merge", "hospital")
  @Get("items")
  async items(@CurrentActor() actor: Actor): Promise<OfficeItems> {
    try {
      return await officeItems(this.db, actor);
    } catch (e) { officeHttp(e); }
  }

  // ═══ #1069 — catalogue hygiene: the new items waiting for approval, and what the item master is missing ═══

  /** The queue at the top of the items view: every new item waiting, oldest first, with its stock waiting and what it lacks. */
  @RequirePermission("pharmacy.items.approve", "hospital")
  @Get("new-items")
  async newItems(@CurrentActor() actor: Actor): Promise<{ rows: NewItemRow[] }> {
    try {
      return await newItemsQueue(this.db, actor, new Date());
    } catch (e) { officeHttp(e); }
  }

  /** Approve one or several green items, all or nothing; never one the reader asked for. */
  @RequirePermission("pharmacy.items.approve", "hospital")
  @Post("new-items/approve")
  async approveItems(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ approved: string[] }> {
    const b = parsed(approveBody, body);
    try {
      return await approveNewItems(this.db, actor, b.itemIds, new Date());
    } catch (e) { officeHttp(e); }
  }

  /** Put a pending item right before approving it: name, medicine, pack, MRP, slab, HSN, schedule. */
  @RequirePermission("pharmacy.items.approve", "hospital")
  @Post("new-items/:id/correct")
  async correctItem(@CurrentActor() actor: Actor, @Param("id") itemId: string, @Body() body: unknown): Promise<{ row: NewItemRow | null }> {
    const b = parsed(correctBody, body);
    const patch: NewItemCorrection = {
      ...(b.name === undefined ? {} : { name: b.name }), ...(b.medicineId === undefined ? {} : { medicineId: b.medicineId }),
      ...(b.pack === undefined ? {} : { pack: b.pack }), ...(b.mrpPerPackPaise === undefined ? {} : { mrpPerPackPaise: b.mrpPerPackPaise }),
      ...(b.gstRateBps === undefined ? {} : { gstRateBps: b.gstRateBps }), ...(b.hsnCode === undefined ? {} : { hsnCode: b.hsnCode }),
      ...(b.schedule === undefined ? {} : { schedule: b.schedule }),
    };
    try {
      return { row: await correctNewItem(this.db, actor, itemId, patch, new Date()) };
    } catch (e) { officeHttp(e); }
  }

  /** Turn a new item away, with the reason — only while nothing of it is received. */
  @RequirePermission("pharmacy.items.approve", "hospital")
  @Post("new-items/:id/reject")
  async rejectItem(@CurrentActor() actor: Actor, @Param("id") itemId: string, @Body() body: unknown): Promise<{ itemId: string }> {
    const b = parsed(rejectBody, body);
    try {
      return await rejectNewItem(this.db, actor, itemId, b.reason, new Date());
    } catch (e) { officeHttp(e); }
  }

  /** "This is that item": retired in favour of an existing one when nothing is received; else the merge sheet. */
  @RequirePermission("pharmacy.items.approve", "hospital")
  @Post("new-items/:id/use-existing")
  async useExisting(@CurrentActor() actor: Actor, @Param("id") itemId: string, @Body() body: unknown): Promise<{ itemId: string; existingItemId: string }> {
    const b = parsed(useExistingBody, body);
    try {
      return await useExistingItem(this.db, actor, itemId, b.existingItemId, new Date());
    } catch (e) { officeHttp(e); }
  }

  /** The data-quality chips at a store (the OPD counter's by default) and the rows behind each. */
  @RequirePermission("pharmacy.items.approve", "hospital")
  @Get("item-quality")
  async itemQuality(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<CatalogueQuality> {
    const q = parsed(qualityQuery, query);
    try {
      return await catalogueQuality(this.db, actor, q.storeId === undefined ? {} : { storeId: q.storeId }, new Date());
    } catch (e) { officeHttp(e); }
  }

  /** The merge sheet: A and B side by side, what would move and what stays, and every reason it cannot go ahead now. */
  @RequirePermission("materials.items.merge", "hospital")
  @Get("item-merges/preview")
  async mergePreview(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<MergePreview> {
    const q = parsed(mergePairQuery, query);
    try {
      return await officeMergePreview(this.db, actor, q.survivorItemId, q.mergedItemId);
    } catch (e) { officeHttp(e); }
  }

  /** "Merge B into A", with the reason: every rule asked, the approval filed with the medical superintendent. */
  @RequirePermission("materials.items.merge", "hospital")
  @Post("item-merges")
  async raiseMerge(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ merge: ItemMergeView }> {
    const b = parsed(raiseMergeBody, body);
    try {
      return { merge: await officeRaiseMerge(this.db, actor, b) };
    } catch (e) { officeHttp(e); }
  }

  @RequirePermission("materials.items.merge", "hospital")
  @Get("item-merges/:id")
  async getMerge(@CurrentActor() actor: Actor, @Param("id") mergeId: string): Promise<{ merge: ItemMergeView }> {
    try {
      return { merge: await officeGetMerge(this.db, actor, mergeId) };
    } catch (e) { officeHttp(e); }
  }

  /** The act, once approved: one transaction, everything asked again. Not undone. */
  @RequirePermission("materials.items.merge", "hospital")
  @Post("item-merges/:id/merge")
  async executeMerge(@CurrentActor() actor: Actor, @Param("id") mergeId: string): Promise<{ merge: ItemMergeView }> {
    try {
      return { merge: await officeExecuteMerge(this.db, actor, mergeId) };
    } catch (e) { officeHttp(e); }
  }

  /** PARITY P3 — the agent's prefill of a bill from a posted GRN (IGST when the vendor is out of state). */
  @RequirePermission("materials.bills.manage", "hospital")
  @Get("bill-draft/:grnId")
  async billDraft(@CurrentActor() actor: Actor, @Param("grnId") grnId: string): Promise<BillDraft> {
    try {
      return await officeBillDraft(this.db, actor, grnId);
    } catch (e) { officeHttp(e); }
  }
}
