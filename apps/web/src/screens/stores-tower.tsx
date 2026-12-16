import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api";
import { getTower, getTowerSummary } from "../lib/stores-api";
import { StoresDock, StoresScreen } from "../components/stores/stores-screen";
import { StoresFind, StoresGuideFrame, StoresHelp, StoresTitleRow } from "../components/stores/stores-guide";
import { requestLabel } from "../lib/stores-request";
import "./stores.css";
import type { StoresTowerLane, WireRedCard, WireTowerCard, WireTowerView } from "@hmis/contracts";

/**
 * STORES S3 (#1113) — `/stores/tower`, THE CONTROL TOWER (spec "## Screens").
 *
 * A 16:9 wall (designed at 1920 × 1080, fits 1366 × 768 with no vertical scroll): the red-card strip on top (at
 * most 8, oldest first: what · where · clock), six lanes in the middle, the floor map on the right, the numbers
 * strip at the foot (spend only when the server sent it, i.e. for `stores.spend.read`). The screen is one
 * viewport-high box that hides overflow: a lane shows the cards that fit and says how many more, so the page can
 * never grow a scroll. Every status is a word; colour only repeats it.
 *
 * It refreshes every 15 s and keeps the last board with "Offline" when a refresh fails. Each hour the whole board
 * moves a few pixels so nothing burns into a wall screen. The wall has no primary button.
 *
 * At phone width (< 700 px) it is the owner's one line instead: "3 stuck · 4B, OT", and See stuck.
 *
 * #1154 (R10): the house look, as Today (paper and pine; `stores.css` `.stores-tower`): white panels and cards, a state word
 * in a pill (gold attention, red out, pine done), "Request 0019" on every card, plain words for the clocks and the numbers,
 * and no title cut at 1366 (a long name wraps). Every request card — a lane's, a red card's, the phone's stuck list — opens
 * that request's drawer on Requests (`/stores/requests?r=`), where its courier timeline and lines are.
 */
/**
 * The six lanes in board order (`STORES_TOWER_LANES` in the contracts). Spelled here because the web imports only
 * TYPES from `@hmis/contracts` (its built entry is CommonJS, which the browser bundle does not load).
 */
const LANES: readonly StoresTowerLane[] = ["requested", "approved", "picking", "in_transit", "delivered", "stuck"];
const REFRESH_MS = 15_000;
const PHONE_MAX = 700;
/** Header 52 + red strip 92 + numbers 84 + gaps and padding 52 + a lane's own header 40 + the Stores dock 46 and its gap 10. */
const CHROME_PX = 376;
const CARD_PX = 58;
const RED_MAX = 8;
/** The "+N more" line under a full lane. */
const MORE_PX = 22;

/**
 * How many cards a lane's body holds, measured on the body itself (a ResizeObserver), so a lane is filled to its
 * real height. Before the first measurement — and in a test DOM with no layout — the viewport estimate stands.
 */
function useFit(estimate: number): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { setHeight(el.clientHeight); });
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => { ro.disconnect(); };
  }, []);
  if (height <= 0) return [ref, estimate];
  // 8 px of bottom padding; each card is CARD_PX with its gap.
  return [ref, Math.max(1, Math.floor((height - 8 + 6) / CARD_PX))];
}

/** Colour is state only (the house rule): a lane in the flow is quiet; Delivered is done (pine); Stuck wants attention (gold). */
const TONE: Record<StoresTowerLane, string> = {
  requested: "var(--tw-quiet)", approved: "var(--tw-quiet)", picking: "var(--tw-quiet)", in_transit: "var(--tw-quiet)", delivered: "var(--tw-green)", stuck: "var(--tw-amber)",
};
const STATUS_TONE = { ok: "var(--tw-green)", low: "var(--tw-amber)", out: "var(--tw-red)" } as const;
const STATUS_PILL = { ok: "gr", low: "gd", out: "rd" } as const;
/** A red card's word: out of stock, a pass not back, an asset lost or lapsed are red; stuck, short, more than book are gold. */
const RED_PILL: Record<WireRedCard["kind"], "rd" | "gd"> = {
  stuck: "gd", short: "gd", over_book: "gd", out: "rd", pass: "rd", calibration: "rd", amc: "rd", missing: "rd", units_ledger: "gd", no_warning: "rd",
};

