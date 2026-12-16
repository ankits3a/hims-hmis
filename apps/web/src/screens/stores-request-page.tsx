import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresFind, StoresHelp } from "../components/stores/stores-guide";
import { ApiError } from "../lib/api";
import { getTicket, storesErrorCode, whoToAsk } from "../lib/stores-api";
import { requestLabel } from "../lib/stores-request";
import { dateLocale } from "../lib/date-locale";
import { RequestCourier, RequestLines, hhmm } from "./stores-courier";
import { courierSteps } from "./stores-requests-model";
import type { WireTicket, WireTimelineStep } from "@hmis/contracts";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-work.css";
import "./stores-floor.css";

/**
 * STORES S2a (#1112) — A REQUEST'S OWN PAGE (`/stores/tickets/$indentId`, read-only); #1154 (phase 2, slice R7) — told
 * the way the Requests drawer tells it: the heading names it "Request 0019" with where it is now, the full number once
 * (for the file, a call to another store, the auditor), the courier timeline and "what was asked, what was sent" from
 * the same component and words (`stores-courier.tsx`), then every step in full (who with their role, when, from → to,
 * per line asked / approved / issued, a late scan's two times). The next step's screen is one link beside the ward.
 * Gate: the timeline's own read rule (`GET tickets/:id`); an unknown request is "Ticket not found", a 403 names who to ask.
 */
/** A step's time in the courier's own format (IST, 24 h): the clock alone today, the day and the clock otherwise. */
const IST = "Asia/Kolkata";
const dayOf = (d: Date): string => d.toLocaleDateString("en-CA", { timeZone: IST });
const when = (iso: string, now: Date = new Date()): string => {
  const d = new Date(iso);
  return dayOf(d) === dayOf(now) ? hhmm(iso) : `${d.toLocaleDateString(dateLocale(undefined, "en-GB"), { day: "numeric", month: "short", timeZone: IST })} ${hhmm(iso)}`;
};

/** Where the request's next step is done; the server decides whether this person may. */
const NEXT_STEP: Partial<Record<WireTicket["stage"], { to: "/stores/approve" | "/stores/pick" | "/stores/receive"; label: string }>> = {
  to_approve: { to: "/stores/approve", label: "stores.now.toApprove" },
  to_pick: { to: "/stores/pick", label: "stores.now.toPick" },
  to_receive: { to: "/stores/receive", label: "stores.now.toReceive" },
};
/** The stage's pill: gold while someone has to act, green once delivered, red when it stopped. */
const STAGE_PILL: Record<WireTicket["stage"], "gd" | "on" | "rd" | ""> = {
  to_approve: "gd", to_pick: "gd", to_receive: "gd", delivered: "on", declined: "rd", rejected: "rd", cancelled: "rd", returning: "gd", returned: "",
};

export const StoresTicketTimeline = withStoresDock(function StoresTicketTimeline({ indentId }: { indentId: string }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "ticket", indentId], queryFn: () => getTicket(indentId), retry: false });
  const lang = i18n.language.startsWith("hi") ? "hi" : "en";
  const ticket = q.data?.ticket ?? null;
  const next = ticket === null ? undefined : NEXT_STEP[ticket.stage];
  const steps = q.data === undefined ? [] : courierSteps(q.data.ticket, q.data.timeline, null);
  // While it loads there is no heading yet (#1154 D6 reads the page's one h1 as soon as it appears: it names the request).
  if (q.data === undefined && !q.isError) {
    return (
      <div className="pp sw" data-lang={lang} data-testid="stores-timeline" aria-busy="true">
        <div className="sw-body"><main className="sw-main"><div className="sw-empty">{t("stores.requests.loading")}</div></main></div>
      </div>
    );
  }
  return (
    <div className="pp sw" data-lang={lang} data-testid="stores-timeline">
      <div className="sw-body">
        <main className="sw-main">
          <div className="sw-head">
            <h1>{ticket === null ? t("stores.ticket.timelineTitle") : requestLabel(ticket.indentNo, i18n.language)}</h1>
            {ticket !== null && <span className={`sw-pill ${STAGE_PILL[ticket.stage]}`} data-testid="timeline-stage">{t(`stores.ticket.stage.${ticket.stage}`)}</span>}
            <span className="grow" />
            <StoresHelp screen="request" />
          </div>
          <StoresFind />
          {q.isError || q.data === undefined || ticket === null ? <Refusal error={q.error} indentId={indentId} />
            : (
              <>
                <div className="rq-where">
                  <span>{t("stores.floor.request.sub", { ward: ticket.department.name, shelf: ticket.shelf.name, store: ticket.source.name })}</span>
                  {next !== undefined && <Link to={next.to} search={{ ticket: ticket.id }} className="sw-btn pri">{t(next.label)}</Link>}
                </div>
                {/* #1154 (D6): the one place the full number shows — for the file, a phone call to another store, the auditor. */}
                <span data-testid="timeline-full-no" className="rq-full">{t("stores.ticket.fullNo", { no: ticket.indentNo })}</span>
                <div className="rq-body">
                  <section className="rq-card" aria-label={t("stores.requests.whereTag")}>
                    <div className="db" data-testid="courier">
                      <span className="tag" style={{ marginBottom: 10 }}>{t("stores.requests.whereTag")}</span>
                      <RequestCourier steps={steps} />
                    </div>
                    <RequestLines ticket={ticket} />
                  </section>
                  <section className="rq-card" aria-label={t("stores.floor.request.everyStep")} data-testid="every-step">
                    <div className="db" style={{ paddingBottom: 4 }}><span className="tag">{t("stores.floor.request.everyStep")}</span></div>
                    {q.data.timeline.steps.map((s, i) => <TimelineStep key={`${s.step}-${String(i)}`} s={s} />)}
                  </section>
                </div>
              </>
            )}
        </main>
      </div>
    </div>
  );
});

