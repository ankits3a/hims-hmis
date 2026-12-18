import { and, eq, ilike, inArray } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import { withTx } from "../../kernel/db/client";
import { campDispenses, camps, items, stockBalances, stockBatches } from "../../kernel/db/schema";
import { balances, createStore, getTransfer, issueStock, listTransfers, movementsFor, postMovement, receiveStock } from "../materials";
import { requireCampPermission } from "./access";
import { campOrThrow } from "./camps";
import { CampError } from "./errors";
import { registrationOrThrow } from "./registration";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * D5 — THE CAMP'S MEDICINES, IN THE ONE LEDGER.
 *
 * The camp has its own stock place: a materials store made the first time the pharmacist issues stock to it
 * (`camps.stock_store_id`). Everything moves through the materials ledger, so the hospital's pharmacy stock is
 * never out of step with what left for the camp:
 *   issue    pharmacy store → camp store, FEFO batches: the hospital pharmacist issues, and a DIFFERENT person at
 *            the camp receives (materials' two-person rule, `transfer_self_receipt`: never weakened for a camp)
 *   dispense a `consume` out of the camp store, per patient, with the batch and the pharmacist (`camp_dispenses`)
 *   return   camp store → a pharmacy store, everything still on hand: issued at the camp, received at the hospital
 *            by someone else
 * Reconciliation reads the camp store's own ledger: received in, consumed, sent back, still there, and the gap.
 */
export type StockLine = { itemId: string; itemName: string; batchId: string; batchNo: string; qty: number };

async function itemNames(exec: Db | Tx, itemIds: string[]): Promise<Map<string, string>> {
  if (itemIds.length === 0) return new Map();
  const rows = await exec.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, itemIds));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function batchNos(exec: Db | Tx, batchIds: string[]): Promise<Map<string, { batchNo: string; costPaise: number }>> {
  if (batchIds.length === 0) return new Map();
  const rows = await exec.select({ id: stockBatches.id, batchNo: stockBatches.batchNo, cost: stockBatches.landedCostPaise })
    .from(stockBatches).where(inArray(stockBatches.id, batchIds));
  return new Map(rows.map((r) => [r.id, { batchNo: r.batchNo, costPaise: Number(r.cost) }]));
}

async function ensureCampStore(tx: Tx, actor: Actor, campId: string): Promise<string> {
  const [camp] = await tx.select().from(camps).where(eq(camps.id, campId)).for("update");
  if (camp === undefined) throw new CampError("unknown_camp");
  if (camp.stockStoreId !== null) return camp.stockStoreId;
  const { resourceId } = await createStore(tx, actor, {
    code: `CAMP-${camp.campDate}-${camp.id.slice(-6)}`, name: `Camp: ${camp.title}`,
    attributes: { domain: "camp", campId: camp.id },
  });
  await tx.update(camps).set({ stockStoreId: resourceId }).where(eq(camps.id, camp.id));
  return resourceId;
}

/** Pharmacy store → the camp's store, FEFO batches. In transit until someone else receives it at the camp. */
export async function issueCampStock(
  db: Db, actor: Actor, campId: string, input: { fromStoreId: string; lines: { itemId: string; qty: number }[] }, now: Date = new Date(),
): Promise<{ campStoreId: string; transferId: string; lines: StockLine[] }> {
  await requireCampPermission(db, actor, "camps.dispense");
  const lines = input.lines.filter((l) => l.qty > 0);
  if (lines.length === 0 || lines.some((l) => !Number.isInteger(l.qty))) throw new CampError("invalid_stock", "whole quantities, at least one line");
  return withTx(db, async (tx) => {
    const campStoreId = await ensureCampStore(tx, actor, campId);
    const issued = await issueStock(tx, actor, {
      fromResourceId: input.fromStoreId, toResourceId: campStoreId, occurredAt: now,
      lines: lines.map((l) => ({ itemId: l.itemId, qtyBase: l.qty })), note: "Medical camp stock",
    });
    const batchInfo = await batchNos(tx, issued.lines.map((l) => l.batchId));
    const itemOfBatch = new Map((await tx.select({ id: stockBatches.id, itemId: stockBatches.itemId }).from(stockBatches)
      .where(inArray(stockBatches.id, issued.lines.map((l) => l.batchId)))).map((r) => [r.id, r.itemId]));
    const names = await itemNames(tx, [...new Set(itemOfBatch.values())]);
    return {
      campStoreId, transferId: issued.transferId,
      lines: issued.lines.map((l) => {
        const itemId = itemOfBatch.get(l.batchId)!;
        return { itemId, itemName: names.get(itemId) ?? itemId, batchId: l.batchId, batchNo: batchInfo.get(l.batchId)?.batchNo ?? "", qty: l.qtyIssued };
      }),
    };
  });
}

