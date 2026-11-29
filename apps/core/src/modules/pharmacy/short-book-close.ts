import { and, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { appendEvent } from "../../kernel/events/append";
import { withTx } from "../../kernel/db/client";
import { eventIdempotency, pharmacyShortBook, purchaseOrderLines, purchaseOrders, supplierReturnLines } from "../../kernel/db/schema";
import { getGrn, grnReceived, purchaseOrderCancelled, purchaseOrderSent, supplierReturnDispatched } from "../materials";
import { SHORT_BOOK_REOPEN_DAYS } from "./config";
import { shortBookNoted, shortBookResolved } from "./events";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { DispatchedEvent, Handler } from "../../kernel/events/subscriptions";

/**
 * ═══ SPEC #1067 — THE SHORT BOOK CLOSED BY THE PURCHASE ITSELF ═══
 *
 * `docs/specs/1067-pharmacy-min-max-short-book.md` (owner approved 2026-11-29). Materials' own events drive it, through
 * the worker's dispatch (`pharmacyManifest` subscribes this consumer to the four):
 *   - `purchase_order.sent` — every OPEN entry at the PO's store for an item on the PO is marked on order with the PO
 *     ("On order / ऑर्डर हुआ"); it stays open. An entry already on order with another PO keeps the first.
 *   - `purchase_order.cancelled` — the entries on order with THAT PO return to open (no PO); the next PO sent marks
 *     them again.
 *   - `grn.received` (a posted GRN) — each accepted line adds to the open entry's `received_base` at that store; the
 *     entry closes as `received` once that covers what is wanted (`wantedBaseOf`; nothing known = the first receipt
 *     closes it). A part receipt leaves it open for the rest.
 *   - `supplier_return.dispatched` — a line of an item sent back within 7 days of the receipt that closed its entry,
 *     for any reason but expiry (damaged or wrong goods; materials has no "wrong" reason, so wrong goods go as
 *     damaged), opens a NEW entry, source `reopen`, `reopened_from` the closed one, for the quantity sent back. A
 *     closed row is never edited; when an entry is already open for the item, that one stands.
 * Closing by hand (`resolveShortBookEntry`) stays. Idempotent per event (the `event_idempotency` claim).
 */
export const PHARMACY_SHORT_BOOK_CONSUMER = "pharmacy.short_book";
export const SHORT_BOOK_CLOSE_EVENTS = [purchaseOrderSent.name, purchaseOrderCancelled.name, grnReceived.name, supplierReturnDispatched.name] as const;
const SYSTEM_ID = "pharmacy-short-book";
const DAY_MS = 86_400_000;
/** Return reasons that are about the date, not the goods: they never reopen an entry. */
const EXPIRY_REASONS = ["expired", "near_expiry"];

type Ev = Pick<DispatchedEvent, "eventId" | "name" | "payload" | "occurredAt">;

/** The `consumers.ts` claim: one row per (consumer, event), the unique key is the arbiter. */
async function claim(tx: Tx, eventId: string): Promise<boolean> {
  const claimed = await tx.insert(eventIdempotency)
    .values({ idempotencyKey: `${PHARMACY_SHORT_BOOK_CONSUMER}:${eventId}`, eventId })
    .onConflictDoNothing({ target: eventIdempotency.idempotencyKey })
    .returning({ eventId: eventIdempotency.eventId });
  return claimed.length > 0;
}

/** The PO's store and the items on it (materials' order, read as `office.ts` reads it). */
async function poStoreItems(tx: Tx, poId: string): Promise<{ storeResourceId: string; itemIds: string[] } | null> {
  const [po] = await tx.select({ storeResourceId: purchaseOrders.storeResourceId }).from(purchaseOrders).where(eq(purchaseOrders.id, poId));
  if (po === undefined) return null;
  const lines = await tx.selectDistinct({ itemId: purchaseOrderLines.itemId }).from(purchaseOrderLines).where(eq(purchaseOrderLines.purchaseOrderId, poId));
  return { storeResourceId: po.storeResourceId, itemIds: lines.map((l) => l.itemId) };
}

async function onSent(tx: Tx, poId: string, at: Date): Promise<number> {
  const po = await poStoreItems(tx, poId);
  if (po === null || po.itemIds.length === 0) return 0;
  const marked = await tx.update(pharmacyShortBook).set({ purchaseOrderId: poId, onOrderAt: at })
    .where(and(
      eq(pharmacyShortBook.storeResourceId, po.storeResourceId), inArray(pharmacyShortBook.itemId, po.itemIds),
      isNull(pharmacyShortBook.resolvedAt), isNull(pharmacyShortBook.purchaseOrderId),
    )).returning({ id: pharmacyShortBook.id });
  return marked.length;
}

async function onCancelled(tx: Tx, poId: string): Promise<number> {
  const back = await tx.update(pharmacyShortBook).set({ purchaseOrderId: null, onOrderAt: null })
    .where(and(eq(pharmacyShortBook.purchaseOrderId, poId), isNull(pharmacyShortBook.resolvedAt))).returning({ id: pharmacyShortBook.id });
  return back.length;
}

async function onReceived(tx: Tx, grnId: string, at: Date): Promise<number> {
  const grn = await getGrn(tx, grnId);
  if (grn === undefined || grn.status !== "posted") return 0;
  const byItem = new Map<string, number>();
  for (const l of grn.lines) if (l.qtyAcceptedBase > 0) byItem.set(l.itemId, (byItem.get(l.itemId) ?? 0) + l.qtyAcceptedBase);
  const by = grn.updatedBy ?? SYSTEM_ID;
  const actor: Actor = { type: "user", id: by };
  let changed = 0;
  for (const [itemId, qty] of byItem) {
    const [row] = await tx.update(pharmacyShortBook).set({ receivedBase: sql`${pharmacyShortBook.receivedBase} + ${qty}` })
      .where(and(eq(pharmacyShortBook.storeResourceId, grn.storeResourceId), eq(pharmacyShortBook.itemId, itemId), isNull(pharmacyShortBook.resolvedAt)))
      .returning();
    if (row === undefined) continue;
    changed += 1;
    const wanted = Math.max(row.qtyWanted ?? 0, row.askedQtyBase);
    if (wanted > 0 && row.receivedBase < wanted) continue;
    const [closed] = await tx.update(pharmacyShortBook).set({ resolvedAt: at, resolvedBy: by, resolution: "received" })
      .where(and(eq(pharmacyShortBook.id, row.id), isNull(pharmacyShortBook.resolvedAt))).returning();
    if (closed === undefined) continue;
    await appendEvent(tx, shortBookResolved.make({
      occurredAt: at, actor, correlationId: closed.id, payload: { entryId: closed.id, storeResourceId: closed.storeResourceId, resolution: "received" },
    }));
  }
  return changed;
}

async function onReturned(tx: Tx, payload: unknown, at: Date): Promise<number> {
  const parsed = supplierReturnDispatched.payloadSchema.safeParse(payload);
  if (!parsed.success) return 0;
  const p = parsed.data;
  const reasons = new Map((await tx.select({ id: supplierReturnLines.id, reason: supplierReturnLines.reason }).from(supplierReturnLines)
    .where(inArray(supplierReturnLines.id, p.lines.map((l) => l.lineId)))).map((r) => [r.id, r.reason] as const));
  const back = new Map<string, { storeResourceId: string; itemId: string; qty: number }>();
  for (const l of p.lines) {
    if (EXPIRY_REASONS.includes(reasons.get(l.lineId) ?? "expired")) continue;
    const key = `${l.storeResourceId}:${l.itemId}`;
    const cur = back.get(key) ?? { storeResourceId: l.storeResourceId, itemId: l.itemId, qty: 0 };
    cur.qty += l.qtyBase;
    back.set(key, cur);
  }
  const actor: Actor = { type: "user", id: p.dispatchedBy };
  const since = new Date(at.getTime() - SHORT_BOOK_REOPEN_DAYS * DAY_MS);
  let opened = 0;
  for (const b of back.values()) {
    const [closed] = await tx.select().from(pharmacyShortBook).where(and(
      eq(pharmacyShortBook.storeResourceId, b.storeResourceId), eq(pharmacyShortBook.itemId, b.itemId), eq(pharmacyShortBook.resolution, "received"),
      gte(pharmacyShortBook.resolvedAt, since), lte(pharmacyShortBook.resolvedAt, at),
    )).orderBy(desc(pharmacyShortBook.resolvedAt), desc(pharmacyShortBook.id)).limit(1);
    if (closed === undefined) continue;
    const [row] = await tx.insert(pharmacyShortBook).values({
      id: newId(), storeResourceId: b.storeResourceId, itemId: b.itemId, drugName: closed.drugName, qtyWanted: b.qty > 0 ? b.qty : null, source: "reopen",
      dispenseId: null, notedBy: p.dispatchedBy, notedAt: at, reopenedFrom: closed.id,
    }).onConflictDoNothing().returning();
    if (row === undefined) continue;
    opened += 1;
    await appendEvent(tx, shortBookNoted.make({
      occurredAt: at, actor, correlationId: row.id,
      payload: { entryId: row.id, storeResourceId: row.storeResourceId, itemId: row.itemId, drugName: row.drugName, qtyWanted: row.qtyWanted, source: "reopen", dispenseId: null },
    }));
  }
  return opened;
}

/** One event, inside the caller's transaction. `handled: false` = this event was already applied. */
export async function handleShortBookEvent(tx: Tx, e: Ev): Promise<{ handled: boolean; changed: number }> {
  if (!(await claim(tx, e.eventId))) return { handled: false, changed: 0 };
  const at = e.occurredAt;
  switch (e.name) {
    case purchaseOrderSent.name: {
      const p = purchaseOrderSent.payloadSchema.safeParse(e.payload);
      return { handled: true, changed: p.success ? await onSent(tx, p.data.purchaseOrderId, at) : 0 };
    }
    case purchaseOrderCancelled.name: {
      const p = purchaseOrderCancelled.payloadSchema.safeParse(e.payload);
      return { handled: true, changed: p.success ? await onCancelled(tx, p.data.purchaseOrderId) : 0 };
    }
    case grnReceived.name: {
      const p = grnReceived.payloadSchema.safeParse(e.payload);
      return { handled: true, changed: p.success ? await onReceived(tx, p.data.grnId, at) : 0 };
    }
    case supplierReturnDispatched.name:
      return { handled: true, changed: await onReturned(tx, e.payload, at) };
    default:
      return { handled: true, changed: 0 };
  }
}

export function shortBookConsumer(db: Db): Handler {
  return async (e: DispatchedEvent): Promise<void> => {
    if (!(SHORT_BOOK_CLOSE_EVENTS as readonly string[]).includes(e.name)) {
      // The manifest routes exactly these four here; anything else means the two halves drifted.
      throw new Error(`pharmacy short-book consumer: no branch for event "${e.name}"`);
    }
    await withTx(db, (tx) => handleShortBookEvent(tx, e));
  };
}
