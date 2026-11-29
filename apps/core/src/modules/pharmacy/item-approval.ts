import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { counterPackOf } from "@hmis/contracts";
import { hasPermission } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import { grnLines, grns, items, stockBalances } from "../../kernel/db/schema";
import { medicinesByIds, updateMedicine } from "../formulary";
import {
  addItemUom, decideItemApproval, regulationsInForce, replaceItemUom, setPriceRegulation, similarNames, updateItem, uomsByItems,
} from "../materials";
import { PharmacyError } from "./errors";
import { setItemGstSlab } from "./gst-slab";
import { userNames } from "./queue";
import { setSaleItemActive } from "./sale-items";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { ItemApprovalSource, ItemRow } from "../materials";

/**
 * ═══ CATALOGUE HYGIENE (#1069) — A NEW DRUG WAITS FOR A SECOND LOOK ═══
 *
 * The office's new-drug sheet (`stock-drug.ts` `createStockDrug`), the price-list import and the invoice grid make a
 * drug item in one act, and before this nobody else looked: a brand with the wrong pack, no HSN or a slab typed wrong
 * went straight on sale. Now such an item starts PENDING (`items.approval_state`, written by materials'
 * `registerItem`). It may be captured on a GRN and shelved — the goods are here — but it is not sold, dispensed, added
 * to a ticket or put on an order until it is approved: every one of those gates refuses `item_pending_approval`
 * (`refusePendingItem` below; materials' `refusePendingItems` for an order).
 *
 * ═══ WHO DECIDES, AND WHAT ═══
 *
 * `pharmacy.items.approve` — the pharmacy in-charge and the materials head — and never the person who asked
 * (`item_approval_own_request`, even when they hold the right: the four-eyes rule is the point). Three decisions:
 *   · APPROVE (several green items at once, all or nothing). Approval needs the GST slab, the HSN, the counter pack
 *     (a strip of a loose-dose drug; a bottle IS its pack), the MRP in force and the schedule on the formulary
 *     medicine; `item_approval_incomplete` names what is missing. The approver may correct name, medicine, pack, MRP,
 *     slab, HSN and schedule first (`correctNewItem`; the schedule also needs `formulary.manage`, as the sheet asks).
 *   · USE EXISTING ITEM — a duplicate of an item that exists: with nothing received it is retired (rejected, inactive,
 *     off sale, the existing item named); with stock it goes through the existing merge sheet (`item_has_stock`, the
 *     pair in `detail`), which moves the stock to the item that stays.
 *   · REJECT, with a reason — only with no stock (`item_has_stock`): stock on the shelf is never orphaned.
 *
 * "Stock" is what is waiting to be sold: on hand in any store, plus what an open GRN (captured, at QC, accepted, not
 * yet posted) holds of it.
 */
export const ITEMS_APPROVE_PERMISSION = "pharmacy.items.approve";
/** A new item waiting longer than this joins the office's needs list. */
export const NEW_ITEM_NEEDS_HOURS = 24;

/** The fields approval needs, by the key the screen names them with. */
export type NewItemMissing = "gst_slab" | "hsn" | "counter_pack" | "mrp" | "schedule";

/** The base units counted in loose doses: such a drug needs a pack (a strip) to sell over the counter. */
export const LOOSE_BASE_UNITS: readonly string[] = ["tablet", "capsule"];

export type NewItemRow = {
  itemId: string; code: string; name: string; source: ItemApprovalSource | null;
  askedBy: { id: string; name: string | null }; askedAt: string; ageMinutes: number;
  /** True when the reader asked it — the screen shows it without the approve act. */
  own: boolean;
  medicine: { id: string; name: string; form: string; strength: string | null } | null;
  schedule: string | null;
  baseUom: string;
  /** The counter pack (`counterPackOf`), or null for a drug sold in its base unit. */
  pack: { uom: string; multiplier: number } | null;
  mrpPaise: number | null; mrpUom: string | null;
  gstRateBps: number | null; hsnCode: string | null; storageClass: string;
  /** On hand in every store plus what open GRNs hold, in base units. */
  stockWaitingBase: number;
  missing: NewItemMissing[];
  /** Live approved items that look like this one (same medicine, or a near-identical name): "use existing" candidates. */
  twins: { itemId: string; code: string; name: string }[];
};