export type CampDispenseRow = typeof campDispenses.$inferSelect;

/**
 * Gives medicines to one camp patient out of the camp store, earliest expiry first unless a batch is named.
 * Refuses a line the camp store cannot cover: a camp never gives what it did not bring.
 */
export async function dispenseCampMedicines(
  db: Db, actor: Actor, registrationId: string, input: { lines: { itemId: string; qty: number; batchId?: string }[] }, now: Date = new Date(),
): Promise<{ lines: CampDispenseRow[] }> {
  await requireCampPermission(db, actor, "camps.dispense");
  if (input.lines.length === 0 || input.lines.some((l) => !Number.isInteger(l.qty) || l.qty <= 0)) {
    throw new CampError("invalid_stock", "whole quantities, at least one line");
  }
  return withTx(db, async (tx) => {
    const reg = await registrationOrThrow(tx, registrationId);
    const camp = await campOrThrow(tx, reg.campId);
    if (camp.stockStoreId === null) throw new CampError("no_camp_stock", "no stock has been issued to this camp yet");
    const names = await itemNames(tx, input.lines.map((l) => l.itemId));
    const out: CampDispenseRow[] = [];
    for (const line of input.lines) {
      const onHand = (await balances(tx, { resourceId: camp.stockStoreId, itemId: line.itemId }))
        .filter((b) => b.qtyOnHand > 0 && (line.batchId === undefined || b.batchId === line.batchId));
      const info = await batchNos(tx, onHand.map((b) => b.batchId));
      const expiry = new Map((await tx.select({ id: stockBatches.id, exp: stockBatches.expiryDate }).from(stockBatches)
        .where(inArray(stockBatches.id, onHand.length === 0 ? [""] : onHand.map((b) => b.batchId)))).map((r) => [r.id, r.exp ?? "9999-12-31"]));
      onHand.sort((a, b) => (expiry.get(a.batchId) ?? "").localeCompare(expiry.get(b.batchId) ?? ""));
      const total = onHand.reduce((n, b) => n + b.qtyOnHand, 0);
      if (total < line.qty) {
        throw new CampError("not_enough_camp_stock", `${names.get(line.itemId) ?? line.itemId}: ${total} left at the camp, ${line.qty} asked`, { available: total });
      }
      let left = line.qty;
      for (const b of onHand) {
        if (left === 0) break;
        const take = Math.min(left, b.qtyOnHand);
        left -= take;
        const id = newId();
        await postMovement(tx, actor, {
          resourceId: camp.stockStoreId, batchId: b.batchId, qtyDelta: -take, reason: "consume",
          refType: "camp_dispense", refId: id, patientId: reg.patientId, occurredAt: now,
        });
        const [row] = await tx.insert(campDispenses).values({
          id, campId: camp.id, registrationId: reg.id, itemId: line.itemId, itemName: names.get(line.itemId) ?? line.itemId,
          batchId: b.batchId, batchNo: info.get(b.batchId)?.batchNo ?? "", qty: take, unitCostPaise: info.get(b.batchId)?.costPaise ?? 0,
          dispensedBy: actor.id, dispensedAt: now,
        }).returning();
        out.push(row!);
      }
    }
    return { lines: out };
  });
}

