import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresHelp } from "../components/stores/stores-guide";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { assetLookup } from "../lib/assets-api";
import { printDocumentHere, readPrintSetting } from "../lib/browser-print";
import { dateLocale } from "../lib/date-locale";
import {
  acceptReturn, claimTicket, confirmLateScan, issueTicket, lateScans, receiveReturn, returnsToReceive, storesErrorCode, ticketsComingBack, ticketsToPick,
} from "../lib/stores-api";
import { pickList } from "../lib/stores-floor-api";
import { issueSlip, requestBoard } from "../lib/stores-goods-api";
import { mayToday } from "../lib/stores-links";
import { requestLabel } from "../lib/stores-request";
import { ScanOrType } from "./stores-assets";
import { hhmm, useAge } from "./stores-courier";
import {
  PICK_CHIPS, PICK_PILL, inPickChip, isPacked, issueLines, last4, lineNote, minutesSince, pickOrder, pickStateOf, sendCap, sendSentences, sortToPick, wantOf,
} from "./stores-floor-model";
import { itemsSummary } from "./stores-requests-model";
import type { PickChip, PickState } from "./stores-floor-model";
import type { TFunction } from "i18next";
import type { WireLateScan, WirePickList, WireRequestRow, WireTicket } from "@hmis/contracts";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-work.css";
import "./stores-floor.css";

/**
 * #1154 (phase 2, slice R7) — TO PICK, the board's Pick.dc.html: search first (request no., ward or item), chips with
 * live counts (To pick · Urgent · I am picking · Packed, waiting for porter · Night store), one row per request
 * (Request 0019 and its priority word, the ward, the items, its age, a state pill), oldest and urgent first. A row opens
 * the pick drawer: the pick list by item code with the oldest batch named (FEFO, the order the issue takes them), asked
 * against send (a box capped at what the store holds; a short is one sentence), and the acts — Start picking (the claim),
 * Issue (the slip prints by itself), Hand to porter (the request's code on this screen for the porter's scan), Stop
 * picking. Below the list, what is coming back and the late scans, one tap each (the "To take back" Now card lands here).
 *
 * Every act is the S2a/S2b intent it was (`claim`, `issue`, `accept-return`, `returns/:id/receive`, `late-scans/:id/confirm`);
 * the server still asks every grant. The drawer's stock is the store floor's read (`GET tickets/:id/pick`).
 */
type Notice = { text: string; ok: boolean } | null;

