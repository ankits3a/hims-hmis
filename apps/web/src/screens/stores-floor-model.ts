import type { WireGatePass, WirePickList, WirePickLine, WireRequestRow, WireTicket } from "@hmis/contracts";

/**
 * #1154 (phase 2, slice R7) — THE STORE FLOOR'S PURE HALF: To pick's chips, order and row state; the pick drawer's
 * "send" boxes (capped at what the store holds) and the one sentence that explains a short; the gate passes' chips and
 * search. No I/O and no i18n: every word is a locale key plus its values, so the screens and their tests agree.
 */

// ═══════════════════════════════ To pick ═══════════════════════════════

export type PickChip = "toPick" | "urgent" | "mine" | "packed" | "night";
export const PICK_CHIPS: readonly PickChip[] = ["toPick", "urgent", "mine", "packed", "night"];

/** A to-pick row's state: gold = someone waits on the reader (an urgent one not started, or theirs in hand). */
export type PickState = "notPicked" | "approved" | "mine" | "theirs";
export function pickStateOf(t: WireTicket, me: string | null, mineHere: boolean): PickState {
  if (mineHere || (t.claim !== null && t.claim.by.id === me)) return "mine";
  if (t.claim !== null) return "theirs";
  return t.priority === "routine" ? "approved" : "notPicked";
}
export const PICK_PILL: Record<PickState, "gd" | "on" | ""> = { notPicked: "gd", mine: "gd", approved: "on", theirs: "" };

const RANK: Record<WireTicket["priority"], number> = { emergency: 0, urgent: 1, routine: 2 };
/** "Oldest and urgent first": emergencies, then urgent, then routine; oldest first within each. */
export function sortToPick(tickets: readonly WireTicket[]): WireTicket[] {
  return [...tickets].sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.clockFrom.localeCompare(b.clockFrom));
}

export function inPickChip(t: WireTicket, chip: Exclude<PickChip, "packed">, me: string | null, mine: ReadonlySet<string>): boolean {
  switch (chip) {
    case "toPick": return true;
    case "urgent": return t.priority !== "routine";
    case "mine": return mine.has(t.id) || (t.claim !== null && t.claim.by.id === me);
    case "night": return t.night;
  }
}

/** Packed, waiting for a porter: issued, on the board's way lane, and no porter has scanned it yet. */
export const isPacked = (r: WireRequestRow): boolean => r.under === "in_transit" && (r.ticket.custody?.legs ?? 0) === 0;

/** Minutes since the request's clock started (its age on the list). */
export const minutesSince = (iso: string, now: number): number => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));

// ═══════════════════════════════ the pick drawer ═══════════════════════════════

/** What the store should send on a line: what the HOD approved, else what was asked. */
export const wantOf = (l: WireTicket["lines"][number]): number => l.qtyApproved ?? l.qtyBase;

/** The send box's ceiling: what was approved, and never more than the store holds (when the store's read is in). */
export function sendCap(l: WireTicket["lines"][number], line: WirePickLine | undefined): number {
  return line === undefined ? wantOf(l) : Math.max(0, Math.min(wantOf(l), line.available));
}

/** The pick list's order: by item code (codes are category-prefixed, so a category's shelf is walked once), then line. */
export function pickOrder(t: WireTicket, list: WirePickList | undefined): WireTicket["lines"] {
  const code = new Map((list?.lines ?? []).map((l) => [l.lineIdx, l.itemCode]));
  return [...t.lines].sort((a, b) => (code.get(a.lineIdx) ?? a.itemCode).localeCompare(code.get(b.lineIdx) ?? b.itemCode) || a.lineIdx - b.lineIdx);
}

/** A line's note under its name: the store holds less than asked (or none), else which batch goes first when it matters. */
export type LineNote = { key: "held" | "none" | "oldest"; values: Record<string, string | number>; tone: "gold" | "red" | "dim" } | null;
export function lineNote(l: WireTicket["lines"][number], line: WirePickLine | undefined): LineNote {
  if (line === undefined) return null;
  if (line.available === 0 && wantOf(l) > 0) return { key: "none", values: {}, tone: "red" };
  if (line.available < wantOf(l)) return { key: "held", values: { n: line.available }, tone: "gold" };
  if (line.batchCount > 1 && line.batches[0] !== undefined) return { key: "oldest", values: { batch: line.batches[0].batchNo }, tone: "dim" };
  return null;
}

