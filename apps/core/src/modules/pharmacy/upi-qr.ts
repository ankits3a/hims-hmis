import { and, eq, gt, gte, inArray, lt, or } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { pharmacyDispenseLines, pharmacyDispenses, pharmacyUpiQrs, stockReservations } from "../../kernel/db/schema";
import { istDayWindow } from "../../kernel/approvals/cumulative";
import { withTx } from "../../kernel/db/client";
import { encodeQr } from "../../kernel/printing/qr";
import { loadUpiPayee, previewInvoice, registerDrawerCloseGuard, upiPayUri } from "../billing";
import { MaterialsError, reserveStock } from "../materials";
import { getEncounter } from "../opd";
import { billDispense, invoiceInputsOf, judgeDispenseDiscount, pharmacyFreeAt, priceLines, requireSlipConfirmed } from "./bill";
import { UPI_HOLD_REF_TYPE, UPI_QR_MINUTES } from "./config";
import { pharmacyRoundingRule } from "./discount";
import { PharmacyError } from "./errors";
import { getDispense, getDispenseRow } from "./queue";
import { getRetailSale, planRetailUpiHold, sellRetailOnUpi } from "./retail";
import { planCreditUse } from "./store-credit";
import { effectiveStatus, getUpiQrRow, lapseUpiQrs, notWaiting, releaseUpiHold, voidWaitingQrs } from "./upi-qr-store";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { DocumentStore } from "../../kernel/documents/store";
import type { DiscountAsk } from "./discount";
import type { DispenseView } from "./queue";
import type { RetailHeld, RetailLineInput, RetailSaleInput, RetailSaleView } from "./retail";
import type { UpiQrRow } from "./upi-qr-store";

/**
 * ═══ SPEC #1073 — A UPI QR FOR THE EXACT BILL, PENDING UNTIL THE CASHIER CONFIRMS ═══
 *
 * Owner 2026-11-29 ("Yes, build all eight"), ruling 0103: the QR pays the hospital UPI id billing already holds for
 * tele-call (`billing/upi.ts` `loadUpiPayee`), and it is drawn the way tele-call draws its own — `upiPayUri` and the
 * kernel's `encodeQr`, on the server, so the counter PC and a 390 px phone show the same square. No payment company:
 * the cashier sees the money in the hospital's UPI app or soundbox and taps "Received" with the UPI reference.
 *
 *   show     — the bill as it stands is priced; the QR asks for the UPI part exactly (UPI alone to the paisa; in a
 *              split, what is left after the cash, on the cash rule — 0019). A `pending` row is the record of the
 *              ask. A desk ticket's pick is held at least 15 minutes from the QR; a walk-in cart is held by
 *              materials reservations for exactly 15. No invoice exists, so nothing leaves on credit (0013).
 *   received — the bill is checked unchanged and issued through the counter's own path (`billDispense`,
 *              `sellRetailOnUpi`) with ONE UPI tender of the QR's amount (plus the split's cash) and the reference
 *              billing still insists on (`tender_ref_required`). The QR is confirmed in that same transaction.
 *   void     — "Change mode", or any change to the bill: the QR stops waiting; a walk-in hold goes back.
 *   lapse    — 15 minutes with no "Received" (the pick sweep, every minute): "UPI not confirmed".
 *
 * Free medicines (0083), a zero UPI payable, or no UPI id set: no QR, and nothing is recorded.
 */
export type UpiQrStatus = "pending" | "confirmed" | "voided" | "lapsed";

export type UpiQrView = {
  id: string;
  kind: "dispense" | "walk_in";
  /** The desk ticket it was drawn for; null for a walk-in cart. */
  dispenseId: string | null;
  /** The bill's name on the patient's UPI app: the P-number, or the walk-in hold "W-12". */
  label: string;
  status: UpiQrStatus;
  /** What the QR asks for. */
  amountPaise: number;
  /** A split's cash part, taken across the counter; 0 for UPI alone. */
  cashPaise: number;
  vpa: string;
  payeeName: string;
  uri: string;
  /** The code's rows, '1' a dark module — drawn only while it waits; empty once it stopped. */
  qr: string[];
  raisedAt: Date;
  expiresAt: Date;
  closeReason: string | null;
};

