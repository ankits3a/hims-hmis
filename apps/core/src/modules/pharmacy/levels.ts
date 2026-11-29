import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { counterPackOf, coverDaysOf, newId, safetyDaysOf, abcLetterOf, vedLetterOf } from "@hmis/contracts";
import { istDayString, istDayWindow } from "../../kernel/approvals/cumulative";
import { hasPermission } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import { items, pharmacyLevelRuns, pharmacyLevelSuggestions, resources, stockBatches } from "../../kernel/db/schema";
import {
  findStoreByCode, itemsByIds, purchaseHistoryByItem, sellableBatchesByItem, setStockLevel, stockLevelsAt, uomsByItems, withMergedAliases,
} from "../materials";
import type { StockLevel } from "../materials";
import {
  LEVEL_EXPIRY_MARGIN_DAYS, LEVEL_LEAD_HISTORY_POS, LEVEL_MIN_SALES, LEVEL_REJECT_HIDE_DAYS, LEVEL_REJECT_USE_MOVE_BPS, LEVEL_RUN_IST,
  LEVEL_RUN_WEEKDAY, LEVEL_WINDOW_DAYS, OPD_PHARMACY_STORE_CODE, PURCHASE_DEFAULT_LEAD_DAYS, RETAIL_PHARMACY_STORE_CODE, istInstantOf,
} from "./config";
import { PharmacyError } from "./errors";
import { listSaleItems } from "./sale-items";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══ SPEC #1067 — SUGGESTED MIN / REORDER / MAX EACH WEEK, WITH A PREVIEW ═══
 *
 * `docs/specs/1067-pharmacy-min-max-short-book.md` (owner approved 2026-11-29; ruling 0103 Q4). Most items have no
 * level, so `replenishment.ts` falls back to a fixed cover; this suggests one for every sale item at the two counters
 * (`PHARM-OPD`, `PHARM-RETAIL`; never `PHARM-NDPS`, whose buying follows the licence quota), once a week (Monday
 * 06:00 IST) and on "Run now". A run WRITES NO LEVEL: it writes one `pharmacy_level_suggestions` row per item per
 * store, and only a person's Accept writes the level, through materials' `setStockLevel` (event `stock_level.set`).
 *
 *   - use per day = the last 90 IST days of sales at that store ÷ the days the item had stock there, so a stock-out
 *     does not lower it; fewer than 5 sales = "Too few sales, set by hand", no suggestion;
 *   - lead time = `items.lead_time_days`, else the median PO-to-GRN days of the item's last 3 POs, else
 *     `PURCHASE_DEFAULT_LEAD_DAYS` (3);
 *   - the cover rule of decision 0101 (`@hmis/contracts` `cover-rule.ts`, one copy with the Stores planner):
 *     min = use × safety (V15/E7/D3), reorder = use × (lead + safety), max = reorder + use × cover (A7/B15/C30); a
 *     drug with no class is Essential and B; each rounded UP to the counter pack (`counterPackOf`);
 *   - max never above what sells before the nearest batch's expiry less 30 days; when that leaves no room above the
 *     reorder level the row says "Expiry too near, set by hand" (DECIDED: never a max under the cap's breach);
 *   - ₹ impact = the change in stock held at the midpoint of min and max × the latest cost per base unit (the last
 *     paid receipt, else the newest batch's cost); an item with no level today holds nothing at a midpoint (DECIDED).
 *
 * Reject needs a reason, keeps the level, and hides the item for 4 weeks unless its use moves more than 25%.
 * Who decides is who sets levels today: `materials.po.raise` (`setStockLevel`'s right).
 */
export const LEVEL_STORE_CODES = [OPD_PHARMACY_STORE_CODE, RETAIL_PHARMACY_STORE_CODE] as const;
const LEVELS_RIGHT = "materials.po.raise";
/** The worker's Monday run. */
export const PHARMACY_LEVELS_ACTOR: Actor = { type: "system", id: "pharmacy-levels" };

const DAY_MS = 86_400_000;
const MAX_IDS = 500;
const MAX_REASON = 500;

export type LevelKind = "suggest" | "same" | "too_few_sales" | "expiry_near";
export type LevelStatus = "open" | "accepted" | "rejected" | "hidden";
export type LevelRunSource = "weekly" | "now";
export type LevelRunSummary = { runId: string; at: Date; source: LevelRunSource; itemsChecked: number; suggested: number; tooFewSales: number };
export type LevelRow = {
  id: string; runId: string; itemId: string; code: string; name: string; baseUom: string; storeResourceId: string; storeCode: string;
  kind: LevelKind; status: LevelStatus;
  current: StockLevel | null; suggested: StockLevel | null;
  /** Units a day, to one decimal. */
  usePerDay: number; usedBase: number; sales: number; daysInStock: number;
  leadDays: number; leadFrom: "item" | "history" | "default";
  vedClass: "V" | "E" | "D"; abcClass: "A" | "B" | "C"; classed: boolean; safetyDays: number; coverDays: number;
  packBase: number; packUom: string | null; capBase: number | null;
  costPerBasePaise: number | null; impactPaise: number | null;
};
export type LevelPreview = {
  lastRun: { id: string; at: Date; source: LevelRunSource; itemsChecked: number } | null;
  nextRunAt: Date;
  /** The sum of `rows`' ₹ impact (rows with no known cost add nothing). */
  totalImpactPaise: number;
  /** The latest run's open suggestions that differ from the level set now. */
  rows: LevelRow[];
  /** Items the run could not suggest for (too few sales, expiry too near) that sold at least once or carry a level. */
  setByHand: LevelRow[];
};

// ═══════════════════════════════════ the rule (pure) ═══════════════════════════════════

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * Ruling 0103 Q4 — the levels for a use per day. Each figure rounded UP to the counter pack; max kept above the
 * reorder level; `capBase` (what sells before the nearest expiry less 30 days) lowers max, and when it leaves no room
 * above the reorder level there is no suggestion (null). Null too when nothing is used.
 */
export function suggestLevels(input: {
  usePerDay: number; leadDays: number; vedClass: string | null; abcClass: string | null; packBase: number; capBase: number | null;
}): StockLevel | null {
  const use = input.usePerDay;
  if (!(use > 0)) return null;
  const p = Math.max(1, Math.trunc(input.packBase));
  const up = (n: number): number => Math.ceil(round3(n) / p - 1e-9) * p;
  const safety = safetyDaysOf(input.vedClass);
  const cover = coverDaysOf(input.abcClass);
  const minBase = up(use * safety);
  const reorderRaw = use * (input.leadDays + safety);
  const reorderBase = Math.max(minBase, up(reorderRaw));
  let maxBase = Math.max(up(reorderRaw + use * cover), reorderBase + p);
  if (input.capBase !== null) {
    const capped = Math.floor(Math.max(0, input.capBase) / p) * p;
    if (capped < maxBase) {
      if (capped <= reorderBase) return null;
      maxBase = capped;
    }
  }
  return { minBase, reorderBase, maxBase };
}

/** Midpoint change × cost, to the paisa. No level now holds nothing at a midpoint. */
export function levelImpactPaise(current: StockLevel | null, suggested: StockLevel, costPerBasePaise: number): number {
  const mid = (l: StockLevel | null): number => (l === null ? 0 : (l.minBase + l.maxBase) / 2);
  return Math.round((mid(suggested) - mid(current)) * costPerBasePaise);
}

function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

// ═══════════════════════════════════ the clock ═══════════════════════════════════

const dayNumber = (isoDate: string): number => Math.floor(Date.parse(`${isoDate}T00:00:00Z`) / DAY_MS);
const dayString = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);

/** The latest Monday 06:00 IST at or before `now`. */
export function lastWeeklySlot(now: Date): Date {
  const today = dayNumber(istDayString(now));
  const weekday = new Date(today * DAY_MS).getUTCDay();
  const back = (weekday - LEVEL_RUN_WEEKDAY + 7) % 7;
  let slot = istInstantOf(dayString(today - back), LEVEL_RUN_IST);
  if (slot.getTime() > now.getTime()) slot = new Date(slot.getTime() - 7 * DAY_MS);
  return slot;
}
/** The first Monday 06:00 IST after `now`. */
export function nextWeeklySlot(now: Date): Date {
  return new Date(lastWeeklySlot(now).getTime() + 7 * DAY_MS);
}

// ═══════════════════════════════════ the reads ═══════════════════════════════════

const ex = (db: Db | Tx): Db => db as Db;
const idList = (ids: readonly string[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `);

type UseStat = { usedBase: number; sales: number; daysInStock: number };

/**
 * Sales (the ledger's `consume` rows: the counter's sales and patient issues) and the IST days with stock above zero
 * at some moment, per item at one store over [start, end) — `days` whole IST days. A day is in stock when it opened
 * with stock or any of its rows left stock on the shelf. The ledger is materials'; this reads it as office.ts does.
 */
async function useStatsAt(db: Db | Tx, storeId: string, itemIds: readonly string[], start: Date, days: number): Promise<Map<string, UseStat>> {
  const out = new Map<string, UseStat>();
  if (itemIds.length === 0) return out;
  const end = new Date(start.getTime() + days * DAY_MS);
  const opening = new Map(((await ex(db).execute(sql`select item_id, coalesce(sum(qty_delta), 0)::bigint as bal from stock_ledger
    where resource_id = ${storeId} and item_id in (${idList(itemIds)}) and occurred_at < ${start} group by item_id`)).rows as { item_id: string; bal: string }[])
    .map((r) => [r.item_id, Number(r.bal)] as const));
  const perDay = (await ex(db).execute(sql`select item_id, d::text as d, sum(qty_delta)::bigint as net, max(bal)::bigint as peak,
      coalesce(sum(case when reason = 'consume' then -qty_delta else 0 end), 0)::bigint as used,
      count(distinct case when reason = 'consume' then coalesce(ref_type || ':' || ref_id, id) end)::int as sales
    from (
      select item_id, qty_delta, reason, ref_type, ref_id, id, (occurred_at at time zone 'Asia/Kolkata')::date as d,
        sum(qty_delta) over (partition by item_id order by occurred_at, seq) as bal
      from stock_ledger where resource_id = ${storeId} and item_id in (${idList(itemIds)}) and occurred_at >= ${start} and occurred_at < ${end}
    ) x group by item_id, d`)).rows as { item_id: string; d: string; net: string; peak: string; used: string; sales: number }[];
  const byItem = new Map<string, Map<string, { net: number; peak: number; used: number; sales: number }>>();
  for (const r of perDay) {
    const m = byItem.get(r.item_id) ?? new Map();
    m.set(r.d, { net: Number(r.net), peak: Number(r.peak), used: Number(r.used), sales: Number(r.sales) });
    byItem.set(r.item_id, m);
  }
  const first = dayNumber(istDayString(start));
  for (const id of itemIds) {
    const open = opening.get(id) ?? 0;
    const daysOf = byItem.get(id);
    let bal = open;
    let inStock = 0;
    let usedBase = 0;
    let sales = 0;
    for (let i = 0; i < days; i += 1) {
      const row = daysOf?.get(dayString(first + i));
      if (bal > 0 || (row !== undefined && open + row.peak > 0)) inStock += 1;
      if (row !== undefined) { bal += row.net; usedBase += row.used; sales += row.sales; }
    }
    out.set(id, { usedBase, sales, daysInStock: inStock });
  }
  return out;
}

/** PHARMACY P6 — a survivor's figures include the duplicates merged into it. */
async function useStatsWithAliases(db: Db | Tx, storeId: string, itemIds: readonly string[], start: Date, days: number): Promise<Map<string, UseStat>> {
  const { ids, standsFor } = await withMergedAliases(db, itemIds);
  const raw = await useStatsAt(db, storeId, ids, start, days);
  const out = new Map<string, UseStat>();
  for (const [id, s] of raw) {
    const key = standsFor.get(id) ?? id;
    const cur = out.get(key);
    out.set(key, cur === undefined ? s : { usedBase: cur.usedBase + s.usedBase, sales: cur.sales + s.sales, daysInStock: Math.max(cur.daysInStock, s.daysInStock) });
  }
  return out;
}

/** Median PO-to-GRN days (sent, else approved, else drafted → the first posted receipt) of each item's last 3 POs. */
async function historyLeadDays(db: Db | Tx, itemIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (itemIds.length === 0) return out;
  const rows = (await ex(db).execute(sql`select l.item_id, p.id as po_id,
      extract(epoch from (min(g.posted_at) - coalesce(p.sent_at, p.approved_at, p.created_at))) / 86400 as days, min(g.posted_at) as first_at
    from purchase_orders p join grns g on g.purchase_order_id = p.id join grn_lines l on l.grn_id = g.id
    where g.status = 'posted' and g.posted_at is not null and l.qty_accepted_base > 0 and l.item_id in (${idList(itemIds)})
    group by l.item_id, p.id, p.sent_at, p.approved_at, p.created_at
    order by first_at desc`)).rows as { item_id: string; days: string | number }[];
  const by = new Map<string, number[]>();
  for (const r of rows) {
    const xs = by.get(r.item_id) ?? [];
    if (xs.length < LEVEL_LEAD_HISTORY_POS) xs.push(Math.max(1, Math.round(Number(r.days))));
    by.set(r.item_id, xs);
  }
  for (const [id, xs] of by) {
    const m = median(xs);
    if (m !== null) out.set(id, Math.max(1, Math.round(m)));
  }
  return out;
}

/** The latest cost per base unit: the last paid receipt, else the newest batch's landed cost. */
async function costsPerBase(db: Db | Tx, itemIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (itemIds.length === 0) return out;
  for (const [id, receipts] of await purchaseHistoryByItem(db, itemIds, 1)) {
    const r = receipts[0];
    if (r !== undefined && r.paisePerBase > 0) out.set(id, r.paisePerBase);
  }
  const missing = itemIds.filter((id) => !out.has(id));
  if (missing.length > 0) {
    const rows = await ex(db).selectDistinctOn([stockBatches.itemId], { itemId: stockBatches.itemId, cost: stockBatches.landedCostPaise })
      .from(stockBatches).where(inArray(stockBatches.itemId, missing)).orderBy(stockBatches.itemId, desc(stockBatches.createdAt), desc(stockBatches.id));
    for (const r of rows) if (r.cost > 0) out.set(r.itemId, r.cost);
  }
  return out;
}

// ═══════════════════════════════════ the run ═══════════════════════════════════

async function requireRight(db: Db | Tx, actor: Actor, doing: string): Promise<void> {
  if (actor.type === "user" && (await hasPermission(db as Db, actor.id, LEVELS_RIGHT, "hospital"))) return;
  throw new PharmacyError("permission_denied", `${doing} needs ${LEVELS_RIGHT}`, { permission: LEVELS_RIGHT });
}

type NewRow = typeof pharmacyLevelSuggestions.$inferInsert;

/** One store's rows, computed. Writes nothing. */
async function suggestAt(db: Db | Tx, store: { id: string }, runId: string, now: Date): Promise<NewRow[]> {
  const sale = (await listSaleItems(db)).filter((i) => i.active && i.itemActive);
  const ids = sale.map((i) => i.itemId);
  if (ids.length === 0) return [];
  const todayStart = istDayWindow(now).start;
  const start = new Date(todayStart.getTime() - LEVEL_WINDOW_DAYS * DAY_MS);
  const today = dayNumber(istDayString(now));
  const since = new Date(now.getTime() - LEVEL_REJECT_HIDE_DAYS * DAY_MS);
  const [stats, meta, leads, uoms, levels, batches, costs, rejected] = await Promise.all([
    useStatsWithAliases(db, store.id, ids, start, LEVEL_WINDOW_DAYS),
    itemsByIds(db, ids),
    historyLeadDays(db, ids),
    uomsByItems(db, ids),
    stockLevelsAt(db, store.id, ids),
    sellableBatchesByItem(db, store.id, ids, now),
    costsPerBase(db, ids),
    ex(db).select({ itemId: pharmacyLevelSuggestions.itemId, usePerDay: pharmacyLevelSuggestions.usePerDay }).from(pharmacyLevelSuggestions)
      .where(and(eq(pharmacyLevelSuggestions.storeResourceId, store.id), eq(pharmacyLevelSuggestions.status, "rejected"), gte(pharmacyLevelSuggestions.decidedAt, since)))
      .orderBy(desc(pharmacyLevelSuggestions.decidedAt)),
  ]);
  const rejectedUse = new Map<string, number>();
  for (const r of rejected) if (!rejectedUse.has(r.itemId)) rejectedUse.set(r.itemId, Number(r.usePerDay));

  return sale.map((s): NewRow => {
    const item = meta.get(s.itemId);
    const stat = stats.get(s.itemId) ?? { usedBase: 0, sales: 0, daysInStock: 0 };
    const usePerDay = stat.usedBase === 0 ? 0 : stat.usedBase / Math.max(1, stat.daysInStock);
    const own = item?.leadTimeDays ?? null;
    const hist = leads.get(s.itemId) ?? null;
    const leadDays = own ?? hist ?? PURCHASE_DEFAULT_LEAD_DAYS;
    const leadFrom = own !== null ? "item" : hist !== null ? "history" : "default";
    const ved = item?.vedClass ?? null;
    const abc = item?.abcClass ?? null;
    const pack = counterPackOf(uoms.get(s.itemId) ?? []);
    const packBase = pack?.toBaseMultiplier ?? 1;
    const expiries = (batches.get(s.itemId) ?? []).map((b) => b.expiryDate).filter((d): d is string => d !== null).sort();
    const nearest = expiries[0];
    const capBase = nearest === undefined ? null : Math.max(0, Math.floor(usePerDay * (dayNumber(nearest) - today - LEVEL_EXPIRY_MARGIN_DAYS)));
    const current = levels.get(s.itemId) ?? null;
    const cost = costs.get(s.itemId) ?? null;

    let kind: LevelKind;
    let suggested: StockLevel | null = null;
    if (stat.sales < LEVEL_MIN_SALES) kind = "too_few_sales";
    else {
      suggested = suggestLevels({ usePerDay, leadDays, vedClass: ved, abcClass: abc, packBase, capBase });
      kind = suggested === null ? "expiry_near"
        : current !== null && current.minBase === suggested.minBase && current.reorderBase === suggested.reorderBase && current.maxBase === suggested.maxBase ? "same" : "suggest";
    }
    let status: LevelStatus = "open";
    const was = rejectedUse.get(s.itemId);
    if (kind === "suggest" && was !== undefined) {
      const moved = was <= 0 ? usePerDay > 0 : Math.abs(usePerDay - was) * 10_000 > was * LEVEL_REJECT_USE_MOVE_BPS;
      if (!moved) status = "hidden";
    }
    return {
      id: newId(), runId, storeResourceId: store.id, itemId: s.itemId, kind, status,
      curMinBase: current?.minBase ?? null, curReorderBase: current?.reorderBase ?? null, curMaxBase: current?.maxBase ?? null,
      minBase: suggested?.minBase ?? null, reorderBase: suggested?.reorderBase ?? null, maxBase: suggested?.maxBase ?? null,
      usePerDay: round3(usePerDay).toFixed(3), usedBase: stat.usedBase, sales: stat.sales, daysInStock: stat.daysInStock,
      leadDays, leadFrom, vedClass: vedLetterOf(ved), abcClass: abcLetterOf(abc), classed: ved !== null && ved.trim() !== "" && abc !== null && abc.trim() !== "",
      safetyDays: safetyDaysOf(ved), coverDays: coverDaysOf(abc), packBase, packUom: pack?.uom ?? null, capBase,
      costPerBasePaise: cost, impactPaise: suggested === null || cost === null ? null : levelImpactPaise(current, suggested, cost),
      decidedBy: null, decidedAt: null, rejectReason: null, createdAt: now,
    };
  });
}

/**
 * The run: every active sale item at each counter store that exists. "Run now" (source `now`) is a person's, with
 * `materials.po.raise`; the weekly run is the worker's (`PHARMACY_LEVELS_ACTOR`). One transaction; NO level written.
 */
export async function runLevelSuggestions(db: Db, actor: Actor, now: Date, opts: { source: LevelRunSource }): Promise<LevelRunSummary> {
  if (actor.type === "user") await requireRight(db, actor, "running the suggested levels");
  const runId = newId();
  const rows: NewRow[] = [];
  for (const code of LEVEL_STORE_CODES) {
    const store = await findStoreByCode(db, code);
    if (store === undefined || store.status === "retired") continue;
    rows.push(...(await suggestAt(db, store, runId, now)));
  }
  const suggested = rows.filter((r) => r.kind === "suggest" && r.status === "open").length;
  const tooFewSales = rows.filter((r) => r.kind === "too_few_sales").length;
  await withTx(db, async (tx) => {
    await tx.insert(pharmacyLevelRuns).values({ id: runId, source: opts.source, runBy: actor.id, at: now, itemsChecked: rows.length, suggested, tooFewSales });
    for (let i = 0; i < rows.length; i += 500) await tx.insert(pharmacyLevelSuggestions).values(rows.slice(i, i + 500));
  });
  return { runId, at: now, source: opts.source, itemsChecked: rows.length, suggested, tooFewSales };
}

/** The worker's Monday 06:00 IST run — or the first day after, when Monday's was missed. Null when already run. */
export async function runWeeklyLevelSuggestionsIfDue(db: Db, now: Date): Promise<LevelRunSummary | null> {
  const slot = lastWeeklySlot(now);
  const done = await db.select({ id: pharmacyLevelRuns.id }).from(pharmacyLevelRuns)
    .where(and(eq(pharmacyLevelRuns.source, "weekly"), gte(pharmacyLevelRuns.at, slot))).limit(1);
  if (done.length > 0) return null;
  return runLevelSuggestions(db, PHARMACY_LEVELS_ACTOR, now, { source: "weekly" });
}

// ═══════════════════════════════════ the preview and the decision ═══════════════════════════════════

async function latestRun(db: Db | Tx): Promise<typeof pharmacyLevelRuns.$inferSelect | undefined> {
  return (await ex(db).select().from(pharmacyLevelRuns).orderBy(desc(pharmacyLevelRuns.at), desc(pharmacyLevelRuns.id)).limit(1))[0];
}

type SuggestionRow = typeof pharmacyLevelSuggestions.$inferSelect;
const levelOf = (min: number | null, reorder: number | null, max: number | null): StockLevel | null =>
  (min === null || reorder === null || max === null ? null : { minBase: min, reorderBase: reorder, maxBase: max });

function viewOf(r: SuggestionRow, item: { code: string; name: string; baseUom: string }, storeCode: string): LevelRow {
  return {
    id: r.id, runId: r.runId, itemId: r.itemId, code: item.code, name: item.name, baseUom: item.baseUom, storeResourceId: r.storeResourceId, storeCode,
    kind: r.kind as LevelKind, status: r.status as LevelStatus,
    current: levelOf(r.curMinBase, r.curReorderBase, r.curMaxBase), suggested: levelOf(r.minBase, r.reorderBase, r.maxBase),
    usePerDay: Math.round(Number(r.usePerDay) * 10) / 10, usedBase: r.usedBase, sales: r.sales, daysInStock: r.daysInStock,
    leadDays: r.leadDays, leadFrom: r.leadFrom as LevelRow["leadFrom"],
    vedClass: r.vedClass as LevelRow["vedClass"], abcClass: r.abcClass as LevelRow["abcClass"], classed: r.classed,
    safetyDays: r.safetyDays, coverDays: r.coverDays, packBase: r.packBase, packUom: r.packUom, capBase: r.capBase,
    costPerBasePaise: r.costPerBasePaise, impactPaise: r.impactPaise,
  };
}

/** The office's preview: the latest run, its open suggestions with their ₹ impact and the total, and the next run. */
export async function levelSuggestions(db: Db, actor: Actor, now: Date): Promise<LevelPreview> {
  await requireRight(db, actor, "reading the suggested levels");
  const run = await latestRun(db);
  const nextRunAt = nextWeeklySlot(now);
  if (run === undefined) return { lastRun: null, nextRunAt, totalImpactPaise: 0, rows: [], setByHand: [] };
  const found = await db.select({ s: pharmacyLevelSuggestions, code: items.code, name: items.name, baseUom: items.baseUom, storeCode: resources.code })
    .from(pharmacyLevelSuggestions)
    .innerJoin(items, eq(items.id, pharmacyLevelSuggestions.itemId))
    .innerJoin(resources, eq(resources.id, pharmacyLevelSuggestions.storeResourceId))
    .where(and(eq(pharmacyLevelSuggestions.runId, run.id), eq(pharmacyLevelSuggestions.status, "open")))
    .orderBy(asc(resources.code), asc(items.name), asc(pharmacyLevelSuggestions.id));
  const all = found.map((f) => viewOf(f.s, f, f.storeCode));
  const rows = all.filter((r) => r.kind === "suggest");
  const setByHand = all.filter((r) => (r.kind === "too_few_sales" || r.kind === "expiry_near") && (r.sales > 0 || r.current !== null));
  return {
    lastRun: { id: run.id, at: run.at, source: run.source as LevelRunSource, itemsChecked: run.itemsChecked },
    nextRunAt,
    totalImpactPaise: rows.reduce((sum, r) => sum + (r.impactPaise ?? 0), 0),
    rows,
    setByHand,
  };
}

/** The suggestions a person may decide: open suggestions of the LATEST run, locked. */
async function decidable(tx: Tx, ids: readonly string[]): Promise<SuggestionRow[]> {
  const run = await latestRun(tx);
  const rows = await tx.select().from(pharmacyLevelSuggestions).where(inArray(pharmacyLevelSuggestions.id, [...ids])).for("update");
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    if (r === undefined) throw new PharmacyError("not_found", `no suggested level ${id}`, { id });
    if (r.kind !== "suggest" || r.status !== "open" || r.runId !== run?.id) {
      throw new PharmacyError("level_suggestion_closed", "this suggestion was already decided, or a newer run replaced it", { id, status: r.status });
    }
  }
  return ids.map((id) => rows.find((x) => x.id === id)!);
}

/** Accept one or the ticked: each writes the level through materials' `setStockLevel` (event `stock_level.set`), in one transaction. */
export async function acceptLevelSuggestions(db: Db, actor: Actor, ids: readonly string[], now: Date): Promise<{ accepted: string[] }> {
  await requireRight(db, actor, "accepting a suggested level");
  const wanted = [...new Set(ids)];
  if (wanted.length === 0 || wanted.length > MAX_IDS) throw new PharmacyError("not_found", `tick between 1 and ${String(MAX_IDS)} suggestions`);
  await withTx(db, async (tx) => {
    for (const r of await decidable(tx, wanted)) {
      await setStockLevel(tx as unknown as Db, actor, { itemId: r.itemId, storeResourceId: r.storeResourceId, minBase: r.minBase!, reorderBase: r.reorderBase!, maxBase: r.maxBase! }, now);
      await tx.update(pharmacyLevelSuggestions).set({ status: "accepted", decidedBy: actor.id, decidedAt: now }).where(eq(pharmacyLevelSuggestions.id, r.id));
    }
  });
  return { accepted: wanted };
}

/** Reject one: the level stays, the reason is kept, and the item is not shown again for 4 weeks unless its use moves more than 25%. */
export async function rejectLevelSuggestion(db: Db, actor: Actor, id: string, reason: string, now: Date): Promise<{ id: string; status: "rejected" }> {
  await requireRight(db, actor, "rejecting a suggested level");
  const why = reason.trim().replace(/\s+/g, " ");
  if (why === "") throw new PharmacyError("reason_required", "say why this suggestion is not taken");
  await withTx(db, async (tx) => {
    await decidable(tx, [id]);
    await tx.update(pharmacyLevelSuggestions).set({ status: "rejected", decidedBy: actor.id, decidedAt: now, rejectReason: why.slice(0, MAX_REASON) })
      .where(eq(pharmacyLevelSuggestions.id, id));
  });
  return { id, status: "rejected" };
}
