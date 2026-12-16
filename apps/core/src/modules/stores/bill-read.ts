import { createHash } from "node:crypto";
import { Logger } from "@nestjs/common";
import { and, asc, eq, isNull } from "drizzle-orm";
import { STORES_BULK_PAGE_MAX_BYTES, newId } from "@hmis/contracts";
import { raiseNotice } from "../../kernel/alerts/notices";
import { istDayString } from "../../kernel/approvals/cumulative";
import { withTx } from "../../kernel/db/client";
import { grns, purchaseOrderLines, purchaseOrders, storesBillReads, supplierBills, vendors } from "../../kernel/db/schema";
import { MaterialsError, billDraftFromGrn, createSupplierBill } from "../materials";
import { STORES_GRN_QC, holds } from "./access";
import {
  EMPTY_DOC_HEADER, assertDocumentReadRoom, docReadState, matchDocumentLines, mergeDocHeaders, normalUnit, readDocumentPages, sheetLinesToDocLines,
} from "./doc-reader";
import { StoresError } from "./errors";
import { goodsItemFacts, storesPlacesFor } from "./goods-in";
import { holdersOf } from "./tickets";
import type { DocHeader, DocLine, DocPageFailure, DocPageKind, DocReadDeps, DocSheetLineInput } from "./doc-reader";
import type { BillLineInput } from "../materials";
import type { DocumentStore } from "../../kernel/documents/store";
import type { Actor, StoresBillDraftOutcome, WireBillRead, WireBillReadSetup, WireBillSource, WireDocLine } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * #1166 (decision 0110) — RECEIVE GOODS, FILLED FROM THE SUPPLIER'S BILL
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * The storekeeper photographs the bill (several pages), or chooses a photo, a small PDF or the supplier's sheet (read in
 * the browser, as bulk add does). The caller-neutral reader (`doc-reader.ts`) reads each page once, metered as one
 * `copilot_asks` row under `stores.bill_read` (decision 0064's cap; vision_off / agent_paused / vision_cap refused before
 * any call), and returns the lines and the bill's head. This file keeps the reading (`stores_bill_reads`: the files in the
 * document store under `stores-bill/YYYY/MM/<read>/<source>.<ext>`, the header, the lines as read) and matches the lines
 * on every read, the order's items first.
 *
 * WHAT IT NEVER DOES (owner, 2026-12-11): fill the counted quantity. The screen shows the billed quantity beside the
 * count; "Same as bill" or "All match the bill" are a person's acts. Nothing reaches the receipt before Save, and Save is
 * `receiveGoods` unchanged but for naming the reading (`linkBillRead`, same transaction: one reading, one receipt).
 *
 * WHEN THE RECEIPT POSTS (`draftBillFromRead`, called by `postStoresGrn` after its own transaction commits, so nothing
 * here can undo the post): one DRAFT supplier bill through materials' `createSupplierBill` — the bill number and date
 * read from the photo, the receipt's accepted lines (materials' `billDraftFromGrn` prefill) at the rates and GST read
 * from the bill where the bill's unit is the line's unit. Never matched, accepted, held or paid here: it waits in the
 * paying desk's To book. No bill number (a delivery note), a number already used for that supplier this financial year,
 * or any other refusal drafts nothing, and the people who book bills get one notice saying why.
 */
export type BillReadDeps = DocReadDeps & { store: DocumentStore };
export const BILL_READ_INTENT = "stores.bill_read";
export const BILL_READ_MAX_PAGES = 20;
export const BILL_READ_MAX_LINES = 300;
const GRN_CAPTURE = "materials.grn.capture";
const BILLS_MANAGE = "materials.bills.manage";
const STALE_READ_MS = 5 * 60_000;
const log = new Logger("stores-bill-read");

type Source = WireBillSource & {
  sha256: string | null; documentKey: string | null; at: string; readStartedAt?: string | null; header?: DocHeader | null;
};
/** A line as read; `pickedItemId` is the item the storekeeper chose for it at Save (a gold line, or a change). */
type Line = DocLine & { pickedItemId?: string | null };
type Row = typeof storesBillReads.$inferSelect;

