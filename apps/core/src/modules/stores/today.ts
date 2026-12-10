import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { istDayString } from "../../kernel/approvals/cumulative";
import { itemStockLevels, orgDepartments, purchaseOrderLines, purchaseOrders, stockBalances, stockCounts, stockLedger } from "../../kernel/db/schema";
import { STORES_MASTERS, holds } from "./access";
import { usersWithRole, vendorNames } from "./buying-common";
import { StoresError } from "./errors";
import { holdsToClear } from "./holds";
import { listCategories, listStoresItems } from "./items";
import { listShelves, listStoresStores } from "./shelves";
import { lastsDaysOf, usePerDayAt } from "./stock";
import { boardCards, numbersOf, requireTowerReader } from "./tower";
import type { BoardCard } from "./tower";
import type { Actor, StoresTodayKind, WireStoresToday, WireTodayJob, WireTodaySetup } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * #1154 (spec item 3, slice R2) — TODAY: THE STORE'S ONE WORK LIST, COMPOSED FROM THE READS THAT EXIST
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * The store manager's and the storekeeper's first screen. Nothing on it is stored, and nothing is decided here:
 *
 *   stuck · to pick · to approve · on the way   the control tower's own cards (`tower.ts` `boardCards`), lane for lane,
 *                                               so Today, the tower, the Stuck Now card and the chaser cannot disagree;
 *   running low                                 the central store's usual stock (`item_stock_levels`) against its
 *                                               balance — at or under "order when below";
 *   goods arriving                              open purchase orders to a Stores store due within two days, late, or
 *                                               with no date set (DECIDED: "due" is today, tomorrow and the day after);
 *   count due                                   a count being counted, or waiting for its review, at a Stores place;
 *   bills on hold                               the paying desk's holds (`holds.ts` `holdsToClear`), only for a person
 *                                               who reads the paying desk — for anyone else the chip is not there.
 *
 * Who reads: whoever reads the tower (`stores.tower.read`: the materials head and the storekeeper). The "Set up the
 * store" card is the masters holder's and goes away once every step is done; the tiles are the tower's numbers
 * (requests today, given and received) plus the running-low count. "Delivered same shift" has no source (no shift end
 * is published), so it is not on the wire at all.
 */
const DAY = 24 * 60 * 60_000;
/** Goods arriving: a PO is "due" on its expected day and the two before it. */
export const ARRIVING_WITHIN_DAYS = 2;

const BASE_KINDS: readonly StoresTodayKind[] = ["stuck", "to_pick", "to_approve", "on_the_way", "running_low", "arriving", "count_due"];
const ORDER: Record<StoresTodayKind, number> = { stuck: 0, to_pick: 1, to_approve: 2, on_the_way: 3, running_low: 4, arriving: 5, count_due: 6, on_hold: 7 };

function ticketJob(c: BoardCard): WireTodayJob | null {
  const lane = c.card.lane;
  const kind = lane === "stuck" ? "stuck" : lane === "requested" ? "to_approve" : lane === "approved" || lane === "picking" ? "to_pick" : lane === "in_transit" ? "on_the_way" : null;
  if (kind === null) return null;
  const moving = c.under === "in_transit" || c.under === "delivered";
  return {
    kind, id: `${kind}:${c.card.id}`, refId: c.card.id, minutes: c.card.minutes,
    ticket: {
      indentNo: c.card.indentNo, department: c.card.department.name, priority: c.card.priority,
      lines: c.ticket.lines.map((l) => ({ name: l.itemName, qty: (moving ? l.qtyIssued : l.qtyApproved) ?? l.qtyBase, uom: l.baseUom })),
      holder: c.card.holder, clock: c.card.clock?.kind ?? null, under: c.under,
    },
  };
}

