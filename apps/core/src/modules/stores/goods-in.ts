import { and, desc, eq, gte, inArray, isNotNull, isNull, ne, notInArray, or } from "drizzle-orm";
import { withTx } from "../../kernel/db/client";
import { grnLines, grns, items, purchaseOrders, users, vendors } from "../../kernel/db/schema";
import {
  BATCH_MANDATORY_CLASSES, NON_SUPPLIER_VENDOR_CODES, assertNotPoApprover, captureGrn, lastPurchaseByItem, listCounts, listPurchaseOrders,
  loadMaterialsSettings, myCounts, receivableLines, scheduleCount,
} from "../materials";
import { STORES_GRN_QC, holds, recordAct } from "./access";
import { linkBillRead } from "./bill-read";
import { StoresError } from "./errors";
import { searchStoresItems } from "./items";
import { listStoresStores } from "./shelves";
import type { CountHeader, PriceReasonCode } from "../materials";
import type {
  Actor, WireGoodsGrn, WireGoodsIn, WireGoodsInCaptured, WireGoodsItem, WireGoodsOrder, WireStoresCount, WireStoresCounts, WireStoresPlace,
} from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1154 (spec item 6, D4; slice R3) — RECEIVE GOODS AND COUNTS INSIDE STORES, FOR STORES PLACES ONLY.
 *
 * Until now a delivery into the central store had no Stores screen (the pharmacy office's GRN gate lists pharmacy
 * stores only, `materials/stores.ts` `listStores`), and a count of the central store had none either. Both engines are
 * materials' and stay exactly as built; this file only CHOOSES THE PLACE and hands the act to materials through its
 * `index.ts`:
 *   · a delivery is `materials.captureGrn` into a Stores place, in this module's transaction, with one `grn_capture`
 *     act; the second person's check and the stock come through `grn-qc.ts` (`stores.grn.qc`: QC, then post), so the
 *     price check (2 % rule), the PO approver / receiver pair and the hospital's two-person setting all apply unchanged;
 *   · a count is `materials.scheduleCount` at a Stores place; the blind sheet, the submission, the review, the
 *     variance's approval and its posting are materials' own routes, unchanged.
 *
 * THE PLACES (DECIDED, standard practice): goods come in at the central store or a Stores sub-store; a count is taken
 * at those and at the night store. Never a pharmacy store (`not_stores_place`), and never a department shelf: a shelf
 * receives only through a request (decision 7, `receiveAtShelf`) and is counted by its own check.
 */

const GRN_CAPTURE = "materials.grn.capture";
const COUNTS_MANAGE = "materials.counts.manage";
const COUNTS_PERFORM = "materials.counts.perform";
const RECEIVE_KINDS: readonly string[] = ["central", "sub"];
const COUNT_KINDS: readonly string[] = ["central", "sub", "night"];
const KIND_ORDER: Record<string, number> = { central: 0, sub: 1, night: 2 };
const OPEN_PO = ["approved", "sent", "part_received"] as const;
const WAITING = ["gate_qc", "accepted", "partially_accepted"];
const RECENT_DAYS = 7;
const DAY_MS = 86_400_000;

export type StoresPlaceUse = "receive" | "count";

/** The Stores places a delivery may go into (`receive`) or a count may be taken at (`count`); the central store first. */
export async function storesPlacesFor(db: Db, use: StoresPlaceUse): Promise<WireStoresPlace[]> {
  const kinds = use === "receive" ? RECEIVE_KINDS : COUNT_KINDS;
  return (await listStoresStores(db)).filter((s) => kinds.includes(s.kind))
    .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || a.code.localeCompare(b.code))
    .map((s) => ({ id: s.id, code: s.code, name: s.name, kind: s.kind as WireStoresPlace["kind"] }));
}

async function requirePlace(db: Db, use: StoresPlaceUse, storeId: string): Promise<WireStoresPlace> {
  const place = (await storesPlacesFor(db, use)).find((p) => p.id === storeId);
  if (place === undefined) {
    throw new StoresError("not_stores_place", use === "receive"
      ? "goods are received here into the central store or a Stores sub-store only"
      : "counts here are of the central, sub or night store only", { storeId });
  }
  return place;
}

const isDated = (klass: string): boolean => (BATCH_MANDATORY_CLASSES as readonly string[]).includes(klass);