async function requireApprover(db: Db | Tx, actor: Actor, doing: string): Promise<void> {
  if (actor.type === "user" && await hasPermission(db, actor.id, ITEMS_APPROVE_PERMISSION, "hospital")) return;
  throw new PharmacyError("permission_denied", `${doing} needs ${ITEMS_APPROVE_PERMISSION} — the pharmacy in-charge or the materials head`, {
    lacking: [ITEMS_APPROVE_PERMISSION],
  });
}

/**
 * THE GATE every door that sells, dispenses, adds to a ticket or orders asks: a pending item is refused, named.
 * `doing` is the act, in the words the refusal reads ("selling it at the walk-in counter").
 */
export function refusePendingItem(item: Pick<ItemRow, "id" | "code" | "name" | "approvalState">, doing: string, detail: Record<string, unknown> = {}): void {
  if (item.approvalState !== "pending") return;
  throw new PharmacyError(
    "item_pending_approval",
    `${item.name} (${item.code}) is a new item waiting for approval — ${doing} waits until the pharmacy in-charge or the materials head approves it`,
    { itemId: item.id, itemCode: item.code, itemName: item.name, ...detail },
  );
}

/** What is waiting to be sold, per item, in base units: on hand anywhere plus what open GRNs hold. */
export async function stockWaitingByItem(db: Db | Tx, itemIds: readonly string[]): Promise<Map<string, number>> {
  const ids = [...new Set(itemIds)];
  const out = new Map<string, number>(ids.map((id) => [id, 0]));
  if (ids.length === 0) return out;
  const [onHand, open] = await Promise.all([
    db.select({ itemId: stockBalances.itemId, n: sql<string>`coalesce(sum(${stockBalances.qtyOnHand}), 0)` }).from(stockBalances)
      .where(inArray(stockBalances.itemId, ids)).groupBy(stockBalances.itemId),
    db.select({
      itemId: grnLines.itemId,
      n: sql<string>`coalesce(sum(case when ${grns.status} in ('accepted', 'partially_accepted') then ${grnLines.qtyAcceptedBase} else ${grnLines.qtyBase} end), 0)`,
    }).from(grnLines).innerJoin(grns, eq(grns.id, grnLines.grnId))
      .where(and(inArray(grnLines.itemId, ids), inArray(grns.status, ["draft", "gate_qc", "accepted", "partially_accepted"])))
      .groupBy(grnLines.itemId),
  ]);
  for (const r of [...onHand, ...open]) out.set(r.itemId, (out.get(r.itemId) ?? 0) + Number(r.n));
  return out;
}

/** What approval still lacks, for each item, read in one pass (inside the deciding transaction when one is given). */
async function missingFor(db: Db | Tx, rows: readonly ItemRow[], now: Date): Promise<Map<string, NewItemMissing[]>> {
  const ids = rows.map((r) => r.id);
  const [uoms, regs, meds] = await Promise.all([
    uomsByItems(db, ids),
    regulationsInForce(db, ids, now),
    medicinesByIds(db, rows.map((r) => r.formularyMedicineId).filter((m): m is string => m !== null)),
  ]);
  const out = new Map<string, NewItemMissing[]>();
  for (const r of rows) {
    const missing: NewItemMissing[] = [];
    if (r.gstRateBps === null) missing.push("gst_slab");
    if ((r.hsnCode ?? "").trim() === "") missing.push("hsn");
    if (LOOSE_BASE_UNITS.includes(r.baseUom.toLowerCase()) && counterPackOf(uoms.get(r.id) ?? []) === null) missing.push("counter_pack");
    if ((regs.get(r.id)?.mrpDefaultPaise ?? null) === null) missing.push("mrp");
    const med = r.formularyMedicineId === null ? undefined : meds.get(r.formularyMedicineId);
    if ((med?.scheduleFlag ?? null) === null) missing.push("schedule");
    out.set(r.id, missing);
  }
  return out;
}

async function pendingItemRows(db: Db | Tx): Promise<ItemRow[]> {
  return db.select().from(items)
    .where(and(eq(items.approvalState, "pending"), eq(items.active, true), sql`${items.mergedIntoItemId} is null`))
    .orderBy(asc(items.approvalAskedAt), asc(items.code));
}