/** Everything still on hand at the camp store goes back to a pharmacy store; someone else receives it there. */
export async function returnCampStock(
  db: Db, actor: Actor, campId: string, input: { toStoreId: string }, now: Date = new Date(),
): Promise<{ transferId: string | null; lines: StockLine[] }> {
  await requireCampPermission(db, actor, "camps.dispense");
  return withTx(db, async (tx) => {
    const camp = await campOrThrow(tx, campId);
    if (camp.stockStoreId === null) throw new CampError("no_camp_stock", "no stock was issued to this camp");
    const onHand = (await balances(tx, { resourceId: camp.stockStoreId })).filter((b) => b.qtyOnHand > 0);
    if (onHand.length === 0) return { transferId: null, lines: [] };
    const issued = await issueStock(tx, actor, {
      fromResourceId: camp.stockStoreId, toResourceId: input.toStoreId, occurredAt: now, note: "Medical camp stock returned",
      lines: onHand.map((b) => ({ itemId: b.itemId, qtyBase: b.qtyOnHand, batchId: b.batchId, overrideReason: "camp return: the batch that went out" })),
    });
    const names = await itemNames(tx, onHand.map((b) => b.itemId));
    const info = await batchNos(tx, onHand.map((b) => b.batchId));
    return {
      transferId: issued.transferId,
      lines: onHand.map((b) => ({
        itemId: b.itemId, itemName: names.get(b.itemId) ?? b.itemId, batchId: b.batchId, batchNo: info.get(b.batchId)?.batchNo ?? "", qty: b.qtyOnHand,
      })),
    };
  });
}

/**
 * Receives, in full, every transfer still in transit for this camp: INTO the camp store (`direction: "in"`, at the
 * camp) or back FROM it (`"back"`, at the hospital). A short or damaged count is the materials receive screen's
 * work; a camp kit is counted as a whole. The receiver must not be the person who issued it (materials refuses).
 */
export async function receiveCampStock(
  db: Db, actor: Actor, campId: string, input: { direction: "in" | "back" }, now: Date = new Date(),
): Promise<{ received: number }> {
  await requireCampPermission(db, actor, "camps.dispense");
  return withTx(db, async (tx) => {
    const camp = await campOrThrow(tx, campId);
    if (camp.stockStoreId === null) throw new CampError("no_camp_stock", "no stock was issued to this camp");
    const pending = await listTransfers(tx, input.direction === "in"
      ? { status: "in_transit", toResourceId: camp.stockStoreId }
      : { status: "in_transit", fromResourceId: camp.stockStoreId });
    let received = 0;
    for (const t of pending) {
      const full = await getTransfer(tx, t.id);
      const open = (full?.lines ?? []).filter((l) => l.qtyReceived === null);
      if (open.length === 0) continue;
      await receiveStock(tx, actor, t.id, open.map((l) => ({ lineId: l.id, qtyReceived: l.qtyIssued })), now);
      received += open.reduce((n, l) => n + l.qtyIssued, 0);
    }
    return { received };
  });
}

/** What is still in transit for a camp, both ways (the stock tab's "to receive"). */
export async function campStockInTransit(exec: Db | Tx, campId: string): Promise<{ in: number; back: number }> {
  const camp = await campOrThrow(exec, campId);
  if (camp.stockStoreId === null) return { in: 0, back: 0 };
  const count = async (filter: { toResourceId?: string; fromResourceId?: string }) => {
    let n = 0;
    for (const t of await listTransfers(exec, { status: "in_transit", ...filter })) {
      n += ((await getTransfer(exec, t.id))?.lines ?? []).filter((l) => l.qtyReceived === null).reduce((k, l) => k + l.qtyIssued, 0);
    }
    return n;
  };
  return { in: await count({ toResourceId: camp.stockStoreId }), back: await count({ fromResourceId: camp.stockStoreId }) };
}

export type ReconciliationLine = {
  itemId: string; itemName: string; batchId: string; batchNo: string;
  issued: number; dispensed: number; returned: number; onHand: number; missing: number;
};