/** One sentence per line going short: why, and what the ward will see. */
export type SendSentence = { key: "shelfShort" | "noneHeld" | "sendLess"; values: Record<string, string | number> };
export function sendSentences(t: WireTicket, list: WirePickList | undefined, send: Readonly<Record<number, number>>): SendSentence[] {
  const out: SendSentence[] = [];
  const byIdx = new Map((list?.lines ?? []).map((l) => [l.lineIdx, l]));
  for (const l of pickOrder(t, list)) {
    const want = wantOf(l);
    const line = byIdx.get(l.lineIdx);
    const s = send[l.lineIdx] ?? sendCap(l, line);
    if (s >= want) continue;
    if (line !== undefined && line.available === 0) out.push({ key: "noneHeld", values: { item: l.itemName, asked: want } });
    else if (line !== undefined && line.available < want && s === line.available) out.push({ key: "shelfShort", values: { item: l.itemName, asked: want, held: line.available, short: want - s } });
    else out.push({ key: "sendLess", values: { item: l.itemName, asked: want, send: s, short: want - s } });
  }
  return out;
}

/**
 * The issue's body: nothing when every box holds what the store would send by itself (the server's own default, what
 * the approved quantity and the store allow), else every line with its box. The server still caps at what was approved.
 */
export function issueLines(t: WireTicket, list: WirePickList | undefined, send: Readonly<Record<number, number>>): { lineIdx: number; qtyBase: number }[] | undefined {
  const byIdx = new Map((list?.lines ?? []).map((l) => [l.lineIdx, l]));
  const changed = t.lines.some((l) => send[l.lineIdx] !== undefined && send[l.lineIdx] !== sendCap(l, byIdx.get(l.lineIdx)));
  if (!changed) return undefined;
  return t.lines.map((l) => ({ lineIdx: l.lineIdx, qtyBase: send[l.lineIdx] ?? sendCap(l, byIdx.get(l.lineIdx)) }));
}

/** The last four digits of a request number: what a porter types, what the hand-over panel shows big. */
export const last4 = (no: string): string => no.slice(-4);

// ═══════════════════════════════ gate passes ═══════════════════════════════

export type PassChip = "all" | "out" | "dueToday" | "overdue" | "returned" | "nonReturnable";
export const PASS_CHIPS: readonly PassChip[] = ["all", "out", "dueToday", "overdue", "returned", "nonReturnable"];
/** Chips that name a problem: gold-edged while their count is above zero. */
export const PASS_PROBLEM_CHIPS: readonly PassChip[] = ["dueToday", "overdue"];

/** Today's IST calendar day, YYYY-MM-DD (the pass's due-back day is one). */
export const istToday = (now: Date = new Date()): string => now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export function inPassChip(p: WireGatePass, chip: PassChip, today: string): boolean {
  switch (chip) {
    case "all": return true;
    case "out": return p.status === "out" || p.status === "overdue";
    case "dueToday": return p.kind === "returnable" && p.status === "out" && p.dueBack === today;
    case "overdue": return p.status === "overdue";
    case "returned": return p.status === "back";
    case "nonReturnable": return p.kind === "non_returnable";
  }
}

const STATUS_RANK: Record<WireGatePass["status"], number> = { overdue: 0, out: 1, raised: 2, back: 3, closed: 4 };
/** Overdue first, then out (soonest due first), then not out yet, then the finished ones, newest first. */
export function sortPasses(passes: readonly WireGatePass[]): WireGatePass[] {
  return [...passes].sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]
    || (a.dueBack ?? "9999").localeCompare(b.dueBack ?? "9999") || b.raisedAt.localeCompare(a.raisedAt));
}

/** Search: the pass number (or its last four), to whom, the store, an item, who raised it. */
export function matchesPass(p: WireGatePass, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const hay = [p.passNo, p.party, p.store.name, p.raisedBy.name, p.ref?.no ?? "", ...p.lines.map((l) => `${l.itemName} ${l.itemCode}`)].join(" \u0001 ").toLowerCase();
  return hay.includes(q);
}

/** "Pass pill": colour is state only — red overdue, gold out (it has to come back), green back, grey otherwise. */
export const PASS_PILL: Record<WireGatePass["status"], "rd" | "gd" | "on" | ""> = { overdue: "rd", out: "gd", back: "on", raised: "", closed: "" };
