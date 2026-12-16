import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { myTopUps, notNowTopUp, returnSlowStock, sendTopUp } from "../lib/planner-api";
import {
  addToOpenTicket, getShelf, myShelves, openTicketFor, raiseTicket, reorderDraft, requestItem, saveReorder, searchItems, storesErrorCode,
} from "../lib/stores-api";
import type { TicketPriority } from "../lib/stores-api";
import type { WireShelfItem, WireSlowStockCard, WireStoresShelf, WireTopUpProposal, WireTopUpSection } from "@hmis/contracts";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresFind } from "../components/stores/stores-guide";
import { requestLabel } from "../lib/stores-request";
import { Qty, ReqNo, WARD_ROOT, WARD_STYLE, WardHead, WardLoading, WardRefused, shelfLine, unitWord, wardLang } from "./stores-ward-kit";
import type { ShelfNotice } from "./stores-ward-kit";

/**
 * #1154 phase 2, slice R6 — ASK FOR STOCK (`/stores/topup`, and My shelf's big button): per shelf, what to ask for as a
 * CHECKLIST — each line ticked, its name, what is on hand and the usual stock, the quantity (editable, with its unit) and
 * why that number in one line — then Send. "Add another item" searches the Stores items (a name not in the list goes to
 * the store as a new-item request).
 *
 * WHERE THE LINES COME FROM (as built, nothing new on the server): the planner's top-up draft for the shelf when it has one
 * (S7 #1117: the why is the forecast's own sentence, the budget a word, "Not now" asks a reason); otherwise the shelf's
 * reorder draft (S1 #1111: below the usual stock, filled up to it).
 *
 * HOW IT IS SENT (DECIDED, R6): the planner's draft exactly as drawn (every line ticked, quantities may change, nothing
 * added, Routine) goes as the planner's Send (`sendTopUp`, so its learning sees the edits); anything else — a line
 * unticked, an item added, Urgent or Emergency — goes as the shelf's own request (`raiseTicket`, as the old Reorder did),
 * and the planner's draft stays open until the night withdraws it once the stock is on hand. A request still waiting for
 * the HOD is offered first ("Add to it"), as before. Spec #1117 D14 (locked) reads the planner path: rows keep one line
 * inline, the primary reads "Send", "Sent" after.
 */
type Line = {
  itemId: string; name: string; uom: string; onHand: number | null; usual: number | null; qty: number; why: string;
  word: { text: string; tone: "gd" | "rd" | "" } | null; onWay: number; source: "planner" | "reorder" | "added";
};
type Said = { text: string; ok: boolean; ticket?: { id: string; indentNo: string } } | null;

export const StoresTopUp = withStoresDock(function StoresTopUp(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const planner = useQuery({ queryKey: ["stores", "planner", "topup"], queryFn: myTopUps, retry: false });
  const shelves = useQuery({ queryKey: ["stores", "my-shelves"], queryFn: myShelves, retry: false });
  const lang = wardLang(i18n.language);
  const root = (body: React.ReactNode, busy = false): React.ReactElement => (
    <div data-testid="stores-topup" className={WARD_ROOT} data-lang={lang} style={WARD_STYLE} aria-busy={busy ? "true" : undefined}>
      <WardHead screen="topup" title={t("stores.planner.title")} sub={t("stores.ward.ask.sub")} tour="ask-title" />
      {body}
    </div>
  );
  if (planner.isPending || (shelves.isPending && !planner.isError)) return root(<WardLoading />, true);
  if (planner.isError && shelves.isError) return root(<><StoresFind /><p role="alert" className="swd-said no" style={{ margin: 0 }}>{t("stores.planner.failed")}</p></>);

  const proposals: WireTopUpProposal[] = planner.data ?? [];
  const planned = new Set(proposals.flatMap((p) => p.sections.map((s) => s.shelfId)));
  // Shelves the person works with no planner draft: their own ask (the reorder draft), after the planner's departments.
  const others: WireStoresShelf[] = (shelves.data?.shelves ?? []).filter((s) => !planned.has(s.id));
  if (proposals.length === 0 && others.length === 0) {
    return root(<><StoresFind /><StoresEmpty text={t("stores.planner.empty")} hint={t("stores.planner.emptyHint")}
      action={<Link to="/stores" className="gd-empty-act">{t("nav.storesMyShelf")}</Link>} /></>);
  }
  return root(
    <>
      {proposals.map((p) => (
        <section key={p.departmentId} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h2 className="swd-sec-title">{p.departmentName}</h2>
          <RunOut p={p} />
          {p.sections.map((s) => <AskForStock key={s.draftId} shelfId={s.shelfId} label={s.shelfName} section={s} />)}
          {p.slow.map((s) => <Slow key={s.draftId} s={s} />)}
        </section>
      ))}
      {others.map((s) => <AskForStock key={s.id} shelfId={s.id} label={shelfLine(s)} section={null} />)}
    </>,
  );
});

