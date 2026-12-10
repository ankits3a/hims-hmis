import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresFind, StoresHelp } from "../components/stores/stores-guide";
import { SubmitButton } from "../components/submit-button";
import { dateLocale } from "../lib/date-locale";
import {
  cancelCount, closeCount, fetchAdjustments, fetchCount, fetchCountSheet, materialsErrorCode, postAdjustment, requestAdjustment, submitCount,
} from "../lib/materials-api";
import { storesErrorCode } from "../lib/stores-api";
import { startStoresCount, storesCounts } from "../lib/stores-goods-api";
import type { AdjustmentReason, WireCountReview } from "../lib/materials-api";
import type { WireStoresCount, WireStoresCounts } from "@hmis/contracts";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-work.css";

/**
 * #1154 (spec item 6, D4; slice R3) — COUNTS, inside Stores: the central store and the Stores places only (never a
 * pharmacy store, never a ward's shelf, which has its own check). The manager starts a count; materials freezes the
 * books and gives the sheet to someone who does not keep that store. The counter counts BLIND (the shelf, never the
 * books), one box per line with its unit, and submits. The manager reviews the differences and asks for them to be
 * corrected through the existing approval (the medical superintendent decides), then books them, or closes the count.
 * Every act after the start is materials' own route, unchanged.
 */
type Chip = "all" | "counting" | "submitted" | "closed";
const CHIPS: readonly Chip[] = ["all", "counting", "submitted", "closed"];
const REASONS: readonly AdjustmentReason[] = ["shrinkage", "damage", "expiry", "entry_error", "found"];
const when = (iso: string): string => new Date(iso).toLocaleString(dateLocale(), { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const inChip = (c: WireStoresCount, chip: Chip): boolean => chip === "all" || (chip === "closed" ? c.status === "closed" || c.status === "cancelled" : c.status === chip);

export const StoresCounts = withStoresDock(function StoresCounts(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "counts"], queryFn: storesCounts, retry: false });
  return (
    <div className="pp sw" data-lang={i18n.language.startsWith("hi") ? "hi" : "en"} data-testid="stores-counts">
      <div className="sw-body">
        {q.isError ? (
          <main className="sw-main"><div className="sw-head"><h1>{t("stores.counts.title")}</h1><span className="grow" /><div style={{ flex: "0 1 360px", minWidth: 0 }}><StoresFind /></div></div>
            <div className="sw-card sw-empty" role="alert">{t(storesErrorCode(q.error) === "not_permitted" ? "stores.counts.notYours" : "stores.err.loadFailed")}</div></main>
        ) : q.data === undefined ? (
          <main className="sw-main"><div className="sw-head"><h1>{t("stores.counts.title")}</h1><span className="grow" /><div style={{ flex: "0 1 360px", minWidth: 0 }}><StoresFind /></div></div><div className="sw-card sw-empty">{t("stores.requests.loading")}</div></main>
        ) : <Counts view={q.data} />}
      </div>
    </div>
  );
});