/** The office's needs list: pending items waiting longer than `NEW_ITEM_NEEDS_HOURS`, oldest first. */
export async function newItemsWaiting(db: Db, now: Date): Promise<{ itemId: string; code: string; name: string; askedAt: string }[]> {
  const cut = now.getTime() - NEW_ITEM_NEEDS_HOURS * 3_600_000;
  return (await pendingItemRows(db))
    .filter((r) => r.approvalAskedAt !== null && r.approvalAskedAt.getTime() <= cut)
    .map((r) => ({ itemId: r.id, code: r.code, name: r.name, askedAt: r.approvalAskedAt!.toISOString() }));
}

/** `GET /pharmacy/office/new-items` — the queue at the top of the items view, oldest first. */
export async function newItemsQueue(db: Db, actor: Actor, now: Date): Promise<{ rows: NewItemRow[] }> {
  await requireApprover(db, actor, "reading the new items");
  const rows = await pendingItemRows(db);
  if (rows.length === 0) return { rows: [] };
  const ids = rows.map((r) => r.id);
  const [missing, uoms, regs, meds, stock, names, live] = await Promise.all([
    missingFor(db, rows, now),
    uomsByItems(db, ids),
    regulationsInForce(db, ids, now),
    medicinesByIds(db, rows.map((r) => r.formularyMedicineId).filter((m): m is string => m !== null)),
    stockWaitingByItem(db, ids),
    userNames(db, rows.map((r) => r.approvalAskedBy)),
    db.select({ id: items.id, code: items.code, name: items.name, medicineId: items.formularyMedicineId }).from(items)
      .where(and(eq(items.class, "drug"), eq(items.active, true), eq(items.approvalState, "approved"), sql`${items.mergedIntoItemId} is null`)),
  ]);
  return {
    rows: rows.map((r): NewItemRow => {
      const med = r.formularyMedicineId === null ? undefined : meds.get(r.formularyMedicineId);
      const pack = counterPackOf(uoms.get(r.id) ?? []);
      const reg = regs.get(r.id);
      const askedAt = r.approvalAskedAt ?? r.createdAt;
      return {
        itemId: r.id, code: r.code, name: r.name, source: (r.approvalSource as ItemApprovalSource | null) ?? null,
        askedBy: { id: r.approvalAskedBy ?? r.createdBy, name: names.get(r.approvalAskedBy ?? "") ?? null },
        askedAt: askedAt.toISOString(), ageMinutes: Math.max(0, Math.floor((now.getTime() - askedAt.getTime()) / 60_000)),
        own: actor.id === r.approvalAskedBy,
        medicine: med === undefined ? null : { id: med.id, name: med.brandName, form: med.form, strength: med.strengthLabel },
        schedule: med?.scheduleFlag ?? null, baseUom: r.baseUom,
        pack: pack === null ? null : { uom: pack.uom, multiplier: pack.toBaseMultiplier },
        mrpPaise: reg?.mrpDefaultPaise ?? null, mrpUom: reg?.mrpUom ?? null,
        gstRateBps: r.gstRateBps, hsnCode: r.hsnCode, storageClass: r.storageClass,
        stockWaitingBase: stock.get(r.id) ?? 0, missing: missing.get(r.id) ?? [],
        twins: live.filter((x) => x.id !== r.id && ((x.medicineId !== null && x.medicineId === r.formularyMedicineId) || similarNames(x.name, r.name)))
          .slice(0, 5).map((x) => ({ itemId: x.id, code: x.code, name: x.name })),
      };
    }),
  };
}

/** The pending row, locked, decided by somebody other than the person who asked it. */
async function lockPending(tx: Tx, actor: Actor, itemId: string, doing: string): Promise<ItemRow> {
  const [row] = await tx.select().from(items).where(eq(items.id, itemId)).for("update");
  if (row === undefined) throw new PharmacyError("unknown_item", `item ${itemId} not found`, { itemId });
  if (row.approvalState !== "pending" || !row.active || row.mergedIntoItemId !== null) {
    throw new PharmacyError("item_not_pending", `${row.name} (${row.code}) is not waiting for approval`, { itemId, approvalState: row.approvalState });
  }
  if (row.approvalAskedBy === actor.id) {
    throw new PharmacyError("item_approval_own_request", `${row.name} (${row.code}) was added by you — ${doing} is for the pharmacy in-charge or the materials head, not the person who asked`, {
      itemId,
    });
  }
  return row;
}