export const StoresPick = withStoresDock(function StoresPick(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const { can, actor } = useAuth();
  const me = actor?.id ?? null;
  const focus = (useSearch({ strict: false }) as { ticket?: string }).ticket;
  const age = useAge();
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<PickChip>("toPick");
  const [open, setOpen] = useState<string | null>(focus ?? null);
  // Picked here this session: a claim the list has not caught up with, and an issue (the drawer stays on it, packed).
  const [mine, setMine] = useState<ReadonlySet<string>>(new Set());
  const [issued, setIssued] = useState<Record<string, WireTicket>>({});
  const [note, setNote] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  // A Now card or the Requests drawer's "Start picking" names a request (`?ticket=`): its drawer opens.
  useEffect(() => { if (focus !== undefined) setOpen(focus); }, [focus]);
  const q = useQuery({ queryKey: ["stores", "to-pick"], queryFn: ticketsToPick, retry: false, refetchInterval: 30_000 });
  const mayBoard = can("stores.tower.read");
  const board = useQuery({ queryKey: ["stores", "request-board"], queryFn: requestBoard, retry: false, enabled: mayBoard, refetchInterval: 30_000 });

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLElement && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT");
      if (e.key === "/" && !typing) { e.preventDefault(); search.current?.focus(); }
      if (e.key === "Escape") { if (open !== null) setOpen(null); else setQuery(""); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const tickets = useMemo(() => sortToPick(q.data?.tickets ?? []), [q.data]);
  const packed = useMemo(() => (board.data?.rows ?? []).filter(isPacked), [board.data]);
  const match = (tk: WireTicket): boolean => {
    const s = query.trim().toLowerCase().replace(/^(request|अनुरोध)\s+/, "");
    if (s === "") return true;
    return [tk.indentNo, tk.department.name, tk.shelf.name, ...tk.lines.map((l) => `${l.itemName} ${l.itemCode}`)].join(" \u0001 ").toLowerCase().includes(s);
  };
  const found = tickets.filter(match);
  const foundPacked = packed.filter((r) => match(r.ticket));
  const count = (c: PickChip): number => (c === "packed" ? foundPacked.length : found.filter((tk) => inPickChip(tk, c, me, mine)).length);
  const shownTickets = chip === "packed" ? [] : found.filter((tk) => inPickChip(tk, chip, me, mine));
  const shown = chip === "packed" ? foundPacked.length : shownTickets.length;
  const total = chip === "packed" ? packed.length : tickets.length;
  const openTicket = open === null ? null
    : (issued[open] ?? tickets.find((tk) => tk.id === open) ?? packed.find((r) => r.ticket.id === open)?.ticket ?? null);

  return (
    <div className="pp sw flrw" data-lang={i18n.language.startsWith("hi") ? "hi" : "en"} data-testid="stores-pick">
      <div className="sw-body">
        <main className="sw-main">
          <div className="sw-head">
            <h1>{t("stores.ticket.toPickTitle")}</h1>
            <span className="sub">{t("stores.floor.pick.sub")}</span>
            <span className="grow" />
            <StoresHelp screen="pick" />
          </div>
          <label className="sw-search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5c6f66" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <input ref={search} className="in" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("stores.floor.pick.search")}
              aria-label={t("stores.floor.pick.search")} data-testid="pick-search" />
            <span className="kb" aria-hidden="true">/</span>
          </label>
          <div className="sw-chips" role="group" aria-label={t("stores.floor.pick.chipsLabel")}>
            {PICK_CHIPS.map((c) => {
              if (c === "packed" && !mayBoard) return null;
              const n = count(c);
              return (
                <button key={c} type="button" data-testid={`pick-chip-${c}`} data-tour={c === "packed" ? "pick-chip-packed" : undefined} aria-pressed={chip === c}
                  className={`sw-chip${c === "urgent" && n > 0 && chip !== c ? " warn" : ""}`} onClick={() => setChip(c)}>
                  {t(`stores.floor.pick.chip.${c}`)}<b>{n}</b>
                </button>
              );
            })}
          </div>
          {note !== null && <span className="pk-status" role="status" data-testid="pick-note">{note}</span>}
          <section className="sw-list" aria-label={t("stores.ticket.toPickTitle")} data-tour="pick-list">
            {q.isError ? (
              <div className="sw-empty" role="alert">{t(storesErrorCode(q.error) === "not_permitted" ? "stores.ticket.notYourDept" : "stores.err.loadFailed")}</div>
            ) : q.data === undefined ? (
              <div className="sw-empty">{t("stores.requests.loading")}</div>
            ) : shown === 0 ? (
              total === 0 && query.trim() === "" ? (
                chip === "packed"
                  ? <StoresEmpty testId="pick-empty" text={t("stores.floor.pick.noPacked")} />
                  : <StoresEmpty testId="pick-empty" text={t("stores.ticket.nothingToPick")} hint={t("stores.ticket.emptyPickHint")}
                    action={<Link to="/stores" className="gd-empty-act">{t(mayToday(can) ? "stores.ticket.emptyToday" : "stores.ticket.emptyHome")}</Link>} />
              ) : (
                <StoresEmpty testId="pick-empty" text={t("stores.floor.pick.noMatch")}
                  action={<button type="button" className="gd-empty-act" onClick={() => { setQuery(""); setChip("toPick"); }}>{t("stores.today.showAll")}</button>} />
              )
            ) : chip === "packed" ? foundPacked.map((r) => (
              <PackedRow key={r.ticket.id} row={r} current={open === r.ticket.id} onOpen={() => setOpen(r.ticket.id)} age={age(r.minutes)} />
            )) : shownTickets.map((tk, i) => {
              const s = pickStateOf(tk, me, mine.has(tk.id));
              const mins = minutesSince(tk.clockFrom, Date.now());
              return (
                <div key={tk.id} className="sw-row pk-row" data-testid={`pick-${tk.id}`} data-focused={tk.id === focus ? "true" : undefined}
                  data-tour={i === 0 ? "pick-row" : undefined} aria-current={open === tk.id} onClick={() => setOpen(tk.id)}>
                  <span className="no pk-no">
                    <Link to="/stores/tickets/$indentId" params={{ indentId: tk.id }} className="stores-no" onClick={(e) => e.stopPropagation()}>{requestLabel(tk.indentNo, i18n.language)}</Link>
                    <span className={`pk-pr${tk.priority === "routine" ? "" : " hot"}`}>{t(`stores.ticket.priority.${tk.priority}`)}</span>
                  </span>
                  <button type="button" className="who pk-open" onClick={(e) => { e.stopPropagation(); setOpen(tk.id); }}>
                    <span className="w">{tk.department.name}</span><span className="i">{itemsSummary(tk)}</span>
                  </button>
                  <span className={`age${tk.priority !== "routine" ? " late" : ""}`}>{age(mins)}</span>
                  <span className={`sw-pill ${PICK_PILL[s]}`} title={s === "theirs" ? stateWord(t, s, tk) : undefined}>{stateWord(t, s, tk, true)}</span>
                </div>
              );
            })}
            {q.data !== undefined && shown > 0 && <div className="sw-foot">{t("stores.floor.pick.shown", { n: shown, total })}</div>}
          </section>
          <div className="pk-sections">
            <TakeBack />
            <LateScans />
          </div>
        </main>
        {open !== null && (q.data !== undefined || q.isError) && (
          <PickDrawer
            key={open} id={open} ticket={openTicket} me={me} mineHere={mine.has(open)}
            onClose={() => setOpen(null)}
            onMine={() => setMine((m) => new Set([...m, open]))}
            onIssued={(tk) => setIssued((x) => ({ ...x, [tk.id]: tk }))}
            onStop={(tk, until) => { setOpen(null); setNote(t("stores.floor.pick.stopped", { no: requestLabel(tk.indentNo, i18n.language), time: until })); }}
          />
        )}
      </div>
    </div>
  );
});

