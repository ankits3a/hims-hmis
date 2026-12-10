import { useEffect, useMemo, useState } from "react";
import { useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresFind, StoresHelp } from "../components/stores/stores-guide";
import { SubmitButton } from "../components/submit-button";
import { DmyDateInput } from "../components/dmy-date-input";
import { useAuth } from "../lib/auth";
import { postQcGrn, signQc } from "../lib/buying-api";
import { materialsErrorCode } from "../lib/materials-api";
import { storesErrorCode, storesErrorDetail } from "../lib/stores-api";
import { goodsIn, goodsItems, receiveGoods } from "../lib/stores-goods-api";
import { expiryFromLabel } from "../../../../packages/contracts/src/drug-expiry";
import type { WireGoodsGrn, WireGoodsIn, WireGoodsItem, WireGoodsOrder } from "@hmis/contracts";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-work.css";

/**
 * #1154 (spec item 6, D4; slice R3) — RECEIVE GOODS, inside Stores: the board's Receive.dc.html. A supplier's delivery
 * into the central store (or a Stores sub-store; never a pharmacy store): supplier, against order (its open lines fill
 * in), delivery note no., bill no. (optional), arrived on, into; then each line as COUNTED by the storekeeper, the rate,
 * batch and expiry for dated items, and a tick once checked for damage. Shorts are said in a sentence.
 *
 * "Receive into Central store" captures it through materials' own GRN gate (`POST /stores/goods-in`): nothing is added to
 * stock until a second person checks it and adds it (`stores.grn.qc`, the list under the form). "Save and finish
 * later" keeps the unfinished form on this computer for this person (DECIDED: nothing half-counted goes on the books).
 *
 * #1166 ("Fill from the bill": a photo of the bill or the supplier's sheet) sits between the heading and the form; it
 * fills the same draft lines this screen counts. Not built here.
 */

type Line = {
  key: string; itemId: string; name: string; code: string; baseUom: string; dated: boolean;
  /** Still to come on the order, in base units; null for a line not on an order. */
  ordered: number | null;
  counted: string; rate: string; lastCostPaise: number | null;
  batch: string; expiry: string; checked: boolean;
  /** #1061's 2 % rule: a reason when the rate is more than 2 % above the last purchase or the contract. */
  reason: string; reasonAsked: boolean;
};
type Draft = { savedAt: string; storeId: string; vendorId: string; poId: string; challanNo: string; invoiceNo: string; arrivedOn: string; lines: Line[] };

const REASONS = ["mrp_revised", "scheme_changed", "urgent_buy", "other"] as const;
const draftKey = (userId: string): string => `hmis.stores.goodsIn.draft.${userId}`;
const todayIst = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const rupees = (paise: number): string => (paise / 100).toFixed(2);
const toPaise = (text: string): number | null => {
  const n = Number(text.trim());
  return text.trim() === "" || !Number.isFinite(n) || n < 0 ? null : Math.round(n * 100);
};
const countOf = (text: string): number | null => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : null);
/** How far a rate sits from the last purchase, in whole per cent (null when there is none to compare). */
const riseOf = (l: Line): number | null => {
  const p = toPaise(l.rate);
  if (p === null || l.lastCostPaise === null || l.lastCostPaise === 0) return null;
  return Math.round(((p - l.lastCostPaise) / l.lastCostPaise) * 100);
};
const needsReason = (l: Line): boolean => l.reasonAsked || (riseOf(l) ?? 0) > 2;
let keySeq = 0;
const lineKey = (): string => `l${String(++keySeq)}`;

function readDraft(userId: string | null): Draft | null {
  if (userId === null) return null;
  try { const raw = window.localStorage.getItem(draftKey(userId)); return raw === null ? null : JSON.parse(raw) as Draft; } catch { return null; }
}
function writeDraft(userId: string, d: Draft | null): void {
  try { if (d === null) window.localStorage.removeItem(draftKey(userId)); else window.localStorage.setItem(draftKey(userId), JSON.stringify(d)); } catch { /* storage off: the form stays as it is */ }
}