/** The central store(s)' items at or under "order when below", with how long what is left lasts at four weeks' issues. */
async function runningLow(db: Db, centralIds: readonly string[], now: Date): Promise<WireTodayJob[]> {
  if (centralIds.length === 0) return [];
  const items = new Map((await listStoresItems(db)).filter((i) => i.active).map((i) => [i.id, i] as const));
  const out: WireTodayJob[] = [];
  for (const storeId of centralIds) {
    const levels = (await db.select().from(itemStockLevels).where(eq(itemStockLevels.storeResourceId, storeId))).filter((l) => items.has(l.itemId));
    if (levels.length === 0) continue;
    const ids = levels.map((l) => l.itemId);
    const have = new Map((await db.select({ itemId: stockBalances.itemId, qty: sql<string>`sum(${stockBalances.qtyOnHand})` }).from(stockBalances)
      .where(and(eq(stockBalances.resourceId, storeId), inArray(stockBalances.itemId, ids))).groupBy(stockBalances.itemId)).map((r) => [r.itemId, Number(r.qty)] as const));
    const perDay = await usePerDayAt(db, storeId, ids, now);
    for (const l of levels) {
      const onHand = have.get(l.itemId) ?? 0;
      if (onHand > l.reorderBase) continue;
      const i = items.get(l.itemId)!;
      out.push({
        kind: "running_low", id: `running_low:${storeId}:${l.itemId}`, refId: l.itemId,
        item: {
          code: i.code, name: i.name, uom: i.baseUom, onHand, minBase: l.minBase, reorderBase: l.reorderBase, maxBase: l.maxBase,
          lastsDays: lastsDaysOf(onHand, perDay.get(l.itemId)), out: onHand <= 0,
        },
      });
    }
  }
  // Out first, then the shortest-lasting; an unknown rate last.
  return out.sort((a, b) => {
    const x = a.kind === "running_low" ? a.item : null;
    const y = b.kind === "running_low" ? b.item : null;
    return Number(y?.out ?? false) - Number(x?.out ?? false) || (x?.lastsDays ?? Infinity) - (y?.lastsDays ?? Infinity) || (x?.name ?? "").localeCompare(y?.name ?? "");
  });
}