function Counts({ view }: { view: WireStoresCounts }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [placeId, setPlaceId] = useState(view.places[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<Chip>("all");
  const [open, setOpen] = useState<{ id: string; mode: "count" | "review" } | null>(null);
  const [rail, setRail] = useState<{ ok: boolean; text: string } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => { if (rail === null) return; const h = window.setTimeout(() => setRail(null), 6000); return () => window.clearTimeout(h); }, [rail]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName);
      if (e.key === "/" && !typing) { e.preventDefault(); search.current?.focus(); }
      if (e.key === "Escape") setOpen(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const found = useMemo(() => {
    const s = query.trim().toLowerCase();
    return view.counts.filter((c) => s === "" || `${c.storeName} ${c.storeCode} ${c.counter.name}`.toLowerCase().includes(s));
  }, [view.counts, query]);
  const shown = found.filter((c) => inChip(c, chip));
  const refresh = (): Promise<void> => qc.invalidateQueries({ queryKey: ["stores", "counts"] });
  const errText = (e: unknown): string => {
    const code = storesErrorCode(e) ?? materialsErrorCode(e);
    return t(code !== null && i18n.exists(`stores.counts.err.${code}`) ? `stores.counts.err.${code}` : "stores.counts.err.other");
  };
  const start = async (): Promise<void> => {
    try {
      const c = await startStoresCount(placeId);
      setRail({ ok: true, text: t("stores.counts.started", { place: c.storeName, name: c.counter.name }) });
      await refresh();
    } catch (e) { setRail({ ok: false, text: errText(e) }); }
  };
  const openCount = view.counts.find((c) => c.id === open?.id) ?? view.mine.find((c) => c.id === open?.id) ?? null;

  return (
    <>
      <main className="sw-main">
        <div className="sw-head" style={{ alignItems: "center", gap: 12 }}>
          <h1>{t("stores.counts.title")}</h1>
          <span className="sub">{t("stores.counts.sub")}</span>
          <span className="grow" />
          <StoresHelp screen="counts" />
          {view.may.start && view.places.length > 0 && (
            <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <select className="sw-in" style={{ width: "auto" }} value={placeId} onChange={(e) => setPlaceId(e.target.value)} aria-label={t("stores.counts.place")} data-testid="count-place">
                {view.places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <SubmitButton plain className="sw-pri" onClick={start} data-testid="count-start">{t("stores.counts.start")}</SubmitButton>
            </span>
          )}
        </div>

        {view.may.count && (
          <section className="sw-list" aria-label={t("stores.counts.mine")} data-testid="counts-mine">
            <div className="sw-foot" style={{ borderBottom: "1px solid var(--line)" }}>{t("stores.counts.mine")}</div>
            {view.mine.length === 0 ? <StoresEmpty text={t("stores.counts.noneMine")} hint={t("stores.counts.noneMineHint")} /> : view.mine.map((c) => (
              <button key={c.id} type="button" className="sw-row plain" style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }} data-testid={`mine-${c.id}`}
                aria-current={open?.id === c.id} onClick={() => setOpen({ id: c.id, mode: "count" })}>
                <span className="who"><span className="w">{c.storeName}</span><span className="i">{t("stores.counts.frozenAt", { at: when(c.frozenAt) })}</span></span>
                <span className="sw-pill gd">{t("stores.counts.countNow")}</span>
              </button>
            ))}
          </section>
        )}

        {view.may.start && (
          <>
            <label className="sw-search">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5c6f66" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
              <input ref={search} className="in" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("stores.counts.search")} aria-label={t("stores.counts.search")} data-testid="counts-search" />
              <span className="kb" aria-hidden="true">/</span>
            </label>
            <div className="sw-chips">
              {CHIPS.map((c) => {
                const n = found.filter((x) => inChip(x, c)).length;
                return (
                  <button key={c} type="button" aria-pressed={chip === c} className={`sw-chip${c === "submitted" && n > 0 && chip !== c ? " warn" : ""}`}
                    onClick={() => setChip(c)} data-testid={`counts-chip-${c}`}>{t(`stores.counts.chip.${c}`)}<b>{n}</b></button>
                );
              })}
            </div>
            <section className="sw-list" aria-label={t("stores.counts.title")} data-testid="counts-list" data-tour="counts-list">
              {shown.length === 0 ? (
                view.counts.length === 0
                  ? <StoresEmpty text={t("stores.counts.none")} hint={t(view.may.start ? "stores.counts.noneHintStart" : "stores.counts.noneHint")} />
                  : <StoresEmpty text={t("stores.counts.noMatch")} action={<button type="button" className="gd-empty-act" onClick={() => { setQuery(""); setChip("all"); }}>{t("stores.today.showAll")}</button>} />
              ) : shown.map((c) => (
                <button key={c.id} type="button" className="sw-row plain" data-testid={`count-${c.id}`} aria-current={open?.id === c.id} onClick={() => setOpen({ id: c.id, mode: "review" })}
                  style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }}>
                  <span className="who"><span className="w">{c.storeName}</span><span className="i">{`${t("stores.counts.counterIs", { name: c.counter.name })} · ${t("stores.counts.frozenAt", { at: when(c.frozenAt) })}`}</span></span>
                  <span className={`sw-pill ${c.status === "submitted" ? "gd" : c.status === "closed" ? "on" : ""}`}>{t(`stores.counts.state.${c.status}`)}</span>
                </button>
              ))}
              {view.counts.length > 0 && <div className="sw-foot">{t("stores.counts.shown", { n: shown.length, total: view.counts.length })}</div>}
            </section>
          </>
        )}
      </main>
      {open !== null && openCount !== null && (open.mode === "count"
        ? <CountSheet count={openCount} onClose={() => setOpen(null)} onDone={async (text) => { setOpen(null); setRail({ ok: true, text }); await refresh(); }} onError={(e) => setRail({ ok: false, text: errText(e) })} />
        : <CountReview count={openCount} onClose={() => setOpen(null)} onDone={async (text) => { setRail({ ok: true, text }); await refresh(); }} onError={(e) => setRail({ ok: false, text: errText(e) })} />)}
      {rail !== null && <div className={`sw-rail ${rail.ok ? "ok" : "no"}`} role={rail.ok ? "status" : "alert"} data-testid="counts-rail">{rail.text}</div>}
    </>
  );
}

