import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresHelp } from "../components/stores/stores-guide";
import { claimTicket, getTicket, storesErrorCode } from "../lib/stores-api";
import { useAuth } from "../lib/auth";
import { issueSlip, requestBoard } from "../lib/stores-goods-api";
import { printDocumentHere, readPrintSetting } from "../lib/browser-print";
import { requestLabel } from "../lib/stores-request";
import {
  PROBLEM_CHIPS, REQUEST_CHIPS, ageParts, courierSteps, inChip, itemsSummary, matchesRequest, pillOf, shortSentences, stateOf,
} from "./stores-requests-model";
import type { CourierStep, RequestChip } from "./stores-requests-model";
import type { WireRequestRow } from "@hmis/contracts";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-work.css";

/**
 * #1154 (spec item 5, slice R3) — REQUESTS: the board's Request.dc.html. Search first (request no., ward, item or
 * person), chips with live counts, one compact row per request, and a side drawer per request: the courier-style
 * timeline ("where it is · who had it"), what was asked and what was sent with the shorts in plain words, and the
 * issue slip. The list is the control tower's own read (`GET /stores/request-board`); the drawer is the request's
 * (`GET /stores/tickets/:id`, the same read as the full timeline page `/stores/tickets/$indentId`, linked from it).
 */
const hhmm = (iso: string): string =>
  new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });

function useAge(): (minutes: number) => string {
  const { t } = useTranslation();
  return (minutes: number) => {
    const a = ageParts(minutes);
    return a.key === "min" ? t("stores.requests.ageMin", { n: a.n }) : t("stores.requests.ageHours", { h: a.h, m: a.m });
  };
}

export const StoresRequests = withStoresDock(function StoresRequests(): React.ReactElement {
  const { t, i18n } = useTranslation();
  // A deep link (`?r=<request id>`) opens that request's drawer.
  const initial = (useSearch({ strict: false }) as { r?: string }).r;
  const age = useAge();
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<RequestChip>("all");
  const [open, setOpen] = useState<string | null>(initial ?? null);
  const search = useRef<HTMLInputElement>(null);
  const q = useQuery({ queryKey: ["stores", "request-board"], queryFn: requestBoard, refetchInterval: 30_000, retry: false });

  // `/` focuses the search unless the person is typing; Esc closes the drawer, else clears the search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLElement && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT");
      if (e.key === "/" && !typing) { e.preventDefault(); search.current?.focus(); }
      if (e.key === "Escape") { if (open !== null) setOpen(null); else setQuery(""); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const rows = useMemo(() => q.data?.rows ?? [], [q.data]);
  const found = useMemo(() => rows.filter((r) => matchesRequest(r, query)), [rows, query]);
  const shown = found.filter((r) => inChip(r, chip));
  const openRow = rows.find((r) => r.ticket.id === open) ?? null;

  return (
    <div className="pp sw" data-lang={i18n.language.startsWith("hi") ? "hi" : "en"} data-testid="stores-requests">
      <div className="sw-body">
        <main className="sw-main">
          <div className="sw-head">
            <h1>{t("stores.requests.title")}</h1>
            <span className="sub">{t("stores.requests.sub")}</span>
            <span className="grow" />
            <StoresHelp screen="requests" />
          </div>
          <label className="sw-search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5c6f66" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <input ref={search} className="in" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("stores.requests.search")}
              aria-label={t("stores.requests.search")} data-testid="requests-search" />
            <span className="kb" aria-hidden="true">/</span>
          </label>
          <div className="sw-chips" role="group" aria-label={t("stores.requests.chipsLabel")}>
            {REQUEST_CHIPS.map((c) => {
              const n = found.filter((r) => inChip(r, c)).length;
              if ((c === "stuck" || c === "toApprove") && n === 0 && chip !== c) return null;
              return (
                <button key={c} type="button" data-testid={`chip-${c}`} aria-pressed={chip === c}
                  className={`sw-chip${PROBLEM_CHIPS.includes(c) && n > 0 && chip !== c ? " warn" : ""}`} onClick={() => setChip(c)}>
                  {t(`stores.requests.chip.${c}`)}<b>{n}</b>
                </button>
              );
            })}
          </div>
          <section className="sw-list" aria-label={t("stores.requests.title")} data-tour="requests-list">
            {q.isError ? (
              <div className="sw-empty" role="alert">{t(storesErrorCode(q.error) === "not_permitted" ? "stores.requests.notYours" : "stores.err.loadFailed")}</div>
            ) : q.data === undefined ? (
              <div className="sw-empty">{t("stores.requests.loading")}</div>
            ) : shown.length === 0 ? (
              rows.length === 0 ? (
                <StoresEmpty testId="requests-empty" text={t("stores.requests.none")} hint={t("stores.requests.noneHint")}
                  action={<Link to="/stores/stock" className="gd-empty-act">{t("stores.today.emptyAct")}</Link>} />
              ) : (
                <StoresEmpty testId="requests-empty" text={t("stores.requests.noMatch")}
                  action={<button type="button" className="gd-empty-act" onClick={() => { setQuery(""); setChip("all"); }}>{t("stores.today.showAll")}</button>} />
              )
            ) : shown.map((r) => {
              const s = stateOf(r);
              const stuck = r.lane === "stuck";
              return (
                <button key={r.ticket.id} type="button" className="sw-row" data-testid={`request-${r.ticket.id}`} aria-current={open === r.ticket.id}
                  onClick={() => setOpen(r.ticket.id)}>
                  <span className="no">{requestLabel(r.ticket.indentNo, i18n.language)}</span>
                  <span className="who"><span className="w">{r.ticket.department.name}</span><span className="i">{itemsSummary(r.ticket)}</span></span>
                  <span className={`age${stuck ? " late" : ""}`}>{age(r.minutes)}</span>
                  <span className={`sw-pill ${pillOf(s, stuck)}`}>{t(`stores.requests.state.${s}`)}{stuck ? ` · ${t("stores.requests.stuck")}` : ""}</span>
                </button>
              );
            })}
            {q.data !== undefined && rows.length > 0 && (
              <div className="sw-foot" data-testid="requests-foot">{t("stores.requests.shown", { n: shown.length, total: rows.length })}</div>
            )}
          </section>
        </main>
        {openRow !== null && <RequestDrawer row={openRow} onClose={() => setOpen(null)} />}
        {open !== null && openRow === null && q.data !== undefined && <RequestDrawer row={null} indentId={open} onClose={() => setOpen(null)} />}
      </div>
    </div>
  );
});