export type UpiQrAnswer =
  | { qr: UpiQrView; reason: null }
  /** No QR, and nothing recorded: medicines are free, the UPI payable is zero, or the hospital has no UPI id set. */
  | { qr: null; reason: "free" | "zero_payable" | "no_upi_id" };

/** The bill a QR is drawn for, as the desk holds it: the split's cash, pharmacy credit spent first, the discount. */
export type UpiQrBillInput = { cashPaise?: number; useCreditPaise?: number; discount?: DiscountAsk & { approvalId?: string } };

export type UpiVoidReason = "mode_changed" | "bill_changed";

type StoredDiscount = (DiscountAsk & { approvalId?: string }) | null;
type DispenseLineKey = { lineId: string; batchId: string; qtyBase: number };
type CartLineKey = { lineIdx: number; medicineId: string; itemId: string; batchId: string; qtyBase: number; fefoOverride: boolean };

const minutes = (at: Date, n: number): Date => new Date(at.getTime() + n * 60_000);

function noteOf(label: string): string {
  return `Pharmacy ${label}`;
}

async function labelOf(db: Db | Tx, row: Pick<UpiQrRow, "kind" | "seq" | "dispenseId">): Promise<string> {
  if (row.kind === "walk_in" || row.dispenseId === null) return `W-${String(row.seq)}`;
  const d = (await db.select({ no: pharmacyDispenses.dispenseNo }).from(pharmacyDispenses).where(eq(pharmacyDispenses.id, row.dispenseId)))[0];
  return d?.no ?? row.dispenseId;
}

async function viewOf(db: Db | Tx, row: UpiQrRow, now: Date): Promise<UpiQrView> {
  const label = await labelOf(db, row);
  const uri = upiPayUri({ vpa: row.vpa, payeeName: row.payeeName }, row.amountPaise, noteOf(label));
  const status = effectiveStatus(row, now) as UpiQrStatus;
  return {
    id: row.id, kind: row.kind as UpiQrView["kind"], dispenseId: row.dispenseId, label, status, amountPaise: row.amountPaise, cashPaise: row.cashPaise,
    vpa: row.vpa, payeeName: row.payeeName, uri,
    qr: status === "pending" ? encodeQr(uri).map((r) => r.map((dark) => (dark ? "1" : "0")).join("")) : [],
    raisedAt: row.raisedAt, expiresAt: row.expiresAt, closeReason: row.closeReason,
  };
}

function cleanCash(cashPaise: number | undefined): number {
  const cash = cashPaise ?? 0;
  if (!Number.isSafeInteger(cash) || cash < 0) throw new PharmacyError("qty_required", "the cash part is a whole number of paise, not below zero");
  return cash;
}

function sameDiscount(a: StoredDiscount, b: DiscountAsk | undefined): boolean {
  if (a === null || b === undefined) return a === null && b === undefined;
  return a.kind === b.kind && a.value === b.value;
}

function storedDiscount(d: UpiQrBillInput["discount"]): StoredDiscount {
  return d === undefined ? null : { kind: d.kind, value: d.value, reason: d.reason, ...(d.approvalId === undefined ? {} : { approvalId: d.approvalId }) };
}

/** The UPI tender (and the split's cash) that pays a QR. */
function tendersOf(row: Pick<UpiQrRow, "cashPaise" | "amountPaise">, refText: string): { mode: "cash" | "upi"; amountPaise: number; refText?: string }[] {
  return [...(row.cashPaise > 0 ? [{ mode: "cash" as const, amountPaise: row.cashPaise }] : []), { mode: "upi" as const, amountPaise: row.amountPaise, refText }];
}

// ═══════════════════════════════════ THE DESK'S TICKET ═══════════════════════════════════

