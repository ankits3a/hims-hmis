import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentDockTitle } from "../agent-dock";
import { usePaletteOptional } from "../command-palette";
import { useF8OpensSearch } from "../../lib/keyboard";
import { StoresCopilot } from "./stores-copilot";
import { StoresGuideFrame } from "./stores-guide";
import "../../styles/paper-pine.css";
import "../../screens/desk-one/desk-one.css";
import "./stores-frame.css";

/**
 * #1154 (owner 2026-12-08: "agent desk becomes the only footer") — EVERY STORES SCREEN ENDS IN THE STORES DOCK.
 *
 * `StoresDock` is the S3 concierge (`StoresCopilot`, #1113) as the house bar, inside `.pp` so it takes paper-and-pine's
 * tokens and dark keycap (`styles/paper-pine.css`, `desk-one.css`) exactly as on /admin/users and My Day. Only the dock
 * wears `.pp`: the Stores screens keep their own controls (`.pp`'s button and field resets would restyle them).
 * Mounting it hides the shell's key legend (`lib/dock-presence.ts`), so the dock is the only footer.
 *
 * `StoresScreen` puts the screen above it and makes the dock the page's last element at the foot of the viewport: the
 * frame is at least as tall as what is left of the viewport below the shell (measured, as `PaperScreen` does), and
 * the dock is sticky at `bottom: 0`. A long screen scrolls under it, and at the end of the page the dock sits after the
 * last row in flow, so the last row and any Save stay reachable. z-index 10 keeps it under a screen's own sheet (20).
 */
export function StoresDock({ children }: { children?: React.ReactNode } = {}): React.ReactElement {
  const { t } = useTranslation();
  // #1154 (D5, D10 job "Where is item X / request Y": F8, one step) — on every Stores screen F8 opens the finder, and
  // the header's search button shows F8 while it does (#1168; the shell leaves F8 to each seat: on a billing seat it takes payment).
  const palette = usePaletteOptional();
  useF8OpensSearch(palette !== null);
  useEffect(() => {
    if (palette === null) return undefined;
    const onKey = (e: KeyboardEvent): void => { if (e.key === "F8" && !palette.isOpen) { e.preventDefault(); palette.open(); } };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, [palette]);
  // #1164: a screen with its own agent (the bulk screen answers about the lines it read) passes that dock as
  // `children`; it gets the same house bar, place and stickiness. Every other Stores screen gets the S3 concierge.
  // #1154 (spec item 8b): either way the bar reads "STORES AGENT" — named here, once, for every Stores screen.
  return (
    <div className="pp stores-dock" data-testid="stores-dock" data-tour="stores-dock" style={{ position: "sticky", bottom: 0, zIndex: 10, flexShrink: 0, minWidth: 0 }}>
      <AgentDockTitle.Provider value={t("agentDock.storesTitle")}>
        {children ?? <StoresCopilot variant="bar" />}
      </AgentDockTitle.Provider>
    </div>
  );
}

const VIEWPORT = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("height", "100dvh") ? "100dvh" : "100vh";

export function StoresScreen({ children }: { children: React.ReactNode }): React.ReactElement {
  const { i18n } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    // The offset chain, not a bounding rect: a layout position that scrolling cannot move (see `paper-screen.tsx`).
    const measure = (): void => {
      let y = 0;
      for (let n: HTMLElement | null = ref.current; n !== null; n = n.offsetParent as HTMLElement | null) y += n.offsetTop;
      setTop(Math.round(y));
    };
    measure();
    window.addEventListener("resize", measure);
    // And again whenever the shell above moves (a patient strip, the mode banner, the Menu opening).
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(document.body);
    for (let n = ref.current?.parentElement ?? null; n !== null && n !== document.body; n = n.parentElement) ro?.observe(n);
    return () => { window.removeEventListener("resize", measure); ro?.disconnect(); };
  }, []);
  return (
    // #1154 D7: every framed Stores screen is a paper-and-pine screen (`.pp` + `data-lang`, as `PaperScreen` stamps them).
    <div ref={ref} data-testid="stores-screen" className="pp stores-frame" data-lang={i18n.language.startsWith("hi") ? "hi" : "en"}
      style={{ display: "flex", flexDirection: "column", minHeight: top === null ? undefined : `calc(${VIEWPORT} - ${String(top)}px)`, minWidth: 0 }}>
      {/* #1154 (spec item 9): the "?" help beside the work and the role's walkthrough (`stores-guide.tsx`). */}
      <div style={{ flex: "1 0 auto", display: "flex", flexDirection: "column", minWidth: 0 }}><StoresGuideFrame>{children}</StoresGuideFrame></div>
      <StoresDock />
    </div>
  );
}

/** A Stores route component, framed: `export const StoresPick = withStoresDock(function StoresPick() { … })`. */
export function withStoresDock<P extends object>(Screen: React.ComponentType<P>): (props: P) => React.ReactElement {
  return function StoresDocked(props: P): React.ReactElement {
    return <StoresScreen><Screen {...props} /></StoresScreen>;
  };
}
