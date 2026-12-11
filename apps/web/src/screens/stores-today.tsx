import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { PaperScreen } from "../components/paper-screen";
import { StoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresGuideFrame, StoresHelp } from "../components/stores/stores-guide";
import { useAuth } from "../lib/auth";
import { STORES_MASTERS, mayToday } from "../lib/stores-links";
import { getToday } from "../lib/stores-api";
import { requestLabel } from "../lib/stores-request";
import { StoresDesk } from "./stores-desk";
import "./stores-work.css";
import type { StoresTodayKind, WireStoresToday, WireTodayJob, WireTodaySetup } from "@hmis/contracts";

/**
 * #1154 (spec item 3, slice R2) — TODAY: the board's Main artboard (store manager), 1:1 in the house frame.
 *
 * `/stores` for the materials head and the storekeeper (a department's `/stores` stays their shelves). One work list
 * across requests to approve, to pick, on the way and stuck, running low at the central store, goods arriving, counts
 * due and — for whoever reads the paying desk — bills on hold (`GET /stores/today`, composed on the server from the
 * tower's cards and the reads that already exist). Chips with live counts are the filter: gold only when a job of the
 * store's own waits (To pick, Stuck, Running low) and its count is above 0. A row opens its record: a request opens its
 * drawer on Requests (`/stores/requests?r=`, R3) for the tower's readers — anyone else keeps the pick list on a request
 * to pick and the timeline on any other — a low item its Stock drawer, a PO the buying desk, a held bill the paying desk.
 * The setup checklist sits beside the list for the materials head until every step is done; the tiles show only figures
 * that have a source ("Delivered same shift" has none yet, so it is not drawn).
 *
 * "+ Receive goods" and "Count the store" (R3, spec item 6) open the Stores screens for both, each for whoever its menu
 * row is for (`router.tsx` NAV: Receive goods `materials.grn.capture` or `stores.grn.qc`; Counts `materials.counts.manage`
 * or `materials.stock.issue`). On a phone the second button folds away, as on Stock (`stores-work.css`).
 *
 * The storekeeper's Today opens on To pick (the board's Menus artboard: "first what needs me now").
 */
type Chip = "all" | StoresTodayKind;
/** The chips a job of the store's own waits behind: gold when above 0 (the board's Main artboard). */
const WARN: ReadonlySet<StoresTodayKind> = new Set(["to_pick", "stuck", "running_low"]);

/** `/stores`: Today for the materials head and the storekeeper; everyone else's own shelves and links. */
export function StoresHome(): React.ReactElement {
  const { can } = useAuth();
  return mayToday(can) ? <StoresToday /> : <StoresDesk />;
}

export function waitWords(t: TFunction, minutes: number): string {
  if (minutes < 60) return t("stores.today.min", { n: minutes });
  if (minutes < 24 * 60) return t("stores.today.hours", { h: Math.floor(minutes / 60), m: minutes % 60 });
  return t("stores.today.days", { count: Math.floor(minutes / (24 * 60)) });
}

const lastsWords = (t: TFunction, days: number | null): string | null =>
  days === null ? null : days < 1 ? t("stores.today.lastsLess") : t("stores.today.lasts", { count: days });

type Row = { kind: string; what: string; sub: string; age: string; ageGold: boolean; state: string; tone: "gd" | "rd" | "gr" | ""; hot: boolean; to: LinkTo | null; find: string };
type LinkTo =
  | { to: "/stores/requests"; search: { r: string } }
  | { to: "/stores/pick"; search: { ticket: string } }
  | { to: "/stores/tickets/$indentId"; params: { indentId: string } }
  | { to: "/stores/stock"; search: { item: string } }
  | { to: "/stores/receive-goods"; search: { po: string } }
  | { to: "/stores/counts" }
  | { to: "/stores/pay"; search: { bill: string } };

