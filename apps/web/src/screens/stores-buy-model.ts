import type {
  StoresBand, WireAward, WireBuyException, WireBuyGroup, WireBuyRow, WireBuyingDesk, WirePurchaseRequest, WireRfq, WireStoresPoRow,
} from "@hmis/contracts";

/**
 * #1154 (R4, spec item 7) — BUYING AS ONE SCREEN: every purchase is one line through seven steps, asked → billed.
 *
 * A purchase is what the engine already has, never a new record: an ask (a purchase request) until the buyer starts
 * buying it, then the group it was put in (its quote request, the chosen supplier, the orders made from that choice, the
 * bills booked against those orders). A committee member or the owner, who sees no groups, sees the choice waiting for
 * them. The step a purchase is on, and the one act that moves it, are derived here from the reads the S5 screens already
 * make (`GET stores/buying/desk`, the asks to approve, my asks); every act stays the S5 intent it always was, with its
 * own guards, bands and audit rows.
 *
 * `done` counts finished steps: the dots before it are green, the dot AT it is the step being worked on (gold, red when
 * the purchase was refused there), the rest are grey. `next` names that step's act or wait in a few words.
 */
export const STEPS = ["asked", "approved", "quotes", "chosen", "ordered", "received", "billed"] as const;

export type Next =
  | "approve" | "waitApproval" | "declined" | "cancelled" | "withBuyer"
  | "start" | "getQuote" | "askQuotes" | "waitException" | "sendQuotes" | "quotesOut" | "choose"
  | "approveChoice" | "waitChoice" | "makeOrder" | "submitOrder" | "approveOrder" | "waitOrder" | "sendOrder"
  | "receiving" | "late" | "toBill" | "done";

export type Chip = "all" | "needsMe" | "asked" | "quotesOut" | "ready" | "ordered" | "late" | "billed";
export const CHIPS: readonly Chip[] = ["all", "needsMe", "asked", "quotesOut", "ready", "ordered", "late", "billed"];
/** A chip that names a problem turns gold when its count is above zero (the house list pattern). */
export const WARN_CHIPS: readonly Chip[] = ["needsMe", "late"];

export type Priority = WirePurchaseRequest["priority"];
export type Dept = { id: string; code: string; name: string };

export type Purchase = {
  /** `ask:<prId>`, `group:<groupId>` or `award:<awardId>` — stable while the purchase stays on that record. */
  key: string;
  kind: "ask" | "group" | "award";
  items: { name: string; qty: number; uom: string }[];
  departments: Dept[];
  /** The central store's own purchase (no department asked). */
  central: boolean;
  estimatePaise: number;
  band: StoresBand;
  equipment: boolean;
  priority: Priority;
  done: number;
  next: Next;
  /** Declined or cancelled: the dot at `done` is red. */
  refused: boolean;
  needsMe: boolean;
  lateDays: number;
  /** The newest bill date, once every order of the purchase is billed. */
  billedOn: string | null;
  /** For sorting: when it was asked or grouped. */
  at: string;
  prIds: string[];
  prNos: string[];
  pr: WirePurchaseRequest | null;
  row: WireBuyRow | null;
  group: WireBuyGroup | null;
  rfq: WireRfq | null;
  award: WireAward | null;
  pos: WireStoresPoRow[];
  exception: WireBuyException | null;
  /** The ask is on my "to approve" list (the server's own answer). */
  approvable: boolean;
  /** Quote request: quotes in, suppliers asked, and whether the quotes are still sealed. */
  quotesIn: number;
  invited: number;
  sealed: boolean;
};

export type BuyInput = {
  toApprove: readonly WirePurchaseRequest[];
  mine: readonly WirePurchaseRequest[];
  desk: WireBuyingDesk | null;
  now: Date;
};

