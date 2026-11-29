import { and, asc, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { TEAM_ROLES, counterPackOf } from "@hmis/contracts";
import { istDayString, istDayWindow } from "../../kernel/approvals/cumulative";
import { hasPermission } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import {
  items, pharmacySettings, resources, roleAssignments, stockAdjustments, stockBalances, stockBatches, stockCountLines,
  stockCounts, stockLedger, users,
} from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { actorHoldsAnyRole, usersHoldingRole } from "../../kernel/workflow/roles";
import {
  CYCLE_KIND, CYCLE_MISSED_REASON, countSheet, findStoreByCode, missCycleCounts, openCycleCount, settleCycleCount, uomsByItems,
} from "../materials";
import { medicinesByIds } from "../formulary";
import { OPD_PHARMACY_STORE_CODE, RETAIL_PHARMACY_STORE_CODE, SCHEDULED_FLAGS } from "./config";
import { PharmacyError } from "./errors";
import { pharmacySettingsChanged } from "./events";
import { looseTraysOf } from "./loose-trays";
import { shelfLocationsFor } from "./shelf-locations";
import type { CycleOutcome } from "../materials";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══ #1066 — THE ROLLING DAILY CYCLE COUNT: A FEW ITEMS A PERSON A DAY, BLIND ═══
 *
 * Spec `docs/specs/1066-pharmacy-cycle-count.md` (owner APPROVED 2026-11-29). The count itself — the freeze, the
 * blind sheet, held stock, the same-day recount, the medical superintendent's adjustment — is materials'
 * (`materials/cycle-counts.ts`). This file decides WHO counts WHAT, and keeps the tracker.
 *
 *   - **Who.** Every holder of `pharmacy` or `pharmacy_assistant`, on the first read of their desk on an IST day
 *     (signing in opens the desk): `cycleCountToday` hands out the day's items once, under a per-person-day lock.
 *   - **Where.** The store they posted most movements at in 7 days, PHARM-OPD or PHARM-RETAIL (OPD when none);
 *     PHARM-NDPS never: its witnessed daily check already counts every batch.
 *   - **How many.** `pharmacy_settings.cycle_count_items` (default 10, 0 is off, at most 30), counting the items
 *     carried over from yesterday; recounts come on top.
 *   - **Which, first that applies:** a confirmed variance at the store in 90 days (due again after 7 days);
 *     Schedule H/H1 or the top 20% by 90-day sales value at cost (due after 30); anything else with stock (after
 *     90); never counted first, then the oldest count. An item counted, or open, at the store today goes to nobody
 *     else; nobody gets an item they had in the last two days.
 *   - **Missed.** An item not counted by the end of the day after it was given is cancelled as missed
 *     (`missCycleCounts`), swept on every read here.
 *   - **Tracker.** Per store this month: items with stock, counted at least once, mismatches, confirmed variance.
 *     Per person: given, counted, missed, miscounts, mismatches, confirmed variance of the items they counted
 *     first. The owner sees everybody, the pharmacist in charge the pharmacy team (`TEAM_ROLES`, decision 0042),
 *     anybody else their own row.
 */
export const CYCLE_COUNT_ROLES = ["pharmacy", "pharmacy_assistant"] as const;
export const CYCLE_COUNT_STORE_CODES = [OPD_PHARMACY_STORE_CODE, RETAIL_PHARMACY_STORE_CODE] as const;
export const CYCLE_COUNT_DEFAULT_ITEMS = 10;
export const CYCLE_COUNT_MAX_ITEMS = 30;
const HOME_STORE_DAYS = 7;
const VARIANCE_LOOKBACK_DAYS = 90;
const SALES_LOOKBACK_DAYS = 90;
const DUE_DAYS = { variance: 7, priority: 30, other: 90 } as const;
const TOP_SELLERS_BPS = 2000;
/** `formulary` reads at most this many medicines a call. */
const FORMULARY_BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const MANAGE = "pharmacy.licences.manage";
const OWNER_ROLE = "owner";

export type CycleCountItem = {
  countId: string;
  storeCode: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  shelfLocation: string | null;
  kind: "count" | "recount";
  /** Given yesterday and not counted then: today is its last day. */
  carried: boolean;
  done: boolean;
};
export type CycleCountDay = {
  day: string;
  perDay: number;
  storeCode: string | null;
  storeName: string | null;
  total: number;
  done: number;
  items: CycleCountItem[];
};
export type CycleCountSheet = {
  countId: string;
  kind: "count" | "recount";
  storeCode: string;
  storeName: string;
  itemCode: string;
  itemName: string;
  shelfLocation: string | null;
  baseUom: string;
  /** The strip helper: strips × size + loose. Null when the item has no pack above one unit. */
  pack: { uom: string; size: number } | null;
  lines: { lineId: string; batchNo: string; expiryDate: string | null }[];
};
export type CycleCountResult = { countId: string; outcome: CycleOutcome; recountId: string | null; approvalId: string | null };
export type CycleTrackerStore = {
  storeCode: string; storeName: string; itemsWithStock: number; itemsCounted: number; countedPct: number;
  mismatches: number; confirmedNetPaise: number; confirmedAbsPaise: number;
};
export type CycleTrackerPerson = {
  userId: string; name: string; assigned: number; counted: number; missed: number; miscounts: number; mismatches: number;
  varianceNetPaise: number; varianceAbsPaise: number;
};
export type CycleCountTracker = { month: string; scope: "all" | "team" | "own"; perDay: number; stores: CycleTrackerStore[]; people: CycleTrackerPerson[] };

type Store = { id: string; code: string; name: string };

/** The day before an IST day, as an IST day. */
function dayBefore(day: string, days = 1): string {
  return istDayString(new Date(Date.parse(`${day}T12:00:00Z`) - days * DAY_MS));
}

export async function cycleCountItemsPerDay(db: Db | Tx): Promise<number> {
  const [row] = await db.select({ n: pharmacySettings.cycleCountItems }).from(pharmacySettings).where(eq(pharmacySettings.id, "main"));
  return row?.n ?? CYCLE_COUNT_DEFAULT_ITEMS;
}

/** The items each person is given a day (0 = off). The holder of `pharmacy.licences.manage` sets it, audited. */
export async function setCycleCountItems(tx: Tx, actor: Actor, perDay: number, now: Date): Promise<number> {
  if (actor.type !== "user" || !(await hasPermission(tx, actor.id, MANAGE, "hospital"))) {
    throw new PharmacyError("permission_denied", `changing a pharmacy desk setting needs ${MANAGE}`);
  }
  if (!Number.isSafeInteger(perDay) || perDay < 0 || perDay > CYCLE_COUNT_MAX_ITEMS) {
    throw new PharmacyError("invalid_range", `items a day is a whole number from 0 to ${String(CYCLE_COUNT_MAX_ITEMS)}`);
  }
  const [current] = await tx.select().from(pharmacySettings).where(eq(pharmacySettings.id, "main")).for("update");
  const from = current?.cycleCountItems ?? CYCLE_COUNT_DEFAULT_ITEMS;
  if (from === perDay) return perDay;
  await tx.insert(pharmacySettings)
    .values({ id: "main", cycleCountItems: perDay, updatedBy: actor.id, updatedAt: now })
    .onConflictDoUpdate({ target: pharmacySettings.id, set: { cycleCountItems: perDay, updatedBy: actor.id, updatedAt: now } });
  await appendEvent(tx, pharmacySettingsChanged.make({
    actor, occurredAt: now, correlationId: "pharmacy_settings:main",
    payload: { setting: "cycle_count_items", from, to: perDay },
  }));
  return perDay;
}

async function cycleStores(db: Db | Tx): Promise<Store[]> {
  const out: Store[] = [];
  for (const code of CYCLE_COUNT_STORE_CODES) {
    const s = await findStoreByCode(db, code);
    if (s !== undefined && s.status !== "retired") out.push({ id: s.id, code: s.code, name: s.name });
  }
  return out;
}

/** The store the person posted most movements at in 7 days, of the counter stores; PHARM-OPD when none. */
async function homeStore(db: Db | Tx, userId: string, stores: readonly Store[], now: Date): Promise<Store | null> {
  if (stores.length === 0) return null;
  const since = new Date(now.getTime() - HOME_STORE_DAYS * DAY_MS);
  const rows = await db.select({ resourceId: stockLedger.resourceId, n: sql<string>`count(*)` }).from(stockLedger).where(and(
    eq(stockLedger.actorId, userId), inArray(stockLedger.resourceId, stores.map((s) => s.id)),
    sql`greatest(${stockLedger.occurredAt}, ${stockLedger.recordedAt}) >= ${since}`,
  )).groupBy(stockLedger.resourceId);
  const by = new Map(rows.map((r) => [r.resourceId, Number(r.n)]));
  // Ties and silence go to the first store in the list (PHARM-OPD).
  return [...stores].sort((a, b) => (by.get(b.id) ?? 0) - (by.get(a.id) ?? 0))[0]!;
}

async function shelvesOf(db: Db | Tx, store: Store): Promise<string[]> {
  const tray = (await looseTraysOf(db, store.id)).loose;
  return tray === undefined ? [store.id] : [store.id, tray];
}

/** Items with stock on the store's shelf (and its loose tray). */
async function itemsWithStock(db: Db | Tx, shelves: readonly string[]): Promise<string[]> {
  const rows = await db.select({ itemId: stockBalances.itemId }).from(stockBalances)
    .where(inArray(stockBalances.resourceId, [...shelves]))
    .groupBy(stockBalances.itemId)
    .having(sql`sum(${stockBalances.qtyOnHand}) > 0`);
  return rows.map((r) => r.itemId);
}

/** The day's `want` items for `userId` at `store`, best first (see the file header). */
async function chooseItems(tx: Tx, store: Store, userId: string, want: number, today: string, now: Date): Promise<string[]> {
  const shelves = await shelvesOf(tx, store);
  const stocked = await itemsWithStock(tx, shelves);
  if (stocked.length === 0) return [];
  const taken = new Set((await tx.selectDistinct({ itemId: stockCounts.itemId }).from(stockCounts).where(and(
    eq(stockCounts.kind, CYCLE_KIND), eq(stockCounts.resourceId, store.id),
    sql`(${stockCounts.cycleDay} = ${today} or ${stockCounts.status} = 'counting')`,
  ))).map((r) => r.itemId));
  const recent = new Set((await tx.selectDistinct({ itemId: stockCounts.itemId }).from(stockCounts).where(and(
    eq(stockCounts.kind, CYCLE_KIND), eq(stockCounts.counterUserId, userId), gte(stockCounts.cycleDay, dayBefore(today, 2)),
  ))).map((r) => r.itemId));
  const open = stocked.filter((id) => !taken.has(id) && !recent.has(id));
  if (open.length === 0) return [];

  const last = new Map((await tx.select({ itemId: stockCountLines.itemId, at: sql<Date>`max(${stockCounts.countedAt})` })
    .from(stockCountLines).innerJoin(stockCounts, eq(stockCounts.id, stockCountLines.countId))
    .where(and(eq(stockCounts.resourceId, store.id), inArray(stockCounts.status, ["submitted", "closed"]), inArray(stockCountLines.itemId, open)))
    .groupBy(stockCountLines.itemId)).map((r) => [r.itemId, new Date(r.at).getTime()]));
  const varianceSince = new Date(now.getTime() - VARIANCE_LOOKBACK_DAYS * DAY_MS);
  const varied = new Set((await tx.selectDistinct({ itemId: stockAdjustments.itemId }).from(stockAdjustments).where(and(
    inArray(stockAdjustments.resourceId, shelves), ne(stockAdjustments.status, "refused"), gte(stockAdjustments.requestedAt, varianceSince),
    inArray(stockAdjustments.itemId, open),
  ))).map((r) => r.itemId));
  const medicineOf = await tx.select({ itemId: items.id, medicineId: items.formularyMedicineId }).from(items).where(inArray(items.id, open));
  const flags = new Map<string, string | null>();
  const medicineIds = [...new Set(medicineOf.map((m) => m.medicineId).filter((m): m is string => m !== null))];
  for (let i = 0; i < medicineIds.length; i += FORMULARY_BATCH) {
    for (const [id, m] of await medicinesByIds(tx, medicineIds.slice(i, i + FORMULARY_BATCH))) flags.set(id, m.scheduleFlag);
  }
  const scheduled = new Set(medicineOf.filter((m) => m.medicineId !== null && (SCHEDULED_FLAGS as readonly (string | null | undefined)[]).includes(flags.get(m.medicineId))).map((m) => m.itemId));
  const salesSince = new Date(now.getTime() - SALES_LOOKBACK_DAYS * DAY_MS);
  const sales = await tx.select({ itemId: stockLedger.itemId, value: sql<string>`sum(-${stockLedger.qtyDelta} * ${stockBatches.landedCostPaise})` })
    .from(stockLedger).innerJoin(stockBatches, eq(stockBatches.id, stockLedger.batchId))
    .where(and(
      inArray(stockLedger.resourceId, shelves), eq(stockLedger.reason, "consume"), lt(stockLedger.qtyDelta, 0),
      sql`greatest(${stockLedger.occurredAt}, ${stockLedger.recordedAt}) >= ${salesSince}`,
    ))
    .groupBy(stockLedger.itemId);
  const topN = Math.ceil((stocked.length * TOP_SELLERS_BPS) / 10_000);
  const top = new Set(sales.map((s) => ({ itemId: s.itemId, value: Number(s.value) })).filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value || a.itemId.localeCompare(b.itemId)).slice(0, topN).map((s) => s.itemId));
  const codes = new Map((await tx.select({ id: items.id, code: items.code }).from(items).where(inArray(items.id, open))).map((r) => [r.id, r.code]));

  const ranked = open.map((itemId) => {
    const klass = varied.has(itemId) ? 0 : scheduled.has(itemId) || top.has(itemId) ? 1 : 2;
    const dueDays = klass === 0 ? DUE_DAYS.variance : klass === 1 ? DUE_DAYS.priority : DUE_DAYS.other;
    const lastAt = last.get(itemId) ?? null;
    return { itemId, klass, lastAt, due: lastAt === null || lastAt <= now.getTime() - dueDays * DAY_MS };
  }).filter((r) => r.due);
  ranked.sort((a, b) => a.klass - b.klass || (a.lastAt ?? -1) - (b.lastAt ?? -1) || (codes.get(a.itemId) ?? "").localeCompare(codes.get(b.itemId) ?? ""));
  return ranked.slice(0, want).map((r) => r.itemId);
}

