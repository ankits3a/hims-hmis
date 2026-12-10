import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useRouter } from "@tanstack/react-router";
import { useMarkNoticeSeen, useNoticeSeen } from "./notice-memory";
import { Walkthrough, findTourTarget } from "./walkthrough";
import type { HelpEntry, Tour, TourStep } from "./types";
import "./guide.css";

/**
 * #1154 (spec item 9, D8) — THE "?" HELP AND THE WALKTHROUGH'S HOST, for any module's screens.
 *
 * `GuideFrame` wraps a screen's work. It owns two things:
 *
 *  1. THE HELP PANEL (the board's Receive aside). A `HelpButton` in the screen's title row opens THIS screen's entry
 *     beside the work — on a desktop an aside in the same row, so the work is never covered and stays usable; on a
 *     phone (≤ 900 px) a sheet from the foot. Purpose, three steps, "Words on this screen" (English · Hindi, whatever
 *     the language), an "Ask the agent" example, and "Show me the walkthrough again".
 *
 *  2. THE WALKTHROUGH. The person's tour (the caller chooses it by role) starts ONCE: when the server says this person
 *     has not seen it (`notice-memory.ts`) and its FIRST step's element is on the screen (so a storekeeper who opens
 *     Stock first meets it on Today, where it begins). It plays the steps whose elements are on this screen and skips
 *     the rest. Skip or Finish is remembered on the server. "Show me the walkthrough again" replays it here, or — when
 *     none of its steps is on this screen — on the tour's home screen.
 *
 * Content is data (`types.ts`): the frame knows no module.
 */
type Ctx = { open: string | null; toggle: (screen: string) => void; has: (screen: string) => boolean };
const GuideContext = createContext<Ctx | null>(null);

/** A replay asked on another screen, waiting for the home screen's frame (one page, one tour at a time). */
let pendingReplay: string | null = null;

const PHONE_MAX = 900;
const WAIT_MS = 20_000;
const SETTLE_MS = 450;

function presentSteps(tour: Tour): TourStep[] {
  return tour.steps.filter((s) => findTourTarget(s.targets) !== null);
}

function useWide(): boolean {
  const [wide, setWide] = useState(() => window.innerWidth > PHONE_MAX);
  useEffect(() => {
    const on = (): void => setWide(window.innerWidth > PHONE_MAX);
    window.addEventListener("resize", on);
    return () => { window.removeEventListener("resize", on); };
  }, []);
  return wide;
}

export function GuideFrame({ children, tour, help }: {
  children: React.ReactNode;
  /** This person's walkthrough, or null when their role has none. */
  tour: Tour | null;
  /** The help for a screen id, or undefined. */
  help: (screen: string) => HelpEntry | undefined;
}): React.ReactElement {
  const [open, setOpen] = useState<string | null>(null);
  const [running, setRunning] = useState<TourStep[] | null>(null);
  const seen = useNoticeSeen(tour?.notice ?? null);
  const markSeen = useMarkNoticeSeen();
  const router = useRouter({ warn: false });
  const wide = useWide();
  const started = useRef(false);

  const toggle = useCallback((screen: string) => { setOpen((o) => (o === screen ? null : screen)); }, []);
  const has = useCallback((screen: string) => help(screen) !== undefined, [help]);

  // Start once: unseen on the server (or a replay sent here), and the tour's first element on the screen. The data a
  // screen draws arrives after it mounts, so the frame watches the page, waits for it to settle (no change for
  // SETTLE_MS: the chips and rows are in), then counts the steps that are there. It gives up quietly after WAIT_MS.
  useEffect(() => {
    if (tour === null || started.current || running !== null) return undefined;
    const replay = pendingReplay === tour.notice;
    if (!replay && seen !== false) return undefined;
    const ready = (): boolean => {
      const first = tour.steps[0];
      return replay ? presentSteps(tour).length > 0 : first !== undefined && findTourTarget(first.targets) !== null;
    };
    let settle: number | undefined;
    const start = (): void => {
      if (!ready()) return;
      stop();
      started.current = true;
      if (replay) pendingReplay = null;
      setOpen(null);
      setRunning(presentSteps(tour));
    };
    const poke = (): void => {
      window.clearTimeout(settle);
      if (ready()) settle = window.setTimeout(start, SETTLE_MS);
    };
    const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(poke);
    const timer = window.setInterval(() => { if (settle === undefined) poke(); }, 400);
    const quit = window.setTimeout(() => { stop(); if (replay) pendingReplay = null; }, WAIT_MS);
    function stop(): void { mo?.disconnect(); window.clearInterval(timer); window.clearTimeout(quit); window.clearTimeout(settle); }
    mo?.observe(document.body, { childList: true, subtree: true, characterData: true });
    poke();
    return stop;
  }, [tour, seen, running]);

  const end = useCallback((how: "skip" | "finish") => {
    void how; // both are the same fact for the server: this person has met it
    setRunning(null);
    if (tour !== null && seen !== true) markSeen(tour.notice);
  }, [tour, seen, markSeen]);

  const replay = useCallback(() => {
    if (tour === null) return;
    const here = presentSteps(tour);
    setOpen(null);
    if (here.length > 0) { started.current = true; setRunning(here); return; }
    if (router === undefined || router.state.location.pathname === tour.home) return;
    pendingReplay = tour.notice;
    void router.navigate({ to: tour.home } as unknown as Parameters<typeof router.navigate>[0]);
  }, [tour, router]);

  const entry = open === null ? undefined : help(open);
  return (
    <GuideContext.Provider value={{ open, toggle, has }}>
      <div className="gd-frame" data-help-open={entry !== undefined && wide ? "true" : undefined}>
        <div className="gd-work">{children}</div>
        {entry !== undefined && wide && <HelpPanel entry={entry} onClose={() => setOpen(null)} onReplay={tour === null ? null : replay} />}
      </div>
      {entry !== undefined && !wide && createPortal(
        <div className="gd-sheet-wrap">
          <div className="gd-scrim" aria-hidden="true" onClick={() => setOpen(null)} />
          <HelpPanel entry={entry} sheet onClose={() => setOpen(null)} onReplay={tour === null ? null : replay} />
        </div>,
        document.body,
      )}
      {running !== null && tour !== null && <Walkthrough tour={tour} steps={running} onEnd={end} />}
    </GuideContext.Provider>
  );
}