const sourcesOf = (r: Row): Source[] => r.sources as unknown as Source[];
const linesOf = (r: Row): Line[] => r.lines as unknown as Line[];
const headerOf = (r: Row): DocHeader => ({ ...EMPTY_DOC_HEADER, ...(r.header as Partial<DocHeader>) });
const publicSource = (s: Source): WireBillSource => ({
  id: s.id, kind: s.kind, name: s.name, lines: s.lines, status: s.status, failure: s.failure, mimeType: s.mimeType, pageKind: s.pageKind,
});

async function requireCapture(db: Db | Tx, actor: Actor): Promise<void> {
  if (!(await holds(db, actor, GRN_CAPTURE))) throw new StoresError("not_permitted", "receiving goods is the storekeeper's and the materials head's", { permission: GRN_CAPTURE });
}

async function requireRead(db: Db | Tx, readId: string, lock = false): Promise<Row> {
  const q = db.select().from(storesBillReads).where(eq(storesBillReads.id, readId));
  const [row] = lock ? await q.for("update") : await q;
  if (row === undefined) throw new StoresError("unknown_bill_read", `bill reading ${readId} not found`, { readId });
  return row;
}

/** Only the person who started a reading adds to it, and only until it feeds a receipt. */
function requireOpen(actor: Actor, r: Row): void {
  if (r.madeBy !== actor.id) throw new StoresError("not_your_read", "this bill was read by someone else; read it again for your delivery");
  if (r.grnId !== null) throw new StoresError("bill_read_used", "this bill's reading already went with a delivery", { grnId: r.grnId });
}

/** Its maker reads a reading, and so does whoever may check and post the receipt it went with (`stores.grn.qc`). */
async function mayRead(db: Db | Tx, actor: Actor, r: Row): Promise<void> {
  if (actor.id === r.madeBy || (await holds(db, actor, STORES_GRN_QC))) return;
  throw new StoresError("not_permitted", "a bill's reading is its storekeeper's and the second checker's", { permission: STORES_GRN_QC });
}

/** The order's items: a near spelling that could be two items is matched to the one the order carries. */
async function orderItems(db: Db | Tx, poId: string | null): Promise<string[]> {
  if (poId === null) return [];
  return (await db.select({ itemId: purchaseOrderLines.itemId }).from(purchaseOrderLines).where(eq(purchaseOrderLines.purchaseOrderId, poId))).map((l) => l.itemId);
}

async function viewOf(db: Db | Tx, actor: Actor, r: Row): Promise<WireBillRead> {
  await mayRead(db, actor, r);
  const lines = await matchDocumentLines(db, linesOf(r), { preferItemIds: await orderItems(db, r.purchaseOrderId) });
  return {
    id: r.id, storeId: r.storeId, purchaseOrderId: r.purchaseOrderId, madeBy: r.madeBy, madeAt: r.madeAt.toISOString(),
    sources: sourcesOf(r).map(publicSource), header: headerOf(r),
    // The item picked at Save is the draft bill's business, not the screen's.
    lines: lines.map((l: WireDocLine & { pickedItemId?: string | null }) => { const out = { ...l }; delete out.pickedItemId; return out; }),
    items: await goodsItemFacts(db as Db, lines.flatMap((l) => (l.match.kind === "matched" || l.match.kind === "likely" ? [l.match.itemId] : []))),
    grnId: r.grnId,
    draft: r.draftOutcome === null ? null : { billId: r.draftBillId, outcome: r.draftOutcome as StoresBillDraftOutcome, code: r.draftCode },
  };
}

export async function getBillRead(db: Db, actor: Actor, readId: string): Promise<WireBillRead> {
  return viewOf(db, actor, await requireRead(db, readId));
}