/** `board`: the person reads the Requests board (`stores.tower.read`), so a request opens its drawer there. */
function rowOf(t: TFunction, lang: string, j: WireTodayJob, board: boolean): Row {
  const kind = t(`stores.today.kind.${j.kind}`);
  if ("ticket" in j) {
    const k = j.ticket;
    const names = k.lines.map((l) => l.name);
    const what = k.lines.length === 1
      ? `${k.department} · ${k.lines[0]!.name} × ${String(k.lines[0]!.qty)}`
      : `${k.department} · ${t("stores.today.more", { names: names.slice(0, 2).join(", "), count: k.lines.length })}`;
    const req = requestLabel(k.indentNo, lang);
    const extra = j.kind === "to_approve" || (j.kind === "stuck" && k.under === "requested") ? t("stores.today.sub.waitsHod")
      : j.kind === "on_the_way" || (j.kind === "stuck" && k.under === "in_transit") ? (k.holder === null ? t("stores.today.sub.onItsWay") : t("stores.today.sub.has", { name: k.holder.name }))
      : k.under === "picking" && k.holder !== null ? t("stores.today.sub.picking", { name: k.holder.name })
      : k.under === "delivered" ? t("stores.today.sub.delivered")
      : k.priority !== "routine" ? t(`stores.today.sub.${k.priority}`) : null;
    const state = j.kind === "stuck"
      ? t(`stores.today.state.${k.clock === "approval" ? "notApproved" : k.clock === "pick" ? "notPicked" : k.clock === "short" ? "shortOpen" : k.clock === "review" ? "reviewDue" : "notDelivered"}`)
      : j.kind === "to_pick" ? t(k.under === "picking" ? "stores.today.state.picking" : "stores.today.state.approved")
      : j.kind === "to_approve" ? t("stores.today.state.withHod") : t("stores.today.state.inTransit");
    return {
      kind, what, sub: extra === null ? req : `${req} · ${extra}`, age: waitWords(t, j.minutes), ageGold: j.kind === "stuck", state,
      tone: j.kind === "stuck" ? "gd" : j.kind === "to_pick" ? "gr" : "", hot: j.kind === "stuck",
      to: board ? { to: "/stores/requests", search: { r: j.refId } }
        : j.kind === "to_pick" ? { to: "/stores/pick", search: { ticket: j.refId } } : { to: "/stores/tickets/$indentId", params: { indentId: j.refId } },
      find: `${k.indentNo} ${req} ${k.department} ${names.join(" ")} ${k.holder?.name ?? ""}`,
    };
  }
  if (j.kind === "running_low") {
    const i = j.item;
    return {
      kind, what: i.name, sub: t("stores.today.left", { n: i.onHand, from: i.reorderBase, to: i.maxBase }), age: lastsWords(t, i.lastsDays) ?? "—", ageGold: true,
      state: t(i.out ? "stores.today.state.out" : "stores.today.state.orderNow"), tone: i.out ? "rd" : "gd", hot: false,
      to: { to: "/stores/stock", search: { item: j.refId } }, find: `${i.name} ${i.code}`,
    };
  }
  if (j.kind === "arriving") {
    const p = j.po;
    const date = p.expected === null ? null : new Date(`${p.expected}T12:00:00+05:30`).toLocaleDateString(lang.startsWith("hi") ? "hi-IN" : "en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
    const today = p.expected !== null && p.daysLate === 0 && p.expected === new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    return {
      kind, what: t("stores.today.poLines", { po: p.poNo, count: p.lines, vendor: p.vendor }),
      sub: p.daysLate > 0 ? t("stores.today.late", { count: p.daysLate }) : date === null ? t("stores.today.noDate") : today ? t("stores.today.dueToday") : t("stores.today.dueOn", { date }),
      age: today ? t("stores.today.today") : (date ?? "—"), ageGold: p.daysLate > 0,
      state: t(p.daysLate > 0 ? "stores.today.state.late" : "stores.today.state.expected"), tone: p.daysLate > 0 ? "gd" : "", hot: false,
      to: { to: "/stores/receive-goods", search: { po: j.refId } }, find: `${p.poNo} ${p.vendor}`,
    };
  }
  if (j.kind === "count_due") {
    return {
      kind, what: t("stores.today.countWhat", { place: j.count.place }), sub: t(`stores.today.${j.count.status}`), age: waitWords(t, j.minutes), ageGold: false,
      state: t(j.count.status === "submitted" ? "stores.today.state.toReview" : "stores.today.state.due"), tone: "gd", hot: false, to: { to: "/stores/counts" }, find: j.count.place,
    };
  }
  const h = j.hold;
  return {
    kind, what: t("stores.today.holdWhat", { no: h.billNo, vendor: h.vendor }), sub: t(`stores.paying.hold.${h.kind}`, { defaultValue: h.kind }), age: waitWords(t, j.minutes), ageGold: false,
    state: t("stores.today.state.onHold"), tone: "gd", hot: false, to: { to: "/stores/pay", search: { bill: h.billId } }, find: `${h.billNo} ${h.vendor}`,
  };
}

const matches = (needle: string, hay: string): boolean => needle === "" || hay.toLowerCase().includes(needle);

export function StoresToday(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const keeper = !can(STORES_MASTERS) && can("materials.stock.issue");
  const board = can("stores.tower.read");
  const mayReceive = can("materials.grn.capture") || can("stores.grn.qc");
  const mayCount = can("materials.counts.manage") || can("materials.stock.issue");
  const q = useQuery({ queryKey: ["stores", "today"], queryFn: getToday, refetchInterval: 60_000, retry: false });
  const [chip, setChip] = useState<Chip>(keeper ? "to_pick" : "all");
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef);

  const data: WireStoresToday | undefined = q.data;
  const rows = useMemo(() => (data?.jobs ?? []).map((j) => ({ job: j, row: rowOf(t, i18n.language, j, board) })), [data, t, i18n.language, board]);
  const needle = query.trim().toLowerCase();
  const found = rows.filter((r) => matches(needle, `${r.row.find} ${r.row.what} ${r.row.sub}`));
  const counts = new Map<Chip, number>([["all", found.length]]);
  for (const r of found) counts.set(r.job.kind, (counts.get(r.job.kind) ?? 0) + 1);
  const shown = chip === "all" ? found : found.filter((r) => r.job.kind === chip);
  const moving = (data?.jobs ?? []).filter((j) => j.kind === "on_the_way").length;
  const kinds: Chip[] = ["all", ...(data?.kinds ?? [])];

  return (
    <PaperScreen testId="stores-today" style={{ padding: "22px clamp(16px, 2vw, 24px) 0", gap: 16, maxWidth: "100%", boxSizing: "border-box", overflowX: "clip" }}>
      <StoresGuideFrame>
      <div className="stw">
        <div className="stw-head">
          <div className="stw-title">
            <h1>{t("stores.today.title")}</h1>
            {data !== undefined && (
              <span data-testid="today-sub">
                {[data.store?.name, t("stores.today.jobs", { count: data.jobs.length }), moving > 0 ? t("stores.today.moving", { n: moving }) : null].filter((x) => x !== null && x !== undefined).join(" · ")}
              </span>
            )}
          </div>
          <span className="grow" />
          {mayCount && <Link to="/stores/counts" className="stw-btn" data-testid="today-count">{t("stores.counts.start")}</Link>}
          {mayReceive && <Link to="/stores/receive-goods" className="stw-btn pri" data-testid="today-receive" data-tour="stores-receive-goods">{`+ ${t("stores.goodsIn.title")}`}</Link>}
          <StoresHelp screen="today" />
        </div>

        <div className="stw-find">
          <label className="stw-search">
            <span className="sr-only">{t("stores.today.searchLabel")}</span>
            <SearchIcon />
            <input ref={searchRef} className="stw-bare" type="search" autoComplete="off" data-testid="today-search" placeholder={t("stores.today.search")} value={query}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query !== "") { e.stopPropagation(); setQuery(""); } }} />
            <span className="kb" aria-hidden="true">/</span>
          </label>
        </div>

        <div className="stw-chips" role="group" aria-label={t("stores.today.chips")}>
          {kinds.map((k) => {
            const n = counts.get(k) ?? 0;
            return (
              <button key={k} type="button" className={k !== "all" && WARN.has(k) && n > 0 ? "stw-chip warn" : "stw-chip"} aria-pressed={chip === k}
                data-testid={`today-chip-${k}`} data-tour={`today-chip-${k}`} onClick={() => setChip(k)}>
                {t(`stores.today.chip.${k}`)}<b>{n}</b>
              </button>
            );
          })}
        </div>

        <div className="stw-body">
          <section className="stw-list" aria-label={t("stores.today.title")} data-tour="today-list">
            <div className="stw-grid stw-colhead">
              <span>{t("stores.today.col.job")}</span><span>{t("stores.today.col.what")}</span><span>{t("stores.today.col.waiting")}</span><span>{t("stores.today.col.state")}</span>
            </div>
            <div className="stw-rows" data-testid="today-rows">
              {q.isError ? <p className="stw-empty" role="alert">{t("stores.today.failed")}</p>
                : data === undefined ? <p className="stw-empty">{t("app.loading")}</p>
                : data.jobs.length === 0 ? (
                  <StoresEmpty text={t("stores.today.empty")} hint={t("stores.today.emptyHint")}
                    action={<Link to="/stores/stock" className="gd-empty-act">{t("stores.today.emptyAct")}</Link>} />
                )
                : shown.length === 0 ? (
                  <StoresEmpty text={t("stores.today.noMatch")}
                    action={<button type="button" className="gd-empty-act" onClick={() => { setQuery(""); setChip("all"); }}>{t("stores.today.showAll")}</button>} />
                )
                : shown.map(({ job, row }, i) => <JobRow key={job.id} id={job.id} row={row} tour={shown.findIndex((x) => x.job.kind === job.kind) === i ? `today-row-${job.kind}` : undefined} />)}
            </div>
            {data !== undefined && data.jobs.length > 0 && (
              <div className="stw-foot" data-testid="today-shown">{t("stores.today.shown", { n: shown.length, total: data.jobs.length })}</div>
            )}
          </section>
          {data !== undefined && (
            <aside className="stw-aside">
              {data.setup !== null && <SetupCard setup={data.setup} />}
              <Tiles data={data} />
            </aside>
          )}
        </div>
      </div>
      </StoresGuideFrame>
      <StoresDock />
    </PaperScreen>
  );
}

