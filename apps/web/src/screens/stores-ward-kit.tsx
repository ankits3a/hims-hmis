import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { storesErrorCode, whoToAsk } from "../lib/stores-api";
import { requestLabel } from "../lib/stores-request";
import { StoresHelp } from "../components/stores/stores-guide";
import type { StoresScreenId } from "../components/stores/stores-guide-data";
import type { WireStoresShelf } from "@hmis/contracts";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores.css";
import "./stores-ward.css";

/**
 * #1154 phase 2, slice R6 — THE PIECES THE FIVE WARD AND DEPARTMENT SCREENS SHARE (My shelf, Arriving, Ask for stock,
 * Service to confirm, To approve), in the board's Shelf.dc.html look (`stores-ward.css`): the title with the "?", a list
 * search, chips, a quantity with its unit, a state pill, a sheet, a request number that opens its timeline, a refusal
 * that names who to ask. Nothing here reads or writes beyond `who-to-ask`; every screen keeps its own reads and acts.
 */

/** The screen's root classes: paper and pine on this element (`.pp.swd x`), the shared Stores field style (`stores-ui`). */
export const WARD_ROOT = "pp swd stores-ui";
export const wardLang = (language: string): "hi" | "en" => (language.startsWith("hi") ? "hi" : "en");
/** The root's inline style: a phone never scrolls sideways (the older screens' contract, read by their tests). */
export const WARD_STYLE: React.CSSProperties = { maxWidth: "100%", overflowX: "hidden" };

/** A notice after an act; after Send it names the new request, a link to its timeline. */
export type ShelfNotice = { text: string; ticket?: { id: string; indentNo: string } } | null;

/** A shelf's line under the title: "Medicine ward 4B · 4th floor". */
export const shelfLine = (s: Pick<WireStoresShelf, "departmentName" | "departmentCode" | "floorName" | "name">): string =>
  [s.departmentName ?? s.departmentCode, s.floorName ?? s.name].filter((x) => x !== null && x !== "").join(" · ");

/** The title row: the h1, the line under it, and the "?" at the right end (the board's header). */
export function WardHead({ screen, title, sub, tour }: { screen: StoresScreenId; title: string; sub?: string | null; tour?: string }): React.ReactElement {
  return (
    <div className="swd-head" data-tour={tour}>
      <div className="swd-title">
        <h1>{title}</h1>
        {sub !== undefined && sub !== null && sub !== "" && <span className="sub">{sub}</span>}
      </div>
      <StoresHelp screen={screen} />
    </div>
  );
}

/** Search first: a list search (filters in place). `/` focuses it unless the person is typing. */
export function WardSearch({ value, onChange, label, placeholder, testId }: {
  value: string; onChange: (v: string) => void; label: string; placeholder: string; testId?: string;
}): React.ReactElement {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el !== null && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      e.preventDefault();
      ref.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, []);
  return (
    <label className="swd-search">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
      <input ref={ref} type="search" className="in" value={value} aria-label={label} placeholder={placeholder} data-testid={testId}
        onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") onChange(""); }} />
      <span className="kb" aria-hidden="true">/</span>
    </label>
  );
}

/** Chips with live counts: "All 7 · Low 1 · Out 1 · Count due 3". */
export function WardChips<C extends string>({ chips, chosen, onChoose, label, tour }: {
  chips: { key: C; label: string; n: number; tone?: "gd" | "rd" }[]; chosen: C; onChoose: (c: C) => void; label: string; tour?: string;
}): React.ReactElement {
  return (
    <div className="swd-chips" role="group" aria-label={label} data-tour={tour}>
      {chips.map((c) => (
        <button key={c.key} type="button" data-testid={`chip-${c.key}`} aria-pressed={chosen === c.key}
          className={`swd-chip${c.tone !== undefined && c.n > 0 ? ` ${c.tone}` : ""}`} onClick={() => onChoose(c.key)}>
          {c.label} <b>{c.n}</b>
        </button>
      ))}
    </div>
  );
}

/** A stored unit said with its number, in the reader's language: "1 box", "14 pads"; Hindi, "ml", "L", "pcs" as stored. */
export function unitWord(n: number, uom: string, language: string): string {
  const u = uom.trim();
  const asStored = u.length <= 2 || /[A-Z0-9.]/.test(u) || u.endsWith("s");
  if (u === "" || language.startsWith("hi") || n === 1 || asStored) return u;
  if (/(x|z|ch|sh)$/.test(u)) return `${u}es`;
  if (/[^aeiou]y$/.test(u)) return `${u.slice(0, -1)}ies`;
  return `${u}s`;
}

/** A quantity in mono with its unit after it. The number is its own text, so a reader (and a test) finds "12" alone. */
export function Qty({ n, uom }: { n: number; uom: string }): React.ReactElement {
  const { i18n } = useTranslation();
  return <span className="q">{String(n)}<span className="u">{unitWord(n, uom, i18n.language)}</span></span>;
}

/** A request's number, the one way ("Request 0019"), a link to its timeline. */
export function ReqNo({ id, no }: { id: string; no: string }): React.ReactElement {
  const { i18n } = useTranslation();
  return <Link to="/stores/tickets/$indentId" params={{ indentId: id }} className="stores-no no">{requestLabel(no, i18n.language)}</Link>;
}