function useViewport(): { w: number; h: number } {
  const [v, setV] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const on = (): void => { setV({ w: window.innerWidth, h: window.innerHeight }); };
    window.addEventListener("resize", on);
    return () => { window.removeEventListener("resize", on); };
  }, []);
  return v;
}

type Tr = (key: string, opts?: Record<string, unknown>) => string;
/** Minutes as a wall reads them: "74 min", past two hours "25 h", past two days "3 d". */
export function spanWords(minutes: number, t: Tr): string {
  if (minutes < 120) return t("stores.tower.min", { n: minutes });
  if (minutes < 48 * 60) return t("stores.tower.hours", { n: Math.floor(minutes / 60) });
  return t("stores.tower.days", { n: Math.floor(minutes / 1440) });
}

const refused = (e: unknown): boolean => e instanceof ApiError && e.status === 403;
const last4 = (no: string): string => no.slice(-4);

export function StoresTower(): React.ReactElement {
  const { w } = useViewport();
  // #1154: the phone line sits in the Stores frame above the dock; the wall covers the shell, so it carries the dock itself.
  return w < PHONE_MAX ? <StoresScreen><OwnerSummary /></StoresScreen> : <Wall />;
}

/* ═══════════════════════════════ the wall ═══════════════════════════════ */

function Wall(): React.ReactElement {
  const { t, i18n } = useTranslation();
  // #1154 D7: the wall is a paper-and-pine screen too (`.pp` + `data-lang`), dark tokens and all.
  const lang = i18n.language.startsWith("hi") ? "hi" : "en";
  const { h } = useViewport();
  const q = useQuery({ queryKey: ["stores", "tower"], queryFn: getTower, refetchInterval: REFRESH_MS, retry: false });
  // Anti burn-in: a few pixels each hour, in a small square.
  const hour = new Date().getHours();
  const shift = { x: ((hour % 3) - 1) * 3, y: ((Math.floor(hour / 3) % 3) - 1) * 2 };
  const perLane = Math.max(1, Math.floor((h - CHROME_PX) / CARD_PX));
  const view = q.data;
  const offline = q.isError && !refused(q.error) && view !== undefined;

  const root: React.CSSProperties = {
    // The wall is the whole screen: fixed over the shell, so the page itself never scrolls; "Stores" leads back.
    height: "100vh", overflow: "hidden", boxSizing: "border-box", padding: 12, display: "flex", flexDirection: "column", gap: 10,
    transform: `translate(${String(shift.x)}px, ${String(shift.y)}px)`, position: "fixed", inset: 0, zIndex: 30,
  };

  if (q.isError && refused(q.error)) {
    return (
      <div data-testid="stores-tower" className="pp stores-ui stores-tower" data-lang={lang} style={root}>
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <p data-testid="tower-refused" style={{ fontSize: 24, margin: 0 }}>{t("stores.tower.refused")}</p>
        </div>
        <StoresDock />
      </div>
    );
  }

  return (
    <div data-testid="stores-tower" className="pp stores-ui stores-tower" data-lang={lang} style={root}>
      <StoresGuideFrame>
      <header style={{ display: "flex", alignItems: "center", gap: 16, height: 44, flexShrink: 0 }}>
        <Link to="/stores" className="tw-back">‹ {t("stores.tower.back")}</Link>
        <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700, letterSpacing: "-0.01em", whiteSpace: "nowrap" }}>{t("stores.tower.title")}</h1>
        <span className="tw-dim tw-mono" style={{ fontSize: 13, whiteSpace: "nowrap" }}>
          {view === undefined ? "" : t("stores.tower.updated", { time: new Date(view.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) })}
        </span>
        {offline && <span data-testid="tower-offline" className="tw-badge rd" style={{ fontSize: 13 }}>{t("stores.tower.offline")}</span>}
        <span style={{ flex: 1 }} />
        <div style={{ width: 380, maxWidth: "40%" }}><StoresFind /></div>
        <StoresHelp screen="tower" />
      </header>

      <RedStrip cards={view?.redCards} />

      <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr)) minmax(200px, 240px)", gap: 8 }}>
        {LANES.map((lane) => <Lane key={lane} lane={lane} cards={view?.lanes[lane]} fit={perLane} />)}
        <Floors view={view} />
      </div>

      <Numbers view={view} />
      </StoresGuideFrame>

      {/* #1154: the Stores dock is the wall's last row (it replaced the Ask panel); asking opens its log above it. */}
      <StoresDock />
    </div>
  );
}

