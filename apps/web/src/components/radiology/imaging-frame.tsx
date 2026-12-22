import { useEffect, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type React from "react";
import { useAuth } from "../../lib/auth";
import { usePaletteOptional } from "../command-palette";
import { ModeBanner } from "../mode-banner";
import { openPrintingPanel } from "../printing-panel";
import { AgentDockTitle } from "../agent-dock";
import { istClock, istDateLabel } from "../../screens/desk-one/model";
import "../../styles/paper-pine.css";
import "../../screens/desk-one/desk-one.css";
import "../station/station.css";
import "./imaging-frame.css";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * #1224 (imaging redesign U1) — EVERY IMAGING STATION ON DESK ONE'S FRAME
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Ruling 0111: "follow OPD desk one UI". Precedent 0032: `/billing` wears Desk One's frame without its
 * body being rewritten (`screens/desk-one/seat-shell.tsx`). This is the same move for imaging: Desk One's
 * CSS and markup (`.d1`, `.frame`, the 46px `.top`, `aside.rail` 296px, `main`, the pine dock), and the
 * station bodies inside it unchanged. Desk One's own components call `useDesk()` and cannot mount here,
 * so the frame copies their markup, the way `SeatShell` does.
 *
 *   · HEADER — the IMAGING wordmark, the workspaces as text (Front desk · Scan · Report, each only when
 *     the person's grants open one of its stations), one Admin pill for Setup / Radiation safety /
 *     Supervisor holders, the open station's status pills (at most 3), the date and clock, one "N late"
 *     pill that opens the late list (the old "Clocks running" box), and "command F8".
 *   · CENTRE — the workspace's stations and the station's own views are CHIPS over the list (never in the
 *     header). Nobody in hand: search, the station's body, the list. In hand: the step alone, and Esc
 *     (or "Back to list") puts the patient down.
 *   · RAIL — the station's day and figures; with a patient in hand, the patient and the flow strip
 *     desk → prep → scan → read → handed over.
 *   · DOCK — the imaging copilot (latest line, ask F2, LOG), PRINTING and SIGN OUT, as on Desk One.
 *
 * `data-testid="station-shell"` + `data-station` + `data-seat="radiology"` stay on the body (#1087's
 * checks and the paper / pine token scope in `styles.css`). The shared `StationShell` is not used and
 * not changed: the lab, the OPD desk and the slip desks still wear it.
 */

export type ImagingWorkspace = "front" | "scan" | "report" | "admin";
export type ImagingFlowStep = "desk" | "prep" | "scan" | "read" | "handed";
export const FLOW_STEPS: readonly ImagingFlowStep[] = ["desk", "prep", "scan", "read", "handed"];
export const WORKSPACES: readonly ImagingWorkspace[] = ["front", "scan", "report", "admin"];

export type FrameStation = { key: string; to: string; label: string; permission: string; workspace: ImagingWorkspace };
export type FramePaletteEntry = {
  station: string; view: string | null; label: string; to: string; search: Record<string, string>; permission: string;
};
export type FrameStat = { label: string; value: string | number; tone?: "plain" | "live" | "waiting" | "danger" };

const PILL_TONE: Record<NonNullable<FrameStat["tone"]>, string> = { plain: "", live: " on", waiting: " gd", danger: " rd" };

/** True while the viewport matches `query`. jsdom has no `matchMedia`: a suite renders the wide frame. */
function useMedia(query: string): boolean {
  const [hit, setHit] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = (): void => setHit(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return hit;
}

/**
 * Plain words (#1224 D7): a rule paragraph is folded behind one "why" button. The rule is still there for
 * whoever asks; it no longer takes a line of every screen from the person doing the work.
 */
export function RuleWhy({ children, testId }: { children: React.ReactNode; testId?: string }): React.ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="ifr-why" data-testid={testId}>
      <button type="button" className="ifr-why-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {t("radiology.frame.why")} <span aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>
      {open ? <p className="ifr-why-text">{children}</p> : null}
    </div>
  );
}

/**
 * The frame's search over the list: it hides the rows whose text does not carry what was typed. It reads
 * the rendered rows (each `li` that holds no other `li`), so every station's list is searchable without
 * each one growing its own filter; a new row from a live update is filtered as it lands.
 */
function useListFilter(target: React.RefObject<HTMLElement | null>, query: string, active: boolean): void {
  useEffect(() => {
    const root = target.current;
    if (root === null) return;
    const apply = (): void => {
      const q = active ? query.trim().toLowerCase() : "";
      root.querySelectorAll<HTMLLIElement>("li").forEach((li) => {
        if (li.querySelector("li") !== null) return;
        const hide = q !== "" && !(li.textContent ?? "").toLowerCase().includes(q);
        if (hide) li.setAttribute("data-filtered", "true"); else li.removeAttribute("data-filtered");
      });
    };
    apply();
    if (typeof MutationObserver === "undefined") return;
    const mo = new MutationObserver(apply);
    mo.observe(root, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [target, query, active]);
}

export function ImagingFrame({
  station, workspace, stations, paletteEntries, views, title, place, stats, lane, list, inHand = false,
  onPutDown, flowStep, clocks, clocksSummary, clocksAlert = false, lateCount, copilot, children,
}: {
  station: string;
  workspace: ImagingWorkspace;
  stations: readonly FrameStation[];
  paletteEntries: readonly FramePaletteEntry[];
  views?: React.ReactNode;
  title: string;
  place: string;
  stats: FrameStat[];
  lane?: React.ReactNode;
  list?: React.ReactNode;
  inHand?: boolean;
  onPutDown?: () => void;
  flowStep?: ImagingFlowStep;
  clocks?: React.ReactNode;
  clocksSummary?: React.ReactNode;
  clocksAlert?: boolean;
  lateCount?: number;
  copilot?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const { can, username, logout } = useAuth();
  const router = useRouter({ warn: false });
  const hospitalMenu = usePaletteOptional();
  const compact = useMedia("(max-width: 1099px)");
  const phone = useMedia("(max-width: 900px)");
  const [clock, setClock] = useState(() => istClock());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [lateOpen, setLateOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [query, setQuery] = useState("");
  const centreRef = useRef<HTMLDivElement>(null);
  useListFilter(centreRef, query, !inHand);

  useEffect(() => {
    const id = setInterval(() => setClock(istClock()), 15_000);
    return () => clearInterval(id);
  }, []);

  const visible = stations.filter((s) => s.key === station || can(s.permission));
  const inWorkspace = (w: ImagingWorkspace): FrameStation[] => visible.filter((s) => s.workspace === w);
  const go = (to: string, search: Record<string, string> = {}): void => {
    setPaletteOpen(false); setAdminOpen(false); setMenuOpen(false); setLateOpen(false);
    if (router === undefined || router === null) { window.location.assign(to); return; }
    void router.navigate({ to, search } as never);
  };
  const link = (e: React.MouseEvent, to: string): void => {
    if (router === undefined || router === null) return;
    e.preventDefault();
    go(to);
  };

  /* Overlays close first; then Esc puts the patient down. Capture phase, so a station's own Esc does not
     also fire while a sheet is open over it. F8 opens the imaging palette on these routes only. */
  const overlayOpen = paletteOpen || lateOpen || adminOpen || menuOpen;
  const putDown = useRef(onPutDown);
  putDown.current = onPutDown;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "F8") {
        e.preventDefault();
        setLateOpen(false); setAdminOpen(false); setMenuOpen(false);
        setPaletteOpen(true);
        return;
      }
      if (e.key !== "Escape") return;
      if (overlayOpen) {
        e.stopImmediatePropagation();
        setPaletteOpen(false); setLateOpen(false); setAdminOpen(false); setMenuOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName ?? "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (inHand) putDown.current?.();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [overlayOpen, inHand]);

  const lang = i18n.language.startsWith("hi") ? "hi" : "en";
  /* A station that passes no count still says when a clock has run out. */
  const late: number | string = lateCount ?? (clocksAlert ? "!" : 0);

  /* ── header parts ── */
  const brandEl = (
    <div className="ifr-brand">
      <div className="ifr-dia" aria-hidden="true" />
      <span className="mo">{t("radiology.frame.brand")}</span>
    </div>
  );
  const workspacesEl = (
    <nav className="ifr-ws" aria-label={t("radiology.frame.workspaces")}>
      {(["front", "scan", "report"] as const).filter((w) => inWorkspace(w).length > 0).map((w) => (
        <a
          key={w} href={inWorkspace(w)[0]!.to} data-testid={`ws-to-${w}`}
          aria-current={w === workspace ? "page" : undefined}
          onClick={(e) => link(e, inWorkspace(w).find((s) => s.key === station)?.to ?? inWorkspace(w)[0]!.to)}
        >
          {t(`radiology.frame.ws.${w}`)}
        </a>
      ))}
    </nav>
  );
  const adminStations = inWorkspace("admin");
  const adminEl = adminStations.length === 0 ? null : (
    <span className="ifr-pop-wrap">
      <button
        type="button" className={`pill${workspace === "admin" ? " on" : ""}`} data-testid="ws-admin"
        aria-haspopup="true" aria-expanded={adminOpen} aria-current={workspace === "admin" ? "page" : undefined}
        onClick={() => { setLateOpen(false); setAdminOpen((o) => !o); }}
      >
        {t("radiology.frame.ws.admin")} <span aria-hidden="true">▾</span>
      </button>
      {adminOpen ? (
        <>
          <div className="d1-menu-scrim" onClick={() => setAdminOpen(false)} />
          <div className="ifr-pop box" data-testid="ws-admin-menu">
            {adminStations.map((s) => (
              <a key={s.key} href={s.to} className="pi" data-testid={`admin-to-${s.key}`} aria-current={s.key === station ? "page" : undefined} onClick={(e) => link(e, s.to)}>
                {s.label}
              </a>
            ))}
          </div>
        </>
      ) : null}
    </span>
  );
  const pillsEl = stats.slice(0, 3).map((s) => (
    <span key={s.label} className={`pill ifr-stat${s.value === 0 || s.value === "0" ? "" : PILL_TONE[s.tone ?? "plain"]}`} data-testid="imaging-stat">
      <span className="mo">{s.value}</span> {s.label}
    </span>
  ));
  const clockEl = <time className="mo ifr-clock" data-testid="seat-clock">{istDateLabel()} · {clock}</time>;
  const lateEl = (
    <span className="ifr-pop-wrap">
      <button
        type="button" className={`pill${(typeof late === "number" && late > 0) || clocksAlert ? " gd" : ""}`} data-testid="imaging-late"
        aria-haspopup="true" aria-expanded={lateOpen} disabled={clocks === undefined}
        onClick={() => { setAdminOpen(false); setLateOpen((o) => !o); }}
      >
        <span className="mo">{late}</span> {t("radiology.frame.late")}
      </button>
      {lateOpen && clocks !== undefined ? (
        <>
          <div className="d1-menu-scrim" onClick={() => setLateOpen(false)} />
          <div className="ifr-pop ifr-late box" data-testid="imaging-late-list" role="dialog" aria-label={t("radiology.frame.lateTitle")}>
            <div className="tag">{t("radiology.frame.lateTitle")}{clocksSummary === undefined ? null : <> · {clocksSummary}</>}</div>
            <div className="ifr-late-body">{clocks}</div>
          </div>
        </>
      ) : null}
    </span>
  );
  const f8El = (
    <button type="button" className="pill ifr-cmd" data-testid="imaging-f8" onClick={() => { setLateOpen(false); setAdminOpen(false); setPaletteOpen(true); }}>
      <strong>⌘</strong> {t("radiology.frame.command")} <span className="kb">F8</span>
    </button>
  );

  /* ── centre: the chips over the list ── */
  const stationsNav = (
    <nav className="ifr-stations" aria-label={t("station.switch")}>
      {inWorkspace(workspace).map((s) => (
        <a
          key={s.key} href={s.to} className="st-nv" data-testid={`station-to-${s.key}`}
          aria-current={s.key === station ? "page" : undefined} onClick={(e) => link(e, s.to)}
        >
          {s.label}
        </a>
      ))}
    </nav>
  );
  const chips = (
    <div className="ifr-chips" data-testid="imaging-chips">
      {inHand && onPutDown !== undefined ? (
        <button type="button" className="sec ifr-back" data-testid="imaging-put-down" onClick={() => onPutDown()}>
          ← {t("radiology.frame.backToList")} <span className="kb">Esc</span>
        </button>
      ) : null}
      {stationsNav}
      {views === undefined ? null : <div className="ifr-views">{views}</div>}
      <div style={{ flexGrow: 1 }} />
      {inHand ? null : (
        <input
          type="search" className="in ifr-search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder={t("radiology.frame.search")} aria-label={t("radiology.frame.search")} data-testid="imaging-search"
        />
      )}
    </div>
  );
  /* In hand with no way to put the patient down, the list stays under the step so nobody is stuck. */
  const showList = list !== undefined && (!inHand || onPutDown === undefined);

  /* ── rail ── */
  const flowEl = inHand && flowStep !== undefined ? (
    <ol className="ifr-flow" data-testid="imaging-flow" aria-label={t("radiology.frame.flow")}>
      {FLOW_STEPS.map((f) => {
        const at = FLOW_STEPS.indexOf(flowStep);
        const i = FLOW_STEPS.indexOf(f);
        return (
          <li key={f} aria-current={f === flowStep ? "step" : undefined} data-done={i < at ? "true" : undefined}>
            <span className="ifr-flow-dot" aria-hidden="true" />{t(`radiology.frame.flowStep.${f}`)}
          </li>
        );
      })}
    </ol>
  ) : null;
  const railBody = (
    <div className="ifr-rail">
      <span className="tag">{place}</span>
      <h1 className="ifr-title">{title}</h1>
      {flowEl}
      {!inHand && stats.length > 0 ? (
        <ul className="ifr-figures" aria-label={t("radiology.station.stats")}>
          {stats.map((s) => (
            <li key={s.label} data-tone={s.tone ?? "plain"}><span>{s.label}</span><b className="mo">{s.value}</b></li>
          ))}
        </ul>
      ) : null}
      {lane}
      {/* A clock that has run out surfaces by itself (the old "Clocks running" opened on alert, #1085 D2);
          the header pill holds the same list, and while it is open the rail does not repeat it. */}
      {!inHand && clocksAlert && clocks !== undefined && !lateOpen ? (
        <section className="ifr-rail-late" aria-label={t("radiology.frame.lateTitle")}>
          <div className="tag">{t("radiology.frame.lateTitle")}</div>
          <div className="ifr-late-body">{clocks}</div>
        </section>
      ) : null}
    </div>
  );

  /* ── palette ── */
  const entries = paletteEntries.filter((p) => p.station === station || can(p.permission));
  const [pq, setPq] = useState("");
  const shown = entries.filter((p) => pq.trim() === "" || p.label.toLowerCase().includes(pq.trim().toLowerCase()));
  useEffect(() => { if (!paletteOpen) setPq(""); }, [paletteOpen]);

  const dockActions = (
    <>
      <button type="button" className="mo ifr-dock-btn" data-testid="dock-printing" onClick={openPrintingPanel}>PRINTING</button>
      <button
        type="button" className="mo ifr-dock-btn" data-testid="station-logout"
        onClick={() => { void logout().catch(() => undefined).then(() => router?.navigate({ to: "/login" })); }}
      >
        SIGN OUT
      </button>
    </>
  );

  return (
    <div className="d1" data-seat="imaging" data-lang={lang} data-testid="imaging-frame" data-workspace={workspace}>
      <div className="frame">
        {compact ? (
          <div className="top top-compact">
            {brandEl}
            <div style={{ flexGrow: 1 }} />
            {lateEl}
            <div className="d1-menu-wrap">
              <button type="button" className="pill d1-menu-btn" data-testid="imaging-menu-toggle" aria-haspopup="true" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}>
                <span aria-hidden="true">☰</span> {t("registrationCounter.phone.menu")}
              </button>
              {menuOpen ? (
                <>
                  <div className="d1-menu-scrim" onClick={() => setMenuOpen(false)} />
                  <div className="d1-menu box" data-testid="imaging-menu">
                    {workspacesEl}
                    {adminEl}
                    {pillsEl}
                    {f8El}
                    {clockEl}
                    {phone ? <div className="ifr-menu-out">{dockActions}</div> : null}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="top">
            {brandEl}
            <span style={{ color: "var(--line)" }}>/</span>
            {workspacesEl}
            {adminEl}
            <span className="ifr-user">{username ?? ""}</span>
            <div style={{ flexGrow: 1 }} />
            {pillsEl}
            {lateEl}
            {clockEl}
            {f8El}
          </div>
        )}
        <ModeBanner />
        <div
          className={`ifr-body${phone ? " d1-body phone" : ""}`}
          data-testid="station-shell" data-seat="radiology" data-station={station} data-lang={lang}
        >
          {phone ? (
            <aside className="rail rail-phone" data-testid="imaging-rail" aria-label={t("station.lane")}>
              <button type="button" className="d1-strip" aria-expanded={railOpen} onClick={() => setRailOpen((o) => !o)}>
                <span className="d1-strip-id"><strong>{title}</strong><span className="mo">{place}</span></span>
                <span className="d1-strip-chev" aria-hidden="true">{railOpen ? "▴" : "▾"}</span>
              </button>
              <div className="rail-body" hidden={!railOpen}>{railBody}</div>
            </aside>
          ) : (
            <aside className="rail" data-testid="imaging-rail" aria-label={t("station.lane")}>{railBody}</aside>
          )}
          <main className="ifr-main">
            <div className="ifr-centre" ref={centreRef}>
              {chips}
              <div className="ifr-work">{children}</div>
              {showList ? <div className="ifr-list" data-testid="imaging-list">{list}</div> : null}
            </div>
          </main>
        </div>
        <div className="ifr-dock" data-testid="imaging-dock">
          <AgentDockTitle.Provider value={t("radiology.frame.agent")}>
            {copilot ?? (
              <div className="d1-dock-row ifr-dock-row">
                <span className="tag" style={{ color: "var(--agent-dim)" }}>{t("radiology.frame.agent")}</span>
                <div style={{ flexGrow: 1 }} />
              </div>
            )}
          </AgentDockTitle.Provider>
          <div className="ifr-dock-actions d1-dock-row">{dockActions}</div>
        </div>
      </div>
      {paletteOpen ? (
        <div className="ovl" onClick={() => setPaletteOpen(false)}>
          <div className="box ifr-palette" data-testid="imaging-palette" role="dialog" aria-label={t("radiology.frame.paletteTitle")} onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus className="in" value={pq} onChange={(e) => setPq(e.target.value)} placeholder={t("radiology.frame.paletteFind")}
              aria-label={t("radiology.frame.paletteFind")}
              onKeyDown={(e) => { if (e.key === "Enter" && shown[0] !== undefined) { e.preventDefault(); go(shown[0].to, shown[0].search); } }}
            />
            <div className="ifr-palette-list">
              {WORKSPACES.map((w) => {
                const here = shown.filter((p) => stations.find((s) => s.key === p.station)?.workspace === w);
                if (here.length === 0) return null;
                return (
                  <div key={w}>
                    <div className="tag ifr-palette-h">{t(`radiology.frame.ws.${w}`)}</div>
                    {here.map((p) => (
                      <button
                        key={`${p.station}-${p.view ?? ""}`} type="button" className={`pi${p.view === null ? " ifr-pi-station" : ""}`}
                        data-testid={p.view === null ? `palette-${p.station}` : `palette-${p.station}-${p.view}`}
                        onClick={() => go(p.to, p.search)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                );
              })}
              {hospitalMenu === null ? null : (
                <button type="button" className="pi ifr-pi-out" data-testid="palette-hospital" onClick={() => { setPaletteOpen(false); hospitalMenu.open(); }}>
                  {t("radiology.frame.allScreens")}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