const PRIORITY_RANK: Record<Priority, number> = { emergency: 0, urgent: 1, routine: 2 };
const SENT = ["sent", "part_received"];
const EXC_BOUGHT = ["approved", "confirmed", "overdue"];

/** Today in India as `YYYY-MM-DD` (a delivery date and a bill date are Indian calendar days). */
export function istDay(now: Date): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

function daysBetween(fromDay: string, toDay: string): number {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86_400_000);
}

function base(key: string, kind: Purchase["kind"], over: Partial<Purchase>): Purchase {
  return {
    key, kind, items: [], departments: [], central: false, estimatePaise: 0, band: "A", equipment: false, priority: "routine", done: 0, next: "waitApproval",
    refused: false, needsMe: false, lateDays: 0, billedOn: null, at: "", prIds: [], prNos: [], pr: null, row: null, group: null, rfq: null, award: null,
    pos: [], exception: null, approvable: false, quotesIn: 0, invited: 0, sealed: false, ...over,
  };
}

function fromAsk(pr: WirePurchaseRequest, approvable: boolean): Purchase {
  const p = base(`ask:${pr.id}`, "ask", {
    items: pr.lines.map((l) => ({ name: l.itemName, qty: l.qtyBase, uom: l.baseUom })), departments: pr.department === null ? [] : [pr.department],
    central: pr.department === null, estimatePaise: pr.estimatePaise, band: pr.band, equipment: pr.lines.some((l) => l.equipment), priority: pr.priority,
    at: pr.raisedAt, prIds: [pr.id], prNos: [pr.prNo], pr, approvable,
  });
  if (pr.status === "requested") return { ...p, done: 1, next: approvable ? "approve" : "waitApproval", needsMe: approvable };
  if (pr.status === "approved") return { ...p, done: 2, next: "withBuyer" };
  return { ...p, done: 1, refused: true, next: pr.status };
}

function fromRow(r: WireBuyRow, buyer: boolean): Purchase {
  const lines = r.lines.filter((l) => l.groupId === null);
  return base(`ask:${r.prId}`, "ask", {
    items: lines.map((l) => ({ name: l.itemName, qty: l.qtyBase, uom: l.baseUom })), departments: r.department === null ? [] : [r.department],
    central: r.department === null, estimatePaise: lines.reduce((a, l) => a + l.estimatePaise, 0), band: r.band, priority: r.priority, prIds: [r.prId],
    prNos: [r.prNo], row: { ...r, lines }, done: 2, next: "start", needsMe: buyer,
  });
}

function fromGroup(g: WireBuyGroup, desk: WireBuyingDesk, now: Date): Purchase {
  const asks = g.asks ?? [];
  const depts = new Map<string, Dept>();
  for (const a of asks) if (a.department !== null) depts.set(a.department.id, a.department);
  const priority = asks.reduce<Priority>((m, a) => (PRIORITY_RANK[a.priority] < PRIORITY_RANK[m] ? a.priority : m), "routine");
  const rfq = g.rfqId === null ? null : desk.rfqs.find((r) => r.id === g.rfqId) ?? null;
  const award = g.awardId === null ? null : desk.awards.find((a) => a.id === g.awardId) ?? null;
  const pos = award === null ? [] : desk.pos.filter((p) => p.awardId === award.id && p.status !== "cancelled");
  const exception = (desk.exceptions ?? []).find((e) => e.groupId === g.id && e.status !== "refused") ?? null;
  const p = base(`group:${g.id}`, "group", {
    items: mergeItems(g.lines.map((l) => ({ name: l.itemName, qty: l.qtyBase, uom: l.baseUom }))), departments: [...depts.values()],
    central: depts.size === 0, estimatePaise: g.estimatePaise, band: g.band, equipment: g.equipment, priority, at: g.createdAt,
    prIds: [...new Set(g.lines.map((l) => l.prId))], prNos: asks.map((a) => a.prNo), group: g, rfq, award, pos, exception,
  });
  const buyer = desk.can.buy;
  if (award !== null) return { ...p, ...awardStage(award, pos, buyer, now) };
  if (rfq !== null) {
    const sealed = now.getTime() < Date.parse(rfq.replyBy) && rfq.received < rfq.invitees.length;
    const q = { quotesIn: rfq.received, invited: rfq.invitees.length, sealed };
    if (rfq.status === "drafted") return { ...p, ...q, done: 2, next: "sendQuotes", needsMe: buyer };
    if (sealed || rfq.received === 0) return { ...p, ...q, done: 2, next: "quotesOut" };
    return { ...p, ...q, done: 3, next: "choose", needsMe: buyer };
  }
  const bought = exception !== null && EXC_BOUGHT.includes(exception.status);
  if (exception !== null && !bought) return { ...p, done: 2, next: "waitException", needsMe: exception.mine !== null };
  if (g.band === "A" || bought) {
    // One quote typed in, or every line on a live rate contract: the supplier can be chosen and the order made.
    const ready = g.quotes > 0 || (g.lines.length > 0 && g.lines.every((l) => l.estimateSource === "contract"));
    return { ...p, done: ready ? 3 : 2, next: ready ? "choose" : "getQuote", needsMe: buyer, quotesIn: g.quotes };
  }
  return { ...p, done: 2, next: "askQuotes", needsMe: buyer };
}