/** A picked ticket's bill as it stands: the lines it would bill, and the payable under the tender's rounding. */
async function dispenseBillNow(
  db: Db, d: Awaited<ReturnType<typeof getDispenseRow>>, input: { cashPaise: number; discount?: DiscountAsk & { approvalId?: string } }, now: Date,
): Promise<{ lines: DispenseLineKey[]; payablePaise: number }> {
  const encounter = await getEncounter(db, d.encounterId);
  if (encounter === null) throw new PharmacyError("not_found", `encounter ${d.encounterId} not found`);
  const plan = await priceLines(db, d.id, now, false);
  const lines = plan.flatMap(invoiceInputsOf);
  if (input.discount !== undefined) await judgeDispenseDiscount(db, d, encounter.id, lines, input.discount, now);
  // The tender this QR will be paid with: UPI alone is exact; any cash beside it rounds to the rupee (0019).
  const tenders = input.cashPaise > 0 ? [{ mode: "cash" }, { mode: "upi" }] : [{ mode: "upi" }];
  const draft = await previewInvoice(db, {
    patientId: d.patientId, encounterId: encounter.id, lines, roundingRule: pharmacyRoundingRule(tenders),
    ...(input.discount === undefined ? {} : { saleDiscount: { kind: input.discount.kind, value: input.discount.value, reason: input.discount.reason } }),
  }, now);
  return {
    lines: plan.map((p) => ({ lineId: p.lineId, batchId: p.batchId, qtyBase: p.qtyBase })).sort((a, b) => a.lineId.localeCompare(b.lineId)),
    payablePaise: draft.totals.netPayablePaise,
  };
}

/**
 * Shows the UPI QR for a picked ticket's bill. A QR already waiting on this ticket is voided (the bill changed or
 * is being asked again), and the ticket's held strips are kept at least until the new QR's 15 minutes run out.
 */
export async function showDispenseUpiQr(db: Db, actor: Actor, dispenseId: string, input: UpiQrBillInput, now: Date): Promise<UpiQrAnswer> {
  const d = await getDispenseRow(db, dispenseId);
  if (d.status !== "picked") throw new PharmacyError("dispense_not_in_state", `dispense ${d.id} is ${d.status}, not picked`, { status: d.status });
  if (await pharmacyFreeAt(db, d.createdAt)) return { qr: null, reason: "free" };
  const payee = await loadUpiPayee(db);
  if (payee === null) return { qr: null, reason: "no_upi_id" };
  await requireSlipConfirmed(db, d);
  const cashPaise = cleanCash(input.cashPaise);
  const bill = await dispenseBillNow(db, d, { cashPaise, ...(input.discount === undefined ? {} : { discount: input.discount }) }, now);
  const creditPaise = (await planCreditUse(db, d.patientId, input.useCreditPaise ?? 0)).reduce((n, p) => n + p.amountPaise, 0);
  const amountPaise = bill.payablePaise - creditPaise - cashPaise;
  if (amountPaise <= 0) return { qr: null, reason: "zero_payable" };

  const id = newId();
  const expiresAt = minutes(now, UPI_QR_MINUTES);
  await withTx(db, async (tx) => {
    // The ticket's row first, as the bill and a cancel take it: a ticket that moved on is not asked to be paid.
    const held = await tx.update(pharmacyDispenses).set({ status: "picked" })
      .where(and(eq(pharmacyDispenses.id, d.id), eq(pharmacyDispenses.status, "picked"))).returning({ id: pharmacyDispenses.id });
    if (held.length === 0) throw new PharmacyError("dispense_not_in_state", `dispense ${d.id} moved while its QR was drawn`);
    await voidWaitingQrs(tx, actor, { dispenseId: d.id }, "bill_changed", now);
    await tx.insert(pharmacyUpiQrs).values({
      id, kind: "dispense", dispenseId: d.id, storeResourceId: d.storeResourceId!, patientId: d.patientId,
      amountPaise, cashPaise, payablePaise: bill.payablePaise, creditPaise, discount: storedDiscount(input.discount), lines: bill.lines,
      vpa: payee.vpa, payeeName: payee.payeeName, status: "pending", raisedBy: actor.id, raisedAt: now, expiresAt,
    });
    // The strips stay on hold at least while the QR waits (`expiry.ts` spares the ticket for the same window).
    const ids = (await tx.select({ id: stockReservations.id, expiresAt: stockReservations.expiresAt }).from(pharmacyDispenseLines)
      .innerJoin(stockReservations, eq(stockReservations.id, pharmacyDispenseLines.reservationId))
      .where(and(eq(pharmacyDispenseLines.dispenseId, d.id), eq(stockReservations.status, "held"))))
      .filter((r) => r.expiresAt === null || r.expiresAt.getTime() < expiresAt.getTime()).map((r) => r.id);
    if (ids.length > 0) await tx.update(stockReservations).set({ expiresAt }).where(inArray(stockReservations.id, ids));
  });
  return { qr: await viewOf(db, await getUpiQrRow(db, id), now), reason: null };
}

