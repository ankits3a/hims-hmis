import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDockPresence } from "../lib/dock-presence";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-23 — THE DESK AGENT, ON ANY SCREEN
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Owner ruling 2026-09-04: *"redesign /opd/appointments and /patients/ screens aligned to /counter
 * UI and UX. Remember to add AI agent/Co-pilot into it as well."*
 *
 * Desk One's dock is bound to `useDesk()` — the whole counter session — so it could not be reused
 * anywhere. This is the same bar with the same rules, driven by props instead: a ticker of what
 * just happened, an ask box, and a pull-up log.
 *
 * ═══ WHAT IT IS AND IS NOT, carried over verbatim because the rules are the point ═══
 *
 * There is NO language model behind it. FD-8 measured the hospital's triage gateway at 22–40 s per
 * synchronous call, which is not an answer a clerk with a queue can wait for, and a browser-side key
 * would put a gateway credential in a bundle every user of the hospital can read. So the ask box
 * answers from what is ALREADY ON THE SCREEN, and each answer names the source it came from. An
 * honest deterministic answer beats a slow uncertain one at a counter.
 *
 * THE LOG IS THE PART THAT EARNS IT. Every line records something that ALREADY HAPPENED on the
 * server — a booking moved, a cancellation recorded, a refusal and its reason. Nothing is written
 * before the request answers, because a log that narrates intentions lies the moment one is refused.
 *
 * "SPEAKS-ON-DARK": the machine only ever talks on pine. There is no light variant of this bar,
 * which is what keeps the rule enforceable rather than conventional.
 */

export type AgentLine = { at: string; text: string; kind: "did" | "ok" | "warn" | "err" };

/**
 * #1154 (spec item 8b) — THE DOCK IS NAMED FOR THE MODULE IT SERVES. A module's frame provides its name once (the
 * Stores frame, `components/stores/stores-screen.tsx`, says "STORES AGENT"), so every dock under it — the frame's own
 * and any a screen brings (bulk add's) — wears it without a prop per screen. With no provider it is the desk's: "DESK
 * AGENT". A `title` prop still wins, for a dock that is not under a module frame.
 */
export const AgentDockTitle = createContext<string | null>(null);