/** The Now card's words at the top of a department: "3 run out in 2 days" (spec #1117 D14, locked). */
function RunOut({ p }: { p: WireTopUpProposal }): React.ReactElement | null {
  const { t } = useTranslation();
  if (p.runOut.count === 0) return null;
  const text = p.runOut.urgent ? t("stores.planner.today")
    : p.runOut.days <= 1 ? t("stores.planner.runOutDay", { count: p.runOut.count }) : t("stores.planner.runOut", { count: p.runOut.count, days: p.runOut.days });
  return <p data-testid="topup-runout" className="swd-note" style={{ margin: 0, fontWeight: 600 }}>{text}</p>;
}

/**
 * One shelf's ask. `section` is the planner's draft for the shelf (null: none, so the shelf's reorder draft; undefined: look
 * it up — My shelf's button). `items` (the shelf's rows) give the usual stock and units; read here when not given.
 */
export function AskForStock({ shelfId, label, section, items, add = null, onSent, onBack }: {
  shelfId: string; label: string; section?: WireTopUpSection | null; items?: WireShelfItem[]; add?: WireShelfItem | null;
  onSent?: (n: ShelfNotice) => void; onBack?: () => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const hi = i18n.language.startsWith("hi") ? 1 : 0;
  const plannerQ = useQuery({ queryKey: ["stores", "planner", "topup"], queryFn: myTopUps, retry: false, enabled: section === undefined });
  const sec: WireTopUpSection | null | undefined = section !== undefined ? section
    : plannerQ.isPending ? undefined : (plannerQ.data ?? []).flatMap((p) => p.sections).find((s) => s.shelfId === shelfId) ?? null;
  const shelfQ = useQuery({ queryKey: ["stores", "shelf", shelfId], queryFn: () => getShelf(shelfId), retry: false, enabled: items === undefined });
  const byId = useMemo(() => new Map((items ?? shelfQ.data?.items ?? []).map((r) => [r.itemId, r])), [items, shelfQ.data]);
  const draft = useQuery({ queryKey: ["stores", "reorder", shelfId], queryFn: () => reorderDraft(shelfId), retry: false, enabled: sec === null });
  const open = useQuery({ queryKey: ["stores", "open-ticket", shelfId], queryFn: () => openTicketFor(shelfId), retry: false, enabled: sec === null });
  const openTicket = sec === null ? (open.data?.ticket ?? null) : null;

  const [qty, setQty] = useState<Record<string, string>>({});
  const [off, setOff] = useState<Set<string>>(new Set());
  const [extra, setExtra] = useState<Line[]>(() => (add === null ? [] : [{
    itemId: add.itemId, name: add.name, uom: add.baseUom, onHand: add.trackMode === "expensed" ? null : add.onHand, usual: add.par?.maxBase ?? null,
    qty: Math.max(1, (add.par?.maxBase ?? 0) - add.onHand), why: "", word: null, onWay: 0, source: "added",
  }]));
  const [q, setQ] = useState("");
  const [priority, setPriority] = useState<TicketPriority>("routine");
  const [reason, setReason] = useState("");
  const [said, setSaid] = useState<Said>(null);
  const [done, setDone] = useState(false);
  const [refused, setRefused] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const found = useQuery({ queryKey: ["stores", "search", q.trim()], queryFn: () => searchItems(q), enabled: q.trim().length >= 2 });

  const base: Line[] = sec === undefined ? [] : sec !== null
    ? sec.lines.map((l) => ({
      itemId: l.itemId, name: l.name, uom: byId.get(l.itemId)?.baseUom ?? "", onHand: l.onHand, usual: byId.get(l.itemId)?.par?.maxBase ?? null, qty: l.qty,
      why: l.why[hi], word: { text: t(`stores.planner.word.${l.word}`), tone: l.word === "learning" ? "" : l.word === "runs_out_soon" || l.urgent ? "rd" : "gd" },
      onWay: l.onWay, source: "planner" as const,
    }))
    : (draft.data?.lines ?? []).map((l) => {
      const row = byId.get(l.itemId);
      const usual = row?.par?.maxBase ?? null;
      return {
        itemId: l.itemId, name: l.name, uom: row?.baseUom ?? l.packUom, onHand: l.onHand, usual, qty: l.proposed,
        why: usual === null ? t("stores.ward.ask.whyBelow") : t("stores.ward.ask.whyFill", { n: l.onHand, max: usual }),
        word: row !== undefined && row.status !== "ok" ? { text: t(`stores.shelf.status.${row.status}`), tone: row.status === "out" ? "rd" : "gd" } : null,
        onWay: 0, source: "reorder" as const,
      };
    });
  const lines = [...base, ...extra.filter((x) => !base.some((b) => b.itemId === x.itemId))];
  const qtyOf = (l: Line): number => { const v = qty[l.itemId]; return v === undefined ? l.qty : v === "" ? 0 : Number(v); };
  const chosen = lines.filter((l) => !off.has(l.itemId) && qtyOf(l) > 0);
  const asPlanned = sec !== null && sec !== undefined && extra.length === 0 && off.size === 0 && priority === "routine" && base.every((l) => qtyOf(l) > 0);

  const fail = (e: unknown): void => {
    const code = storesErrorCode(e);
    if (code === "not_permitted") { setRefused(true); return; }
    if (code === "reason_required") setSaid({ ok: false, text: t("stores.ticket.reasonNeeded") });
    else if (code === "item_id_required" || code === "not_stores_item" || code === "unknown_item") setSaid({ ok: false, text: t("stores.ticket.chooseFromList") });
    else if (code === "already_on_ticket") setSaid({ ok: false, text: t("stores.ticket.alreadyOn") });
    else setSaid({ ok: false, text: code === null ? t("stores.shelf.failed") : t(`stores.err.${code}`, { defaultValue: t("stores.shelf.failed") }) });
  };
  const finish = (n: { text: string; ticket?: { id: string; indentNo: string } }): void => {
    setDone(true);
    // On My shelf the ask closes, so the next one reads the planner afresh; on Ask for stock the card stays and says "Sent".
    if (onSent === undefined) { setSaid({ ok: true, ...n }); return; }
    void qc.invalidateQueries({ queryKey: ["stores", "planner", "topup"] });
    onSent(n);
  };
  const send = async (): Promise<void> => {
    if (chosen.length === 0) return;
    if (priority === "emergency" && reason.trim() === "") { setSaid({ ok: false, text: t("stores.ticket.reasonNeeded") }); return; }
    setBusy(true); setSaid(null);
    try {
      if (asPlanned && sec !== null && sec !== undefined) {
        const edits = base.filter((l) => qtyOf(l) !== l.qty).map((l) => ({ itemId: l.itemId, qty: qtyOf(l) }));
        const r = await sendTopUp(sec.draftId, edits.length === 0 ? undefined : edits);
        finish({ text: t("stores.planner.sent"), ticket: r.ticket });
      } else {
        const tk = await raiseTicket(shelfId, { lines: chosen.map((l) => ({ itemId: l.itemId, qtyBase: qtyOf(l) })), priority, emergencyReason: priority === "emergency" ? reason : null });
        finish({ text: t("stores.ticket.sent"), ticket: { id: tk.id, indentNo: tk.indentNo } });
      }
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const addToIt = async (): Promise<void> => {
    if (openTicket === null || chosen.length === 0) return;
    setBusy(true); setSaid(null);
    try {
      const r = await addToOpenTicket(openTicket.id, chosen.map((l) => ({ itemId: l.itemId, qtyBase: qtyOf(l) })));
      finish({ text: r.alreadyOn.length > 0 ? `${t("stores.ticket.added")} · ${t("stores.ticket.alreadyOn")}` : t("stores.ticket.added"), ticket: { id: openTicket.id, indentNo: openTicket.indentNo } });
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  if (refused) return <WardRefused at={{ shelfId }} testId="topup-refused" />;
  const loading = sec === undefined || (sec === null && draft.isPending);
  return (
    <div className="swd-card" data-testid={sec === null || sec === undefined ? `ask-shelf-${shelfId}` : `topup-section-${sec.draftId}`}>
      <div className="ch"><div className="main">
        <span className="who">{label}</span>
        <span className="s">{t(sec === null ? "stores.ward.ask.fromUsual" : "stores.ward.ask.fromPlanner")}</span>
      </div></div>
      <div className="cb">
        {sec?.budget !== undefined && sec.budget !== null && <p className="swd-note" style={{ margin: 0 }}>{t(sec.budget.over ? "stores.planner.over" : "stores.planner.budget80")}</p>}
        {sec?.storeShort === true && <p className="swd-note" style={{ margin: 0 }}>{t("stores.planner.storeShort")}</p>}
        {loading ? <WardLoading /> : lines.length === 0
          ? <p className="dim" style={{ margin: 0 }}>{t("stores.ward.ask.nothingBelow")}</p>
          : (
            <div className="swd-list" data-tour="ask-list">
              {lines.map((l) => (
                <AskRow key={l.itemId} l={l} ticked={!off.has(l.itemId)} qty={qty[l.itemId] ?? String(l.qty)} disabled={done}
                  onTick={(v) => setOff((s) => { const n = new Set(s); if (v) n.delete(l.itemId); else n.add(l.itemId); return n; })}
                  onQty={(v) => setQty((m) => ({ ...m, [l.itemId]: v }))}
                  onDrop={l.source === "added" ? () => setExtra((x) => x.filter((y) => y.itemId !== l.itemId)) : undefined} />
              ))}
            </div>
          )}
        {!done && (
          <div className="swd-field" style={{ position: "relative" }}>
            <span>{t("stores.ward.ask.addAnother")}</span>
            <label className="swd-search">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
              <input type="search" className="in" value={q} aria-label={t("stores.shelf.search")} placeholder={t("stores.ward.ask.addPlaceholder")} onChange={(e) => setQ(e.target.value)} />
            </label>
            {q.trim().length >= 2 && found.data !== undefined && (
              <div className="swd-list" data-testid="ask-found">
                {found.data.items.length === 0 ? (
                  <div className="swd-row" style={{ minHeight: 56 }}>
                    <span className="main"><span className="nm">{t("stores.ward.ask.notFound", { q: q.trim() })}</span></span>
                    <button type="button" className="swd-act" onClick={() => {
                      requestItem(shelfId, q.trim()).then(() => { setSaid({ ok: true, text: t("stores.shelf.requestSent") }); setQ(""); }).catch(fail);
                    }}>{t("stores.ward.ask.askToAdd")}</button>
                  </div>
                ) : found.data.items.slice(0, 8).map((it) => (
                  <button key={it.id} type="button" className="swd-row" style={{ width: "100%", textAlign: "left", minHeight: 48 }} onClick={() => {
                    const row = byId.get(it.id);
                    if (!lines.some((l) => l.itemId === it.id)) {
                      setExtra((x) => [...x, {
                        itemId: it.id, name: it.name, uom: it.baseUom, onHand: row?.onHand ?? null, usual: row?.par?.maxBase ?? null,
                        qty: Math.max(1, (row?.par?.maxBase ?? 0) - (row?.onHand ?? 0)), why: "", word: null, onWay: 0, source: "added",
                      }]);
                    }
                    setOff((s) => { const n = new Set(s); n.delete(it.id); return n; });
                    setQ("");
                  }}>
                    <span className="main"><span className="nm">{it.name}</span><span className="sub2">{it.code}</span></span>
                    <span className="swd-act" aria-hidden="true">+</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {!done && (
          <div className="swd-field">
            <span>{t("stores.ticket.priorityLabel")}</span>
            <div className="swd-seg" role="radiogroup" aria-label={t("stores.ticket.priorityLabel")}>
              {(["routine", "urgent", "emergency"] as const).map((p) => (
                <button key={p} type="button" role="radio" aria-checked={priority === p} onClick={() => setPriority(p)}>{t(`stores.ticket.priority.${p}`)}</button>
              ))}
            </div>
          </div>
        )}
        {!done && priority === "emergency" && (
          <label className="swd-field"><span>{t("stores.ticket.reason")}</span>
            <input className="in" aria-label={t("stores.ticket.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        )}
        {!done && sec !== null && sec !== undefined && !asPlanned && chosen.length > 0 && <p className="dim" style={{ margin: 0, fontSize: 13 }}>{t("stores.ward.ask.ownRequest")}</p>}
        {/* UX pass (walk finding 15): a request still waiting for its HOD is said once, plainly, with adding to it as the primary. */}
        {!done && openTicket !== null && (
          <p data-testid="reorder-open-ticket" className="swd-note" style={{ margin: 0 }}>{t("stores.ux.waitsForHod", { no: requestLabel(openTicket.indentNo, i18n.language) })}</p>
        )}
        {said !== null && (
          <p role={said.ok ? "status" : "alert"} className={said.ok ? "swd-said" : "swd-said no"} style={{ margin: 0 }}>
            <span>{said.text}</span>{said.ticket !== undefined && <> · <ReqNo id={said.ticket.id} no={said.ticket.indentNo} /></>}
          </p>
        )}
      </div>
      {!done && (
        <div className="cf">
          {openTicket !== null && (
            <button type="button" className="swd-pri" data-primary="true" disabled={busy || chosen.length === 0} onClick={() => { void addToIt(); }}>{t("stores.ux.addToIt")}</button>
          )}
          <button type="button" className={openTicket === null ? "swd-pri" : "swd-sec"} data-primary={openTicket === null ? "true" : undefined}
            disabled={busy || chosen.length === 0} onClick={() => { void send(); }}>{t("stores.planner.send")}</button>
          {sec !== null && sec !== undefined && (!asking
            ? <button type="button" className="swd-sec" disabled={busy} onClick={() => setAsking(true)}>{t("stores.planner.notNow")}</button>
            : (["stock_arrived", "use_changed", "other"] as const).map((r) => (
              <button key={r} type="button" className="swd-sec" disabled={busy} onClick={() => {
                setBusy(true);
                notNowTopUp(sec.draftId, r).then(() => { setDone(true); setSaid({ ok: true, text: t("stores.planner.notNow") }); }).catch(fail)
                  .finally(() => { setBusy(false); setAsking(false); });
              }}>{t(`stores.planner.reason.${r}`)}</button>
            )))}
          {sec === null && (
            <button type="button" className="swd-sec" disabled={busy || chosen.length === 0} onClick={() => {
              saveReorder(shelfId, chosen.map((l) => ({ itemId: l.itemId, qty: qtyOf(l) }))).then(() => setSaid({ ok: true, text: t("stores.shelf.draftSaved") })).catch(fail);
            }}>{t("stores.shelf.saveDraft")}</button>
          )}
          {onBack !== undefined && <button type="button" className="swd-sec" onClick={onBack}>{t("stores.shelf.back")}</button>}
        </div>
      )}
    </div>
  );
}

/**
 * One line of the checklist: the tick, the name (it wraps), the state word, on hand and the usual stock, why this number,
 * and the quantity with its unit. The row keeps one line inline (spec #1117 D14's locked test reads it); the name wraps.
 */
function AskRow({ l, ticked, qty, disabled, onTick, onQty, onDrop }: {
  l: Line; ticked: boolean; qty: string; disabled: boolean; onTick: (v: boolean) => void; onQty: (v: string) => void; onDrop?: () => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const n = qty === "" ? 0 : Number(qty);
  return (
    <div data-testid={`topup-line-${l.itemId}`} className="swd-row" style={{ whiteSpace: "nowrap", overflow: "hidden", alignItems: "flex-start", opacity: ticked ? 1 : 0.55 }}>
      <label className="swd-tick">
        <input type="checkbox" checked={ticked} disabled={disabled} aria-label={`${t("stores.ward.ask.include")} · ${l.name}`} onChange={(e) => onTick(e.target.checked)} />
      </label>
      <div className="main">
        <span className="nm">{l.name}</span>
        <span className="meta">
          {l.word !== null && <span className={`swd-pill ${l.word.tone}`}>{l.word.text}</span>}
          {(l.onHand !== null || l.usual !== null || l.onWay > 0) && (
            <span className="sub2">
              {l.onHand !== null && <span className="nw">{t("stores.ward.ask.have")} <Qty n={l.onHand} uom={l.uom} /></span>}
              {l.usual !== null && <>{l.onHand !== null ? " · " : ""}<span className="nw">{t("stores.ward.ask.usual", { n: l.usual })}</span></>}
              {l.onWay > 0 && <>{l.onHand !== null || l.usual !== null ? " · " : ""}<span className="nw">{t("stores.ward.ask.onWay", { n: l.onWay })}</span></>}
            </span>
          )}
        </span>
        {l.why !== "" && <span className="sub2">{l.why}</span>}
        {onDrop !== undefined && !disabled && (
          <button type="button" className="swd-link" style={{ minHeight: 32, fontSize: 13 }} onClick={onDrop}>{t("stores.ward.ask.remove")}</button>
        )}
      </div>
      <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2, flex: "none" }}>
        <input className="in swd-num" inputMode="numeric" aria-label={`${t("stores.shelf.qty")} · ${l.name}`} value={qty} disabled={disabled || !ticked}
          onChange={(e) => onQty(e.target.value.replace(/\D/g, "").slice(0, 6))} />
        <span className="dim" style={{ fontSize: 12 }}>{unitWord(n, l.uom, i18n.language)}</span>
      </span>
    </div>
  );
}

/** The planner's slow-stock card: "Not used in 90 days, return?" with Return in one tap (S7). */
function Slow({ s }: { s: WireSlowStockCard }): React.ReactElement {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div data-testid={`topup-slow-${s.draftId}`} className="swd-card">
      <div className="ch"><div className="main"><span className="who">{t("stores.planner.slow")}</span><span className="s">{s.shelfName}</span></div></div>
      <div className="cb">
        <div className="swd-list">
          {s.lines.map((l) => (
            <div key={l.itemId} className="swd-row" style={{ minHeight: 48 }}>
              <span className="main"><span className="nm">{l.name}</span></span>
              <span className="q">{String(l.onHand)}</span>
            </div>
          ))}
        </div>
        {done && <p role="status" className="swd-said" style={{ margin: 0 }}>{t("stores.planner.returned")}</p>}
      </div>
      {!done && (
        <div className="cf">
          <button type="button" className="swd-pri" disabled={busy} onClick={() => {
            setBusy(true);
            void returnSlowStock(s.draftId).then(() => setDone(true)).finally(() => setBusy(false));
          }}>{t("stores.planner.return")}</button>
          <Link to="/stores/shelf/$shelfId" params={{ shelfId: s.shelfId }} className="swd-sec">{s.shelfName}</Link>
        </div>
      )}
    </div>
  );
}
