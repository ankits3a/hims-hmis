import { and, asc, desc, eq, inArray, isNull, lte, ne, notInArray, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { appendEvent } from "../../kernel/events/append";
import {
  grnLines, grns, itemBarcodes, itemPriceRegulations, itemUoms, items, purchaseOrderLines, purchaseOrders, stockBatches, vendorItemRates,
} from "../../kernel/db/schema";
import { medicineExists } from "../formulary";
import { MaterialsError } from "./errors";
import { itemApprovalDecided, itemRegistered, itemUomReplaced, itemUpdated } from "./events";
import type { AnyColumn, SQL } from "drizzle-orm";
import type { UomRow } from "./uom";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

export type ItemRow = typeof items.$inferSelect;
export type ItemUomRow = typeof itemUoms.$inferSelect;
export type ItemBarcodeRow = typeof itemBarcodes.$inferSelect;
export type PriceRegulationRow = typeof itemPriceRegulations.$inferSelect;

/** An item as the admin surfaces read it: the row plus what it is measured and scanned in. */
export type ItemWithUoms = ItemRow & { uoms: ItemUomRow[]; barcodes: ItemBarcodeRow[] };

/** The `billing/sessions.ts` helper, same shape: a raw 23505 under a race becomes a typed refusal. */
function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "23505";
}

/**
 * PLAN 14 T3 — the item master.
 *
 * Every writer takes `(tx, actor, …)` and appends its event inside the SAME transaction as the row
 * it describes (the `formulary/masters.ts` and `opd/masters.ts` shape). The reads at the bottom
 * take a `Db` and are what the controller (T8) and the GRN gate (T6) build on.
 *
 * ═══ DD3 IS VALIDATED IN CODE **AND** BY A CHECK, AND BOTH ARE NEEDED (A1) ═══
 *
 * `items_class_formulary_ck` makes `(class = 'drug') = (formulary_medicine_id IS NOT NULL)` a
 * database fact, defending every write path including raw SQL in a future migration. What it cannot
 * do is tell a SCREEN what went wrong: a constraint violation surfaces as
 * `items_class_formulary_ck` and a 500, which is a string no storekeeper can act on. So the rule is
 * ALSO checked here, first, and refused with `drug_needs_medicine` / `non_drug_has_medicine` —
 * codes the controller maps to a 409 and the screen renders as a sentence.
 *
 * **A1's mutant is a validator that checks only one direction**, and the direction it would drop is
 * the non-obvious one: a `consumable` pointing at a medicine. That reads harmless — the row has
 * MORE information, not less — and it is the one that would put a glove in the drug interaction
 * checker's blast radius the day something joins on that column. Its discriminating input is
 * therefore a non-drug item WITH a medicine, not a drug without one: both implementations refuse
 * the latter and only the error text differs.
 *
 * ═══ ONE UOM PER ITEM HAS MULTIPLIER 1, AND IT IS `base_uom` (A3) ═══
 *
 * This invariant cannot be a foreign key in either direction (see `schema/materials.ts`'s header on
 * `items.base_uom`), so it lives here: `registerItem` creates the base row itself, and `addItemUom`
 * refuses any second row with multiplier 1. A3's mutant accepts any positive multiplier, which
 * gives an item two bases — and then `toBase` has two answers depending on which row it finds
 * first, silently, for ever.
 */

/**
 * The item, or `unknown_item`. Used by every writer below and by T6's gate.
 *
 * PHARMACY P6 — and never an item that was MERGED into another (`item-merge.ts`): a merged item is
 * history, and a new unit, barcode, price or edit on it would be a second live record of one thing —
 * the duplicate the merge retired. The survivor is named so the person edits that instead.
 */
async function requireItem(tx: Tx, itemId: string): Promise<ItemRow> {
  const rows = await tx.select().from(items).where(eq(items.id, itemId));
  const row = rows[0];
  if (row === undefined) throw new MaterialsError("unknown_item", `item ${itemId} not found`);
  if (row.mergedIntoItemId !== null) await refuseMerged(tx, [row], "editing it");
  return row;
}

/** `item_merged`, naming the survivor of the first merged item among `rows` — one read, only on refusal. */
async function refuseMerged(db: Db | Tx, rows: readonly ItemRow[], doing: string): Promise<void> {
  const merged = rows.find((r) => r.mergedIntoItemId !== null);
  if (merged === undefined) return;
  const [survivor] = await db.select({ id: items.id, code: items.code, name: items.name }).from(items).where(eq(items.id, merged.mergedIntoItemId!));
  throw new MaterialsError(
    "item_merged",
    `item ${merged.code} was merged into ${survivor?.code ?? "another item"}${survivor === undefined ? "" : ` (${survivor.name})`} — use that item; ${doing} is refused for a merged item`,
    { itemId: merged.id, itemCode: merged.code, survivorItemId: merged.mergedIntoItemId, survivorCode: survivor?.code ?? null, survivorName: survivor?.name ?? null },
  );
}

/**
 * PHARMACY P6 — the refusal every NEW use of an item asks (an order line, a receipt, a level): an item
 * merged into another is not ordered, received or levelled; the survivor is. Unknown ids are the
 * caller's own refusal to make.
 */
export async function assertNotMerged(db: Db | Tx, itemIds: readonly string[], doing: string): Promise<void> {
  const wanted = [...new Set(itemIds)].filter((x) => x !== "");
  if (wanted.length === 0) return;
  const rows = await db.select().from(items).where(and(inArray(items.id, wanted), sql`${items.mergedIntoItemId} is not null`));
  await refuseMerged(db, rows, doing);
}

