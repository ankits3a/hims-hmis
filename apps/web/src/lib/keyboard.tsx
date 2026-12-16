import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { usePalette } from "../components/command-palette";
import { useDockMounted } from "./dock-presence";

function isTypingTarget(el: EventTarget | null): boolean {
  return el instanceof HTMLElement && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}

/**
 * ═══ FD-7 T7 / OWNER RULING 2026-09-03 — `Ctrl+K` IS GONE, AND THAT IS THE POINT ═══
 *
 *   > "no shortcut should overlap chrome browser or any browser internal shortcut keys"
 *
 * `Ctrl+K` focuses Chrome's address bar in search mode. FD-3 had added it to the legend one day
 * earlier at the owner's own request, and this ruling overturns that — the owner was told so. It is
 * removed from the opener, not merely from the legend: a chord the browser eats is a chord that
 * teaches the desk the software is broken.
 *
 * `/` STAYS, and the exception is deliberate rather than an oversight. It is not a Chrome shortcut,
 * and Chrome is the browser this hospital runs. Firefox binds `/` to Quick Find — but unlike
 * `Ctrl+N`, Quick Find IS suppressible from the page, and `preventDefault()` below does suppress it.
 * That is the whole distinction the ruling turns on: a key the page can still claim is safe to
 * claim; a key the browser takes before the page sees it is not.
 *
 * The typing guard is unchanged and is still the part most likely to be got wrong silently: a `/`
 * inside a consultation note is a character, not a command.
 */
export function shouldOpenPalette(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey">,
  target: EventTarget | null,
): boolean {
  return e.key === "/" && !e.ctrlKey && !e.metaKey && !isTypingTarget(target);
}

/**
 * ═══ THE FIVE FUNCTION KEYS NO BROWSER CLAIMS ═══
 *
 * F1 help · F3 find · F5 reload · F6 address bar · F10 menu · F11 fullscreen · F12 devtools. That
 * leaves exactly these five, and the desk is built on them plus Tab, Enter, Escape and bare digits.
 * `browserSafeKey` is exported so the map can be asserted against it rather than against a list a
 * reviewer has to check by eye — see `keyboard.test.tsx`'s census row.
 */
export const BROWSER_FREE_FUNCTION_KEYS = ["F2", "F4", "F7", "F8", "F9"] as const;

/**
 * Every key combination the application binds must pass this. It is a PREDICATE rather than a
 * comment because §4d's rule is exactly the kind that decays: the next task to want a shortcut
 * reaches for `Ctrl+<letter>` because that is what applications do, and nothing would stop it.
 */
export function browserSafeKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): boolean {
  // Ctrl/Cmd + a letter or digit is a browser command almost without exception (Ctrl+1…9 switches
  // tabs). The ONE survivor the desk uses is Ctrl+Enter, which no browser claims.
  if (e.ctrlKey || e.metaKey) return e.key === "Enter";
  if (/^F\d{1,2}$/.test(e.key)) return (BROWSER_FREE_FUNCTION_KEYS as readonly string[]).includes(e.key);
  return true;
}

    /**
     * ═══ FD-5 / OWNER RULING 2026-09-02 — THE SEVEN `Alt+<letter>` CHORDS ARE PARKED ═══
     *
     *   > "park them for now and redesign them as new"
     *
     * Removed from the live map and from the legend, NOT quietly forgotten. What was here, and
     * what each reached, so the redesign starts from the record rather than from archaeology:
     *
     *     Alt+M  /merge                    the duplicate-merge review
     *     Alt+A  /approvals                the approvals inbox
     *     Alt+D  /opd/desk                 the supervisor's OPD board
     *     Alt+V  /opd/vitals               the vitals desk (Bay One serves this path now)
     *     Alt+C  /opd/consult              the doctor's consultation screen
     *     Alt+P  /opd/appointments         the appointment book
     *     Alt+B  /billing, CARRYING the encounter in hand when there is one — that last part is
     *            the only one of the seven that was an ACTION rather than a destination (07b T2),
     *            and it is the property the redesign should not lose: a clerk mid-walk-in landed
     *            on a loaded counter rather than an empty one.
     *
     * WHY PARKED RATHER THAN KEPT. None of the seven appears in any signed-off design. Desk One
     * defines `Ctrl+K`, `Ctrl+N`, `Ctrl+Enter`, `Esc` and `1/2/3` and covers the COUNTER; it never
     * claimed whole-application navigation, so these grew by convention instead of by design and
     * the owner has sent them back to be designed.
     *
     * WHAT THIS COSTS TODAY, STATED PLAINLY: those six screens are mouse-only until the redesign
     * lands. `Ctrl+K` reaches every one of them by name — it searches screens as well as patients
     * — so nothing is unreachable from the keyboard, it is two keystrokes and a word rather than
     * one chord.
     */
