import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AgentDock, logged } from "../components/agent-dock";
import { PaperScreen } from "../components/paper-screen";
import { StoresDock } from "../components/stores/stores-screen";
import { StoresFind } from "../components/stores/stores-find";
import { SubmitButton } from "../components/submit-button";
import { useAuth } from "../lib/auth";
import { parseDelimited, readXlsx } from "../lib/sheet-read";
import {
  addBulkPage, addBulkSheet, bulkBatches, bulkPageImage, bulkSetup, declineBulk, discardBulk, getBulk, matchBulk, readBulkPages, saveBulk,
  searchItems, signBulk, startBulk, storesErrorCode, storesErrorDetail,
} from "../lib/stores-api";
import { downloadXlsx, toXlsx } from "../lib/xlsx";
import { BULK_FIELDS, chipOf, columnNames, linesFromGrid, mapColumns, stateOf, templateSheet, tickedByDefault } from "./stores-bulk-model";
import "./stores-bulk.css";
import type { AgentLine } from "../components/agent-dock";
import type { BulkSaveLine } from "../lib/stores-api";
import type { Grid } from "../lib/sheet-read";
import type { BulkField, ColumnMap, LineState } from "./stores-bulk-model";
import type { WireBulkBatch, WireBulkBox, WireBulkLine, WireBulkMatch, WireBulkSetup, WireStoresCategory } from "@hmis/contracts";

/**
 * ═══ #1164 (decision 0106) — "ADD ITEMS IN BULK", THE BOARD'S ARTBOARD (BulkAdd) IN THE HOUSE FRAME ═══
 *
 * One screen for the store manager: photos (the phone's camera, several pages), photo files, or any Excel/CSV sheet.
 * Photos go to the server one page at a time and are read there (one vision call per page); a sheet is read HERE, its
 * columns placed by `stores-bulk-model.ts`, and only its lines are sent. Every line comes back matched (green), new or
 * unsure (gold) or unreadable (red), with the crop of the page it came from. The person fixes a line in the drawer
 * beside the list, unticks what they do not want, and presses Save — the only thing that writes. Quantities wait for
 * the storekeeper's signature; the storekeeper signs on this same screen (`?batch=`, from their notice).
 *
 * The agent here speaks (the dock, and the pine bar that asks about a column it could not place); it never saves.
 */
const MASTERS = "stores.masters.manage";
const TAP: React.CSSProperties = { minHeight: 44 };
const PAGE_BUDGET = 690_000;
type Chip = "all" | "matched" | "unsure" | "unreadable";
const CHIPS: readonly Chip[] = ["all", "matched", "unsure", "unreadable"];
const TRACKS = ["expensed", "shelf", "durable", "tagged"] as const;
const CLASSES = ["consumable", "consumable_dated", "stationery", "asset", "reagent", "gas", "linen"] as const;

type LineEdit = {
  ticked?: boolean; name?: string; unit?: string; qty?: number | null; ratePaise?: number | null;
  use?: "existing" | "new"; item?: { itemId: string; name: string; baseUom: string };
  code?: string; category?: string; trackMode?: string; klass?: string; aliases?: string; match?: WireBulkMatch;
};
type Effective = {
  line: WireBulkLine; n: number; match: WireBulkMatch; state: LineState; ticked: boolean; name: string; unit: string; qty: number | null; ratePaise: number | null;
  use: "existing" | "new"; item: { itemId: string; name: string; baseUom: string } | null;
  code: string; category: string; trackMode: string; klass: string; aliases: string; valid: boolean;
};
type SheetDraft = { key: string; name: string; sha: string | null; grid: Grid; map: ColumnMap; sent: boolean };
type Rail = { text: string; ok: boolean } | null;

function effective(line: WireBulkLine, n: number, e: LineEdit | undefined): Effective {
  const match = e?.match ?? line.match;
  const state = stateOf(line, match);
  const ref = match.kind === "matched" || match.kind === "likely" ? { itemId: match.itemId, name: match.name, baseUom: match.baseUom } : null;
  const suggest = match.kind === "new" ? match.suggest : null;
  const use = e?.use ?? (ref !== null ? "existing" : "new");
  const item = e?.item ?? ref;
  const name = e?.name ?? line.name ?? "";
  const unit = e?.unit ?? (use === "existing" && item !== null ? item.baseUom : suggest?.unit ?? line.unit ?? "piece");
  const code = e?.code ?? suggest?.code ?? "";
  const category = e?.category ?? suggest?.category ?? line.category ?? "";
  const trackMode = e?.trackMode ?? suggest?.trackMode ?? "shelf";
  const klass = e?.klass ?? suggest?.class ?? "consumable";
  const valid = name.trim() !== "" && unit.trim() !== "" && (use === "existing" ? item !== null : code.trim() !== "" && category !== "");
  return {
    line, n, match, state, ticked: e?.ticked ?? (tickedByDefault(state) && valid), name, unit, qty: e?.qty !== undefined ? e.qty : line.qty,
    ratePaise: e?.ratePaise !== undefined ? e.ratePaise : line.ratePaise, use, item, code, category, trackMode, klass, aliases: e?.aliases ?? "", valid,
  };
}

const rupees = (p: number | null): string => (p === null ? "·" : (p / 100).toLocaleString("en-IN", { minimumFractionDigits: p % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 }));
const isPhoto = (f: File): boolean => /^image\/(jpe?g|png|heic|heif|webp)$/i.test(f.type) || /\.(jpe?g|png|heic|webp)$/i.test(f.name);
const isSheet = (f: File): boolean => /\.(csv|tsv|txt|xlsx)$/i.test(f.name) || /^text\/(csv|plain|tab-separated-values)$/i.test(f.type);