// ═══════════════════ #1069 — A NEW DRUG WAITS FOR A SECOND LOOK ═══════════════════
//
// The pharmacy's new-drug sheet, its price-list import and its invoice grid make an item `pending`
// (`registerItem` `pendingApproval`). It may be received and shelved — the goods are here — but nothing
// sells, dispenses, adds to a ticket or orders it until somebody other than the person who asked approves
// it (`decideItemApproval`, called by the pharmacy's approval act). The ordering door is this module's:
// `purchase-orders.ts` refuses a pending item through `refusePendingItems`.

export const ITEM_APPROVAL_SOURCES = ["new_drug_sheet", "price_list", "invoice_grid"] as const;
export type ItemApprovalSource = (typeof ITEM_APPROVAL_SOURCES)[number];

/** `item_pending_approval` for the first pending item among `rows`, naming it and what was refused. */
export function refusePendingItems(rows: readonly Pick<ItemRow, "id" | "code" | "name" | "approvalState">[], doing: string): void {
  const pending = rows.find((r) => r.approvalState === "pending");
  if (pending === undefined) return;
  throw new MaterialsError(
    "item_pending_approval",
    `${pending.name} (${pending.code}) is a new item waiting for approval — ${doing} waits until the pharmacy in-charge or the materials head approves it`,
    { itemId: pending.id, itemCode: pending.code, itemName: pending.name },
  );
}

/**
 * Writes the decision on a PENDING item: approved, or turned away (`rejected`, made inactive in the same write). The
 * four-eyes rule and the completeness rule are the caller's (the pharmacy's approval act holds the right and the
 * data); this refuses only an item that is not pending, under a row lock so two approvers cannot both decide it.
 */
export async function decideItemApproval(
  tx: Tx, actor: Actor, itemId: string, decision: { state: "approved" | "rejected"; note?: string | null; replacedBy?: string | null }, now: Date,
): Promise<ItemRow> {
  const [row] = await tx.select().from(items).where(eq(items.id, itemId)).for("update");
  if (row === undefined) throw new MaterialsError("unknown_item", `item ${itemId} not found`);
  if (row.approvalState !== "pending") {
    throw new MaterialsError("item_not_pending", `${row.name} (${row.code}) is not waiting for approval — it is ${row.approvalState}`, {
      itemId, approvalState: row.approvalState,
    });
  }
  const note = decision.note?.trim() ?? null;
  const [out] = await tx.update(items).set({
    approvalState: decision.state, approvalDecidedBy: actor.id, approvalDecidedAt: now, approvalNote: note === "" ? null : note,
    ...(decision.state === "rejected" ? { active: false } : {}),
    updatedBy: actor.id, updatedAt: now,
  }).where(eq(items.id, itemId)).returning();
  await appendEvent(tx, itemApprovalDecided.make({
    payload: { itemId, decision: decision.state, note: note === "" ? null : note, replacedBy: decision.replacedBy ?? null }, actor, correlationId: itemId, occurredAt: now,
  }));
  return out!;
}

// ═══════════════════ PHARMACY P6 — READING THROUGH A MERGE ═══════════════════
//
// A merged item's history stays written against its own id (the plan doc's "Item merge as built").
// Every read that aggregates by item over HISTORY therefore resolves it: `survivorsOf` maps an id to
// the item it now stands under (itself when never merged), and `withMergedAliases` widens a set of
// items to the ids whose history each stands for. `items.merged_into_item_id` is always ONE hop — a
// survivor merged later re-points the items merged into it in the same act — so neither walks a chain.

/** id → the item it resolves to: its survivor when merged, else itself. An unknown id maps to itself. */
export async function survivorsOf(db: Db | Tx, itemIds: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(itemIds)].filter((x) => x !== "");
  const out = new Map(wanted.map((id) => [id, id] as const));
  if (wanted.length === 0) return out;
  const rows = await db.select({ id: items.id, into: items.mergedIntoItemId }).from(items)
    .where(and(inArray(items.id, wanted), sql`${items.mergedIntoItemId} is not null`));
  for (const r of rows) if (r.into !== null) out.set(r.id, r.into);
  return out;
}

/**
 * The ids to READ for these items: each id itself plus every item merged into it, and `standsFor`
 * mapping each read id back to the asked id it counts under. Two ids asked separately never share a
 * merged item (one hop, one survivor).
 */
export async function withMergedAliases(
  db: Db | Tx, itemIds: readonly string[],
): Promise<{ ids: string[]; standsFor: Map<string, string> }> {
  const wanted = [...new Set(itemIds)].filter((x) => x !== "");
  const standsFor = new Map(wanted.map((id) => [id, id] as const));
  if (wanted.length === 0) return { ids: [], standsFor };
  const rows = await db.select({ id: items.id, into: items.mergedIntoItemId }).from(items).where(inArray(items.mergedIntoItemId, wanted));
  for (const r of rows) if (r.into !== null && !standsFor.has(r.id)) standsFor.set(r.id, r.into);
  return { ids: [...standsFor.keys()], standsFor };
}

/**
 * One PHYSICAL batch across merges: this batch, plus — when its item is a survivor — the batches of the
 * same number and ownership under the items merged into it, which is where the merge moved its stock
 * from. A recall's callback list reads the whole lineage: a patient dispensed the batch before the
 * merge is still a patient who took it.
 */