/** What photo reading can do right now, for the strip's one line. */
export async function billReadSetup(db: Db, deps: BillReadDeps, actor: Actor, now: Date = new Date()): Promise<WireBillReadSetup> {
  await requireCapture(db, actor);
  return { vision: await docReadState(db, deps, now) };
}

type SheetInput = { name: string; sha256: string | null; rows: number; columns: Record<string, string>; lines: readonly DocSheetLineInput[] };

function sheetSource(id: string, input: SheetInput, lines: number, now: Date): Source {
  return {
    id, kind: "sheet", name: input.name.trim().slice(0, 120), lines, status: "read", failure: null, mimeType: null, pageKind: null,
    sha256: input.sha256, documentKey: null, at: now.toISOString(),
  };
}

/** A reading for a delivery into a Stores place (against an order, when one is chosen); a sheet may come with it. */
export async function startBillRead(
  db: Db, actor: Actor, input: { storeId: string; purchaseOrderId?: string | null; sheet?: SheetInput | null }, now: Date = new Date(),
): Promise<WireBillRead> {
  await requireCapture(db, actor);
  if (!(await storesPlacesFor(db, "receive")).some((p) => p.id === input.storeId)) {
    throw new StoresError("not_stores_place", "goods are received here into the central store or a Stores sub-store only", { storeId: input.storeId });
  }
  const poId = input.purchaseOrderId ?? null;
  if (poId !== null) {
    const [po] = await db.select({ store: purchaseOrders.storeResourceId }).from(purchaseOrders).where(eq(purchaseOrders.id, poId));
    if (po === undefined) throw new StoresError("unknown_po", `order ${poId} not found`, { purchaseOrderId: poId });
    if (po.store !== input.storeId) throw new StoresError("bill_read_elsewhere", "that order is for another store", { purchaseOrderId: poId });
  }
  const id = newId();
  const sources: Source[] = [];
  let lines: Line[] = [];
  if (input.sheet != null) {
    const sid = newId();
    lines = sheetLinesToDocLines(sid, input.sheet.lines).slice(0, BILL_READ_MAX_LINES);
    sources.push(sheetSource(sid, input.sheet, lines.length, now));
  }
  await db.insert(storesBillReads).values({
    id, madeBy: actor.id, madeAt: now, storeId: input.storeId, purchaseOrderId: poId,
    sources: sources as unknown as Record<string, unknown>[], header: { ...EMPTY_DOC_HEADER }, lines: lines as unknown as Record<string, unknown>[], updatedAt: now,
  });
  return getBillRead(db, actor, id);
}

/** A sheet joins the reading, its columns already placed in the browser; the same file again replaces its lines. */
export async function addBillSheet(db: Db, actor: Actor, readId: string, input: SheetInput, now: Date = new Date()): Promise<WireBillRead> {
  await requireCapture(db, actor);
  await withTx(db, async (tx) => {
    const r = await requireRead(tx, readId, true);
    requireOpen(actor, r);
    const sources = sourcesOf(r);
    const same = sources.find((s) => s.kind === "sheet" && s.name === input.name.trim() && s.sha256 === input.sha256);
    const id = same?.id ?? newId();
    const lines = sheetLinesToDocLines(id, input.lines);
    const kept = linesOf(r).filter((l) => l.sourceId !== id);
    if (kept.length + lines.length > BILL_READ_MAX_LINES) throw new StoresError("too_many_pages", `at most ${String(BILL_READ_MAX_LINES)} lines on one bill`);
    const next = [...sources.filter((s) => s.id !== id), sheetSource(id, input, lines.length, now)];
    await tx.update(storesBillReads).set({
      sources: next as unknown as Record<string, unknown>[], lines: [...kept, ...lines] as unknown as Record<string, unknown>[], updatedAt: now,
    }).where(eq(storesBillReads.id, readId));
  });
  return getBillRead(db, actor, readId);
}