export const StoresGoodsIn = withStoresDock(function StoresGoodsIn(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "goods-in"], queryFn: goodsIn, retry: false });
  return (
    <div className="pp sw" data-lang={i18n.language.startsWith("hi") ? "hi" : "en"} data-testid="stores-goods-in">
      <div className="sw-body">
        <main className="sw-main" style={{ gap: 16 }}>
          {q.isError ? (
            <><div className="sw-head"><h1>{t("stores.goodsIn.title")}</h1><span className="grow" /><div style={{ flex: "0 1 360px", minWidth: 0 }}><StoresFind /></div></div>
              <div className="sw-card sw-empty" role="alert">{t(storesErrorCode(q.error) === "not_permitted" ? "stores.goodsIn.notYours" : "stores.err.loadFailed")}</div></>
          ) : q.data === undefined ? (
            <><div className="sw-head"><h1>{t("stores.goodsIn.title")}</h1><span className="grow" /><div style={{ flex: "0 1 360px", minWidth: 0 }}><StoresFind /></div></div><div className="sw-card sw-empty">{t("stores.requests.loading")}</div></>
          ) : <GoodsIn view={q.data} />}
        </main>
      </div>
    </div>
  );
});

function GoodsIn({ view }: { view: WireGoodsIn }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const me = useAuth().actor?.id ?? null;
  const saved = useMemo(() => readDraft(me), [me]);
  const [storeId, setStoreId] = useState(saved?.storeId ?? view.places[0]?.id ?? "");
  const [vendorId, setVendorId] = useState(saved?.vendorId ?? "");
  const [poId, setPoId] = useState(saved?.poId ?? "");
  const [challanNo, setChallanNo] = useState(saved?.challanNo ?? "");
  const [invoiceNo, setInvoiceNo] = useState(saved?.invoiceNo ?? "");
  const [arrivedOn, setArrivedOn] = useState(saved?.arrivedOn ?? todayIst());
  const [lines, setLines] = useState<Line[]>(saved?.lines ?? []);
  const [resumed, setResumed] = useState(saved?.savedAt ?? null);
  const [rail, setRail] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (rail === null) return; const h = window.setTimeout(() => setRail(null), 6000); return () => window.clearTimeout(h); }, [rail]);

  const place = view.places.find((p) => p.id === storeId) ?? view.places[0];
  const orders = view.orders.filter((o) => o.storeId === storeId && (vendorId === "" || o.vendorId === vendorId));
  const order = view.orders.find((o) => o.id === poId) ?? null;
  const patch = (key: string, p: Partial<Line>): void => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));

  const fillFrom = (o: WireGoodsOrder): void => {
    setPoId(o.id);
    setVendorId(o.vendorId);
    setLines(o.lines.map((l) => ({
      key: lineKey(), itemId: l.itemId, name: l.itemName, code: l.itemCode, baseUom: l.baseUom, dated: l.dated, ordered: l.orderedBase,
      counted: "", rate: rupees(l.unitCostPaise), lastCostPaise: l.lastCostPaise, batch: "", expiry: "", checked: false, reason: "", reasonAsked: false,
    })));
  };
  // #1154 R5: arriving from Today's "Goods arriving" row (`?po=`), the order is filled in — once, and never over a
  // saved draft of another delivery.
  const linkedPo = (useSearch({ strict: false }) as { po?: string }).po;
  useEffect(() => {
    const o = linkedPo === undefined ? undefined : view.orders.find((x) => x.id === linkedPo);
    if (o === undefined || (saved !== null && saved.poId !== "" && saved.poId !== o.id)) return;
    if (saved?.poId === o.id) return;
    setStoreId(o.storeId);
    fillFrom(o);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedPo]);
  const addItem = (it: WireGoodsItem): void => setLines((ls) => ls.some((l) => l.itemId === it.id) ? ls : [...ls, {
    key: lineKey(), itemId: it.id, name: it.name, code: it.code, baseUom: it.baseUom, dated: it.dated, ordered: null,
    counted: "", rate: it.lastCostPaise === null ? "" : rupees(it.lastCostPaise), lastCostPaise: it.lastCostPaise,
    batch: "", expiry: "", checked: false, reason: "", reasonAsked: false,
  }]);

  // What stops "Receive": each a sentence, so the button never fails silently.
  const coming = lines.filter((l) => (countOf(l.counted) ?? 0) > 0);
  const blockers: string[] = [];
  if (vendorId === "") blockers.push(t("stores.goodsIn.need.supplier"));
  if (challanNo.trim() === "") blockers.push(t("stores.goodsIn.need.note"));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(arrivedOn)) blockers.push(t("stores.goodsIn.need.date"));
  if (lines.some((l) => countOf(l.counted) === null)) blockers.push(t("stores.goodsIn.need.count"));
  else if (coming.length === 0) blockers.push(t("stores.goodsIn.need.something"));
  if (coming.some((l) => !l.checked)) blockers.push(t("stores.goodsIn.need.checked"));
  if (coming.some((l) => toPaise(l.rate) === null)) blockers.push(t("stores.goodsIn.need.rate"));
  if (coming.some((l) => l.dated && (l.batch.trim() === "" || expiryFromLabel(l.expiry) === null))) blockers.push(t("stores.goodsIn.need.dated"));
  if (coming.some((l) => needsReason(l) && l.reason === "")) blockers.push(t("stores.goodsIn.need.reason"));

  // Shorts and price rises, said in a sentence each.
  const notes: string[] = [];
  for (const l of lines) {
    const c = countOf(l.counted);
    if (c !== null && l.ordered !== null && c < l.ordered) notes.push(t(c === 0 ? "stores.goodsIn.note.none" : "stores.goodsIn.note.short", { item: l.name, ordered: l.ordered, counted: c, short: l.ordered - c }));
    if (c !== null && l.ordered !== null && c > l.ordered) notes.push(t("stores.goodsIn.note.over", { item: l.name, ordered: l.ordered, counted: c }));
    const rise = riseOf(l);
    if (c !== null && c > 0 && needsReason(l)) notes.push(t("stores.goodsIn.note.rate", { item: l.name, pct: rise ?? 0 }));
  }

  const saveLater = (): void => {
    if (me === null) return;
    const at = new Date().toISOString();
    writeDraft(me, { savedAt: at, storeId, vendorId, poId, challanNo, invoiceNo, arrivedOn, lines });
    setResumed(at);
    setRail({ ok: true, text: t("stores.goodsIn.savedLater") });
  };
  const startAgain = (): void => {
    if (me !== null) writeDraft(me, null);
    setVendorId(""); setPoId(""); setChallanNo(""); setInvoiceNo(""); setArrivedOn(todayIst()); setLines([]); setResumed(null);
  };

  const receive = async (): Promise<void> => {
    try {
      const r = await receiveGoods({
        storeId, vendorId, purchaseOrderId: poId === "" ? null : poId, challanNo: challanNo.trim(), challanDate: arrivedOn,
        invoiceNo: invoiceNo.trim() === "" ? null : invoiceNo.trim(),
        lines: coming.map((l) => ({
          itemId: l.itemId, uom: l.baseUom, qtyInUom: countOf(l.counted)!, unitCostPaise: toPaise(l.rate)!,
          batchNo: l.dated ? l.batch.trim() : (l.batch.trim() === "" ? null : l.batch.trim()),
          expiryDate: l.dated ? expiryFromLabel(l.expiry) : null,
          priceReason: l.reason === "" ? null : { code: l.reason, text: null },
        })),
      });
      startAgain();
      setRail({ ok: true, text: t("stores.goodsIn.received", { no: r.grnNo }) });
      await qc.invalidateQueries({ queryKey: ["stores", "goods-in"] });
    } catch (e) {
      const code = storesErrorCode(e) ?? materialsErrorCode(e);
      if (code === "price_reason_required") {
        // The server's own 2 % check (last purchase or the contract): ask for a reason on exactly those lines.
        const asked = ((storesErrorDetail(e)?.lines ?? []) as { index: number }[]).map((x) => coming[x.index]?.key).filter((k): k is string => k !== undefined);
        setLines((ls) => ls.map((l) => (asked.includes(l.key) ? { ...l, reasonAsked: true } : l)));
      }
      setRail({ ok: false, text: t(code !== null && i18n.exists(`stores.goodsIn.err.${code}`) ? `stores.goodsIn.err.${code}` : "stores.goodsIn.err.other") });
    }
  };

  return (
    <>
      <div className="sw-head" style={{ alignItems: "center", gap: 12 }}>
        <h1>{t("stores.goodsIn.title")}</h1>
        <span className="dim" style={{ fontFamily: "inherit" }}>{t("stores.goodsIn.into", { place: place?.name ?? "" })}</span>
        <span className="grow" />
        <div style={{ flex: "0 1 360px", minWidth: 0 }}><StoresFind /></div>
        <StoresHelp screen="goods" />
      </div>
      {resumed !== null && (
        <div className="sw-card" style={{ padding: "10px 16px", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }} data-testid="goods-resumed">
          <span className="dim">{t("stores.goodsIn.resumed", { at: new Date(resumed).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) })}</span>
          <button type="button" className="sw-btn" onClick={startAgain}>{t("stores.goodsIn.startAgain")}</button>
        </div>
      )}
      {/* #1166 — "Fill from the bill" (photo of the bill or the supplier's sheet) goes here. */}

      {view.may.capture && (
        <>
          <section className="sw-card sw-form" aria-label={t("stores.goodsIn.title")}>
            <label className="span2">{t("stores.goodsIn.supplier")}
              <select className="key" value={vendorId} data-testid="goods-supplier" onChange={(e) => { setVendorId(e.target.value); if (order !== null && order.vendorId !== e.target.value) setPoId(""); }}>
                <option value="">{t("stores.goodsIn.pickSupplier")}</option>
                {view.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <label className="span2">
              <span>{t("stores.goodsIn.againstOrder")} {order !== null && <span className="filled">{t("stores.goodsIn.filledIn")}</span>}</span>
              <select value={poId} data-testid="goods-order" onChange={(e) => {
                const o = view.orders.find((x) => x.id === e.target.value);
                if (o === undefined) { setPoId(""); return; }
                fillFrom(o);
              }}>
                <option value="">{orders.length === 0 ? t("stores.goodsIn.noOrder") : t("stores.goodsIn.withoutOrder")}</option>
                {orders.map((o) => <option key={o.id} value={o.id}>{t("stores.goodsIn.orderOption", { no: o.poNo.slice(-4), n: o.lines.length, vendor: o.vendorName })}</option>)}
              </select>
            </label>
            <label>{t("stores.goodsIn.noteNo")}
              <input className="in mo" value={challanNo} onChange={(e) => setChallanNo(e.target.value)} data-testid="goods-note" maxLength={64} />
            </label>
            <label><span>{t("stores.goodsIn.billNo")} <span className="opt">{t("stores.goodsIn.optional")}</span></span>
              <input className="in mo" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} data-testid="goods-bill" maxLength={64} />
            </label>
            <label>{t("stores.goodsIn.arrivedOn")}
              <DmyDateInput className="in mo" value={arrivedOn} onChange={setArrivedOn} data-testid="goods-date" />
            </label>
            <label>{t("stores.goodsIn.intoLabel")}
              {view.places.length > 1 ? (
                <select value={storeId} data-testid="goods-into" onChange={(e) => { setStoreId(e.target.value); setPoId(""); }}>
                  {view.places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              ) : <input className="in" value={place?.name ?? ""} readOnly data-testid="goods-into" />}
            </label>
          </section>

          <section className="sw-card" aria-label={t("stores.goodsIn.linesLabel")} data-testid="goods-lines" data-tour="goods-lines">
            <div className="sw-grid h">
              <span>{t("stores.goodsIn.col.item")}</span><span>{t("stores.goodsIn.col.ordered")}</span><span>{t("stores.goodsIn.col.counted")}</span>
              <span>{t("stores.goodsIn.col.rate")}</span><span>{t("stores.goodsIn.col.expiry")}</span><span>{t("stores.goodsIn.col.checked")}</span>
            </div>
            {lines.map((l) => <LineRow key={l.key} l={l} onPatch={(p) => patch(l.key, p)} onDrop={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />)}
            <AddItem onAdd={addItem} />
            {notes.length > 0 && <div className="sw-shorts" data-testid="goods-notes">{notes.map((n, i) => <span key={i}>{n}</span>)}</div>}
          </section>

          <div className="sw-actions">
            <SubmitButton plain className="sw-pri" disabled={blockers.length > 0} onClick={receive} data-testid="goods-receive">
              {t("stores.goodsIn.receive", { place: place?.name ?? "" })}
            </SubmitButton>
            <button type="button" className="sw-btn" onClick={saveLater} data-testid="goods-later" disabled={lines.length === 0 && vendorId === ""}>{t("stores.goodsIn.later")}</button>
            <span className="dim" style={{ fontSize: 13 }}>{blockers[0] ?? t("stores.goodsIn.secondPerson")}</span>
          </div>
        </>
      )}

      <Deliveries view={view} me={me} onDone={(text, ok) => setRail({ ok, text })} />
      {rail !== null && <div className={`sw-rail ${rail.ok ? "ok" : "no"}`} role={rail.ok ? "status" : "alert"} data-testid="goods-rail">{rail.text}</div>}
    </>
  );
}