export async function batchLineage(db: Db | Tx, batchId: string): Promise<string[]> {
  const [b] = await db.select({ itemId: stockBatches.itemId, batchNo: stockBatches.batchNo, ownership: stockBatches.ownership })
    .from(stockBatches).where(eq(stockBatches.id, batchId));
  if (b === undefined) return [batchId];
  const aliases = (await withMergedAliases(db, [b.itemId])).ids.filter((id) => id !== b.itemId);
  if (aliases.length === 0) return [batchId];
  const same = await db.select({ id: stockBatches.id }).from(stockBatches).where(and(
    inArray(stockBatches.itemId, aliases), sql`lower(${stockBatches.batchNo}) = ${b.batchNo.trim().toLowerCase()}`, eq(stockBatches.ownership, b.ownership),
  ));
  return [batchId, ...same.map((x) => x.id)];
}

/**
 * DD3, BOTH DIRECTIONS, in one place so no caller can implement half of it (A1).
 *
 * Written as a comparison of two booleans rather than as two `if`s for the same reason the CHECK is:
 * that shape cannot be half-implemented. The two branches differ only in which error they name, and
 * naming them differently is the whole point — "this drug has no medicine" and "this glove has one"
 * are different mistakes with different fixes.
 */
async function assertDrugMedicinePairing(
  tx: Tx,
  itemClass: string,
  formularyMedicineId: string | null,
): Promise<void> {
  const isDrug = itemClass === "drug";
  const hasMedicine = formularyMedicineId !== null;
  if (isDrug && !hasMedicine) {
    throw new MaterialsError(
      "drug_needs_medicine",
      "a drug-class item must name the formulary medicine it stocks — composition, salts and the " +
        "schedule flag live there and are never copied onto the item (DD3)",
    );
  }
  if (!isDrug && hasMedicine) {
    throw new MaterialsError(
      "non_drug_has_medicine",
      `an item of class "${itemClass}" must NOT name a formulary medicine — only drug-class items ` +
        "stock one (DD3)",
      { itemClass },
    );
  }
  // Only now is the id worth resolving: a drug that named a medicine which does not exist would
  // otherwise fail on the FOREIGN KEY with a constraint name rather than a code.
  if (hasMedicine) {
    if (!await medicineExists(tx, formularyMedicineId)) {
      throw new MaterialsError(
        "unknown_item",
        `formulary medicine ${formularyMedicineId} not found — register the medicine in the ` +
          "formulary before stocking it as an item (16a)",
        { formularyMedicineId },
      );
    }
  }
}

export type RegisterItemInput = {
  code: string;
  name: string;
  class: string;
  baseUom: string;
  batchTracked: boolean;
  formularyMedicineId?: string | null;
  hsnCode?: string | null;
  gstRateBps?: number | null;
  serialTracked?: boolean;
  storageClass?: string;
  shelfLifeDays?: number | null;
  abcClass?: string | null;
  vedClass?: string | null;
  /** GAP CLOSURE A2 — the marketer on the pack, the usual supplier's lead time, and the NABH safety flags. */
  manufacturer?: string | null;
  /** The marketer on the pack, when it is not the maker (owner 2026-10-02). */
  marketedBy?: string | null;
  /** What the pack prints (owner 2026-10-02): the maker's licence, the pharmacopoeia, the LASA warning text, "store below" in °C. */
  mfgLicenceNo?: string | null;
  pharmacopoeia?: string | null;
  lasaNote?: string | null;
  storageMaxC?: number | null;
  leadTimeDays?: number | null;
  lasa?: boolean;
  highAlert?: boolean;
  /** Additional units BEYOND the base. The base row is created by this function, never passed in. */
  uoms?: { uom: string; toBaseMultiplier: number; isPurchaseUom?: boolean; isIssueUom?: boolean }[];
  barcodes?: { code: string; packUom: string; vendorId?: string | null }[];
  /**
   * #1069 — a new drug that waits for a second look (`items.approval_state = 'pending'`): the door it came in by and
   * when. The actor is who asked. Absent, the item is approved as every item always was.
   */
  pendingApproval?: { source: ItemApprovalSource; at: Date };
};

/**
 * Creates the item, its BASE UoM row (multiplier 1, named `baseUom`), any additional units and any
 * barcodes — one transaction, one `item.registered`.
 *
 * The base row is created HERE rather than accepted from the caller, and that is A3's structural
 * half: a caller who could pass the base row could pass one whose multiplier is not 1, or name it
 * something other than `base_uom`, and the invariant would depend on every caller remembering.
 */