function JobRow({ id, row, tour }: { id: string; row: Row; tour?: string }): React.ReactElement {
  const cells = (
    <>
      <span className="stw-kind">{row.kind}</span>
      <span className="stw-what"><b>{row.what}</b><span>{row.sub}</span></span>
      <span className={row.ageGold ? "stw-age gd" : "stw-age"}>{row.age}</span>
      <span><span className={`stw-pill ${row.tone}`}>{row.state}</span></span>
    </>
  );
  const cls = row.hot ? "stw-grid stw-row hot" : "stw-grid stw-row";
  if (row.to === null) return <div className={cls} data-testid={`today-row-${id}`} data-tour={tour}>{cells}</div>;
  return <Link {...row.to} className={cls} data-testid={`today-row-${id}`} data-tour={tour}>{cells}</Link>;
}

function SetupCard({ setup }: { setup: WireTodaySetup }): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const steps: { key: string; label: string; done: boolean; to: "/stores/setup" | "/stores/bulk" | "/admin/users" | null; search?: { tab: string } }[] = [
    { key: "groups", label: t("stores.today.setup.groups"), done: setup.categories > 0, to: "/stores/setup", search: { tab: "categories" } },
    { key: "central", label: t("stores.today.setup.central"), done: setup.centralStore, to: "/stores/bulk" },
    { key: "items", label: t("stores.today.setup.items", { n: setup.items }), done: setup.items > 0, to: "/stores/bulk" },
    { key: "shelves", label: t("stores.today.setup.shelves", { n: setup.shelves.done, total: setup.shelves.of }), done: setup.shelves.done >= setup.shelves.of, to: "/stores/setup", search: { tab: "shelves" } },
    { key: "staff", label: t("stores.today.setup.staff"), done: setup.staff.storekeepers > 0 && setup.staff.shelfKeepers > 0, to: can("auth.users.manage") ? "/admin/users" : null },
  ];
  const done = steps.filter((s) => s.done).length;
  const next = steps.findIndex((s) => !s.done);
  return (
    <div className="stw-card" data-testid="today-setup" data-tour="today-setup">
      <div className="stw-card-head"><strong>{t("stores.today.setup.title")}</strong><span>{t("stores.today.setup.done", { n: done, total: steps.length })}</span></div>
      <div className="stw-progress"><i style={{ width: `${String(Math.round((100 * done) / steps.length))}%` }} /></div>
      {steps.map((s, i) => {
        const inner = (
          <>
            <span className={`dot ${s.done ? "done" : i === next ? "next" : "later"}`} aria-hidden="true">{s.done ? "✓" : String(i + 1)}</span>
            <span className="t">{s.label}</span>
            {!s.done && s.to !== null && <span className="cta">{t(i === next ? "stores.today.setup.continue" : "stores.today.setup.open")}</span>}
          </>
        );
        if (s.done || s.to === null) return <div key={s.key} className={s.done ? "stw-step done" : "stw-step"} data-testid={`setup-${s.key}`}>{inner}</div>;
        return <Link key={s.key} to={s.to} {...(s.search === undefined ? {} : { search: s.search })} className="stw-step" data-testid={`setup-${s.key}`}>{inner}</Link>;
      })}
    </div>
  );
}

function Tiles({ data }: { data: WireStoresToday }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div className="stw-card" aria-label={t("stores.today.tiles.label")} data-testid="today-tiles">
      <div className="stw-tiles">
        <div className="stw-tile"><span>{t("stores.today.tiles.requestsToday")}</span><b>{data.tiles.requestsToday}</b></div>
        <div className="stw-tile"><span>{t("stores.today.tiles.runningLow")}</span><b className={data.tiles.runningLow > 0 ? "gd" : undefined}>{t("stores.today.tiles.items", { count: data.tiles.runningLow })}</b></div>
        {data.tiles.givenAndReceivedPct !== null && (
          <div className="stw-tile"><span>{t("stores.today.tiles.givenReceived")}</span><b>{`${String(data.tiles.givenAndReceivedPct)}%`}</b></div>
        )}
      </div>
    </div>
  );
}

export function SearchIcon(): React.ReactElement {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" style={{ flex: "none" }}>
      <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />
    </svg>
  );
}

/** "/" puts the cursor in the search box — never while somebody is typing in a field, never behind an open dialog. */
export function useSlashFocus(ref: React.RefObject<HTMLInputElement | null>): void {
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
  }, [ref]);
}