const kindOf = (mime: string, b: Buffer): "photo" | "pdf" | null => {
  if (mime === "image/png") return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? "photo" : null;
  if (mime === "image/jpeg") return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "photo" : null;
  if (mime === "application/pdf") return b.length > 5 && b.subarray(0, 5).toString("latin1") === "%PDF-" ? "pdf" : null;
  return null;
};

/** A photographed page (or a PDF, read whole) joins the reading: the row first, the bytes second; read by `readBillPages`. */
export async function addBillPage(
  db: Db, deps: BillReadDeps, actor: Actor, readId: string, input: { name: string; mimeType: string; image: Buffer }, now: Date = new Date(),
): Promise<WireBillRead> {
  await requireCapture(db, actor);
  const kind = kindOf(input.mimeType, input.image);
  if (kind === null) throw new StoresError("not_an_image", "a page is a JPEG or PNG photograph, or a PDF");
  if (input.image.length > STORES_BULK_PAGE_MAX_BYTES) throw new StoresError("not_an_image", "the file is too large; photograph the pages instead");
  const sha256 = createHash("sha256").update(input.image).digest("hex");
  await withTx(db, async (tx) => {
    const r = await requireRead(tx, readId, true);
    requireOpen(actor, r);
    const sources = sourcesOf(r);
    if (sources.some((s) => s.sha256 === sha256)) return;
    if (sources.filter((s) => s.kind !== "sheet").length >= BILL_READ_MAX_PAGES) throw new StoresError("too_many_pages", `at most ${String(BILL_READ_MAX_PAGES)} pages on one bill`);
    const id = newId();
    const day = istDayString(now);
    const ext = input.mimeType === "image/png" ? "png" : input.mimeType === "application/pdf" ? "pdf" : "jpg";
    const documentKey = `stores-bill/${day.slice(0, 4)}/${day.slice(5, 7)}/${readId}/${id}.${ext}`;
    const source: Source = {
      id, kind, name: input.name.trim().slice(0, 120), lines: 0, status: "waiting", failure: null, mimeType: input.mimeType, pageKind: null,
      sha256, documentKey, at: now.toISOString(),
    };
    await tx.update(storesBillReads).set({ sources: [...sources, source] as unknown as Record<string, unknown>[], updatedAt: now }).where(eq(storesBillReads.id, readId));
    await deps.store.put(documentKey, input.image);
  });
  return getBillRead(db, actor, readId);
}

/**
 * Read every page that is waiting (or failed, or stuck reading): ONE vision call per page. Refused whole, before any
 * page is claimed or read, when the reader is off, the agent is halted, or the pages' ceiling does not fit today's cap.
 */
