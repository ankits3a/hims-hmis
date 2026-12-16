import { createHash } from "node:crypto";
import { desc, eq, inArray } from "drizzle-orm";
import { STORES_BULK_PAGE_MAX_BYTES, newId } from "@hmis/contracts";
import { raiseNotice } from "../../kernel/alerts/notices";
import { istDayString } from "../../kernel/approvals/cumulative";
import { withTx } from "../../kernel/db/client";
import { items, resources, storesBulkBatches } from "../../kernel/db/schema";
import { usersHoldingRole } from "../../kernel/workflow/roles";
import { hasOpeningBalance } from "../materials";
import { STORES_MASTERS, holds, recordAct, requireMasters, requireStoresStore } from "./access";
import { assertDocumentReadRoom, docReadState, matchDocumentLines, matchDocumentNames, readDocumentPages, sheetLinesToDocLines } from "./doc-reader";
import { StoresError } from "./errors";
import { importStoresItems, listCategories, requireStoresItem } from "./items";
import { listStoresStores, postStoreOpening } from "./shelves";
import { keepsStore } from "./tickets";
import type { StoresStore } from "./access";
import type { DocLine, DocReadDeps, DocSheetLineInput } from "./doc-reader";
import type { StoresImportRow } from "./types";
import type { DocumentStore } from "../../kernel/documents/store";
import type {
  Actor, StoresBulkStatus, WireBulkBatch, WireBulkMatch, WireBulkSetup, WireBulkSource, WireBulkSummary,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * #1164 (decision 0106) — ADD ITEMS IN BULK: PHOTOS OR ANY SHEET, READ BY THE AGENT, CONFIRMED BY A PERSON
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * A batch collects sources: photographed register pages and supplier bills (kept in the document store, one vision call
 * per page) and sheets (read in the browser, any layout; the columns are placed there and only the lines arrive here).
 * Every line is matched, on every read of the batch, against the Stores master: by code, by name, by alias, by a near
 * spelling (`similarNames`, the import's own duplicate check), else a NEW item with a suggested category, track mode,
 * class and code. Nothing is written to the master or the ledger until a person presses Save:
 *
 *   · Save sends the lines the person ticked, as they corrected them. New items go through `importStoresItems` — a dry
 *     run first, so ONE refused line refuses the batch and nothing is made, then the real run (its own `import` act).
 *   · Quantities, when a store is chosen, become that store's OPENING count (the store's opening is once: the same rule
 *     as `openStore`), and wait. A second person — a keeper of the store or the materials head, never the person who
 *     uploaded or confirmed — signs, and only then does stock post (`postStoreOpening`, S1's own opening).
 *   · Each batch ends with ONE `bulk_batch` act naming its source files, who confirmed and who signed.
 *
 * THE READING AND THE MATCHING are the caller-neutral Stores document reader (`doc-reader.ts`), which the GRN's "fill
 * from the bill" will call too; this file is the batch around it (sources, claims, review, save, signature).
 * THE MODEL (`kernel/inference/vision.ts`, decision 0082's provider and terms): transcription only. Its answer is
 * judged by a zod mirror that keeps the line fields and drops everything else, so nothing about a page is kept but the
 * image itself and the lines a person reviews. Each call is one `copilot_asks` row priced by its tokens, so it counts in
 * decision 0064's daily cap; a batch whose pages would not fit what is left of the cap is refused BEFORE any call.
 * With no provider, a halted agent or a provider that fails, photos say so and sheets work as before.
 */
export type BulkDeps = DocReadDeps & { store: DocumentStore };
export const BULK_READ_INTENT = "stores.bulk_read";
export const BULK_MAX_PAGES = 40;
export const BULK_MAX_LINES = 2000;
/** A page left `reading` this long (a crash mid-read) may be read again. */
const STALE_READ_MS = 5 * 60_000;

type Source = WireBulkSource & { documentKey: string | null; sha256: string | null; at: string; readStartedAt?: string | null; rows?: number; columns?: Record<string, string> };
type Line = DocLine;
type Saved = NonNullable<WireBulkBatch["saved"]>;
type Row = typeof storesBulkBatches.$inferSelect;

/** The matcher alone, for a line the person retyped on the screen. */
export async function matchBulkNames(
  db: Db, actor: Actor, lines: readonly { name: string; unit?: string | null; code?: string | null }[],
): Promise<{ matches: WireBulkMatch[] }> {
  await requireMasters(db, actor);
  return { matches: await matchDocumentNames(db, lines) };
}

/* ═══════════════════════════════ the batch ═══════════════════════════════ */

const sourcesOf = (r: Row): Source[] => r.sources as unknown as Source[];
const linesOf = (r: Row): Line[] => r.lines as unknown as Line[];
const publicSource = (s: Source): WireBulkSource => ({ id: s.id, kind: s.kind, name: s.name, lines: s.lines, status: s.status, failure: s.failure, mimeType: s.mimeType });

async function requireBatch(db: Db | Tx, batchId: string, lock = false): Promise<Row> {
  const q = db.select().from(storesBulkBatches).where(eq(storesBulkBatches.id, batchId));
  const [row] = lock ? await q.for("update") : await q;
  if (row === undefined) throw new StoresError("unknown_batch", `batch ${batchId} not found`, { batchId });
  return row;
}
function requireDraft(r: Row): void {
  if (r.status !== "draft") throw new StoresError("batch_closed", "this batch is already saved or closed", { status: r.status });
}

async function storeOf(db: Db | Tx, storeId: string | null): Promise<StoresStore | null> {
  return storeId === null ? null : requireStoresStore(db, storeId);
}

/** The materials head reads every batch; a keeper of the batch's store reads the one waiting for their signature. */
async function mayRead(db: Db | Tx, actor: Actor, r: Row): Promise<{ masters: boolean; keeper: boolean }> {
  const masters = await holds(db, actor, STORES_MASTERS);
  const store = await storeOf(db, r.storeId);
  const keeper = store !== null && (await keepsStore(db, actor, store));
  if (!masters && !keeper) throw new StoresError("not_permitted", "only the materials head or the store's keeper reads a bulk batch", { permission: STORES_MASTERS });
  return { masters, keeper };
}

async function viewOf(db: Db | Tx, actor: Actor, r: Row): Promise<WireBulkBatch> {
  const { masters, keeper } = await mayRead(db, actor, r);
  const [store] = r.storeId === null ? [] : await db.select({ name: resources.name }).from(resources).where(eq(resources.id, r.storeId));
  const own = actor.id === r.madeBy || actor.id === r.confirmedBy;
  return {
    id: r.id, status: r.status as StoresBulkStatus, storeId: r.storeId, storeName: store?.name ?? null,
    madeBy: r.madeBy, madeAt: r.madeAt.toISOString(), confirmedBy: r.confirmedBy, confirmedAt: r.confirmedAt?.toISOString() ?? null,
    signedBy: r.signedBy, signedAt: r.signedAt?.toISOString() ?? null, declineReason: r.declineReason,
    sources: sourcesOf(r).map(publicSource),
    lines: await matchDocumentLines(db, linesOf(r)),
    saved: (r.saved as Saved | null) ?? null,
    may: { edit: r.status === "draft" && masters, sign: r.status === "to_sign" && !own && (masters || keeper) },
  };
}

export async function getBulkBatch(db: Db, actor: Actor, batchId: string): Promise<WireBulkBatch> {
  return viewOf(db, actor, await requireBatch(db, batchId));
}

export async function startBulkBatch(db: Db, actor: Actor, now: Date = new Date()): Promise<WireBulkBatch> {
  await requireMasters(db, actor);
  const id = newId();
  await db.insert(storesBulkBatches).values({ id, status: "draft", storeId: null, sources: [], lines: [], madeBy: actor.id, madeAt: now, updatedAt: now });
  return getBulkBatch(db, actor, id);
}

/** Drafts and batches waiting for a signature that this person may open; newest first. */
export async function listBulkBatches(db: Db, actor: Actor): Promise<{ batches: WireBulkSummary[] }> {
  const masters = await holds(db, actor, STORES_MASTERS);
  const rows = await db.select().from(storesBulkBatches).where(inArray(storesBulkBatches.status, masters ? ["draft", "to_sign"] : ["to_sign"]))
    .orderBy(desc(storesBulkBatches.madeAt)).limit(50);
  const out: WireBulkSummary[] = [];
  const names = new Map((await listStoresStores(db)).map((s) => [s.id, s] as const));
  for (const r of rows) {
    const store = r.storeId === null ? undefined : names.get(r.storeId);
    if (!masters && (store === undefined || !(await keepsStore(db, actor, { ...store, departmentCode: null })))) continue;
    out.push({
      id: r.id, status: r.status as StoresBulkStatus, storeName: store?.name ?? null, madeBy: r.madeBy, madeAt: r.madeAt.toISOString(),
      sources: sourcesOf(r).map((s) => s.name), lines: linesOf(r).length, opening: ((r.saved as Saved | null)?.opening ?? []).length,
    });
  }
  return { batches: out };
}

const startsLike = (mime: string, b: Buffer): boolean => mime === "image/png"
  ? b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
  : b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** A photographed page joins the batch: the image is kept (row first, bytes second); it is read by `readBulkPages`. */
export async function addBulkPage(
  db: Db, deps: BulkDeps, actor: Actor, batchId: string, input: { name: string; mimeType: string; image: Buffer }, now: Date = new Date(),
): Promise<WireBulkBatch> {
  await requireMasters(db, actor);
  if ((input.mimeType !== "image/jpeg" && input.mimeType !== "image/png") || !startsLike(input.mimeType, input.image)) {
    throw new StoresError("not_an_image", "a page is a JPEG or PNG photograph");
  }
  if (input.image.length > STORES_BULK_PAGE_MAX_BYTES) throw new StoresError("not_an_image", "the photo is too large; the screen sends it smaller");
  const sha256 = createHash("sha256").update(input.image).digest("hex");
  await withTx(db, async (tx) => {
    const r = await requireBatch(tx, batchId, true);
    requireDraft(r);
    const sources = sourcesOf(r);
    if (sources.some((s) => s.sha256 === sha256)) return;
    if (sources.filter((s) => s.kind === "photo").length >= BULK_MAX_PAGES) throw new StoresError("too_many_pages", `at most ${String(BULK_MAX_PAGES)} pages in one batch`);
    const id = newId();
    const day = istDayString(now);
    const documentKey = `stores-bulk/${day.slice(0, 4)}/${day.slice(5, 7)}/${batchId}/${id}.${input.mimeType === "image/png" ? "png" : "jpg"}`;
    const source: Source = {
      id, kind: "photo", name: input.name.trim().slice(0, 120), lines: 0, status: "waiting", failure: null, mimeType: input.mimeType,
      documentKey, sha256, at: now.toISOString(),
    };
    await tx.update(storesBulkBatches).set({ sources: [...sources, source] as unknown as Record<string, unknown>[], updatedAt: now })
      .where(eq(storesBulkBatches.id, batchId));
    await deps.store.put(documentKey, input.image);
  });
  return getBulkBatch(db, actor, batchId);
}

/** What photo reading can do right now, for the screen's one-line notice; the stores and categories it offers. */
export async function bulkSetup(db: Db, deps: BulkDeps, actor: Actor, now: Date = new Date()): Promise<WireBulkSetup> {
  await requireMasters(db, actor);
  return { vision: await docReadState(db, deps, now), stores: await listStoresStores(db), categories: await listCategories(db) };
}

/**
 * Read every page that is waiting (or failed, or stuck reading): ONE vision call per page, a few at a time. Refused
 * whole, before any call, when the pages' ceiling does not fit what is left of today's cap (D7) or the agent is halted.
 */
export async function readBulkPages(db: Db, deps: BulkDeps, actor: Actor, batchId: string, now: Date = new Date()): Promise<WireBulkBatch> {
  await requireMasters(db, actor);
  const due = (s: Source): boolean => s.kind === "photo" && (s.status === "waiting" || s.status === "failed"
    || (s.status === "reading" && now.getTime() - new Date(s.readStartedAt ?? 0).getTime() > STALE_READ_MS));
  const first = await requireBatch(db, batchId);
  requireDraft(first);
  const pending = sourcesOf(first).filter(due);
  // No provider, a halted agent, or no room under today's cap: refused here, before any page is claimed or read (D6, D7).
  const reader = await assertDocumentReadRoom(db, deps, pending.length, now);
  if (pending.length === 0) return getBulkBatch(db, actor, batchId);

  // Claim the pages, so a second press does not pay for them twice.
  const claimed = await withTx(db, async (tx) => {
    const r = await requireBatch(tx, batchId, true);
    requireDraft(r);
    const ids = new Set(sourcesOf(r).filter(due).map((s) => s.id));
    const sources = sourcesOf(r).map((s) => (ids.has(s.id) ? { ...s, status: "reading" as const, failure: null, readStartedAt: now.toISOString() } : s));
    await tx.update(storesBulkBatches).set({ sources: sources as unknown as Record<string, unknown>[], updatedAt: now }).where(eq(storesBulkBatches.id, batchId));
    return sources.filter((s) => ids.has(s.id));
  });

  const results = await readDocumentPages(db, reader, actor, claimed.map((s) => ({
    sourceId: s.id, mimeType: s.mimeType ?? "image/jpeg", image: () => deps.store.get(s.documentKey!),
  })), { intent: BULK_READ_INTENT, screen: "stores.bulk" }, now);

  await withTx(db, async (tx) => {
    const r = await requireBatch(tx, batchId, true);
    if (r.status !== "draft") return;
    const by = new Map(results.map((p) => [p.sourceId, p]));
    const sources = sourcesOf(r).map((s) => {
      const p = by.get(s.id);
      return p === undefined ? s : { ...s, status: p.failure === null ? "read" as const : "failed" as const, failure: p.failure, lines: p.lines.length, readStartedAt: null };
    });
    // A page read again replaces its earlier lines; every other line keeps its place.
    const lines = [...linesOf(r).filter((l) => !by.has(l.sourceId)), ...claimed.flatMap((s) => by.get(s.id)?.lines ?? [])].slice(0, BULK_MAX_LINES);
    await tx.update(storesBulkBatches).set({
      sources: sources as unknown as Record<string, unknown>[], lines: lines as unknown as Record<string, unknown>[], updatedAt: now,
    }).where(eq(storesBulkBatches.id, batchId));
  });
  return getBulkBatch(db, actor, batchId);
}

/** A sheet's lines join the batch, its columns already placed in the browser. The same file sent again replaces its lines. */
export async function addBulkSheet(
  db: Db, actor: Actor, batchId: string,
  input: {
    name: string; sha256: string | null; rows: number; columns: Record<string, string>;
    lines: readonly DocSheetLineInput[];
  },
  now: Date = new Date(),
): Promise<WireBulkBatch> {
  await requireMasters(db, actor);
  await withTx(db, async (tx) => {
    const r = await requireBatch(tx, batchId, true);
    requireDraft(r);
    const sources = sourcesOf(r);
    const same = sources.find((s) => s.kind === "sheet" && s.name === input.name.trim() && s.sha256 === input.sha256);
    const id = same?.id ?? newId();
    const lines: Line[] = sheetLinesToDocLines(id, input.lines);
    const kept = linesOf(r).filter((l) => l.sourceId !== id);
    if (kept.length + lines.length > BULK_MAX_LINES) throw new StoresError("too_many_pages", `at most ${String(BULK_MAX_LINES)} lines in one batch`);
    const source: Source = {
      id, kind: "sheet", name: input.name.trim().slice(0, 120), lines: lines.length, status: "read", failure: null, mimeType: null,
      documentKey: null, sha256: input.sha256, at: now.toISOString(), rows: input.rows, columns: input.columns,
    };
    await tx.update(storesBulkBatches).set({
      sources: (same === undefined ? [...sources, source] : sources.map((s) => (s.id === id ? source : s))) as unknown as Record<string, unknown>[],
      lines: [...kept, ...lines] as unknown as Record<string, unknown>[], updatedAt: now,
    }).where(eq(storesBulkBatches.id, batchId));
  });
  return getBulkBatch(db, actor, batchId);
}

/** A kept page, for the screen's crops and the signer's look. */
export async function bulkPageImage(db: Db, store: DocumentStore, actor: Actor, batchId: string, sourceId: string): Promise<{ mimeType: string; image: Buffer }> {
  const r = await requireBatch(db, batchId);
  await mayRead(db, actor, r);
  const s = sourcesOf(r).find((x) => x.id === sourceId);
  if (s === undefined || s.documentKey === null) throw new StoresError("unknown_line", "no such page in this batch", { sourceId });
  return { mimeType: s.mimeType ?? "image/jpeg", image: await store.get(s.documentKey) };
}

/* ═══════════════════════════════ save, sign, decline, discard ═══════════════════════════════ */

export type BulkSaveLine = {
  lineId: string; name: string; unit: string; qty: number | null; ratePaise: number | null;
  use: { kind: "existing"; itemId: string } | { kind: "new"; code: string; class: string; category: string; trackMode: string; aliases?: string | null };
};

/** Close a batch with its ONE event: the files it came from, who confirmed, who signed (or declined, or discarded). */
async function closeAct(tx: Tx, actor: Actor, r: Row, now: Date, after: Record<string, unknown>, reason: string | null = null): Promise<void> {
  const saved = (r.saved as Saved | null) ?? { created: [], opening: [] };
  await recordAct(tx, actor, now, {
    act: "bulk_batch", refId: r.id, storeId: r.storeId, reason,
    after: { sources: sourcesOf(r).map((s) => s.name), madeBy: r.madeBy, confirmedBy: r.confirmedBy, signedBy: null, created: saved.created.length, opening: saved.opening.length, ...after },
    lines: saved.opening.map((o) => ({ itemId: o.itemId, qty: o.qty })),
  });
}

/**
 * Save (the person's confirm): exactly the lines sent — the ticked ones, as corrected — through the import's checks.
 * One refused line refuses the batch, naming every refused line, and nothing is created.
 */
export async function saveBulkBatch(
  db: Db, actor: Actor, batchId: string, input: { storeId: string | null; lines: readonly BulkSaveLine[] }, now: Date = new Date(),
): Promise<WireBulkBatch> {
  await requireMasters(db, actor);
  if (input.lines.length === 0) throw new StoresError("item_required", "tick at least one line");
  if (new Set(input.lines.map((l) => l.lineId)).size !== input.lines.length) throw new StoresError("unknown_line", "a line is sent twice");
  await withTx(db, async (tx) => {
    const r = await requireBatch(tx, batchId, true);
    requireDraft(r);
    const known = new Set(linesOf(r).map((l) => l.id));
    const stray = input.lines.find((l) => !known.has(l.lineId));
    if (stray !== undefined) throw new StoresError("unknown_line", "a line is not in this batch", { lineId: stray.lineId });

    const counted = input.storeId === null ? [] : input.lines.filter((l) => (l.qty ?? 0) > 0);
    const store = input.storeId === null ? null : await requireStoresStore(tx, input.storeId);
    if (store !== null && store.kind === "shelf") throw new StoresError("unknown_store", "a shelf opens through its own count");
    if (store !== null && counted.length > 0 && (await hasOpeningBalance(tx, store.id))) {
      throw new StoresError("already_opened", `${store.name} has already been opened; receive more through a GRN`, { storeId: store.id });
    }
    for (const l of input.lines) if (l.use.kind === "existing") await requireStoresItem(tx, l.use.itemId);
    const twice = new Map<string, string[]>();
    for (const l of counted) if (l.use.kind === "existing") twice.set(l.use.itemId, [...(twice.get(l.use.itemId) ?? []), l.lineId]);
    const doubled = [...twice.values()].filter((ids) => ids.length > 1).flat();
    if (doubled.length > 0) throw new StoresError("bad_quantity", "an item is counted on two lines; keep one", { lineIds: doubled });

    // New items: the import, dry first. A refusal names its line; nothing is made.
    const fresh = input.lines.filter((l): l is BulkSaveLine & { use: { kind: "new" } } => l.use.kind === "new");
    const rows: StoresImportRow[] = fresh.map((l) => ({
      code: l.use.code, name: l.name, class: l.use.class, baseUom: l.unit, category: l.use.category, trackMode: l.use.trackMode, aliases: l.use.aliases ?? null,
    }));
    const created: Saved["created"] = [];
    if (rows.length > 0) {
      const dry = await importStoresItems(tx as unknown as Db, actor, rows, { dryRun: true }, now);
      if (dry.refusals.length > 0) {
        throw new StoresError("lines_refused", "some lines cannot be added as they are; each refusal names its line", {
          refusals: dry.refusals.map((x) => ({ lineId: fresh[x.row - 1]!.lineId, code: x.code, message: x.message })),
        });
      }
      await importStoresItems(tx as unknown as Db, actor, rows, { dryRun: false }, now);
      const codes = rows.map((x) => x.code.trim());
      const made = new Map((await tx.select({ id: items.id, code: items.code }).from(items).where(inArray(items.code, codes))).map((x) => [x.code, x.id]));
      for (const l of fresh) created.push({ lineId: l.lineId, itemId: made.get(l.use.code.trim())!, code: l.use.code.trim(), name: l.name });
    }
    const itemOf = (l: BulkSaveLine): string => (l.use.kind === "existing" ? l.use.itemId : created.find((c) => c.lineId === l.lineId)!.itemId);
    const codeOf = new Map((counted.length === 0 ? [] : await tx.select({ id: items.id, code: items.code }).from(items)
      .where(inArray(items.id, counted.map(itemOf)))).map((x) => [x.id, x.code]));
    const opening: Saved["opening"] = counted.map((l) => ({
      lineId: l.lineId, itemId: itemOf(l), code: codeOf.get(itemOf(l)) ?? "", name: l.name, qty: l.qty!, unitCostPaise: l.ratePaise,
    }));
    const saved: Saved = { created, opening };
    const status: StoresBulkStatus = opening.length > 0 ? "to_sign" : "done";
    const [next] = await tx.update(storesBulkBatches).set({
      status, storeId: opening.length > 0 ? store!.id : null, saved: saved as unknown as Record<string, unknown>,
      confirmedBy: actor.id, confirmedAt: now, updatedAt: now,
    }).where(eq(storesBulkBatches.id, batchId)).returning();
    if (status === "done") {
      await closeAct(tx, actor, next!, now, {});
      return;
    }
    // The store's keepers are told there is an opening count to sign (never the person who made or confirmed it).
    const told = new Set<string>();
    for (const role of store!.custodianRoles) for (const u of await usersHoldingRole(tx, role)) if (u !== actor.id && u !== r.madeBy) told.add(u);
    for (const userId of told) {
      await raiseNotice(tx as unknown as Db, {
        userId, kind: "stores.bulk_to_sign", title: "Opening stock to sign", body: `${store!.name}: ${String(opening.length)} lines`,
        refType: "stores_bulk_batch", refId: batchId, sourceKey: `stores-bulk-sign:${batchId}`, at: now,
      });
    }
  });
  return getBulkBatch(db, actor, batchId);
}

async function requireSigner(tx: Tx, actor: Actor, r: Row): Promise<StoresStore> {
  if (r.status !== "to_sign") throw new StoresError("batch_closed", "this batch is not waiting for a signature", { status: r.status });
  if (actor.id === r.madeBy || actor.id === r.confirmedBy) throw new StoresError("own_batch", "the person who uploaded or confirmed a batch cannot sign its quantities");
  const store = await requireStoresStore(tx, r.storeId!);
  if (!(await holds(tx, actor, STORES_MASTERS)) && !(await keepsStore(tx, actor, store))) {
    throw new StoresError("not_permitted", "only the store's keeper or the materials head signs an opening count", { storeId: store.id });
  }
  return store;
}

/** The second person signs: the opening count posts (S1's own opening, once per store) and the batch closes. */
export async function signBulkOpening(db: Db, actor: Actor, batchId: string, now: Date = new Date()): Promise<WireBulkBatch> {
  await withTx(db, async (tx) => {
    const r = await requireBatch(tx, batchId, true);
    const store = await requireSigner(tx, actor, r);
    const saved = r.saved as Saved;
    await postStoreOpening(tx, actor, store.id, saved.opening.map((o) => ({ itemId: o.itemId, qty: o.qty, unitCostPaise: o.unitCostPaise })), now);
    const [next] = await tx.update(storesBulkBatches).set({ status: "done", signedBy: actor.id, signedAt: now, updatedAt: now })
      .where(eq(storesBulkBatches.id, batchId)).returning();
    await closeAct(tx, actor, next!, now, { signedBy: actor.id });
  });
  return getBulkBatch(db, actor, batchId);
}

/** The signer sends it back: no stock posts; the items already made stay (they passed the import). */
export async function declineBulkOpening(db: Db, actor: Actor, batchId: string, reason: string, now: Date = new Date()): Promise<WireBulkBatch> {
  const why = reason.trim();
  if (why === "") throw new StoresError("reason_required", "say what is wrong with the quantities");
  await withTx(db, async (tx) => {
    const r = await requireBatch(tx, batchId, true);
    await requireSigner(tx, actor, r);
    const [next] = await tx.update(storesBulkBatches).set({ status: "declined", signedBy: actor.id, signedAt: now, declineReason: why, updatedAt: now })
      .where(eq(storesBulkBatches.id, batchId)).returning();
    await closeAct(tx, actor, next!, now, { declinedBy: actor.id }, why);
  });
  return getBulkBatch(db, actor, batchId);
}

/** A draft nobody wants: closed, nothing made. Its page images stay with it. */
export async function discardBulkBatch(db: Db, actor: Actor, batchId: string, now: Date = new Date()): Promise<WireBulkBatch> {
  await requireMasters(db, actor);
  await withTx(db, async (tx) => {
    const r = await requireBatch(tx, batchId, true);
    requireDraft(r);
    const [next] = await tx.update(storesBulkBatches).set({ status: "discarded", updatedAt: now }).where(eq(storesBulkBatches.id, batchId)).returning();
    await closeAct(tx, actor, next!, now, { discarded: true });
  });
  return getBulkBatch(db, actor, batchId);
}
