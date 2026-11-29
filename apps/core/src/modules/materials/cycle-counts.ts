import { randomInt } from "node:crypto";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { istDayString } from "../../kernel/approvals/cumulative";
import { withTx } from "../../kernel/db/client";
import { items, resources, stockBalances, stockBatches, stockCountLines, stockCounts, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { fileCountAdjustment } from "./adjustments";
import { COUNT_RECOUNT_FRACTION_BPS, COUNT_RECOUNT_PAISE } from "./config";
import { eligibleCounters, storeKeepers } from "./count-pool";
import { MaterialsError } from "./errors";
import { stockCountCancelled, stockCountClosed, stockCountScheduled, stockCounted, stockVarianceFlagged } from "./events";
import { requireStore } from "./stores";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══ #1066 — THE CYCLE COUNT: ONE ITEM, ONE PERSON, ONE IST DAY, BLIND ═══
 *
 * Spec `docs/specs/1066-pharmacy-cycle-count.md`. A `stock_counts` row of kind `cycle` counts ONE item at one store
 * (`item_id`), handed out for one IST day (`cycle_day`). Who gets which item is the pharmacy's
 * (`modules/pharmacy/cycle-count.ts`); what the count means is here, beside the whole-store count it borrows from.
 *
 *   openCycleCount ─→ counting ─settleCycleCount→ closed (match)
 *                        │                    └→ submitted, with a recount of the mismatched batches
 *                        └─missCycleCounts→ cancelled ("missed": not counted by the end of the day after)
 *
 * ═══ WHAT IS COUNTED, AND AGAINST WHAT ═══
 *
 * Every batch of the item with stock at the store AND in its loose tray (`attributes.looseTray = "loose"`, the
 * pharmacy's child tray of cut strips): the tray counts with its parent, one line per batch. The counter never sees
 * a figure. At submission, from the balances at that moment:
 *   moved = on hand now − on hand at the freeze      (a sale during the count is the ledger's, not the counter's)
 *   held  = reserved now                             (strips in a picked ticket's basket are not on the shelf)
 *   variance = counted − (frozen + moved − held)
 * The counter submits what they see the moment they finish; a cycle count has no paper time.
 *
 * ═══ A MISMATCH: TWO MORE LOOKS, THEN THE MEDICAL SUPERINTENDENT ═══
 *
 *   1. The first count (`recount_of` null), by the person it was given to — who may be a keeper of the store, which
 *      only this kind allows. Any difference sends the mismatched batches to a same-day recount by ANOTHER keeper of
 *      the store (preferring one who is counting today); its lines are flagged `recount`, so nobody books them.
 *   2. The recount. All agree with the book → closed, and the first count was a miscount. Otherwise confirmed: if
 *      any batch is out by more than the 14c bounds (10%, ₹2,000) a random NON-custodian (14c's pool) looks a third
 *      time; else the variance is filed — `fileCountAdjustment`, the path `requestCountAdjustment` and the controlled
 *      cabinet's check take — to the medical superintendent, the note naming every counter.
 *   3. The third look agrees → closed, both earlier counts miscounts; else its variance is filed the same way.
 * Nothing posts until the MS grants it and somebody holding `materials.counts.manage` posts it (`postAdjustments`),
 * exactly as today. A count nobody else can recount stays `submitted` with its `variance` lines for the materials
 * head, who may book it the old way.
 *
 * Nothing here holds, freezes or refuses a sale: the freeze is a copy, never `qty_frozen`.
 */
export const CYCLE_KIND = "cycle";
export const CYCLE_COUNT_SCHEDULER = "system:cycle-count";
export const CYCLE_MISSED_REASON = "missed";
const SCHEDULER: Actor = { type: "system", id: CYCLE_COUNT_SCHEDULER };
const DAY_MS = 24 * 60 * 60 * 1000;

export type CycleOutcome =
  /** Every batch agreed with the book. */
  | "match"
  /** A mismatch, sent to another keeper for a same-day blind recount. */
  | "recount"
  /** A recount agreed with the book: the count before it was a miscount. */
  | "miscount"
  /** A mismatch confirmed: filed to the medical superintendent (`approvalId`). */
  | "adjustment"
  /** A confirmed mismatch beyond the 14c bounds, sent to a non-custodian for a third look. */
  | "check"
  /** A mismatch nobody else could recount: left for the materials head. */
  | "variance";
export type CycleSettlement = { countId: string; outcome: CycleOutcome; recountId: string | null; approvalId: string | null };

type CountRow = typeof stockCounts.$inferSelect;

/** The stores a cycle count at `resourceId` covers: the store and its loose tray (made by the pharmacy). */
async function shelvesOf(db: Db | Tx, resourceId: string): Promise<{ store: string; tray: string | null }> {
  const [tray] = await db.select({ id: resources.id }).from(resources).where(and(
    eq(resources.parentId, resourceId), eq(resources.kind, "store"), sql`${resources.attributes}->>'looseTray' = 'loose'`,
  ));
  return { store: resourceId, tray: tray?.id ?? null };
}
const both = (s: { store: string; tray: string | null }): string[] => (s.tray === null ? [s.store] : [s.store, s.tray]);

type Shelf = { batchId: string; itemId: string; onHand: number; reserved: number; storeFree: number; trayFree: number };

/** The item's batches on the shelf and in the tray, summed per batch. */
async function shelfOf(db: Db | Tx, shelves: { store: string; tray: string | null }, filter: { itemId: string; batchIds?: readonly string[] }): Promise<Shelf[]> {
  const rows = await db.select({
    resourceId: stockBalances.resourceId, batchId: stockBalances.batchId, itemId: stockBalances.itemId,
    onHand: stockBalances.qtyOnHand, reserved: stockBalances.qtyReserved,
  }).from(stockBalances).where(and(
    inArray(stockBalances.resourceId, both(shelves)),
    eq(stockBalances.itemId, filter.itemId),
    ...(filter.batchIds === undefined ? [] : [inArray(stockBalances.batchId, [...filter.batchIds])]),
  ));
  const out = new Map<string, Shelf>();
  for (const r of rows) {
    const s = out.get(r.batchId) ?? { batchId: r.batchId, itemId: r.itemId, onHand: 0, reserved: 0, storeFree: 0, trayFree: 0 };
    s.onHand += r.onHand;
    s.reserved += r.reserved;
    if (r.resourceId === shelves.store) s.storeFree += r.onHand - r.reserved;
    else s.trayFree += r.onHand - r.reserved;
    out.set(r.batchId, s);
  }
  return [...out.values()];
}

/**
 * Opens a cycle count of one item for `counterUserId` on IST day `day`, in the caller's transaction: copies each
 * batch's on-hand (store + loose tray) onto a line. A recount (`recountOf`) covers the batches of the count it
 * rechecks. Returns null when the item has nothing on the shelf to count.
 */
export async function openCycleCount(
  tx: Tx, input: { resourceId: string; itemId: string; counterUserId: string; day: string; recountOf?: string | null; batchIds?: readonly string[] },
  now: Date,
): Promise<string | null> {
  const shelves = await shelvesOf(tx, input.resourceId);
  const shelf = (await shelfOf(tx, shelves, { itemId: input.itemId, ...(input.batchIds === undefined ? {} : { batchIds: input.batchIds }) }))
    .filter((s) => input.batchIds !== undefined || s.onHand > 0);
  if (shelf.length === 0) return null;
  const id = newId();
  await tx.insert(stockCounts).values({
    id, resourceId: input.resourceId, kind: CYCLE_KIND, status: "counting", scheduledBy: CYCLE_COUNT_SCHEDULER,
    counterUserId: input.counterUserId, recountOf: input.recountOf ?? null, frozenAt: now, itemId: input.itemId, cycleDay: input.day,
  });
  await tx.insert(stockCountLines).values(shelf.map((s) => ({
    id: newId(), countId: id, batchId: s.batchId, itemId: s.itemId, systemQty: s.onHand,
  })));
  await appendEvent(tx, stockCountScheduled.make({
    occurredAt: now, actor: SCHEDULER,
    payload: {
      countId: id, storeResourceId: input.resourceId, scheduledBy: CYCLE_COUNT_SCHEDULER, counterUserId: input.counterUserId,
      lines: shelf.length, frozenAt: now.toISOString(), recountOf: input.recountOf ?? null,
    },
  }));
  return id;
}

/**
 * Every cycle count still being counted that was handed out before yesterday (IST) is missed: it rolled over once
 * and was not counted by the end of the day after. Returns how many.
 */
export async function missCycleCounts(db: Db, today: string, now: Date): Promise<number> {
  const yesterday = istDayString(new Date(Date.parse(`${today}T12:00:00Z`) - DAY_MS));
  return withTx(db, async (tx) => {
    const missed = await tx.update(stockCounts)
      .set({ status: "cancelled", cancelledBy: CYCLE_COUNT_SCHEDULER, cancelledAt: now, cancelReason: CYCLE_MISSED_REASON })
      .where(and(eq(stockCounts.kind, CYCLE_KIND), eq(stockCounts.status, "counting"), lt(stockCounts.cycleDay, yesterday)))
      .returning({ id: stockCounts.id, resourceId: stockCounts.resourceId });
    for (const m of missed) {
      await appendEvent(tx, stockCountCancelled.make({
        occurredAt: now, actor: SCHEDULER,
        payload: { countId: m.id, storeResourceId: m.resourceId, cancelledBy: CYCLE_COUNT_SCHEDULER, reason: CYCLE_MISSED_REASON },
      }));
    }
    return missed.length;
  });
}

/** The count and the counts it rechecks, nearest first: [this, its first recount's original, …]. */
async function chainOf(db: Db | Tx, row: CountRow): Promise<CountRow[]> {
  const chain = [row];
  let at = row;
  while (at.recountOf !== null && chain.length < 4) {
    const [up] = await db.select().from(stockCounts).where(eq(stockCounts.id, at.recountOf));
    if (up === undefined) break;
    chain.push(up);
    at = up;
  }
  return chain;
}

/** Over the 14c bounds: more than 10% of the expected figure, or more than ₹2,000 at cost. */
function beyondBounds(varianceQty: number, expected: number, variancePaise: number): boolean {
  return Math.abs(varianceQty) * 10_000 > COUNT_RECOUNT_FRACTION_BPS * Math.max(expected, 1) || Math.abs(variancePaise) > COUNT_RECOUNT_PAISE;
}

const pick = (pool: readonly string[]): string | null => (pool.length === 0 ? null : pool[randomInt(pool.length)]!);

/** A keeper of the store for the same-day recount, preferring one with a cycle count today (on shift). */
async function sameDayRecounter(tx: Tx, resourceId: string, exclude: ReadonlySet<string>, today: string, now: Date): Promise<string | null> {
  const keepers = await storeKeepers(tx, resourceId, exclude, now);
  if (keepers.length > 0) {
    const onShift = await tx.selectDistinct({ id: stockCounts.counterUserId }).from(stockCounts)
      .where(and(eq(stockCounts.kind, CYCLE_KIND), eq(stockCounts.cycleDay, today), inArray(stockCounts.counterUserId, keepers)));
    const shift = onShift.map((r) => r.id).sort();
    return pick(shift.length > 0 ? shift : keepers);
  }
  // A store kept by one person alone: a non-custodian recounts, as a whole-store count's recount would.
  return pick(await eligibleCounters(tx, resourceId, exclude, now));
}

/**
 * The counter's sheet, settled. Blind in, outcome out: the caller learns match / recount / miscount / adjustment /
 * check / variance, never a book figure.
 */
export async function settleCycleCount(
  db: Db, actor: Actor, countId: string, input: { lines: readonly { lineId: string; countedQty: number }[] }, now: Date,
): Promise<CycleSettlement> {
  const [row] = await db.select().from(stockCounts).where(eq(stockCounts.id, countId));
  if (row === undefined) throw new MaterialsError("unknown_count", `count ${countId} not found`);
  if (row.kind !== CYCLE_KIND || row.itemId === null || row.cycleDay === null) {
    throw new MaterialsError("count_not_open", `count ${countId} is not a cycle count`);
  }
  if (row.status !== "counting") throw new MaterialsError("count_not_open", `count ${countId} is ${row.status}`);
  if (actor.id !== row.counterUserId) throw new MaterialsError("count_not_assigned", "this sheet belongs to the counter the system assigned");
  const today = istDayString(now);
  const yesterday = istDayString(new Date(now.getTime() - DAY_MS));
  if (row.cycleDay < yesterday) throw new MaterialsError("count_not_open", `count ${countId} was missed: it was not counted by the end of the day after ${row.cycleDay}`);

  const given = new Map<string, number>();
  for (const l of input.lines) {
    if (!Number.isSafeInteger(l.countedQty) || l.countedQty < 0) {
      throw new MaterialsError("invalid_count_qty", "a count is a whole number, zero or more", { lineId: l.lineId });
    }
    given.set(l.lineId, l.countedQty);
  }

  return withTx(db, async (tx) => {
    const lines = await tx.select({ line: stockCountLines, landed: stockBatches.landedCostPaise, batchNo: stockBatches.batchNo })
      .from(stockCountLines)
      .innerJoin(stockBatches, eq(stockBatches.id, stockCountLines.batchId))
      .where(eq(stockCountLines.countId, countId))
      .orderBy(asc(stockBatches.batchNo));
    const known = new Set(lines.map((l) => l.line.id));
    if (given.size !== input.lines.length || given.size !== known.size || [...given.keys()].some((k) => !known.has(k))) {
      throw new MaterialsError("count_incomplete", "every line on the sheet needs its count, once", { expected: known.size, given: input.lines.length });
    }
    const won = await tx.update(stockCounts).set({ status: "submitted", countedAt: now, submittedAt: now })
      .where(and(eq(stockCounts.id, countId), eq(stockCounts.status, "counting"))).returning({ id: stockCounts.id });
    if (won.length === 0) throw new MaterialsError("count_not_open", `count ${countId} moved while it was being submitted`);

    const shelves = await shelvesOf(tx, row.resourceId);
    const shelf = new Map((await shelfOf(tx, shelves, { itemId: row.itemId!, batchIds: lines.map((l) => l.line.batchId) })).map((s) => [s.batchId, s]));
    const settled = lines.map((l) => {
      const s = shelf.get(l.line.batchId) ?? { onHand: 0, reserved: 0, storeFree: 0, trayFree: 0 };
      const countedQty = given.get(l.line.id)!;
      const movedQty = s.onHand - l.line.systemQty;
      const heldQty = s.reserved;
      const expected = l.line.systemQty + movedQty - heldQty;
      const varianceQty = countedQty - expected;
      return { l, s, countedQty, movedQty, heldQty, expected, varianceQty, variancePaise: varianceQty * l.landed };
    });
    const off = settled.filter((x) => x.varianceQty !== 0);
    const chain = await chainOf(tx, row);
    const stage = chain.length; // 1 the first count, 2 its recount, 3 the non-custodian's look
    const counters = new Set(chain.map((c) => c.counterUserId));

    // What happens next decides each mismatched line's flag: `recount` (another look), else `variance` (booked or the head's).
    let outcome: CycleOutcome;
    let recountId: string | null = null;
    let approvalId: string | null = null;
    if (off.length === 0) {
      outcome = stage === 1 ? "match" : "miscount";
    } else {
      let next: string | null = null;
      if (stage === 1) next = await sameDayRecounter(tx, row.resourceId, new Set([...counters, CYCLE_COUNT_SCHEDULER]), today, now);
      else if (stage === 2 && off.some((x) => beyondBounds(x.varianceQty, x.expected, x.variancePaise))) {
        next = pick(await eligibleCounters(tx, row.resourceId, new Set([...counters, CYCLE_COUNT_SCHEDULER]), now));
      }
      if (next !== null) {
        recountId = await openCycleCount(tx, {
          resourceId: row.resourceId, itemId: row.itemId!, counterUserId: next, day: today, recountOf: row.id,
          batchIds: off.map((x) => x.l.line.batchId),
        }, now);
      }
      if (recountId !== null) outcome = stage === 1 ? "recount" : "check";
      else outcome = stage === 1 ? "variance" : "adjustment";
    }
    const sendOn = recountId !== null;
    for (const x of settled) {
      await tx.update(stockCountLines).set({
        countedQty: x.countedQty, movedQty: x.movedQty, heldQty: x.heldQty, varianceQty: x.varianceQty, variancePaise: x.variancePaise,
        flag: x.varianceQty === 0 ? "match" : sendOn ? "recount" : "variance",
      }).where(eq(stockCountLines.id, x.l.line.id));
    }

    if (outcome === "adjustment") {
      const names = await tx.select({ id: users.id, fullName: users.fullName }).from(users).where(inArray(users.id, chain.map((c) => c.counterUserId)));
      const nameOf = (id: string): string => names.find((n) => n.id === id)?.fullName ?? id;
      const [item] = await tx.select({ code: items.code }).from(items).where(eq(items.id, row.itemId!));
      const store = await requireStore(tx, row.resourceId);
      const who = [...chain].reverse().map((c, i) => `${["counted", "recounted", "checked"][i] ?? "counted"} by ${nameOf(c.counterUserId)}`).join(", ");
      approvalId = await fileCountAdjustment(tx, actor, {
        countId, resourceId: row.resourceId,
        planned: off.map((x) => ({
          lineId: x.l.line.id, batchId: x.l.line.batchId, itemId: x.l.line.itemId, qtyDelta: x.varianceQty, valuePaise: x.variancePaise,
          reasonCode: x.varianceQty < 0 ? "shrinkage" as const : "found" as const,
          // A shortfall is booked where the free stock can bear it: the shelf first, then the loose tray.
          ...(x.varianceQty < 0 && shelves.tray !== null && x.s.storeFree < -x.varianceQty && x.s.trayFree >= -x.varianceQty ? { resourceId: shelves.tray } : {}),
        })),
        note: `cycle count of ${item?.code ?? row.itemId!} at ${store.code}: ${who}: ${off.map((x) => `${x.l.batchNo} ${x.varianceQty > 0 ? "+" : ""}${String(x.varianceQty)}`).join("; ")}`,
      }, now);
    }

    // The count's own end: closed when it agreed; otherwise submitted, with its recount or its filed variance.
    if (off.length === 0) {
      const note = stage === 1 ? "match" : "agrees with the book: the count before it was a miscount";
      await tx.update(stockCounts).set({ status: "closed", closedBy: CYCLE_COUNT_SCHEDULER, closedAt: now, closeNote: note }).where(eq(stockCounts.id, countId));
      await appendEvent(tx, stockCountClosed.make({ occurredAt: now, actor: SCHEDULER, payload: { countId, storeResourceId: row.resourceId, closedBy: CYCLE_COUNT_SCHEDULER, note } }));
    } else if (recountId !== null) {
      await tx.update(stockCounts).set({ recountId }).where(eq(stockCounts.id, countId));
    }
    // A chain that ended (agreed, or filed) closes the counts before it.
    if (stage > 1 && (off.length === 0 || outcome === "adjustment")) {
      const note = off.length === 0 ? "miscount: a recount agreed with the book" : "confirmed by a recount: the variance is with the medical superintendent";
      for (const up of chain.slice(1)) {
        const closed = await tx.update(stockCounts).set({ status: "closed", closedBy: CYCLE_COUNT_SCHEDULER, closedAt: now, closeNote: note })
          .where(and(eq(stockCounts.id, up.id), eq(stockCounts.status, "submitted"))).returning({ id: stockCounts.id });
        if (closed.length > 0) {
          await appendEvent(tx, stockCountClosed.make({ occurredAt: now, actor: SCHEDULER, payload: { countId: up.id, storeResourceId: up.resourceId, closedBy: CYCLE_COUNT_SCHEDULER, note } }));
        }
      }
    }

    for (const x of off) {
      await appendEvent(tx, stockVarianceFlagged.make({
        occurredAt: now, actor,
        payload: {
          countId, storeResourceId: row.resourceId, batchId: x.l.line.batchId, itemId: x.l.line.itemId,
          systemQty: x.l.line.systemQty, movedQty: x.movedQty, countedQty: x.countedQty,
          varianceQty: x.varianceQty, variancePaise: x.variancePaise, recount: sendOn,
        },
      }));
    }
    await appendEvent(tx, stockCounted.make({
      occurredAt: now, actor,
      payload: {
        countId, storeResourceId: row.resourceId, countedBy: actor.id, countedAt: now.toISOString(), lines: settled.length,
        matched: settled.length - off.length, variances: off.length, recounts: sendOn ? off.length : 0,
        netVariancePaise: settled.reduce((s, x) => s + x.variancePaise, 0), recountId,
      },
    }));
    return { countId, outcome, recountId, approvalId };
  });
}