function RedStrip({ cards }: { cards: WireRedCard[] | undefined }): React.ReactElement {
  const { t } = useTranslation();
  const shown = (cards ?? []).slice(0, RED_MAX);
  return (
    <section data-testid="tower-redcards" aria-label={t("stores.tower.redStrip")} style={{ minHeight: 84, flexShrink: 0, display: "grid", gridTemplateColumns: `repeat(${String(RED_MAX)}, minmax(0, 1fr))`, gap: 8 }}>
      {cards === undefined && Array.from({ length: 4 }, (_, i) => <div key={i} className="tw-ghost" />)}
      {cards !== undefined && shown.length === 0 && (
        <div className="tw-panel tw-dim" style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", padding: "0 16px", fontSize: 16 }}>{t("stores.tower.noRed")}</div>
      )}
      {shown.map((c) => <RedCard key={c.id} card={c} />)}
    </section>
  );
}

function RedCard({ card }: { card: WireRedCard }): React.ReactElement {
  const { t, i18n } = useTranslation();
  // #1154 (D6): a request (stuck, short) reads "Request 0019"; a pass or an asset keeps its last four digits.
  const what = card.indentId !== null && /^MIN\d+$/.test(card.what) ? requestLabel(card.what, i18n.language)
    : /^[A-Z]{1,4}\d{10}$/.test(card.what) ? last4(card.what) : card.what;
  const body = (
    <>
      {/* Audit fix F7 (#1154): the word is never cut ("O…" at 1366); the title row wraps to a second line instead. */}
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "2px 6px", minWidth: 0 }}>
        <span className={`tw-badge ${RED_PILL[card.kind]}`} style={{ whiteSpace: "nowrap", flexShrink: 0 }}>{t(`stores.tower.red.${card.kind}`)}</span>
        <b style={{ fontSize: 15, lineHeight: 1.2, minWidth: 0, overflowWrap: "anywhere" }}>{what}</b>
      </div>
      {/* #1154 R10: the place wraps (two lines at most) rather than being cut at 1366. */}
      <div style={{ fontSize: 13, minWidth: 0, overflowWrap: "anywhere", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{card.where}</div>
      <div className="tw-dim tw-mono" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
        {card.clock === null ? "" : `${t(`stores.tower.clock.${card.clock}`)} · `}{spanWords(card.minutes, t)}
      </div>
    </>
  );
  const style: React.CSSProperties = {
    padding: "6px 10px", height: "100%", boxSizing: "border-box", ["--tw-tone" as string]: RED_PILL[card.kind] === "gd" ? "var(--tw-amber)" : "var(--tw-red)", minWidth: 0,
  };
  const id = `tower-red-${card.id}`;
  // #1154 R10: a request's red card opens its drawer on Requests.
  if (card.indentId !== null) return <Link to="/stores/requests" search={{ r: card.indentId }} className="tw-card" data-testid={id} style={style}>{body}</Link>;
  if (card.shelfId !== null) return <Link to="/stores/shelf/$shelfId" params={{ shelfId: card.shelfId }} className="tw-card" data-testid={id} style={style}>{body}</Link>;
  return <Link to="/stores/passes" className="tw-card" data-testid={id} style={style}>{body}</Link>;
}

