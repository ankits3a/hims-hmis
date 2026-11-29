import { and, eq, inArray, lte, ne } from "drizzle-orm";
import { pharmacyUpiQrs, stockReservations } from "../../kernel/db/schema";
import { withTx } from "../../kernel/db/client";
import { releaseReservation } from "../materials";
import { UPI_HOLD_REF_TYPE } from "./config";
import { PharmacyError } from "./errors";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * SPEC #1073 — the rows of `pharmacy_upi_qrs` as the bill paths touch them. Kept apart from `upi-qr.ts` (which
 * prices and draws the QR, and calls the bill) so that `bill.ts`, `retail.ts` and `verify.ts` can settle or void
 * a QR inside their own transactions without an import cycle.
 */
export type UpiQrRow = typeof pharmacyUpiQrs.$inferSelect;

/** Why a QR stopped waiting without being confirmed. `lapsed` is the 15 minutes running out. */
export type UpiCloseReason = "mode_changed" | "bill_changed" | "billed_otherwise" | "ticket_cancelled" | "sold_otherwise" | "lapsed";

export async function getUpiQrRow(exec: Db | Tx, qrId: string): Promise<UpiQrRow> {
  const row = (await exec.select().from(pharmacyUpiQrs).where(eq(pharmacyUpiQrs.id, qrId)))[0];
  if (row === undefined) throw new PharmacyError("unknown_upi_qr", `no UPI QR ${qrId}`);
  return row;
}

/** A pending row whose 15 minutes have run out is lapsed, whether or not the sweep has written so yet. */
export function effectiveStatus(row: Pick<UpiQrRow, "status" | "expiresAt">, now: Date): UpiQrRow["status"] {
  return row.status === "pending" && row.expiresAt.getTime() <= now.getTime() ? "lapsed" : row.status;
}

/** The refusal a QR that is no longer waiting answers with. */
export function notWaiting(row: Pick<UpiQrRow, "id" | "status" | "expiresAt" | "closeReason">, now: Date): PharmacyError {
  return effectiveStatus(row, now) === "lapsed"
    ? new PharmacyError("upi_qr_lapsed", "this UPI QR waited 15 minutes with no confirmation and lapsed — show a new one, or change the mode", { qrId: row.id })
    : new PharmacyError("upi_qr_void", "this UPI QR was voided — the bill or the mode changed; show a new QR for the bill as it is now", { qrId: row.id, reason: row.closeReason });
}

/** Releases every reservation a walk-in cart's QR still holds. A desk ticket's QR holds none of its own. */
export async function releaseUpiHold(tx: Tx, actor: Actor, qrId: string): Promise<number> {
  const held = await tx.select({ id: stockReservations.id }).from(stockReservations).where(and(
    eq(stockReservations.refType, UPI_HOLD_REF_TYPE), eq(stockReservations.refId, qrId), eq(stockReservations.status, "held"),
  ));
  for (const r of held) await releaseReservation(tx, actor, r.id);
  return held.length;
}

/**
 * Locks a QR that is being confirmed and checks it is still waiting at `now`: the sweep's lapse and a second
 * "Received" block on this row lock, then find it no longer pending.
 */
export async function lockWaitingQr(tx: Tx, qrId: string, now: Date): Promise<UpiQrRow> {
  const row = (await tx.select().from(pharmacyUpiQrs).where(eq(pharmacyUpiQrs.id, qrId)).for("update"))[0];
  if (row === undefined) throw new PharmacyError("unknown_upi_qr", `no UPI QR ${qrId}`);
  if (effectiveStatus(row, now) !== "pending") throw notWaiting(row, now);
  return row;
}

/** The locked, waiting QR is paid: the bill it was drawn for is issued as `invoiceId`, with the cashier's UPI reference. */
export async function markUpiConfirmed(tx: Tx, actor: Actor, qrId: string, input: { invoiceId: string; upiRef: string }, now: Date): Promise<void> {
  const won = await tx.update(pharmacyUpiQrs)
    .set({ status: "confirmed", invoiceId: input.invoiceId, upiRef: input.upiRef.trim(), closedBy: actor.id, closedAt: now })
    .where(and(eq(pharmacyUpiQrs.id, qrId), eq(pharmacyUpiQrs.status, "pending")))
    .returning({ id: pharmacyUpiQrs.id });
  if (won.length === 0) throw new PharmacyError("upi_qr_void", `UPI QR ${qrId} stopped waiting while it was being confirmed`, { qrId });
}

/**
 * Voids the QRs still waiting on one bill — a desk ticket or a walk-in cart — and releases what a walk-in QR held.
 * Inside the caller's transaction, so a bill made another way and the void of the QR it replaces commit together.
 * `exceptId` spares the QR being confirmed. Returns the ids voided.
 */
export async function voidWaitingQrs(
  tx: Tx, actor: Actor, of: { dispenseId: string } | { draftId: string }, reason: UpiCloseReason, now: Date, exceptId: string | null = null,
): Promise<string[]> {
  const rows = await tx.update(pharmacyUpiQrs)
    .set({ status: "voided", closeReason: reason, closedBy: actor.id, closedAt: now })
    .where(and(
      "dispenseId" in of ? eq(pharmacyUpiQrs.dispenseId, of.dispenseId) : eq(pharmacyUpiQrs.draftId, of.draftId),
      eq(pharmacyUpiQrs.status, "pending"),
      ...(exceptId === null ? [] : [ne(pharmacyUpiQrs.id, exceptId)]),
    ))
    .returning({ id: pharmacyUpiQrs.id, kind: pharmacyUpiQrs.kind });
  for (const r of rows) if (r.kind === "walk_in") await releaseUpiHold(tx, actor, r.id);
  return rows.map((r) => r.id);
}

/**
 * The 15 minutes ran out: every pending QR past `expires_at` becomes `lapsed` and a walk-in cart's hold goes back on
 * the shelf. Run by the pick sweep every minute (`expiry.ts`). Returns the ids lapsed.
 */
export async function lapseUpiQrs(db: Db, actor: Actor, now: Date): Promise<string[]> {
  return withTx(db, async (tx) => {
    const rows = await tx.update(pharmacyUpiQrs)
      .set({ status: "lapsed", closeReason: "lapsed", closedBy: actor.id, closedAt: now })
      .where(and(eq(pharmacyUpiQrs.status, "pending"), lte(pharmacyUpiQrs.expiresAt, now)))
      .returning({ id: pharmacyUpiQrs.id, kind: pharmacyUpiQrs.kind });
    for (const r of rows) if (r.kind === "walk_in") await releaseUpiHold(tx, actor, r.id);
    return rows.map((r) => r.id);
  });
}

/** The pending, unexpired QRs among these desk tickets, by ticket: their expiry. */
export async function waitingQrsOf(db: Db | Tx, dispenseIds: readonly string[], now: Date): Promise<Map<string, Date>> {
  if (dispenseIds.length === 0) return new Map();
  const rows = await db.select({ dispenseId: pharmacyUpiQrs.dispenseId, expiresAt: pharmacyUpiQrs.expiresAt }).from(pharmacyUpiQrs)
    .where(and(inArray(pharmacyUpiQrs.dispenseId, [...dispenseIds]), eq(pharmacyUpiQrs.status, "pending")));
  return new Map(rows.filter((r) => r.dispenseId !== null && r.expiresAt.getTime() > now.getTime()).map((r) => [r.dispenseId!, r.expiresAt] as const));
}