/**
 * "Received ₹X": the cashier saw the money and typed its UPI reference. The ticket is billed with one UPI tender of
 * exactly the QR's amount (and the split's cash), only if the bill is still the one the QR was drawn for; a changed
 * bill voids the QR and is refused. Without a reference billing refuses it (`tender_ref_required`), and the QR waits.
 */
export async function confirmDispenseUpi(
  db: Db, actor: Actor, qrId: string, input: UpiQrBillInput & { refText: string }, now: Date,
): Promise<DispenseView> {
  const row = await getUpiQrRow(db, qrId);
  if (row.kind !== "dispense" || row.dispenseId === null) throw new PharmacyError("unknown_upi_qr", `UPI QR ${qrId} is not a desk ticket's`);
  if (row.status === "confirmed") return getDispense(db, actor, row.dispenseId, now);
  if (effectiveStatus(row, now) !== "pending") throw notWaiting(row, now);
  const d = await getDispenseRow(db, row.dispenseId);
  const stored = row.discount as StoredDiscount;
  let same = cleanCash(input.cashPaise) === row.cashPaise && (input.useCreditPaise ?? 0) === row.creditPaise && sameDiscount(stored, input.discount);
  if (same && d.status === "picked") {
    const bill = await dispenseBillNow(db, d, { cashPaise: row.cashPaise, ...(stored === null ? {} : { discount: stored }) }, now);
    same = bill.payablePaise === row.payablePaise && JSON.stringify(bill.lines) === JSON.stringify(row.lines);
  }
  if (!same) {
    await withTx(db, (tx) => voidWaitingQrs(tx, actor, { dispenseId: d.id }, "bill_changed", now));
    throw new PharmacyError("upi_qr_void", "the bill changed after this QR was shown — it is voided; show a new QR for the bill as it is now", { qrId });
  }
  return billDispense(db, actor, d.id, {
    tenders: tendersOf(row, input.refText),
    ...(row.creditPaise > 0 ? { useCreditPaise: row.creditPaise } : {}),
    ...(stored === null ? {} : { discount: stored }),
  }, now, { upiQr: { id: row.id, upiRef: input.refText } });
}

// ═══════════════════════════════════ THE WALK-IN CART ═══════════════════════════════════

export type RetailUpiQrInput = { draftId: string; patientId?: string; lines: RetailLineInput[]; cashPaise?: number; discount?: DiscountAsk & { approvalId?: string } };

/**
 * Shows the UPI QR for a walk-in cart (`draftId`, the cart's own id, which the sale takes). The cart is judged as the
 * sale will judge it, and each line's batch is RESERVED for 15 minutes, so another sale cannot take the last strip
 * while the patient pays. A QR already waiting on this cart is voided and its hold put back first.
 */