function Lane({ lane, cards, fit }: { lane: StoresTowerLane; cards: WireTowerCard[] | undefined; fit: number }): React.ReactElement {
  const { t } = useTranslation();
  const all = cards ?? [];
  const [body, slots] = useFit(fit);
  // A full lane gives up the room its "+N more" line needs, and no more than that.
  const roomWithMore = Math.max(1, Math.floor(((slots * CARD_PX) - MORE_PX) / CARD_PX));
  const estimate = all.length > slots ? roomWithMore : all.length;
  // #1154 R10: a card whose name wraps is taller than a slot; after drawing, the lane counts the cards that really fit (each
  // card's bottom against the body's, the "+N more" line's room kept) and draws only those — never a card cut at the foot.
  const [cap, setCap] = useState<{ key: string; n: number } | null>(null);
  const capKey = `${String(slots)}:${all.map((c) => c.id).join(",")}`;
  const count = cap !== null && cap.key === capKey ? Math.min(cap.n, estimate) : estimate;
  const shown = all.slice(0, count);
  const more = all.length - shown.length;
  useLayoutEffect(() => {
    const el = body.current;
    if (el === null || el.clientHeight <= 0) return;
    const kids = [...el.querySelectorAll<HTMLElement>(":scope > [data-tw-card]")];
    const bottom = el.clientHeight - 8;
    // With a "+N more" line under the cards, the last card must end above its room too.
    const limit = more > 0 ? bottom - MORE_PX : bottom;
    const overflows = kids.some((k) => k.offsetTop + k.offsetHeight > limit);
    if (!overflows) return;
    const room = bottom - MORE_PX;
    const n = Math.max(1, kids.filter((k) => k.offsetTop + k.offsetHeight <= room).length);
    // Only ever fewer, and only once per count: a lone card taller than the lane stays (one is the floor), and never loops.
    if (n < count) setCap({ key: capKey, n });
  }, [body, capKey, count, more]);
  return (
    <section data-testid={`tower-lane-${lane}`} className="tw-panel" style={{ display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0, overflow: "hidden", borderTop: `3px solid ${TONE[lane]}` }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 6, padding: "8px 10px", minHeight: 40, boxSizing: "border-box", flexShrink: 0 }}>
        {/* #1154 R10: the lane's name is never cut; at 1366 in Hindi it wraps under its count. */}
        <span style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.2, minWidth: 0, overflowWrap: "anywhere" }}>{t(`stores.tower.lane.${lane}`)}</span>
        <span data-testid={`tower-count-${lane}`} className="tw-mono" style={{ fontSize: 24, fontWeight: 600, lineHeight: 1, color: lane === "stuck" && all.length > 0 ? "var(--tw-gold-ink)" : undefined }}>
          {cards === undefined ? "" : all.length}
        </span>
      </div>
      <div ref={body} style={{ position: "relative", display: "flex", flexDirection: "column", gap: 6, padding: "0 8px 8px", minHeight: 0, flex: 1, overflow: "hidden", boxSizing: "border-box" }}>
        {cards === undefined && Array.from({ length: 3 }, (_, i) => <div key={i} className="tw-ghost" style={{ height: CARD_PX - 6 }} />)}
        {cards !== undefined && all.length === 0 && <span className="tw-dim" style={{ padding: "4px 2px", fontSize: 14 }}>{t("stores.tower.none")}</span>}
        {shown.map((c) => <TowerCard key={c.id} card={c} />)}
        {more > 0 && <span className="tw-dim" style={{ padding: "2px 4px", fontSize: 14, fontWeight: 600 }}>{t("stores.tower.more", { n: more })}</span>}
      </div>
    </section>
  );
}

