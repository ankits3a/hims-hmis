import type { WirePayDue, WirePayPayment, WirePayRun, WirePaySource, WirePayToBook, WirePayingDesk } from "@hmis/contracts";

/**
 * #1154 (R10) — THE PAYING DESK'S LIST, DERIVED (pure; `stores-pay.tsx` draws it). One book for pharmacy and Stores
 * (decision 0099 Q4): the deliveries and services waiting for their bill ("To book"), the booked bills (on hold, ready to
 * pay, in a run), the open payment runs and this month's payments. With no chip pressed the list is the open book (what
 * is still to book or to pay); a chip narrows it, and "Payment runs" and "Paid this month" show their own records.
 */
export type PayChip = "toBook" | "onHold" | "dueSoon" | "ready" | "runs" | "paid";
export const PAY_CHIPS: readonly PayChip[] = ["toBook", "onHold", "dueSoon", "ready", "runs", "paid"];
/** Chips that name a problem: gold while their count is above 0 (the board's Paying artboard). */
export const PAY_WARN: ReadonlySet<PayChip> = new Set(["onHold", "dueSoon"]);
/** "Due in 5 days": decision 0101's MSME notice window, overdue included. */
export const DUE_SOON_DAYS = 5;

export type PayShow = "all" | "stores" | "pharmacy";
export type BillState = "onHold" | "ready" | "inRun";
export type PayRow =
  | { kind: "doc"; key: string; doc: WirePayToBook }
  | { kind: "bill"; key: string; bill: WirePayDue; state: BillState }
  | { kind: "run"; key: string; run: WirePayRun }
  | { kind: "payment"; key: string; payment: WirePayPayment };

export const billState = (b: WirePayDue): BillState => (b.status === "on_hold" ? "onHold" : b.status === "in_run" ? "inRun" : "ready");
const OPEN_RUN: ReadonlySet<WirePayRun["status"]> = new Set(["draft", "pending_authorisation", "authorised"]);
const istMonth = (d: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" }).format(d);

/** Every record the desk can list: bills (the server's order: MSME due soon first, then by due date), then deliveries to book (oldest first), runs, payments. */
export function payRows(desk: WirePayingDesk, now: Date = new Date()): PayRow[] {
  const month = istMonth(now);
  return [
    ...desk.due.map((b): PayRow => ({ kind: "bill", key: `bill:${b.billId}`, bill: b, state: billState(b) })),
    ...desk.toBook.map((d): PayRow => ({ kind: "doc", key: `${d.kind}:${d.id}`, doc: d })),
    ...desk.runs.filter((r) => OPEN_RUN.has(r.status)).map((r): PayRow => ({ kind: "run", key: `run:${r.id}`, run: r })),
    ...desk.payments.filter((p) => p.paidOn.slice(0, 7) === month).map((p): PayRow => ({ kind: "payment", key: `pay:${p.id}`, payment: p })),
  ];
}

export function inChip(r: PayRow, chip: PayChip | null): boolean {
  if (chip === null) return r.kind === "doc" || r.kind === "bill";
  switch (chip) {
    case "toBook": return r.kind === "doc";
    case "onHold": return r.kind === "bill" && r.state === "onHold";
    case "dueSoon": return r.kind === "bill" && r.bill.daysLeft <= DUE_SOON_DAYS;
    case "ready": return r.kind === "bill" && r.state === "ready";
    case "runs": return r.kind === "run";
    case "paid": return r.kind === "payment";
  }
}

const sourceOf = (r: PayRow): WirePaySource | null => (r.kind === "doc" ? r.doc.source ?? null : r.kind === "bill" ? r.bill.source ?? null : null);

/** "Show": Stores only keeps Stores and mixed bills; pharmacy only keeps pharmacy and mixed. A run or a payment is one book's. */
export function shown(r: PayRow, show: PayShow): boolean {
  const s = sourceOf(r);
  if (show === "all" || s === null) return true;
  return s === "both" || s === show;
}

/** Search: supplier, bill no. (ours or the supplier's), PO, the delivery's number or invoice no., a run's or a payment's number, a UTR. */
export function matches(r: PayRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const hay = r.kind === "doc" ? [r.doc.vendorName, r.doc.no, r.doc.poNo, r.doc.invoiceNo]
    : r.kind === "bill" ? [r.bill.vendorName, r.bill.billNo, r.bill.vendorBillNo, r.bill.poNo]
    : r.kind === "run" ? [r.run.runNo]
    : [r.payment.vendorName, r.payment.paymentNo, r.payment.runNo, r.payment.reference];
  return hay.some((x) => x != null && x.toLowerCase().includes(q));
}

export function chipCounts(rows: readonly PayRow[]): Record<PayChip, number> {
  const out = { toBook: 0, onHold: 0, dueSoon: 0, ready: 0, runs: 0, paid: 0 } as Record<PayChip, number>;
  for (const c of PAY_CHIPS) out[c] = rows.filter((r) => inChip(r, c)).length;
  return out;
}

/** Old links: the S6a desk's `?tab=` (the notices and Now cards carry `?tab=due`) → the chip or view it is now. */
export type PayView = "book" | "exports" | "msme" | "settings" | "steps";
export function fromTab(tab: string | undefined): { chip: PayChip | null; view: PayView } {
  switch (tab) {
    case "toBook": return { chip: "toBook", view: "book" };
    case "holds": return { chip: "onHold", view: "book" };
    case "due": return { chip: "dueSoon", view: "book" };
    case "runs": return { chip: "runs", view: "book" };
    case "payments": return { chip: "paid", view: "book" };
    case "exports": return { chip: null, view: "exports" };
    case "tax": return { chip: null, view: "settings" };
    case "msme": return { chip: null, view: "msme" };
    case "steps": return { chip: null, view: "steps" };
    default: return { chip: null, view: "book" };
  }
}