async function sha256Of(bytes: Uint8Array): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (subtle === undefined) return null;
    const d = new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource));
    return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch { return null; }
}

/** The file's bytes; through `FileReader` where a browser's `File` has no `arrayBuffer` (older Safari, jsdom). */
async function bytesOf(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => fail(r.error ?? new Error("the file could not be read"));
    r.readAsArrayBuffer(file);
  });
}

async function readSheet(file: File): Promise<{ grid: Grid; sha: string | null }> {
  const bytes = await bytesOf(file);
  const grid = /\.xlsx$/i.test(file.name) ? await readXlsx(bytes) : parseDelimited(new TextDecoder().decode(bytes));
  return { grid, sha: await sha256Of(bytes) };
}

/** A page, drawn smaller until it fits the server's budget (one page per request; the API body is 1 MB). */
async function shrink(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = url; });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (w <= 0 || h <= 0) return null;
    for (const edge of [2000, 1600, 1280]) {
      const s = Math.min(1, edge / Math.max(w, h));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * s);
      canvas.height = Math.round(h * s);
      const ctx = canvas.getContext("2d");
      if (ctx === null) return null;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const q of [0.82, 0.7, 0.6]) {
        const b64 = canvas.toDataURL("image/jpeg", q).split(",")[1] ?? "";
        if (b64 !== "" && Math.floor((b64.length * 3) / 4) <= PAGE_BUDGET) return b64;
      }
    }
    return null;
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