export async function registerItem(
  tx: Tx,
  actor: Actor,
  input: RegisterItemInput,
): Promise<{ itemId: string }> {
  const medicineId = input.formularyMedicineId ?? null;
  await assertDrugMedicinePairing(tx, input.class, medicineId);

  const itemId = newId();
  const baseUom = input.baseUom.trim();
  if (baseUom === "") {
    throw new MaterialsError("base_uom_required", "an item must name the unit its ledger counts in (DD7)");
  }

  try {
    await tx.insert(items).values({
      id: itemId, code: input.code, name: input.name, class: input.class,
      formularyMedicineId: medicineId,
      hsnCode: input.hsnCode ?? null, gstRateBps: input.gstRateBps ?? null,
      baseUom, batchTracked: input.batchTracked,
      serialTracked: input.serialTracked ?? false,
      storageClass: input.storageClass ?? "ambient",
      shelfLifeDays: input.shelfLifeDays ?? null,
      abcClass: input.abcClass ?? null, vedClass: input.vedClass ?? null,
      manufacturer: input.manufacturer ?? null, marketedBy: input.marketedBy ?? null,
      mfgLicenceNo: input.mfgLicenceNo ?? null, pharmacopoeia: input.pharmacopoeia ?? null,
      lasaNote: input.lasaNote ?? null, storageMaxC: input.storageMaxC ?? null, leadTimeDays: input.leadTimeDays ?? null,
      lasa: input.lasa ?? false, highAlert: input.highAlert ?? false,
      ...(input.pendingApproval === undefined ? {} : {
        approvalState: "pending", approvalSource: input.pendingApproval.source, approvalAskedBy: actor.id, approvalAskedAt: input.pendingApproval.at,
      }),
      createdBy: actor.id, updatedBy: actor.id,
    });
  } catch (e) {
    // `items_code_lower_ux` is an EXPRESSION index, so there is no `onConflictDoNothing` target to
    // name — the refusal is read off the violation (the `formulary/masters.ts` precedent).
    if (isUniqueViolation(e)) {
      throw new MaterialsError("duplicate_code", `an item with code "${input.code}" already exists`);
    }
    throw e;
  }

  // THE BASE ROW, ALWAYS, AND FIRST. Multiplier 1 by construction.
  await tx.insert(itemUoms).values({
    id: newId(), itemId, uom: baseUom, toBaseMultiplier: 1,
    isPurchaseUom: false, isIssueUom: true,
  });

  for (const u of input.uoms ?? []) {
    await addItemUom(tx, actor, itemId, u, { skipEvent: true });
  }
  for (const b of input.barcodes ?? []) {
    await addBarcode(tx, actor, itemId, b, { skipEvent: true });
  }

  await appendEvent(tx, itemRegistered.make({
    payload: {
      itemId, code: input.code, name: input.name, itemClass: input.class,
      baseUom, formularyMedicineId: medicineId,
    },
    actor, correlationId: itemId,
  }));
  return { itemId };
}

/**
 * Patches the item. **`class` and `formularyMedicineId` may move together and are re-validated as a
 * PAIR** — changing one without the other is exactly the state DD3 forbids, and a patch that
 * validated only the supplied field would let it through.
 *
 * `base_uom` is deliberately NOT patchable. Changing it would silently reinterpret every
 * `qty_base` already in the ledger — a strip becoming a tablet turns 100 into 100 of a different
 * thing — and there is no honest in-place fix. A new base unit is a new item.
 */
export async function updateItem(
  tx: Tx,
  actor: Actor,
  itemId: string,
  patch: {
    name?: string; class?: string; formularyMedicineId?: string | null;
    hsnCode?: string | null; gstRateBps?: number | null; serialTracked?: boolean;
    storageClass?: string; shelfLifeDays?: number | null;
    abcClass?: string | null; vedClass?: string | null; active?: boolean;
    manufacturer?: string | null; marketedBy?: string | null; leadTimeDays?: number | null; lasa?: boolean; highAlert?: boolean;
    mfgLicenceNo?: string | null; pharmacopoeia?: string | null; lasaNote?: string | null; storageMaxC?: number | null;
  },
): Promise<void> {
  const existing = await requireItem(tx, itemId);
  const changed = Object.keys(patch).filter((k) => patch[k as keyof typeof patch] !== undefined);
  if (changed.length === 0) return;

  // The pair, re-validated against the RESULT rather than against the patch.
  const nextClass = patch.class ?? existing.class;
  const nextMedicine = patch.formularyMedicineId === undefined
    ? existing.formularyMedicineId
    : patch.formularyMedicineId;
  await assertDrugMedicinePairing(tx, nextClass, nextMedicine);

  await tx.update(items)
    .set({ ...patch, updatedBy: actor.id, updatedAt: new Date() })
    .where(eq(items.id, itemId));
  await appendEvent(tx, itemUpdated.make({ payload: { itemId, changed }, actor, correlationId: itemId }));
}

/**
 * Adds a unit of measure to an item. **Refuses a SECOND row with multiplier 1** (A3) and refuses a
 * multiplier 1 whose name is not the item's `base_uom` — the two halves of one invariant.
 *
 * `skipEvent` exists only for `registerItem`, which emits ONE `item.registered` covering everything
 * it created; without it a five-unit item would append six events describing one act.
 */