/** The "?" for a screen's title row (44 px, pine outline). Draws nothing outside a `GuideFrame` or without help. */
export function HelpButton({ screen }: { screen: string }): React.ReactElement | null {
  const { t } = useTranslation();
  const ctx = useContext(GuideContext);
  if (ctx === null || !ctx.has(screen)) return null;
  return (
    <button type="button" className="gd-help-btn" data-tour="help-button" aria-label={t("guide.helpOpen")} aria-expanded={ctx.open === screen}
      data-testid="help-button" onClick={() => ctx.toggle(screen)}>?</button>
  );
}

function HelpPanel({ entry, sheet = false, onClose, onReplay }: { entry: HelpEntry; sheet?: boolean; onClose: () => void; onReplay: (() => void) | null }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const en = i18n.getFixedT("en");
  const hi = i18n.getFixedT("hi");
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (sheet) closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, [sheet, onClose]);
  const body = (
    <>
      <div className="gd-help-head">
        <span className="gd-tag">{t("guide.helpTag")}</span>
        <span className="gd-grow" />
        <button ref={closeRef} type="button" className="gd-x" aria-label={t("guide.close")} onClick={onClose}>×</button>
      </div>
      <div className="gd-help-what">
        <h2>{t(entry.title)}</h2>
        <p>{t(entry.purpose)}</p>
      </div>
      <ol className="gd-help-steps">
        {entry.steps.map((s) => <li key={s.lead}><strong>{t(s.lead)}</strong>{t(s.rest)}</li>)}
      </ol>
      <div className="gd-help-words">
        <span className="gd-tag dim">{t("guide.words")}</span>
        <div className="gd-words">
          {entry.words.map((w) => (
            <div key={w} className="gd-word"><span lang="en">{en(w)}</span><span lang="hi" className="hi">{hi(w)}</span></div>
          ))}
        </div>
      </div>
      <div className="gd-ask">
        <span className="gd-tag ink">{t("guide.ask")}</span>
        <span>{t(entry.ask)}</span>
      </div>
      {onReplay !== null && <button type="button" className="gd-replay" onClick={onReplay}>{t("guide.replay")}</button>}
    </>
  );
  return sheet
    ? <div role="dialog" aria-modal="true" aria-label={t("guide.helpName")} className="gd-help sheet" data-testid="help-panel">{body}</div>
    : <aside aria-label={t("guide.helpName")} className="gd-help" data-testid="help-panel">{body}</aside>;
}

/** A screen's title row with its "?" at the right end (the board: h1 · … · ?). */
export function HelpTitleRow({ screen, children, testId, tour, extra }: {
  screen: string; children: React.ReactNode; testId?: string; tour?: string;
  /** Drawn between the title and the "?" (a module's search box); under the title on a phone. */
  extra?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className={extra === undefined ? "gd-titlerow" : "gd-titlerow has-extra"} data-testid={testId} data-tour={tour}>
      <div className="gd-titlemain">{children}</div>
      {extra !== undefined && <div className="gd-titleextra">{extra}</div>}
      <HelpButton screen={screen} />
    </div>
  );
}

/**
 * #1154 (spec item 9) — A LIST WITH NOTHING IN IT SAYS WHAT HAPPENS NEXT, with one button: "No requests yet.
 * Departments ask from their phone." and the act that fills it. `action` is that one button (a `Link` or a button
 * with `className="gd-empty-act"`), or nothing when the person has no act of their own to take.
 */
export function EmptyState({ text, hint, action, testId }: { text: string; hint?: string; action?: React.ReactNode; testId?: string }): React.ReactElement {
  return (
    <div className="gd-empty" data-testid={testId ?? "empty-state"}>
      <p><b>{text}</b>{hint !== undefined && <span>{hint}</span>}</p>
      {action}
    </div>
  );
}