async function requireCycleRole(db: Db, actor: Actor): Promise<void> {
  if (actor.type !== "user" || !(await actorHoldsAnyRole(db as unknown as Tx, actor.id, [...CYCLE_COUNT_ROLES]))) {
    throw new PharmacyError("permission_denied", "the daily count is given to the pharmacy's staff (pharmacy or pharmacy_assistant)");
  }
}

/**
 * The person's count for the IST day of `now`: handed out on the first read of the day (signing in opens the
 * desk), then the same list — today's items, yesterday's still open (carried), and any recount given to them.
 * Never a book figure.
 */
export async function cycleCountToday(db: Db, actor: Actor, now: Date): Promise<CycleCountDay> {
  await requireCycleRole(db, actor);
  const today = istDayString(now);
  const yesterday = dayBefore(today);
  await missCycleCounts(db, today, now);
  const perDay = await cycleCountItemsPerDay(db);
  const stores = await cycleStores(db);
  const home = await homeStore(db, actor.id, stores, now);

  if (home !== null && perDay > 0) {
    await withTx(db, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`cycle-count:${actor.id}:${today}`}))`);
      const mine = await tx.select({ day: stockCounts.cycleDay, status: stockCounts.status }).from(stockCounts).where(and(
        eq(stockCounts.kind, CYCLE_KIND), eq(stockCounts.counterUserId, actor.id), isNull(stockCounts.recountOf),
        inArray(stockCounts.cycleDay, [today, yesterday]),
      ));
      if (mine.some((m) => m.day === today)) return;
      const carried = mine.filter((m) => m.day === yesterday && m.status === "counting").length;
      const want = perDay - carried;
      if (want <= 0) return;
      for (const itemId of await chooseItems(tx, home, actor.id, want, today, now)) {
        await openCycleCount(tx, { resourceId: home.id, itemId, counterUserId: actor.id, day: today }, now);
      }
    });
  }

  const { start } = istDayWindow(now);
  const rows = await db.select({
    id: stockCounts.id, resourceId: stockCounts.resourceId, itemId: stockCounts.itemId, day: stockCounts.cycleDay, status: stockCounts.status,
    recountOf: stockCounts.recountOf, code: items.code, name: items.name, storeCode: resources.code, createdAt: stockCounts.createdAt,
  }).from(stockCounts)
    .innerJoin(items, eq(items.id, stockCounts.itemId))
    .innerJoin(resources, eq(resources.id, stockCounts.resourceId))
    .where(and(
      eq(stockCounts.kind, CYCLE_KIND), eq(stockCounts.counterUserId, actor.id),
      sql`(${stockCounts.cycleDay} = ${today} or (${stockCounts.cycleDay} = ${yesterday} and (${stockCounts.status} = 'counting' or ${stockCounts.submittedAt} >= ${start})))`,
    ))
    .orderBy(asc(stockCounts.cycleDay), asc(stockCounts.createdAt), asc(stockCounts.id));
  const locations = new Map<string, Map<string, string>>();
  for (const resourceId of new Set(rows.map((r) => r.resourceId))) {
    locations.set(resourceId, await shelfLocationsFor(db, resourceId, rows.filter((r) => r.resourceId === resourceId).map((r) => r.itemId!)));
  }
  const list: CycleCountItem[] = rows.map((r) => ({
    countId: r.id, storeCode: r.storeCode, itemId: r.itemId!, itemCode: r.code, itemName: r.name,
    shelfLocation: locations.get(r.resourceId)?.get(r.itemId!) ?? null,
    kind: r.recountOf === null ? "count" : "recount", carried: r.day === yesterday, done: r.status !== "counting",
  }));
  return {
    day: today, perDay, storeCode: home?.code ?? null, storeName: home?.name ?? null,
    total: list.length, done: list.filter((i) => i.done).length, items: list,
  };
}

/** The blind sheet of one item: its shelf place, its batches with expiry, the pack for the strip helper. */
export async function cycleCountSheet(db: Db, actor: Actor, countId: string): Promise<CycleCountSheet> {
  const sheet = await countSheet(db, actor, countId); // the counter's own, still being counted
  const [row] = await db.select({ kind: stockCounts.kind, itemId: stockCounts.itemId, recountOf: stockCounts.recountOf, resourceId: stockCounts.resourceId })
    .from(stockCounts).where(eq(stockCounts.id, countId));
  if (row === undefined || row.kind !== CYCLE_KIND || row.itemId === null) throw new PharmacyError("permission_denied", "this is not a daily cycle count");
  const [item] = await db.select({ code: items.code, name: items.name, baseUom: items.baseUom }).from(items).where(eq(items.id, row.itemId));
  const pack = counterPackOf((await uomsByItems(db, [row.itemId])).get(row.itemId) ?? []);
  return {
    countId, kind: row.recountOf === null ? "count" : "recount", storeCode: sheet.storeCode, storeName: sheet.storeName,
    itemCode: item!.code, itemName: item!.name, baseUom: item!.baseUom,
    shelfLocation: (await shelfLocationsFor(db, row.resourceId, [row.itemId])).get(row.itemId) ?? null,
    pack: pack === null ? null : { uom: pack.uom, size: pack.toBaseMultiplier },
    lines: sheet.lines.map((l) => ({ lineId: l.lineId, batchNo: l.batchNo, expiryDate: l.expiryDate })),
  };
}

/** The counter's figures, in base units (the screen's strip helper adds strips × pack + loose). */
export async function submitCycleCount(
  db: Db, actor: Actor, countId: string, input: { lines: readonly { lineId: string; countedQty: number }[] }, now: Date,
): Promise<CycleCountResult> {
  return settleCycleCount(db, actor, countId, input, now);
}

/** Whose rows the viewer sees: everybody (owner), their team (a supervising role), or their own. */
async function scopeOf(db: Db, actor: Actor): Promise<{ scope: "all" | "team" | "own"; teamRoles: string[] }> {
  const held = (await db.select({ roleKey: roleAssignments.roleKey }).from(roleAssignments).where(eq(roleAssignments.userId, actor.id))).map((r) => r.roleKey);
  if (held.includes(OWNER_ROLE)) return { scope: "all", teamRoles: [] };
  const team = [...new Set(held.flatMap((r) => TEAM_ROLES[r] ?? []))].filter((r) => (CYCLE_COUNT_ROLES as readonly string[]).includes(r));
  return team.length > 0 ? { scope: "team", teamRoles: team } : { scope: "own", teamRoles: [] };
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${String(y + 1)}-01` : `${String(y)}-${String(m + 1).padStart(2, "0")}`;
}