/** "6 min", "2 h 10 min", "3 days" since an instant (the board's "6 min"). */
export function sinceWords(t: TFunction, iso: string, now: number = Date.now()): string {
  const min = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (min < 60) return t("stores.ward.min", { n: min });
  if (min < 24 * 60) return t("stores.ward.hours", { h: Math.floor(min / 60), m: min % 60 });
  return t("stores.ward.days", { count: Math.floor(min / (24 * 60)) });
}

/** "No connection" while the browser is offline. */
export function WardOffline(): React.ReactElement | null {
  const { t } = useTranslation();
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  useEffect(() => {
    const up = (): void => setOnline(true);
    const down = (): void => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return online ? null : <p role="alert" data-testid="stores-offline" className="swd-said no">{t("stores.ticket.offline")}</p>;
}

/** The refusal words for a request act's server code (approve, decline, receive); anything else is "Could not save". */
export function refusalWords(t: TFunction, e: unknown): string {
  const code = storesErrorCode(e);
  const known: Record<string, string> = {
    own_ticket: "stores.ticket.ownTicket", not_permitted: "stores.ticket.notYourDept", not_approved: "stores.ticket.notApprovedYet",
    indent_not_approved: "stores.ticket.notApprovedYet", reason_required: "stores.ticket.reasonNeeded", more_than_asked: "stores.ticket.onlyDown",
    you_issued_it: "stores.ticket.youIssued", you_carried_it: "stores.ticket.youCarried", not_in_your_hands: "stores.ticket.notInHands",
    transfer_self_receipt: "stores.ticket.youIssued", unknown_ticket: "stores.ticket.notInHands", ambiguous_code: "stores.ticket.scan",
  };
  return t(code !== null && known[code] !== undefined ? known[code] : "stores.shelf.failed");
}

/** A refusal is never a dead end: it names who to ask (the department's HOD, from the server) and offers Back. */
export function WardRefused({ at, testId, title }: { at: { shelfId: string } | { indentId: string }; testId: string; title?: string }): React.ReactElement {
  const { t } = useTranslation();
  const ask = useQuery({ queryKey: ["stores", "who-to-ask", at], queryFn: () => whoToAsk(at), retry: false });
  const names = (ask.data?.ask ?? []).map((p) => p.name).join(", ");
  return (
    <div data-testid={testId} className="swd-card" role="status">
      <div className="ch"><div className="main">
        <span className="who">{title ?? t("stores.ticket.notYourDept")}</span>
        {ask.data !== undefined && names !== "" && <span className="s">{`${t("stores.ux.ask", { names })} · ${ask.data.department.name}`}</span>}
      </div></div>
      <div className="cf"><button type="button" className="swd-sec" onClick={() => window.history.back()}>{t("stores.shelf.back")}</button></div>
    </div>
  );
}

/** Grey rows while the list loads (no words: the board's quiet loading). */
export function WardLoading(): React.ReactElement {
  return <div aria-busy="true" style={{ display: "flex", flexDirection: "column", gap: 8 }}>{[0, 1, 2].map((i) => <div key={i} className="swd-loading" />)}</div>;
}

/**
 * A SHEET: from the foot on a phone, a centred dialog on a desk. Rendered inside the screen (its classes and tests reach
 * it), fixed to the viewport. Escape and the scrim close it; the close button takes the focus.
 */
export function WardSheet({ title, sub, onClose, children, foot, testId, label }: {
  title: React.ReactNode; sub?: React.ReactNode; onClose: () => void; children: React.ReactNode; foot?: React.ReactNode; testId?: string; label: string;
}): React.ReactElement {
  const { t } = useTranslation();
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, [onClose]);
  return (
    <div className="swd-sheet-wrap">
      <div className="swd-scrim" aria-hidden="true" onClick={onClose} />
      <div className="swd-sheet" role="dialog" aria-modal="true" aria-label={label} data-testid={testId}>
        <div className="sh">
          <div className="main"><h2>{title}</h2>{sub !== undefined && <span className="s">{sub}</span>}</div>
          <button ref={close} type="button" className="x" aria-label={t("stores.ward.close")} onClick={onClose}>×</button>
        </div>
        <div className="sb">{children}</div>
        {foot !== undefined && <div className="sf">{foot}</div>}
      </div>
    </div>
  );
}

/** The Stores agent's height, so a bar pinned above it ("Ask for stock") sits right on top of it. */
export function useDockHeight(): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const dock = document.querySelector<HTMLElement>('[data-testid="stores-dock"]');
    if (dock === null) return undefined;
    const measure = (): void => setH(dock.offsetHeight);
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(dock);
    return () => { ro?.disconnect(); };
  }, []);
  return h;
}

/** A person's search over a list's words: every typed word must appear (case and spacing ignored). */
export function matchesWords(query: string, ...hay: (string | null | undefined)[]): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const text = hay.filter((x): x is string => typeof x === "string").join(" ").toLowerCase();
  return q.split(/\s+/).every((w) => text.includes(w));
}
