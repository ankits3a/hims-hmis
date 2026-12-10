import { useEffect, useRef, useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  approveTicket, declineTicket, deliverTicket, storesErrorCode, ticketsToApprove, ticketsToReceive, whoToAsk,
} from "../lib/stores-api";
import "./stores.css";
import { ScanOrType } from "./stores-assets";
import type { DeliverLine } from "../lib/stores-api";
import type { WireTicket } from "@hmis/contracts";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresTitleRow } from "../components/stores/stores-guide";
import { requestLabel } from "../lib/stores-request";

/**
 * STORES S2a (#1112) — THE TICKET SCREENS (spec "## Screens"): Approve (phone, from the notice), To pick (the
 * store; a 16:9 desk as well as a phone) and the Timeline (read-only). Each fits 390 px with no sideways
 * scroll: one row per line, the name gives way with an ellipsis before the numbers do. Every status is a
 * WORD. Loading is grey rows with no text; "No connection" shows whenever the browser goes offline. The
 * server asks every grant at the ticket's department; a refusal reads as the spec's few words.
 */

const page: React.CSSProperties = {
  maxWidth: "100%", overflowX: "hidden", boxSizing: "border-box", padding: "12px 16px 24px", display: "flex", flexDirection: "column", gap: 10,
  background: "var(--paper, #fff)", minHeight: "100%",
};
const rowStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 8, whiteSpace: "nowrap", overflow: "hidden", minHeight: 44,
  borderBottom: "1px solid var(--rule, #e3e3e3)", padding: "4px 0",
};
const cell: React.CSSProperties = { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" };
const num: React.CSSProperties = { flexShrink: 0, fontVariantNumeric: "tabular-nums", minWidth: 32, textAlign: "right" };
const btn: React.CSSProperties = { minHeight: 40, padding: "0 12px", borderRadius: 6, border: "1px solid var(--ink, #222)", background: "transparent", flexShrink: 0 };
const primary: React.CSSProperties = { ...btn, background: "var(--ink, #222)", color: "var(--paper, #fff)", fontWeight: 600 };

/** True while the browser says it is online; the screens say "No connection" otherwise. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  useEffect(() => {
    const up = (): void => setOnline(true);
    const down = (): void => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return online;
}

function Offline(): React.ReactElement | null {
  const { t } = useTranslation();
  return useOnline() ? null : <p role="alert" data-testid="stores-offline" style={{ margin: 0, fontWeight: 700 }}>{t("stores.ticket.offline")}</p>;
}

function Loading({ testId }: { testId: string }): React.ReactElement {
  return (
    <div data-testid={testId} className="stores-ui" style={page} aria-busy="true">
      {[0, 1, 2].map((i) => <div key={i} style={{ ...rowStyle, background: "var(--rule, #eee)", borderRadius: 4 }} />)}
    </div>
  );
}

/** The spec's refusal words for a server code; anything else is "Could not save". */
function useRefusal(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    const code = storesErrorCode(e);
    const known: Record<string, string> = {
      own_ticket: "stores.ticket.ownTicket", not_permitted: "stores.ticket.notYourDept", claimed_by_another: "stores.ticket.takenByAnother",
      not_approved: "stores.ticket.notApprovedYet", indent_not_approved: "stores.ticket.notApprovedYet", reason_required: "stores.ticket.reasonNeeded",
      more_than_asked: "stores.ticket.onlyDown", not_store_keeper: "stores.ticket.notYourDept",
      you_issued_it: "stores.ticket.youIssued", you_carried_it: "stores.ticket.youCarried", not_in_your_hands: "stores.ticket.notInHands",
      transfer_self_receipt: "stores.ticket.youIssued", unknown_ticket: "stores.ticket.notInHands", ambiguous_code: "stores.ticket.scan",
    };
    return t(code !== null && known[code] !== undefined ? known[code] : "stores.shelf.failed");
  };
}

const hhmm = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export const ageOf = (iso: string, now: number): string => {
  const min = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  return min < 60 ? `${String(min)} m` : `${String(Math.floor(min / 60))} h`;
};

/** A step's time: the clock alone today, the day and the clock otherwise (a late scan, an old ticket). */
export const when = (iso: string, now: Date = new Date()): string => {
  const d = new Date(iso);
  return d.toDateString() === now.toDateString() ? hhmm(iso) : `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${hhmm(iso)}`;
};

/**
 * UX pass (walk findings 4, 5) — a ticket is named by its last four digits on every screen (the label's typed
 * fallback, what a porter and a keeper say aloud), and the number is always a link to its timeline.
 * #1154 (D6): in the one format, "Request 0019" (`lib/stores-request.ts`); the full number is on the timeline alone.
 */
