import { and, desc, eq, gte, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { istDayString } from "../../kernel/approvals/cumulative";
import { grns, itemStockLevels, resources, stockBalances, stockBatches, stockLedger, storeIndents, transferLines, transfers } from "../../kernel/db/schema";
import { OPENING_BALANCE_REF_TYPE, TRANSIT_STORE_CODE, findStoreByCode } from "../materials";
import { STORES_BUYING_MANAGE, STORES_MASTERS, holds } from "./access";
import { peopleNamed } from "./buying-common";
import { StoresError } from "./errors";
import { listCategories, listStoresItems, requireStoresItem } from "./items";
import { listShelves, listStoresStores } from "./shelves";
import type { Actor, StoresStockState, WireCentralStock, WireStockItem, WireStockMove, WireStockRow, WireStoresStock } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * #1154 (spec item 4, slice R2) — STOCK: EVERY STORES ITEM, WHERE IT IS, FROM THE ONE LEDGER
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * `centralStoreStock` is the read D3 names: per Stores item, on hand at the central store, at the department
 * shelves (in all and per shelf), at the other Stores places (a sub-store, the night store) and in transit. Every
 * figure is a sum of `stock_balances`, which materials writes in the same transaction as each ledger row (DD6), so
 * the parts add up to the item's ledger: nothing here is stored, and nothing is counted twice. In transit is the item's
 * balance at `IN-TRANSIT`: a Stores item only ever travels between Stores places (programme §3), so everything of it
 * there is a request on its way, a return coming back, or a short not yet answered.
 *
 * `stockList` and `stockItem` are the screen's two reads on top of it: the list (state against the usual stock at
 * the store being looked at; expiring in 60 days; not moved in 90 days; equipment with tags) and one item's drawer
 * (each place, what is on its way under which request, the last moves with who gave and who got, the use per day).
 *
 * Who reads: `materials.stock.read` (the materials head, the storekeeper) or the masters. A ward's in-charge reads
 * their own shelf on the shelf screen; this read is the whole hospital's, so it asks at hospital scope.
 */
export const STOCK_READ = "materials.stock.read";
const DAY = 24 * 60 * 60_000;
/** The use per day behind "lasts n days": issues from the store over the last four weeks. */
export const USE_WINDOW_DAYS = 28;
export const EXPIRING_DAYS = 60;
export const NOT_MOVED_DAYS = 90;
const MOVES_SHOWN = 8;

async function requireStockReader(db: Db | Tx, actor: Actor): Promise<void> {
  if (await holds(db, actor, STOCK_READ) || await holds(db, actor, STORES_MASTERS)) return;
  throw new StoresError("not_permitted", "the Stores stock across the hospital is read by the materials head and the store", { permission: STOCK_READ });
}

type Place = { id: string; code: string; name: string; kind: "central" | "sub" | "night" | "shelf"; departmentId: string | null; departmentName: string | null };
type Places = { all: Map<string, Place>; ordered: Place[]; transitId: string | null };

/** Every Stores place (central first, then the other stores, then the shelves by department) and the transit store. */
async function placesOf(db: Db | Tx): Promise<Places> {
  const stores = (await listStoresStores(db)).map((s): Place => ({ id: s.id, code: s.code, name: s.name, kind: s.kind, departmentId: null, departmentName: null }));
  const shelves = (await listShelves(db)).map((s): Place => ({ id: s.id, code: s.code, name: s.name, kind: "shelf", departmentId: s.departmentId, departmentName: s.departmentName }));
  const rank = (k: Place["kind"]): number => (k === "central" ? 0 : k === "shelf" ? 2 : 1);
  const ordered = [...stores.sort((a, b) => rank(a.kind) - rank(b.kind) || a.code.localeCompare(b.code)), ...shelves];
  const transit = await findStoreByCode(db, TRANSIT_STORE_CODE);
  return { all: new Map(ordered.map((p) => [p.id, p])), ordered, transitId: transit?.id ?? null };
}

/** item → place → on hand, over the Stores places and the transit store. */
async function onHandOf(db: Db | Tx, places: Places, itemIds: readonly string[]): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  const ids = [...places.all.keys(), ...(places.transitId === null ? [] : [places.transitId])];
  if (ids.length === 0 || itemIds.length === 0) return out;
  const rows = await (db as Db).select({ resourceId: stockBalances.resourceId, itemId: stockBalances.itemId, qty: sql<string>`sum(${stockBalances.qtyOnHand})` })
    .from(stockBalances).where(and(inArray(stockBalances.resourceId, ids), inArray(stockBalances.itemId, [...itemIds])))
    .groupBy(stockBalances.resourceId, stockBalances.itemId);
  for (const r of rows) {
    const m = out.get(r.itemId) ?? new Map<string, number>();
    m.set(r.resourceId, Number(r.qty));
    out.set(r.itemId, m);
  }
  return out;
}