export async function addItemUom(
  tx: Tx,
  actor: Actor,
  itemId: string,
  input: { uom: string; toBaseMultiplier: number; isPurchaseUom?: boolean; isIssueUom?: boolean },
  opts: { skipEvent?: boolean } = {},
): Promise<{ itemUomId: string }> {
  const item = await requireItem(tx, itemId);
  const uom = input.uom.trim();

  if (!Number.isSafeInteger(input.toBaseMultiplier) || input.toBaseMultiplier <= 0) {
    throw new MaterialsError(
      "unknown_uom",
      `a unit's multiplier must be a positive integer, got ${String(input.toBaseMultiplier)}`,
      { uom, multiplier: input.toBaseMultiplier },
    );
  }

  // A3, and it is stated as one rule with two failing shapes rather than two rules, because the
  // mutant this kills is a validator that implements the easy half. The BASE unit is defined by
  // `items.base_uom`; a multiplier of 1 is what "base" MEANS; so the two must agree in both
  // directions or the item has two bases (or a base that converts to something else).
  const isBaseName = uom.toLowerCase() === item.baseUom.trim().toLowerCase();
  if (input.toBaseMultiplier === 1 && !isBaseName) {
    throw new MaterialsError(
      "base_uom_required",
      `"${uom}" cannot have a multiplier of 1: this item's base unit is "${item.baseUom}", and a ` +
        "second unit equal to the base gives every conversion two answers (DD7, A3)",
      { uom, baseUom: item.baseUom },
    );
  }
  if (isBaseName && input.toBaseMultiplier !== 1) {
    throw new MaterialsError(
      "base_uom_required",
      `"${uom}" IS this item's base unit, so its multiplier must be 1, not ${String(input.toBaseMultiplier)}`,
      { uom, multiplier: input.toBaseMultiplier },
    );
  }

  const itemUomId = newId();
  try {
    await tx.insert(itemUoms).values({
      id: itemUomId, itemId, uom,
      toBaseMultiplier: input.toBaseMultiplier,
      isPurchaseUom: input.isPurchaseUom ?? false,
      isIssueUom: input.isIssueUom ?? false,
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw new MaterialsError("duplicate_code", `item ${itemId} already has a unit named "${uom}"`);
    }
    throw e;
  }
  if (opts.skipEvent !== true) {
    await appendEvent(tx, itemUpdated.make({
      payload: { itemId, changed: ["uoms"] }, actor, correlationId: itemId,
    }));
  }
  return { itemUomId };
}

/**
 * #1047 — **A PACK UNIT CORRECTED, not added.** The starter list made every strip a `strip10`; the real pack
 * is a strip of 15. `addItemUom` can only add, so the wrong pack stayed beside the right one and the desk and
 * the bill could each pick either. This replaces it IN PLACE — the same `item_uoms` row takes the new name and
 * multiplier, keeping its purchase/issue flags — and is on the record old → new (`item.uom_replaced`).
 *
 * **Only while nothing counts or prices in the old pack** (`pack_in_use`, naming what does): a stock batch whose
 * MRP is printed on it, a GRN line (captured or posted, not cancelled) received or priced in it, or an open
 * purchase order line ordered in it. Each of those copied the multiplier as a fact about a pack that existed; once
 * any exists, the right act is a NEW pack (`addItemUom`). With no stock on the books this needs no approval —
 * the precondition is the control (spec #1047; an approval per item would be 251 approvals at go-live).
 *
 * What only NAMES the pack moves with it: barcodes printed on it (updated), and the current price regulation and
 * open vendor rates (re-issued under the new name, effective now, same paise — both tables keep their history as
 * rows). The base unit is never replaced, and a multiplier of 1 is the base's alone (A3). Gated by the route
 * on `materials.items.manage`.
 */
export async function replaceItemUom(
  tx: Tx,
  actor: Actor,
  itemId: string,
  input: { fromUom: string; uom: string; toBaseMultiplier: number },
  now: Date = new Date(),
): Promise<{ itemUomId: string; repointed: string[] }> {
  const item = await requireItem(tx, itemId);
  const fromKey = input.fromUom.trim().toLowerCase();
  const uom = input.uom.trim();
  const uoms = await tx.select().from(itemUoms).where(eq(itemUoms.itemId, itemId));
  const old = uoms.find((u) => u.uom.trim().toLowerCase() === fromKey);
  if (old === undefined) {
    throw new MaterialsError("unknown_uom", `"${input.fromUom}" is not one of this item's units`, { fromUom: input.fromUom, known: uoms.map((u) => u.uom) });
  }
  if (old.toBaseMultiplier === 1 || fromKey === item.baseUom.trim().toLowerCase()) {
    throw new MaterialsError("base_uom_required", `"${old.uom}" is this item's base unit; the unit the ledger counts in is never replaced`, { uom: old.uom });
  }
  if (uom === "" || uom.length > 32) throw new MaterialsError("unknown_uom", "a pack unit is named in 1 to 32 characters", { uom });
  if (!Number.isSafeInteger(input.toBaseMultiplier) || input.toBaseMultiplier <= 1) {
    throw new MaterialsError("base_uom_required", `a pack holds more than one ${item.baseUom}; got ${String(input.toBaseMultiplier)} (only the base unit is 1)`, {
      uom, multiplier: input.toBaseMultiplier,
    });
  }
  if (uom.toLowerCase() === item.baseUom.trim().toLowerCase()) {
    throw new MaterialsError("base_uom_required", `"${uom}" IS this item's base unit, so it cannot name a pack of ${String(input.toBaseMultiplier)}`, { uom });
  }
  if (uoms.some((u) => u.id !== old.id && u.uom.trim().toLowerCase() === uom.toLowerCase())) {
    throw new MaterialsError("duplicate_code", `item ${item.code} already has a unit named "${uom}"`, { uom });
  }

  // ── what still counts or prices in the old pack ──
  const sameUom = (col: AnyColumn): SQL => sql`lower(trim(${col})) = ${fromKey}`;
  // Each blocker once (walk 2026-11-13: a GRN with a paid and a free line was named twice).
  const batches = await tx.selectDistinct({ batchNo: stockBatches.batchNo }).from(stockBatches)
    .where(and(eq(stockBatches.itemId, itemId), sameUom(stockBatches.mrpUom))).limit(5);
  const receipts = await tx.selectDistinct({ grnNo: grns.grnNo, status: grns.status }).from(grnLines).innerJoin(grns, eq(grns.id, grnLines.grnId))
    .where(and(eq(grnLines.itemId, itemId), ne(grns.status, "cancelled"), sql`(${sameUom(grnLines.uom)} or ${sameUom(grnLines.mrpUom)})`)).limit(5);
  const orders = await tx.selectDistinct({ poNo: purchaseOrders.poNo }).from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.purchaseOrderId))
    .where(and(eq(purchaseOrderLines.itemId, itemId), notInArray(purchaseOrders.status, ["received", "cancelled"]), sameUom(purchaseOrderLines.uom))).limit(5);
  if (batches.length > 0 || receipts.length > 0 || orders.length > 0) {
    const what = [
      ...batches.map((b) => `batch ${b.batchNo}`), ...receipts.map((r) => `GRN ${r.grnNo} (${r.status})`), ...orders.map((o) => `order ${o.poNo}`),
    ];
    throw new MaterialsError(
      "pack_in_use",
      `${old.uom} is in use (${what.join(", ")}) — it cannot be corrected now; add ${uom} as a new pack instead`,
      { uom: old.uom, batches: batches.map((b) => b.batchNo), grns: receipts.map((r) => r.grnNo), purchaseOrders: orders.map((o) => o.poNo) },
    );
  }

  // ── the correction, and what only names the pack moving with it ──
  await tx.update(itemUoms).set({ uom, toBaseMultiplier: input.toBaseMultiplier }).where(eq(itemUoms.id, old.id));
  const repointed: string[] = [];
  const codes = await tx.update(itemBarcodes).set({ packUom: uom })
    .where(and(eq(itemBarcodes.itemId, itemId), sql`lower(trim(${itemBarcodes.packUom})) = ${fromKey}`)).returning({ id: itemBarcodes.id });
  if (codes.length > 0) repointed.push("barcodes");
  const reg = await effectiveRegulation(tx, itemId, now);
  if (reg !== undefined && reg.mrpUom !== null && reg.mrpUom.trim().toLowerCase() === fromKey) {
    await tx.insert(itemPriceRegulations).values({
      id: newId(), itemId, mrpDefaultPaise: reg.mrpDefaultPaise, mrpUom: uom, ceilingPaise: reg.ceilingPaise,
      effectiveFrom: now, gazetteRef: reg.gazetteRef, createdBy: actor.id,
    });
    repointed.push("price_regulation");
  }
  const rates = await tx.select().from(vendorItemRates)
    .where(and(eq(vendorItemRates.itemId, itemId), isNull(vendorItemRates.endedAt), sql`lower(trim(${vendorItemRates.uom})) = ${fromKey}`));
  for (const r of rates) {
    await tx.update(vendorItemRates).set({ endedAt: now, endedBy: actor.id }).where(eq(vendorItemRates.id, r.id));
    await tx.insert(vendorItemRates).values({
      id: newId(), vendorId: r.vendorId, itemId: r.itemId, uom, multiplier: input.toBaseMultiplier, ratePaise: r.ratePaise,
      gstRateBps: r.gstRateBps, mrpPaise: r.mrpPaise, validFrom: r.validFrom, validTo: r.validTo, source: r.source, createdBy: actor.id,
    });
  }
  if (rates.length > 0) repointed.push("vendor_rates");

  await appendEvent(tx, itemUomReplaced.make({
    payload: {
      itemId, from: { uom: old.uom, toBaseMultiplier: old.toBaseMultiplier }, to: { uom, toBaseMultiplier: input.toBaseMultiplier }, repointed,
    },
    actor, correlationId: itemId,
  }));
  return { itemUomId: old.id, repointed };
}