function LineRow({ l, onPatch, onDrop }: { l: Line; onPatch: (p: Partial<Line>) => void; onDrop: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const c = countOf(l.counted);
  const off = c !== null && l.ordered !== null && c !== l.ordered;
  const rise = riseOf(l);
  return (
    <div className="sw-grid" data-testid={`goods-line-${l.itemId}`}>
      <span className="it">
        <span className="nm">{l.name}</span>
        <span className="u">{t("stores.goodsIn.unit", { unit: l.baseUom })}{l.ordered === null ? <> · <button type="button" className="dim" style={{ textDecoration: "underline", fontSize: 12 }} onClick={onDrop}>{t("stores.goodsIn.remove")}</button></> : null}</span>
      </span>
      <span className="cell-l"><span className="lbl">{t("stores.goodsIn.col.ordered")}</span><span className="mo">{l.ordered ?? "—"}</span></span>
      <span className="cell-l"><span className="lbl">{t("stores.goodsIn.col.counted")}</span>
        <input inputMode="numeric" value={l.counted} placeholder={t("stores.goodsIn.typeCount")} aria-label={t("stores.goodsIn.countedFor", { item: l.name })}
          className={`in${off ? " off" : l.counted === "" ? " todo" : ""}`} onChange={(e) => onPatch({ counted: e.target.value.replace(/[^\d]/g, "") })} data-testid="goods-counted" />
      </span>
      <span className="cell-l"><span className="lbl">{t("stores.goodsIn.col.rate")}</span>
        <span className="rate">
          <input className="in" inputMode="decimal" value={l.rate} aria-label={t("stores.goodsIn.rateFor", { item: l.name })} onChange={(e) => onPatch({ rate: e.target.value })} data-testid="goods-rate" />
          <span className={`note${(rise ?? 0) > 2 ? " up" : ""}`}>{rise === null ? t("stores.goodsIn.rateFirst") : rise === 0 ? t("stores.goodsIn.rateSame") : rise > 0 ? t("stores.goodsIn.rateUp", { pct: rise }) : t("stores.goodsIn.rateDown", { pct: -rise })}</span>
          {needsReason(l) && (
            <select value={l.reason} onChange={(e) => onPatch({ reason: e.target.value })} aria-label={t("stores.goodsIn.reasonFor", { item: l.name })} data-testid="goods-reason">
              <option value="">{t("stores.goodsIn.reason")}</option>
              {REASONS.map((r) => <option key={r} value={r}>{t(`stores.goodsIn.reasons.${r}`)}</option>)}
            </select>
          )}
        </span>
      </span>
      <span className="cell-l"><span className="lbl">{t("stores.goodsIn.col.expiry")}</span>
        {l.dated ? (
          <span className="exp">
            <input className="in" value={l.expiry} placeholder="MM-YYYY" aria-label={t("stores.goodsIn.expiryFor", { item: l.name })} onChange={(e) => onPatch({ expiry: e.target.value })} data-testid="goods-expiry" />
            <input className="in" value={l.batch} placeholder={t("stores.goodsIn.batch")} aria-label={t("stores.goodsIn.batchFor", { item: l.name })} onChange={(e) => onPatch({ batch: e.target.value })} data-testid="goods-batch" />
          </span>
        ) : <span className="nd">{t("stores.goodsIn.notDated")}</span>}
      </span>
      <span className="cell-l"><span className="lbl">{t("stores.goodsIn.col.checked")}</span>
        <button type="button" role="checkbox" aria-checked={l.checked} className="sw-check" onClick={() => onPatch({ checked: !l.checked })} data-testid="goods-check">
          {l.checked ? `✓ ${t("stores.goodsIn.checked")}` : t("stores.goodsIn.tick")}
        </button>
      </span>
    </div>
  );
}

/** "+ Add an item": a Stores item that came without an order (or more than the order named). */
function AddItem({ onAdd }: { onAdd: (it: WireGoodsItem) => void }): React.ReactElement {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const term = q.trim();
  const found = useQuery({ queryKey: ["stores", "goods-in", "items", term], queryFn: () => goodsItems(term), enabled: term.length >= 2, retry: false });
  const items = term.length >= 2 ? (found.data?.items ?? []) : [];
  return (
    <div className="sw-add">
      <input className="in sw-in" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("stores.goodsIn.addItem")} aria-label={t("stores.goodsIn.addItem")} data-testid="goods-add" />
      {items.length > 0 && (
        <div className="sw-menu" role="listbox">
          {items.map((it) => (
            <button key={it.id} type="button" role="option" aria-selected={false} onClick={() => { onAdd(it); setQ(""); }}>
              <span>{it.name}</span><span className="mo dim" style={{ fontSize: 12 }}>{it.code}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The week's deliveries into Stores places; the second person checks and adds each to stock here. */
function Deliveries({ view, me, onDone }: { view: WireGoodsIn; me: string | null; onDone: (text: string, ok: boolean) => void }): React.ReactElement | null {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  if (view.grns.length === 0) return null;
  const word = (g: WireGoodsGrn): { key: string; pill: string } => {
    if (g.status === "posted") return { key: "inStock", pill: "on" };
    if (g.status === "gate_qc") return { key: "toCheck", pill: "gd" };
    if (g.status === "accepted" || g.status === "partially_accepted") return { key: "toAdd", pill: "gd" };
    if (g.status === "rejected") return { key: "refused", pill: "rd" };
    return { key: "cancelled", pill: "" };
  };
  const act = (fn: () => Promise<unknown>, done: string) => async (): Promise<void> => {
    try { await fn(); onDone(done, true); await qc.invalidateQueries({ queryKey: ["stores", "goods-in"] }); } catch (e) {
      const code = storesErrorCode(e) ?? materialsErrorCode(e);
      onDone(t(code !== null && i18n.exists(`stores.goodsIn.err.${code}`) ? `stores.goodsIn.err.${code}` : "stores.goodsIn.err.other"), false);
    }
  };
  return (
    <section className="sw-list" aria-label={t("stores.goodsIn.week")} data-testid="goods-week">
      <div className="sw-foot" style={{ borderBottom: "1px solid var(--line)" }}>{t("stores.goodsIn.week")}</div>
      {view.grns.map((g) => {
        const w = word(g);
        const own = view.twoPerson && me !== null && g.capturedBy.id === me;
        return (
          <div key={g.id} className="sw-row plain" style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }} data-testid={`grn-${g.id}`}>
            <span className="who">
              <span className="w">{`${g.vendorName} · ${g.challanNo}`}</span>
              <span className="i">{[g.grnNo, g.storeName, t("stores.goodsIn.lines", { count: g.lines.length }), t("stores.goodsIn.by", { name: g.capturedBy.name })].join(" · ")}</span>
            </span>
            <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
              <span className={`sw-pill ${w.pill}`}>{t(`stores.goodsIn.state.${w.key}`)}</span>
              {view.may.sign && g.status === "gate_qc" && (own
                ? <span className="dim" style={{ fontSize: 12 }}>{t("stores.goodsIn.notYourOwn")}</span>
                : <SubmitButton plain className="sw-btn" onClick={act(() => signQc(g.id), t("stores.goodsIn.checkedDone", { no: g.grnNo }))} data-testid={`grn-check-${g.id}`}>{t("stores.goodsIn.check")}</SubmitButton>)}
              {view.may.sign && (g.status === "accepted" || g.status === "partially_accepted") && (
                <SubmitButton plain className="sw-btn" onClick={act(() => postQcGrn(g.id), t("stores.goodsIn.addedDone", { no: g.grnNo }))} data-testid={`grn-add-${g.id}`}>{t("stores.goodsIn.addToStock")}</SubmitButton>
              )}
            </span>
          </div>
        );
      })}
    </section>
  );
}