function TowerCard({ card }: { card: WireTowerCard }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const no = requestLabel(card.indentNo, i18n.language);
  const when = card.clock === null ? spanWords(card.minutes, t) : `${t(`stores.tower.clock.${card.clock.kind}`)} ${spanWords(card.clock.minutes, t)}`;
  // Audit fix F7 (#1154): a card grows past its slot when its title wraps, rather than cutting "Emergency" to "Emer…".
  const style: React.CSSProperties = { minHeight: CARD_PX - 6, boxSizing: "border-box", padding: "5px 7px", flexShrink: 0, ["--tw-tone" as string]: TONE[card.lane] };
  const badgeEl = card.priority === "routine" ? null : (
    <span className={`tw-badge${card.priority === "emergency" ? " gd" : ""}`} title={t(`stores.tower.prio.${card.priority}`)} style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
      {t(`stores.tower.prio.${card.priority}`)}
    </span>
  );
  // #1154 R10: line one is the request and how long; line two who has it (the holder, with the ward's code) or the ward;
  // a stuck card's clock and a priority ride on a third line, so a narrow lane at 1366 wraps nothing it needs.
  const who = card.holder === null ? card.department.name : card.holder.name;
  return (
    // #1154 R10: a card opens its request's drawer on Requests (the courier timeline, what was asked and sent).
    <Link to="/stores/requests" search={{ r: card.id }} className="tw-card" data-tw-card="" data-testid={`tower-card-${card.id}`} style={style} title={`${no} · ${card.department.name}`}>
      <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: "2px 6px", minWidth: 0, fontSize: 14 }}>
        {/* #1154 (D6): "Request 0019" — never the "0019 · OT" shape. */}
        <b style={{ whiteSpace: "nowrap", fontWeight: 600 }}>{no}</b>
        <span style={{ flex: "1 0 0", minWidth: 0 }} />
        {card.clock === null && <span className="tw-mono tw-dim" style={{ whiteSpace: "nowrap", flexShrink: 0, fontSize: 12 }}>{when}</span>}
      </div>
      <div className="tw-dim" style={{ fontSize: 13, minWidth: 0, overflowWrap: "anywhere", lineHeight: 1.3 }}>
        {card.holder !== null && <span className="tw-mono" style={{ fontSize: 12, marginRight: 6 }}>{card.department.code}</span>}
        {/* #1154 D7: at 1366 a lane is narrow — the name wraps (two lines at most) instead of being cut. */}
        <span style={{ display: "-webkit-inline-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", verticalAlign: "top" }}>{who}</span>
      </div>
      {(card.clock !== null || badgeEl !== null) && (
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "2px 6px", minWidth: 0, marginTop: 2 }}>
          {badgeEl}
          {card.clock !== null && <span className="tw-mono" style={{ whiteSpace: "nowrap", flexShrink: 0, fontSize: 12, color: "var(--tw-gold-ink)", fontWeight: 600 }}>{when}</span>}
        </div>
      )}
    </Link>
  );
}