/**
 * #1047 — **WHETHER A PACK CROSSES THE COUNTER**, set on the record. The counter's pack is read from this flag
 * (`@hmis/contracts` `counterPackOf`: the smallest issue pack), so a strip of 10 still flagged beside the counted
 * strip of 15 sells strips of 10. A pack kept only for what already uses it (`replaceItemUom`'s `pack_in_use`) stops
 * being an issue pack here. The base unit is always issued (a loose tablet) and is never changed (`base_uom_required`).
 * Gated by the caller on `materials.items.manage`, as `addItemUom`.
 */
export async function setIssueUom(tx: Tx, actor: Actor, itemId: string, input: { uom: string; isIssueUom: boolean }): Promise<void> {
  const item = await requireItem(tx, itemId);
  const key = input.uom.trim().toLowerCase();
  const row = (await tx.select().from(itemUoms).where(eq(itemUoms.itemId, itemId))).find((u) => u.uom.trim().toLowerCase() === key);
  if (row === undefined) throw new MaterialsError("unknown_uom", `"${input.uom}" is not one of this item's units`, { uom: input.uom });
  if (row.toBaseMultiplier === 1 || key === item.baseUom.trim().toLowerCase()) {
    throw new MaterialsError("base_uom_required", `"${row.uom}" is this item's base unit; it is always issued`, { uom: row.uom });
  }
  if (row.isIssueUom === input.isIssueUom) return;
  await tx.update(itemUoms).set({ isIssueUom: input.isIssueUom }).where(eq(itemUoms.id, row.id));
  await appendEvent(tx, itemUpdated.make({ payload: { itemId, changed: [`uoms.${row.uom}.is_issue_uom`] }, actor, correlationId: itemId }));
}

/**
 * Adds a barcode. `packUom` must be one of the item's units — a barcode naming a pack the item does
 * not have is a scan that resolves to a quantity nobody can compute.
 */
