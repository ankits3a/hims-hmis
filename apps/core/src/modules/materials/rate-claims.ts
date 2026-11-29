import { and, asc, desc, eq, gte, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { appendEvent } from "../../kernel/events/append";
import { hasPermission } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import {
  grnLines, grns, items, resources, supplierBillLines, supplierBills, supplierCreditNotes, supplierRateClaimLines, supplierRateClaims,
  users, vendorItemRates, vendors,
} from "../../kernel/db/schema";
import { PRICE_CHECK_ROUNDING_PAISE, RATE_CLAIM_MIN_EXCESS_PAISE, RATE_CLAIM_UNANSWERED_DAYS } from "./config";
import { MaterialsError } from "./errors";
import { rateClaimDrafted, rateClaimDropped, rateClaimSent, rateClaimWithdrawn } from "./events";
import { lineGstPaise } from "./purchase-orders";
import { isStoresPlace } from "./stores";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══ #1072 — THE SUPPLIER RATE CLAIM (spec docs/specs/1072-supplier-rate-claim.md, ruling 0103) ═══
 *
 * The price check (#1061) lets a line dearer than the contract in with a reason; nobody then asked the supplier for the
 * difference. Now, when a supplier bill is MATCHED (`supplier-bills.ts` `matchSupplierBill`), each of its pharmacy lines
 * is set against this supplier's own contract in force on the bill (invoice) date, per base unit:
 *
 *   billed   = the line's value before GST (net of its discount) over the base units received for it — the paid
 *              units plus free goods of the same item on the same GRN, so a scheme the supplier honoured costs nothing
 *   contract = rate × (1 − trade discount) × buy ÷ (buy + free) ÷ pack size          (`contractValuePaise`)
 *
 * A line more than `PRICE_CHECK_ROUNDING_PAISE` a base unit above its contract counts; when the bill's counted lines
 * come to `RATE_CLAIM_MIN_EXCESS_PAISE` (₹50) or more before GST, ONE claim is drafted for the bill: per line the
 * excess and GST on it at the line's rate. Another supplier's price is never a promise; a reason given at the GRN does
 * not stop the draft; Stores (non-drug) lines and Stores places are never judged.
 *
 *   draft ─send→ sent ─credit note against it→ part_credited / credited           draft / sent / part_credited ─drop→ dropped
 *
 * - Matching the bill again re-judges a DRAFT in place (one claim per bill, `supplier_rate_claims_bill_ux`); a draft that
 *   no longer reaches ₹50 is withdrawn. A claim sent, credited or dropped is left alone.
 * - Sending and dropping are the returns right (`materials.returns.manage`); a drop needs a reason, and "contract out of
 *   date" is the screen's way to open the contract.
 * - PAYING (ruling 0103 Q3): while sent or part-credited, what the claim still claims is withheld from its bill by the
 *   payment run (`claimHoldsByBill`, `payments.ts`). The supplier's credit note against it (`supplier-returns.ts`
 *   `recordStandaloneCredit` with `claimId`) settles the withheld part of the bill at once and is not set off again;
 *   a dropped claim withholds nothing, so the next run pays it.
 */

const RETURNS_MANAGE = "materials.returns.manage";
const READERS = [RETURNS_MANAGE, "materials.returns.approve", "materials.bills.manage", "materials.bills.accept_difference", "materials.payments.prepare"];
const MAX_TEXT = 500;
const DAY_MS = 86_400_000;

export type RateClaimStatus = "draft" | "sent" | "part_credited" | "credited" | "dropped";
export const RATE_CLAIM_STATUSES: readonly RateClaimStatus[] = ["draft", "sent", "part_credited", "credited", "dropped"];
/** What the payment run withholds from the bill: a claim the supplier has and has not answered in full. */
export const WITHHOLDING_CLAIM_STATUSES: readonly RateClaimStatus[] = ["sent", "part_credited"];
const DROPPABLE: readonly RateClaimStatus[] = ["draft", "sent", "part_credited"];

export const RATE_CLAIM_DROP_REASONS = ["contract_out_of_date", "supplier_disputes", "other"] as const;
export type RateClaimDropReason = (typeof RATE_CLAIM_DROP_REASONS)[number];

// ═══════════════════════════════════ the judgement, pure ═══════════════════════════════════

/** A contract's terms as a claim reads them: list rate per pack, its pack, trade discount and scheme (buy N, get M). */
export type ClaimTerms = { ratePaise: number; multiplier: number; discountBps: number; schemeBuy: number | null; schemeFree: number | null };

/** What `baseQty` base units cost at the contract: rate × (1 − discount) × buy ÷ (buy + free) ÷ pack, half up to the paisa. */
export function contractValuePaise(terms: ClaimTerms, baseQty: number): number {
  const buy = BigInt(terms.schemeFree === null || terms.schemeBuy === null ? 1 : terms.schemeBuy);
  const free = BigInt(terms.schemeFree === null || terms.schemeBuy === null ? 0 : terms.schemeFree);
  const num = BigInt(terms.ratePaise) * BigInt(10_000 - terms.discountBps) * buy * BigInt(baseQty);
  const den = 10_000n * (buy + free) * BigInt(terms.multiplier);
  return Number((2n * num + den) / (2n * den));
}

/** The effective contract cost per base unit, as a fraction of a paisa (for the screen). */
export function contractPerBase(terms: ClaimTerms): number {
  const buy = terms.schemeBuy ?? 1;
  const free = terms.schemeBuy === null ? 0 : terms.schemeFree ?? 0;
  return (terms.ratePaise * (10_000 - terms.discountBps) * buy) / (10_000 * (buy + free) * terms.multiplier);
}

export type ClaimLineJudgement = { baseQty: number; billedPaise: number; contractPaise: number; excessPaise: number; gstPaise: number };

/**
 * One billed line against its contract: `null` when it is not above it by more than rounding (1 paisa a base unit),
 * else the excess over the units received (paid + free) and the GST on it at the line's rate.
 */
export function judgeClaimLine(input: { billedPaise: number; paidBase: number; freeBase: number; gstRateBps: number; terms: ClaimTerms }): ClaimLineJudgement | null {
  const baseQty = input.paidBase + input.freeBase;
  if (baseQty <= 0 || input.billedPaise <= 0) return null;
  const contractPaise = contractValuePaise(input.terms, baseQty);
  const excessPaise = input.billedPaise - contractPaise;
  if (excessPaise <= PRICE_CHECK_ROUNDING_PAISE * baseQty) return null;
  return { baseQty, billedPaise: input.billedPaise, contractPaise, excessPaise, gstPaise: lineGstPaise(excessPaise, input.gstRateBps) };
}

// ═══════════════════════════════════ the contract on a day ═══════════════════════════════════

type TermsOnDay = ClaimTerms & { rateId: string; uom: string };

/**
 * This supplier's rate for each item in force on `day` (IST): valid on the day and not ended before it ended (a rate
 * replaced or withdrawn on a day is no longer the one in force that day). The newest such rate wins. Whatever the
 * vendor's status: a supplier that billed us is held to what it agreed.
 */
export async function contractTermsOn(db: Db | Tx, vendorId: string, itemIds: readonly string[], day: string): Promise<Map<string, TermsOnDay>> {
  const out = new Map<string, TermsOnDay>();
  const wanted = [...new Set(itemIds)];
  if (wanted.length === 0) return out;
  const rows = await db.select().from(vendorItemRates).where(and(
    eq(vendorItemRates.vendorId, vendorId), inArray(vendorItemRates.itemId, wanted), lte(vendorItemRates.validFrom, day),
    or(sql`${vendorItemRates.validTo} is null`, gte(vendorItemRates.validTo, day)),
    or(sql`${vendorItemRates.endedAt} is null`, sql`(${vendorItemRates.endedAt} at time zone 'Asia/Kolkata')::date > ${day}::date`),
  )).orderBy(desc(vendorItemRates.validFrom), desc(vendorItemRates.createdAt));
  for (const r of rows) {
    if (out.has(r.itemId)) continue;
    out.set(r.itemId, {
      rateId: r.id, uom: r.uom, ratePaise: r.ratePaise, multiplier: r.multiplier, discountBps: r.discountBps, schemeBuy: r.schemeBuy, schemeFree: r.schemeFree,
    });
  }
  return out;
}

// ═══════════════════════════════════ drafting at the match ═══════════════════════════════════

type BillRow = typeof supplierBills.$inferSelect;
type DraftLine = typeof supplierRateClaimLines.$inferInsert;

/** The bill's pharmacy lines that cost more than this supplier's contract on the bill date, judged. */
async function judgedLines(tx: Tx, bill: BillRow, claimId: string): Promise<DraftLine[]> {
  const lines = (await tx.select().from(supplierBillLines).where(eq(supplierBillLines.billId, bill.id)))
    .filter((l): l is typeof l & { grnId: string } => l.grnId !== null);
  if (lines.length === 0) return [];
  const grnIds = [...new Set(lines.map((l) => l.grnId))];
  const itemIds = [...new Set(lines.map((l) => l.itemId))];
  const grnRows = await tx.select({ id: grns.id, storeResourceId: grns.storeResourceId }).from(grns).where(inArray(grns.id, grnIds));
  const storeIds = [...new Set(grnRows.map((g) => g.storeResourceId))];
  const stores = new Map((await tx.select({ id: resources.id, code: resources.code, attributes: resources.attributes }).from(resources)
    .where(inArray(resources.id, storeIds))).map((s) => [s.id, s] as const));
  const its = new Map((await tx.select({ id: items.id, class: items.class, trackMode: items.trackMode }).from(items)
    .where(inArray(items.id, itemIds))).map((i) => [i.id, i] as const));
  const free = new Map((await tx.select({ grnId: grnLines.grnId, itemId: grnLines.itemId, base: sql<string>`coalesce(sum(${grnLines.qtyAcceptedBase}), 0)` })
    .from(grnLines).where(and(inArray(grnLines.grnId, grnIds), eq(grnLines.freeGoods, true)))
    .groupBy(grnLines.grnId, grnLines.itemId)).map((f) => [`${f.grnId}|${f.itemId}`, Number(f.base)] as const));
  const terms = await contractTermsOn(tx, bill.vendorId, itemIds, bill.billDate);
  const storeOf = new Map(grnRows.map((g) => [g.id, stores.get(g.storeResourceId)] as const));
  const out: DraftLine[] = [];
  for (const l of lines) {
    const store = storeOf.get(l.grnId);
    // Stores (non-drug) places and lines are out of scope: never judged.
    if (store === undefined || isStoresPlace(store)) continue;
    const it = its.get(l.itemId);
    if (it === undefined || (it.trackMode !== null && it.class !== "drug")) continue;
    const c = terms.get(l.itemId);
    if (c === undefined) continue;
    const freeBase = free.get(`${l.grnId}|${l.itemId}`) ?? 0;
    const j = judgeClaimLine({ billedPaise: l.taxablePaise, paidBase: l.qtyPacks * l.multiplier, freeBase, gstRateBps: l.gstRateBps, terms: c });
    if (j === null) continue;
    out.push({
      id: newId(), claimId, grnId: l.grnId, itemId: l.itemId, rateId: c.rateId, uom: l.uom, multiplier: l.multiplier, qtyPacks: l.qtyPacks, freeBase,
      baseQty: j.baseQty, billedPaise: j.billedPaise, contractRatePaise: c.ratePaise, contractMultiplier: c.multiplier, contractDiscountBps: c.discountBps,
      schemeBuy: c.schemeBuy, schemeFree: c.schemeFree, contractPaise: j.contractPaise, excessPaise: j.excessPaise, gstRateBps: l.gstRateBps, gstPaise: j.gstPaise,
    });
  }
  return out;
}

const head = (c: { id: string; billId: string; vendorId: string; totalPaise: number }, billNo: string): {
  claimId: string; billId: string; billNo: string; vendorId: string; totalPaise: number;
} => ({ claimId: c.id, billId: c.billId, billNo, vendorId: c.vendorId, totalPaise: c.totalPaise });

/**
 * The match's half, inside its transaction (the bill row is locked by the caller): draft, re-judge or withdraw this
 * bill's claim. A claim past draft is the people's now and is never touched here.
 */
export async function judgeRateClaim(tx: Tx, actor: Actor, billId: string, now: Date): Promise<void> {
  const [bill] = await tx.select().from(supplierBills).where(eq(supplierBills.id, billId));
  if (bill === undefined) return;
  const [existing] = await tx.select().from(supplierRateClaims).where(eq(supplierRateClaims.billId, billId)).for("update");
  if (existing !== undefined && existing.status !== "draft") return;
  const claimId = existing?.id ?? newId();
  const lines = await judgedLines(tx, bill, claimId);
  const excessPaise = lines.reduce((s, l) => s + l.excessPaise, 0);
  const gstPaise = lines.reduce((s, l) => s + l.gstPaise, 0);
  if (excessPaise < RATE_CLAIM_MIN_EXCESS_PAISE) {
    if (existing !== undefined) {
      await tx.delete(supplierRateClaimLines).where(eq(supplierRateClaimLines.claimId, existing.id));
      await tx.delete(supplierRateClaims).where(eq(supplierRateClaims.id, existing.id));
      await appendEvent(tx, rateClaimWithdrawn.make({ occurredAt: now, actor, correlationId: existing.id, payload: head(existing, bill.billNo) }));
    }
    return;
  }
  const totals = { excessPaise, gstPaise, totalPaise: excessPaise + gstPaise, interState: bill.interState };
  if (existing === undefined) {
    await tx.insert(supplierRateClaims).values({
      id: claimId, billId, vendorId: bill.vendorId, status: "draft", ...totals, createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now,
    });
  } else {
    await tx.delete(supplierRateClaimLines).where(eq(supplierRateClaimLines.claimId, claimId));
    await tx.update(supplierRateClaims).set({ ...totals, updatedBy: actor.id, updatedAt: now }).where(eq(supplierRateClaims.id, claimId));
  }
  await tx.insert(supplierRateClaimLines).values(lines);
  await appendEvent(tx, rateClaimDrafted.make({
    occurredAt: now, actor, correlationId: claimId,
    payload: { ...head({ id: claimId, billId, vendorId: bill.vendorId, totalPaise: totals.totalPaise }, bill.billNo), excessPaise, gstPaise, lines: lines.length, redrafted: existing !== undefined },
  }));
}

// ═══════════════════════════════════ who may ═══════════════════════════════════

async function requirePerm(db: Db | Tx, actor: Actor, perm: string, what: string): Promise<void> {
  if (actor.type !== "user" || !(await hasPermission(db as Db, actor.id, perm, "hospital"))) {
    throw new MaterialsError("permission_denied", `${what} needs ${perm}`);
  }
}

async function requireReader(db: Db, actor: Actor): Promise<void> {
  if (actor.type === "user") for (const p of READERS) if (await hasPermission(db, actor.id, p, "hospital")) return;
  throw new MaterialsError("permission_denied", `reading rate claims needs one of ${READERS.join(", ")}`);
}

// ═══════════════════════════════════ the acts ═══════════════════════════════════

type ClaimRow = typeof supplierRateClaims.$inferSelect;

/** The claim, locked. */
export async function lockRateClaim(tx: Tx, claimId: string): Promise<ClaimRow> {
  const [row] = await tx.select().from(supplierRateClaims).where(eq(supplierRateClaims.id, claimId)).for("update");
  if (row === undefined) throw new MaterialsError("unknown_rate_claim", `rate claim ${claimId} not found`, { claimId });
  return row;
}

function wrongStatus(c: ClaimRow, act: string, need: readonly string[]): MaterialsError {
  return new MaterialsError("claim_wrong_status", `the claim is ${c.status}; ${act} needs it ${need.join(" or ")}`, { status: c.status, need });
}

async function billNoOf(tx: Tx, billId: string): Promise<{ billNo: string; status: string }> {
  const [b] = await tx.select({ billNo: supplierBills.billNo, status: supplierBills.status }).from(supplierBills).where(eq(supplierBills.id, billId));
  return b ?? { billNo: billId, status: "cancelled" };
}

/** Draft → sent: a person printed it or shared it from their phone, and says so. From then on the run withholds it. */
export async function sendRateClaim(db: Db, actor: Actor, claimId: string, now: Date = new Date()): Promise<RateClaimView> {
  await requirePerm(db, actor, RETURNS_MANAGE, "sending a rate claim");
  await withTx(db, async (tx) => {
    const c = await lockRateClaim(tx, claimId);
    if (c.status !== "draft") throw wrongStatus(c, "sending it", ["draft"]);
    const bill = await billNoOf(tx, c.billId);
    if (bill.status === "cancelled") throw wrongStatus(c, "sending it on a cancelled bill", ["a live bill"]);
    await tx.update(supplierRateClaims).set({ status: "sent", sentBy: actor.id, sentAt: now, updatedBy: actor.id, updatedAt: now }).where(eq(supplierRateClaims.id, claimId));
    await appendEvent(tx, rateClaimSent.make({ occurredAt: now, actor, correlationId: claimId, payload: head(c, bill.billNo) }));
  });
  return (await readRateClaim(db, claimId))!;
}

/** Clean a drop's reason: one of the codes, and words for `other` (`reason_required` otherwise). */
function dropReasonOf(reason: { code: RateClaimDropReason; text?: string | null }): { code: RateClaimDropReason; text: string | null } {
  const code = reason.code;
  if (!(RATE_CLAIM_DROP_REASONS as readonly string[]).includes(code)) {
    throw new MaterialsError("reason_required", `say why the claim is dropped: ${RATE_CLAIM_DROP_REASONS.join(", ")}`);
  }
  const text = reason.text?.trim() ?? "";
  if (code === "other" && text === "") throw new MaterialsError("reason_required", "say in words why the claim is dropped");
  return { code, text: text === "" ? null : text.slice(0, MAX_TEXT) };
}

async function dropIn(tx: Tx, actor: Actor, c: ClaimRow, reason: { code: RateClaimDropReason; text: string | null }, now: Date): Promise<void> {
  const bill = await billNoOf(tx, c.billId);
  await tx.update(supplierRateClaims).set({
    status: "dropped", droppedBy: actor.id, droppedAt: now, dropReasonCode: reason.code, dropReason: reason.text, updatedBy: actor.id, updatedAt: now,
  }).where(eq(supplierRateClaims.id, c.id));
  await appendEvent(tx, rateClaimDropped.make({
    occurredAt: now, actor, correlationId: c.id, payload: { ...head(c, bill.billNo), fromStatus: c.status, reasonCode: reason.code, reason: reason.text },
  }));
}

/**
 * Drop a claim not yet credited in full, with a reason. It stays listed as dropped; a sent one stops being withheld, so
 * the next payment run pays the bill's rest. "Contract out of date" is the screen's cue to open the contract.
 */
export async function dropRateClaim(
  db: Db, actor: Actor, claimId: string, reason: { code: RateClaimDropReason; text?: string | null }, now: Date = new Date(),
): Promise<RateClaimView> {
  await requirePerm(db, actor, RETURNS_MANAGE, "dropping a rate claim");
  const why = dropReasonOf(reason);
  await withTx(db, async (tx) => {
    const c = await lockRateClaim(tx, claimId);
    if (!DROPPABLE.includes(c.status as RateClaimStatus)) throw wrongStatus(c, "dropping it", DROPPABLE);
    await dropIn(tx, actor, c, why, now);
  });
  return (await readRateClaim(db, claimId))!;
}

/** A bill cancelled: its claim, if still a draft or sent with nothing credited, is dropped with it (inside the cancel). */
export async function dropClaimOfCancelledBill(tx: Tx, actor: Actor, billId: string, now: Date): Promise<void> {
  const [c] = await tx.select().from(supplierRateClaims).where(eq(supplierRateClaims.billId, billId)).for("update");
  if (c === undefined || !(c.status === "draft" || (c.status === "sent" && c.creditedPaise === 0))) return;
  await dropIn(tx, actor, c, { code: "other", text: "the bill was cancelled" }, now);
}

// ═══════════════════════════════════ what the payment run withholds ═══════════════════════════════════

/** Per bill, what a sent or part-credited claim still claims: the run pays the bill less this. A bill with none is absent. */
export async function claimHoldsByBill(db: Db | Tx, billIds: readonly string[]): Promise<Map<string, number>> {
  if (billIds.length === 0) return new Map();
  const rows = await db.select({ billId: supplierRateClaims.billId, open: sql<string>`${supplierRateClaims.totalPaise} - ${supplierRateClaims.creditedPaise}` })
    .from(supplierRateClaims)
    .where(and(inArray(supplierRateClaims.billId, [...new Set(billIds)]), inArray(supplierRateClaims.status, [...WITHHOLDING_CLAIM_STATUSES])));
  return new Map(rows.map((r) => [r.billId, Number(r.open)] as const).filter(([, n]) => n > 0));
}

// ═══════════════════════════════════ reads ═══════════════════════════════════

export type RateClaimSummary = {
  id: string; billId: string; billNo: string; vendorBillNo: string; billDate: string; billStatus: string; billTotalPaise: number;
  vendorId: string; vendorCode: string; vendorName: string; vendorGstin: string | null; status: RateClaimStatus; interState: boolean;
  excessPaise: number; gstPaise: number; totalPaise: number; creditedPaise: number;
  /** What the supplier still owes on it: total − credited, nothing once dropped or credited in full. */
  openPaise: number;
  sentAt: string | null; sentBy: string | null; droppedAt: string | null; droppedBy: string | null;
  dropReasonCode: RateClaimDropReason | null; dropReason: string | null; createdAt: string;
};

export type RateClaimLineView = {
  id: string; grnId: string; grnNo: string; itemId: string; itemCode: string; itemName: string; hsnCode: string | null;
  uom: string; multiplier: number; qtyPacks: number; freeBase: number; baseQty: number;
  /** Billed and contract cost per base unit, as fractions of a paisa (the screen rounds). */
  billedPerBase: number; contractPerBase: number;
  billedPaise: number; contractPaise: number; excessPaise: number; gstRateBps: number; gstPaise: number;
  contract: ClaimTerms & { rateId: string };
};

export type RateClaimView = RateClaimSummary & {
  grnNos: string[];
  lines: RateClaimLineView[];
  credits: { id: string; creditNo: string; vendorCreditNoteNo: string; creditNoteDate: string; amountPaise: number; settledBillPaise: number; status: string }[];
  names: Record<string, string>;
};

export type RateClaimFilter = { billId?: string; vendorId?: string; statuses?: readonly RateClaimStatus[]; limit?: number };

const vendorName = sql<string>`coalesce(${vendors.tradeName}, ${vendors.legalName})`;

async function summaries(db: Db | Tx, where: ReturnType<typeof and>, limit: number): Promise<RateClaimSummary[]> {
  const rows = await db.select({
    c: supplierRateClaims, billNo: supplierBills.billNo, vendorBillNo: supplierBills.vendorBillNo, billDate: supplierBills.billDate,
    billStatus: supplierBills.status, billTotal: supplierBills.totalPaise, vendorCode: vendors.code, vendorName, gstin: vendors.gstin,
  }).from(supplierRateClaims)
    .innerJoin(supplierBills, eq(supplierBills.id, supplierRateClaims.billId))
    .innerJoin(vendors, eq(vendors.id, supplierRateClaims.vendorId))
    .where(where)
    .orderBy(desc(supplierRateClaims.createdAt), desc(supplierRateClaims.id)).limit(limit);
  return rows.map((r) => ({
    id: r.c.id, billId: r.c.billId, billNo: r.billNo, vendorBillNo: r.vendorBillNo, billDate: r.billDate, billStatus: r.billStatus, billTotalPaise: r.billTotal,
    vendorId: r.c.vendorId, vendorCode: r.vendorCode, vendorName: r.vendorName, vendorGstin: r.gstin, status: r.c.status as RateClaimStatus,
    interState: r.c.interState, excessPaise: r.c.excessPaise, gstPaise: r.c.gstPaise, totalPaise: r.c.totalPaise, creditedPaise: r.c.creditedPaise,
    openPaise: r.c.status === "dropped" ? 0 : r.c.totalPaise - r.c.creditedPaise,
    sentAt: r.c.sentAt?.toISOString() ?? null, sentBy: r.c.sentBy, droppedAt: r.c.droppedAt?.toISOString() ?? null, droppedBy: r.c.droppedBy,
    dropReasonCode: r.c.dropReasonCode as RateClaimDropReason | null, dropReason: r.c.dropReason, createdAt: r.c.createdAt.toISOString(),
  }));
}

async function readRateClaim(db: Db, claimId: string): Promise<RateClaimView | undefined> {
  const [s] = await summaries(db, and(eq(supplierRateClaims.id, claimId)), 1);
  if (s === undefined) return undefined;
  const lines = await db.select({ l: supplierRateClaimLines, grnNo: grns.grnNo, code: items.code, name: items.name, hsn: items.hsnCode })
    .from(supplierRateClaimLines).innerJoin(grns, eq(grns.id, supplierRateClaimLines.grnId)).innerJoin(items, eq(items.id, supplierRateClaimLines.itemId))
    .where(eq(supplierRateClaimLines.claimId, claimId)).orderBy(asc(grns.grnNo), asc(items.name));
  const credits = await db.select().from(supplierCreditNotes).where(eq(supplierCreditNotes.claimId, claimId))
    .orderBy(asc(supplierCreditNotes.recordedAt), asc(supplierCreditNotes.creditNo));
  const ids = [...new Set([s.sentBy, s.droppedBy].filter((x): x is string => x !== null))];
  const names = ids.length === 0 ? [] : await db.select({ id: users.id, fullName: users.fullName }).from(users).where(inArray(users.id, ids));
  return {
    ...s,
    grnNos: [...new Set(lines.map((l) => l.grnNo))],
    lines: lines.map(({ l, grnNo, code, name, hsn }) => {
      const contract = { rateId: l.rateId, ratePaise: l.contractRatePaise, multiplier: l.contractMultiplier, discountBps: l.contractDiscountBps, schemeBuy: l.schemeBuy, schemeFree: l.schemeFree };
      return {
        id: l.id, grnId: l.grnId, grnNo, itemId: l.itemId, itemCode: code, itemName: name, hsnCode: hsn, uom: l.uom, multiplier: l.multiplier,
        qtyPacks: l.qtyPacks, freeBase: l.freeBase, baseQty: l.baseQty, billedPerBase: l.billedPaise / l.baseQty, contractPerBase: contractPerBase(contract),
        billedPaise: l.billedPaise, contractPaise: l.contractPaise, excessPaise: l.excessPaise, gstRateBps: l.gstRateBps, gstPaise: l.gstPaise, contract,
      };
    }),
    credits: credits.map((c) => ({
      id: c.id, creditNo: c.creditNo, vendorCreditNoteNo: c.vendorCreditNoteNo, creditNoteDate: c.creditNoteDate, amountPaise: c.amountPaise,
      settledBillPaise: c.settledBillPaise, status: c.status,
    })),
    names: Object.fromEntries(names.map((n) => [n.id, n.fullName])),
  };
}

/** One claim with its lines, its credit notes and who sent or dropped it. Read by whoever reads returns or pays. */
export async function getRateClaim(db: Db, actor: Actor, claimId: string): Promise<RateClaimView> {
  await requireReader(db, actor);
  const c = await readRateClaim(db, claimId);
  if (c === undefined) throw new MaterialsError("unknown_rate_claim", `rate claim ${claimId} not found`, { claimId });
  return c;
}

/** The claims, newest first: of one bill, one supplier, or in given states. */
export async function listRateClaims(db: Db, actor: Actor, filter: RateClaimFilter = {}): Promise<RateClaimSummary[]> {
  await requireReader(db, actor);
  return summaries(db, and(
    ...(filter.billId === undefined ? [] : [eq(supplierRateClaims.billId, filter.billId)]),
    ...(filter.vendorId === undefined ? [] : [eq(supplierRateClaims.vendorId, filter.vendorId)]),
    ...(filter.statuses === undefined || filter.statuses.length === 0 ? [] : [inArray(supplierRateClaims.status, [...filter.statuses])]),
  ), Math.min(filter.limit ?? 200, 500));
}

/**
 * The office's needs list: claims sent `RATE_CLAIM_UNANSWERED_DAYS` (30) days ago or more with no credit note against
 * them yet. Oldest first. No actor: the office reads it on the returns side, behind that side's grant.
 */
export async function unansweredRateClaims(db: Db | Tx, now: Date): Promise<RateClaimSummary[]> {
  const before = new Date(now.getTime() - RATE_CLAIM_UNANSWERED_DAYS * DAY_MS);
  const rows = await summaries(db, and(
    eq(supplierRateClaims.status, "sent"), eq(supplierRateClaims.creditedPaise, 0), isNotNull(supplierRateClaims.sentAt), lte(supplierRateClaims.sentAt, before),
  ), 200);
  return rows.sort((a, b) => (a.sentAt ?? "").localeCompare(b.sentAt ?? ""));
}

export type RateClaimGap = {
  claimId: string; billId: string; billNo: string; vendorName: string; totalPaise: number;
  /** Credited by the window's end, and what was still short then. */
  creditedPaise: number; gapPaise: number;
  /** The last credit note against it recorded in the window: who and when. */
  recordedBy: string; recordedAt: Date;
};

/**
 * #1065's Exceptions page: each claim a credit note recorded in [start, end) left PART-credited — one row per claim
 * (its gap as it stood at `end`), however many notes the window holds. A claim credited in full by then is not a gap.
 */
export async function rateClaimGapsBetween(db: Db | Tx, start: Date, end: Date): Promise<RateClaimGap[]> {
  const notes = await db.select({ claimId: supplierCreditNotes.claimId, recordedBy: supplierCreditNotes.recordedBy, recordedAt: supplierCreditNotes.recordedAt })
    .from(supplierCreditNotes)
    .where(and(isNotNull(supplierCreditNotes.claimId), eq(supplierCreditNotes.status, "accepted"), gte(supplierCreditNotes.recordedAt, start), lt(supplierCreditNotes.recordedAt, end)))
    .orderBy(asc(supplierCreditNotes.recordedAt));
  if (notes.length === 0) return [];
  const last = new Map<string, { recordedBy: string; recordedAt: Date }>();
  for (const n of notes) last.set(n.claimId!, { recordedBy: n.recordedBy, recordedAt: n.recordedAt });
  const claimIds = [...last.keys()];
  const credited = new Map((await db.select({ claimId: supplierCreditNotes.claimId, paise: sql<string>`sum(${supplierCreditNotes.amountPaise})` })
    .from(supplierCreditNotes)
    .where(and(inArray(supplierCreditNotes.claimId, claimIds), eq(supplierCreditNotes.status, "accepted"), lt(supplierCreditNotes.recordedAt, end)))
    .groupBy(supplierCreditNotes.claimId)).map((r) => [r.claimId!, Number(r.paise)] as const));
  const claims = await db.select({ c: supplierRateClaims, billNo: supplierBills.billNo, vendorName }).from(supplierRateClaims)
    .innerJoin(supplierBills, eq(supplierBills.id, supplierRateClaims.billId)).innerJoin(vendors, eq(vendors.id, supplierRateClaims.vendorId))
    .where(inArray(supplierRateClaims.id, claimIds));
  const out: RateClaimGap[] = [];
  for (const { c, billNo, vendorName: name } of claims) {
    const got = credited.get(c.id) ?? 0;
    if (got <= 0 || got >= c.totalPaise) continue;
    const l = last.get(c.id)!;
    out.push({ claimId: c.id, billId: c.billId, billNo, vendorName: name, totalPaise: c.totalPaise, creditedPaise: got, gapPaise: c.totalPaise - got, ...l });
  }
  return out;
}