export function AgentDock(
  { answer, log, onAsk, placeholder, idle, action, panel, cards, variant = "bar", autoFocus = false, title }: {
    answer: string | null;
    log: AgentLine[];
    onAsk: (question: string) => void;
    placeholder: string;
    /** What the agent says before it has been asked anything — names what it can actually see. */
    idle: string;
    /**
     * ═══ FD-25 — THE ONE THING THE BAR MAY OFFER TO *DO*, AND WHY IT IS ONE ═══
     *
     * The appointment artboard draws a mint "Draft the calls" beside a ticker reading *"Dr Rao's
     * Monday list is 5 people. Dr Iyer has 5 free slots that morning — shall I draft the calls?"*.
     * A bar that can only describe is a bar a clerk reads once; the value is in the offer.
     *
     * SINGULAR, and that is the constraint rather than an omission. This bar has no model behind it
     * and answers only from what is on the screen; a row of actions would be a menu pretending to
     * be an agent. One offer, on the screen's own state, that the clerk may take or ignore.
     *
     * It is OPTIONAL: a screen with nothing to offer renders no button rather than a disabled one,
     * because a permanently-dead control is the keycap-that-lies rule wearing a different hat.
     */
    action?: { label: string; onAct: () => void; busy?: boolean };
    /**
     * ═══ FD-COPILOT — WHERE SOMETHING THE COPILOT *PRODUCED* ACTUALLY LANDS ═══
     *
     * The owner's second example was *"if the user ask to generate the day report, it should do it
     * and give it to the user"*, and a bar that can only say a sentence cannot give anybody
     * anything. The copilot's day-report tool hands back the report's own SECTIONS; without a slot
     * to render them the answer was a sentence ABOUT a report, which is not a report.
     *
     * A generic slot rather than a report-shaped prop, because this bar is mounted on nine screens
     * and must not learn what a day report is. What it knows is that a copilot may produce
     * something, and that it belongs under the answer that announced it.
     */
    panel?: React.ReactNode;
    /**
     * ═══ CONSULT V2 (owner, 2026-09-23) — THE SAME AGENT, DOCKED AT THE FOOT OF A SIDE PANEL ═══
     *
     * `bar` is the footer every other screen mounts, unchanged. `panel` is the consult's right
     * column: the answer and the log fill the column and the ask box sits at its bottom edge. The
     * behaviour, the F2 binding and what it may answer are the same — only the placement differs.
     */
    variant?: "bar" | "panel";
    /** panel only: cards shown above the answer (the consult's suggestions and stock alternatives). */
    cards?: React.ReactNode;
    /** Focus the ask box on mount — the consult sets it when F2 opened a minimised panel. */
    autoFocus?: boolean;
    /** The bar's name; else the module frame's (`AgentDockTitle`), else "DESK AGENT". */
    title?: string;
  },
): React.ReactElement {
  const { t } = useTranslation();
  const framed = useContext(AgentDockTitle);
  const name = title ?? framed ?? t("agentDock.title");
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const askRef = useRef<HTMLInputElement>(null);
  const latest = log[0];

  /*
    ═══ FD-23 CLOSE REVIEW — THE `F2` KEYCAP HAD TO BECOME TRUE, AND BINDING IT IS THE OWNER'S RULING ═══

    The bar drew an `F2` keycap on both screens that mount it and nothing bound the key, so a clerk
    pressed it and the browser ate it. Desk One's own dock states the rule this broke, verbatim:
    *"Every keycap ON the screen shows what is actually bound. A keycap that lies is worse than none:
    a clerk presses it, the browser eats it, and they learn the screen is broken."*

    Two ways to make it true — delete the keycap, or bind the key. Bound, because the owner already
    ruled what this key is for: *"CTRL + N should replace F2. F2 will be dedicated to pull agent."*
    This bar IS the agent surface, so the key does here exactly what it does on Desk One — focus the
    ask box. The binding is LOCAL and per-screen, like Desk One's; `lib/keyboard.tsx` keeps `F2`
    unbound globally and its reservation comment and test row stand untouched, because this
    navigates nowhere.
  */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "F2") return;
      e.preventDefault();
      askRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, []);
  useEffect(() => { if (autoFocus) askRef.current?.focus(); }, [autoFocus]);
  /*
    #1154 (owner 2026-12-08: "agent desk becomes the only footer") — while this dock is mounted the shell's key legend
    is not drawn (`lib/dock-presence.ts`), so the keys that work here travel in the bar itself: F2 beside the ask box,
    and `/` (the shell's search, bound for every screen by `KeyboardProvider`) at the bar's end.
  */
  useDockPresence();

  if (variant === "panel") {
    /*
      THE PANEL VARIANT IS WHITE WITH A PINE CARD (owner, 2026-09-23, the Consult Engine boards). The
      machine still speaks on pine — the answer and the log sit inside the dark card — but the column
      around it is paper, so the consult screen reads as one sheet, and the ask box is docked at the
      column's foot.
    */
    return (
      <div data-testid="agent-dock" style={{ display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0, background: "var(--card)", color: "var(--ink)" }}>
        <div style={{ flexGrow: 1, minHeight: 0, overflowY: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
          {cards}
          <div style={{ padding: 14, borderRadius: 8, background: "var(--agent)", color: "var(--agent-fg)", display: "flex", flexDirection: "column", gap: 10 }}>
            <div data-testid="agent-ticker" style={{ fontSize: 12.5, lineHeight: "18px", color: answer === null ? "var(--agent-dim)" : "var(--agent-fg)" }}>
              {answer ?? idle}
            </div>
            {panel === undefined ? null : <div>{panel}</div>}
            <div>
              <div className="tag" style={{ color: "var(--agent-dim)" }}>{t("agentDock.log")}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                {log.length === 0 ? (
                  <span style={{ fontSize: 11, color: "var(--agent-dim)" }}>{t("agentDock.nothingYet")}</span>
                ) : log.map((line, i) => (
                  <div key={`${line.at}-${String(i)}`} style={{ display: "flex", gap: 8, fontSize: 11.5 }}>
                    <span className="mo" style={{ color: "var(--agent-dim)", flexShrink: 0 }}>{line.at}</span>
                    <span style={{ color: line.kind === "err" ? "#ff9d94" : line.kind === "warn" ? "#f0c26a" : line.kind === "ok" ? "var(--mint)" : "var(--agent-fg)" }}>{line.text}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
        {action === undefined ? null : (
          <button className="agdo" type="button" data-testid="agent-action" disabled={action.busy === true} onClick={action.onAct}
            style={{ margin: "0 14px 8px", opacity: action.busy === true ? 0.5 : 1 }}>
            {action.label}
          </button>
        )}
        <form
          style={{ flex: "none", display: "flex", flexDirection: "column", gap: 6, padding: "12px 14px", borderTop: "1px solid var(--line2)" }}
          onSubmit={(e) => { e.preventDefault(); onAsk(draft); setDraft(""); }}
        >
          <label htmlFor="agent-ask-input" className="tag" style={{ color: "var(--faint)" }}>{t("agentDock.ask")}</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              id="agent-ask-input" ref={askRef} data-testid="agent-ask" value={draft}
              onChange={(e) => { setDraft(e.target.value); }}
              placeholder={placeholder}
              style={{ flexGrow: 1, minWidth: 0, height: 38, borderRadius: 6, border: "1px solid var(--line)", background: "var(--paper)", color: "var(--ink)", padding: "0 10px", fontSize: 12.5 }}
            />
            <button type="submit" aria-label="Send" style={{ width: 38, height: 38, borderRadius: 6, border: 0, background: "var(--agent)", color: "#ffffff", fontSize: 14, cursor: "pointer" }}>↵</button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div
      data-testid="agent-dock"
      /*
        STICKY, BECAUSE A DOCK BELOW THE FOLD IS NOT A FOOTER BAR.
        The bay is a fixed frame and never scrolls, so this changes nothing there. `/registration`
        is the opposite case and the one that needs it: a long form legitimately runs past the
        viewport, so a dock at the end of the flow is reachable only by scrolling to the bottom of
        the page — which is where the owner's "footer agent bar" ruling quietly dies. Sticky keeps
        it on the bottom edge while the form scrolls underneath.
      */
      style={{ position: "sticky", bottom: 0, zIndex: 5, flexShrink: 0, background: "var(--agent)", color: "var(--agent-fg)" }}
    >
      {open ? (
        /*
          The height opens up only when there is something to show. A bar that always reserved room
          for a report would eat a third of the screen on every screen that never produces one.
        */
        <div style={{ borderBottom: "1px solid #24413631", maxHeight: panel === undefined ? 250 : 460, overflowY: "auto" }}>
          <div style={{ display: "flex", gap: 26, padding: "16px 18px", maxHeight: 250 }}>
            <div style={{ width: "44%", minWidth: 0 }}>
              <div className="tag" style={{ color: "var(--agent-dim)" }}>desk agent · answer</div>
              <div style={{
                marginTop: 8, fontSize: 12.5, lineHeight: "18px",
                color: answer === null ? "var(--agent-dim)" : "var(--agent-fg)",
              }}>
                {answer ?? idle}
              </div>
            </div>
            <div style={{ flexGrow: 1, minWidth: 0, overflowY: "auto", maxHeight: 216 }}>
              <div className="tag" style={{ color: "var(--agent-dim)" }}>{t("agentDock.log")}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                {log.length === 0 ? (
                  <span style={{ fontSize: 11, color: "var(--agent-dim)" }}>
                    {t("agentDock.nothingYetLong")}
                  </span>
                ) : log.map((line, i) => (
                  <div key={`${line.at}-${String(i)}`} style={{ display: "flex", gap: 9, fontSize: 11.5 }}>
                    <span className="mo" style={{ color: "var(--agent-dim)", flexShrink: 0 }}>{line.at}</span>
                    <span style={{
                      color: line.kind === "err" ? "#ff9d94" : line.kind === "warn" ? "#f0c26a"
                        : line.kind === "ok" ? "var(--mint)" : "var(--agent-fg)",
                    }}>
                      {line.text}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          {panel === undefined ? null : (
            <div style={{ padding: "0 18px 16px" }}>{panel}</div>
          )}
        </div>
      ) : null}

      <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "9px 18px" }}>
        <span className="mo" style={{ fontSize: 10.5, color: "var(--mint)", letterSpacing: ".1em", flexShrink: 0 }}>
          {name}
        </span>
        <span
          data-testid="agent-ticker"
          style={{
            fontSize: 11.5, color: "var(--agent-dim)", flexGrow: 1, minWidth: 0,
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          }}
        >
          {latest === undefined ? idle : `${latest.at} ${latest.text}`}
        </span>
        <form
          /*
            UX-AUDIT 2026-09-28 — `flexShrink: 0`, not `1; minWidth: 0`. A shrinkable form was squeezed
            to 40 px at 390 while its 120 px box (the clamp's floor) spilled out over the LOG button and
            pushed the page to 431 px. The box's clamp already sizes this form; the ticker, which
            ellipsises, is what gives way on a phone.
          */
          style={{ display: "flex", alignItems: "center", gap: 7, flexShrink: 0 }}
          /*
            ═══ FD-25 — ASKING OPENS THE PANEL, BECAUSE THE ANSWER LIVES IN IT ═══

            `answer` is rendered ONLY inside the pull-up (`open ? … : null`). So a clerk typed a
            question, pressed Enter, and the screen did nothing visible: the answer existed, in
            state, behind a toggle they had no reason to press. Found by a test asserting the dock
            said something after a question — which it did not, on any of the three screens that
            mount this bar.

            That is precisely the failure this bar's own header warns about ("a dock that renders
            and answers nothing is worse than none") arriving one layer in: it was not that the
            agent had no answer, it was that asking did not show it. Two screens have shipped with
            it since FD-23.

            The panel is not force-closed on submit, only opened — a clerk who opened the log to
            read what happened keeps it open when they ask a follow-up.
          */
          onSubmit={(e) => { e.preventDefault(); onAsk(draft); setDraft(""); setOpen(true); }}
        >
          <input
            ref={askRef}
            data-testid="agent-ask"
            value={draft}
            onChange={(e) => { setDraft(e.target.value); }}
            placeholder={placeholder}
            style={{
              /* A phone is narrower than 300 px of question box plus the bar around it: /my-day at 390 px
                 overflowed by 132 px (prod walk, 2026-09-27); 120 px still left 32 px, measured on the live page — 80 px leaves 0. 300 px stays the desktop width. */
              width: "clamp(80px, 20vw, 300px)", height: 28, borderRadius: 6, border: "1px solid #24413655",
              background: "#0c1f1a", color: "var(--agent-fg)", padding: "0 10px", fontSize: 11.5,
            }}
          />
          <span className="kb dk">F2</span>
        </form>
        {action === undefined ? null : (
          <button
            className="agdo"
            type="button"
            data-testid="agent-action"
            disabled={action.busy === true}
            onClick={action.onAct}
            style={{ flexShrink: 0, opacity: action.busy === true ? 0.5 : 1 }}
          >
            {action.label}
          </button>
        )}
        <button
          className="mo"
          data-testid="agent-log-toggle"
          style={{ flexShrink: 0, fontSize: 10.5, color: "var(--agent-dim)", letterSpacing: ".1em" }}
          onClick={() => { setOpen(!open); }}
        >
          {open ? "▼ LOG" : "▲ LOG"}
        </button>
        {/* Hidden on a phone with the legend (`shell.css`, the 700 px block): nobody there has the key. */}
        <span className="agent-dock-keys mo" data-testid="agent-dock-search" style={{ flexShrink: 0, fontSize: 10.5, color: "var(--agent-dim)", whiteSpace: "nowrap" }}>
          {t("shortcuts.search")}
        </span>
      </div>
    </div>
  );
}

/** Prepends a line, newest first, capped — the same shape and cap Desk One's own log uses. */
export function logged(prev: AgentLine[], text: string, kind: AgentLine["kind"] = "did"): AgentLine[] {
  const at = new Date().toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  return [{ at, text, kind }, ...prev].slice(0, 40);
}