export async function addBarcode(
  tx: Tx,
  actor: Actor,
  itemId: string,
  input: { code: string; packUom: string; vendorId?: string | null },
  opts: { skipEvent?: boolean } = {},
): Promise<{ barcodeId: string }> {
  await requireItem(tx, itemId);
  const known = await tx.select({ uom: itemUoms.uom, toBaseMultiplier: itemUoms.toBaseMultiplier })
    .from(itemUoms).where(eq(itemUoms.itemId, itemId));
  const wanted = input.packUom.trim().toLowerCase();
  if (!known.some((u) => u.uom.trim().toLowerCase() === wanted)) {
    throw new MaterialsError(
      "unknown_uom",
      `barcode pack unit "${input.packUom}" is not one of this item's units`,
      { packUom: input.packUom, known: known.map((u) => u.uom) },
    );
  }

  const barcodeId = newId();
  try {
    await tx.insert(itemBarcodes).values({
      id: barcodeId, itemId, code: input.code.trim(), packUom: input.packUom.trim(),
      vendorId: input.vendorId ?? null,
    });
  } catch (e) {
    // GLOBAL uniqueness on `lower(code)`: a scanner does not know which item it is about to read,
    // so a code resolving to two items resolves to neither.
    if (isUniqueViolation(e)) {
      throw new MaterialsError("duplicate_code", `barcode "${input.code}" already belongs to an item`);
    }
    throw e;
  }
  if (opts.skipEvent !== true) {
    await appendEvent(tx, itemUpdated.make({
      payload: { itemId, changed: ["barcodes"] }, actor, correlationId: itemId,
    }));
  }
  return { barcodeId };
}

/**
 * Records an effective-dated price regulation for an item — APPEND-ONLY, exactly as
 * `regulated_prices` is (schema/materials.ts's header). A gazette revision is a NEW row; the row
 * history IS the change-control trail.
 */
export async function setPriceRegulation(
  tx: Tx,
  actor: Actor,
  itemId: string,
  input: {
    mrpDefaultPaise?: number | null; mrpUom?: string | null; ceilingPaise?: number | null;
    effectiveFrom: Date; gazetteRef?: string | null;
  },
): Promise<{ regulationId: string }> {
  await requireItem(tx, itemId);
  /**
   * The pair rule again (schema header): paise never travels without its unit.
   *
   * ═══ CLOSE REVIEW M4 — IT APPLIES TO THE CEILING TOO, AND DID NOT ═══
   *
   * Only `mrpDefaultPaise` was checked. A DPCO ceiling entered as `{ ceilingPaise: 800 }` with no
   * `mrpUom` was accepted, and `grn.ts` then FELL BACK TO THE BASE UNIT and read ₹8.00-per-strip
   * as 800 paise per TABLET. **DD8 rule 7 — which DD8 itself calls "the cheapest place to stop"
   * selling above a notified ceiling — failed OPEN by the pack multiplier**, silently, tenfold on
   * a strip of ten. A gate that fails open is worse than no gate, because it is believed.
   */
  if ((input.mrpDefaultPaise ?? null) !== null && (input.mrpUom ?? null) === null) {
    throw new MaterialsError(
      "unknown_uom",
      "an MRP was given with no unit — an MRP is printed on a pack (DD7)",
    );
  }
  if ((input.ceilingPaise ?? null) !== null && (input.mrpUom ?? null) === null) {
    throw new MaterialsError(
      "unknown_uom",
      "a ceiling was given with no unit — a notified ceiling is per pack, and without its unit the "
        + "GRN gate would read it as a per-base-unit figure and fail OPEN (DD8 rule 7)",
    );
  }
  if ((input.mrpUom ?? null) !== null) {
    const known = await tx.select({ uom: itemUoms.uom, toBaseMultiplier: itemUoms.toBaseMultiplier })
      .from(itemUoms).where(eq(itemUoms.itemId, itemId));
    const wanted = (input.mrpUom ?? "").trim().toLowerCase();
    if (!known.some((u) => u.uom.trim().toLowerCase() === wanted)) {
      throw new MaterialsError(
        "unknown_uom", `MRP unit "${input.mrpUom ?? ""}" is not one of this item's units`,
        { mrpUom: input.mrpUom, known: known.map((u) => u.uom) },
      );
    }
  }

  const regulationId = newId();
  await tx.insert(itemPriceRegulations).values({
    id: regulationId, itemId,
    mrpDefaultPaise: input.mrpDefaultPaise ?? null,
    mrpUom: input.mrpUom ?? null,
    ceilingPaise: input.ceilingPaise ?? null,
    effectiveFrom: input.effectiveFrom,
    gazetteRef: input.gazetteRef ?? null,
    createdBy: actor.id,
  });
  await appendEvent(tx, itemUpdated.make({
    payload: { itemId, changed: ["priceRegulation"] }, actor, correlationId: itemId,
  }));
  return { regulationId };
}

// ═══════════════════════════════════════ READS ═══════════════════════════════════════

/**
 * **THE REGULATION IN FORCE AT `at`, AND THE TIE-BREAK IS THE POINT (A4).**
 *
 * `order by effective_from desc, seq desc` — and the second key is not decoration. Two rows can
 * share an `effective_from`: a correction issued the same day as the thing it corrects, or two
 * gazette entries dated to the same midnight. With `effective_from` alone Postgres may return
 * EITHER, and which one it returns can change between plans, between versions, and between a table
 * that fits in memory and one that does not. `seq` is a bigserial, so "the one inserted later"
 * is a total order that exists no matter what.
 *
 * A4's mutant drops the `seq` key, and its discriminating input is two rows with the SAME
 * `effective_from` and different ceilings. **Two rows with different dates cannot discriminate** —
 * both implementations agree whenever the first key is decisive.
 *
 * `at` is the instant to ask ABOUT, never `now()`. T7's A21 turns on this: `material.consumed`
 * carries the ceiling effective at `occurredAt`, and a consumer that passed `now()` would price a
 * three-week-old implant at today's gazette.
 */