/**
 * A row's state word. `short`: the list names another keeper by the first word of the name ("Taken by Ravi"), so the
 * pill fits its column at 1366 (#1154 phase-2 join); the row's title and the drawer keep the full name.
 */
function stateWord(t: TFunction, s: PickState, tk: WireTicket, short = false): string {
  if (s !== "theirs") return t(`stores.floor.pick.state.${s}`);
  const name = tk.claim?.by.name ?? "";
  return t("stores.floor.pick.state.theirs", { name: short ? (name.trim().split(/\s+/)[0] ?? name) : name });
}

function PackedRow({ row, current, onOpen, age }: { row: WireRequestRow; current: boolean; onOpen: () => void; age: string }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const tk = row.ticket;
  return (
    <div className="sw-row pk-row" data-testid={`packed-${tk.id}`} aria-current={current} onClick={onOpen}>
      <span className="no pk-no">
        <Link to="/stores/tickets/$indentId" params={{ indentId: tk.id }} className="stores-no" onClick={(e) => e.stopPropagation()}>{requestLabel(tk.indentNo, i18n.language)}</Link>
        <span className={`pk-pr${tk.priority === "routine" ? "" : " hot"}`}>{t(`stores.ticket.priority.${tk.priority}`)}</span>
      </span>
      <button type="button" className="who pk-open" onClick={(e) => { e.stopPropagation(); onOpen(); }}>
        <span className="w">{tk.department.name}</span><span className="i">{itemsSummary(tk)}</span>
      </button>
      <span className="age">{age}</span>
      <span className="sw-pill">{t("stores.floor.pick.state.packed")}</span>
    </div>
  );
}

/** The refusal words of the pick: each says what happened (another keeper, not approved yet, only down). */
function usePickRefusal(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    const code = storesErrorCode(e);
    const known: Record<string, string> = {
      not_permitted: "stores.ticket.notYourDept", claimed_by_another: "stores.ticket.takenByAnother", not_approved: "stores.ticket.notApprovedYet",
      indent_not_approved: "stores.ticket.notApprovedYet", not_store_keeper: "stores.ticket.notYourDept", bad_quantity: "stores.ticket.onlyDown",
    };
    return t(code !== null && known[code] !== undefined ? known[code] : "stores.shelf.failed");
  };
}

/** Prints the issue slip in this browser; a counter on the print relay gets it from the relay (`tickets.ts` queues it). */
function printSlip(indentId: string): Promise<boolean> {
  if (readPrintSetting().mode === "relay") return Promise.resolve(true);
  return issueSlip(indentId).then((doc) => { if (doc === null) return false; void printDocumentHere(doc); return true; });
}

