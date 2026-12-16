import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { whoToAsk } from "../lib/stores-api";
import "./stores.css";
import { requestLabel } from "../lib/stores-request";

/**
 * STORES S2a (#1112) — THE TICKET SCREENS' OLD ADDRESS. #1154 phase 2 moved every screen out (R6: To approve,
 * Arriving; R7: To pick, a request's page, In my hands); this file keeps the small shared pieces (`useOnline`,
 * `when`, `ageOf`, `TicketNo`, `Refused`) and re-exports the screens, because the routes and the locked
 * acceptance tests import them from here.
 */

const btn: React.CSSProperties = { minHeight: 40, padding: "0 12px", borderRadius: 6, border: "1px solid var(--ink, #222)", background: "transparent", flexShrink: 0 };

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