function splitOf(itemId: string, places: Places, at: Map<string, number> | undefined): WireCentralStock {
  const row: WireCentralStock = { itemId, central: 0, departments: 0, departmentPlaces: [], otherStores: 0, inTransit: 0 };
  for (const [placeId, qty] of at ?? []) {
    if (placeId === places.transitId) { row.inTransit += qty; continue; }
    const p = places.all.get(placeId);
    if (p === undefined) continue;
    if (p.kind === "central") row.central += qty;
    else if (p.kind === "shelf") { row.departments += qty; if (qty !== 0) row.departmentPlaces.push({ placeId, departmentId: p.departmentId, qty }); }
    else row.otherStores += qty;
  }
  return row;
}

/** Spec #1154 D3 — per Stores item: the central store, the department shelves (in all and per shelf), the other stores, in transit. */
export async function centralStoreStock(db: Db, actor: Actor, opts: { itemIds?: readonly string[] } = {}): Promise<WireCentralStock[]> {
  await requireStockReader(db, actor);
  const items = (await listStoresItems(db)).filter((i) => opts.itemIds === undefined || opts.itemIds.includes(i.id));
  const places = await placesOf(db);
  const onHand = await onHandOf(db, places, items.map((i) => i.id));
  return items.map((i) => splitOf(i.id, places, onHand.get(i.id)));
}

/* ═══════════════════════════════ the list ═══════════════════════════════ */