/** Cost of one base unit on each item's last paid delivery (`materials.lastPurchaseByItem`: per pack, so divided back). */
async function lastCosts(db: Db, itemIds: readonly string[]): Promise<Map<string, number>> {
  const last = await lastPurchaseByItem(db, [...new Set(itemIds)]);
  return new Map([...last].map(([id, l]) => [id, Math.round(l.ratePaise / Math.max(1, l.multiplier))] as const));
}

/** #1166: what the delivery form needs of items a bill's lines matched: batch-and-expiry, and the last cost. */
export async function goodsItemFacts(db: Db, itemIds: readonly string[]): Promise<Record<string, { dated: boolean; lastCostPaise: number | null }>> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return {};
  const klass = new Map((await db.select({ id: items.id, klass: items.class }).from(items).where(inArray(items.id, ids))).map((r) => [r.id, r.klass] as const));
  const costs = await lastCosts(db, ids);
  return Object.fromEntries(ids.map((id) => [id, { dated: isDated(klass.get(id) ?? ""), lastCostPaise: costs.get(id) ?? null }] as const));
}

/** The delivery form's item search: Stores items only (never a drug), with the batch-and-expiry flag and the last cost. */
export async function goodsItems(db: Db, actor: Actor, q: string): Promise<WireGoodsItem[]> {
  if (!(await holds(db, actor, GRN_CAPTURE))) throw new StoresError("not_permitted", "receiving goods is the storekeeper's and the materials head's", { permission: GRN_CAPTURE });
  const found = await searchStoresItems(db, q);
  if (found.length === 0) return [];
  const klass = new Map((await db.select({ id: items.id, klass: items.class }).from(items).where(inArray(items.id, found.map((f) => f.id)))).map((r) => [r.id, r.klass] as const));
  const costs = await lastCosts(db, found.map((f) => f.id));
  return found.map((f) => ({
    id: f.id, code: f.code, name: f.name, baseUom: f.baseUom, dated: isDated(klass.get(f.id) ?? ""), lastCostPaise: costs.get(f.id) ?? null,
  }));
}