export async function showRetailUpiQr(db: Db, actor: Actor, input: RetailUpiQrInput, now: Date): Promise<UpiQrAnswer> {
  const cashPaise = cleanCash(input.cashPaise);
  // An earlier QR for this cart holds its batches: put them back before the cart is planned again.
  await withTx(db, (tx) => voidWaitingQrs(tx, actor, { draftId: input.draftId }, "bill_changed", now));
  const { store, preview, patientId } = await planRetailUpiHold(db, actor, { ...input, tender: cashPaise > 0 ? "split" : "upi" }, now);
  if (preview.free) return { qr: null, reason: "free" };
  const payee = await loadUpiPayee(db);
  if (payee === null) return { qr: null, reason: "no_upi_id" };
  const amountPaise = preview.totals.netPayablePaise - cashPaise;
  if (amountPaise <= 0) return { qr: null, reason: "zero_payable" };

  const id = newId();
  const expiresAt = minutes(now, UPI_QR_MINUTES);
  const lines: CartLineKey[] = preview.lines.map((l) => ({
    lineIdx: l.lineIdx, medicineId: l.medicineId, itemId: l.itemId, batchId: l.batchId, qtyBase: l.qtyBase, fefoOverride: l.fefoOverride,
  }));
  await withTx(db, async (tx) => {
    await tx.insert(pharmacyUpiQrs).values({
      id, kind: "walk_in", draftId: input.draftId, storeResourceId: store.id, patientId,
      amountPaise, cashPaise, payablePaise: preview.totals.netPayablePaise, creditPaise: 0, discount: storedDiscount(input.discount), lines,
      vpa: payee.vpa, payeeName: payee.payeeName, status: "pending", raisedBy: actor.id, raisedAt: now, expiresAt,
    });
    for (const l of lines) {
      try {
        await reserveStock(tx, actor, { resourceId: store.id, batchId: l.batchId, qty: l.qtyBase, refType: UPI_HOLD_REF_TYPE, refId: id, expiresAt });
      } catch (e) {
        if (e instanceof MaterialsError && e.code === "insufficient_stock") {
          throw new PharmacyError("short_stock", `line ${String(l.lineIdx + 1)}: the shelf no longer holds this cart — preview it again`, { lineIdx: l.lineIdx });
        }
        throw e;
      }
    }
  });
  return { qr: await viewOf(db, await getUpiQrRow(db, id), now), reason: null };
}

export type RetailUpiConfirmInput = Omit<RetailSaleInput, "tenders" | "changeGivenPaise"> & { refText: string; cashPaise?: number };

/** The cart the client sends again is the one held: same medicines, quantities and (when named) items and batches. */
function sameCart(held: readonly CartLineKey[], sent: readonly RetailLineInput[]): boolean {
  return held.length === sent.length && held.every((h, i) => {
    const s = sent[i]!;
    return s.medicineId === h.medicineId && s.qtyBase === h.qtyBase && (s.itemId === undefined || s.itemId === h.itemId) && (s.batchId === undefined || s.batchId === h.batchId);
  });
}

/**
 * "Received ₹X" at the walk-in counter: the held cart is sold with one UPI tender of the QR's amount (and the
 * split's cash), its batches released and sold in the sale's own transaction. A changed cart, discount or cash part
 * voids the QR and is refused; a lapsed QR is refused (its hold already went back).
 */
export async function confirmRetailUpi(
  db: Db, documents: DocumentStore, actor: Actor, qrId: string, input: RetailUpiConfirmInput, idempotencyKey: string | undefined, now: Date,
): Promise<RetailSaleView> {
  const row = await getUpiQrRow(db, qrId);
  if (row.kind !== "walk_in" || row.draftId === null) throw new PharmacyError("unknown_upi_qr", `UPI QR ${qrId} is not a walk-in cart's`);
  if (row.status === "confirmed") return getRetailSale(db, actor, row.draftId);
  if (effectiveStatus(row, now) !== "pending") {
    if (row.status === "pending") await lapseUpiQrs(db, actor, now);
    throw notWaiting(row, now);
  }
  const held = row.lines as CartLineKey[];
  const stored = row.discount as StoredDiscount;
  const draftId = row.draftId;
  const same = (input.draftId === undefined || input.draftId === draftId) && cleanCash(input.cashPaise) === row.cashPaise
    && sameDiscount(stored, input.discount) && sameCart(held, input.lines);
  const voidIt = async (): Promise<never> => {
    await withTx(db, (tx) => voidWaitingQrs(tx, actor, { draftId }, "bill_changed", now));
    throw new PharmacyError("upi_qr_void", "the cart changed after this QR was shown — it is voided; show a new QR for the cart as it is now", { qrId });
  };
  if (!same) return voidIt();

  const reserved = await db.select({ batchId: stockReservations.batchId, qty: stockReservations.qty }).from(stockReservations).where(and(
    eq(stockReservations.refType, UPI_HOLD_REF_TYPE), eq(stockReservations.refId, row.id), eq(stockReservations.status, "held"),
  ));
  const qtyByBatch = new Map<string, number>();
  for (const r of reserved) qtyByBatch.set(r.batchId, (qtyByBatch.get(r.batchId) ?? 0) + r.qty);
  const heldCart: RetailHeld = { qtyByBatch, fefoOverrideByLine: new Map(held.map((h) => [h.lineIdx, h.fefoOverride] as const)) };
  const { refText, cashPaise: _cash, ...sale } = input;
  void _cash;
  try {
    return await sellRetailOnUpi(db, documents, actor, {
      ...sale, draftId,
      lines: held.map((h) => ({ medicineId: h.medicineId, itemId: h.itemId, qtyBase: h.qtyBase, batchId: h.batchId })),
      ...(stored === null ? {} : { discount: stored }),
      tenders: tendersOf(row, refText),
    }, { id: row.id, upiRef: refText, held: heldCart, payablePaise: row.payablePaise }, idempotencyKey, now);
  } catch (e) {
    if (e instanceof PharmacyError && e.code === "upi_qr_void" && e.detail?.["payableChanged"] === true) return voidIt();
    throw e;
  }
}