/** One blob URL per kept page, for the crops; revoked when the pages change or the screen goes. */
function usePageUrls(batch: WireBulkBatch | undefined): Map<string, string> {
  const photos = (batch?.sources ?? []).filter((s) => s.kind === "photo" && s.status !== "waiting");
  const results = useQueries({
    queries: photos.map((s) => ({
      queryKey: ["stores", "bulk", "page", batch?.id, s.id], queryFn: () => bulkPageImage(batch!.id, s.id), staleTime: Infinity, retry: false,
    })),
  });
  const sig = results.map((r, i) => `${photos[i]?.id ?? ""}:${String(r.data?.imageBase64.length ?? 0)}`).join("|");
  const [urls, setUrls] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    const made = new Map<string, string>();
    if (typeof URL.createObjectURL === "function") {
      results.forEach((r, i) => {
        const d = r.data;
        if (d === undefined || d.imageBase64 === "") return;
        const bin = atob(d.imageBase64);
        const bytes = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
        made.set(photos[i]!.id, URL.createObjectURL(new Blob([bytes], { type: d.mimeType })));
      });
    }
    setUrls(made);
    return () => { for (const u of made.values()) URL.revokeObjectURL(u); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sig` names exactly the pages and bytes the URLs are made from
  }, [sig]);
  return urls;
}

/**
 * The line as it sits on its page. In a row: the page drawn so the line's HEIGHT fills the cell, starting at the line's
 * left edge — the item's name, which is written first, at a size a person can read. In the drawer: the page's full width
 * around the line, the line outlined, so the neighbours show which line it is.
 */
const ROW_CROP_PX = 34;
function Crop({ url, box, text, big }: { url: string | undefined; box: WireBulkBox | null; text: string; big?: boolean }): React.ReactElement {
  if (url === undefined || box === null) return <span className={`sb-crop txt${big === true ? " big" : ""}`}>{text}</span>;
  const cy = box.y + box.h / 2;
  const pg: React.CSSProperties = big === true
    ? { width: "100%", transform: `translateY(${String(-cy * 100)}%)` }
    : { height: `${String(Math.min(2000, ROW_CROP_PX / (box.h * 1.2)))}px`, transform: `translate(${String(-box.x * 100)}%, ${String(-cy * 100)}%)` };
  return (
    <span className={`sb-crop${big === true ? " big" : ""}`} role="img" aria-label={text}>
      <span className={`pg${big === true ? " wide" : ""}`} style={pg}>
        <img src={url} alt="" />
        {big === true && <span className="hl" style={{ left: `${String(box.x * 100)}%`, top: `${String(box.y * 100)}%`, width: `${String(box.w * 100)}%`, height: `${String(box.h * 100)}%` }} />}
      </span>
    </span>
  );
}

export function StoresBulk(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { batch?: string };
  const masters = can(MASTERS);
  const [batchId, setBatchId] = useState<string | null>(search.batch ?? null);
  useEffect(() => { if (search.batch !== undefined && search.batch !== batchId) setBatchId(search.batch); }, [search.batch, batchId]);

  const setup = useQuery({ queryKey: ["stores", "bulk", "setup"], queryFn: bulkSetup, enabled: masters });
  const batchQ = useQuery({ queryKey: ["stores", "bulk", batchId], queryFn: () => getBulk(batchId!), enabled: batchId !== null, staleTime: 30_000 });
  const listQ = useQuery({ queryKey: ["stores", "bulk", "list"], queryFn: bulkBatches, enabled: batchId === null });
  const batch = batchQ.data;
  const pageUrls = usePageUrls(batch);

  const [edits, setEdits] = useState<Record<string, LineEdit>>({});
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [chip, setChip] = useState<Chip>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [storeChoice, setStoreChoice] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [rail, setRail] = useState<Rail>(null);
  const [help, setHelp] = useState(false);
  const [sheets, setSheets] = useState<SheetDraft[]>([]);
  const [answer, setAnswer] = useState<string | null>(null);
  const [log, setLog] = useState<AgentLine[]>([]);
  const [visionNow, setVisionNow] = useState<WireBulkSetup["vision"] | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => { setEdits({}); setRefused({}); setOpen(null); setSheets([]); }, [batchId]);

  const vision = visionNow ?? setup.data?.vision ?? "on";
  const stores = setup.data?.stores ?? [];
  const categories = setup.data?.categories ?? [];
  const storeId = storeChoice !== undefined ? storeChoice : batch?.storeId ?? stores.find((s) => s.kind === "central")?.id ?? null;
  const say = (text: string, kind: AgentLine["kind"] = "did"): void => { setAnswer(text); setLog((l) => logged(l, text, kind)); };
  const fail = (e: unknown): void => {
    const code = storesErrorCode(e);
    setRail({ text: code === null ? t("stores.shelf.failed") : t(`stores.err.${code}`, { defaultValue: t("stores.shelf.failed") }), ok: false });
  };
  const put = (b: WireBulkBatch): void => { qc.setQueryData(["stores", "bulk", b.id], b); };

  const rows = useMemo(() => (batch?.lines ?? []).map((l, i) => effective(l, i + 1, edits[l.id])), [batch, edits]);
  const counts = useMemo(() => {
    const c = { all: rows.length, matched: 0, unsure: 0, unreadable: 0 };
    for (const r of rows) c[chipOf(r.state)] += 1;
    return c;
  }, [rows]);
  const shown = rows.filter((r) => chip === "all" || chipOf(r.state) === chip);
  const ticked = rows.filter((r) => r.ticked && r.valid);
  const opening = storeId === null ? 0 : ticked.filter((r) => (r.qty ?? 0) > 0).length;
  const created = ticked.filter((r) => r.use === "new").length;
  const catName = (code: string): string => {
    const c = categories.find((x) => x.code === code);
    return c === undefined ? code : i18n.language.startsWith("hi") && c.nameHi !== null && c.nameHi !== "" ? c.nameHi : c.name;
  };

  async function ensureBatch(): Promise<string> {
    if (batchId !== null) return batchId;
    const b = await startBulk();
    put(b);
    setBatchId(b.id);
    void navigate({ to: "/stores/bulk", search: { batch: b.id }, replace: true });
    return b.id;
  }

  async function sendSheet(id: string, d: SheetDraft): Promise<void> {
    const lines = linesFromGrid(d.grid, d.map);
    if (lines.length === 0) { setRail({ text: t("stores.bulk.sheetEmpty", { name: d.name }), ok: false }); return; }
    const b = await addBulkSheet(id, { name: d.name, sha256: d.sha, rows: Math.max(0, d.grid.length - d.map.headerRow - 1), columns: columnNames(d.grid, d.map), lines });
    put(b);
    const heads = d.map.headerRow < 0 ? [] : d.grid[d.map.headerRow] ?? [];
    const placed = BULK_FIELDS.filter((f) => d.map.fields[f] !== undefined)
      .map((f) => t("stores.bulk.agent.placedAs", { head: heads[d.map.fields[f]!] ?? `#${String(d.map.fields[f]! + 1)}`, field: t(`stores.bulk.ask.field.${f}`) })).join(", ");
    say(t("stores.bulk.agent.sheet", { name: d.name, placed }));
  }

  async function takeFiles(list: FileList | null): Promise<void> {
    const files = [...(list ?? [])];
    if (files.length === 0) return;
    setRail(null);
    const photos = files.filter(isPhoto);
    const sheetFiles = files.filter((f) => !isPhoto(f) && isSheet(f));
    if (files.some((f) => !isPhoto(f) && !isSheet(f))) setRail({ text: t("stores.bulk.notSheet"), ok: false });
    const usePhotos = vision === "on" ? photos : [];
    if (usePhotos.length === 0 && sheetFiles.length === 0) return;
    try {
      const id = await ensureBatch();
      for (const f of sheetFiles) {
        const { grid, sha } = await readSheet(f);
        const d: SheetDraft = { key: `${f.name}:${sha ?? String(f.size)}`, name: f.name, sha, grid, map: mapColumns(grid), sent: false };
        if (d.map.fields.name !== undefined) { await sendSheet(id, d); d.sent = true; }
        if (d.map.ask.length > 0 || d.map.fields.name === undefined) setSheets((s) => [...s.filter((x) => x.key !== d.key), d]);
      }
      if (usePhotos.length > 0) {
        for (const [i, f] of usePhotos.entries()) {
          setBusy(t("stores.bulk.sending", { n: i + 1, total: usePhotos.length }));
          const b64 = await shrink(f);
          if (b64 === null) { setRail({ text: t("stores.bulk.tooBig"), ok: false }); continue; }
          put(await addBulkPage(id, { name: f.name, mimeType: "image/jpeg", imageBase64: b64 }));
        }
        await readPages(id, usePhotos.length);
      }
    } catch (e) { fail(e); } finally { setBusy(null); }
  }

  async function readPages(id: string, n: number): Promise<void> {
    setBusy(t("stores.bulk.reading", { count: n }));
    try {
      const b = await readBulkPages(id);
      put(b);
      const c = { matched: 0, unsure: 0, unreadable: 0 };
      for (const l of b.lines) c[chipOf(stateOf(l))] += 1;
      say(t("stores.bulk.agent.summary", { lines: b.lines.length, ...c }));
    } catch (e) {
      const code = storesErrorCode(e);
      if (code === "vision_cap") setVisionNow("capped");
      else if (code === "vision_off") setVisionNow("off");
      else if (code === "agent_paused") setVisionNow("paused");
      else fail(e);
      void qc.invalidateQueries({ queryKey: ["stores", "bulk", id] });
    } finally { setBusy(null); }
  }

  async function answerColumn(d: SheetDraft, col: number, field: BulkField | "skip"): Promise<void> {
    const fields = { ...d.map.fields };
    if (field !== "skip") fields[field] = col;
    const next: SheetDraft = { ...d, map: { ...d.map, fields, ask: d.map.ask.filter((c) => c !== col), skipped: field === "skip" ? [...d.map.skipped, col] : d.map.skipped } };
    const done = next.map.ask.length === 0 && next.map.fields.name !== undefined;
    setSheets((s) => (done ? s.filter((x) => x.key !== d.key) : s.map((x) => (x.key === d.key ? next : x))));
    if (field === "skip" && d.sent) return;
    if (next.map.fields.name === undefined) return;
    try { await sendSheet(await ensureBatch(), next); } catch (e) { fail(e); }
  }

  function edit(lineId: string, patch: LineEdit): void {
    setEdits((all) => ({ ...all, [lineId]: { ...all[lineId], ...patch } }));
    setRefused((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== lineId)));
  }

  async function save(): Promise<void> {
    if (batch === undefined) return;
    const lines: BulkSaveLine[] = ticked.map((r) => ({
      lineId: r.line.id, name: r.name.trim(), unit: r.unit.trim(), qty: r.qty, ratePaise: r.ratePaise,
      use: r.use === "existing" && r.item !== null ? { kind: "existing", itemId: r.item.itemId }
        : { kind: "new", code: r.code.trim(), class: r.klass, category: r.category, trackMode: r.trackMode, aliases: r.aliases.trim() === "" ? null : r.aliases },
    }));
    try {
      const b = await saveBulk(batch.id, { storeId, lines });
      put(b);
      setRefused({});
      setRail({ text: b.status === "to_sign" ? t("stores.bulk.statusToSign", { created: b.saved?.created.length ?? 0, store: b.storeName ?? "" }) : t("stores.bulk.statusDone", { created: b.saved?.created.length ?? 0 }), ok: true });
      void qc.invalidateQueries({ queryKey: ["stores", "items"] });
    } catch (e) {
      const refusals = (storesErrorDetail(e)?.refusals ?? null) as { lineId: string; code: string; message: string }[] | null;
      if (storesErrorCode(e) === "lines_refused" && refusals !== null) {
        setRefused(Object.fromEntries(refusals.map((r) => [r.lineId, t(`stores.err.${r.code}`, { defaultValue: r.message })])));
        setRail({ text: t("stores.bulk.refusedRail", { count: refusals.length }), ok: false });
        setChip("all");
      } else fail(e);
    }
  }

  function localAnswer(q: string): void {
    void q;
    if (rows.length === 0) { say(t("stores.bulk.agent.none")); return; }
    say(t("stores.bulk.agent.summary", { lines: rows.length, matched: counts.matched, unsure: counts.unsure, unreadable: counts.unreadable }));
  }

  const ask = sheets.find((d) => d.map.ask.length > 0 || d.map.fields.name === undefined);
  const openRow = open === null ? undefined : rows.find((r) => r.line.id === open);
  const draft = batch === undefined || batch.status === "draft";

  return (
    <PaperScreen testId="stores-bulk" style={{ padding: "18px clamp(16px, 2.4vw, 24px) 0", gap: 14, overflowX: "hidden", maxWidth: "100%", boxSizing: "border-box" }}>
      <div className="sb" data-testid="bulk-main">
        <div className="sb-head">
          <div className="sb-title">
            <h1>{t("stores.bulk.title")}</h1>
            <span>{t("stores.bulk.sub")}</span>
          </div>
          <div className="sb-grow" />
          <div style={{ flex: "0 1 360px", minWidth: 0 }}><StoresFind /></div>
          <button type="button" className="sb-help" style={{ ...TAP, minWidth: 44 }} aria-label={t("stores.bulk.help")} aria-expanded={help} onClick={() => setHelp((h) => !h)}>?</button>
        </div>
        {help && (
          <ul className="sb-helpbox" data-testid="bulk-help">
            <li>{t("stores.bulk.help1")}</li><li>{t("stores.bulk.help2")}</li><li>{t("stores.bulk.help3")}</li>
          </ul>
        )}

        {batchId === null && <Batches list={listQ.data?.batches ?? []} onOpen={(id) => { setBatchId(id); void navigate({ to: "/stores/bulk", search: { batch: id } }); }} />}

        {masters && draft && (
          <div className="sb-intake">
            <div className="sb-drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void takeFiles(e.dataTransfer.files); }}>
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M4 7h3l2-2h6l2 2h3v12H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
              <div className="sb-dropt">
                <strong>{t("stores.bulk.drop")}</strong>
                <span>{t("stores.bulk.dropSub")}</span>
                {vision !== "on" && (
                  <span className="sb-vision" data-testid="bulk-vision-notice">
                    {t(vision === "off" ? "stores.bulk.visionOff" : vision === "paused" ? "stores.bulk.visionPaused" : "stores.bulk.visionCapped")}
                  </span>
                )}
              </div>
              <button type="button" className="sec" data-testid="bulk-take-photos" style={TAP} disabled={vision !== "on" || busy !== null} onClick={() => photoInput.current?.click()}>
                {t("stores.bulk.takePhotos")}
              </button>
              <button type="button" className="sec" style={TAP} disabled={busy !== null} onClick={() => fileInput.current?.click()}>{t("stores.bulk.chooseFiles")}</button>
              <button type="button" className="sb-link" style={TAP} onClick={() => downloadXlsx("stores-items-template.xlsx", toXlsx(templateSheet()))}>{t("stores.bulk.template")}</button>
              <input ref={photoInput} type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { void takeFiles(e.target.files); e.target.value = ""; }} />
              <input ref={fileInput} data-testid="bulk-file-input" type="file" accept="image/jpeg,image/png,.csv,.tsv,.txt,.xlsx,text/csv" multiple hidden
                onChange={(e) => { void takeFiles(e.target.files); e.target.value = ""; }} />
            </div>
            <Files batch={batch} busy={busy} onReadAgain={batch === undefined || vision !== "on" ? null : () => { void readPages(batch.id, batch.sources.filter((s) => s.status === "failed").length); }} />
          </div>
        )}

        {batch !== undefined && batch.status !== "draft" && <Closed batch={batch} masters={masters} onNew={() => { setBatchId(null); void navigate({ to: "/stores/bulk", search: {} }); }} onDone={put} fail={fail} />}

        {batch !== undefined && draft && (
          <>
            <div className="sb-filter">
             <div className="sb-chips">
              {CHIPS.map((c) => (
                <button key={c} type="button" className={`sb-chip ${c}`} style={TAP} aria-pressed={chip === c} onClick={() => setChip(c)}>
                  {t(`stores.bulk.chip.${c}`)} <b>{counts[c]}</b>
                </button>
              ))}
             </div>
              <div className="sb-grow" />
              {masters && stores.length > 0 && (
                <label className="sb-store">
                  <span>{t("stores.bulk.storeLabel")}</span>
                  <select style={TAP} value={storeId ?? ""} onChange={(e) => setStoreChoice(e.target.value === "" ? null : e.target.value)}>
                    <option value="">{t("stores.bulk.noStore")}</option>
                    {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
              )}
            </div>

            <section className="sb-list" aria-label={t("stores.bulk.title")}>
              <div className="sb-grid sb-colhead" aria-hidden="true">
                <span /><span>{t("stores.bulk.col.page")}</span><span>{t("stores.bulk.col.item")}</span><span>{t("stores.bulk.col.unit")}</span>
                <span>{t("stores.bulk.col.qty")}</span><span>{t("stores.bulk.col.rate")}</span><span>{t("stores.bulk.col.result")}</span>
              </div>
              <div className="sb-rows">
                {rows.length === 0 && <p className="sb-empty">{t("stores.bulk.empty")}</p>}
                {rows.length > 0 && shown.length === 0 && <p className="sb-empty">{t("stores.bulk.noneInChip")}</p>}
                {shown.map((r) => (
                  <Row key={r.line.id} r={r} url={pageUrls.get(r.line.sourceId)} repeatOf={rows.find((x) => x.line.id === r.line.sameAs)?.n ?? null} open={open === r.line.id} refused={refused[r.line.id] ?? null}
                    source={batch.sources.find((s) => s.id === r.line.sourceId)?.name ?? ""} catName={catName}
                    onOpen={() => setOpen(r.line.id)} onTick={() => edit(r.line.id, { ticked: !r.ticked })} />
                ))}
              </div>
              {rows.length > 0 && <div className="sb-foot">{t("stores.bulk.shown", { shown: shown.length, total: rows.length })}</div>}
            </section>

            {masters && (
              <div className="sb-saverow">
                <SubmitButton plain type="button" className="pri" data-testid="bulk-save" style={{ minHeight: 48, padding: "0 18px", fontSize: 15 }} disabled={ticked.length === 0} onClick={save}>
                  {t("stores.bulk.save", { count: ticked.length })}
                </SubmitButton>
                <span className="sb-dim">{storeId === null ? t("stores.bulk.saveSubNoStock", { created }) : t("stores.bulk.saveSub", { created, opening })}</span>
                <div className="sb-grow" />
                <SubmitButton plain type="button" className="sec" style={TAP} onClick={async () => { try { put(await discardBulk(batch.id)); } catch (e) { fail(e); } }}>
                  {t("stores.bulk.discard")}
                </SubmitButton>
              </div>
            )}
          </>
        )}

        {batch === undefined && (masters ? (
          <section className="sb-list" aria-label={t("stores.bulk.title")}><p className="sb-empty">{t("stores.bulk.empty")}</p></section>
        ) : <div className="sb-fill" />)}

        {ask !== undefined && <AskBar d={ask} onAnswer={(col, f) => { void answerColumn(ask, col, f); }} />}
      </div>

      {openRow !== undefined && batch !== undefined && (
        <LineDrawer key={openRow.line.id} r={openRow} url={pageUrls.get(openRow.line.sourceId)} categories={categories} refused={refused[openRow.line.id] ?? null}
          onEdit={(p) => edit(openRow.line.id, p)} onClose={() => setOpen(null)} />
      )}

      {rail !== null && (
        <div className={`sb-rail${rail.ok ? " ok" : ""}`} role={rail.ok ? "status" : "alert"} data-testid="bulk-rail">
          <span>{rail.text}</span>
          <button type="button" aria-label={t("stores.bulk.drawer.close")} onClick={() => setRail(null)}>×</button>
        </div>
      )}

      <StoresDock>
        <AgentDock answer={answer} log={log} onAsk={localAnswer} placeholder={t("stores.bulk.agent.placeholder")} idle={t("stores.bulk.agent.idle")} />
      </StoresDock>
    </PaperScreen>
  );
}