export async function effectiveRegulation(
  db: Db | Tx,
  itemId: string,
  at: Date,
): Promise<PriceRegulationRow | undefined> {
  const rows = await db.select().from(itemPriceRegulations)
    .where(and(eq(itemPriceRegulations.itemId, itemId), lte(itemPriceRegulations.effectiveFrom, at)))
    .orderBy(desc(itemPriceRegulations.effectiveFrom), desc(itemPriceRegulations.seq))
    .limit(1);
  return rows[0];
}

/**
 * #1069 — the price regulation in force at `at` for many items at once (`effectiveRegulation`, one query): the latest
 * row effective on or before `at`, ties broken by `seq`. An item with none is absent from the map.
 */
export async function regulationsInForce(db: Db | Tx, itemIds: readonly string[], at: Date): Promise<Map<string, PriceRegulationRow>> {
  const wanted = [...new Set(itemIds)].filter((x) => x !== "");
  const out = new Map<string, PriceRegulationRow>();
  if (wanted.length === 0) return out;
  const rows = await db.select().from(itemPriceRegulations)
    .where(and(inArray(itemPriceRegulations.itemId, wanted), lte(itemPriceRegulations.effectiveFrom, at)))
    .orderBy(asc(itemPriceRegulations.itemId), desc(itemPriceRegulations.effectiveFrom), desc(itemPriceRegulations.seq));
  for (const r of rows) if (!out.has(r.itemId)) out.set(r.itemId, r);
  return out;
}

/** The item plus its units and barcodes, or `undefined`. */
export async function getItem(db: Db | Tx, itemId: string): Promise<ItemWithUoms | undefined> {
  const rows = await db.select().from(items).where(eq(items.id, itemId));
  const row = rows[0];
  if (row === undefined) return undefined;
  const [uoms, barcodes] = await Promise.all([
    db.select().from(itemUoms).where(eq(itemUoms.itemId, itemId)).orderBy(asc(itemUoms.toBaseMultiplier)),
    db.select().from(itemBarcodes).where(eq(itemBarcodes.itemId, itemId)).orderBy(asc(itemBarcodes.code)),
  ]);
  return { ...row, uoms, barcodes };
}

/** The item's units, in the shape `uom.ts` takes. The one read T6's gate needs per line. */
export async function itemUomRows(db: Db | Tx, itemId: string): Promise<UomRow[]> {
  return db.select({ uom: itemUoms.uom, toBaseMultiplier: itemUoms.toBaseMultiplier })
    .from(itemUoms).where(eq(itemUoms.itemId, itemId));
}

/** PHARMACY P4 — every pack unit of the named items, keyed by item: the reorder list rounds to one. */
export async function uomsByItems(
  db: Db | Tx, itemIds: readonly string[],
): Promise<Map<string, { uom: string; toBaseMultiplier: number; isIssueUom: boolean }[]>> {
  const out = new Map<string, { uom: string; toBaseMultiplier: number; isIssueUom: boolean }[]>();
  const wanted = [...new Set(itemIds)];
  if (wanted.length === 0) return out;
  const rows = await db.select({
    itemId: itemUoms.itemId, uom: itemUoms.uom, toBaseMultiplier: itemUoms.toBaseMultiplier, isIssueUom: itemUoms.isIssueUom,
  }).from(itemUoms).where(inArray(itemUoms.itemId, wanted));
  for (const r of rows) out.set(r.itemId, [...(out.get(r.itemId) ?? []), { uom: r.uom, toBaseMultiplier: r.toBaseMultiplier, isIssueUom: r.isIssueUom }]);
  return out;
}

export async function listItems(
  db: Db | Tx,
  filter: { class?: string; active?: boolean; search?: string } = {},
): Promise<ItemRow[]> {
  const clauses = [];
  if (filter.class !== undefined) clauses.push(eq(items.class, filter.class));
  if (filter.active !== undefined) clauses.push(eq(items.active, filter.active));
  if (filter.search !== undefined && filter.search.trim() !== "") {
    const needle = `%${filter.search.trim().toLowerCase()}%`;
    clauses.push(sql`(lower(${items.name}) like ${needle} or lower(${items.code}) like ${needle})`);
  }
  const q = db.select().from(items).orderBy(asc(items.code));
  return clauses.length === 0 ? q : q.where(and(...clauses));
}

/**
 * What a scanner read, resolved. Returns the item AND the pack the code is on, because those are
 * two different facts and the caller needs both: the barcode says WHICH item, `packUom` says how
 * many base units one scan is worth.
 */
export async function resolveBarcode(
  db: Db | Tx,
  code: string,
): Promise<{ itemId: string; packUom: string } | undefined> {
  const rows = await db.select({ itemId: itemBarcodes.itemId, packUom: itemBarcodes.packUom })
    .from(itemBarcodes)
    .where(sql`lower(${itemBarcodes.code}) = ${code.trim().toLowerCase()}`)
    .limit(1);
  return rows[0];
}

/** Several items at once — T6's gate resolves a whole GRN's lines in one round trip. */
export async function itemsByIds(db: Db | Tx, itemIds: string[]): Promise<Map<string, ItemRow>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db.select().from(items).where(inArray(items.id, itemIds));
  return new Map(rows.map((r) => [r.id, r]));
}