export async function readBillPages(db: Db, deps: BillReadDeps, actor: Actor, readId: string, now: Date = new Date()): Promise<WireBillRead> {
  await requireCapture(db, actor);
  const due = (s: Source): boolean => s.kind !== "sheet" && (s.status === "waiting" || s.status === "failed"
    || (s.status === "reading" && now.getTime() - new Date(s.readStartedAt ?? 0).getTime() > STALE_READ_MS));
  const first = await requireRead(db, readId);
  requireOpen(actor, first);
  const pending = sourcesOf(first).filter(due);
  const reader = await assertDocumentReadRoom(db, deps, pending.length, now);
  if (pending.length === 0) return getBillRead(db, actor, readId);

  const claimed = await withTx(db, async (tx) => {
    const r = await requireRead(tx, readId, true);
    requireOpen(actor, r);
    const ids = new Set(sourcesOf(r).filter(due).map((s) => s.id));
    const sources = sourcesOf(r).map((s) => (ids.has(s.id) ? { ...s, status: "reading" as const, failure: null, readStartedAt: now.toISOString() } : s));
    await tx.update(storesBillReads).set({ sources: sources as unknown as Record<string, unknown>[], updatedAt: now }).where(eq(storesBillReads.id, readId));
    return sources.filter((s) => ids.has(s.id));
  });

  const results = await readDocumentPages(db, reader, actor, claimed.map((s) => ({
    sourceId: s.id, mimeType: s.mimeType ?? "image/jpeg", image: () => deps.store.get(s.documentKey!),
  })), { intent: BILL_READ_INTENT, screen: "stores.goods_in", context: { kind: "bill" } }, now);

  await withTx(db, async (tx) => {
    const r = await requireRead(tx, readId, true);
    if (r.grnId !== null) return;
    const by = new Map(results.map((p) => [p.sourceId, p]));
    const sources = sourcesOf(r).map((s): Source => {
      const p = by.get(s.id);
      if (p === undefined) return s;
      return {
        ...s, status: p.failure === null ? "read" : "failed", failure: p.failure as DocPageFailure | null, lines: p.lines.length, readStartedAt: null,
        pageKind: (p.pageKind ?? null) as DocPageKind | null, header: p.header ?? null,
      };
    });
    // A PDF's boxes are not a photo's: it is read whole, so its lines carry no crop.
    const pdf = new Set(claimed.filter((s) => s.kind === "pdf").map((s) => s.id));
    const fresh = claimed.flatMap((s) => (by.get(s.id)?.lines ?? []).map((l) => (pdf.has(s.id) ? { ...l, box: null } : l)));
    const lines = [...linesOf(r).filter((l) => !by.has(l.sourceId)), ...fresh].slice(0, BILL_READ_MAX_LINES);
    const header = mergeDocHeaders(sources.map((s) => s.header));
    await tx.update(storesBillReads).set({
      sources: sources as unknown as Record<string, unknown>[], lines: lines as unknown as Record<string, unknown>[],
      header: header as unknown as Record<string, unknown>, updatedAt: now,
    }).where(eq(storesBillReads.id, readId));
  });
  return getBillRead(db, actor, readId);
}

/** A kept page's bytes, for the crops beside each line: whoever may read the reading. */
export async function billPageImage(db: Db, store: DocumentStore, actor: Actor, readId: string, sourceId: string): Promise<{ mimeType: string; image: Buffer }> {
  const r = await requireRead(db, readId);
  await mayRead(db, actor, r);
  const s = sourcesOf(r).find((x) => x.id === sourceId && x.kind !== "sheet");
  if (s === undefined || s.documentKey === null) throw new StoresError("unknown_line", "no such page on this bill", { sourceId });
  return { mimeType: s.mimeType ?? "image/jpeg", image: await store.get(s.documentKey) };
}

/**
 * At Save, in `receiveGoods`' own transaction: the reading goes with this receipt (once; never a second receipt), and
 * the item the storekeeper chose for each line is kept for the draft bill.
 */
export async function linkBillRead(
  tx: Tx, actor: Actor, readId: string, input: { grnId: string; storeId: string; picks: readonly { billLineId: string; itemId: string }[] }, now: Date,
): Promise<void> {
  const r = await requireRead(tx, readId, true);
  requireOpen(actor, r);
  if (r.storeId !== input.storeId) throw new StoresError("bill_read_elsewhere", "this bill was read for a delivery into another store", { storeId: r.storeId });
  const picks = new Map(input.picks.map((p) => [p.billLineId, p.itemId] as const));
  const lines = linesOf(r).map((l) => (picks.has(l.id) ? { ...l, pickedItemId: picks.get(l.id)! } : l));
  const done = await tx.update(storesBillReads).set({ grnId: input.grnId, lines: lines as unknown as Record<string, unknown>[], updatedAt: now })
    .where(and(eq(storesBillReads.id, readId), isNull(storesBillReads.grnId))).returning({ id: storesBillReads.id });
  if (done.length === 0) throw new StoresError("bill_read_used", "this bill's reading already went with a delivery");
}

/* ═══════════════════════════════ the draft bill, at post ═══════════════════════════════ */

const WHY: Record<Exclude<StoresBillDraftOutcome, "made">, string> = {
  no_bill_number: "no bill number could be read from the photo; enter the bill when it comes",
  not_a_bill: "the photo was a delivery note, not a bill; enter the bill when it comes",
  duplicate_bill: "that bill number is already entered for this supplier this year; check the bill",
  bill_invalid: "the draft was refused; enter the bill by hand",
};