/** `POST /pharmacy/office/new-items/approve` — one or several green items, all or nothing. */
export async function approveNewItems(db: Db, actor: Actor, itemIds: readonly string[], now: Date): Promise<{ approved: string[] }> {
  await requireApprover(db, actor, "approving a new item");
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) throw new PharmacyError("invalid_range", "name at least one item to approve");
  if (ids.length > 200) throw new PharmacyError("invalid_range", "at most 200 items at a time");
  return withTx(db, async (tx) => {
    const rows: ItemRow[] = [];
    for (const id of ids) rows.push(await lockPending(tx, actor, id, "approving it"));
    const missing = await missingFor(tx, rows, now);
    const incomplete = rows.map((r) => ({ itemId: r.id, code: r.code, name: r.name, missing: missing.get(r.id) ?? [] })).filter((r) => r.missing.length > 0);
    if (incomplete.length > 0) {
      const first = incomplete[0]!;
      throw new PharmacyError("item_approval_incomplete", `${first.name} (${first.code}) cannot be approved yet — set its ${first.missing.join(", ").replace(/_/g, " ")} first`, {
        items: incomplete,
      });
    }
    for (const r of rows) await decideItemApproval(tx, actor, r.id, { state: "approved" }, now);
    return { approved: rows.map((r) => r.id) };
  });
}

export type NewItemCorrection = {
  name?: string;
  medicineId?: string;
  /** The counter pack: a strip of `multiplier` base units, named `uom`. Replaces the one there, or adds it. */
  pack?: { uom: string; multiplier: number };
  /** The MRP of one counter pack (the base unit when the drug has none), in force from now. */
  mrpPerPackPaise?: number;
  gstRateBps?: number;
  hsnCode?: string;
  schedule?: "H" | "H1" | "X" | "OTC";
};

/**
 * `POST /pharmacy/office/new-items/:id/correct` — the approver puts a pending item right before approving it, in one
 * transaction, through each field's own act. The schedule lives on the formulary medicine (every brand of it), so it
 * also needs `formulary.manage`, as the new-drug sheet asks.
 */
export async function correctNewItem(db: Db, actor: Actor, itemId: string, patch: NewItemCorrection, now: Date): Promise<NewItemRow | null> {
  await requireApprover(db, actor, "correcting a new item");
  if (patch.schedule !== undefined && !(await hasPermission(db, actor.id, "formulary.manage", "hospital"))) {
    throw new PharmacyError("permission_denied", "changing a medicine's schedule also needs formulary.manage — ask the pharmacist in charge", { lacking: ["formulary.manage"] });
  }
  const name = patch.name?.trim().replace(/\s+/g, " ");
  if (name !== undefined && (name.length < 2 || name.length > 200)) throw new PharmacyError("invalid_range", "an item's name is 2 to 200 characters");
  const hsn = patch.hsnCode?.trim();
  if (hsn !== undefined && !/^\d{4,8}$/.test(hsn)) throw new PharmacyError("invalid_range", "an HSN code is 4 to 8 digits");
  if (patch.pack !== undefined && (!Number.isSafeInteger(patch.pack.multiplier) || patch.pack.multiplier < 2 || patch.pack.multiplier > 1000 || patch.pack.uom.trim() === "")) {
    throw new PharmacyError("invalid_range", "a pack names its unit and holds 2 to 1000 base units");
  }
  if (patch.mrpPerPackPaise !== undefined && (!Number.isSafeInteger(patch.mrpPerPackPaise) || patch.mrpPerPackPaise <= 0)) {
    throw new PharmacyError("invalid_range", "an MRP is a positive amount in paise");
  }
  await withTx(db, async (tx) => {
    const row = await lockPending(tx, actor, itemId, "correcting it");
    if (name !== undefined || patch.medicineId !== undefined || hsn !== undefined) {
      await updateItem(tx, actor, itemId, {
        ...(name === undefined ? {} : { name }), ...(patch.medicineId === undefined ? {} : { formularyMedicineId: patch.medicineId }),
        ...(hsn === undefined ? {} : { hsnCode: hsn }),
      });
    }
    if (patch.gstRateBps !== undefined) await setItemGstSlab(tx, actor, itemId, patch.gstRateBps);
    if (patch.pack !== undefined) {
      const current = counterPackOf((await uomsByItems(tx, [itemId])).get(itemId) ?? []);
      const uom = patch.pack.uom.trim();
      if (current === null) await addItemUom(tx, actor, itemId, { uom, toBaseMultiplier: patch.pack.multiplier, isPurchaseUom: true, isIssueUom: true });
      else if (current.uom !== uom || current.toBaseMultiplier !== patch.pack.multiplier) {
        await replaceItemUom(tx, actor, itemId, { fromUom: current.uom, uom, toBaseMultiplier: patch.pack.multiplier }, now);
      }
    }
    if (patch.mrpPerPackPaise !== undefined) {
      const pack = counterPackOf((await uomsByItems(tx, [itemId])).get(itemId) ?? []);
      await setPriceRegulation(tx, actor, itemId, { mrpDefaultPaise: patch.mrpPerPackPaise, mrpUom: pack?.uom ?? row.baseUom, effectiveFrom: now });
    }
    if (patch.schedule !== undefined) {
      const medicineId = patch.medicineId ?? row.formularyMedicineId;
      if (medicineId !== null) await updateMedicine(tx, actor, medicineId, { scheduleFlag: patch.schedule });
    }
  });
  return (await newItemsQueue(db, actor, now)).rows.find((r) => r.itemId === itemId) ?? null;
}