type Scan = { lineIdx: number; need: number; units: { id: string; last4: string }[] };

function PickDrawer({ id, ticket, me, mineHere, onClose, onMine, onIssued, onStop }: {
  id: string; ticket: WireTicket | null; me: string | null; mineHere: boolean;
  onClose: () => void; onMine: () => void; onIssued: (t: WireTicket) => void; onStop: (t: WireTicket, until: string) => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const refuse = usePickRefusal();
  const isIssued = ticket !== null && ticket.status === "issued";
  const list = useQuery({ queryKey: ["stores", "pick-list", id], queryFn: () => pickList(id), retry: false, enabled: ticket !== null && !isIssued });
  const [send, setSend] = useState<Record<number, number>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [handing, setHanding] = useState(false);
  const [scan, setScan] = useState<Scan | null>(null);
  const refresh = (): Promise<void> => qc.invalidateQueries({ queryKey: ["stores", "to-pick"] });

  if (ticket === null) {
    return (
      <aside className="sw-drawer" data-testid="pick-drawer" aria-label={t("stores.ticket.toPickTitle")}>
        <div className="dh"><div className="top"><h2>{t("stores.ticket.toPickTitle")}</h2>
          <button type="button" className="x" aria-label={t("stores.requests.close")} onClick={onClose}>×</button></div></div>
        <div className="db"><span className="dim">{t("stores.floor.pick.gone")}</span></div>
        <div className="df"><Link to="/stores/tickets/$indentId" params={{ indentId: id }} className="sw-btn">{t("stores.requests.fullHistory")}</Link></div>
      </aside>
    );
  }

  const state: PickState = pickStateOf(ticket, me, mineHere);
  const data: WirePickList | undefined = list.data;
  const byIdx = new Map((data?.lines ?? []).map((l) => [l.lineIdx, l]));
  const editable = state === "mine" && !isIssued;
  const lines = pickOrder(ticket, data);
  const sentences = isIssued ? [] : sendSentences(ticket, data, send);
  const label = requestLabel(ticket.indentNo, i18n.language);
  const lapses = ticket.claim === null ? null : hhmm(ticket.claim.lapsesAt);
  const approval = ticket.approval.state === "approved" && ticket.approval.by !== null && ticket.approval.at !== null
    ? t("stores.floor.pick.approvedBy", { name: ticket.approval.by.name, time: hhmm(ticket.approval.at) })
    : ticket.approval.state === "not_needed" ? t("stores.floor.pick.noApproval")
    : ticket.priority === "emergency" ? t("stores.floor.pick.beforeApproval") : null;

  const claim = (): void => {
    setBusy(true);
    setNotice(null);
    claimTicket(ticket.id).then(() => { onMine(); return refresh(); }).catch((e: unknown) => setNotice({ text: refuse(e), ok: false })).finally(() => setBusy(false));
  };
  const afterIssue = (tk: WireTicket): Promise<void> => {
    onIssued(tk);
    setScan(null);
    setNotice({ text: t("stores.floor.pick.issuedNote"), ok: true });
    void printSlip(tk.id).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: ["stores", "request-board"] });
    return refresh();
  };
  // S4 (#1114, decision 5): a tagged line is picked by scanning each unit's label; the server names the line (`units_required`).
  const onIssueRefused = (e: unknown): void => {
    if (storesErrorCode(e) === "units_required" && e instanceof ApiError) {
      const d = (e.body as { detail?: { lineIdx?: unknown; issuing?: unknown } } | null)?.detail;
      const lineIdx = typeof d?.lineIdx === "number" ? d.lineIdx : 0;
      const line = ticket.lines.find((l) => l.lineIdx === lineIdx);
      const need = typeof d?.issuing === "number" && d.issuing > 0 ? d.issuing : (line === undefined ? 1 : wantOf(line));
      setScan({ lineIdx, need, units: [] });
      setNotice({ text: t("stores.assets.scanEach"), ok: false });
      return;
    }
    setNotice({ text: refuse(e), ok: false });
  };
  const issue = (): void => {
    setBusy(true);
    setNotice(null);
    issueTicket(ticket.id, issueLines(ticket, data, send)).then(afterIssue).catch(onIssueRefused).finally(() => setBusy(false));
  };
  const addUnit = (code: string): void => {
    if (scan === null) return;
    const line = ticket.lines.find((l) => l.lineIdx === scan.lineIdx);
    assetLookup(code).then((p) => {
      if (p.access !== "full" || p.unit.itemId !== line?.itemId) { setNotice({ text: t("stores.err.unknown_unit"), ok: false }); return; }
      if (scan.units.some((u) => u.id === p.unit.id)) return;
      setScan((s) => (s === null ? s : { ...s, units: [...s.units, { id: p.unit.id, last4: p.unit.last4 }] }));
      setNotice(null);
    }).catch((e: unknown) => setNotice({ text: refuse(e), ok: false }));
  };
  const issueUnits = (): void => {
    if (scan === null) return;
    setBusy(true);
    issueTicket(ticket.id, [{ lineIdx: scan.lineIdx, qtyBase: scan.units.length, unitIds: scan.units.map((u) => u.id) }])
      .then(afterIssue).catch(onIssueRefused).finally(() => setBusy(false));
  };
  const reprint = (): void => {
    printSlip(ticket.id).then((ok) => { if (!ok) setNotice({ text: t("stores.requests.noSlip"), ok: false }); }).catch(() => setNotice({ text: t("stores.shelf.failed"), ok: false }));
  };

  const pill = isIssued ? { cls: "", word: t("stores.floor.pick.state.packed") } : { cls: PICK_PILL[state], word: stateWord(t, state, ticket) };
  return (
    <aside className="sw-drawer" data-testid="pick-drawer" aria-label={label}>
      <div className="dh">
        <div className="top">
          <h2>{label}</h2>
          <span className={`sw-pill ${pill.cls}`} data-testid="pick-drawer-state">{pill.word}</span>
          <button type="button" className="x" aria-label={t("stores.requests.close")} onClick={onClose}>×</button>
        </div>
        <span className="dim">
          {[t("stores.floor.pick.fromStore", { ward: ticket.department.name, shelf: ticket.shelf.name, store: ticket.source.name }), t(`stores.ticket.priority.${ticket.priority}`), approval]
            .filter((x) => x !== null).join(" · ")}
        </span>
        {ticket.emergencyReason !== null && <span className="pk-sub">{ticket.emergencyReason}</span>}
      </div>

      <div className="db" data-testid="pick-lines" data-tour="pick-drawer">
        <span className="tag" style={{ marginBottom: 8 }}>{t(isIssued ? "stores.requests.linesTag" : "stores.floor.pick.listTag")}</span>
        <div className="pk-grid h" aria-hidden="true">
          <span className="pk-code">{t("stores.floor.pick.col.code")}</span><span>{t("stores.floor.pick.col.item")}</span>
          <span style={{ textAlign: "right" }}>{t("stores.floor.pick.col.asked")}</span>
          <span style={{ textAlign: "right" }}>{t(isIssued ? "stores.requests.col.sent" : "stores.floor.pick.col.send")}</span>
        </div>
        {lines.map((l) => {
          const line = byIdx.get(l.lineIdx);
          const cap = sendCap(l, line);
          const value = isIssued ? (l.qtyIssued ?? 0) : (send[l.lineIdx] ?? cap);
          const short = value < wantOf(l);
          const n = isIssued ? null : lineNote(l, line);
          return (
            <div key={l.lineIdx} className="pk-grid l" data-testid={`pick-line-${String(l.lineIdx)}`}>
              <span className="pk-code">{line?.itemCode ?? l.itemCode}</span>
              <span className="pk-item">
                <span className="nm">{l.itemName}</span>
                <span className="codeline">{line?.itemCode ?? l.itemCode}</span>
                {n !== null && <span className={`note ${n.tone}`}>{t(`stores.floor.pick.note.${n.key}`, n.values)}</span>}
              </span>
              <span className="pk-asked">{wantOf(l)}</span>
              {editable && scan === null ? (
                <input className={`pk-send${short ? " short" : ""}`} type="number" inputMode="numeric" min={0} max={cap} value={value}
                  aria-label={t("stores.floor.pick.sendLabel", { item: l.itemName })}
                  onChange={(e) => setSend((c) => ({ ...c, [l.lineIdx]: Math.min(cap, Math.max(0, Number(e.target.value.replace(/\D/g, "") || "0"))) }))} />
              ) : (
                <span className={`pk-sendro${short ? " short" : ""}`}>{value}</span>
              )}
            </div>
          );
        })}
        {list.isError && !isIssued && <span className="pk-sub" role="status">{t("stores.floor.pick.loadLines")}</span>}
        {sentences.length > 0 && (
          <div className="pk-sentences">
            {sentences.map((s, i) => <span key={i} className="sw-note" data-testid="send-sentence">{t(`stores.floor.pick.sentence.${s.key}`, s.values)}</span>)}
          </div>
        )}
        {scan !== null && (
          <div data-testid={`pick-scan-${ticket.id}`} style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 10 }}>
            <strong>{`${t("stores.assets.scanEach")} · ${t("stores.assets.scannedOf", { n: scan.units.length, m: scan.need })}`}</strong>
            {scan.units.length > 0 && <span style={{ overflowWrap: "anywhere" }}>{scan.units.map((u) => u.last4).join(" · ")}</span>}
            {scan.units.length < scan.need && <ScanOrType onCode={addUnit} label={t("stores.assets.scanUnit")} />}
          </div>
        )}
        {handing && isIssued && (
          <div className="pk-qr" data-testid="pick-handover">
            <QRCodeSVG value={ticket.indentNo} size={148} />
            <div className="txt">
              <span className="digits">{last4(ticket.indentNo)}</span>
              <span className="how">{t("stores.floor.pick.handHow", { digits: last4(ticket.indentNo) })}</span>
            </div>
          </div>
        )}
        {state === "theirs" && !isIssued && lapses !== null && (
          <span className="pk-sub" style={{ paddingTop: 10 }}>{t("stores.floor.pick.theirsLine", { name: ticket.claim?.by.name ?? "", time: lapses })}</span>
        )}
      </div>

      <div className="df">
        {notice !== null && <span className={`pk-status ${notice.ok ? "ok" : "no"}`} role="status" style={{ flexBasis: "100%" }}>{notice.text}</span>}
        {isIssued ? (
          <>
            <button type="button" className="sw-btn pri" data-tour="pick-porter" data-testid="hand-to-porter" aria-expanded={handing} onClick={() => setHanding((h) => !h)}>{t("stores.floor.pick.handTo")}</button>
            <button type="button" className="sw-btn" onClick={reprint}>{t("stores.floor.pick.reprint")}</button>
          </>
        ) : state === "mine" ? (
          scan !== null ? (
            <button type="button" className="sw-btn pri" disabled={busy || scan.units.length === 0} onClick={issueUnits}>{t("stores.assets.issueUnits")}</button>
          ) : (
            <>
              {/* D10 job 3 names this button "Issue"; the slip prints by itself (the board's "Issue and print slip"). */}
              <button type="button" className="sw-btn pri" data-testid="pick-issue" disabled={busy} onClick={issue}>
                {t("stores.ticket.issue")}<span className="aside" aria-hidden="true">{t("stores.floor.pick.andPrint")}</span>
              </button>
              <button type="button" className="sw-btn" onClick={() => onStop(ticket, lapses ?? hhmm(new Date(Date.now() + 30 * 60_000).toISOString()))}>{t("stores.floor.pick.stop")}</button>
            </>
          )
        ) : state === "theirs" ? null : (
          <button type="button" className="sw-btn pri" data-testid="pick-start" disabled={busy} onClick={claim}>{t("stores.ticket.claim")}</button>
        )}
        <Link to="/stores/tickets/$indentId" params={{ indentId: ticket.id }} className="sw-btn" data-testid="pick-full-history">{t("stores.requests.fullHistory")}</Link>
      </div>
    </aside>
  );
}