/**
 * The rate read from the bill is the bill line's rate only when the bill's unit is the line's (a bill in boxes is not a
 * rate per piece); else materials' prefill (the order's rate) stands and the three-way match judges it.
 */
function lineFromBill(
  grnId: string,
  l: { itemId: string; uom: string; multiplier: number; qtyPacks: number; ratePaise: number; gstRateBps: number; listRatePaise?: number | null; discountBps?: number },
  read: Line | undefined,
): BillLineInput {
  const unitFits = read !== undefined && (read.unit === null ? l.multiplier === 1 : normalUnit(read.unit) === normalUnit(l.uom));
  const rate = unitFits && read.ratePaise !== null && read.ratePaise > 0 ? read.ratePaise : null;
  return {
    grnId, itemId: l.itemId, uom: l.uom, qtyPacks: l.qtyPacks,
    ratePaise: rate ?? l.ratePaise, gstRateBps: read?.gstRateBps ?? l.gstRateBps,
    ...(rate === null && l.listRatePaise != null && (l.discountBps ?? 0) > 0 ? { listRatePaise: l.listRatePaise, discountBps: l.discountBps } : {}),
  };
}

/**
 * Called by `postStoresGrn` once the post has committed. When the receipt came with a reading, one draft supplier bill
 * is tried and the outcome kept on the reading; anything but a draft tells the people who book bills why. Never throws:
 * the post stands whatever happens here. Null when the receipt had no reading (or it was tried already).
 */
