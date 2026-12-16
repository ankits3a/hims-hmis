import type { WireRequestRow, WireTicket, WireTicketTimeline, WireTimelineStep } from "@hmis/contracts";

/**
 * #1154 (spec item 5, slice R3) — the Requests screen's pure half: a request's state word, the chips, the search, and
 * the courier-style timeline ("where it is · who had it") built from the ticket and its own timeline read. No I/O and
 * no i18n: every word is a locale key plus its values, so the screen and its tests agree.
 */

export type RequestState = "toApprove" | "toPick" | "picking" | "packed" | "onTheWay" | "delivered" | "short";
export type RequestChip = "all" | "toPick" | "packed" | "onTheWay" | "delivered" | "short" | "toApprove" | "stuck";
export const REQUEST_CHIPS: readonly RequestChip[] = ["all", "toPick", "packed", "onTheWay", "delivered", "short", "toApprove", "stuck"];
/** Chips that name a problem: gold-edged when their count is above zero (the Users pattern). */
export const PROBLEM_CHIPS: readonly RequestChip[] = ["toPick", "short", "stuck"];

/** Anything sent short: issued under what was approved (or asked), or arrived short at the ward. */
export function sentShort(t: WireTicket): boolean {
  if (t.status === "issued" && t.lines.some((l) => (l.qtyIssued ?? 0) < (l.qtyApproved ?? l.qtyBase))) return true;
  if ((t.delivery?.lines ?? []).some((l) => l.short > 0)) return true;
  return (t.shorts ?? []).length > 0;
}

/** A carrier has it once a porter took it: the ticket's custody counts carrier legs. */
const withPorter = (t: WireTicket): boolean => (t.custody?.legs ?? 0) > 0;

export function stateOf(row: WireRequestRow): RequestState {
  switch (row.under) {
    case "requested": return "toApprove";
    case "approved": return "toPick";
    case "picking": return "picking";
    case "in_transit": return withPorter(row.ticket) ? "onTheWay" : "packed";
    case "delivered": return sentShort(row.ticket) ? "short" : "delivered";
  }
}

/** The pill's tint: colour is state only (gold = attention, green = done, grey = waiting on someone else). */
export function pillOf(state: RequestState, stuck: boolean): "gd" | "on" | "" {
  if (stuck) return "gd";
  if (state === "delivered") return "on";
  if (state === "toPick" || state === "picking" || state === "onTheWay" || state === "short") return "gd";
  return "";
}

export function inChip(row: WireRequestRow, chip: RequestChip): boolean {
  const s = stateOf(row);
  switch (chip) {
    case "all": return true;
    case "toPick": return s === "toPick" || s === "picking";
    case "packed": return s === "packed";
    case "onTheWay": return s === "onTheWay";
    case "delivered": return s === "delivered" || s === "short";
    case "short": return sentShort(row.ticket);
    case "toApprove": return s === "toApprove";
    case "stuck": return row.lane === "stuck";
  }
}

/** Search: the request's four digits or full number, the ward, the shelf, an item, or a person on it. */
export function matchesRequest(row: WireRequestRow, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/^(request|अनुरोध)\s+/, "");
  if (q === "") return true;
  const t = row.ticket;
  const hay = [
    t.indentNo, t.department.name, t.department.code, t.shelf.name, t.shelf.code, t.requestedBy.name,
    t.approval.by?.name ?? "", t.claim?.by.name ?? "", row.holder?.name ?? "", t.custody?.holder?.name ?? "",
    ...t.lines.map((l) => `${l.itemName} ${l.itemCode}`),
  ].join(" \u0001 ").toLowerCase();
  return hay.includes(q);
}

/** "6 min", "1 h 05 min" — the age on the row and the drawer's pill. */
export function ageParts(minutes: number): { key: "min" | "hours"; n: number; h: number; m: string } {
  if (minutes < 60) return { key: "min", n: minutes, h: 0, m: "" };
  return { key: "hours", n: minutes, h: Math.floor(minutes / 60), m: String(minutes % 60).padStart(2, "0") };
}

/** The row's item summary: "Case sheet pads × 10" for one line, names joined for several. */
export function itemsSummary(t: WireTicket): string {
  if (t.lines.length === 1) return `${t.lines[0]!.itemName} × ${String(t.lines[0]!.qtyBase)}`;
  return t.lines.map((l) => l.itemName).join(" · ");
}