/** Global desk shortcuts (§15 keyboard-first). Mounted once in the authed layout. */
export function KeyboardProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const navigate = useNavigate();
  const { open } = usePalette();
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // The decision lives in `shouldOpenPalette` (above) so it can be mutated in isolation.
      if (shouldOpenPalette(e, e.target)) {
        e.preventDefault();
        open();
      } else if (e.key === "F4") {
        /**
         * ═══ FD-7 T7 / OWNER RULING 2026-09-03 — `F4`, NOT `Ctrl+N` ═══
         *
         * FD-3 bound `Ctrl+N` at the owner's request and this file said, in its own comment, that
         * Chrome does not deliver it: `Ctrl+N` is on the NON-OVERRIDABLE list, so in an ordinary tab
         * the keydown never reaches the page. **The chord the owner asked for has never worked in
         * the browser the hospital runs.** `Alt+N` was added beside it as the half that does work,
         * which left one door with two names, one of them dead.
         *
         * The 03-Sep ruling — "no shortcut should overlap chrome browser or any browser internal
         * shortcut keys" — settles it: `F4` is one of the five function keys no browser claims, it
         * reaches the page in every configuration, and it is one key rather than two.
         *
         * `Ctrl+N` and `Alt+N` are BOTH gone. A named test stops either growing back.
         */
        /*
          FD-9 — the DESTINATION changed, the key did not. `/registration` is deleted; Desk One at
          `/counter` is where a patient is registered, and `?new=true` is how this key keeps its
          meaning across the change: the desk opens with the enrolment form already up rather than
          on its search stage. Pressed while already on the desk, the desk's own F4 handles it and
          this navigation is a no-op to the same route.
        */
        e.preventDefault();
        /*
          ═══ FD-26 — A DESK ALREADY ON SCREEN BINDS F4 ITSELF, AND MUST NOT BE TORN DOWN ═══

          `/registration` is a Desk One seat again, and a registration clerk mid-enrolment pressing
          F4 for a second walk-in must reach THAT desk's handler, not be navigated to `/counter` —
          which would drop the form they are typing into and land them on somebody else's screen.
          FD-25's `/registration` fought this with a capture-phase listener of its own; that screen
          is gone, and the fix belongs at the source rather than in every screen that has to beat it.

          `[data-seat]` is on the root of every Desk One mount, `/counter` included — so this also
          removes a pointless self-navigation there. The desk's own F4 (`desk-one.tsx`) still fires:
          it is a `window` listener registered at the desk's mount, and this early return only stops
          the NAVIGATION, never the key.
        */
        if (document.querySelector("[data-seat]") !== null) return;
        void navigate({ to: "/counter", search: { new: true } });
      } else if (e.key === "F7") {
        /**
         * `F7` — THE BOOK. §4d's own assignment, and the first of the parked navigation chords to
         * come back, on a key the browser leaves alone rather than on `Alt+P`. It is a destination
         * that exists today, which is why it is here and `F8`/`F9` are not (see below).
         */
        e.preventDefault();
        void navigate({ to: "/opd/appointments" });
      }
      /**
       * ═══ `F2` IS RESERVED, AND ITS ABSENCE FROM THIS CHAIN IS THE RESERVATION ═══
       *
       * `F2` used to be bound here to the same new-patient navigation as `Alt+N` — two chords for
       * one door, which the owner has now spent on something better: *"F2 will be dedicated to pull
       * agent."* The agent surface is not built (RC-6; `agent_ledger` is still a comment), so there
       * is nothing for `F2` to call yet.
       *
       * It is left UNBOUND rather than bound to a no-op with `preventDefault()`. A key that is
       * intercepted and then does nothing is indistinguishable, at a counter, from a key that is
       * broken; an unbound `F2` does what `F2` does in every browser — nothing — and the legend no
       * longer advertises it, so nobody is trained to press it before it means something.
       *
       * THE RESERVATION IS THIS COMMENT PLUS `keyboard.test.tsx`'s row asserting `F2` navigates
       * nowhere. A future task that wants a spare function key has to delete a named assertion to
       * take this one, which is the point.
       *
       * ═══ `F8` AND `F9` ARE NOT HERE, DELIBERATELY ═══
       *
       * §4d assigns `F8` take payment and `F9` reprint. Those are SEAT ACTIONS, not navigation, and
       * unlike `F4` and `F7` they are not a re-mapping of something that already works — "take
       * payment" as a keystroke does not exist on any screen yet. Binding a global key to an action
       * nothing implements would put a dead key on the legend, which is the precise mistake `F2` is
       * being kept off the legend to avoid. They belong to the task that builds the actions (T6).
       */
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, open]);
  return <>{children}</>;
}