// ═══════════════════════════════════ READ, VOID, AND THE DRAWER ═══════════════════════════════════

export async function getUpiQr(db: Db, _actor: Actor, qrId: string, now: Date): Promise<UpiQrView> {
  return viewOf(db, await getUpiQrRow(db, qrId), now);
}

/** "Change mode", or the desk saw the bill change: the QR stops waiting, and a walk-in hold goes back on the shelf. */
export async function voidUpiQr(db: Db, actor: Actor, qrId: string, reason: UpiVoidReason, now: Date): Promise<UpiQrView> {
  const row = await getUpiQrRow(db, qrId);
  if (effectiveStatus(row, now) === "pending") {
    await withTx(db, async (tx) => {
      const won = await tx.update(pharmacyUpiQrs).set({ status: "voided", closeReason: reason, closedBy: actor.id, closedAt: now })
        .where(and(eq(pharmacyUpiQrs.id, row.id), eq(pharmacyUpiQrs.status, "pending"))).returning({ id: pharmacyUpiQrs.id });
      if (won.length > 0 && row.kind === "walk_in") await releaseUpiHold(tx, actor, row.id);
    });
  }
  return viewOf(db, await getUpiQrRow(db, qrId), now);
}

/** Spec #1073 D7 — the shift's list: today's QRs this person showed that were voided or lapsed. No amounts (0014). */
export type UpiNotConfirmed = { id: string; label: string; status: "voided" | "lapsed"; raisedAt: Date };

export async function upiNotConfirmedToday(db: Db, raisedBy: string, now: Date): Promise<UpiNotConfirmed[]> {
  const { start, end } = istDayWindow(now);
  const rows = await db.select().from(pharmacyUpiQrs).where(and(
    eq(pharmacyUpiQrs.raisedBy, raisedBy), gte(pharmacyUpiQrs.raisedAt, start), lt(pharmacyUpiQrs.raisedAt, end),
    or(inArray(pharmacyUpiQrs.status, ["voided", "lapsed"]), and(eq(pharmacyUpiQrs.status, "pending"), lt(pharmacyUpiQrs.expiresAt, now))),
  )).orderBy(pharmacyUpiQrs.raisedAt);
  const out: UpiNotConfirmed[] = [];
  for (const r of rows) out.push({ id: r.id, label: await labelOf(db, r), status: effectiveStatus(r, now) as UpiNotConfirmed["status"], raisedAt: r.raisedAt });
  return out;
}

export const UPI_DRAWER_GUARD_KEY = "pharmacy.upi_qr";

/**
 * D7 — the drawer close waits for the QRs its cashier showed: confirmed or voided first. Registered by the pharmacy
 * module at boot (`pharmacy.module.ts`); a suite registers it itself. Returns the unregister.
 */
export function registerUpiDrawerGuard(): () => void {
  return registerDrawerCloseGuard(UPI_DRAWER_GUARD_KEY, async (tx, drawer, now) => {
    const rows = await tx.select().from(pharmacyUpiQrs).where(and(
      eq(pharmacyUpiQrs.raisedBy, drawer.cashierUserId), eq(pharmacyUpiQrs.status, "pending"), gt(pharmacyUpiQrs.expiresAt, now),
    ));
    if (rows.length === 0) return null;
    const labels: string[] = [];
    for (const r of rows) labels.push(await labelOf(tx, r));
    return `UPI still waiting on ${labels.join(", ")} — confirm it with the UPI reference, or change the mode, before the drawer closes`;
  });
}