/** `POST /pharmacy/office/new-items/:id/reject` — turned away with a reason, only while nothing of it is waiting to be sold. */
export async function rejectNewItem(db: Db, actor: Actor, itemId: string, reason: string, now: Date): Promise<{ itemId: string }> {
  await requireApprover(db, actor, "rejecting a new item");
  const why = reason.trim();
  if (why.length < 3) throw new PharmacyError("reason_required", "say why the item is rejected");
  return withTx(db, async (tx) => {
    const row = await lockPending(tx, actor, itemId, "rejecting it");
    const stock = (await stockWaitingByItem(tx, [itemId])).get(itemId) ?? 0;
    if (stock > 0) {
      throw new PharmacyError("item_has_stock", `${row.name} (${row.code}) has ${String(stock)} ${row.baseUom} received — it cannot be rejected; approve it, or merge it into the item it duplicates`, {
        itemId, stockWaitingBase: stock,
      });
    }
    await retire(tx, actor, row, { note: why, replacedBy: null }, now);
    return { itemId };
  });
}

/**
 * `POST /pharmacy/office/new-items/:id/use-existing` — "this is that item": with nothing received the new row is retired
 * and the existing one named; with stock the refusal carries the pair for the merge sheet, which moves the stock.
 */
export async function useExistingItem(db: Db, actor: Actor, itemId: string, existingItemId: string, now: Date): Promise<{ itemId: string; existingItemId: string }> {
  await requireApprover(db, actor, "replacing a new item with an existing one");
  return withTx(db, async (tx) => {
    const row = await lockPending(tx, actor, itemId, "replacing it");
    const [existing] = await tx.select().from(items).where(eq(items.id, existingItemId));
    if (existing === undefined || existing.id === itemId || !existing.active || existing.mergedIntoItemId !== null
      || existing.approvalState !== "approved" || existing.class !== row.class) {
      throw new PharmacyError("unknown_item", "the existing item must be another live, approved item of the same class", { itemId: existingItemId });
    }
    const stock = (await stockWaitingByItem(tx, [itemId])).get(itemId) ?? 0;
    if (stock > 0) {
      throw new PharmacyError("item_has_stock", `${row.name} (${row.code}) has ${String(stock)} ${row.baseUom} received — merge it into ${existing.code} on the merge sheet, which moves the stock`, {
        itemId, stockWaitingBase: stock, mergeSheet: { survivorItemId: existing.id, mergedItemId: itemId },
      });
    }
    await retire(tx, actor, row, { note: `duplicate of ${existing.code} (${existing.name})`, replacedBy: existing.id }, now);
    return { itemId, existingItemId: existing.id };
  });
}

/** Turned away: rejected and inactive (materials' write), and off sale when it was registered. */
async function retire(tx: Tx, actor: Actor, row: ItemRow, why: { note: string; replacedBy: string | null }, now: Date): Promise<void> {
  await decideItemApproval(tx, actor, row.id, { state: "rejected", note: why.note, replacedBy: why.replacedBy }, now);
  try {
    await setSaleItemActive(tx, actor, row.id, false);
  } catch (e) {
    if (!(e instanceof PharmacyError && e.code === "unknown_sale_item")) throw e;
  }
}
