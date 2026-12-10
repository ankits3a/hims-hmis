import { api } from "./api";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-COPILOT — THE DESK COPILOT, FROM THE BROWSER
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * One call, through `api()` and therefore through the `/api` prefix and the caller's own bearer
 * token. There is NO provider credential in this bundle and there never will be: FD-8 rejected a
 * browser-side key in as many words — *"a browser-side key would put a gateway credential in a
 * bundle every user of the hospital can read"* — and the server holds the only one.
 */
export type CopilotAnswer = {
  key: string;
  params: Record<string, string | number>;
  payload?: unknown;
};

/**
 * E0.2 / E2.1 — a signed proposal, handed back to `POST /copilot/confirm` exactly as it came. The web
 * never reads inside it: what the clerk is shown comes from the answer's `payload`.
 */
export type CopilotProposal = { id: string; [k: string]: unknown };

export type CopilotReply = {
  answer: CopilotAnswer;
  /** Where the routing came from. Shown to the clerk — `triage.ts`'s rule about hidden origins. */
  source: "phrasebook" | "model" | "none";
  intent: string | null;
  /** E2.1 — options to pick ONE of; the answer's payload (`CopilotApptPick`) says which is which. */
  proposals?: CopilotProposal[];
};

export type CopilotConfirmOutcome =
  | "done" | "invalid" | "expired" | "notAct" | "halted" | "notPermitted" | "alreadyDone" | "stateChanged" | "failed";

/** E0.2 — the one human tap: the server re-checks everything and writes, or answers why not. */
export function confirmCopilot(proposal: CopilotProposal): Promise<{ outcome: CopilotConfirmOutcome; answer: CopilotAnswer }> {
  return api<{ outcome: CopilotConfirmOutcome; answer: CopilotAnswer }>("POST", "/copilot/confirm", { proposal });
}

/** The day report's payload, when `intent` is `my_day_report`. Mirrors `kernel/desk`'s own shape. */
export type CopilotDayReport = {
  date: string;
  provisional: boolean;
  sections: { key: string; titleKey: string; columnKeys: string[]; rows: string[][]; totals?: string[] }[];
};

export function askCopilot(
  question: string,
  /**
   * The names currently ON the screen, so the server can mask them by value before anything could
   * reach a model. A UHID has a shape a regular expression finds; a name does not, and this screen
   * is the only thing that knows which people it is displaying. See `kernel/copilot/mask.ts`.
   */
  terms: string[],
  date?: string,
  /** E0.1 — the asking screen for the ledger: the route's first path segment, never a full path. */
  screen?: string,
): Promise<CopilotReply> {
  return api<CopilotReply>("POST", "/copilot/ask", { question, terms, date, screen });
}

/** E0.1 — has this user dismissed the staff notice (owner ruling 2026-10-10: notice first)? */
export function getCopilotNotice(): Promise<{ seen: boolean }> {
  return api<{ seen: boolean }>("GET", "/copilot/notice");
}

export function dismissCopilotNotice(): Promise<void> {
  return api<void>("POST", "/copilot/notice");
}

/**
 * #1154 D8 — another one-time notice in the same store: a role's walkthrough (`@hmis/contracts` `ONE_TIME_NOTICES`).
 * Skipped or finished once, remembered for this person on every computer.
 */
export function getOneTimeNotice(key: string): Promise<{ seen: boolean }> {
  return api<{ seen: boolean }>("GET", `/copilot/notice?key=${encodeURIComponent(key)}`);
}

export function dismissOneTimeNotice(key: string): Promise<void> {
  return api<void>("POST", `/copilot/notice?key=${encodeURIComponent(key)}`);
}

export type CopilotRouteTimings = { asks: number; p50Ms: number | null; p95Ms: number | null };

/** `GET /copilot/health` — one IST day's totals. Aggregate only: it names nobody. */
export type CopilotHealth = {
  date: string;
  asks: number;
  askers: number;
  byOutcome: Record<string, number>;
  byRoute: Record<"phrasebook" | "chooser" | "model" | "none", CopilotRouteTimings>;
  notUnderstoodShare: number | null;
  /** G3b — "Wrong" taps on the day's asks, and their share of answered asks (null with none answered). */
  wrongTaps: number;
  wrongShare: number | null;
  acts: number;
  /** #686 — confirm taps that day, every outcome; not counted in `asks`. */
  confirms: number;
  /** E0.5 — chooser + model calls that day and their ESTIMATED cost in rupees. */
  modelCalls: number;
  spendInr: number;
  cappedAsks: number;
  /** E0.5 — the daily cap (decision 0064) and whether today has reached it. */
  capInr: number;
  capped: boolean;
  /** E0.3 — the halted scopes now. */
  halts: { scope: CopilotHaltScope; haltedAt: string; reason: string | null }[];
};

export const COPILOT_HALT_SCOPES = ["read", "act", "draft", "global"] as const;
export type CopilotHaltScope = (typeof COPILOT_HALT_SCOPES)[number];

/** E0.3 — `POST /copilot/halt` (`copilot.halt.set`). */
export function haltCopilot(scope: CopilotHaltScope, reason?: string): Promise<unknown> {
  return api("POST", "/copilot/halt", reason === undefined ? { scope } : { scope, reason });
}

/** E0.3 — `POST /copilot/halt/clear` (`copilot.halt.clear`; global needs `copilot.halt.clear_global`). */
export function clearCopilotHalt(scope: CopilotHaltScope): Promise<unknown> {
  return api("POST", "/copilot/halt/clear", { scope });
}

export function getCopilotHealth(date?: string): Promise<CopilotHealth> {
  return api<CopilotHealth>("GET", date === undefined ? "/copilot/health" : `/copilot/health?date=${encodeURIComponent(date)}`);
}