// ═══════════════════════════════ what comes back, the late scans ═══════════════════════════════

/** The keeper's refusal words for taking back and confirming: each names who can, or that it is done. */
function useKeeperRefusal(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    const code = storesErrorCode(e);
    const known: Record<string, string> = {
      not_permitted: "stores.ticket.sendingKeeperOnly", nothing_to_return: "stores.ticket.alreadyBack", not_in_transit: "stores.ticket.alreadyBack",
      already_confirmed: "stores.ticket.alreadyConfirmed", unknown_scan: "stores.ticket.alreadyConfirmed",
    };
    return t(code !== null && known[code] !== undefined ? known[code] : "stores.shelf.failed");
  };
}

/** UX pass (#1112) — "To take back": requests coming back and the department returns on their way, one tap each. */
function TakeBack(): React.ReactElement | null {
  const { t, i18n } = useTranslation();
  const back = useQuery({ queryKey: ["stores", "coming-back"], queryFn: ticketsComingBack, retry: false });
  const returns = useQuery({ queryKey: ["stores", "returns-to-receive"], queryFn: returnsToReceive, retry: false });
  const tickets = back.data?.tickets ?? [];
  const rets = returns.data?.returns ?? [];
  if (tickets.length + rets.length === 0) return null;
  return (
    <section className="pk-sec" data-testid="stores-take-back">
      <h2>{`${t("stores.now.toTakeBack")} · ${String(tickets.length + rets.length)}`}</h2>
      {tickets.map((tk) => (
        <OneTapRow key={tk.id} testId={`back-ticket-${tk.id}`}
          no={<Link to="/stores/tickets/$indentId" params={{ indentId: tk.id }} className="stores-no">{requestLabel(tk.indentNo, i18n.language)}</Link>}
          label={tk.department.name} word={t(`stores.ticket.stage.${tk.stage}`)}
          action={t("stores.ticket.takeBack")} done={t("stores.ticket.backAtStore")} act={() => acceptReturn(tk.id)} invalidate={["coming-back"]} />
      ))}
      {rets.map((r) => (
        <OneTapRow key={r.transferId} testId={`back-return-${r.transferId}`} label={`${r.shelf.name} · ${r.lines.map((l) => `${l.itemName} ${String(l.qtyBase)}`).join(", ")}`}
          word={t(r.quarantine ? "stores.ticket.toQuarantine" : "stores.ticket.returnWord")}
          action={t("stores.ticket.takeBack")} done={t("stores.ticket.backAtStore")} act={() => receiveReturn(r.transferId)} invalidate={["returns-to-receive"]} />
      ))}
    </section>
  );
}

