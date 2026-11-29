import {
  BadRequestException, Body, Controller, Get, HttpException, Inject, Param, Patch, Post, Put, Query,
} from "@nestjs/common";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { withTx } from "../../kernel/db/client";
import { ApprovalError } from "../../kernel/approvals/types";
import { SodViolationError } from "../../kernel/auth/sod";
import { WorkflowError } from "../../kernel/workflow/instances";
import { ResourceError, resourceHttpStatus } from "../../kernel/resources/errors";
import { MaterialsError, materialsHttpStatus } from "./errors";
import {
  addBarcode, addItemUom, getItem, listItems, registerItem, replaceItemUom, resolveBarcode, setPriceRegulation,
  updateItem,
} from "./items";
import { medicinesByIds } from "../formulary";
import {
  activateVendor, addVendorDocument, applyBankChange, blacklistVendor, getBankChange, getVendor,
  listBankChanges, listVendorDocuments, listVendors, registerVendor, reinstateVendor,
  requestBankChange, suspendVendor, updateVendor,
} from "./vendors";
import { createStore, listStores } from "./stores";
import { endVendorRate, setVendorRates, vendorRates } from "./vendor-rates";
import { PRICE_REASON_CODES } from "./price-check";
import { RATE_CLAIM_DROP_REASONS, RATE_CLAIM_STATUSES, dropRateClaim, getRateClaim, listRateClaims, sendRateClaim } from "./rate-claims";
import type { RateClaimSummary, RateClaimView } from "./rate-claims";
import type { VendorRateResult, VendorRateView } from "./vendor-rates";
import { loadMaterialsSettings, updateMaterialsSettings } from "./settings";
import type { MaterialsSettings } from "./settings";
import { balances, movementsFor } from "./ledger";
import { ledgerItems, stockLedgerView } from "./stock-ledger-view";
import type { StockLedgerView } from "./stock-ledger-view";
import { closeRecall, getRecall, listRecalls, raiseRecall, recallableBatches } from "./recalls";
import type { RecallSummary, RecallView } from "./recalls";
import {
  STANDALONE_CREDIT_KINDS, approveSupplierReturn, cancelStandaloneCredit, cancelSupplierReturn, cancelVendorCredit, closeSupplierReturn,
  createSupplierReturn, dispatchSupplierReturn, expiryReport, getSupplierReturn, listStandaloneCredits, listSupplierReturns,
  planSupplierReturns, recordStandaloneCredit, recordVendorCredit, returnableStock, returnableVendors, updateSupplierReturn,
} from "./supplier-returns";
import type {
  ExpiryReport, ReturnPlan, ReturnSummary, ReturnView, ReturnableBatch, ReturnableVendor, StandaloneCreditView,
} from "./supplier-returns";
import { getWriteOff, listWriteOffs, postWriteOff, raiseWriteOff } from "./write-offs";
import type { WriteOffSummary, WriteOffView } from "./write-offs";
import {
  cancelGrn, captureGrn, getGrn, grnWorklist, mrpRevisionView, nearExpiryAcceptanceView, postGrn, requestMrpRevisionApproval,
  requestNearExpiryAcceptance, runGateQc,
} from "./grn";
import { getTransfer, issueStock, listDiscrepancies, listTransfers, receiveStock, refuseStoresPlacesOnMaterialsRoute, transferWorklist } from "./transfers";
import type { TransferView } from "./transfers";
import { consumptionsFor } from "./consumption";
import {
  assertNotPoApprover, cancelPurchaseOrder, createPurchaseOrder, decidePurchaseOrder, getPurchaseOrder,
  listPurchaseOrders, purchaseOrderOfGrn, purchasableVendors, receivableLines, sendPurchaseOrder, setStockLevel,
  submitPurchaseOrder, updatePurchaseOrder,
} from "./purchase-orders";
import type { PoSummary, PoView } from "./purchase-orders";
import {
  acceptBillDifference, acceptSupplierBill, cancelSupplierBill, createSupplierBill, getSupplierBill, listSupplierBills, matchSupplierBill,
  payables, supplierLedger, unbilledGrns, updateSupplierBill,
} from "./supplier-bills";
import type { BillStatus, BillSummary, BillView, Payables, SupplierLedger, UnbilledGrn } from "./supplier-bills";
import {
  PAYMENT_MODES, assertNotRunAuthoriser, cancelPaymentRun, createPaymentRun, decidePaymentRun, draftPaymentRun, getPaymentRun,
  listPaymentRuns, planPaymentRun, recordVendorPayment, submitPaymentRun, updatePaymentRun,
} from "./payments";
import type { PaymentPlan, RunStatus, RunSummary, RunView } from "./payments";
import { expiringBatches } from "./expiry";
import { cancelCount, closeCount, countSheet, getCount, listCounts, myCounts, scheduleCount, submitCount } from "./counts";
import { ADJUSTMENT_REASONS, listAdjustments, postAdjustments, requestCountAdjustment } from "./adjustments";
import type { AdjustmentView } from "./adjustments";
import type { CountHeader, CountReview, CountSheet } from "./counts";
import { BLACKLIST_REASONS } from "./config";
import type { BlacklistReason } from "./config";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * PLAN 14 T8 — the materials module's HTTP surface.
 *
 * ═══ `toHttp` GOES THROUGH THE SHARED MAPPER, AND PLAN 13 IS WHY THIS PARAGRAPH IS IN CAPITALS ═══
 *
 * Plan 09 shipped a `MembershipError` that escaped `billing.controller.ts`'s `toHttp` and reached a
 * busy counter as a 500. **Plan 13 then shipped the same defect a second time, INTRODUCED BY THE
 * FIX for the first**: its remediation added an error code and not a mapping, so a kernel refusal
 * escaped an OPD controller as a 500 — and the second reviewer found it in the remediation, not in
 * the original.
 *
 * So: `materialsHttpStatus` lives in `errors.ts` BESIDE the codes, it is exported, and this
 * controller maps through it rather than through a private table. **Every route below that can
 * raise a `MaterialsError` wraps its call in `toHttp`** — including the read routes, because
 * `requireStore` and `getBankChange` both refuse — and `materials.e2e.test.ts` walks a refusal from
 * every family to a 4xx so that the mapping is EXECUTED rather than asserted.
 *
 * An error this mapper does not recognise RETHROWS: a 500 is a genuine bug and should be loud (the
 * patients/opd convention).
 *
 * ═══ GLOBAL GUARDS, PER-ROUTE PERMISSIONS ═══
 *
 * AuthGuard/PermissionGuard are global APP_GUARDs from AuthModule (order load-bearing, Plan 02), so
 * mounting this controller mounts its permission checks with it — which is why every route carries
 * `@RequirePermission` and none carries a check of its own (Plan 13 T5's recorded rule).
 *
 * **There is NO route for `reserveStock`** (DD18, and Plan 13 DD14's posture): the reservation
 * functions ship with tests and no HTTP surface, and the first caller — 16c's dispense counter —
 * mounts one with the permission it needs. A route nobody calls is a route nobody guards correctly.
 */
function httpError(statusCode: number, message: string, code: string, detail?: unknown): HttpException {
  const body: { statusCode: number; message: string; code: string; detail?: unknown } = { statusCode, message, code };
  if (detail !== undefined) body.detail = detail;
  return new HttpException(body, statusCode);
}

/**
 * Unrecognised errors rethrow — see the header.
 *
 * ═══ `ApprovalError` IS MAPPED HERE, AND IT WAS MISSING UNTIL THE e2e CAUGHT IT — finding F13 ═══
 *
 * Two of this module's routes call the approvals engine: `POST vendors/:id/bank-change` (O-6) and
 * `POST grns/:id/near-expiry-request` (DD10). The engine raises `ApprovalError` for `unknown_type`,
 * `user_actor_required`, `definition_not_active`, `amount_needs_target` and the SoD refusals — none
 * of which is a `MaterialsError`, so **without this clause every one of them reached the vendor desk
 * as a 500.**
 *
 * That is Plan 09's defect and Plan 13's, a third time, in the phase whose own `errors.ts` header
 * warns about exactly it — which is the point worth keeping: the warning was written, read, and
 * still not enough. What caught it was `materials.e2e.test.ts` driving a real request through a
 * database with no approval type registered and asserting a 201. It got a 500, and the suite said
 * so before a hospital did.
 *
 * `billing.controller.ts:144` is the shape copied: 409 with the engine's own CODE carried through,
 * so a screen can distinguish "this approval type was never registered" (an operator fixes it with
 * a seed) from "you may not approve your own request" (a second person must).
 */
export function toHttp(e: unknown): never {
  if (e instanceof MaterialsError) throw httpError(materialsHttpStatus(e.code), e.message, e.code, e.detail);
  if (e instanceof ApprovalError) throw httpError(409, e.message, e.code);
  /** PARITY P2 — a PO's raiser deciding it, or its approver receiving it: the SoD engine's refusal, the billing grammar. */
  if (e instanceof SodViolationError) throw httpError(403, e.message, "sod_violation", { pairKey: e.pairKey });
  /** PARITY P2 — the kernel transition behind a PO decision refused the decider's role, or lost a race. */
  if (e instanceof WorkflowError) throw httpError(409, e.message, "workflow_refused");
  /**
   * ═══ CLOSE REVIEW M1 — THE FOURTH DOOR, AND THE REPO HAD ALREADY SHUT IT ONCE ═══
   *
   * `POST /materials/stores` reaches `createResource`, which raises `ResourceError` for
   * `duplicate_code`, `unknown_resource` (a stale `parentId`), `too_deep`, `unknown_status` and
   * `unknown_kind`. None is a `MaterialsError` or an `ApprovalError`, there is no global exception
   * filter in this app, so every one of them answered **500**.
   *
   * `modules/opd/opd-masters.controller.ts` carries this exact clause, added by **Plan 13's own
   * close pass** under the heading "THIS CONTROLLER CAN RECEIVE A `ResourceError`, SO IT MAPS ONE".
   * This is the third module to learn it and the second to learn it from a reviewer. The e2e's
   * "never a 500" leg walked six families and not `stores` — the one family with an unmapped class,
   * which is exactly how a guard that looks thorough leaves the only gap that matters.
   */
  if (e instanceof ResourceError) throw httpError(resourceHttpStatus(e.code), e.message, e.code);
  throw e;
}

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new BadRequestException(r.error.issues);
  return r.data;
}

// Query flags arrive as strings; never `z.coerce.boolean()` — it reads "false" as true (§3.19).
const flagQuery = z.enum(["true", "false"]).optional();
const id = z.string().min(1).max(64);
const code = z.string().min(1).max(64);
const name = z.string().min(1).max(200);
const paise = z.number().int();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const uomInput = z.object({
  uom: z.string().min(1).max(32), toBaseMultiplier: z.number().int().positive(),
  isPurchaseUom: z.boolean().optional(), isIssueUom: z.boolean().optional(),
});
const barcodeInput = z.object({
  code: z.string().min(1).max(64), packUom: z.string().min(1).max(32), vendorId: id.nullish(),
});

const itemCreateBody = z.object({
  code, name, class: z.string().min(1).max(32), baseUom: z.string().min(1).max(32),
  batchTracked: z.boolean(), formularyMedicineId: id.nullish(),
  hsnCode: z.string().max(16).nullish(), gstRateBps: z.number().int().nullish(),
  serialTracked: z.boolean().optional(), storageClass: z.string().max(32).optional(),
  shelfLifeDays: z.number().int().positive().nullish(),
  abcClass: z.string().max(4).nullish(), vedClass: z.string().max(4).nullish(),
  manufacturer: z.string().trim().max(120).nullish().transform((v) => (v === "" ? null : v)),
  marketedBy: z.string().trim().max(120).nullish().transform((v) => (v === "" ? null : v)),
  mfgLicenceNo: z.string().trim().max(64).nullish().transform((v) => (v === "" ? null : v)),
  pharmacopoeia: z.string().trim().max(16).nullish().transform((v) => (v === "" ? null : v)),
  lasaNote: z.string().trim().max(200).nullish().transform((v) => (v === "" ? null : v)),
  storageMaxC: z.number().int().min(-80).max(60).nullish(), leadTimeDays: z.number().int().min(1).max(365).nullish(),
  lasa: z.boolean().optional(), highAlert: z.boolean().optional(),
  uoms: z.array(uomInput).max(20).optional(), barcodes: z.array(barcodeInput).max(20).optional(),
});
const itemPatchBody = z.object({
  name: name.optional(), class: z.string().min(1).max(32).optional(),
  formularyMedicineId: id.nullish(), hsnCode: z.string().max(16).nullish(),
  gstRateBps: z.number().int().nullish(), serialTracked: z.boolean().optional(),
  storageClass: z.string().max(32).optional(), shelfLifeDays: z.number().int().positive().nullish(),
  abcClass: z.string().max(4).nullish(), vedClass: z.string().max(4).nullish(),
  active: z.boolean().optional(),
  manufacturer: z.string().trim().max(120).nullish().transform((v) => (v === "" ? null : v)),
  marketedBy: z.string().trim().max(120).nullish().transform((v) => (v === "" ? null : v)),
  mfgLicenceNo: z.string().trim().max(64).nullish().transform((v) => (v === "" ? null : v)),
  pharmacopoeia: z.string().trim().max(16).nullish().transform((v) => (v === "" ? null : v)),
  lasaNote: z.string().trim().max(200).nullish().transform((v) => (v === "" ? null : v)),
  storageMaxC: z.number().int().min(-80).max(60).nullish(), leadTimeDays: z.number().int().min(1).max(365).nullish(),
  lasa: z.boolean().optional(), highAlert: z.boolean().optional(),
});
const regulationBody = z.object({
  mrpDefaultPaise: paise.nullish(), mrpUom: z.string().max(32).nullish(),
  ceilingPaise: paise.nullish(), effectiveFrom: z.string().datetime(),
  gazetteRef: z.string().max(200).nullish(),
});

const bankBody = z.object({
  accountNo: z.string().min(4).max(34), ifsc: z.string().min(4).max(16),
  bankName: z.string().max(200).optional(), branch: z.string().max(200).optional(),
  accountHolder: z.string().max(200).optional(),
});
const vendorCreateBody = z.object({
  code, legalName: name, tradeName: z.string().max(200).nullish(),
  gstin: z.string().max(20).nullish(), pan: z.string().max(20).nullish(),
  msmeUdyamNo: z.string().max(32).nullish(), msmeClass: z.string().max(16).nullish(),
  paymentTermsDays: z.number().int().nullish(),
  expiryReturnDays: z.number().int().min(0).max(3650).nullish(),
  classFlags: z.record(z.string(), z.boolean()).optional(),
});
const vendorPatchBody = z.object({
  legalName: name.optional(), tradeName: z.string().max(200).nullish(),
  gstin: z.string().max(20).nullish(), pan: z.string().max(20).nullish(),
  msmeUdyamNo: z.string().max(32).nullish(), msmeClass: z.string().max(16).nullish(),
  paymentTermsDays: z.number().int().nullish(),
  expiryReturnDays: z.number().int().min(0).max(3650).nullish(),
  classFlags: z.record(z.string(), z.boolean()).optional(),
});
const documentBody = z.object({
  type: z.string().min(1).max(48), number: z.string().min(1).max(64),
  validFrom: dateStr.nullish(), validTo: dateStr.nullish(), fileRef: z.string().max(500).nullish(),
});
const reasonBody = z.object({ reason: z.string().min(1).max(500) });
const blacklistBody = z.object({ reason: z.enum(BLACKLIST_REASONS) });

const storeBody = z.object({
  code, name, parentId: id.nullish(), siteId: z.string().max(32).optional(),
});

const grnLineBody = z.object({
  itemId: id, uom: z.string().min(1).max(32), qtyInUom: z.number().int().positive(),
  batchNo: z.string().max(64).nullish(), mfgDate: dateStr.nullish(), expiryDate: dateStr.nullish(),
  mrpPaise: paise.nullish(), mrpUom: z.string().max(32).nullish(),
  unitCostPaise: paise.nonnegative(), freeGoods: z.boolean().optional(),
  tempLogRef: z.string().max(200).nullish(),
  /** #1061 — why a line is priced more than 2% above its reference; required for such a line, ignored otherwise. */
  priceReason: z.object({ code: z.enum(PRICE_REASON_CODES), text: z.string().max(200).nullish() }).nullish(),
});
const grnCaptureBody = z.object({
  vendorId: id, source: z.enum(["challan", "consignment_challan", "donation"]),
  storeResourceId: id, challanNo: z.string().min(1).max(64), challanDate: dateStr,
  invoiceNo: z.string().max(64).nullish(), poRef: z.string().max(64).nullish(),
  /** PARITY P2 — receive against this purchase order. */
  purchaseOrderId: id.nullish(),
  lines: z.array(grnLineBody).min(1).max(200),
});

// ── PARITY P2 — purchase orders ──
const poLineBody = z.object({
  itemId: id, uom: z.string().min(1).max(32).nullish(), qtyPacks: z.number().int().positive(),
  freePacks: z.number().int().nonnegative().optional(), ratePaise: paise.nonnegative(),
  discountBps: z.number().int().min(0).max(10_000).optional(),
  gstRateBps: z.number().int().nonnegative().nullish(), mrpPaise: paise.positive().nullish(),
});
const poBody = z.object({
  vendorId: id, storeResourceId: id, expectedDate: dateStr.nullish(),
  terms: z.string().max(500).nullish(), note: z.string().max(500).nullish(),
  lines: z.array(poLineBody).min(1).max(200),
});
const poPatchBody = poBody.partial();
const poStatuses = z.enum(["draft", "pending_approval", "approved", "sent", "part_received", "received", "cancelled"]);
const decisionBody = z.object({ verdict: z.enum(["approve", "reject"]), note: z.string().min(1).max(500) });
const levelBody = z.object({
  itemId: id, storeResourceId: id,
  minBase: z.number().int().nonnegative(), reorderBase: z.number().int().nonnegative(), maxBase: z.number().int().positive(),
});

// ── PARITY P3 — supplier bills and payment runs ──
const billLineBody = z.object({
  grnId: id, itemId: id, uom: z.string().min(1).max(32).nullish(), qtyPacks: z.number().int().nonnegative(),
  // #637: the net rate may be left to the server when the list rate and its discount are given (`discountOf`).
  ratePaise: paise.nonnegative().optional(), gstRateBps: z.number().int().nonnegative().max(2_800),
  listRatePaise: paise.nonnegative().nullish(), discountBps: z.number().int().min(0).max(10_000).optional(),
  discountPaise: paise.nonnegative().optional(),
  // #1053: the value before GST the draft carries when packs × rate cannot state it (`resolveLines` holds it to half a paisa a pack).
  taxablePaise: paise.nonnegative().optional(),
});
const billBody = z.object({
  vendorId: id, vendorBillNo: z.string().min(1).max(64), billDate: dateStr, interState: z.boolean().optional(),
  roundOffPaise: z.number().int().min(-99).max(99).optional(), note: z.string().max(500).nullish(),
  lines: z.array(billLineBody).min(1).max(300),
});
const billPatchBody = billBody.partial();
const billStatuses = z.enum(["draft", "matched", "held_for_match", "accepted", "part_paid", "paid", "cancelled"]);
// PARITY P4 — a line may carry the vendor's credit set off; a bill the credit covers whole pays nothing.
const runLineBody = z.object({ billId: id, payPaise: paise.nonnegative(), creditPaise: paise.nonnegative().optional() });
const runBody = z.object({ lines: z.array(runLineBody).min(1).max(500), note: z.string().max(500).nullish() });
const runPatchBody = runBody.partial();
const runStatuses = z.enum(["draft", "pending_authorisation", "authorised", "completed", "cancelled"]);
const paymentBody = z.object({
  mode: z.enum(PAYMENT_MODES as unknown as [string, ...string[]]), reference: z.string().max(64).nullish(), paidOn: dateStr.nullish(),
});

const issueBody = z.object({
  fromResourceId: id, toResourceId: id, note: z.string().max(500).nullish(),
  lines: z.array(z.object({
    itemId: id, qtyBase: z.number().int().positive(),
    batchId: id.optional(), overrideReason: z.string().max(500).optional(),
  })).min(1).max(200),
});
const receiveBody = z.object({
  lines: z.array(z.object({
    lineId: id, qtyReceived: z.number().int().nonnegative(),
  })).min(1).max(200),
});
const recallBody = z.object({
  batchId: id, reason: z.string().min(1).max(500),
  // PARITY P4 — the recall register: which alert, and its reference. Optional, so the plan-14 body still works.
  source: z.enum(["cdsco", "manufacturer", "internal"]).optional(), reference: z.string().max(120).nullish(),
});
// ── PARITY P4 — returns to the supplier, credit notes, write-offs ──
const returnLineBody = z.object({
  batchId: id, storeResourceId: id, qtyBase: z.number().int().positive().max(10_000_000),
  reason: z.enum(["expired", "near_expiry", "damaged", "recalled"]),
  ratePaise: paise.nonnegative().nullish(), gstRateBps: z.number().int().min(0).max(10_000).nullish(),
  // GAP-CLOSURE A5 — the person's words for the line (what was damaged, what was wrong with the supply).
  note: z.string().max(500).nullish(),
});
const returnBody = z.object({
  vendorId: id, interState: z.boolean().optional(), note: z.string().max(500).nullish(), lines: z.array(returnLineBody).min(1).max(300),
});
const returnPatchBody = z.object({
  interState: z.boolean().optional(), note: z.string().max(500).nullish(), lines: z.array(returnLineBody).min(1).max(300).optional(),
});
const returnStatuses = z.enum(["draft", "approved", "dispatched", "credited", "closed", "cancelled"]);
const creditBody = z.object({
  vendorCreditNoteNo: z.string().min(1).max(64), creditNoteDate: dateStr, amountPaise: paise.positive(), differenceReason: z.string().max(500).nullish(),
});
const disposalBody = z.object({ disposalAgency: z.string().max(200).nullish(), manifestNo: z.string().max(200).nullish(), disposalDate: dateStr.nullish() });
const writeOffBody = z.object({
  storeResourceId: id, reason: z.enum(["expiry", "damage", "recall"]), note: z.string().max(500).nullish(),
  lines: z.array(z.object({ batchId: id, qtyBase: z.number().int().positive().max(10_000_000) })).min(1).max(300), disposal: disposalBody.optional(),
});
const writeOffStatuses = z.enum(["requested", "posted", "refused"]);
const recallStatuses = z.enum(["open", "closed"]);
const expiryQuery = z.object({
  preset: z.enum(["expired", "30", "60", "90", "custom"]).optional(), from: dateStr.optional(), to: dateStr.optional(), storeResourceId: id.optional(),
});

@Controller("materials")
export class MaterialsController {
  constructor(@Inject(DB) private readonly db: Db) {}

  // ═══════════════════════════════ ITEMS ═══════════════════════════════

  @RequirePermission("materials.items.read", "hospital")
  @Get("items")
  async items(@Query() query: unknown): Promise<{ items: unknown[] }> {
    const q = parsed(z.object({
      class: z.string().max(32).optional(), active: flagQuery, search: z.string().max(200).optional(),
    }), query);
    return {
      items: await listItems(this.db, {
        ...(q.class === undefined ? {} : { class: q.class }),
        ...(q.active === undefined ? {} : { active: q.active === "true" }),
        ...(q.search === undefined ? {} : { search: q.search }),
      }),
    };
  }

  @RequirePermission("materials.items.read", "hospital")
  @Get("items/:id")
  async item(@Param("id") itemId: string): Promise<{ item: unknown }> {
    const item = await getItem(this.db, itemId);
    if (item === undefined) toHttp(new MaterialsError("unknown_item", `item ${itemId} not found`));
    /*
     * GAP CLOSURE A2 — a drug's schedule lives on its formulary medicine (the catalogue owns the law's
     * class), so the item editor reads it here beside the item and changes it through the formulary's
     * own `PATCH medicines/:id`, under `formulary.manage`.
     */
    const med = item!.formularyMedicineId === null ? undefined : (await medicinesByIds(this.db, [item!.formularyMedicineId])).get(item!.formularyMedicineId);
    return { item: { ...item, medicineName: med?.brandName ?? null, scheduleFlag: med?.scheduleFlag ?? null } };
  }

  @RequirePermission("materials.items.manage", "hospital")
  @Post("items")
  async createItem(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ itemId: string }> {
    const b = parsed(itemCreateBody, body);
    try {
      return await withTx(this.db, (tx) => registerItem(tx, actor, b));
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.items.manage", "hospital")
  @Patch("items/:id")
  async patchItem(
    @CurrentActor() actor: Actor, @Param("id") itemId: string, @Body() body: unknown,
  ): Promise<{ ok: true }> {
    const b = parsed(itemPatchBody, body);
    try {
      await withTx(this.db, (tx) => updateItem(tx, actor, itemId, b));
      return { ok: true };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.items.manage", "hospital")
  @Post("items/:id/uoms")
  async addUom(
    @CurrentActor() actor: Actor, @Param("id") itemId: string, @Body() body: unknown,
  ): Promise<{ itemUomId: string }> {
    const b = parsed(uomInput, body);
    try {
      return await withTx(this.db, (tx) => addItemUom(tx, actor, itemId, b));
    } catch (e) { toHttp(e); }
  }

  /**
   * #1047 — a pack unit CORRECTED in place (`strip10` was really `strip15`), audited old → new. Refused
   * (`pack_in_use`) while a batch, a GRN line or an open PO line still counts or prices in it.
   */
  @RequirePermission("materials.items.manage", "hospital")
  @Post("items/:id/uoms/replace")
  async replaceUom(
    @CurrentActor() actor: Actor, @Param("id") itemId: string, @Body() body: unknown,
  ): Promise<{ itemUomId: string; repointed: string[] }> {
    const b = parsed(z.object({ fromUom: z.string().min(1).max(32), uom: z.string().min(1).max(32), toBaseMultiplier: z.number().int().positive() }), body);
    try {
      return await withTx(this.db, (tx) => replaceItemUom(tx, actor, itemId, b, new Date()));
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.items.manage", "hospital")
  @Post("items/:id/barcodes")
  async addItemBarcode(
    @CurrentActor() actor: Actor, @Param("id") itemId: string, @Body() body: unknown,
  ): Promise<{ barcodeId: string }> {
    const b = parsed(barcodeInput, body);
    try {
      return await withTx(this.db, (tx) => addBarcode(tx, actor, itemId, b));
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.items.manage", "hospital")
  @Post("items/:id/regulations")
  async addRegulation(
    @CurrentActor() actor: Actor, @Param("id") itemId: string, @Body() body: unknown,
  ): Promise<{ regulationId: string }> {
    const b = parsed(regulationBody, body);
    try {
      return await withTx(this.db, (tx) => setPriceRegulation(tx, actor, itemId, {
        ...b, effectiveFrom: new Date(b.effectiveFrom),
      }));
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.items.read", "hospital")
  @Get("barcodes/:code")
  async barcode(@Param("code") barcodeCode: string): Promise<{ resolved: unknown }> {
    const resolved = await resolveBarcode(this.db, barcodeCode);
    if (resolved === undefined) {
      toHttp(new MaterialsError("unknown_item", `barcode ${barcodeCode} resolves to no item`));
    }
    return { resolved };
  }

  // ═══════════════════════════════ VENDORS ═══════════════════════════════

  @RequirePermission("materials.vendors.read", "hospital")
  @Get("vendors")
  async vendors(@Query() query: unknown): Promise<{ vendors: unknown[] }> {
    const q = parsed(z.object({
      status: z.string().max(32).optional(), search: z.string().max(200).optional(),
    }), query);
    return {
      vendors: await listVendors(this.db, {
        ...(q.status === undefined ? {} : { status: q.status }),
        ...(q.search === undefined ? {} : { search: q.search }),
      }),
    };
  }

  @RequirePermission("materials.vendors.read", "hospital")
  @Get("vendors/:id")
  async vendor(@Param("id") vendorId: string): Promise<{ vendor: unknown; documents: unknown[] }> {
    const vendor = await getVendor(this.db, vendorId);
    if (vendor === undefined) toHttp(new MaterialsError("unknown_vendor", `vendor ${vendorId} not found`));
    return { vendor, documents: await listVendorDocuments(this.db, vendorId) };
  }

  /** Owner 2026-10-04 — a vendor's rate contract: its open rates, recording a quote, ending one rate. */
  @RequirePermission("materials.vendors.read", "hospital")
  @Get("vendors/:id/rates")
  async rates(@CurrentActor() actor: Actor, @Param("id") vendorId: string): Promise<{ rates: VendorRateView[] }> {
    try {
      return { rates: await vendorRates(this.db, actor, vendorId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("vendors/:id/rates")
  async setRates(@CurrentActor() actor: Actor, @Param("id") vendorId: string, @Body() body: unknown): Promise<{ results: VendorRateResult[] }> {
    const b = parsed(z.object({
      source: z.string().trim().max(200).nullable().optional(),
      validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      rates: z.array(z.object({
        itemId: z.string().min(1).max(64), uom: z.string().trim().min(1).max(40).optional(), packSize: z.number().int().min(1).max(100_000).optional(),
        ratePaise: z.number().int().min(0).max(100_000_000), gstRateBps: z.number().int().min(0).max(2800).optional(),
        mrpPaise: z.number().int().min(1).max(100_000_000).nullable().optional(), validTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        // #1072 — the promised trade discount and scheme (buy N, get M free).
        discountBps: z.number().int().min(0).max(9_999).optional(),
        schemeBuy: z.number().int().min(1).max(10_000).nullable().optional(), schemeFree: z.number().int().min(1).max(10_000).nullable().optional(),
      })).min(1).max(1000),
    }), body);
    try {
      return { results: await setVendorRates(this.db, actor, vendorId, b.rates, { source: b.source ?? null, ...(b.validFrom === undefined ? {} : { validFrom: b.validFrom }) }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("vendor-rates/:id/end")
  async endRate(@CurrentActor() actor: Actor, @Param("id") rateId: string): Promise<{ ok: true }> {
    try {
      await endVendorRate(this.db, actor, rateId);
      return { ok: true };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("vendors")
  async createVendor(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ vendorId: string }> {
    const b = parsed(vendorCreateBody, body);
    try {
      return await withTx(this.db, (tx) => registerVendor(tx, actor, b));
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Patch("vendors/:id")
  async patchVendor(
    @CurrentActor() actor: Actor, @Param("id") vendorId: string, @Body() body: unknown,
  ): Promise<{ ok: true }> {
    const b = parsed(vendorPatchBody, body);
    try {
      await withTx(this.db, (tx) => updateVendor(tx, actor, vendorId, b));
      return { ok: true };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("vendors/:id/documents")
  async addDocument(
    @CurrentActor() actor: Actor, @Param("id") vendorId: string, @Body() body: unknown,
  ): Promise<{ documentId: string }> {
    const b = parsed(documentBody, body);
    try {
      return await withTx(this.db, (tx) => addVendorDocument(tx, actor, vendorId, b));
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("vendors/:id/activate")
  async activate(@CurrentActor() actor: Actor, @Param("id") vendorId: string): Promise<{ ok: true }> {
    try {
      await withTx(this.db, (tx) => activateVendor(tx, actor, vendorId, new Date()));
      return { ok: true };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("vendors/:id/suspend")
  async suspend(
    @CurrentActor() actor: Actor, @Param("id") vendorId: string, @Body() body: unknown,
  ): Promise<{ ok: true }> {
    const b = parsed(reasonBody, body);
    try {
      await withTx(this.db, (tx) => suspendVendor(tx, actor, vendorId, b.reason));
      return { ok: true };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("vendors/:id/reinstate")
  async reinstate(@CurrentActor() actor: Actor, @Param("id") vendorId: string): Promise<{ ok: true }> {
    try {
      await withTx(this.db, (tx) => reinstateVendor(tx, actor, vendorId, new Date()));
      return { ok: true };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("vendors/:id/blacklist")
  async blacklist(
    @CurrentActor() actor: Actor, @Param("id") vendorId: string, @Body() body: unknown,
  ): Promise<{ blacklistUntil: string }> {
    const b = parsed(blacklistBody, body);
    try {
      const { blacklistUntil } = await withTx(this.db, (tx) =>
        blacklistVendor(tx, actor, vendorId, b.reason as BlacklistReason, new Date()));
      return { blacklistUntil: blacklistUntil.toISOString() };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("vendors/:id/bank-change")
  async bankChange(
    @CurrentActor() actor: Actor, @Param("id") vendorId: string, @Body() body: unknown,
  ): Promise<{ changeId: string; approvalId: string }> {
    const b = parsed(z.object({ bank: bankBody, note: z.string().max(500).optional() }), body);
    try {
      return await withTx(this.db, (tx) => requestBankChange(tx, actor, vendorId, b.bank, b.note));
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.vendors.manage", "hospital")
  @Post("bank-changes/:id/apply")
  async applyBank(
    @CurrentActor() actor: Actor, @Param("id") changeId: string,
  ): Promise<{ coolingOffUntil: string }> {
    try {
      const { coolingOffUntil } = await withTx(this.db, (tx) =>
        applyBankChange(tx, actor, changeId, new Date()));
      return { coolingOffUntil: coolingOffUntil.toISOString() };
    } catch (e) { toHttp(e); }
  }

  /** The ONE reader of an unmasked account number, and it is `vendors.manage` (T4's header). */
  @RequirePermission("materials.vendors.manage", "hospital")
  @Get("bank-changes/:id")
  async bankChangeDetail(@Param("id") changeId: string): Promise<{ change: unknown }> {
    const change = await getBankChange(this.db, changeId);
    if (change === undefined) {
      toHttp(new MaterialsError("unknown_document", `bank change ${changeId} not found`));
    }
    return { change };
  }

  @RequirePermission("materials.vendors.read", "hospital")
  @Get("vendors/:id/bank-changes")
  async vendorBankChanges(@Param("id") vendorId: string): Promise<{ changes: unknown[] }> {
    return { changes: await listBankChanges(this.db, vendorId) };
  }

  // ═══════════════════════════════ STORES AND STOCK ═══════════════════════════════

  @RequirePermission("materials.stock.read", "hospital")
  @Get("stores")
  async stores(@Query() query: unknown): Promise<{ stores: unknown[] }> {
    const q = parsed(z.object({ includeTransit: flagQuery, siteId: z.string().max(32).optional() }), query);
    return {
      stores: await listStores(this.db, {
        includeTransit: q.includeTransit === "true",
        ...(q.siteId === undefined ? {} : { siteId: q.siteId }),
      }),
    };
  }

  @RequirePermission("materials.stores.manage", "hospital")
  @Post("stores")
  async createAStore(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ resourceId: string }> {
    const b = parsed(storeBody, body);
    try {
      return await withTx(this.db, (tx) => createStore(tx, actor, b));
    } catch (e) { toHttp(e); }
  }

  /**
   * OWNER RULING 2026-09-30 — the stores' settings. Read under `materials.stock.read`, because the GRN
   * worklist shows every reader whether a capturer may check their own delivery; changed only under
   * `materials.stores.manage` (the head's grant over the shape of the stores), audited in `settings.ts`.
   */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("settings")
  async settings(): Promise<{ settings: MaterialsSettings }> {
    return { settings: await loadMaterialsSettings(this.db) };
  }

  @RequirePermission("materials.stores.manage", "hospital")
  @Put("settings")
  async changeSettings(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ settings: MaterialsSettings }> {
    const b = parsed(z.object({ grnQcNeedsSecondPerson: z.boolean() }).strict(), body);
    try {
      return { settings: await withTx(this.db, (tx) => updateMaterialsSettings(tx, actor, b, new Date())) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("stock/balances")
  async stockBalances(@Query() query: unknown): Promise<{ balances: unknown[] }> {
    const q = parsed(z.object({
      resourceId: id.optional(), itemId: id.optional(), batchId: id.optional(),
    }), query);
    return { balances: await balances(this.db, q) };
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("stock/movements")
  async stockMovements(@Query() query: unknown): Promise<{ movements: unknown[] }> {
    const q = parsed(z.object({
      batchId: id.optional(), resourceId: id.optional(), itemId: id.optional(),
      limit: z.string().regex(/^\d+$/).optional(),
    }), query);
    const { limit, ...filter } = q;
    return {
      movements: await movementsFor(this.db, filter, {
        ...(limit === undefined ? {} : { limit: Math.min(Number(limit), 500) }),
      }),
    };
  }

  /** GAP-CLOSURE A5 — the stock ledger as a statement: opening, each movement with its running balance, closing. */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("stock/ledger")
  async stockLedger(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<StockLedgerView> {
    const q = parsed(z.object({
      itemId: id, resourceId: id.optional(), batchId: id.optional(), from: dateStr.optional(), to: dateStr.optional(),
    }), query);
    try {
      return await stockLedgerView(this.db, actor, {
        itemId: q.itemId, storeResourceId: q.resourceId ?? null, batchId: q.batchId ?? null, from: q.from ?? null, to: q.to ?? null,
      });
    } catch (e) { toHttp(e); }
  }

  /** GAP-CLOSURE A5 — the statement's item picker, under the statement's own grant. */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("stock/ledger/items")
  async stockLedgerItems(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ items: { id: string; code: string; name: string; baseUom: string }[] }> {
    const q = parsed(z.object({ q: z.string().max(100) }), query);
    try {
      return { items: await ledgerItems(this.db, actor, q.q) };
    } catch (e) { toHttp(e); }
  }

  // ═══ 14c, FIRST SLICE — BLIND COUNTS. Every act checks its own grant and its own counter too. ═══

  @RequirePermission("materials.counts.manage", "hospital")
  @Post("counts")
  async scheduleCount(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<CountHeader> {
    const b = parsed(z.object({ storeResourceId: id }), body);
    try { return await scheduleCount(this.db, actor, b, new Date()); } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.counts.manage", "hospital")
  @Get("counts")
  async counts(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ items: CountHeader[] }> {
    const q = parsed(z.object({ status: z.enum(["counting", "submitted", "closed", "cancelled"]).optional() }), query);
    try { return { items: await listCounts(this.db, actor, q.status === undefined ? {} : { status: q.status }) }; } catch (e) { toHttp(e); }
  }

  /** The counter's own open sheets. Declared before `counts/:id` so "mine" is never read as an id. */
  @RequirePermission("materials.counts.perform", "hospital")
  @Get("counts/mine")
  async myCounts(@CurrentActor() actor: Actor): Promise<{ items: CountHeader[] }> {
    try { return { items: await myCounts(this.db, actor) }; } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.counts.manage", "hospital")
  @Get("counts/:id")
  async count(@CurrentActor() actor: Actor, @Param("id") countId: string): Promise<CountReview> {
    try { return await getCount(this.db, actor, countId); } catch (e) { toHttp(e); }
  }

  /** Blind: the shelf, never the books. The assigned counter's alone. */
  @RequirePermission("materials.counts.perform", "hospital")
  @Get("counts/:id/sheet")
  async countSheet(@CurrentActor() actor: Actor, @Param("id") countId: string): Promise<CountSheet> {
    try { return await countSheet(this.db, actor, countId); } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.counts.perform", "hospital")
  @Post("counts/:id/submit")
  async submitCount(@CurrentActor() actor: Actor, @Param("id") countId: string, @Body() body: unknown): Promise<CountHeader> {
    const b = parsed(z.object({
      countedAt: z.string().min(1).max(40),
      lines: z.array(z.object({ lineId: id, countedQty: z.number() })).max(5000),
    }), body);
    try { return await submitCount(this.db, actor, countId, b, new Date()); } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.counts.manage", "hospital")
  @Post("counts/:id/close")
  async closeCount(@CurrentActor() actor: Actor, @Param("id") countId: string, @Body() body: unknown): Promise<CountHeader> {
    const b = parsed(z.object({ note: z.string().max(500) }), body);
    try { return await closeCount(this.db, actor, countId, b, new Date()); } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.counts.manage", "hospital")
  @Post("counts/:id/cancel")
  async cancelCount(@CurrentActor() actor: Actor, @Param("id") countId: string, @Body() body: unknown): Promise<CountHeader> {
    const b = parsed(z.object({ reason: z.string().max(500) }), body);
    try { return await cancelCount(this.db, actor, countId, b, new Date()); } catch (e) { toHttp(e); }
  }

  // ═══ 14c, SECOND SLICE — booking a count's variance, after the medical superintendent grants it ═══

  @RequirePermission("materials.counts.manage", "hospital")
  @Post("counts/:id/adjustments")
  async requestAdjustment(@CurrentActor() actor: Actor, @Param("id") countId: string, @Body() body: unknown): Promise<{ approvalId: string; adjustments: AdjustmentView[] }> {
    const b = parsed(z.object({
      lines: z.array(z.object({ lineId: id, reasonCode: z.enum(ADJUSTMENT_REASONS) })).max(500),
      note: z.string().max(500).optional(),
    }), body);
    try { return await requestCountAdjustment(this.db, actor, countId, b, new Date()); } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.counts.manage", "hospital")
  @Get("counts/:id/adjustments")
  async countAdjustments(@CurrentActor() actor: Actor, @Param("id") countId: string): Promise<{ items: AdjustmentView[] }> {
    try { return { items: await listAdjustments(this.db, actor, { countId }) }; } catch (e) { toHttp(e); }
  }

  /** Books a granted request's lines; a rejected one marks them refused. Idempotent. */
  @RequirePermission("materials.counts.manage", "hospital")
  @Post("adjustments/:approvalId/post")
  async postAdjustment(@CurrentActor() actor: Actor, @Param("approvalId") approvalId: string): Promise<{ posted: number; refused: number }> {
    try { return await postAdjustments(this.db, actor, approvalId, new Date()); } catch (e) { toHttp(e); }
  }

  /** DD14's worklist. A read route, not an alert — see `expiry.ts`'s header. */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("expiring")
  async expiring(@Query() query: unknown): Promise<{ batches: unknown[] }> {
    const q = parsed(z.object({ withinDays: z.string().regex(/^\d+$/).optional() }), query);
    return {
      batches: await expiringBatches(
        this.db, new Date(),
        q.withinDays === undefined ? undefined : Math.min(Number(q.withinDays), 365),
      ),
    };
  }

  /**
   * DD14's one action — and, since parity P4, the recall register's entry (`MRC…`) with its source and
   * reference, in the same transaction. The response keeps `locations` for the plan-14 callers.
   */
  @RequirePermission("materials.recall.manage", "hospital")
  @Post("recalls")
  async recall(
    @CurrentActor() actor: Actor, @Body() body: unknown,
  ): Promise<{ locations: { storeResourceId: string; qtyFrozen: number }[]; recall: RecallView }> {
    const b = parsed(recallBody, body);
    try {
      return await raiseRecall(this.db, actor, { batchId: b.batchId, reason: b.reason, ...(b.source === undefined ? {} : { source: b.source }), reference: b.reference ?? null });
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("recalls")
  async recalls(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ recalls: RecallSummary[] }> {
    const q = parsed(z.object({ status: z.string().max(40).optional() }), query);
    const statuses = q.status === undefined ? undefined : q.status.split(",").map((x) => parsed(recallStatuses, x));
    try {
      return { recalls: await listRecalls(this.db, actor, statuses === undefined ? {} : { statuses }) };
    } catch (e) { toHttp(e); }
  }

  /** The batches of an item, for the recall screen's picker. */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("recalls/batches")
  async recallBatches(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ batches: unknown[] }> {
    const q = parsed(z.object({ itemId: id }), query);
    try {
      return { batches: await recallableBatches(this.db, actor, q.itemId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("recalls/:id")
  async recallOne(@CurrentActor() actor: Actor, @Param("id") recallId: string): Promise<{ recall: RecallView }> {
    try {
      return { recall: await getRecall(this.db, actor, recallId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.recall.manage", "hospital")
  @Post("recalls/:id/close")
  async closeRecallRoute(@CurrentActor() actor: Actor, @Param("id") recallId: string, @Body() body: unknown): Promise<{ recall: RecallView }> {
    const b = parsed(z.object({ note: z.string().max(500).optional() }), body ?? {});
    try {
      return { recall: await closeRecall(this.db, actor, recallId, b.note ?? "") };
    } catch (e) { toHttp(e); }
  }

  // ═══════════════════════════════ THE EXPIRY REPORT, RETURNS, CREDIT NOTES, WRITE-OFFS (PARITY P4) ═══════════════════════════════

  /** Healthray s13/s14, our way: item-wise rows and the supplier-wise sums, with the return window. */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("expiry-report")
  async expiryReportRoute(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<ExpiryReport> {
    const q = parsed(expiryQuery, query);
    try {
      return await expiryReport(this.db, actor, { preset: q.preset ?? "90", from: q.from ?? null, to: q.to ?? null, storeResourceId: q.storeResourceId ?? null });
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.returns.manage", "hospital")
  @Get("supplier-returns/plan")
  async returnPlan(): Promise<ReturnPlan> {
    try {
      return await planSupplierReturns(this.db, new Date());
    } catch (e) { toHttp(e); }
  }

  /** GAP-CLOSURE A5 — the suppliers a manual return can go to (real suppliers of owned stock still held). */
  @RequirePermission("materials.returns.manage", "hospital")
  @Get("supplier-returns/vendors")
  async returnVendors(@CurrentActor() actor: Actor): Promise<{ vendors: ReturnableVendor[] }> {
    try {
      return { vendors: await returnableVendors(this.db, actor) };
    } catch (e) { toHttp(e); }
  }

  /** GAP-CLOSURE A5 — the stock a manual return to this supplier may carry, and what is free of each. */
  @RequirePermission("materials.returns.manage", "hospital")
  @Get("supplier-returns/returnable")
  async returnable(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ batches: ReturnableBatch[] }> {
    const q = parsed(z.object({ vendorId: id, q: z.string().max(100).optional(), exceptReturnId: id.optional() }), query);
    try {
      return { batches: await returnableStock(this.db, actor, { vendorId: q.vendorId, search: q.q ?? null, exceptReturnId: q.exceptReturnId ?? null }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("supplier-returns")
  async returns(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ returns: ReturnSummary[] }> {
    const q = parsed(z.object({ status: z.string().max(200).optional(), vendorId: id.optional() }), query);
    const statuses = q.status === undefined ? undefined : q.status.split(",").map((x) => parsed(returnStatuses, x));
    try {
      return { returns: await listSupplierReturns(this.db, actor, { ...(statuses === undefined ? {} : { statuses }), ...(q.vendorId === undefined ? {} : { vendorId: q.vendorId }) }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("supplier-returns/:id")
  async returnOne(@CurrentActor() actor: Actor, @Param("id") returnId: string): Promise<{ return: ReturnView }> {
    try {
      return { return: await getSupplierReturn(this.db, actor, returnId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.returns.manage", "hospital")
  @Post("supplier-returns")
  async createReturn(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ return: ReturnView }> {
    const b = parsed(returnBody, body);
    try {
      return { return: await createSupplierReturn(this.db, actor, b, { source: "manual" }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.returns.manage", "hospital")
  @Patch("supplier-returns/:id")
  async updateReturn(@CurrentActor() actor: Actor, @Param("id") returnId: string, @Body() body: unknown): Promise<{ return: ReturnView }> {
    const b = parsed(returnPatchBody, body);
    try {
      return { return: await updateSupplierReturn(this.db, actor, returnId, b) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.returns.approve", "hospital")
  @Post("supplier-returns/:id/approve")
  async approveReturn(@CurrentActor() actor: Actor, @Param("id") returnId: string): Promise<{ return: ReturnView }> {
    try {
      return { return: await approveSupplierReturn(this.db, actor, returnId) };
    } catch (e) { toHttp(e); }
  }

  /** The goods leave and our debit note is issued. The SoD engine first, on `db`, so an approver's attempt is recorded. */
  @RequirePermission("materials.returns.manage", "hospital")
  @Post("supplier-returns/:id/dispatch")
  async dispatchReturn(@CurrentActor() actor: Actor, @Param("id") returnId: string): Promise<{ return: ReturnView }> {
    try {
      return { return: await dispatchSupplierReturn(this.db, actor, returnId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.returns.manage", "hospital")
  @Post("supplier-returns/:id/cancel")
  async cancelReturn(@CurrentActor() actor: Actor, @Param("id") returnId: string, @Body() body: unknown): Promise<{ return: ReturnView }> {
    const b = parsed(reasonBody, body);
    try {
      return { return: await cancelSupplierReturn(this.db, actor, returnId, b.reason) };
    } catch (e) { toHttp(e); }
  }

  /** The vendor's credit note; a short one needs the reason and the head (the act checks it). */
  @RequirePermission("materials.bills.manage", "hospital")
  @Post("supplier-returns/:id/credit-note")
  async creditNote(@CurrentActor() actor: Actor, @Param("id") returnId: string, @Body() body: unknown): Promise<{ return: ReturnView }> {
    const b = parsed(creditBody, body);
    try {
      return { return: await recordVendorCredit(this.db, actor, returnId, { ...b, differenceReason: b.differenceReason ?? null }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Post("supplier-returns/:id/credit-note/cancel")
  async cancelCreditNote(@CurrentActor() actor: Actor, @Param("id") returnId: string, @Body() body: unknown): Promise<{ return: ReturnView }> {
    const b = parsed(reasonBody, body);
    try {
      return { return: await cancelVendorCredit(this.db, actor, returnId, b.reason) };
    } catch (e) { toHttp(e); }
  }

  /**
   * #1047 — a supplier's credit note WITHOUT a return (rate difference, scheme, breakage, other). It sets off in
   * the next payment run as a return's credit does. The list is read by whoever reads returns or pays (the act checks).
   */
  @RequirePermission("materials.bills.manage", "hospital")
  @Post("supplier-credits")
  async standaloneCredit(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ creditNoteId: string; creditNo: string; amountPaise: number }> {
    const b = parsed(z.object({
      vendorId: id, kind: z.enum(STANDALONE_CREDIT_KINDS), vendorCreditNoteNo: z.string().min(1).max(64), creditNoteDate: dateStr,
      taxablePaise: paise, gstPaise: paise, interState: z.boolean().optional(), note: z.string().max(500).nullish(),
      // #1072 — the rate claim this rate-difference note answers.
      claimId: id.nullish(),
    }), body);
    try {
      return await recordStandaloneCredit(this.db, actor, { ...b, note: b.note ?? null });
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("supplier-credits")
  async standaloneCredits(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ credits: StandaloneCreditView[] }> {
    const q = parsed(z.object({ vendorId: id.optional() }), query);
    try {
      return { credits: await listStandaloneCredits(this.db, actor, q.vendorId === undefined ? {} : { vendorId: q.vendorId }) };
    } catch (e) { toHttp(e); }
  }

  /**
   * #1072 — supplier rate claims: one per bill, drafted at the match when the bill is ₹50 or more above the supplier's
   * own contract. Read by whoever reads returns or pays (the act checks); sent and dropped under the returns right.
   */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("rate-claims")
  async rateClaims(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ claims: RateClaimSummary[] }> {
    const q = parsed(z.object({
      billId: id.optional(), vendorId: id.optional(), status: z.union([z.enum(RATE_CLAIM_STATUSES as [string, ...string[]]), z.array(z.enum(RATE_CLAIM_STATUSES as [string, ...string[]]))]).optional(),
    }), query);
    const statuses = (q.status === undefined ? [] : Array.isArray(q.status) ? q.status : [q.status]) as RateClaimSummary["status"][];
    try {
      return {
        claims: await listRateClaims(this.db, actor, {
          ...(q.billId === undefined ? {} : { billId: q.billId }), ...(q.vendorId === undefined ? {} : { vendorId: q.vendorId }),
          ...(statuses.length === 0 ? {} : { statuses }),
        }),
      };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("rate-claims/:id")
  async rateClaim(@CurrentActor() actor: Actor, @Param("id") claimId: string): Promise<{ claim: RateClaimView }> {
    try {
      return { claim: await getRateClaim(this.db, actor, claimId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.returns.manage", "hospital")
  @Post("rate-claims/:id/send")
  async sendClaim(@CurrentActor() actor: Actor, @Param("id") claimId: string): Promise<{ claim: RateClaimView }> {
    try {
      return { claim: await sendRateClaim(this.db, actor, claimId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.returns.manage", "hospital")
  @Post("rate-claims/:id/drop")
  async dropClaim(@CurrentActor() actor: Actor, @Param("id") claimId: string, @Body() body: unknown): Promise<{ claim: RateClaimView }> {
    const b = parsed(z.object({ code: z.enum(RATE_CLAIM_DROP_REASONS), text: z.string().max(500).nullish() }), body);
    try {
      return { claim: await dropRateClaim(this.db, actor, claimId, { code: b.code, text: b.text ?? null }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Post("supplier-credits/:id/cancel")
  async cancelStandaloneCredit(@CurrentActor() actor: Actor, @Param("id") creditNoteId: string, @Body() body: unknown): Promise<{ ok: true }> {
    const b = parsed(reasonBody, body);
    try {
      await cancelStandaloneCredit(this.db, actor, creditNoteId, b.reason);
      return { ok: true };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.accept_difference", "hospital")
  @Post("supplier-returns/:id/close")
  async closeReturn(@CurrentActor() actor: Actor, @Param("id") returnId: string, @Body() body: unknown): Promise<{ return: ReturnView }> {
    const b = parsed(reasonBody, body);
    try {
      return { return: await closeSupplierReturn(this.db, actor, returnId, b.reason) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("write-offs")
  async writeOffs(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ writeOffs: WriteOffSummary[] }> {
    const q = parsed(z.object({ status: z.string().max(60).optional() }), query);
    const statuses = q.status === undefined ? undefined : q.status.split(",").map((x) => parsed(writeOffStatuses, x));
    try {
      return { writeOffs: await listWriteOffs(this.db, actor, statuses === undefined ? {} : { statuses }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("write-offs/:id")
  async writeOff(@CurrentActor() actor: Actor, @Param("id") writeOffId: string): Promise<{ writeOff: WriteOffView }> {
    try {
      return { writeOff: await getWriteOff(this.db, actor, writeOffId) };
    } catch (e) { toHttp(e); }
  }

  /** A destruction write-off raised; its approval goes to the medical superintendent (`materials_stock_adjustment`). */
  @RequirePermission("materials.writeoffs.manage", "hospital")
  @Post("write-offs")
  async raiseWriteOffRoute(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ writeOff: WriteOffView }> {
    const b = parsed(writeOffBody, body);
    try {
      return { writeOff: await raiseWriteOff(this.db, actor, { ...b, ...(b.disposal === undefined ? {} : { disposal: b.disposal }) }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.writeoffs.manage", "hospital")
  @Post("write-offs/:id/post")
  async postWriteOffRoute(@CurrentActor() actor: Actor, @Param("id") writeOffId: string, @Body() body: unknown): Promise<{ writeOff: WriteOffView }> {
    const b = parsed(disposalBody, body ?? {});
    try {
      return { writeOff: await postWriteOff(this.db, actor, writeOffId, b) };
    } catch (e) { toHttp(e); }
  }

  // ═══════════════════════════════ THE GRN GATE ═══════════════════════════════

  /**
   * ═══ CLOSE REVIEW M6 — THE READ HALF OF DD8's GATE IS GUARDED ON `stock.read`, NOT `grn.capture`
   *     ═══
   *
   * DD11 makes the **pharmacist the QC signatory for drugs**, and `seed-roles.ts` grants `pharmacy`
   * exactly `items.read`, `stock.read` and `grn.qc` — deliberately **not** `grn.capture`, because
   * capture is the storekeeper's half of the two-stage gate.
   *
   * These two READ routes were guarded on `materials.grn.capture`. So the one role the plan names
   * as the QC signatory **could post a verdict it was not allowed to read the GRN to reach**: 403
   * on the list, 403 on the detail, `POST grns/:id/qc` wide open. A signatory who cannot see the
   * document is not a signatory, and the grant DD11 rules was unreachable in practice.
   *
   * `materials.stock.read` is the right guard and `seed-roles.ts` had already said so in a comment
   * beside the grant — *"`materials.stock.read` is what makes a QC verdict informed"*. All three
   * roles that touch a GRN hold it (`materials_head`, `storekeeper`, `pharmacy`), so this WIDENS
   * nobody's authority beyond what DD11 already granted; it stops narrowing it below.
   *
   * The WRITE routes are untouched: `POST grns` stays on `grn.capture` and the three verdict routes
   * stay on `grn.qc`. Reading a GRN and acting on it remain separate authorities.
   */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("grns")
  async grns(@Query() query: unknown): Promise<{ grns: unknown[] }> {
    const q = parsed(z.object({
      vendorId: id.optional(), storeResourceId: id.optional(), status: z.string().max(32).optional(),
    }), query);
    // Walk 2026-11-13 — each delivery with its supplier's name and its value at cost (`grnWorklist`).
    return { grns: await grnWorklist(this.db, q) };
  }

  /** M6 — see `grns()` above: the QC signatory must be able to read what it signs. */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("grns/:id")
  async grn(@Param("id") grnId: string): Promise<{ grn: unknown }> {
    const grn = await getGrn(this.db, grnId);
    if (grn === undefined) toHttp(new MaterialsError("unknown_document", `GRN ${grnId} not found`));
    return { grn };
  }

  /**
   * WALK FINDING 2026-09-29 — what a near-expiry approval is about, for the approvals card: the GRN,
   * its supplier and its short-dated lines with days left. A read under the same grant as `grn()`.
   */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("grns/:id/near-expiry")
  async grnNearExpiry(@Param("id") grnId: string): Promise<unknown> {
    try {
      return await nearExpiryAcceptanceView(this.db, grnId, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("materials.grn.capture", "hospital")
  @Post("grns")
  async capture(
    @CurrentActor() actor: Actor, @Body() body: unknown,
  ): Promise<{ grnId: string; grnNo: string }> {
    const b = parsed(grnCaptureBody, body);
    try {
      // PARITY P2 — the SoD engine first, on `db`, so an approver's attempt to receive is recorded.
      if (b.purchaseOrderId != null) await assertNotPoApprover(this.db, actor, b.purchaseOrderId);
      return await withTx(this.db, (tx) => captureGrn(tx, actor, { ...b, now: new Date() }));
    } catch (e) { toHttp(e); }
  }

  /** DD8's second stage, and its own permission — the storekeeper does not sign the verdict. */
  @RequirePermission("materials.grn.qc", "hospital")
  @Post("grns/:id/qc")
  async qc(
    @CurrentActor() actor: Actor, @Param("id") grnId: string,
  ): Promise<{ status: string; verdicts: unknown[] }> {
    try {
      return await withTx(this.db, (tx) => runGateQc(tx, actor, grnId));
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.grn.qc", "hospital")
  @Post("grns/:id/near-expiry-request")
  async nearExpiry(
    @CurrentActor() actor: Actor, @Param("id") grnId: string, @Body() body: unknown,
  ): Promise<{ approvalId: string }> {
    const b = parsed(z.object({ note: z.string().max(500).optional() }), body);
    try {
      return await withTx(this.db, (tx) => requestNearExpiryAcceptance(tx, actor, grnId, b.note));
    } catch (e) { toHttp(e); }
  }

  /** #1047 — the MRP-revision approval for a GRN bringing a batch already on the shelf at a new MRP. */
  @RequirePermission("materials.grn.qc", "hospital")
  @Post("grns/:id/mrp-revision-request")
  async mrpRevision(
    @CurrentActor() actor: Actor, @Param("id") grnId: string, @Body() body: unknown,
  ): Promise<{ approvalId: string }> {
    const b = parsed(z.object({ note: z.string().max(500).optional() }), body);
    try {
      return await withTx(this.db, (tx) => requestMrpRevisionApproval(tx, actor, grnId, b.note));
    } catch (e) { toHttp(e); }
  }

  /** #1047 — what an MRP-revision approver is saying yes to: each batch, its MRP now and the GRN's. A read, as `grnNearExpiry`. */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("grns/:id/mrp-revision")
  async grnMrpRevision(@Param("id") grnId: string): Promise<unknown> {
    try {
      return await mrpRevisionView(this.db, grnId);
    } catch (e) { toHttp(e); }
  }

  /**
   * #1047 — a captured GRN cancelled before posting, with the reason: the storekeeper's own paperwork (`grn.capture`).
   * A posted GRN refuses (`already_received`); it is corrected by a return or an adjustment.
   */
  @RequirePermission("materials.grn.capture", "hospital")
  @Post("grns/:id/cancel")
  async cancelGrn(
    @CurrentActor() actor: Actor, @Param("id") grnId: string, @Body() body: unknown,
  ): Promise<{ grnId: string; grnNo: string; status: "cancelled" }> {
    const b = parsed(reasonBody, body);
    try {
      return await withTx(this.db, (tx) => cancelGrn(tx, actor, grnId, b.reason, new Date()));
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.grn.qc", "hospital")
  @Post("grns/:id/post")
  async post(
    @CurrentActor() actor: Actor, @Param("id") grnId: string,
  ): Promise<{ status: string; ledgerEntryIds: string[] }> {
    try {
      const poId = await purchaseOrderOfGrn(this.db, grnId);
      if (poId !== null) await assertNotPoApprover(this.db, actor, poId);
      return await withTx(this.db, (tx) => postGrn(tx, actor, grnId, new Date()));
    } catch (e) { toHttp(e); }
  }

  // ═══════════════════════════════ PURCHASE ORDERS (PARITY P2) ═══════════════════════════════
  //
  // Every route carries its guard (the rule in this file's header); the acts in `purchase-orders.ts`
  // check again, so a caller that is not this controller (the pharmacy office, the copilot) is held
  // to the same grants. Reads are `materials.stock.read`; the decision is the approvals engine's,
  // whose inbox is where an owner who reads no stock decides an order above the head's limit.

  @RequirePermission("materials.stock.read", "hospital")
  @Get("purchase-orders")
  async purchaseOrders(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ purchaseOrders: PoSummary[] }> {
    const q = parsed(z.object({ status: z.string().max(200).optional(), vendorId: id.optional() }), query);
    const statuses = q.status === undefined ? undefined : q.status.split(",").map((x) => parsed(poStatuses, x));
    try {
      return { purchaseOrders: await listPurchaseOrders(this.db, actor, { ...(statuses === undefined ? {} : { statuses }), ...(q.vendorId === undefined ? {} : { vendorId: q.vendorId }) }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("purchase-orders/:id")
  async purchaseOrder(@CurrentActor() actor: Actor, @Param("id") poId: string): Promise<{ purchaseOrder: PoView }> {
    try {
      return { purchaseOrder: await getPurchaseOrder(this.db, actor, poId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.grn.capture", "hospital")
  @Get("purchase-orders/:id/receivable")
  async purchaseOrderReceivable(@CurrentActor() actor: Actor, @Param("id") poId: string): Promise<unknown> {
    try {
      return await receivableLines(this.db, actor, poId);
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Post("purchase-orders")
  async createPo(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ purchaseOrder: PoView }> {
    const b = parsed(poBody, body);
    try {
      return { purchaseOrder: await createPurchaseOrder(this.db, actor, b, { source: "manual" }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Patch("purchase-orders/:id")
  async updatePo(@CurrentActor() actor: Actor, @Param("id") poId: string, @Body() body: unknown): Promise<{ purchaseOrder: PoView }> {
    const b = parsed(poPatchBody, body);
    try {
      return { purchaseOrder: await updatePurchaseOrder(this.db, actor, poId, b) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Post("purchase-orders/:id/submit")
  async submitPo(@CurrentActor() actor: Actor, @Param("id") poId: string): Promise<{ purchaseOrder: PoView }> {
    try {
      return { purchaseOrder: await submitPurchaseOrder(this.db, actor, poId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("approvals.requests.decide", "hospital")
  @Post("purchase-orders/:id/decision")
  async decidePo(@CurrentActor() actor: Actor, @Param("id") poId: string, @Body() body: unknown): Promise<{ purchaseOrder: PoView }> {
    const b = parsed(decisionBody, body);
    try {
      return { purchaseOrder: await decidePurchaseOrder(this.db, actor, poId, b.verdict, b.note) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Post("purchase-orders/:id/send")
  async sendPo(@CurrentActor() actor: Actor, @Param("id") poId: string): Promise<{ purchaseOrder: PoView }> {
    try {
      return { purchaseOrder: await sendPurchaseOrder(this.db, actor, poId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Post("purchase-orders/:id/cancel")
  async cancelPo(@CurrentActor() actor: Actor, @Param("id") poId: string, @Body() body: unknown): Promise<{ purchaseOrder: PoView }> {
    const b = parsed(reasonBody, body);
    try {
      return { purchaseOrder: await cancelPurchaseOrder(this.db, actor, poId, b.reason) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Get("purchase-vendors")
  async poVendors(@CurrentActor() actor: Actor): Promise<{ vendors: { id: string; code: string; name: string }[] }> {
    try {
      return { vendors: await purchasableVendors(this.db, actor) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Post("stock-levels")
  async stockLevel(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ level: unknown }> {
    const b = parsed(levelBody, body);
    try {
      return { level: await setStockLevel(this.db, actor, b) };
    } catch (e) { toHttp(e); }
  }

  // ═══════════════════════════════ TRANSFERS ═══════════════════════════════

  @RequirePermission("materials.stock.read", "hospital")
  @Get("transfers")
  async transfers(@Query() query: unknown): Promise<{ transfers: unknown[] }> {
    const q = parsed(z.object({
      status: z.string().max(32).optional(), fromResourceId: id.optional(), toResourceId: id.optional(),
    }), query);
    return { transfers: await listTransfers(this.db, q) };
  }

  /**
   * The transfer screen's read (2026-09-17): what awaits receipt and the latest moves, with store,
   * item, batch and person names. `storeId` narrows both to one store.
   */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("transfers/worklist")
  async transferBoard(@Query() query: unknown): Promise<{ awaiting: TransferView[]; recent: TransferView[] }> {
    const q = parsed(z.object({ storeId: id.optional() }), query);
    return transferWorklist(this.db, q);
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("transfers/discrepancies")
  async discrepancies(): Promise<{ transfers: unknown[] }> {
    return { transfers: await listDiscrepancies(this.db) };
  }

  @RequirePermission("materials.stock.read", "hospital")
  @Get("transfers/:id")
  async transfer(@Param("id") transferId: string): Promise<{ transfer: unknown }> {
    const transfer = await getTransfer(this.db, transferId);
    if (transfer === undefined) {
      toHttp(new MaterialsError("unknown_document", `transfer ${transferId} not found`));
    }
    return { transfer };
  }

  @RequirePermission("materials.stock.issue", "hospital")
  @Post("transfers")
  async issue(
    @CurrentActor() actor: Actor, @Body() body: unknown,
  ): Promise<{ transferId: string; lines: unknown[] }> {
    const b = parsed(issueBody, body);
    try {
      return await withTx(this.db, async (tx) => {
        await refuseStoresPlacesOnMaterialsRoute(tx, [b.fromResourceId, b.toResourceId]);
        return issueStock(tx, actor, { ...b, occurredAt: new Date() });
      });
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.stock.receive", "hospital")
  @Post("transfers/:id/receive")
  async receive(
    @CurrentActor() actor: Actor, @Param("id") transferId: string, @Body() body: unknown,
  ): Promise<{ status: string; shortfalls: unknown[] }> {
    const b = parsed(receiveBody, body);
    try {
      return await withTx(this.db, async (tx) => {
        // Pre-merge review S5: a Stores transfer (a ticket, a department return) is received through Stores, which
        // asks the keeper and writes the department's cost centre; this route does neither.
        const transfer = await getTransfer(tx, transferId);
        if (transfer !== undefined) await refuseStoresPlacesOnMaterialsRoute(tx, [transfer.fromResourceId, transfer.toResourceId]);
        return receiveStock(tx, actor, transferId, b.lines, new Date());
      });
    } catch (e) { toHttp(e); }
  }

  // ═══════════════════════════════ CONSUMPTIONS (DD13's read) ═══════════════════════════════

  /**
   * The read Plan 15 composes a discharge bill from. Guarded on `stock.read` rather than a billing
   * permission: what it returns is stock history, and the money decision is billing's.
   */
  @RequirePermission("materials.stock.read", "hospital")
  @Get("consumptions")
  async consumptions(@Query() query: unknown): Promise<{ consumptions: unknown[] }> {
    const q = parsed(z.object({ encounterId: id }), query);
    return { consumptions: await consumptionsFor(this.db, q.encounterId) };
  }

  // ═══════════════════════════════ SUPPLIER BILLS, PAYABLES, PAYMENT RUNS (PARITY P3) ═══════════════════════════════
  //
  // Reads are guarded on `materials.bills.manage` (the head, the pharmacist and the in-charge, who
  // holds `pharmacy`); the acts re-check their own grant, and the reads accept any payables grant or an
  // approver's, so the owner reads a run through the approval route below. The authorisation is the
  // approvals engine's: `materials_payment_run_approval`, approver owner.

  @RequirePermission("materials.bills.manage", "hospital")
  @Get("supplier-bills")
  async supplierBills(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ bills: BillSummary[] }> {
    const q = parsed(z.object({ status: z.string().max(200).optional(), vendorId: id.optional() }), query);
    const statuses = q.status === undefined ? undefined : q.status.split(",").map((x) => parsed(billStatuses, x) as BillStatus);
    try {
      return { bills: await listSupplierBills(this.db, actor, { ...(statuses === undefined ? {} : { statuses }), ...(q.vendorId === undefined ? {} : { vendorId: q.vendorId }) }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Get("supplier-bills/unbilled-grns")
  async unbilled(@CurrentActor() actor: Actor): Promise<{ grns: UnbilledGrn[] }> {
    try {
      return { grns: await unbilledGrns(this.db, actor) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Get("supplier-bills/:id")
  async supplierBill(@CurrentActor() actor: Actor, @Param("id") billId: string): Promise<{ bill: BillView }> {
    try {
      return { bill: await getSupplierBill(this.db, actor, billId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Post("supplier-bills")
  async createBill(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ bill: BillView }> {
    const b = parsed(billBody, body);
    try {
      return { bill: await createSupplierBill(this.db, actor, b, { source: "manual" }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Patch("supplier-bills/:id")
  async updateBill(@CurrentActor() actor: Actor, @Param("id") billId: string, @Body() body: unknown): Promise<{ bill: BillView }> {
    const b = parsed(billPatchBody, body);
    try {
      return { bill: await updateSupplierBill(this.db, actor, billId, b) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Post("supplier-bills/:id/match")
  async matchBill(@CurrentActor() actor: Actor, @Param("id") billId: string): Promise<{ bill: BillView }> {
    try {
      return { bill: await matchSupplierBill(this.db, actor, billId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Post("supplier-bills/:id/accept")
  async acceptBill(@CurrentActor() actor: Actor, @Param("id") billId: string): Promise<{ bill: BillView }> {
    try {
      return { bill: await acceptSupplierBill(this.db, actor, billId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.accept_difference", "hospital")
  @Post("supplier-bills/:id/accept-difference")
  async acceptDifference(@CurrentActor() actor: Actor, @Param("id") billId: string, @Body() body: unknown): Promise<{ bill: BillView }> {
    const b = parsed(reasonBody, body);
    try {
      return { bill: await acceptBillDifference(this.db, actor, billId, b.reason) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Post("supplier-bills/:id/cancel")
  async cancelBill(@CurrentActor() actor: Actor, @Param("id") billId: string, @Body() body: unknown): Promise<{ bill: BillView }> {
    const b = parsed(reasonBody, body);
    try {
      return { bill: await cancelSupplierBill(this.db, actor, billId, b.reason) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Get("payables")
  async payablesView(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<Payables> {
    const q = parsed(z.object({ vendorId: id.optional() }), query);
    try {
      return await payables(this.db, actor, new Date(), q.vendorId === undefined ? {} : { vendorId: q.vendorId });
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Get("payables/ledger/:vendorId")
  async ledger(@CurrentActor() actor: Actor, @Param("vendorId") vendorId: string, @Query() query: unknown): Promise<SupplierLedger> {
    const q = parsed(z.object({ from: dateStr.optional(), to: dateStr.optional() }), query);
    try {
      return await supplierLedger(this.db, actor, vendorId, { from: q.from ?? null, to: q.to ?? null });
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.payments.prepare", "hospital")
  @Get("payment-runs/plan")
  async runPlan(): Promise<PaymentPlan> {
    try {
      return await planPaymentRun(this.db, new Date());
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Get("payment-runs")
  async runs(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ runs: RunSummary[] }> {
    const q = parsed(z.object({ status: z.string().max(200).optional() }), query);
    const statuses = q.status === undefined ? undefined : q.status.split(",").map((x) => parsed(runStatuses, x) as RunStatus);
    try {
      return { runs: await listPaymentRuns(this.db, actor, statuses === undefined ? {} : { statuses }) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.bills.manage", "hospital")
  @Get("payment-runs/:id")
  async run(@CurrentActor() actor: Actor, @Param("id") runId: string): Promise<{ run: RunView }> {
    try {
      return { run: await getPaymentRun(this.db, actor, runId) };
    } catch (e) { toHttp(e); }
  }

  /** The owner opens the run they are asked to authorise: the same read, behind the approver's grant. */
  @RequirePermission("approvals.requests.decide", "hospital")
  @Get("payment-runs/:id/for-approval")
  async runForApproval(@CurrentActor() actor: Actor, @Param("id") runId: string): Promise<{ run: RunView }> {
    try {
      return { run: await getPaymentRun(this.db, actor, runId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.payments.prepare", "hospital")
  @Post("payment-runs")
  async createRun(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ run: RunView }> {
    const b = parsed(runBody, body);
    try {
      return { run: await createPaymentRun(this.db, actor, b, { source: "manual" }) };
    } catch (e) { toHttp(e); }
  }

  /** The person's press of "make the draft": the agent's plan as a DRAFT run. */
  @RequirePermission("materials.payments.prepare", "hospital")
  @Post("payment-runs/draft")
  async draftRun(@CurrentActor() actor: Actor): Promise<{ run: RunView }> {
    try {
      return { run: await draftPaymentRun(this.db, actor) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.payments.prepare", "hospital")
  @Patch("payment-runs/:id")
  async updateRun(@CurrentActor() actor: Actor, @Param("id") runId: string, @Body() body: unknown): Promise<{ run: RunView }> {
    const b = parsed(runPatchBody, body);
    try {
      return { run: await updatePaymentRun(this.db, actor, runId, b) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.payments.prepare", "hospital")
  @Post("payment-runs/:id/submit")
  async submitRun(@CurrentActor() actor: Actor, @Param("id") runId: string): Promise<{ run: RunView }> {
    try {
      return { run: await submitPaymentRun(this.db, actor, runId) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("approvals.requests.decide", "hospital")
  @Post("payment-runs/:id/decision")
  async decideRun(@CurrentActor() actor: Actor, @Param("id") runId: string, @Body() body: unknown): Promise<{ run: RunView }> {
    const b = parsed(decisionBody, body);
    try {
      return { run: await decidePaymentRun(this.db, actor, runId, b.verdict, b.note) };
    } catch (e) { toHttp(e); }
  }

  @RequirePermission("materials.payments.prepare", "hospital")
  @Post("payment-runs/:id/cancel")
  async cancelRun(@CurrentActor() actor: Actor, @Param("id") runId: string, @Body() body: unknown): Promise<{ run: RunView }> {
    const b = parsed(reasonBody, body);
    try {
      return { run: await cancelPaymentRun(this.db, actor, runId, b.reason) };
    } catch (e) { toHttp(e); }
  }

  /** One vendor on an authorised run paid. The SoD engine first, on `db`, so an authoriser's attempt is recorded. */
  @RequirePermission("materials.payments.record", "hospital")
  @Post("payment-runs/:id/vendors/:vendorId/pay")
  async recordPayment(
    @CurrentActor() actor: Actor, @Param("id") runId: string, @Param("vendorId") vendorId: string, @Body() body: unknown,
  ): Promise<{ run: RunView }> {
    const b = parsed(paymentBody, body);
    try {
      await assertNotRunAuthoriser(this.db, actor, runId);
      return { run: await recordVendorPayment(this.db, actor, runId, vendorId, { mode: b.mode as (typeof PAYMENT_MODES)[number], reference: b.reference ?? null, paidOn: b.paidOn ?? null }) };
    } catch (e) { toHttp(e); }
  }
}
