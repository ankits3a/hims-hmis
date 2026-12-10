import { useEffect, useRef, useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  storesErrorCode, whoToAsk,
} from "../lib/stores-api";
import "./stores.css";
import { ScanOrType } from "./stores-assets";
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

/** #1154 R6: To approve is its own screen now, in the ward look (`stores-approve.tsx`); its old address stays. */
export { StoresApprove } from "./stores-approve";

// #1154 (phase 2, R7): To pick is `stores-pick.tsx`, a request's own page `stores-request-page.tsx`, the porter's card
// `stores-porter.tsx` (re-exported below: the routes and the locked acceptance tests import them from here).

// ═══════════════════════════════ Receive (S2b) ═══════════════════════════════

/** #1154 R6: Arriving is its own screen now, in the ward look (`stores-arriving.tsx`); its old address stays. */
export { StoresReceive } from "./stores-arriving";

export { StoresPick } from "./stores-pick";
export { StoresTicketTimeline } from "./stores-request-page";
export { StoresPorter } from "./stores-porter";