/** Per batch: into the camp store, given, sent back, still there, and what is unaccounted for. */
export async function campStockReconciliation(db: Db, actor: Actor, campId: string): Promise<{ campStoreId: string | null; lines: ReconciliationLine[] }> {
  await requireCampPermission(db, actor, "camps.read");
  const camp = await campOrThrow(db, campId);
  if (camp.stockStoreId === null) return { campStoreId: null, lines: [] };
  const moves = await movementsFor(db, { resourceId: camp.stockStoreId }, { limit: 5000, order: "asc" });
  const byBatch = new Map<string, { itemId: string; issued: number; dispensed: number; returned: number }>();
  for (const m of moves) {
    const cur = byBatch.get(m.batchId) ?? { itemId: m.itemId, issued: 0, dispensed: 0, returned: 0 };
    if (m.reason === "receive" && m.qtyDelta > 0) cur.issued += m.qtyDelta;
    else if (m.reason === "consume") cur.dispensed += -m.qtyDelta;
    else if (m.reason === "issue" && m.qtyDelta < 0) cur.returned += -m.qtyDelta;
    byBatch.set(m.batchId, cur);
  }
  const bal = new Map((await balances(db, { resourceId: camp.stockStoreId })).map((b) => [b.batchId, b.qtyOnHand]));
  const names = await itemNames(db, [...new Set([...byBatch.values()].map((v) => v.itemId))]);
  const info = await batchNos(db, [...byBatch.keys()]);
  const lines = [...byBatch.entries()].map(([batchId, v]) => {
    const onHand = bal.get(batchId) ?? 0;
    return {
      itemId: v.itemId, itemName: names.get(v.itemId) ?? v.itemId, batchId, batchNo: info.get(batchId)?.batchNo ?? "",
      issued: v.issued, dispensed: v.dispensed, returned: v.returned, onHand,
      missing: v.issued - v.dispensed - v.returned - onHand,
    };
  }).sort((a, b) => a.itemName.localeCompare(b.itemName) || a.batchNo.localeCompare(b.batchNo));
  return { campStoreId: camp.stockStoreId, lines };
}

/** What a registration was given (the card and the patient panel). */
export async function campDispensesOf(exec: Db | Tx, registrationIds: string[]): Promise<CampDispenseRow[]> {
  if (registrationIds.length === 0) return [];
  return exec.select().from(campDispenses).where(inArray(campDispenses.registrationId, registrationIds));
}

/** The medicines given at a camp, for the report's cost. */
export async function campMedicineCostPaise(exec: Db | Tx, campId: string): Promise<number> {
  const rows = await exec.select({ qty: campDispenses.qty, cost: campDispenses.unitCostPaise }).from(campDispenses).where(and(eq(campDispenses.campId, campId)));
  return rows.reduce((n, r) => n + r.qty * r.cost, 0);
}

/** For the issue form: medicines with stock at a store, by name. */
export async function stockItemsAt(db: Db, actor: Actor, storeId: string, q: string): Promise<{ itemId: string; itemName: string; available: number }[]> {
  await requireCampPermission(db, actor, "camps.dispense");
  const term = q.trim();
  if (term.length < 2) return [];
  const rows = await db.select({ itemId: stockBalances.itemId, itemName: items.name, qty: stockBalances.qtyOnHand, reserved: stockBalances.qtyReserved })
    .from(stockBalances).innerJoin(items, eq(items.id, stockBalances.itemId))
    .where(and(eq(stockBalances.resourceId, storeId), ilike(items.name, `%${term.replace(/[%_]/g, "")}%`)))
    .limit(400);
  const by = new Map<string, { itemId: string; itemName: string; available: number }>();
  for (const r of rows) {
    const cur = by.get(r.itemId) ?? { itemId: r.itemId, itemName: r.itemName, available: 0 };
    cur.available += Math.max(0, r.qty - r.reserved);
    by.set(r.itemId, cur);
  }
  return [...by.values()].filter((x) => x.available > 0).sort((a, b) => a.itemName.localeCompare(b.itemName)).slice(0, 20);
}

/** What the camp store holds now, per medicine (the dispense picker at the camp). */
export async function campStockOnHand(db: Db | Tx, campId: string): Promise<{ itemId: string; itemName: string; onHand: number }[]> {
  const camp = await campOrThrow(db, campId);
  if (camp.stockStoreId === null) return [];
  const rows = (await balances(db, { resourceId: camp.stockStoreId })).filter((b) => b.qtyOnHand > 0);
  const names = await itemNames(db, [...new Set(rows.map((r) => r.itemId))]);
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.itemId, (by.get(r.itemId) ?? 0) + r.qtyOnHand);
  return [...by.entries()].map(([itemId, onHand]) => ({ itemId, itemName: names.get(itemId) ?? itemId, onHand }))
    .sort((a, b) => a.itemName.localeCompare(b.itemName));
}