/**
 * Audit fix F4 (#1154): "Not your department" only for the server's 403 (`timeline.ts` `not_permitted`), naming who to
 * ask; an unknown request is its 404 `unknown_ticket`; any other failure is a load that failed, never a refusal.
 */
function Refusal({ error, indentId }: { error: unknown; indentId: string }): React.ReactElement {
  const { t } = useTranslation();
  const code = storesErrorCode(error);
  const status = error instanceof ApiError ? error.status : null;
  const refused = code === "not_permitted";
  const ask = useQuery({ queryKey: ["stores", "who-to-ask", { indentId }], queryFn: () => whoToAsk({ indentId }), retry: false, enabled: refused });
  const names = (ask.data?.ask ?? []).map((p) => p.name).join(", ");
  return (
    <div className="sw-card" data-testid="timeline-refused" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
      <strong>{t(refused ? "stores.ticket.notYourDept" : status === 404 ? "stores.ticket.notFound" : status === null ? "stores.ticket.offline" : "stores.err.loadFailed")}</strong>
      {refused && ask.data !== undefined && names !== "" && <span>{`${t("stores.ux.ask", { names })} · ${ask.data.department.name}`}</span>}
      <button type="button" className="sw-btn" onClick={() => window.history.back()}>{t("stores.shelf.back")}</button>
    </div>
  );
}

/**
 * UX pass (walk finding 8) — one step in full: what, when (the day too when not today), who with their role in words (a
 * role with no word here is left off rather than shown as its key), from → to, and per line asked / approved / issued.
 */
function TimelineStep({ s }: { s: WireTimelineStep }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const role = s.who?.roles.find((r) => i18n.exists(`stores.ux.role.${r}`));
  const who = [s.who === null ? null : `${s.who.name}${role === undefined ? "" : ` (${t(`stores.ux.role.${role}`)})`}`,
    s.from === null ? null : `${s.from.name}${s.to === null ? "" : ` → ${s.to.name}`}`].filter((x) => x !== null).join(" · ");
  return (
    <div className="rq-step" data-testid={`step-${s.step}`}>
      <div className="top">
        <strong>{t(`stores.ticket.step.${s.step}`)}{s.forHod ? ` · ${t("stores.ticket.forHod")}` : ""}</strong>
        <span className="n">{when(s.at)}</span>
        <span className="n">{s.minutes === null ? "" : `${String(s.minutes)} m`}</span>
      </div>
      {who !== "" && <span className="s">{who}</span>}
      {s.lines.map((l) => (
        <span key={l.itemId} data-testid={`step-line-${l.itemId}`} className="ln">
          {[l.itemName, t("stores.ux.askedN", { n: l.asked }), l.approved === null ? null : t("stores.ux.approvedN", { n: l.approved }),
            l.issued === null ? null : t("stores.ux.issuedN", { n: l.issued })].filter((x) => x !== null).join(" · ")}
        </span>
      ))}
      {s.note !== null && <span className="s">{s.note}</span>}
      {s.phoneAt != null && s.recordedAt != null && (
        <span data-testid="step-synced-late" className="s">{`${t("stores.ticket.syncedLate")} · ${when(s.phoneAt)} → ${when(s.recordedAt)}`}</span>
      )}
    </div>
  );
}