/** Receive goods: the places, the suppliers, the open orders into Stores places, and the deliveries of the last week. */
export async function goodsInView(db: Db, actor: Actor, now: Date = new Date()): Promise<WireGoodsIn> {
  const capture = await holds(db, actor, GRN_CAPTURE);
  const sign = await holds(db, actor, STORES_GRN_QC);
  if (!capture && !sign) {
    throw new StoresError("not_permitted", "receiving goods is the storekeeper's and the materials head's", { permission: GRN_CAPTURE });
  }
  const places = await storesPlacesFor(db, "receive");
  const placeIds = places.map((p) => p.id);
  const names = new Map(places.map((p) => [p.id, p.name] as const));

  const suppliers = !capture ? [] : (await db.select({ id: vendors.id, code: vendors.code, legal: vendors.legalName, trade: vendors.tradeName }).from(vendors)
    .where(and(eq(vendors.status, "active"), notInArray(vendors.code, [...NON_SUPPLIER_VENDOR_CODES]))).orderBy(vendors.legalName))
    .map((v) => ({ id: v.id, code: v.code, name: v.trade ?? v.legal }));

  // Open orders into a Stores place, each with what is still to come (materials' own receivable read).
  const orders: WireGoodsOrder[] = [];
  if (capture && placeIds.length > 0) {
    const open = (await listPurchaseOrders(db, actor, { statuses: [...OPEN_PO] })).filter((po) => placeIds.includes(po.storeResourceId));
    for (const po of open) {
      const r = await receivableLines(db, actor, po.id);
      if (r.lines.length === 0) continue;
      const meta = new Map((await db.select({ id: items.id, klass: items.class, baseUom: items.baseUom }).from(items)
        .where(inArray(items.id, r.lines.map((l) => l.itemId)))).map((x) => [x.id, x] as const));
      const costs = await lastCosts(db, r.lines.map((l) => l.itemId));
      orders.push({
        id: po.id, poNo: po.poNo, vendorId: po.vendorId, vendorName: po.vendorName, storeId: po.storeResourceId, expectedDate: po.expectedDate,
        lines: r.lines.map((l) => ({
          itemId: l.itemId, itemCode: l.itemCode, itemName: l.itemName, baseUom: meta.get(l.itemId)?.baseUom ?? l.uom, orderedBase: l.remainingBase,
          unitCostPaise: l.unitCostPaise, dated: isDated(meta.get(l.itemId)?.klass ?? ""),
          lastCostPaise: costs.get(l.itemId) ?? null,
        })),
      });
    }
  }

  // Deliveries into a Stores place: the last week's, and every one still waiting for the second person.
  const since = new Date(now.getTime() - RECENT_DAYS * DAY_MS);
  const heads = placeIds.length === 0 ? [] : await db.select({ g: grns, vendor: vendors.legalName, trade: vendors.tradeName, poNo: purchaseOrders.poNo })
    .from(grns).innerJoin(vendors, eq(vendors.id, grns.vendorId)).leftJoin(purchaseOrders, eq(purchaseOrders.id, grns.purchaseOrderId))
    .where(and(inArray(grns.storeResourceId, placeIds), ne(grns.status, "draft"), or(gte(grns.createdAt, since), inArray(grns.status, WAITING))))
    .orderBy(desc(grns.createdAt)).limit(100);
  const grnIds = heads.map((h) => h.g.id);
  const lines = grnIds.length === 0 ? [] : await db.select({ l: grnLines, name: items.name, baseUom: items.baseUom })
    .from(grnLines).innerJoin(items, eq(items.id, grnLines.itemId)).where(inArray(grnLines.grnId, grnIds)).orderBy(grnLines.id);
  const people = await personNames(db, heads.flatMap((h) => [h.g.capturedBy, h.g.qcBy]));
  const person = (id: string): { id: string; name: string } => ({ id, name: people.get(id) ?? id });
  const out: WireGoodsGrn[] = heads.map(({ g, vendor, trade, poNo }) => ({
    id: g.id, grnNo: g.grnNo, storeId: g.storeResourceId, storeName: names.get(g.storeResourceId) ?? "", vendorName: trade ?? vendor,
    challanNo: g.challanNo, invoiceNo: g.invoiceNo, status: g.status, capturedBy: person(g.capturedBy), capturedAt: g.createdAt.toISOString(),
    qcBy: g.qcBy === null ? null : person(g.qcBy), postedAt: g.postedAt?.toISOString() ?? null, poNo: poNo ?? null,
    lines: lines.filter((x) => x.l.grnId === g.id).map((x) => ({
      itemId: x.l.itemId, itemName: x.name, qtyBase: x.l.qtyBase, baseUom: x.baseUom, unitCostPaise: x.l.unitCostPaise,
      batchNo: x.l.batchNo, expiryDate: x.l.expiryDate,
    })),
  }));

  const settings = await loadMaterialsSettings(db);
  return { places, suppliers, orders, grns: out, may: { capture, sign }, twoPerson: settings.grnQcNeedsSecondPerson };
}

async function personNames(db: Db, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => x !== null))];
  if (wanted.length === 0) return new Map();
  return new Map((await db.select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, wanted))).map((u) => [u.id, u.name] as const));
}

export type GoodsInInput = {
  storeId: string; vendorId: string; purchaseOrderId?: string | null; challanNo: string; challanDate: string; invoiceNo?: string | null;
  /** #1166 (decision 0110): the reading of the supplier's bill this delivery was filled from; it goes with this receipt. */
  billReadId?: string | null;
  lines: {
    itemId: string; uom: string; qtyInUom: number; unitCostPaise: number; batchNo?: string | null; expiryDate?: string | null;
    priceReason?: { code: PriceReasonCode; text?: string | null } | null;
    /** #1166: the bill's line this receipt line was filled from (so the draft bill takes that line's rate). */
    billLineId?: string | null;
  }[];
};

/**
 * "Receive into Central store": the delivery as counted, into a Stores place, through materials' GRN capture. Nothing
 * moves yet: the GRN waits at the gate (`gate_qc`) for the second person's check and post (`grn-qc.ts`).
 */