export function TicketNo({ id, no }: { id: string; no: string }): React.ReactElement {
  const { i18n } = useTranslation();
  return <Link to="/stores/tickets/$indentId" params={{ indentId: id }} className="stores-no" style={{ flexShrink: 0, whiteSpace: "nowrap" }}>{requestLabel(no, i18n.language)}</Link>;
}

/** The deep link a Now card or the shelf carries (`?ticket=` / `?transfer=`, walk finding 6). */
function useFocus(): { ticket?: string; transfer?: string } {
  return useSearch({ strict: false }) as { ticket?: string; transfer?: string };
}

/** Scrolls the focused card into view once, on arrival. */
function useScrollTo(focused: boolean): React.RefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => { if (focused) ref.current?.scrollIntoView?.({ block: "center" }); }, [focused]);
  return ref;
}

/**
 * UX pass (walk finding 14, programme §5.5) — a refusal is never a dead end: it names who to ask (the department's
 * HOD, from the server) and offers Back.
 */
export function Refused({ at, testId, title }: { at: { shelfId: string } | { indentId: string }; testId: string; title?: string }): React.ReactElement {
  const { t } = useTranslation();
  const ask = useQuery({ queryKey: ["stores", "who-to-ask", at], queryFn: () => whoToAsk(at), retry: false });
  const names = (ask.data?.ask ?? []).map((p) => p.name).join(", ");
  return (
    <div data-testid={testId} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <p style={{ margin: 0, fontWeight: 700 }}>{title ?? t("stores.ticket.notYourDept")}</p>
      {ask.data !== undefined && names !== "" && <p style={{ margin: 0 }}>{`${t("stores.ux.ask", { names })} · ${ask.data.department.name}`}</p>}
      <button type="button" style={{ ...btn, alignSelf: "flex-start" }} onClick={() => window.history.back()}>{t("stores.shelf.back")}</button>
    </div>
  );
}

// ═══════════════════════════════ Approve ═══════════════════════════════

/** The deep-linked ticket first, then emergencies (walk finding 6), then the server's order (the clock). */
const rank = (tk: WireTicket, focus: string | undefined): number => (tk.id === focus ? 0 : tk.priority === "emergency" ? 1 : 2);

export const StoresApprove = withStoresDock(function StoresApprove(): React.ReactElement {
  const { t } = useTranslation();
  const { ticket: focus } = useFocus();
  const q = useQuery({ queryKey: ["stores", "to-approve"], queryFn: ticketsToApprove, retry: false });
  if (q.data === undefined && !q.isError) return <Loading testId="stores-approve" />;
  const tickets = q.data?.tickets ?? [];
  const ordered = [...tickets].sort((a, b) => rank(a, focus) - rank(b, focus));
  return (
    <div data-testid="stores-approve" className="stores-ui" style={page}>
      <Offline />
      <StoresTitleRow screen="approve"><h1 style={{ margin: 0, fontSize: 18 }}>{t("stores.ticket.toApproveTitle")}</h1></StoresTitleRow>
      {ordered.length === 0 ? (
        <StoresEmpty text={t("stores.ticket.nothingToApprove")} hint={t("stores.ticket.emptyApproveHint")}
          action={<Link to="/stores" className="gd-empty-act">{t("stores.ticket.emptyHome")}</Link>} />
      ) : (
        <div data-tour="approve-list" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {ordered.map((tk, i) => <ApproveCard key={tk.id} ticket={tk} focused={tk.id === focus} first={i === 0} />)}
        </div>
      )}
    </div>
  );
});