/** The month's tracker (IST; this month unless `month` names another, as YYYY-MM). */
export async function cycleCountTracker(db: Db, actor: Actor, input: { month?: string | null }, now: Date): Promise<CycleCountTracker> {
  if (actor.type !== "user") throw new PharmacyError("permission_denied", "the tracker is read by a person");
  const month = input.month ?? istDayString(now).slice(0, 7);
  if (!MONTH_RE.test(month)) throw new PharmacyError("invalid_day", `month ${month} is not YYYY-MM`);
  const from = `${month}-01`;
  const to = `${nextMonth(month)}-01`;
  await missCycleCounts(db, istDayString(now), now);
  const { scope, teamRoles } = await scopeOf(db, actor);
  const stores = await cycleStores(db);

  const counts = await db.select({
    id: stockCounts.id, resourceId: stockCounts.resourceId, itemId: stockCounts.itemId, counter: stockCounts.counterUserId,
    status: stockCounts.status, recountOf: stockCounts.recountOf, recountId: stockCounts.recountId, cancelReason: stockCounts.cancelReason,
  }).from(stockCounts).where(and(eq(stockCounts.kind, CYCLE_KIND), gte(stockCounts.cycleDay, from), lt(stockCounts.cycleDay, to)));
  const byId = new Map(counts.map((c) => [c.id, c]));
  const lineRows = counts.length === 0 ? [] : await db.select({ countId: stockCountLines.countId, v: stockCountLines.varianceQty })
    .from(stockCountLines).where(inArray(stockCountLines.countId, counts.map((c) => c.id)));
  const mismatched = new Set(lineRows.filter((l) => l.v !== null && l.v !== 0).map((l) => l.countId));
  const settled = (id: string): boolean => {
    const c = byId.get(id);
    return c !== undefined && (c.status === "submitted" || c.status === "closed");
  };
  /** The first count of a chain of recounts (within the month's rows). */
  const rootOf = (id: string): string => {
    let at = byId.get(id);
    for (let i = 0; i < 4 && at !== undefined && at.recountOf !== null; i += 1) {
      const up = byId.get(at.recountOf);
      if (up === undefined) break;
      at = up;
    }
    return at?.id ?? id;
  };
  const adjustments = counts.length === 0 ? [] : await db.select({ countId: stockAdjustments.countId, value: stockAdjustments.valuePaise })
    .from(stockAdjustments).where(and(inArray(stockAdjustments.countId, counts.map((c) => c.id)), ne(stockAdjustments.status, "refused")));

  const storeRows: CycleTrackerStore[] = [];
  for (const s of stores) {
    const withStock = (await itemsWithStock(db, await shelvesOf(db, s))).length;
    const here = counts.filter((c) => c.resourceId === s.id);
    const countedItems = new Set(here.filter((c) => settled(c.id)).map((c) => c.itemId)).size;
    const hereAdj = adjustments.filter((a) => byId.get(a.countId)?.resourceId === s.id);
    storeRows.push({
      storeCode: s.code, storeName: s.name, itemsWithStock: withStock, itemsCounted: countedItems,
      countedPct: withStock === 0 ? 0 : Math.round((countedItems * 100) / withStock),
      mismatches: here.filter((c) => c.recountOf === null && mismatched.has(c.id)).length,
      confirmedNetPaise: hereAdj.reduce((t, a) => t + a.value, 0), confirmedAbsPaise: hereAdj.reduce((t, a) => t + Math.abs(a.value), 0),
    });
  }

  const people = new Map<string, Omit<CycleTrackerPerson, "name">>();
  const person = (userId: string): Omit<CycleTrackerPerson, "name"> => {
    const p = people.get(userId) ?? { userId, assigned: 0, counted: 0, missed: 0, miscounts: 0, mismatches: 0, varianceNetPaise: 0, varianceAbsPaise: 0 };
    people.set(userId, p);
    return p;
  };
  for (const c of counts) {
    const p = person(c.counter);
    p.assigned += 1;
    if (settled(c.id)) p.counted += 1;
    if (c.status === "cancelled" && c.cancelReason === CYCLE_MISSED_REASON) p.missed += 1;
    if (c.recountOf === null && mismatched.has(c.id)) p.mismatches += 1;
    // A miscount: this count was off, and the recount after it agreed with the book.
    if (c.recountId !== null && mismatched.has(c.id) && settled(c.recountId) && !mismatched.has(c.recountId)) p.miscounts += 1;
  }
  for (const a of adjustments) {
    const root = byId.get(rootOf(a.countId));
    if (root === undefined) continue;
    const p = person(root.counter);
    p.varianceNetPaise += a.value;
    p.varianceAbsPaise += Math.abs(a.value);
  }

  // Who is shown: the owner everybody; a supervisor their team's role holders; anybody else themself.
  let visible: string[];
  if (scope === "all") {
    const staff = new Set<string>();
    for (const r of CYCLE_COUNT_ROLES) for (const u of await usersHoldingRole(db as unknown as Tx, r)) staff.add(u);
    visible = [...new Set([...people.keys(), ...staff])];
  } else if (scope === "team") {
    const staff = new Set<string>();
    for (const r of teamRoles) for (const u of await usersHoldingRole(db as unknown as Tx, r)) staff.add(u);
    visible = [...staff];
  } else {
    visible = [actor.id];
  }
  const names = visible.length === 0 ? [] : await db.select({ id: users.id, fullName: users.fullName }).from(users).where(inArray(users.id, visible));
  const nameOf = new Map(names.map((n) => [n.id, n.fullName]));
  const rows = visible
    .filter((id) => scope === "own" || nameOf.has(id))
    .map((id) => ({ ...(people.get(id) ?? { userId: id, assigned: 0, counted: 0, missed: 0, miscounts: 0, mismatches: 0, varianceNetPaise: 0, varianceAbsPaise: 0 }), name: nameOf.get(id) ?? id }))
    .sort((a, b) => b.assigned - a.assigned || a.name.localeCompare(b.name));
  return { month, scope, perDay: await cycleCountItemsPerDay(db), stores: storeRows, people: rows };
}