/** UX pass (#1112) — "Late scan to confirm": who scanned, the phone's time → when it reached the server; one tap. */
function LateScans(): React.ReactElement | null {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "late-scans"], queryFn: lateScans, retry: false });
  const scans: WireLateScan[] = q.data?.scans ?? [];
  if (scans.length === 0) return null;
  return (
    <section className="pk-sec" data-testid="stores-late-scans">
      <h2>{`${t("stores.ticket.lateScanToConfirm")} · ${String(scans.length)}`}</h2>
      {scans.map((sc) => (
        <OneTapRow key={sc.handoffId} testId={`late-${sc.handoffId}`}
          no={<Link to="/stores/tickets/$indentId" params={{ indentId: sc.indentId }} className="stores-no">{requestLabel(sc.indentNo, i18n.language)}</Link>}
          label={sc.by.name} sub={`${dayTime(sc.phoneAt)} → ${dayTime(sc.recordedAt)}`}
          word={t(`stores.ticket.flag.${sc.flag}`)} action={t("stores.ticket.confirm")} done={t("stores.ticket.confirmed")}
          act={() => confirmLateScan(sc.handoffId)} invalidate={["late-scans"]} />
      ))}
    </section>
  );
}

const dayTime = (iso: string): string =>
  new Date(iso).toLocaleString(dateLocale(undefined, "en-GB"), { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

function OneTapRow({ testId, no, label, sub, word, action, done, act, invalidate }: {
  testId: string; no?: React.ReactNode; label: string; sub?: string; word: string; action: string; done: string; act: () => Promise<unknown>; invalidate: string[];
}): React.ReactElement {
  const qc = useQueryClient();
  const refuse = useKeeperRefusal();
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  return (
    <div data-testid={testId} className="pk-one">
      {no !== undefined ? <span className="no-col">{no}</span> : <span />}
      <span className="lbl">
        <span>{label}</span>
        {sub !== undefined && <span className="sub">{sub}</span>}
        {notice !== null && <span className="sub" role="status" style={{ color: "var(--red)" }}>{notice}</span>}
      </span>
      <span className={`sw-pill${finished ? " on" : ""}`}>{finished ? done : word}</span>
      {!finished ? (
        <button type="button" className="sw-btn pri" disabled={busy} onClick={() => {
          setBusy(true);
          act()
            .then(() => { setFinished(true); setNotice(null); return qc.invalidateQueries({ queryKey: ["stores", ...invalidate] }); })
            .catch((e: unknown) => setNotice(refuse(e)))
            .finally(() => setBusy(false));
        }}>{action}</button>
      ) : <span />}
    </div>
  );
}