function Floors({ view }: { view: WireTowerView | undefined }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <section data-testid="tower-floors" className="tw-panel" style={{ minHeight: 0, overflow: "hidden", padding: "8px 10px", display: "flex", flexDirection: "column", gap: 8 }}>
      <span style={{ fontSize: 15, fontWeight: 600 }}>{t("stores.tower.floors")}</span>
      {view === undefined && Array.from({ length: 3 }, (_, i) => <div key={i} className="tw-ghost" style={{ height: 48 }} />)}
      {view?.floors.map((f) => (
        <div key={f.id ?? f.code} style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
          <span className="tw-tag" style={{ overflowWrap: "anywhere" }}>{f.code} · {f.name}</span>
          {f.departments.map((d) => (
            <div key={d.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 14, minWidth: 0 }}>
              <span aria-hidden style={{ width: 8, height: 8, borderRadius: d.status === "ok" ? 4 : 1, background: STATUS_TONE[d.status], flexShrink: 0 }} />
              <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", lineHeight: 1.25 }}>{d.name}</span>
              <span className={`tw-badge ${STATUS_PILL[d.status]}`} style={{ flexShrink: 0 }}>{t(`stores.tower.status.${d.status}`)}</span>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

const rupees = (paise: number): string => `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(paise / 100))}`;

function Numbers({ view }: { view: WireTowerView | undefined }): React.ReactElement {
  const { t } = useTranslation();
  const n = view?.numbers;
  const dash = (v: number | null | undefined, unit: "min" | "pct" | "n"): string =>
    v == null ? "—" : unit === "min" ? t("stores.tower.min", { n: v }) : unit === "pct" ? `${String(v)}%` : String(v);
  const tiles: [string, string][] = [
    ["tickets", dash(n?.ticketsToday, "n")], ["approval", dash(n?.medianApprovalMin, "min")], ["deliver", dash(n?.medianDeliverMin, "min")],
    ["doubleSigned", dash(n?.doubleSignedPct, "pct")], ["shorts", dash(n?.openShorts, "n")],
  ];
  const spend = view?.spend;
  return (
    <section data-testid="tower-numbers" className="tw-panel" style={{ height: 76, flexShrink: 0, display: "flex", alignItems: "stretch", gap: 0, overflow: "hidden" }}>
      {tiles.map(([k, v]) => (
        <div key={k} style={{ padding: "8px 16px", borderRight: "1px solid var(--tw-line)", display: "flex", flexDirection: "column", justifyContent: "center", minWidth: 0, flex: "0 1 auto", maxWidth: 190 }}>
          <span className="tw-dim" style={{ fontSize: 12, lineHeight: 1.2 }}>{t(`stores.tower.n.${k}`)}</span>
          <span className="tw-mono" style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.15, whiteSpace: "nowrap" }}>{view === undefined ? "" : v}</span>
        </div>
      ))}
      {spend !== undefined && <Spend spend={spend} />}
    </section>
  );
}

/**
 * The month's spend per department, largest first: as many as fit on the line, then "+N more". Measured on a
 * hidden copy of the whole row, so the visible row never overflows and never measures itself.
 */
function Spend({ spend }: { spend: NonNullable<WireTowerView["spend"]> }): React.ReactElement {
  const { t } = useTranslation();
  const rows = [...spend.departments].sort((a, b) => b.chargePaise - a.chargePaise);
  const box = useRef<HTMLDivElement | null>(null);
  const probe = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState(rows.length);
  useLayoutEffect(() => {
    const measure = (): void => {
      const width = (box.current?.clientWidth ?? 0) - 32;
      const items = [...(probe.current?.children ?? [])] as HTMLElement[];
      if (width <= 0 || items.length === 0) return;
      const GAP = 14;
      const MORE = 90;
      let used = 0;
      let n = 0;
      for (const [i, el] of items.entries()) {
        const w = el.offsetWidth + (i === 0 ? 0 : GAP);
        const needMore = i < items.length - 1 ? MORE : 0;
        if (used + w + needMore > width) break;
        used += w;
        n += 1;
      }
      setFit(n);
    };
    measure();
    if (typeof ResizeObserver === "undefined" || box.current === null) return;
    const ro = new ResizeObserver(measure);
    ro.observe(box.current);
    return () => { ro.disconnect(); };
  }, [spend]);
  const item = (d: (typeof rows)[number]): React.ReactElement => (
    <span key={d.id} title={d.name} style={{ flexShrink: 0 }}>
      <b>{d.code}</b> {rupees(d.chargePaise)}
      {d.perOpdVisitPaise !== null && <span className="tw-dim"> ({rupees(d.perOpdVisitPaise)}/{t("stores.tower.perVisit")})</span>}
      {(d.gstNotCreditedPaise ?? 0) > 0 && <span className="tw-dim" data-testid={`gst-not-credited-${d.code}`}> · {t("stores.paying.tax.gstNotCredited")} {rupees(d.gstNotCreditedPaise ?? 0)}</span>}
    </span>
  );
  const shown = rows.slice(0, fit);
  return (
    <div data-testid="tower-spend" ref={box} style={{ padding: "8px 16px", display: "flex", flexDirection: "column", justifyContent: "center", minWidth: 0, flex: 1, position: "relative", overflow: "hidden" }}>
      <span className="tw-dim" style={{ fontSize: 12, whiteSpace: "nowrap" }}>{t("stores.tower.spend")} · {spend.month}</span>
      <div style={{ display: "flex", gap: 14, fontSize: 15, whiteSpace: "nowrap", overflow: "hidden" }}>
        {shown.map(item)}
        {rows.length > shown.length && <span className="tw-dim" style={{ flexShrink: 0 }}>{t("stores.tower.more", { n: rows.length - shown.length })}</span>}
      </div>
      <div ref={probe} aria-hidden style={{ position: "absolute", visibility: "hidden", display: "flex", fontSize: 15, whiteSpace: "nowrap", left: 0, top: 0 }}>
        {rows.map(item)}
      </div>
    </div>
  );
}

/* ═══════════════════════════════ the owner's one line (390 px) ═══════════════════════════════ */

function OwnerSummary(): React.ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const sum = useQuery({ queryKey: ["stores", "tower", "summary"], queryFn: getTowerSummary, refetchInterval: REFRESH_MS, retry: false });
  const board = useQuery({ queryKey: ["stores", "tower"], queryFn: getTower, enabled: open, refetchInterval: open ? REFRESH_MS : false, retry: false });
  const root: React.CSSProperties = {
    maxWidth: "100%", overflowX: "hidden", boxSizing: "border-box", padding: 16, display: "flex", flexDirection: "column", gap: 12, flex: "1 0 auto",
  };
  const s = sum.data;
  return (
    <div data-testid="stores-tower-summary" className="stores-ui stores-tower" style={root}>
      <StoresTitleRow screen="tower"><h1 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>{t("stores.tower.title")}</h1></StoresTitleRow>
      {sum.isError && refused(sum.error) && <p data-testid="tower-refused" style={{ margin: 0, fontSize: 18 }}>{t("stores.tower.refused")}</p>}
      {sum.isError && !refused(sum.error) && <span className="tw-badge rd" style={{ alignSelf: "flex-start", fontSize: 13 }}>{t("stores.tower.offline")}</span>}
      {s === undefined && !sum.isError && <div className="tw-ghost" style={{ height: 40 }} />}
      {s !== undefined && (
        <p data-testid="tower-summary-line" style={{ margin: 0, fontSize: 28, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: s.stuck > 0 ? "var(--tw-gold-ink)" : "var(--tw-green)" }}>
          {s.stuck === 0 ? t("stores.tower.nothingStuck") : s.places.length === 0 ? t("stores.tower.summary", { n: s.stuck, places: "" }).replace(/ · $/, "") : t("stores.tower.summary", { n: s.stuck, places: s.places.join(", ") })}
        </p>
      )}
      {s !== undefined && s.stuck > 0 && (
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
          style={{ minHeight: 48, borderRadius: 6, border: "none", background: "var(--tw-green)", color: "#fff", fontSize: 16, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center" }}>
          {open ? t("stores.tower.hide") : t("stores.tower.seeStuck")}
        </button>
      )}
      {open && (
        <div data-testid="tower-stuck-list" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {board.data === undefined && Array.from({ length: 3 }, (_, i) => <div key={i} className="tw-ghost" style={{ height: CARD_PX - 6 }} />)}
          {board.data?.lanes.stuck.map((c) => <TowerCard key={c.id} card={c} />)}
        </div>
      )}
    </div>
  );
}