/** The counter's blind sheet: each line with its unit, a box for what is on the shelf; the books never show. */
function CountSheet({ count, onClose, onDone, onError }: {
  count: WireStoresCount; onClose: () => void; onDone: (text: string) => Promise<void>; onError: (e: unknown) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "count-sheet", count.id], queryFn: () => fetchCountSheet(count.id), retry: false });
  const [typed, setTyped] = useState<Record<string, string>>({});
  const lines = q.data?.lines ?? [];
  const missing = lines.filter((l) => !/^\d+$/.test(typed[l.lineId] ?? "")).length;
  const submit = async (): Promise<void> => {
    try {
      await submitCount(count.id, { countedAt: new Date().toISOString(), lines: lines.map((l) => ({ lineId: l.lineId, countedQty: Number(typed[l.lineId]) })) });
      await onDone(t("stores.counts.submitted", { n: lines.length }));
    } catch (e) { onError(e); }
  };
  return (
    <aside className="sw-drawer" aria-label={t("stores.counts.sheetOf", { place: count.storeName })} data-testid="count-sheet">
      <div className="dh">
        <div className="top"><h2>{t("stores.counts.sheetOf", { place: count.storeName })}</h2>
          <button type="button" className="x" aria-label={t("stores.requests.close")} onClick={onClose}>×</button></div>
        <span className="dim">{t("stores.counts.blind")}</span>
      </div>
      <div className="db" style={{ gap: 0 }}>
        {q.isError && <span className="dim" role="alert">{t("stores.err.loadFailed")}</span>}
        {lines.length === 0 && q.data !== undefined && <span className="dim">{t("stores.counts.emptySheet")}</span>}
        {lines.map((l) => (
          <label key={l.lineId} className="sw-field" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 120px", gap: 12, alignItems: "center", padding: "10px 0", borderBottom: "1px solid var(--line2)", fontWeight: 400 }}>
            <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
              <span style={{ fontWeight: 600 }}>{l.itemName}</span>
              <span className="dim mo" style={{ fontSize: 12 }}>{[l.itemCode, l.batchNo, l.expiryDate === null ? null : l.expiryDate.slice(0, 7)].filter((x) => x !== null).join(" · ")}</span>
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input className="in sw-in mo" inputMode="numeric" value={typed[l.lineId] ?? ""} aria-label={t("stores.counts.countedFor", { item: l.itemName, batch: l.batchNo })}
                onChange={(e) => setTyped((x) => ({ ...x, [l.lineId]: e.target.value.replace(/[^\d]/g, "") }))} data-testid={`sheet-${l.lineId}`} />
              <span className="dim" style={{ fontSize: 12 }}>{l.baseUom}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="df">
        <SubmitButton plain className="sw-pri" disabled={lines.length === 0 || missing > 0} onClick={submit} data-testid="sheet-submit">{t("stores.counts.submit")}</SubmitButton>
        <span className="dim" style={{ fontSize: 13 }}>{missing > 0 ? t("stores.counts.fillAll", { count: missing }) : t("stores.counts.zeroIsOk")}</span>
      </div>
    </aside>
  );
}

/** The manager's drawer: where the count stands; after submission, the differences, the correction ask and the close. */
function CountReview({ count, onClose, onDone, onError }: {
  count: WireStoresCount; onClose: () => void; onDone: (text: string) => Promise<void>; onError: (e: unknown) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const review = useQuery({ queryKey: ["stores", "count", count.id], queryFn: () => fetchCount(count.id), retry: false });
  const adjustments = useQuery({ queryKey: ["stores", "count", count.id, "adjustments"], queryFn: () => fetchAdjustments(count.id), retry: false, enabled: count.status !== "counting" });
  const [reasons, setReasons] = useState<Record<string, AdjustmentReason | "">>({});
  const [note, setNote] = useState("");
  const r: WireCountReview | undefined = review.data;
  const asked = new Set((adjustments.data ?? []).filter((a) => a.status !== "refused").map((a) => a.countLineId));
  const diffs = (r?.lines ?? []).filter((l) => (l.varianceQty ?? 0) !== 0 && l.flag !== "recount");
  const askable = diffs.filter((l) => !asked.has(l.lineId));
  const picked = askable.filter((l) => (reasons[l.lineId] ?? "") !== "");
  const granted = [...new Set((adjustments.data ?? []).filter((a) => a.status === "requested" && a.approvalStatus === "granted").map((a) => a.approvalId))];
  const reload = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: ["stores", "count", count.id] });
  };
  const ask = async (): Promise<void> => {
    try {
      await requestAdjustment(count.id, { lines: picked.map((l) => ({ lineId: l.lineId, reasonCode: reasons[l.lineId] as AdjustmentReason })), ...(note.trim() === "" ? {} : { note: note.trim() }) });
      await reload();
      await onDone(t("stores.counts.asked"));
    } catch (e) { onError(e); }
  };
  const book = async (): Promise<void> => {
    try {
      let n = 0;
      for (const a of granted) n += (await postAdjustment(a)).posted;
      await reload();
      await onDone(t("stores.counts.booked", { count: n }));
    } catch (e) { onError(e); }
  };
  const close = async (): Promise<void> => {
    try { await closeCount(count.id, note.trim()); await onDone(t("stores.counts.closed")); } catch (e) { onError(e); }
  };
  const cancel = async (): Promise<void> => {
    try { await cancelCount(count.id, note.trim()); await onDone(t("stores.counts.cancelled")); onClose(); } catch (e) { onError(e); }
  };
  return (
    <aside className="sw-drawer" aria-label={count.storeName} data-testid="count-review">
      <div className="dh">
        <div className="top">
          <h2>{count.storeName}</h2>
          <span className={`sw-pill ${count.status === "submitted" ? "gd" : count.status === "closed" ? "on" : ""}`}>{t(`stores.counts.state.${count.status}`)}</span>
          <button type="button" className="x" aria-label={t("stores.requests.close")} onClick={onClose}>×</button>
        </div>
        <span className="dim">{t("stores.counts.whoWhen", { name: count.counter.name, at: when(count.frozenAt) })}</span>
      </div>
      <div className="db" style={{ gap: 8 }}>
        {count.status === "counting" && <span>{t("stores.counts.beingCounted", { name: count.counter.name })}</span>}
        {count.status !== "counting" && r !== undefined && (
          <>
            <span className="tag">{t("stores.counts.diffTag")}</span>
            <span className="dim" data-testid="count-totals">{t("stores.counts.totals", { lines: r.totals.lines, matched: r.totals.matched, out: r.totals.variances, recounts: r.totals.recounts })}</span>
            <div className="sw-lines" style={{ padding: 0 }}>
              <div className="g h" style={{ gridTemplateColumns: "minmax(0, 1fr) 60px 60px 60px" }}><span>{t("stores.counts.col.item")}</span><span className="n">{t("stores.counts.col.book")}</span><span className="n">{t("stores.counts.col.counted")}</span><span className="n">{t("stores.counts.col.diff")}</span></div>
              {r.lines.map((l) => (
                <div key={l.lineId} className="g l" style={{ gridTemplateColumns: "minmax(0, 1fr) 60px 60px 60px" }} data-testid={`review-${l.lineId}`}>
                  <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}><span>{l.itemName}</span><span className="dim mo" style={{ fontSize: 12 }}>{`${l.batchNo} · ${l.baseUom}`}</span></span>
                  <span className="n">{l.systemQty + (l.movedQty ?? 0)}</span><span className="n">{l.countedQty ?? "—"}</span>
                  <span className={`n ${(l.varianceQty ?? 0) < 0 ? "none" : (l.varianceQty ?? 0) > 0 ? "short" : ""}`}>{l.flag === "recount" ? t("stores.counts.recount") : (l.varianceQty ?? 0) > 0 ? `+${String(l.varianceQty)}` : (l.varianceQty ?? 0)}</span>
                </div>
              ))}
            </div>
            {count.status === "submitted" && askable.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }} data-testid="count-ask">
                <span className="tag">{t("stores.counts.askTag")}</span>
                {askable.map((l) => (
                  <label key={l.lineId} className="sw-field">{t("stores.counts.reasonFor", { item: l.itemName, batch: l.batchNo })}
                    <select className="sw-in" value={reasons[l.lineId] ?? ""} onChange={(e) => setReasons((x) => ({ ...x, [l.lineId]: e.target.value as AdjustmentReason | "" }))}>
                      <option value="">{t("stores.counts.leaveIt")}</option>
                      {REASONS.map((x) => <option key={x} value={x}>{t(`materialsCounts.reason_${x}`)}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            )}
            {(adjustments.data ?? []).length > 0 && (
              <span className="dim" data-testid="count-adjustments">{t("stores.counts.askedState", {
                asked: (adjustments.data ?? []).filter((a) => a.status === "requested").length,
                booked: (adjustments.data ?? []).filter((a) => a.status === "posted").length,
              })}</span>
            )}
          </>
        )}
        {(count.status === "submitted" || count.status === "counting") && (
          <label className="sw-field" style={{ marginTop: 8 }}>{t(count.status === "counting" ? "stores.counts.cancelWhy" : "stores.counts.note")}
            <input className="in sw-in" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} data-testid="count-note" />
          </label>
        )}
        {count.closeNote !== null && <span className="dim">{count.closeNote}</span>}
      </div>
      <div className="df">
        {count.status === "submitted" && picked.length > 0 && <SubmitButton plain className="sw-pri" onClick={ask} data-testid="count-ask-btn">{t("stores.counts.ask", { count: picked.length })}</SubmitButton>}
        {granted.length > 0 && <SubmitButton plain className="sw-pri" onClick={book} data-testid="count-book">{t("stores.counts.book")}</SubmitButton>}
        {count.status === "submitted" && <SubmitButton plain className="sw-btn" disabled={note.trim() === ""} onClick={close} data-testid="count-close">{t("stores.counts.close")}</SubmitButton>}
        {count.status === "counting" && <SubmitButton plain className="sw-btn" disabled={note.trim().length < 3} onClick={cancel} data-testid="count-cancel">{t("stores.counts.cancel")}</SubmitButton>}
      </div>
    </aside>
  );
}