export async function draftBillFromRead(db: Db, actor: Actor, grnId: string, now: Date = new Date()): Promise<StoresBillDraftOutcome | null> {
  try {
    const [r] = await db.select().from(storesBillReads).where(eq(storesBillReads.grnId, grnId));
    if (r === undefined || r.draftOutcome !== null) return null;
    const [g] = await db.select({ status: grns.status, grnNo: grns.grnNo, vendorId: grns.vendorId }).from(grns).where(eq(grns.id, grnId));
    if (g?.status !== "posted") return null;
    const header = headerOf(r);
    const sources = sourcesOf(r);
    let outcome: StoresBillDraftOutcome;
    let code: string | null = null;
    let billId: string | null = null;
    if (header.vendorBillNo === null) {
      const note = sources.some((s) => s.pageKind === "delivery_note") && !sources.some((s) => s.pageKind === "bill");
      outcome = note ? "not_a_bill" : "no_bill_number";
    } else if (header.billDate === null) {
      outcome = "bill_invalid";
      code = "no_bill_date";
    } else {
      try {
        const draft = await billDraftFromGrn(db, actor, grnId);
        const matched = await matchDocumentLines(db, linesOf(r), { preferItemIds: await orderItems(db, r.purchaseOrderId) });
        const byItem = new Map<string, Line>();
        const raw = new Map(linesOf(r).map((l) => [l.id, l] as const));
        for (const m of matched) {
          const picked = raw.get(m.id)?.pickedItemId ?? null;
          const itemId = picked ?? (m.match.kind === "matched" || m.match.kind === "likely" ? m.match.itemId : null);
          if (itemId !== null && !byItem.has(itemId)) byItem.set(itemId, { ...m, ...(raw.get(m.id) ?? {}) });
        }
        const bill = await createSupplierBill(db, actor, {
          vendorId: draft.vendorId, vendorBillNo: header.vendorBillNo, billDate: header.billDate, interState: draft.interState,
          note: `Drafted from the bill photo at receipt ${g.grnNo}`,
          lines: draft.lines.map((l) => lineFromBill(grnId, l, byItem.get(l.itemId))),
        }, { source: "agent", now });
        outcome = "made";
        billId = bill.id;
      } catch (e) {
        if (!(e instanceof MaterialsError)) throw e;
        outcome = e.code === "duplicate_bill" ? "duplicate_bill" : "bill_invalid";
        code = e.code;
      }
    }
    const kept = await db.update(storesBillReads).set({ draftOutcome: outcome, draftCode: code, draftBillId: billId, updatedAt: now })
      .where(and(eq(storesBillReads.id, r.id), isNull(storesBillReads.draftOutcome))).returning({ id: storesBillReads.id });
    if (kept.length > 0 && outcome !== "made") await tellBookers(db, r.id, g.grnNo, g.vendorId, header.vendorBillNo, outcome, now);
    return outcome;
  } catch (e) {
    // The post has committed; a failure here must not answer it as an error. The bill is then booked by hand.
    log.error(`the draft bill for receipt ${grnId} could not be tried: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

async function tellBookers(
  db: Db, readId: string, grnNo: string, vendorId: string, billNo: string | null, outcome: Exclude<StoresBillDraftOutcome, "made">, now: Date,
): Promise<void> {
  const [v] = await db.select({ legal: vendors.legalName, trade: vendors.tradeName }).from(vendors).where(eq(vendors.id, vendorId));
  const body = [`Receipt ${grnNo}`, v?.trade ?? v?.legal ?? "", billNo === null ? null : `bill ${billNo}`, WHY[outcome]].filter((x) => x !== null && x !== "").join(" · ");
  for (const userId of (await holdersOf(db, BILLS_MANAGE, "hospital")).sort()) {
    await raiseNotice(db, {
      userId, kind: "stores.bill_not_drafted", title: "No draft bill from the photo", body: body.slice(0, 300),
      refType: "stores_bill_read", refId: readId, sourceKey: `stores-bill-read:${readId}:${userId}`, at: now,
    });
  }
}

/* ═══════════════════════════════ the paying desk's To book ═══════════════════════════════ */

export type DraftedToBook = {
  grnId: string; grnNo: string; vendorId: string; vendorName: string; postedAt: string; poNo: string | null; vendorBillNo: string; billId: string; billNo: string;
};

/** Receipts whose bill was drafted from the photo and still waits to be booked (the bill is a draft): oldest first. */
export async function draftedBillsToBook(db: Db): Promise<DraftedToBook[]> {
  const rows = await db.select({
    grnId: grns.id, grnNo: grns.grnNo, vendorId: grns.vendorId, legal: vendors.legalName, trade: vendors.tradeName, postedAt: grns.postedAt, poNo: purchaseOrders.poNo,
    billId: supplierBills.id, billNo: supplierBills.billNo, vendorBillNo: supplierBills.vendorBillNo,
  }).from(storesBillReads)
    .innerJoin(supplierBills, eq(supplierBills.id, storesBillReads.draftBillId))
    .innerJoin(grns, eq(grns.id, storesBillReads.grnId))
    .innerJoin(vendors, eq(vendors.id, grns.vendorId))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, grns.purchaseOrderId))
    .where(eq(supplierBills.status, "draft"))
    .orderBy(asc(grns.postedAt), asc(grns.grnNo)).limit(200);
  return rows.map((r) => ({
    grnId: r.grnId, grnNo: r.grnNo, vendorId: r.vendorId, vendorName: r.trade ?? r.legal, postedAt: r.postedAt?.toISOString() ?? "", poNo: r.poNo,
    vendorBillNo: r.vendorBillNo, billId: r.billId, billNo: r.billNo,
  }));
}

/** The draft bill made from this receipt's photo, while it is still a draft (a cancelled one is not: booking replaced it). */
export async function draftedBillOf(db: Db | Tx, grnId: string): Promise<string | null> {
  const [r] = await db.select({ billId: supplierBills.id }).from(storesBillReads)
    .innerJoin(supplierBills, eq(supplierBills.id, storesBillReads.draftBillId))
    .where(and(eq(storesBillReads.grnId, grnId), eq(supplierBills.status, "draft")));
  return r?.billId ?? null;
}