function Batches({ list, onOpen }: { list: { id: string; status: string; storeName: string | null; madeAt: string; sources: string[]; lines: number }[]; onOpen: (id: string) => void }): React.ReactElement | null {
  const { t } = useTranslation();
  if (list.length === 0) return null;
  const groups = [["to_sign", "stores.bulk.list.toSign"], ["draft", "stores.bulk.list.drafts"]] as const;
  return (
    <div className="sb-batches">
      {groups.map(([status, label]) => {
        const these = list.filter((b) => b.status === status);
        if (these.length === 0) return null;
        return (
          <section key={status} className="sb-card">
            <span className="sb-tag">{t(label)}</span>
            {these.map((b) => (
              <div key={b.id} className="sb-batch">
                <span className="nm">{b.sources.join(", ") || "—"}</span>
                <span className="mo">{`${b.storeName ?? ""}${b.storeName === null ? "" : " · "}${t("stores.bulk.list.lines", { n: b.lines })}`}</span>
                <button type="button" className="sec" style={TAP} onClick={() => onOpen(b.id)}>{t("stores.bulk.list.open")}</button>
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function Files({ batch, busy, onReadAgain }: { batch: WireBulkBatch | undefined; busy: string | null; onReadAgain: (() => void) | null }): React.ReactElement {
  const { t } = useTranslation();
  const sources = batch?.sources ?? [];
  return (
    <div className="sb-files" data-testid="bulk-files">
      <span className="sb-tag">{t("stores.bulk.readSoFar", { count: sources.length })}</span>
      {sources.length === 0 && busy === null && <span className="sb-dim">{t("stores.bulk.noFiles")}</span>}
      {sources.map((s) => (
        <div key={s.id} className="sb-file">
          <span className={`dot ${s.status === "failed" ? "rd" : s.status === "read" ? "gr" : "gd"}`} aria-hidden="true" />
          <span className="nm">{s.name}</span>
          <span className={`mo${s.status === "failed" ? " rd" : ""}`}>
            {s.status === "read" ? t("stores.bulk.fileLines", { count: s.lines })
              : s.status === "failed" ? t(`stores.bulk.failure.${s.failure ?? "provider_failed"}`)
                : s.status === "reading" ? t("stores.bulk.fileReading") : t("stores.bulk.fileWaiting")}
          </span>
          {s.kind === "photo" && (s.status === "failed" || s.status === "waiting") && onReadAgain !== null && busy === null && (
            <button type="button" className="sb-again" style={TAP} onClick={onReadAgain}>{t("stores.bulk.readAgain")}</button>
          )}
        </div>
      ))}
      {busy !== null && <span className="sb-busy" role="status">{busy}</span>}
    </div>
  );
}

const TONE: Record<LineState, string> = { matched: "gr", likely: "gd", new: "gd", repeat: "gd", unreadable: "rd" };

function Row({ r, url, repeatOf, open, refused, source, catName, onOpen, onTick }: {
  r: Effective; url: string | undefined; repeatOf: number | null; open: boolean; refused: string | null; source: string; catName: (code: string) => string; onOpen: () => void; onTick: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const m = r.match;
  const itemName = r.use === "existing" && r.item !== null ? r.item.name : r.state === "unreadable" && r.name === "" ? "—" : r.name;
  let sub: string;
  if (refused !== null) sub = t("stores.bulk.how.refused", { why: refused });
  else if (r.state === "unreadable" && r.name === "") sub = t("stores.bulk.how.unreadable");
  else if (r.state === "repeat") sub = t("stores.bulk.how.repeat", { n: repeatOf ?? "" });
  else if (r.use === "new") sub = t("stores.bulk.how.newItem", { category: catName(r.category), track: t(`stores.desk.track.${r.trackMode}`, { defaultValue: t("stores.bulk.track.tagged") }) });
  else if (m.kind === "matched") sub = r.line.legible === "unsure" ? t("stores.bulk.how.unsure") : t(`stores.bulk.how.${m.how}`);
  else if (m.kind === "likely") sub = t("stores.bulk.how.near");
  else sub = t("stores.bulk.how.name");
  const page = r.line.name ?? "…";
  return (
    <div className={`sb-grid sb-row ${TONE[r.state]}${open ? " open" : ""}${r.ticked ? "" : " off"}`} data-testid={`bulk-row-${r.line.id}`} onClick={onOpen}>
      <button type="button" role="checkbox" aria-checked={r.ticked} aria-label={t("stores.bulk.tickLine", { n: r.n })} className="sb-tick" style={{ ...TAP, minWidth: 44 }}
        onClick={(e) => { e.stopPropagation(); onTick(); }}>
        <span className="box">{r.ticked ? "✓" : ""}</span>
      </button>
      <span className="sb-pagecell" title={`${source} · ${t("stores.bulk.sheetRow", { n: r.line.row })}`}><Crop url={url} box={r.line.box} text={page} /></span>
      <button type="button" className="sb-item" style={TAP} aria-label={t("stores.bulk.openLine", { n: r.n })} onClick={(e) => { e.stopPropagation(); onOpen(); }}>
        <span className="nm">{itemName}</span>
        <span className={`sub ${refused !== null ? "rd" : TONE[r.state]}`}>{sub}</span>
      </button>
      <span className="sb-unit">{r.unit || "·"}</span>
      <span className="mo sb-qty">{r.qty === null ? "·" : r.qty.toLocaleString("en-IN")}</span>
      <span className="mo sb-rate">{rupees(r.ratePaise)}</span>
      <span className="sb-res"><span className={`sb-pill ${TONE[r.state]}`}>{t(`stores.bulk.result.${r.state}`)}</span></span>
    </div>
  );
}

function AskBar({ d, onAnswer }: { d: SheetDraft; onAnswer: (col: number, field: BulkField | "skip") => void }): React.ReactElement {
  const { t } = useTranslation();
  const heads = d.map.headerRow < 0 ? [] : d.grid[d.map.headerRow] ?? [];
  const needName = d.map.fields.name === undefined;
  const col = d.map.ask[0] ?? -1;
  const free = BULK_FIELDS.filter((f) => d.map.fields[f] === undefined);
  const [pick, setPick] = useState<BulkField | "">(needName ? "name" : "");
  const label = col < 0 ? "" : heads[col] ?? `#${String(col + 1)}`;
  const sample = col < 0 ? "" : d.grid.slice(d.map.headerRow + 1, d.map.headerRow + 4).map((r) => r[col] ?? "").filter((x) => x !== "").join(", ");
  return (
    <div className="sb-ask" data-testid="bulk-ask">
      <span className="sb-agtag">{t("stores.bulk.agent.title")}</span>
      <span className="q">{needName && col < 0 ? t("stores.bulk.ask.needName") : t("stores.bulk.ask.q", { col: label })}{sample === "" ? "" : ` (${sample})`}</span>
      {col >= 0 && (
        <>
          <select aria-label={t("stores.bulk.ask.place")} style={TAP} value={pick} onChange={(e) => setPick(e.target.value as BulkField)}>
            <option value="">—</option>
            {free.map((f) => <option key={f} value={f}>{t(`stores.bulk.ask.field.${f}`)}</option>)}
          </select>
          <button type="button" className="go" style={TAP} disabled={pick === ""} onClick={() => { if (pick !== "") onAnswer(col, pick); }}>{t("stores.bulk.ask.place")}</button>
          <button type="button" className="no" style={TAP} onClick={() => onAnswer(col, "skip")}>{t("stores.bulk.ask.ignore")}</button>
        </>
      )}
    </div>
  );
}

function LineDrawer({ r, url, categories, refused, onEdit, onClose }: {
  r: Effective; url: string | undefined; categories: WireStoresCategory[]; refused: string | null; onEdit: (p: LineEdit) => void; onClose: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [name, setName] = useState(r.name);
  const found = useQuery({ queryKey: ["stores", "search", q.trim()], queryFn: () => searchItems(q), enabled: q.trim().length >= 2 });
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const l = r.line;
  const num = (v: string): number | null => (v.trim() === "" ? null : /^\d+$/.test(v.trim()) ? Number(v.trim()) : null);
  async function rename(): Promise<void> {
    if (name.trim() === "" || name.trim() === r.name.trim()) return;
    onEdit({ name: name.trim() });
    try {
      const { matches } = await matchBulk([{ name: name.trim(), unit: r.unit }]);
      const m = matches[0];
      if (m !== undefined) onEdit({ match: m, use: m.kind === "matched" || m.kind === "likely" ? "existing" : "new", item: undefined, code: undefined, category: undefined, trackMode: undefined, klass: undefined });
    } catch { /* the match is a suggestion; the person still chooses below */ }
  }
  return (
    <aside className="sb-drawer" aria-label={t("stores.bulk.drawer.title", { n: r.n })} data-testid="bulk-drawer">
      <div className="dh">
        <div className="t"><span className="nm">{t("stores.bulk.drawer.title", { n: r.n })}</span><span className={`sb-pill ${TONE[r.state]}`}>{t(`stores.bulk.result.${r.state}`)}</span></div>
        <button type="button" className="x" style={{ ...TAP, minWidth: 44 }} aria-label={t("stores.bulk.drawer.close")} onClick={onClose}>×</button>
      </div>
      <div className="db">
        <section>
          <h2 className="sh">{t("stores.bulk.drawer.read")}</h2>
          <Crop url={url} box={l.box} text={l.name ?? "…"} big />
          <span className="sb-dim mo">{[l.name ?? "…", l.unit, l.qty === null ? null : String(l.qty), l.ratePaise === null ? null : `₹${rupees(l.ratePaise)}`, l.gstRateBps == null ? null : `GST ${String(l.gstRateBps / 100)}%`].filter((x) => x !== null).join(" · ")}</span>
          {(l.batchNo !== null || l.expiry !== null) && <span className="sb-dim">{t("stores.bulk.drawer.printed", { batch: l.batchNo ?? "—", expiry: l.expiry ?? "—" })}</span>}
          {refused !== null && <p className="err" role="alert">{refused}</p>}
        </section>
        <section>
          <label className="field"><span className="lbl">{t("stores.bulk.drawer.name")}</span>
            <input className="in" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => { void rename(); }} /></label>
          <div className="pair">
            <label className="field"><span className="lbl">{t("stores.bulk.drawer.unit")}</span>
              <input className="in" value={r.unit} onChange={(e) => onEdit({ unit: e.target.value })} /></label>
            <label className="field"><span className="lbl">{t("stores.bulk.drawer.qty")}</span>
              <input className="in mo" inputMode="numeric" value={r.qty === null ? "" : String(r.qty)} onChange={(e) => onEdit({ qty: num(e.target.value.replace(/\D/g, "")) })} /></label>
          </div>
          <label className="field"><span className="lbl">{t("stores.bulk.drawer.rate")}</span>
            <input className="in mo" inputMode="decimal" defaultValue={r.ratePaise === null ? "" : String(r.ratePaise / 100)}
              onChange={(e) => { const v = e.target.value.trim(); onEdit({ ratePaise: /^\d{1,8}(\.\d{1,2})?$/.test(v) ? Math.round(Number(v) * 100) : null }); }} /></label>
        </section>
        <section>
          <h2 className="sh">{t("stores.bulk.drawer.inHmis")}</h2>
          <div className="seg" role="radiogroup">
            {(["existing", "new"] as const).map((u) => (
              <button key={u} type="button" role="radio" aria-checked={r.use === u} className="qp" style={TAP} onClick={() => onEdit({ use: u })}>{t(`stores.bulk.drawer.${u === "existing" ? "existing" : "newItem"}`)}</button>
            ))}
          </div>
          {r.use === "existing" && (
            <>
              <div className="sb-chosen">{r.item === null ? t("stores.bulk.drawer.noMatch") : `${r.item.name} · ${r.item.baseUom}`}</div>
              <label className="field"><span className="lbl">{t("stores.bulk.drawer.find")}</span>
                <input className="in" value={q} placeholder={t("stores.bulk.drawer.findPlaceholder")} onChange={(e) => setQ(e.target.value)} /></label>
              {(found.data?.items ?? []).slice(0, 8).map((it) => (
                <button key={it.id} type="button" className="sb-opt" style={TAP} onClick={() => { onEdit({ use: "existing", item: { itemId: it.id, name: it.name, baseUom: it.baseUom }, unit: it.baseUom }); setQ(""); }}>
                  <span>{it.name}</span><span className="mo">{it.code}</span>
                </button>
              ))}
            </>
          )}
          {r.use === "new" && (
            <>
              <div className="pair">
                <label className="field"><span className="lbl">{t("stores.bulk.drawer.code")}</span>
                  <input className="in mo" value={r.code} onChange={(e) => onEdit({ code: e.target.value.toUpperCase() })} /></label>
                <label className="field"><span className="lbl">{t("stores.bulk.drawer.category")}</span>
                  <select className="in" value={r.category} onChange={(e) => onEdit({ category: e.target.value })}>
                    <option value="">—</option>
                    {categories.map((c) => <option key={c.id} value={c.code}>{c.parentId === null ? c.name : `↳ ${c.name}`}</option>)}
                  </select></label>
              </div>
              <div className="pair">
                <label className="field"><span className="lbl">{t("stores.bulk.drawer.track")}</span>
                  <select className="in" value={r.trackMode} onChange={(e) => onEdit({ trackMode: e.target.value })}>
                    {TRACKS.map((m) => <option key={m} value={m}>{t(`stores.desk.track.${m}`, { defaultValue: t("stores.bulk.track.tagged") })}</option>)}
                  </select></label>
                <label className="field"><span className="lbl">{t("stores.bulk.drawer.kind")}</span>
                  <select className="in" value={r.klass} onChange={(e) => onEdit({ klass: e.target.value })}>
                    {CLASSES.map((c) => <option key={c} value={c}>{t(`stores.ux.class.${c}`)}</option>)}
                  </select></label>
              </div>
              <label className="field"><span className="lbl">{t("stores.bulk.drawer.aliases")}</span>
                <input className="in" value={r.aliases} onChange={(e) => onEdit({ aliases: e.target.value })} /></label>
            </>
          )}
        </section>
      </div>
      <div className="df">
        <button type="button" className="pri" style={TAP} onClick={() => { void rename(); onEdit({ ticked: true }); onClose(); }}>{t("stores.bulk.drawer.done")}</button>
        <button type="button" className="sec" style={TAP} onClick={() => { onEdit({ ticked: !r.ticked }); onClose(); }}>{t(r.ticked ? "stores.bulk.drawer.skip" : "stores.bulk.drawer.use")}</button>
      </div>
    </aside>
  );
}

/** A saved batch: what was made, and the opening count's signature — the signer's buttons when this person may sign. */
function Closed({ batch, masters, onNew, onDone, fail }: {
  batch: WireBulkBatch; masters: boolean; onNew: () => void; onDone: (b: WireBulkBatch) => void; fail: (e: unknown) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const actorId = useAuth().actor?.id ?? null;
  const [reason, setReason] = useState("");
  const created = batch.saved?.created.length ?? 0;
  const opening = batch.saved?.opening ?? [];
  const own = actorId !== null && (actorId === batch.madeBy || actorId === batch.confirmedBy);
  const status = batch.status === "done"
    ? (batch.signedBy !== null ? t("stores.bulk.sign.signed") : t("stores.bulk.statusDone", { created }))
    : batch.status === "to_sign" ? t("stores.bulk.statusToSign", { created, store: batch.storeName ?? "" })
      : batch.status === "declined" ? t("stores.bulk.statusDeclined", { reason: batch.declineReason ?? "" }) : t("stores.bulk.statusDiscarded");
  return (
    <section className="sb-card sb-closed" data-testid="bulk-closed">
      {!(batch.status === "to_sign" && batch.may.sign) && (
        <p className={`sb-status ${batch.status === "declined" || batch.status === "discarded" ? "gd" : "gr"}`} role="status">{status}</p>
      )}
      {batch.status === "to_sign" && (
        <>
          <span className="sb-tag">{t("stores.bulk.sign.title")}</span>
          <span className="sb-dim">{t("stores.bulk.sign.lead", { store: batch.storeName ?? "", n: opening.length })}</span>
          <div className="sb-open">
            <div className="sb-openrow head" aria-hidden="true">
              <span>{t("stores.bulk.col.item")}</span><span>{t("stores.bulk.drawer.code")}</span><span>{t("stores.bulk.col.qty")}</span><span>{t("stores.bulk.col.rate")}</span>
            </div>
            {opening.map((o) => (
              <div key={o.lineId} className="sb-openrow"><span className="nm">{o.name}</span><span className="mo">{o.code}</span><span className="mo">{o.qty.toLocaleString("en-IN")}</span><span className="mo">{rupees(o.unitCostPaise)}</span></div>
            ))}
          </div>
          {batch.may.sign ? (
            <div className="sb-signrow">
              <SubmitButton plain type="button" className="pri" data-testid="bulk-sign" style={TAP} onClick={async () => { try { onDone(await signBulk(batch.id)); } catch (e) { fail(e); } }}>
                {t("stores.bulk.sign.sign")}
              </SubmitButton>
              <input className="in" style={TAP} aria-label={t("stores.bulk.sign.reason")} placeholder={t("stores.bulk.sign.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
              <SubmitButton plain type="button" className="sec" style={TAP} disabled={reason.trim() === ""} onClick={async () => { try { onDone(await declineBulk(batch.id, reason.trim())); } catch (e) { fail(e); } }}>
                {t("stores.bulk.sign.sendBack")}
              </SubmitButton>
            </div>
          ) : <span className="sb-dim">{own ? t("stores.bulk.sign.own") : t("stores.bulk.sign.waiting")}</span>}
        </>
      )}
      {masters && <div><button type="button" className="sec" style={TAP} onClick={onNew}>{t("stores.bulk.newBatch")}</button></div>}
    </section>
  );
}