/**
 * THE LEGEND IS THE ONLY PLACE A DESK LEARNS THESE, so it moves in the same edit as the map — and
 * FD-7 T7 moves it again, because FD-3's row is now teaching two chords the browser eats.
 *
 * It advertises exactly what the map binds and nothing else: `/` search, `F4` new patient, `F7` the
 * book, `Ctrl+⏎` confirm. `Ctrl+K` and `Ctrl+N` are gone from both. `F2` stays off it
 * while it is reserved and unbound — advertising a key that does nothing is worse than not
 * advertising it, and that rule is why `F8`/`F9` are not here either.
 */
/*
 * SHELL-UX — `can`, WHEN GIVEN, DROPS A KEY WHOSE DESTINATION THIS PERSON CANNOT OPEN, AND `Esc` IS GONE.
 *
 * Audit 2026-09-28, rendered: the footer read "F4 New patient · F7 Appointments · Esc Release the
 * patient" on a cashier's /billing/session and on /counter/reconcile. F4 lands on the registration
 * desk and F7 on the appointment book, so a person without `patients.register` or
 * `opd.appointments.read` was taught a key that opens a refusal. And `Esc` releases nobody: no window
 * listener in the shell binds it (the strip's Release is a button), so it was a keycap that lies on
 * every shell screen. Omitted `can` keeps the old unfiltered legend for mounts with no auth context.
 */
/*
 * IPD walk 2026-10-14 — THE DESK'S KEYS ARE NOT THE WARD'S. The legend ("/ Search · F4 New patient · F7 Appointments ·
 * Ctrl+⏎ Confirm") is the OPD front desk's, and it sat under every IPD and diet screen, at phone width too, where no
 * keyboard exists. `path`, when given, drops it on the inpatient and diet screens; on a phone it is hidden by CSS.
 */