/** From the chosen supplier on: the choice's approval, then its orders (made, approved, sent, received, billed). */
function awardStage(award: WireAward, pos: WireStoresPoRow[], buyer: boolean, now: Date): Partial<Purchase> {
  if (award.status !== "approved") {
    const mine = award.mine?.canSign === true;
    return { done: 3, next: mine ? "approveChoice" : "waitChoice", needsMe: mine };
  }
  if (pos.length === 0) return { done: 4, next: "makeOrder", needsMe: buyer };
  if (pos.some((p) => p.status === "draft")) return { done: 4, next: "submitOrder", needsMe: buyer };
  if (pos.some((p) => p.status === "pending_approval")) {
    const mine = pos.some((p) => p.status === "pending_approval" && p.mayApprove === true);
    return { done: 4, next: mine ? "approveOrder" : "waitOrder", needsMe: mine };
  }
  if (pos.some((p) => p.status === "approved")) return { done: 4, next: "sendOrder", needsMe: buyer };
  if (pos.some((p) => SENT.includes(p.status))) {
    const today = istDay(now);
    const late = pos.filter((p) => SENT.includes(p.status) && p.expectedDate != null && p.expectedDate < today)
      .reduce((m, p) => Math.max(m, daysBetween(p.expectedDate!, today)), 0);
    return { done: 5, next: late > 0 ? "late" : "receiving", lateDays: late };
  }
  const bills = pos.map((p) => p.billedOn ?? null);
  if (bills.some((b) => b === null)) return { done: 6, next: "toBill" };
  return { done: 7, next: "done", billedOn: bills.reduce<string>((m, b) => (b! > m ? b! : m), "") };
}

function fromAward(a: WireAward): Purchase {
  const p = base(`award:${a.id}`, "award", {
    items: mergeItems(a.lines.map((l) => ({ name: l.itemName, qty: l.qtyBase, uom: "" }))), estimatePaise: a.totalPaise, band: a.band, equipment: a.equipment,
    at: a.proposedAt, award: a,
  });
  if (a.status === "approved") return { ...p, done: 4, next: "withBuyer" };
  const mine = a.mine?.canSign === true;
  return { ...p, done: 3, next: mine ? "approveChoice" : "waitChoice", needsMe: mine };
}

/** One row per item, quantities added (an award names an item once per supplier line). */
function mergeItems(items: { name: string; qty: number; uom: string }[]): { name: string; qty: number; uom: string }[] {
  const out = new Map<string, { name: string; qty: number; uom: string }>();
  for (const it of items) {
    const was = out.get(it.name);
    out.set(it.name, was === undefined ? { ...it } : { ...was, qty: was.qty + it.qty });
  }
  return [...out.values()];
}