/** One request: the courier timeline, the lines, the slip. `row` is null for a request no longer on the board. */
function RequestDrawer({ row, indentId, onClose }: { row: WireRequestRow | null; indentId?: string; onClose: () => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const age = useAge();
  const id = row?.ticket.id ?? indentId ?? "";
  const q = useQuery({ queryKey: ["stores", "ticket", id], queryFn: () => getTicket(id), retry: false, refetchInterval: 30_000 });
  const [printing, setPrinting] = useState<"idle" | "busy" | "none">("idle");
  const ticket = q.data?.ticket ?? row?.ticket ?? null;
  const steps: CourierStep[] = ticket === null || q.data === undefined ? [] : courierSteps(ticket, q.data.timeline, row);
  const state = row === null ? null : stateOf(row);
  const stuck = row?.lane === "stuck";
  const porter = row !== null && state === "onTheWay" ? (ticket?.custody?.holder ?? row.holder) : null;
  const sentences = ticket === null ? [] : shortSentences(ticket);
  // #1154 R5 (coordinator): a storekeeper on an approved request starts picking from here — the pick list's own claim,
  // then the pick list on this request (Issue prints the slip there), so the to-pick row is no tap longer than before.
  const { can } = useAuth();
  const navigate = useNavigate();
  const [claiming, setClaiming] = useState<"idle" | "busy" | "refused">("idle");
  const mayPick = state === "toPick" && can("materials.stock.issue");
  const startPicking = (): void => {
    setClaiming("busy");
    claimTicket(id)
      .then(() => navigate({ to: "/stores/pick", search: { ticket: id } }))
      .catch(() => setClaiming("refused"));
  };

  const print = (): void => {
    if (readPrintSetting().mode === "relay") return;
    setPrinting("busy");
    void issueSlip(id).then((doc) => {
      if (doc === null) { setPrinting("none"); return; }
      setPrinting("idle");
      void printDocumentHere(doc);
    }).catch(() => setPrinting("none"));
  };

  return (
    <aside className="sw-drawer" aria-label={ticket === null ? t("stores.requests.title") : requestLabel(ticket.indentNo, i18n.language)} data-testid="request-drawer">
      <div className="dh">
        <div className="top">
          <h2>{ticket === null ? "…" : requestLabel(ticket.indentNo, i18n.language)}</h2>
          {state !== null && row !== null && (
            <span className={`sw-pill ${pillOf(state, stuck)}`} data-testid="drawer-state">{`${t(`stores.requests.state.${state}`)} · ${age(row.minutes)}`}</span>
          )}
          <button type="button" className="x" aria-label={t("stores.requests.close")} onClick={onClose}>×</button>
        </div>
        {ticket !== null && (
          <span className="dim">
            {t("stores.requests.fromTo", { ward: ticket.department.name, store: ticket.source.name })}
            {ticket.priority !== "routine" ? ` · ${t(`stores.requests.priority.${ticket.priority}`)}` : ""}
          </span>
        )}
      </div>

      <div className="db" data-testid="courier">
        <span className="tag" style={{ marginBottom: 10 }}>{t("stores.requests.whereTag")}</span>
        {q.isError && <span className="dim" role="alert">{t(storesErrorCode(q.error) === "not_permitted" ? "stores.requests.notYours" : "stores.err.loadFailed")}</span>}
        {steps.map((s, i) => {
          const nextStep = steps[i + 1];
          const lineClass = nextStep === undefined ? "end" : s.state === "done" && nextStep.state === "done" ? "done" : s.state === "done" && nextStep.state === "now" ? "toNow" : "";
          return (
            <div key={s.key} className={`sw-step ${s.state}`} data-testid={`courier-${s.key}`} data-state={s.state}>
              <div className="rail"><span className={`dot ${s.state}`} /><span className={`line ${lineClass}`} /></div>
              <div className="txt">
                <span className="what">{t(`stores.requests.step.${s.what.key}`, s.what.values)}</span>
                {s.who !== null && (
                  <span className="by">{t(`stores.requests.by.${s.who.key}`, {
                    ...s.who.values,
                    ...(typeof s.who.values?.via === "string" ? { via: t(`stores.requests.by.${s.who.values.via}`) } : {}),
                  })}</span>
                )}
              </div>
              <span className="when">{s.now ? t("stores.requests.now") : s.at === null ? "" : hhmm(s.at)}</span>
            </div>
          );
        })}
      </div>

      {ticket !== null && (
        <div className="sw-lines" data-testid="asked-sent">
          <span className="tag">{t("stores.requests.linesTag")}</span>
          <div className="g h"><span>{t("stores.requests.col.item")}</span><span style={{ textAlign: "right" }}>{t("stores.requests.col.asked")}</span><span style={{ textAlign: "right" }}>{t("stores.requests.col.sent")}</span></div>
          {ticket.lines.map((l) => {
            const want = l.qtyApproved ?? l.qtyBase;
            const sent = l.qtyIssued;
            const cls = sent === null ? "" : sent === 0 && want > 0 ? "none" : sent < l.qtyBase ? "short" : "";
            return (
              <div key={l.lineIdx} className="g l" data-testid={`line-${l.lineIdx}`}>
                <span>{l.itemName}</span><span className="n">{l.qtyBase}</span><span className={`n ${cls}`}>{sent === null ? "—" : sent}</span>
              </div>
            );
          })}
          {sentences.map((s, i) => <span key={i} className="sw-note" data-testid="short-sentence">{t(`stores.requests.sentence.${s.key}`, s.values)}</span>)}
        </div>
      )}

      <div className="df">
        {mayPick && (
          <button type="button" className="sw-btn pri" data-testid="start-picking" disabled={claiming === "busy"} onClick={startPicking}>{t("stores.ticket.claim")}</button>
        )}
        {claiming === "refused" && <span className="dim" role="status">{t("stores.ticket.takenByAnother")}</span>}
        {ticket?.status === "issued" && (
          <button type="button" className="sw-btn" data-testid="print-slip" disabled={printing === "busy"} onClick={print}>{t("stores.requests.printSlip")}</button>
        )}
        {porter != null && <span className="sw-btn" data-testid="porter-name" style={{ cursor: "default" }}>{t("stores.requests.porter", { name: porter.name })}</span>}
        {ticket !== null && (
          <Link to="/stores/tickets/$indentId" params={{ indentId: ticket.id }} className="sw-btn" data-testid="full-history">{t("stores.requests.fullHistory")}</Link>
        )}
        {printing === "none" && <span className="dim" role="status">{t("stores.requests.noSlip")}</span>}
      </div>
    </aside>
  );
}