// ═══════════════════════════════ the courier timeline ═══════════════════════════════

export type CourierKey = "asked" | "approved" | "packed" | "porter" | "onTheWay" | "received";
export type CourierState = "done" | "now" | "next" | "refused";
/** One step: the locale key of WHAT and WHO with their values, the time (or "now"), and the dot's state. */
export type CourierStep = {
  key: CourierKey; state: CourierState;
  what: { key: string; values?: Record<string, string | number> };
  who: { key: string; values?: Record<string, string | number> } | null;
  at: string | null; now: boolean;
};

const first = (steps: readonly WireTimelineStep[], kinds: readonly WireTimelineStep["step"][]): WireTimelineStep | undefined =>
  steps.find((s) => kinds.includes(s.step));
const last = (steps: readonly WireTimelineStep[], kinds: readonly WireTimelineStep["step"][]): WireTimelineStep | undefined =>
  [...steps].reverse().find((s) => kinds.includes(s.step));

const CHANNEL_WORD: Record<WireTicket["channel"], string> = { phone: "viaPhone", web: "viaWeb", copilot: "viaCopilot", agent: "viaAgent" };

/**
 * Asked → approved → picked and packed → given to porter (QR) → on the way → received at the ward, from the ticket
 * and its timeline. A step that has happened is `done`; the one the request waits on is `now`; the rest `next`.
 * A decline, a cancel or a store's refusal marks its step `refused` and nothing after it is waited for. `row` is the
 * board's (the Requests drawer); the request's own page passes null and the clock (`now`) times the leg on the way.
 */