export async function receiveGoods(db: Db, actor: Actor, input: GoodsInInput, now: Date = new Date()): Promise<WireGoodsInCaptured> {
  if (!(await holds(db, actor, GRN_CAPTURE))) throw new StoresError("not_permitted", "receiving goods is the storekeeper's and the materials head's", { permission: GRN_CAPTURE });
  const place = await requirePlace(db, "receive", input.storeId);
  const ids = [...new Set(input.lines.map((l) => l.itemId))];
  const known = await db.select({ id: items.id }).from(items)
    .where(and(inArray(items.id, ids), isNotNull(items.trackMode), ne(items.class, "drug"), isNull(items.mergedIntoItemId)));
  const foreign = ids.find((i) => !known.some((k) => k.id === i));
  if (foreign !== undefined) throw new StoresError("not_stores_line", "a medicine is received at the pharmacy's gate, not here", { itemId: foreign });
  // PARITY P2, as the materials route asks it: the person who approved the order does not receive it.
  if (input.purchaseOrderId != null) await assertNotPoApprover(db, actor, input.purchaseOrderId);
  return withTx(db, async (tx) => {
    const r = await captureGrn(tx, actor, {
      vendorId: input.vendorId, source: "challan", storeResourceId: place.id, challanNo: input.challanNo.trim(), challanDate: input.challanDate,
      invoiceNo: input.invoiceNo ?? null, purchaseOrderId: input.purchaseOrderId ?? null, now,
      lines: input.lines.map((l) => ({
        itemId: l.itemId, uom: l.uom, qtyInUom: l.qtyInUom, unitCostPaise: l.unitCostPaise,
        batchNo: l.batchNo ?? null, expiryDate: l.expiryDate ?? null, priceReason: l.priceReason ?? null,
      })),
    });
    await recordAct(tx, actor, now, {
      act: "grn_capture", storeId: place.id, refId: r.grnId,
      after: { grnNo: r.grnNo, vendorId: input.vendorId, challanNo: input.challanNo.trim(), purchaseOrderId: input.purchaseOrderId ?? null },
      lines: input.lines.map((l) => ({ itemId: l.itemId, uom: l.uom, qty: l.qtyInUom })),
    });
    // #1166: the bill's reading goes with this receipt, in the same transaction (one reading, one receipt).
    if (input.billReadId != null) {
      await linkBillRead(tx, actor, input.billReadId, {
        grnId: r.grnId, storeId: place.id,
        picks: input.lines.flatMap((l) => (l.billLineId == null ? [] : [{ billLineId: l.billLineId, itemId: l.itemId }])),
      }, now);
    }
    return r;
  });
}

// ═══════════════════════════════ Counts ═══════════════════════════════

const countOf = (h: CountHeader): WireStoresCount => ({
  id: h.id, storeId: h.storeResourceId, storeCode: h.storeCode, storeName: h.storeName, status: h.status,
  counter: { id: h.counterUserId, name: h.counterName }, scheduledBy: h.scheduledBy, frozenAt: h.frozenAt, countedAt: h.countedAt,
  submittedAt: h.submittedAt, closedAt: h.closedAt, closeNote: h.closeNote, cancelReason: h.cancelReason, recountOf: h.recountOf,
});

/** Counts: the Stores places, every count taken at one (the manager's), and the reader's own sheets there (a counter's). */
export async function storesCounts(db: Db, actor: Actor): Promise<WireStoresCounts> {
  const start = await holds(db, actor, COUNTS_MANAGE);
  const count = await holds(db, actor, COUNTS_PERFORM);
  if (!start && !count) throw new StoresError("not_permitted", "counts are the materials head's and the counters'", { permission: COUNTS_MANAGE });
  const places = await storesPlacesFor(db, "count");
  const at = new Set(places.map((p) => p.id));
  const counts = start ? (await listCounts(db, actor)).filter((c) => at.has(c.storeResourceId)).map(countOf) : [];
  const mine = count ? (await myCounts(db, actor)).filter((c) => at.has(c.storeResourceId)).map(countOf) : [];
  return { places, counts, mine, may: { start, count } };
}

/** "Start a count" at a Stores place: materials freezes the books and picks the counter (never the store's keepers). */
export async function startStoresCount(db: Db, actor: Actor, storeId: string, now: Date = new Date()): Promise<WireStoresCount> {
  if (!(await holds(db, actor, COUNTS_MANAGE))) throw new StoresError("not_permitted", "a count is started by the materials head", { permission: COUNTS_MANAGE });
  const place = await requirePlace(db, "count", storeId);
  return countOf(await scheduleCount(db, actor, { storeResourceId: place.id }, now));
}