function stateOf(inStore: number, usual: WireStockRow["usual"]): StoresStockState {
  if (usual === null) return inStore > 0 ? "ok" : "none";
  if (inStore <= 0) return "out";
  return inStore <= usual.reorderBase ? "low" : "ok";
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

/** The rows for these items, as seen from one store (its usual stock and its state). */
async function rowsOf(db: Db | Tx, places: Places, storeId: string | null, itemIds: readonly string[] | null, now: Date): Promise<WireStockRow[]> {
  const items = (await listStoresItems(db)).filter((i) => i.active && (itemIds === null || itemIds.includes(i.id)));
  if (items.length === 0) return [];
  const ids = items.map((i) => i.id);
  const onHand = await onHandOf(db, places, ids);
  const levels = new Map(storeId === null ? [] : (await (db as Db).select().from(itemStockLevels)
    .where(and(eq(itemStockLevels.storeResourceId, storeId), inArray(itemStockLevels.itemId, ids)))).map((l) => [l.itemId, l] as const));
  const placeIds = [...places.all.keys()];
  // Expiring in 60 days (or already past): a batch still on hand at a Stores place.
  const until = addDays(istDayString(now), EXPIRING_DAYS);
  const expiring = new Set(placeIds.length === 0 ? [] : (await (db as Db).selectDistinct({ itemId: stockBalances.itemId }).from(stockBalances)
    .innerJoin(stockBatches, eq(stockBatches.id, stockBalances.batchId))
    .where(and(inArray(stockBalances.resourceId, placeIds), inArray(stockBalances.itemId, ids), sql`${stockBalances.qtyOnHand} > 0`,
      isNotNull(stockBatches.expiryDate), lte(stockBatches.expiryDate, until)))).map((r) => r.itemId));
  // The last movement of each item at a Stores place.
  const lastMoved = new Map(placeIds.length === 0 ? [] : (await (db as Db).select({ itemId: stockLedger.itemId, at: sql<string>`max(${stockLedger.occurredAt})` }).from(stockLedger)
    .where(and(inArray(stockLedger.itemId, ids), inArray(stockLedger.resourceId, placeIds))).groupBy(stockLedger.itemId))
    .map((r) => [r.itemId, new Date(r.at).getTime()] as const));
  const stillBefore = now.getTime() - NOT_MOVED_DAYS * DAY;
  return items.map((i): WireStockRow => {
    const split = splitOf(i.id, places, onHand.get(i.id));
    const inStore = storeId === null ? split.central : (onHand.get(i.id)?.get(storeId) ?? 0);
    const l = levels.get(i.id);
    const usual = l === undefined ? null : { minBase: l.minBase, reorderBase: l.reorderBase, maxBase: l.maxBase };
    const total = split.central + split.departments + split.otherStores + split.inTransit;
    const last = lastMoved.get(i.id);
    return {
      itemId: i.id, code: i.code, name: i.name, group: i.categoryName, groupId: i.categoryId, baseUom: i.baseUom, trackMode: i.trackMode,
      inStore, central: split.central, departments: split.departments, otherStores: split.otherStores, inTransit: split.inTransit,
      usual, state: stateOf(inStore, usual),
      expiring60: expiring.has(i.id),
      notMoved90: total > 0 && (last === undefined || last < stillBefore),
      tagged: i.trackMode === "tagged",
    };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
}

/** The store a reader looks at: the one asked for if it is a Stores store, else the first central store. */
function storeFor(places: Places, storeId: string | undefined): Place | null {
  const asked = storeId === undefined ? undefined : places.all.get(storeId);
  if (asked !== undefined && asked.kind !== "shelf") return asked;
  return places.ordered.find((p) => p.kind === "central") ?? null;
}

export async function stockList(db: Db, actor: Actor, opts: { storeId?: string } = {}, now: Date = new Date()): Promise<WireStoresStock> {
  await requireStockReader(db, actor);
  const places = await placesOf(db);
  const store = storeFor(places, opts.storeId);
  const rows = await rowsOf(db, places, store?.id ?? null, null, now);
  const used = new Set(rows.map((r) => r.groupId));
  return {
    at: now.toISOString(),
    store: store === null ? null : { id: store.id, code: store.code, name: store.name },
    stores: places.ordered.filter((p) => p.kind !== "shelf").map((p) => ({ id: p.id, code: p.code, name: p.name, kind: p.kind })),
    groups: (await listCategories(db)).filter((c) => used.has(c.id)).map((c) => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)),
    items: rows,
    may: {
      setUsual: await holds(db, actor, STORES_MASTERS),
      editItem: await holds(db, actor, STORES_MASTERS),
      askToBuy: await holds(db, actor, STORES_BUYING_MANAGE),
      give: await holds(db, actor, "materials.stock.issue"),
    },
  };
}

/* ═══════════════════════════════ one item's drawer ═══════════════════════════════ */

/** Issues from a store per day over the last four weeks (net of nothing: a return is its own row). */
export async function usePerDayAt(db: Db | Tx, storeId: string, itemIds: readonly string[], now: Date): Promise<Map<string, number>> {
  if (itemIds.length === 0) return new Map();
  const rows = await (db as Db).select({ itemId: stockLedger.itemId, out: sql<string>`sum(-${stockLedger.qtyDelta})` }).from(stockLedger)
    .where(and(eq(stockLedger.resourceId, storeId), inArray(stockLedger.itemId, [...itemIds]), eq(stockLedger.reason, "issue"),
      gte(stockLedger.occurredAt, new Date(now.getTime() - USE_WINDOW_DAYS * DAY)), sql`${stockLedger.occurredAt} <= ${now.toISOString()}`))
    .groupBy(stockLedger.itemId);
  return new Map(rows.map((r) => [r.itemId, Math.max(0, Number(r.out)) / USE_WINDOW_DAYS] as const));
}

export const lastsDaysOf = (onHand: number, perDay: number | undefined): number | null =>
  perDay === undefined || perDay <= 0 ? null : Math.floor(onHand / perDay);

const placeName = (p: Place | undefined): string => (p === undefined ? "" : p.kind === "shelf" ? (p.departmentName ?? p.name) : p.name);

export async function stockItem(db: Db, actor: Actor, itemId: string, opts: { storeId?: string } = {}, now: Date = new Date()): Promise<WireStockItem> {
  await requireStockReader(db, actor);
  await requireStoresItem(db, itemId);
  const places = await placesOf(db);
  const store = storeFor(places, opts.storeId);
  const [row] = await rowsOf(db, places, store?.id ?? null, [itemId], now);
  if (row === undefined) throw new StoresError("unknown_item", `item ${itemId} is not an active Stores item`, { itemId });
  const onHand = (await onHandOf(db, places, [itemId])).get(itemId) ?? new Map<string, number>();

  const where = places.ordered.filter((p) => (onHand.get(p.id) ?? 0) !== 0)
    .map((p) => ({ id: p.id, name: placeName(p), kind: p.kind, qty: onHand.get(p.id)! }));

  // On its way: each open transfer between Stores places, what of this item is still between its two signatures.
  const placeIds = [...places.all.keys()];
  const open = placeIds.length === 0 ? [] : await (db as Db).select({
    transferId: transfers.id, status: transfers.status, issued: transferLines.qtyIssued, received: transferLines.qtyReceived,
    indentId: storeIndents.id, indentNo: storeIndents.indentNo,
  }).from(transfers)
    .innerJoin(transferLines, eq(transferLines.transferId, transfers.id))
    .innerJoin(stockBatches, eq(stockBatches.id, transferLines.batchId))
    .leftJoin(storeIndents, eq(storeIndents.transferId, transfers.id))
    .where(and(eq(stockBatches.itemId, itemId), inArray(transfers.status, ["in_transit", "discrepancy"]),
      or(inArray(transfers.fromResourceId, placeIds), inArray(transfers.toResourceId, placeIds))));
  const byTransfer = new Map<string, { indentId: string | null; indentNo: string | null; qty: number }>();
  for (const o of open) {
    const qty = o.status === "in_transit" ? o.issued : o.issued - (o.received ?? 0);
    if (qty <= 0) continue;
    const cur = byTransfer.get(o.transferId) ?? { indentId: o.indentId, indentNo: o.indentNo, qty: 0 };
    cur.qty += qty;
    byTransfer.set(o.transferId, cur);
  }

  const moves = await movesOf(db, places, itemId);
  const perDay = store === null ? undefined : (await usePerDayAt(db, store.id, [itemId], now)).get(itemId);
  return {
    row, places: where, transit: [...byTransfer.values()], moves,
    usePerDay: perDay === undefined ? null : Math.round(perDay * 10) / 10,
    lastsDays: lastsDaysOf(row.inStore, perDay),
  };
}

/** The last moves of an item at the Stores places, newest first: who gave and who got, from the ledger's own rows. */
async function movesOf(db: Db | Tx, places: Places, itemId: string): Promise<WireStockMove[]> {
  const placeIds = [...places.all.keys()];
  if (placeIds.length === 0) return [];
  const rows = await (db as Db).select().from(stockLedger)
    .where(and(eq(stockLedger.itemId, itemId), inArray(stockLedger.resourceId, placeIds)))
    .orderBy(desc(stockLedger.seq)).limit(MOVES_SHOWN);
  if (rows.length === 0) return [];
  const transferIds = [...new Set(rows.filter((r) => r.refType === "transfer" && r.refId !== null).map((r) => r.refId!))];
  const tr = new Map(transferIds.length === 0 ? [] : (await (db as Db).select({ id: transfers.id, from: transfers.fromResourceId, to: transfers.toResourceId, indentNo: storeIndents.indentNo })
    .from(transfers).leftJoin(storeIndents, eq(storeIndents.transferId, transfers.id)).where(inArray(transfers.id, transferIds))).map((t) => [t.id, t] as const));
  const grnIds = [...new Set(rows.filter((r) => r.refType === "grn" && r.refId !== null).map((r) => r.refId!))];
  const grnNo = new Map(grnIds.length === 0 ? [] : (await (db as Db).select({ id: grns.id, no: grns.grnNo }).from(grns).where(inArray(grns.id, grnIds))).map((g) => [g.id, g.no] as const));
  // A transfer's other end may be a place outside Stores' list (never, today) — read its name from the registry then.
  const others = [...new Set([...tr.values()].flatMap((t) => [t.from, t.to]).filter((id) => !places.all.has(id)))];
  const otherNames = new Map(others.length === 0 ? [] : (await (db as Db).select({ id: resources.id, name: resources.name }).from(resources).where(inArray(resources.id, others))).map((r) => [r.id, r.name] as const));
  const nameOf = (id: string): string => (places.all.has(id) ? placeName(places.all.get(id)) : (otherNames.get(id) ?? ""));
  const who = await peopleNamed(db, rows.map((r) => r.actorId));
  return rows.map((r): WireStockMove => {
    const t = r.refId === null ? undefined : tr.get(r.refId);
    const base = { at: r.occurredAt.toISOString(), place: nameOf(r.resourceId), qty: r.qtyDelta, by: who(r.actorId), indentNo: t?.indentNo ?? null, docNo: null as string | null, other: null as string | null };
    if (r.reason === "issue") return { ...base, kind: "given", other: t === undefined ? null : nameOf(t.to) };
    if (r.reason === "receive") return { ...base, kind: "received", other: t === undefined ? null : nameOf(t.from) };
    if (r.reason === "return") return { ...base, kind: "returned", other: t === undefined ? null : nameOf(r.qtyDelta > 0 ? t.to : t.from) };
    if (r.reason === "grn") return { ...base, kind: "supplier", docNo: r.refId === null ? null : (grnNo.get(r.refId) ?? null) };
    if (r.reason === "consume") return { ...base, kind: r.refType === "shelf_check" ? "counted" : "used" };
    return { ...base, kind: r.refType === OPENING_BALANCE_REF_TYPE ? "opening" : "adjusted" };
  });
}