export function courierSteps(t: WireTicket, timeline: WireTicketTimeline, row: WireRequestRow | null, now: number = Date.now()): CourierStep[] {
  const steps = timeline.steps;
  const out: CourierStep[] = [];
  const raise = first(steps, ["raise", "re_raise", "re_ask"]);
  out.push({
    key: "asked", state: "done", what: { key: "asked" },
    who: { key: "askedBy", values: { name: t.requestedBy.name, via: CHANNEL_WORD[t.channel] } }, at: raise?.at ?? t.requestedAt, now: false,
  });

  // Approval: the HOD's stamp, a decline, an emergency sent first, or still waited for.
  const approve = first(steps, ["approve"]);
  const decline = first(steps, ["decline"]);
  let blocked = false;
  if (decline !== undefined) {
    out.push({ key: "approved", state: "refused", what: { key: "notApproved" }, who: { key: "byName", values: { name: decline.who?.name ?? "" } }, at: decline.at, now: false });
    blocked = true;
  } else if (approve !== undefined) {
    out.push({
      key: "approved", state: "done", what: { key: "approved" },
      who: { key: approve.forHod ? "byNameForHod" : "byName", values: { name: approve.who?.name ?? "" } }, at: approve.at, now: false,
    });
  } else if (t.approval.state === "not_needed" || (t.priority === "emergency" && t.status !== "requested")) {
    out.push({ key: "approved", state: "done", what: { key: t.approval.state === "not_needed" ? "approvalNotNeeded" : "sentBeforeApproval" }, who: null, at: null, now: false });
  } else {
    out.push({ key: "approved", state: "now", what: { key: "approved" }, who: { key: "waitingHod" }, at: null, now: true });
    blocked = true;
  }

  // Picked and packed: the issue, with how many lines went whole.
  const issue = first(steps, ["issue"]);
  const refusedAtStore = first(steps, ["reject", "cancel"]);
  if (issue !== undefined) {
    const whole = t.lines.filter((l) => (l.qtyIssued ?? 0) >= (l.qtyApproved ?? l.qtyBase)).length;
    const short = t.lines.length - whole;
    out.push({
      key: "packed", state: "done", what: { key: "packed" },
      who: { key: short > 0 ? "pickedShort" : "picked", values: { name: issue.who?.name ?? "", n: whole, m: t.lines.length, k: short } }, at: issue.at, now: false,
    });
  } else if (refusedAtStore !== undefined) {
    out.push({ key: "packed", state: "refused", what: { key: refusedAtStore.step === "cancel" ? "cancelled" : "refusedAtStore" }, who: { key: "byName", values: { name: refusedAtStore.who?.name ?? "" } }, at: refusedAtStore.at, now: false });
    blocked = true;
  } else if (!blocked) {
    out.push(t.claim !== null
      ? { key: "packed", state: "now", what: { key: "picking" }, who: { key: "pickingBy", values: { name: t.claim.by.name } }, at: t.claim.at, now: true }
      : { key: "packed", state: "now", what: { key: "packed" }, who: { key: "waitingPick" }, at: null, now: true });
    blocked = true;
  } else {
    out.push({ key: "packed", state: "next", what: { key: "packed" }, who: null, at: null, now: false });
  }

  // Given to porter, on the way, received — or collected at the store's counter (no porter).
  const take = first(steps, ["take"]);
  const handOver = last(steps, ["take", "hand_over", "take_over"]);
  const delivered = first(steps, ["deliver", "collect", "receive"]);
  const place = t.department.name;
  if (delivered?.step === "collect") {
    out.push({ key: "porter", state: "done", what: { key: "collected" }, who: { key: "byName", values: { name: delivered.who?.name ?? "" } }, at: delivered.at, now: false });
  } else if (take !== undefined) {
    const from = /^from (.*)$/.exec(take.note ?? "")?.[1] ?? "";
    out.push({ key: "porter", state: "done", what: { key: "porter" }, who: { key: "handed", values: { from, to: take.who?.name ?? "" } }, at: take.at, now: false });
  } else if (!blocked && delivered === undefined) {
    out.push({ key: "porter", state: "now", what: { key: "porter" }, who: { key: "waitingPorter" }, at: null, now: true });
    blocked = true;
  } else {
    out.push({ key: "porter", state: delivered === undefined ? "next" : "done", what: { key: "porter" }, who: null, at: null, now: false });
  }

  if (delivered?.step === "collect") {
    // No carrier leg: straight from the counter to the ward.
  } else if (delivered !== undefined) {
    out.push({
      key: "onTheWay", state: "done", what: { key: "onTheWay", values: { place } },
      who: handOver === undefined ? null : { key: "carried", values: { name: handOver.who?.name ?? "" } }, at: handOver?.at ?? null, now: false,
    });
  } else if (!blocked) {
    const holder = t.custody?.holder ?? row?.holder ?? null;
    out.push({
      key: "onTheWay", state: "now", what: { key: "onTheWay", values: { place } },
      // #1154 R7: the request's own page has no board row; its minutes on the way are since the last hand-off.
      who: { key: "carrying", values: { name: holder?.name ?? "", n: row?.minutes ?? (handOver === undefined ? 0 : Math.max(0, Math.floor((now - Date.parse(handOver.at)) / 60_000))) } }, at: null, now: true,
    });
    blocked = true;
  } else {
    out.push({ key: "onTheWay", state: "next", what: { key: "onTheWay", values: { place } }, who: null, at: null, now: false });
  }

  if (delivered !== undefined) {
    const shortAt = (t.delivery?.lines ?? []).reduce((a, l) => a + l.short, 0);
    out.push({
      key: "received", state: "done", what: { key: delivered.step === "collect" ? "collectedWard" : "received" },
      who: { key: shortAt > 0 ? "signedShort" : "signed", values: { name: delivered.who?.name ?? "", k: shortAt } }, at: delivered.at, now: false,
    });
  } else {
    out.push({ key: "received", state: "next", what: { key: "received" }, who: { key: "signs" }, at: null, now: false });
  }
  return out;
}

/** The plain sentences under "what was asked, what was sent": every line that went short, and why when we know. */
export type ShortSentence = { key: "cut" | "sentShort" | "arrivedShort"; values: Record<string, string | number> };
export function shortSentences(t: WireTicket): ShortSentence[] {
  const out: ShortSentence[] = [];
  for (const l of t.lines) {
    if (l.qtyApproved !== null && l.qtyApproved < l.qtyBase) out.push({ key: "cut", values: { item: l.itemName, approved: l.qtyApproved, asked: l.qtyBase } });
    if (t.status === "issued" && l.qtyIssued !== null && l.qtyIssued < (l.qtyApproved ?? l.qtyBase)) {
      out.push({ key: "sentShort", values: { item: l.itemName, sent: l.qtyIssued, asked: l.qtyApproved ?? l.qtyBase } });
    }
  }
  for (const s of t.shorts ?? []) {
    const name = t.lines.find((l) => l.lineIdx === s.lineIdx)?.itemName ?? "";
    out.push({ key: "arrivedShort", values: { item: name, n: s.qty, name: s.with.name } });
  }
  return out;
}