function ApproveCard({ ticket, focused, first = false }: { ticket: WireTicket; focused: boolean; first?: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refuse = useRefusal();
  const [qty, setQty] = useState<Record<number, number>>({});
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const ref = useScrollTo(focused);
  const done = (): Promise<void> => qc.invalidateQueries({ queryKey: ["stores", "to-approve"] });
  return (
    <section
      ref={ref} data-testid={`approve-${ticket.id}`} data-focused={focused ? "true" : undefined} data-tour={first ? "approve-card" : undefined}
      style={{ display: "flex", flexDirection: "column", gap: 4, borderTop: "2px solid var(--ink, #222)", paddingTop: 6 }}
    >
      <div style={rowStyle}>
        <TicketNo id={ticket.id} no={ticket.indentNo} />
        <strong style={cell}>{ticket.department.name}</strong>
        <span style={{ flexShrink: 0, fontWeight: 700 }}>{t(`stores.ticket.priority.${ticket.priority}`)}</span>
      </div>
      <span style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {`${t("stores.ux.by", { name: ticket.requestedBy.name })} · ${ageOf(ticket.clockFrom, Date.now())}`}
      </span>
      {ticket.emergencyReason !== null && <p style={{ margin: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ticket.emergencyReason}</p>}
      <div style={{ ...rowStyle, minHeight: 28, fontSize: 13 }}>
        <span style={cell}>{t("stores.ticket.item")}</span><span style={num}>{t("stores.ticket.asked")}</span><span style={{ ...num, minWidth: 64 }}>{t("stores.ticket.approveQty")}</span>
      </div>
      {ticket.lines.map((l) => (
        <label key={l.lineIdx} style={rowStyle}>
          <span style={cell}>{l.itemName}</span>
          <span style={num}>{String(l.qtyBase)}</span>
          <input
            type="number" inputMode="numeric" min={0} max={l.qtyBase} aria-label={`${t("stores.ticket.approveQty")} · ${l.itemName}`}
            value={qty[l.lineIdx] ?? l.qtyBase}
            onChange={(e) => setQty((c) => ({ ...c, [l.lineIdx]: Math.min(l.qtyBase, Math.max(0, Number(e.target.value.replace(/\D/g, "") || "0"))) }))}
            style={{ width: 64, minHeight: 36, flexShrink: 0, textAlign: "right", boxSizing: "border-box" }}
          />
        </label>
      ))}
      {notice !== null && <p role="status" style={{ margin: 0 }}>{notice}</p>}
      {declining && (
        <>
          {/* The label above the box; "Reason needed" stays right under the box (the walk's #7). */}
          <label className="gd-field" htmlFor={`decline-${ticket.id}`}>{t("stores.ticket.reason")}</label>
          <textarea id={`decline-${ticket.id}`} aria-label={t("stores.ticket.reason")} value={reason}
            onChange={(e) => { setReason(e.target.value); if (e.target.value.trim() !== "") setReasonMissing(false); }}
            style={{ width: "100%", boxSizing: "border-box", minHeight: 56 }} />
          {reasonMissing && <p role="alert" style={{ margin: 0, fontWeight: 700 }}>{t("stores.ticket.reasonNeeded")}</p>}
        </>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {!declining && (
          <button type="button" style={primary} onClick={() => {
            const lines = ticket.lines.map((l) => ({ lineIdx: l.lineIdx, qtyBase: qty[l.lineIdx] ?? l.qtyBase }));
            approveTicket(ticket.id, lines).then(done).catch((e: unknown) => setNotice(refuse(e)));
          }}>{t("stores.ticket.approve")}</button>
        )}
        <button type="button" style={declining ? primary : btn} onClick={() => {
          if (!declining) { setDeclining(true); return; }
          if (reason.trim() === "") { setReasonMissing(true); return; }
          declineTicket(ticket.id, reason).then(done).catch((e: unknown) => setNotice(refuse(e)));
        }}>{t("stores.ticket.decline")}</button>
        {declining && (
          <button type="button" style={btn} onClick={() => { setDeclining(false); setReason(""); setReasonMissing(false); }}>{t("stores.ticket.cancel")}</button>
        )}
      </div>
    </section>
  );
}

// #1154 (phase 2, R7): To pick is `stores-pick.tsx`, a request's own page `stores-request-page.tsx`, the porter's card
// `stores-porter.tsx` (re-exported below: the routes and the locked acceptance tests import them from here).

// ═══════════════════════════════ Receive (S2b) ═══════════════════════════════

type Remainder = "short" | "wrong" | "damaged";
const REMAINDERS: readonly Remainder[] = ["short", "wrong", "damaged"];

/**
 * STORES S2b (#1112, D24) — RECEIVE, on the phone: one row per line, the issued quantity prefilled. Fewer than
 * issued makes the rest "Short"; one tap on the word makes it "Wrong", then "Damaged". Confirm is the one primary.
 * UX pass (walk finding 9): headed Item · Issued · Got; "From <porter>"; a one-tap −1 per line; and under a line
 * with a remainder the three choices in plain sight (the in-row word still cycles them).
 */
export const StoresReceive = withStoresDock(function StoresReceive(): React.ReactElement {
  const { t } = useTranslation();
  const focus = useFocus();
  const q = useQuery({ queryKey: ["stores", "to-receive"], queryFn: ticketsToReceive, retry: false });
  if (q.data === undefined && !q.isError) return <Loading testId="stores-receive" />;
  const isFocus = (tk: WireTicket): boolean => tk.id === focus.ticket || (focus.transfer !== undefined && tk.transfer?.id === focus.transfer);
  const tickets = [...(q.data?.tickets ?? [])].sort((a, b) => Number(isFocus(b)) - Number(isFocus(a)));
  return (
    <div data-testid="stores-receive" className="stores-ui" style={page}>
      <Offline />
      <StoresTitleRow screen="arriving"><h1 style={{ margin: 0, fontSize: 18 }}>{t("stores.ticket.receiveTitle")}</h1></StoresTitleRow>
      {tickets.length === 0 ? (
        <StoresEmpty text={t("stores.ticket.nothingToReceive")} hint={t("stores.ticket.emptyReceiveHint")}
          action={<Link to="/stores/topup" className="gd-empty-act">{t("nav.storesAskStock")}</Link>} />
      ) : tickets.map((tk) => <ReceiveCard key={tk.id} ticket={tk} focused={isFocus(tk)} />)}
    </div>
  );
});

function ReceiveCard({ ticket, focused }: { ticket: WireTicket; focused: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refuse = useRefusal();
  const ref = useScrollTo(focused);
  const issuedLines = ticket.lines.filter((l) => (l.qtyIssued ?? 0) > 0);
  const [got, setGot] = useState<Record<number, number>>({});
  const [kind, setKind] = useState<Record<number, Remainder>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // S4b (#1114, edge case 1): a line of tagged units is received by scanning the units that arrived; the rest is the short.
  const [scans, setScans] = useState<Record<number, string[]>>({});
  const [scanning, setScanning] = useState<number | null>(null);
  const holder = ticket.custody?.holder ?? null;
  const scanUnit = (lineIdx: number, units: { id: string; tagNo: string }[], code: string): void => {
    const c = code.trim().toUpperCase();
    const hit = units.filter((u) => u.tagNo === c || (c.length === 4 && u.tagNo.endsWith(c)));
    if (hit.length !== 1) { setNotice(t(hit.length === 0 ? "stores.assets.notOnTicket" : "stores.ticket.twoMatch")); return; }
    setNotice(null);
    setScans((x) => ({ ...x, [lineIdx]: [...new Set([...(x[lineIdx] ?? []), hit[0]!.id])] }));
  };
  const gotOf = (l: WireTicket["lines"][number]): number => {
    const issued = l.qtyIssued ?? 0;
    // Until the first scan the whole line counts as arrived (the server reads no scans the same way).
    if ((l.units ?? []).length > 0 && (scans[l.lineIdx] ?? []).length > 0) return Math.min(issued, scans[l.lineIdx]!.length);
    return got[l.lineIdx] ?? issued;
  };
  const confirm = (): void => {
    const lines: DeliverLine[] = issuedLines.map((l) => {
      const issued = l.qtyIssued ?? 0;
      const accepted = gotOf(l);
      const rest = issued - accepted;
      const units = scans[l.lineIdx];
      const base = { lineIdx: l.lineIdx, accepted, ...(units !== undefined && units.length > 0 && (l.units ?? []).length > 0 ? { unitIds: units } : {}) };
      return rest > 0 ? { ...base, [kind[l.lineIdx] ?? "short"]: rest } : base;
    });
    setBusy(true);
    deliverTicket(ticket.id, lines)
      .then(() => { setNotice(t("stores.ticket.stage.delivered")); return qc.invalidateQueries({ queryKey: ["stores", "to-receive"] }); })
      .catch((e: unknown) => setNotice(refuse(e)))
      .finally(() => setBusy(false));
  };
  const head: React.CSSProperties = { flexShrink: 0, fontSize: 12, textAlign: "right" };
  return (
    <section
      ref={ref} data-testid={`receive-${ticket.id}`} data-focused={focused ? "true" : undefined}
      style={{ display: "flex", flexDirection: "column", gap: 4, borderTop: "2px solid var(--ink, #222)", paddingTop: 6 }}
    >
      <div style={rowStyle}>
        <TicketNo id={ticket.id} no={ticket.indentNo} />
        <strong style={cell}>{ticket.source.name}</strong>
        <span style={{ flexShrink: 0, fontWeight: 700 }}>{t(`stores.ticket.stage.${ticket.stage}`)}</span>
      </div>
      {holder !== null && <span style={{ fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t("stores.ux.from", { name: holder.name })}</span>}
      <div data-testid="receive-head" style={{ ...rowStyle, minHeight: 24, fontSize: 12 }}>
        <span style={cell}>{t("stores.ticket.item")}</span>
        <span style={{ ...head, minWidth: 32 }}>{t("stores.ticket.issued")}</span>
        <span style={{ ...head, width: 56, textAlign: "center" }}>{t("stores.ux.got")}</span>
        <span style={{ flexShrink: 0, width: 40 }} />
        <span style={{ flexShrink: 0, width: 72 }} />
      </div>
      {issuedLines.map((l) => {
        const issued = l.qtyIssued ?? 0;
        const accepted = gotOf(l);
        const unitLine = (l.units ?? []).length > 0;
        const rest = issued - accepted;
        const word: Remainder | "accept" = rest > 0 ? (kind[l.lineIdx] ?? "short") : "accept";
        const set = (n: number): void => setGot((c) => ({ ...c, [l.lineIdx]: Math.min(issued, Math.max(0, n)) }));
        return (
          <div key={l.lineIdx} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <label data-testid={`receive-line-${String(l.lineIdx)}`} style={rowStyle}>
              <span style={cell}>{l.itemName}</span>
              <span style={num}>{String(issued)}</span>
              {unitLine ? (
                <>
                  <span data-testid={`receive-scanned-${String(l.lineIdx)}`} style={{ width: 56, flexShrink: 0, textAlign: "center", fontWeight: 700 }}>{String(accepted)}</span>
                  <button type="button" style={{ ...btn, minWidth: 40, padding: "0 6px" }} aria-label={`${t("stores.assets.scanUnit")} · ${l.itemName}`}
                    onClick={(e) => { e.preventDefault(); setScanning(scanning === l.lineIdx ? null : l.lineIdx); }}>{t("stores.assets.scanShort")}</button>
                </>
              ) : (
                <>
                  <input
                    type="number" inputMode="numeric" min={0} max={issued} aria-label={`${t("stores.ticket.issued")} · ${l.itemName}`}
                    value={accepted}
                    onChange={(e) => set(Number(e.target.value.replace(/\D/g, "") || "0"))}
                    style={{ width: 56, minHeight: 40, flexShrink: 0, textAlign: "right", boxSizing: "border-box", padding: "0 6px" }}
                  />
                  <button type="button" style={{ ...btn, width: 40, padding: 0 }} disabled={accepted <= 0} aria-label={`${t("stores.ux.oneLess")} · ${l.itemName}`}
                    onClick={(e) => { e.preventDefault(); set(accepted - 1); }}>−1</button>
                </>
              )}
              {rest > 0
                ? (
                  <button type="button" style={{ ...btn, minWidth: 72, padding: "0 6px" }} onClick={(e) => { e.preventDefault(); setKind((c) => ({ ...c, [l.lineIdx]: REMAINDERS[(REMAINDERS.indexOf(word as Remainder) + 1) % REMAINDERS.length]! })); }}>
                    <span>{String(rest)}</span> <span>{t(`stores.ticket.status.${word}`)}</span>
                  </button>
                )
                : <span style={{ flexShrink: 0, width: 72, textAlign: "center" }}>{t("stores.ticket.status.accept")}</span>}
            </label>
            {unitLine && scanning === l.lineIdx && (
              <div data-testid={`receive-scan-${String(l.lineIdx)}`} style={{ display: "flex", flexDirection: "column", gap: 6, paddingLeft: 12 }}>
                <span style={{ fontSize: 14 }}>{t("stores.assets.scannedOf", { n: (scans[l.lineIdx] ?? []).length, m: issued })}</span>
                <ScanOrType label={t("stores.assets.scanUnit")} onCode={(c) => scanUnit(l.lineIdx, l.units ?? [], c)} />
              </div>
            )}
            {rest > 0 && (
              <div role="radiogroup" aria-label={`${t("stores.ux.restIs")} · ${l.itemName}`} style={{ display: "flex", alignItems: "center", gap: 6, paddingLeft: 12, flexWrap: "wrap" }}>
                <span style={{ fontSize: 13 }}>{`${t("stores.ux.restIs")} ${String(rest)}:`}</span>
                {REMAINDERS.map((k) => (
                  <button key={k} type="button" role="radio" aria-checked={word === k} style={{ ...(word === k ? primary : btn), minHeight: 36 }}
                    onClick={() => setKind((c) => ({ ...c, [l.lineIdx]: k }))}>{t(`stores.ticket.status.${k}`)}</button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {notice !== null && <p role="status" style={{ margin: 0 }}>{notice}</p>}
      <button type="button" style={primary} disabled={busy} onClick={confirm}>{t("stores.ticket.confirm")}</button>
    </section>
  );
}

export { StoresPick } from "./stores-pick";
export { StoresTicketTimeline } from "./stores-request-page";
export { StoresPorter } from "./stores-porter";