/** Every purchase this person may see, the ones that need them first, then the most urgent, then the newest. */
export function buildPurchases({ toApprove, mine, desk, now }: BuyInput): Purchase[] {
  const out: Purchase[] = [];
  const seen = new Set<string>();
  if (desk !== null) {
    for (const g of desk.groups) {
      const p = fromGroup(g, desk, now);
      out.push(p);
      for (const id of p.prIds) seen.add(id);
    }
    for (const r of desk.groupable) {
      if (r.lines.every((l) => l.groupId !== null)) continue;
      out.push(fromRow(r, desk.can.buy));
      seen.add(r.prId);
    }
    const inGroups = new Set(desk.groups.map((g) => g.awardId));
    for (const a of desk.awards) if (!inGroups.has(a.id) && a.mine !== null && !desk.can.buy) out.push(fromAward(a));
  }
  for (const pr of toApprove) {
    if (seen.has(pr.id)) continue;
    out.push(fromAsk(pr, true));
    seen.add(pr.id);
  }
  for (const pr of mine) {
    if (seen.has(pr.id)) continue;
    out.push(fromAsk(pr, false));
    seen.add(pr.id);
  }
  return out.sort((a, b) => Number(b.needsMe) - Number(a.needsMe) || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || b.at.localeCompare(a.at));
}

export function inChip(p: Purchase, chip: Chip, now: Date): boolean {
  switch (chip) {
    case "all": return true;
    case "needsMe": return p.needsMe;
    case "asked": return p.done === 1 && !p.refused;
    case "quotesOut": return p.next === "quotesOut";
    case "ready": return p.next === "choose";
    case "ordered": return p.done === 5;
    case "late": return p.lateDays > 0;
    case "billed": return p.billedOn !== null && p.billedOn.slice(0, 7) === istDay(now).slice(0, 7);
  }
}

export function chipCounts(list: readonly Purchase[], now: Date): Record<Chip, number> {
  const out = Object.fromEntries(CHIPS.map((c) => [c, 0])) as Record<Chip, number>;
  for (const p of list) for (const c of CHIPS) if (inChip(p, c, now)) out[c] += 1;
  return out;
}

/** Search-first: item names, departments, ask numbers (any part, so the last 4 digits work), supplier names, order numbers. */
export function matches(p: Purchase, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const hay = [
    ...p.items.map((i) => i.name), ...p.departments.map((d) => `${d.name} ${d.code}`), ...p.prNos, p.rfq?.rfqNo ?? "",
    ...(p.rfq?.invitees.map((i) => i.name) ?? []), ...(p.award?.lines.map((l) => l.vendorName) ?? []), ...p.pos.map((o) => `${o.poNo} ${o.vendorName}`),
    p.group?.label ?? "",
  ].join(" ").toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

/** The dot states of the step bar: `done` green, the one at `done` gold (red when refused there), the rest empty. */
export function dots(p: Pick<Purchase, "done" | "refused">): ("done" | "now" | "refused" | "todo")[] {
  return STEPS.map((_, i) => (i < p.done ? "done" : i === p.done ? (p.refused ? "refused" : "now") : "todo"));
}

/** A purchase opened from an old link: an ask (`?pr=`), a choice (`?award=`) or an order (`?po=`). */
export function findPurchase(list: readonly Purchase[], by: { pr?: string | undefined; award?: string | undefined; po?: string | undefined }): Purchase | undefined {
  if (by.pr !== undefined) return list.find((p) => p.prIds.includes(by.pr!));
  if (by.award !== undefined) return list.find((p) => p.award?.id === by.award);
  if (by.po !== undefined) return list.find((p) => p.pos.some((o) => o.id === by.po));
  return undefined;
}