const NO_LEGEND_PREFIXES = ["/ipd", "/diet"] as const;
export function legendAppliesTo(path: string | undefined): boolean {
  if (path === undefined) return true;
  return !NO_LEGEND_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

export function ShortcutLegend({ can, path }: { can?: (permission: string) => boolean; path?: string } = {}): React.ReactElement | null {
  const { t } = useTranslation();
  const reach = (permission: string): boolean => can === undefined || can(permission);
  const screenKeys = useSyncExternalStore(subscribeScreenKeys, readScreenKeys, readScreenKeys);
  // #1154 (owner 2026-12-08: "agent desk becomes the only footer") — while an `AgentDock` is mounted it IS the footer:
  // no row of keycaps under it. The dock carries the keys that work there itself (F2, `/`). See `dock-presence.ts`.
  // (stage-all merge: the hook runs before the path check so hooks keep one order.)
  const docked = useDockMounted();
  if (!legendAppliesTo(path)) return null;
  if (docked) return null;
  // PARITY P3 — a screen that registers its own keys (`useScreenKeys`) gets them here instead of
  // the front desk's: F4 / F7 / Ctrl+⏎ / "release the patient" mean nothing on the pharmacy office.
  if (screenKeys !== null) {
    return (
      <footer className="shortcut-legend no-print hidden sm:flex flex-wrap gap-x-4 gap-y-1 border-t px-4 py-1 text-xs text-neutral-500" data-testid="shortcut-legend-screen">
        <span>{t("shortcuts.search")}</span>
        {screenKeys.map((k) => <span key={k}>{k}</span>)}
      </footer>
    );
  }
  // #1154 — `shortcut-legend`: the shell's 700 px (phone) block hides it; a phone has none of these keys.
  return (
    <footer className="shortcut-legend no-print hidden sm:flex flex-wrap gap-x-4 gap-y-1 border-t px-4 py-1 text-xs text-neutral-500" data-testid="shortcut-legend">
      <span>{t("shortcuts.search")}</span>
      {reach("patients.register") ? <span>{t("shortcuts.new")}</span> : null}
      {reach("opd.appointments.read") ? <span>{t("shortcuts.book")}</span> : null}
      <span>{t("shortcuts.confirm")}</span>
    </footer>
  );
}

/*
 * PARITY P3 — THE SCREEN'S OWN KEYS ON THE LEGEND. A tiny external store rather than a provider, so
 * the shell (`router.tsx`) does not change: a screen calls `useScreenKeys([...labels])` while it is
 * mounted, and `ShortcutLegend` shows those labels (after `/ — Search`) instead of the desk's.
 * Unmounting restores the desk legend. Labels are already translated by the caller.
 */
let screenKeysNow: readonly string[] | null = null;
const screenKeyListeners = new Set<() => void>();
function subscribeScreenKeys(fn: () => void): () => void {
  screenKeyListeners.add(fn);
  return () => { screenKeyListeners.delete(fn); };
}
function readScreenKeys(): readonly string[] | null {
  return screenKeysNow;
}
function setScreenKeys(next: readonly string[] | null): void {
  screenKeysNow = next;
  for (const fn of screenKeyListeners) fn();
}

export function useScreenKeys(labels: readonly string[]): void {
  const key = labels.join("\u0000");
  useEffect(() => {
    setScreenKeys(key === "" ? [] : key.split("\u0000"));
    return () => setScreenKeys(null);
  }, [key]);
}

/*
 * #1168 — THE HEADER'S SEARCH BUTTON NAMES A KEY THAT WORKS ON THE SCREEN UNDER IT. `/` opens the search on every
 * shell screen (`shouldOpenPalette`, above). F8 opens it only where a screen binds it — every Stores screen
 * (`StoresDock`) and the pharmacy office's Today — because the shell leaves F8 to each seat (§4d reserves it for take
 * payment on a billing seat; see the F8/F9 note in `KeyboardProvider`). The keycap used to read F8 everywhere, so on
 * most screens it taught a key that did nothing. A screen whose F8 opens the search calls `useF8OpensSearch()` while
 * that binding is live; the header reads `useSearchKeycap()`. A count, not a flag: two such mounts may overlap.
 */
let f8SearchBinders = 0;
const keycapListeners = new Set<() => void>();
function subscribeKeycap(fn: () => void): () => void {
  keycapListeners.add(fn);
  return () => { keycapListeners.delete(fn); };
}
function readKeycap(): "F8" | "/" {
  return f8SearchBinders > 0 ? "F8" : "/";
}

export function useF8OpensSearch(active = true): void {
  useEffect(() => {
    if (!active) return undefined;
    f8SearchBinders += 1;
    for (const fn of keycapListeners) fn();
    return () => {
      f8SearchBinders -= 1;
      for (const fn of keycapListeners) fn();
    };
  }, [active]);
}

export function useSearchKeycap(): "F8" | "/" {
  return useSyncExternalStore(subscribeKeycap, readKeycap, readKeycap);
}