/** Open purchase orders to a Stores store, due within two days, late, or with no date set. */
async function arriving(db: Db, storeIds: readonly string[], now: Date): Promise<WireTodayJob[]> {
  if (storeIds.length === 0) return [];
  const today = istDayString(now);
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + ARRIVING_WITHIN_DAYS * DAY).toISOString().slice(0, 10);
  const pos = await db.select({ id: purchaseOrders.id, poNo: purchaseOrders.poNo, vendorId: purchaseOrders.vendorId, expected: purchaseOrders.expectedDate,
    lines: sql<string>`(select count(*) from ${purchaseOrderLines} where ${purchaseOrderLines.purchaseOrderId} = ${purchaseOrders.id})` })
    .from(purchaseOrders)
    .where(and(inArray(purchaseOrders.storeResourceId, [...storeIds]), inArray(purchaseOrders.status, ["approved", "sent", "part_received"]),
      or(isNull(purchaseOrders.expectedDate), lte(purchaseOrders.expectedDate, until))));
  if (pos.length === 0) return [];
  const vendors = await vendorNames(db, pos.map((p) => p.vendorId));
  return pos.map((p): WireTodayJob => ({
    kind: "arriving", id: `arriving:${p.id}`, refId: p.id,
    po: {
      poNo: p.poNo, vendor: vendors.get(p.vendorId)?.name ?? "", lines: Number(p.lines), expected: p.expected,
      daysLate: p.expected === null || p.expected >= today ? 0 : Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${p.expected}T00:00:00Z`)) / DAY),
    },
  })).sort((a, b) => {
    const x = a.kind === "arriving" ? a.po.expected ?? "9999" : "";
    const y = b.kind === "arriving" ? b.po.expected ?? "9999" : "";
    return x.localeCompare(y);
  });
}

/** A count being counted, or waiting for its review, at a Stores place. */
async function countsDue(db: Db, places: ReadonlyMap<string, string>, now: Date): Promise<WireTodayJob[]> {
  if (places.size === 0) return [];
  const rows = await db.select().from(stockCounts)
    .where(and(inArray(stockCounts.resourceId, [...places.keys()]), inArray(stockCounts.status, ["counting", "submitted"])));
  return rows.map((c): WireTodayJob => {
    const since = c.status === "submitted" ? (c.submittedAt ?? c.frozenAt) : c.frozenAt;
    return {
      kind: "count_due", id: `count_due:${c.id}`, refId: c.id, minutes: Math.max(0, Math.round((now.getTime() - since.getTime()) / 60_000)),
      count: { place: places.get(c.resourceId) ?? "", status: c.status === "submitted" ? "submitted" : "counting" },
    };
  });
}

/** The paying desk's open and kept holds, or null when this person does not read the paying desk. */
async function billsOnHold(db: Db, actor: Actor, now: Date): Promise<WireTodayJob[] | null> {
  try {
    return (await holdsToClear(db, actor, now)).map((h): WireTodayJob => ({
      kind: "on_hold", id: `on_hold:${h.id}`, refId: h.id, minutes: Math.max(0, Math.round((now.getTime() - Date.parse(h.placedAt)) / 60_000)),
      hold: { billId: h.billId, billNo: h.billNo, vendor: h.vendorName, kind: h.kind },
    }));
  } catch (e) {
    if (e instanceof StoresError && e.code === "not_permitted") return null;
    throw e;
  }
}

async function setupOf(db: Db, centralIds: readonly string[]): Promise<WireTodaySetup | null> {
  const categories = (await listCategories(db)).filter((c) => c.active).length;
  const [moved] = centralIds.length === 0 ? [] : await db.select({ one: sql<number>`1` }).from(stockLedger).where(inArray(stockLedger.resourceId, [...centralIds])).limit(1);
  const items = (await listStoresItems(db)).filter((i) => i.active).length;
  const departments = (await db.select({ id: orgDepartments.id }).from(orgDepartments).where(eq(orgDepartments.active, true))).map((d) => d.id);
  const withShelf = new Set((await listShelves(db)).map((s) => s.departmentId).filter((x): x is string => x !== null));
  const setup: WireTodaySetup = {
    categories, centralStore: moved !== undefined, items,
    shelves: { done: departments.filter((d) => withShelf.has(d)).length, of: departments.length },
    staff: { storekeepers: (await usersWithRole(db, "storekeeper")).length, shelfKeepers: (await usersWithRole(db, "department_store_incharge")).length },
  };
  const done = setup.categories > 0 && setup.centralStore && setup.items > 0 && setup.shelves.done >= setup.shelves.of
    && setup.staff.storekeepers > 0 && setup.staff.shelfKeepers > 0;
  return done ? null : setup;
}

export async function storesToday(db: Db, actor: Actor, now: Date = new Date()): Promise<WireStoresToday> {
  await requireTowerReader(db, actor);
  const stores = await listStoresStores(db);
  const central = stores.filter((s) => s.kind === "central");
  const cards = await boardCards(db, now);
  const lows = await runningLow(db, central.map((s) => s.id), now);
  const shelves = await listShelves(db);
  const placeNames = new Map<string, string>([...stores.map((s) => [s.id, s.name] as const), ...shelves.map((s) => [s.id, s.departmentName ?? s.name] as const)]);
  const holdsJobs = await billsOnHold(db, actor, now);
  const jobs = [
    ...cards.map(ticketJob).filter((j): j is WireTodayJob => j !== null),
    ...lows,
    ...(await arriving(db, stores.map((s) => s.id), now)),
    ...(await countsDue(db, placeNames, now)),
    ...(holdsJobs ?? []),
  ];
  // Kind order first (stuck at the top); within a kind the longest-waiting first, the reads' own order otherwise.
  const age = (j: WireTodayJob): number => ("minutes" in j ? j.minutes : 0);
  jobs.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || age(b) - age(a));
  const numbers = await numbersOf(db, now, cards);
  return {
    at: now.toISOString(),
    store: central[0] === undefined ? null : { id: central[0].id, code: central[0].code, name: central[0].name },
    jobs,
    kinds: holdsJobs === null ? [...BASE_KINDS] : [...BASE_KINDS, "on_hold"],
    tiles: { requestsToday: numbers.ticketsToday, runningLow: lows.length, givenAndReceivedPct: numbers.doubleSignedPct },
    setup: (await holds(db, actor, STORES_MASTERS)) ? await setupOf(db, central.map((s) => s.id)) : null,
  };
}
