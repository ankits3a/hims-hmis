import { z } from "zod";
import { defineEvent } from "@hmis/contracts";

/**
 * The materials module's event surface — `entity.verb_past`, module carried separately (the `opd`,
 * `membership` and `formulary` grammar, unchanged).
 *
 * ═══ THIS FILE IS THE INTERFACE PLAN 15 IMPORTS, AND `consignmentDeployed` IS THE FROZEN HALF ═══
 *
 * The roadmap's *"15 consumes 14's consignment interface"* is built here as the thing it actually
 * is: ONE zod object in ONE file, owned by the module that CONSUMES it. Plan 15's mini-OT imports
 * `consignmentDeployed` and appends it inside its scan-on-use transaction; **it never redefines the
 * name and it never re-declares the payload.** A second definition would be two schemas for one
 * fact, and the one that drifted would be the one nobody was reading (§2.54).
 *
 * DD13 froze the payload at write time and this is it, verbatim. Widening it later is additive and
 * cheap; renaming or re-typing a field is a break in a contract another plan is already written
 * against, so the fields below carry their reasons.
 *
 * ═══ FIVE NAMES REUSED FROM THE SPEC's CATALOG, SEVEN NEW (DD12) ═══
 *
 * Reused from §10.6 / §11.10: `grn.received`, `grn.rejected`, `material.issued`, `batch.recalled`,
 * `batch.expiring`. New under the `entity.verb_past` lint, module `materials`: `item.registered`,
 * `item.updated`, `vendor.registered`, `vendor.updated`, `vendor.status_changed`,
 * `grn.line_rejected`, `material.received`, `material.discrepancy_flagged`, `material.consumed`,
 * and `consignment.deployed` (defined here, EMITTED BY PLAN 15).
 *
 * **`near_expiry.accepted` is deliberately NOT an event.** It is `approval.granted` on a
 * `materials_near_expiry_acceptance` subject, and the GRN row carries the `approval_id`. A second
 * name for a fact the approvals engine already emits is a second place to look for the same thing.
 *
 * ═══ A MASTER THAT EMITS NOTHING IS AN AUDIT HOLE ═══
 *
 * `item.registered` / `item.updated` and the three `vendor.*` names have no SUBSCRIBER in this
 * phase, and they ship anyway — Plan 13's DD8 reasoning. The item and vendor masters decide what a
 * hospital may buy and who it may buy from; "who changed the MRP ceiling on this implant, and
 * when" is a question an auditor will ask and the event stream is the only place that answers it.
 *
 * **The bank change is a `vendor.updated` with `changed: ["bank"]` and NO BANK VALUES IN THE
 * PAYLOAD** (DD4/DD12). The event stream is read by consumers, replayed into projections and dumped
 * into logs; an account number in it is an account number in all three, for ever, outside the
 * masking `getVendor` applies and outside the change-control table that is supposed to be its only
 * home. The payload schema below makes that structural rather than a convention.
 */
const MODULE = "materials";
const id = z.string().min(1);
/** Integer base units — DD7. No float reaches an event payload any more than it reaches a column. */
const qty = z.number().int();
/** Integer paise — DD7. */
const paise = z.number().int();

// ═══════════════════════════════════ THE MASTERS ═══════════════════════════════════

export const itemRegistered = defineEvent("item.registered", MODULE, z.object({
  itemId: id, code: z.string().min(1), name: z.string().min(1), itemClass: z.string().min(1),
  baseUom: z.string().min(1), formularyMedicineId: id.nullable(),
}));

export const itemUpdated = defineEvent("item.updated", MODULE, z.object({
  itemId: id, changed: z.array(z.string()).min(1),
}));

export const vendorRegistered = defineEvent("vendor.registered", MODULE, z.object({
  vendorId: id, code: z.string().min(1), legalName: z.string().min(1),
  gstin: z.string().nullable(),
}));

/**
 * `changed` is a list of FIELD NAMES and never a list of values. The bank change is
 * `changed: ["bank"]` — see the header for why the values cannot travel.
 */
export const vendorUpdated = defineEvent("vendor.updated", MODULE, z.object({
  vendorId: id, changed: z.array(z.string()).min(1),
}));

/**
 * A lifecycle transition, separate from `vendor.updated` because the two answer different
 * questions: `updated` is "the paperwork moved", `status_changed` is "we may or may not buy from
 * them now". 14b's scorecard and 14c's payment run both read the second and neither reads the
 * first. `reason` is populated for a blacklist (one of `BLACKLIST_REASONS`) and null otherwise.
 */
export const vendorStatusChanged = defineEvent("vendor.status_changed", MODULE, z.object({
  vendorId: id, fromStatus: z.string().min(1), toStatus: z.string().min(1),
  reason: z.string().nullable(),
}));

// ═══════════════════════════════════ THE GRN GATE ═══════════════════════════════════

export const grnReceived = defineEvent("grn.received", MODULE, z.object({
  grnId: id, grnNo: z.string().min(1), vendorId: id, storeResourceId: id,
  source: z.string().min(1), challanNo: z.string().min(1), challanDate: z.string().min(1),
  acceptedLines: z.number().int(), rejectedLines: z.number().int(),
  /** Null unless a `near_expiry` line forced the DD10 approval. */
  approvalId: id.nullable(),
}));

/** Every line failed the gate: nothing was posted and NO ledger row exists (T6's acceptance). */
export const grnRejected = defineEvent("grn.rejected", MODULE, z.object({
  grnId: id, grnNo: z.string().min(1), vendorId: id, rejectedLines: z.number().int(),
}));

/**
 * ONE PER REJECTED LINE, carrying the RULE that fired rather than a sentence. Readers: the GRN
 * screen's rejection list (T9) and 14b's vendor scorecard, which counts rejections by rule — a
 * vendor whose deliveries fail rule 5 every month is a different commercial problem from one whose
 * deliveries fail rule 7, and a free-text reason cannot be counted.
 */
export const grnLineRejected = defineEvent("grn.line_rejected", MODULE, z.object({
  grnId: id, grnLineId: id, itemId: id, rule: z.string().min(1),
  qtyRejectedBase: qty, batchNo: z.string().nullable(),
}));

// ═══════════════════════════════════ MOVEMENT ═══════════════════════════════════

export const materialIssued = defineEvent("material.issued", MODULE, z.object({
  transferId: id, fromResourceId: id, toResourceId: id,
  lines: z.array(z.object({ batchId: id, itemId: id, qtyBase: qty })).min(1),
}));

export const materialReceived = defineEvent("material.received", MODULE, z.object({
  transferId: id, fromResourceId: id, toResourceId: id,
  lines: z.array(z.object({ transferLineId: id, batchId: id, qtyReceived: qty })).min(1),
}));

/**
 * DD9 — a shortfall at receive. Fired in the SAME transaction as the receive (§11.10:
 * "discrepancies surface same-hour"), and the gap STAYS in `IN-TRANSIT` rather than being written
 * down (A18). Reader: 14c's variance register, and the transfer screen's red row today.
 */
export const materialDiscrepancyFlagged = defineEvent("material.discrepancy_flagged", MODULE, z.object({
  transferId: id, fromResourceId: id, toResourceId: id,
  gaps: z.array(z.object({
    transferLineId: id, batchId: id, qtyIssued: qty, qtyReceived: qty, qtyShort: qty,
  })).min(1),
}));

// ═══════════════════════════════════ RECALL AND EXPIRY ═══════════════════════════════════

/**
 * DD14 — ONE event for a ONE-ACTION freeze, and it names EVERY location (§11.10: "one-action freeze
 * at every location"). A12's mutant freezes only the store the caller passed, and the `locations`
 * array is what makes that visible in the stream as well as in the balances.
 */
export const batchRecalled = defineEvent("batch.recalled", MODULE, z.object({
  batchId: id, itemId: id, batchNo: z.string().min(1), reason: z.string().min(1),
  locations: z.array(z.object({ storeResourceId: id, qtyFrozen: qty })),
  /** PARITY P4 (additive) — the recall register's entry, when the recall was raised through it. */
  recallId: id.optional(), recallNo: z.string().optional(),
  source: z.enum(["cdsco", "manufacturer", "internal"]).optional(), reference: z.string().nullable().optional(),
}));

/**
 * DD14 — an event and a WORKLIST ROUTE, deliberately NOT an alert. The alerts consumer routes three
 * kinds (`kernel/alerts/consumer.ts`) and adding a fourth is a kernel change this phase has no
 * ruling for; doc 09 §9's Expiry Watchman fails open to "reports still queryable", which is
 * `GET /materials/expiring` (T8). §10.3's "structure everywhere, alerts selective", and 11g's
 * record-only-at-go-live posture.
 *
 * Idempotent per `(batch, threshold)` via `stock_batches.expiry_notified_thresholds`, so a daily
 * job does not re-announce 90 days every morning for a month.
 */
export const batchExpiring = defineEvent("batch.expiring", MODULE, z.object({
  batchId: id, itemId: id, batchNo: z.string().min(1), expiryDate: z.string().min(1),
  thresholdDays: z.number().int(), qtyOnHandTotal: qty,
}));

// ═══════════════════════════ THE CONSIGNMENT INTERFACE (DD13) ═══════════════════════════

/**
 * **FROZEN AT WRITE TIME FOR PLAN 15. IN.**
 *
 * Plan 15's mini-OT appends this inside its scan-on-use transaction; the materials manifest
 * subscribes to it (T7) and `materials.consumption` handles it, idempotently by event id through
 * `event_idempotency` (the accrual consumer's shape).
 *
 * Field by field, because another plan is written against these names:
 *   · `lotId`            — WHICH consignment lot this came out of. The deployment is refused
 *                          `lot_exhausted` when `received − deployed − returned` cannot cover it
 *                          (A20), and that check is the reason the lot travels rather than being
 *                          looked up from the batch: one batch can back several lots.
 *   · `batchId`          — the physical pile. `itemId` travels beside it rather than being derived,
 *                          so a consumer can reject a mismatched pair instead of trusting one.
 *   · `storeResourceId`  — WHERE it was taken from. The OT's consignment bin is a `store` like any
 *                          other, and the balance that moves is `(store, batch)`.
 *   · `qtyBase`          — INTEGER, in the item's base UoM (DD7). Never "1 box".
 *   · `patientId` / `encounterId` — who it went into. Both required: an implant with no patient is
 *                          not a consignment deployment, it is a stock issue, and that is
 *                          `issueStock`.
 *   · `caseRef`          — the OT case, as `{ type, id }`. A polymorphic reference because Plan 15
 *                          owns the case table and this module must not import it.
 *   · `stickerRef`       — the implant sticker scanned onto the patient's record. Optional because
 *                          not every consignment item carries one (bone cement does not).
 *   · `occurredAt`       — WHEN IT HAPPENED, which is not when it was processed. A21 turns on
 *                          exactly this: the price regulation that travels out must be the one
 *                          effective at `occurredAt`, not at `now()`.
 */
export const consignmentDeployed = defineEvent("consignment.deployed", MODULE, z.object({
  lotId: id,
  batchId: id,
  itemId: id,
  storeResourceId: id,
  qtyBase: qty.positive(),
  patientId: id,
  encounterId: id,
  caseRef: z.object({ type: z.string().min(1), id }),
  stickerRef: z.string().min(1).optional(),
  occurredAt: z.string().min(1),
}));

/**
 * **FROZEN AT WRITE TIME FOR PLAN 15. OUT.**
 *
 * What the consumption consumer emits after it has locked the balance, appended the `consume`
 * ledger row and incremented `consignment_lots.qty_deployed` — all in one transaction.
 *
 * ═══ IT POSTS NO CHARGE, AND THAT IS A DECISION WITH A REASON (DD13, § 4A item 3) ═══
 *
 * Billing has NO event-driven charge path today: invoices are issued from a counter draft
 * (`invoices.ts:638`) and the daily close's `orphanScan` is the §11.11 orphan REPORT, not a poster.
 * So this event CANNOT post a charge, and inventing a private poster here would put a money writer
 * in the stores module. What it does instead is carry **every fact a charge will need**, so that
 * the day billing grows a chargeables spine this is already the event it consumes.
 *
 * ═══ EVERY MONEY FIELD CARRIES ITS UNIT IN ITS NAME OR BESIDE IT — CLOSE REVIEW M3 ═══
 *
 * The first version carried `mrpPaise` (per PACK, with `mrpUom`) beside `ceilingPaise` — which was
 * silently converted to a PER-BASE-UNIT figure — and said nothing about the difference. Plan 15's
 * discharge bill applies `min(tariff, MRP, ceiling)`; comparing a per-box MRP with a per-each
 * ceiling on an implant sold in fives is a **factor-of-five error in a patient's bill**, in
 * whichever direction the numbers happen to fall.
 *
 * **The fixture hid it exactly as §2.102 predicts**: `consumption.test.ts` gave the batch and the
 * regulation `mrpUom: "each"` — the BASE unit — so every conversion was a no-op and the mismatch
 * was invisible. `mrpUom === baseUom` is a SEVENTH coinciding field the phase's standing note does
 * not name, and it is the one that hides the money arithmetic.
 *
 * So the payload now carries, explicitly:
 *   · `mrpPaise` + `mrpUom` — the price AS PRINTED, on the pack it is printed on;
 *   · `mrpPaisePerBase` — the same price per BASE unit (a pack that does not divide gives the
 *     loose-unit rate ROUNDED DOWN — the loose-MRP ruling, 2026-09-22); null when there is no MRP;
 *   · `ceilingPaisePerBase` — the ceiling per BASE unit, the unit now in the NAME (`qc.ts` already
 *     called its own field this, and the frozen payload had dropped the suffix).
 *
 * A consumer comparing the two `…PerBase` figures is comparing like with like without needing the
 * item's UoM table at all, which is the property a bill actually needs.
 *
 * `ceilingPaisePerBase` is the DPCO/NPPA ceiling **effective at `occurredAt`** or null — A21's
 * whole subject, and the mutant is a consumer that asks for the regulation at processing time.
 *
 * The bill for a day-care case is composed by Plan 15 at discharge from `consumptionsFor(encounterId)`
 * — the read interface T7 ships — with billing applying the `regulated` clamp exactly as it does today.
 */
export const materialConsumed = defineEvent("material.consumed", MODULE, z.object({
  ledgerEntryId: id,
  itemId: id,
  batchId: id,
  ownership: z.enum(["owned", "consignment", "loaner", "donated"]),
  /** The vendor who owns the stock. Null for `owned` — nobody outside is owed anything. */
  vendorId: id.nullable(),
  qtyBase: qty.positive(),
  patientId: id,
  encounterId: id,
  caseRef: z.object({ type: z.string().min(1), id }),
  /** AS PRINTED, on `mrpUom`'s pack. */
  mrpPaise: paise.nullable(),
  mrpUom: z.string().nullable(),
  /**
   * The same price per BASE unit — the LOOSE-unit rate, rounded down when the pack does not divide
   * (loose-MRP ruling, 2026-09-22). Null when there is no MRP. Events written before the ruling carry
   * null for an MRP that did not divide; a reader pricing money from one uses `saleAmountPaise` on
   * `mrpPaise` + `mrpUom`, never null-as-no-price.
   */
  mrpPaisePerBase: paise.nullable(),
  /** The notified ceiling per BASE unit — the unit is in the name, deliberately (M3). */
  ceilingPaisePerBase: paise.nullable(),
  occurredAt: z.string().min(1),
}));

/**
 * The catalog, in source order. A later task that adds a `defineEvent` above adds it here too;
 * `manifests.test.ts`'s discipline applied to a list one module owns.
 */
/**
 * ═══ PLAN 14c, FIRST SLICE — COUNTS ═══
 *
 * `stock.counted` and `stock.variance_flagged` are doc 09 §3.9's names. `stock.adjusted` is not
 * defined: nothing posts an adjustment until runbook O1 gives the write-off its second key.
 * Readers: the variance review on `/materials/counts`, and later the leakage triangle and the
 * owner's digest.
 */
export const stockCountScheduled = defineEvent("stock_count.scheduled", MODULE, z.object({
  countId: id, storeResourceId: id, scheduledBy: id, counterUserId: id,
  lines: z.number().int(), frozenAt: z.string(), recountOf: id.nullable(),
}));
export const stockCounted = defineEvent("stock.counted", MODULE, z.object({
  countId: id, storeResourceId: id, countedBy: id, countedAt: z.string(),
  lines: z.number().int(), matched: z.number().int(), variances: z.number().int(), recounts: z.number().int(),
  netVariancePaise: paise, recountId: id.nullable(),
}));
export const stockVarianceFlagged = defineEvent("stock.variance_flagged", MODULE, z.object({
  countId: id, storeResourceId: id, batchId: id, itemId: id,
  systemQty: qty, movedQty: qty, countedQty: qty, varianceQty: qty, variancePaise: paise, recount: z.boolean(),
}));
export const stockCountClosed = defineEvent("stock_count.closed", MODULE, z.object({
  countId: id, storeResourceId: id, closedBy: id, note: z.string(),
}));
export const stockCountCancelled = defineEvent("stock_count.cancelled", MODULE, z.object({
  countId: id, storeResourceId: id, cancelledBy: id, reason: z.string(),
}));

/**
 * 14c, second slice — `stock.adjusted`, doc 09 §3.9's name: a count's variance booked after its
 * approval was granted. One event per posting, carrying every line and its ledger row.
 */
export const stockAdjusted = defineEvent("stock.adjusted", MODULE, z.object({
  approvalId: id, countId: id, storeResourceId: id, postedBy: id,
  lines: z.array(z.object({
    adjustmentId: id, batchId: id, itemId: id, qtyDelta: qty, valuePaise: paise, reasonCode: z.string(), ledgerEntryId: id,
  })).min(1),
  netValuePaise: paise,
}));

// ═══ PHARMACY PARITY P2 — buying: levels, purchase orders, and the receipt against one ═══

/** A store's min / reorder / max for an item, set or changed. Base units. */
export const stockLevelSet = defineEvent("stock_level.set", MODULE, z.object({
  itemId: id, storeResourceId: id, minBase: qty, reorderBase: qty, maxBase: qty,
  previous: z.object({ minBase: qty, reorderBase: qty, maxBase: qty }).nullable(),
}));

const poHeader = { purchaseOrderId: id, poNo: z.string().min(1), vendorId: id, totalPaise: paise };

/** A draft written — by a person (`manual`) or by the agent's draft action a person asked for (`agent`). */
export const purchaseOrderDrafted = defineEvent("purchase_order.drafted", MODULE, z.object({
  ...poHeader, storeResourceId: id, source: z.enum(["manual", "agent"]), lines: z.number().int().nonnegative(),
}));
/** A draft's lines or header changed. */
export const purchaseOrderUpdated = defineEvent("purchase_order.updated", MODULE, z.object({ ...poHeader, lines: z.number().int().nonnegative() }));
/** Sent for approval; `tier` says which approval type it went to. */
export const purchaseOrderSubmitted = defineEvent("purchase_order.submitted", MODULE, z.object({
  ...poHeader, approvalId: id, tier: z.enum(["head", "owner"]),
}));
export const purchaseOrderApproved = defineEvent("purchase_order.approved", MODULE, z.object({ ...poHeader, approvalId: id, approvedBy: id }));
/** Rejected by the approver: the order goes back to draft with the reason. */
export const purchaseOrderRejected = defineEvent("purchase_order.rejected", MODULE, z.object({ ...poHeader, approvalId: id, rejectedBy: id, note: z.string() }));
export const purchaseOrderSent = defineEvent("purchase_order.sent", MODULE, z.object({ ...poHeader, sentBy: id }));
export const purchaseOrderCancelled = defineEvent("purchase_order.cancelled", MODULE, z.object({ ...poHeader, reason: z.string().min(1), fromStatus: z.string() }));
/** A posted GRN received against the order. `status` is the order's status after it. */
export const purchaseOrderReceived = defineEvent("purchase_order.received", MODULE, z.object({
  ...poHeader, grnId: id, status: z.enum(["part_received", "received"]),
  lines: z.array(z.object({ itemId: id, receivedBase: qty, freeReceivedBase: qty })).min(1),
}));

// ═══ PHARMACY PARITY P3 — paying: the supplier's bill, the payment run, the payment ═══

const billHeader = { billId: id, billNo: z.string().min(1), vendorId: id, vendorBillNo: z.string().min(1), totalPaise: paise };

/** A bill entered (from a GRN the agent prefilled, or by hand); `source` says which. */
export const supplierBillDrafted = defineEvent("supplier_bill.drafted", MODULE, z.object({
  ...billHeader, grnIds: z.array(id), lines: z.number().int().nonnegative(), source: z.enum(["manual", "agent"]),
  /** STORES S6a (#1116, additive) — the service entry sheets a service bill names; absent on every GRN-only bill. */
  sesIds: z.array(id).min(1).optional(),
}));
/**
 * A draft (or a held bill sent back to draft) changed. PARITY P5 (additive): `changes` names each
 * field that moved, before and after — the header's, and each line's (`lines.<itemId>.<field>`) — so
 * the office's activity view shows what an edit did, not only that it happened.
 */
const changeValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const supplierBillUpdated = defineEvent("supplier_bill.updated", MODULE, z.object({
  ...billHeader, lines: z.number().int().nonnegative(),
  changes: z.array(z.object({ field: z.string().min(1), before: changeValue, after: changeValue })).optional(),
}));
/** The three-way match ran: inside the tolerance (`matched`) or not (`held_for_match`, with the lines out and why). */
export const supplierBillMatched = defineEvent("supplier_bill.matched", MODULE, z.object({
  ...billHeader, expectedTotalPaise: paise, outcome: z.enum(["matched", "held_for_match"]),
  /** STORES S6a (#1116, additive): a service line names its `sesId` and a null `grnId`; a GRN line is as before. */
  mismatches: z.array(z.object({ itemId: id, grnId: id.nullable(), sesId: id.optional(), reasons: z.array(z.string()) })),
}));
/** Booked as payable. `differenceReason` is set when a held bill's difference was accepted. */
export const supplierBillAccepted = defineEvent("supplier_bill.accepted", MODULE, z.object({
  ...billHeader, dueDate: z.string(), msme: z.boolean(), differenceReason: z.string().nullable(), differencePaise: paise,
  /** STORES S6b (#1116, additive): the TDS deducted at booking, only when a signed table checked it. */
  tdsPaise: paise.optional(),
}));
export const supplierBillCancelled = defineEvent("supplier_bill.cancelled", MODULE, z.object({ ...billHeader, reason: z.string().min(1), fromStatus: z.string() }));

const runHeader = { runId: id, runNo: z.string().min(1), totalPaise: paise };

export const paymentRunDrafted = defineEvent("payment_run.drafted", MODULE, z.object({
  ...runHeader, source: z.enum(["manual", "agent"]), bills: z.number().int().nonnegative(), vendors: z.number().int().nonnegative(),
}));
export const paymentRunUpdated = defineEvent("payment_run.updated", MODULE, z.object({ ...runHeader, bills: z.number().int().nonnegative() }));
export const paymentRunSubmitted = defineEvent("payment_run.submitted", MODULE, z.object({ ...runHeader, approvalId: id }));
export const paymentRunAuthorised = defineEvent("payment_run.authorised", MODULE, z.object({ ...runHeader, approvalId: id, authorisedBy: id }));
/** Refused by the owner: back to draft with the reason. */
export const paymentRunRejected = defineEvent("payment_run.rejected", MODULE, z.object({ ...runHeader, approvalId: id, rejectedBy: id, note: z.string() }));
export const paymentRunCancelled = defineEvent("payment_run.cancelled", MODULE, z.object({ ...runHeader, reason: z.string().min(1), fromStatus: z.string() }));
/** Every vendor on the run has been paid. */
export const paymentRunCompleted = defineEvent("payment_run.completed", MODULE, z.object({ ...runHeader, payments: z.number().int().positive() }));
/** A vendor paid: the voucher, its mode and reference, and each bill it settles. */
export const supplierPaymentRecorded = defineEvent("supplier_payment.recorded", MODULE, z.object({
  paymentId: id, paymentNo: z.string().min(1), runId: id, vendorId: id, mode: z.enum(["neft", "rtgs", "upi", "cheque", "cash"]),
  reference: z.string().nullable(), paidOn: z.string(), amountPaise: paise,
  bills: z.array(z.object({
    billId: id, billNo: z.string(), paidPaise: paise, status: z.enum(["part_paid", "paid"]),
    /** PARITY P4 (additive) — the vendor's credit offset against this bill on the same voucher. */
    creditPaise: paise.optional(),
  })).min(1),
}));

// ═══ PHARMACY PARITY P4 — returning: the return to the supplier, the credit note, destruction, the recall ═══

const returnHeader = { returnId: id, returnNo: z.string().min(1), vendorId: id, totalPaise: paise };

/** A draft return written — by a person (`manual`), the agent's draft a person asked for (`agent`), or one tap from a recall. */
export const supplierReturnDrafted = defineEvent("supplier_return.drafted", MODULE, z.object({
  ...returnHeader, source: z.enum(["manual", "agent", "recall"]), lines: z.number().int().nonnegative(), recallId: id.nullable(),
}));
export const supplierReturnUpdated = defineEvent("supplier_return.updated", MODULE, z.object({ ...returnHeader, lines: z.number().int().nonnegative() }));
export const supplierReturnApproved = defineEvent("supplier_return.approved", MODULE, z.object({ ...returnHeader, approvedBy: id }));
/** The goods left: one `return` ledger row per line, and OUR debit note with its GST reversal. */
export const supplierReturnDispatched = defineEvent("supplier_return.dispatched", MODULE, z.object({
  ...returnHeader, debitNoteNo: z.string().min(1), debitNoteDate: z.string(), vendorGstin: z.string().nullable(), interState: z.boolean(),
  taxablePaise: paise, cgstPaise: paise, sgstPaise: paise, igstPaise: paise, dispatchedBy: id,
  lines: z.array(z.object({ lineId: id, itemId: id, batchId: id, storeResourceId: id, qtyBase: qty, ledgerEntryId: id })).min(1),
}));
export const supplierReturnCancelled = defineEvent("supplier_return.cancelled", MODULE, z.object({ ...returnHeader, reason: z.string().min(1), fromStatus: z.string() }));
/** Dispatched and no credit is coming (the vendor refused it): the debit note is written off, with the reason. */
export const supplierReturnClosed = defineEvent("supplier_return.closed", MODULE, z.object({ ...returnHeader, reason: z.string().min(1) }));
/** The vendor's credit note recorded against a return: an offset the next payment run spends. */
export const supplierCreditRecorded = defineEvent("supplier_credit.recorded", MODULE, z.object({
  creditNoteId: id, creditNo: z.string().min(1), returnId: id, returnNo: z.string().min(1), vendorId: id,
  vendorCreditNoteNo: z.string().min(1), creditNoteDate: z.string(), amountPaise: paise, debitNotePaise: paise,
  differencePaise: paise, differenceReason: z.string().nullable(),
}));
/** A credit note recorded in error, cancelled before any run spent it; the return is back to dispatched. */
export const supplierCreditCancelled = defineEvent("supplier_credit.cancelled", MODULE, z.object({
  /** Null for a credit recorded without a return (#1047). */
  creditNoteId: id, creditNo: z.string().min(1), returnId: id.nullable(), vendorId: id, amountPaise: paise, reason: z.string().min(1),
}));

const writeOffHeader = { writeOffId: id, writeOffNo: z.string().min(1), storeResourceId: id, totalValuePaise: paise };

/** A destruction write-off asked for: the approval filed (`materials_stock_adjustment`, the medical superintendent's). */
export const stockWriteOffRequested = defineEvent("stock_write_off.requested", MODULE, z.object({
  ...writeOffHeader, reason: z.enum(["expiry", "damage", "recall", "condemned"]), approvalId: id, lines: z.number().int().positive(),
}));
/** The approval refused: nothing moved. */
export const stockWriteOffRefused = defineEvent("stock_write_off.refused", MODULE, z.object({ ...writeOffHeader, approvalId: id }));
/** Destroyed: one `adjust` row out per line, and the BMW manifest it went with. */
export const stockWriteOffPosted = defineEvent("stock_write_off.posted", MODULE, z.object({
  ...writeOffHeader, approvalId: id, postedBy: id, disposalAgency: z.string().min(1), manifestNo: z.string().min(1), disposalDate: z.string(),
  lines: z.array(z.object({ lineId: id, itemId: id, batchId: id, qtyBase: qty, valuePaise: paise, ledgerEntryId: id })).min(1),
}));
/** A recall closed: no store holds the batch any more. */
export const stockRecallClosed = defineEvent("stock_recall.closed", MODULE, z.object({
  recallId: id, recallNo: z.string().min(1), batchId: id, closedBy: id, note: z.string(),
}));

// ═══ PHARMACY P6 — ITEM MERGE (`item-merge.ts`) ═══

const mergeHeader = { mergeId: id, survivorItemId: id, mergedItemId: id, approvalId: id };

/** "Merge item B into item A" asked for, with the reason; the approval filed (`materials_stock_adjustment`, the medical superintendent's). */
export const itemMergeRequested = defineEvent("item_merge.requested", MODULE, z.object({
  ...mergeHeader, reason: z.string().min(1), source: z.enum(["agent", "manual"]),
}));
/** The approval refused: nothing moved, B stays an item of its own. */
export const itemMergeRefused = defineEvent("item_merge.refused", MODULE, z.object({ ...mergeHeader }));
/**
 * B merged into A in one transaction: B is retired (`items.merged_into_item_id`), its stock moved by an
 * `adjust` pair per batch per store (`ref_type = 'item_merge'`), and its open orders, levels, barcodes,
 * packs and sale registration moved or retired. Counts only — the act's full record is `item_merges.moved`.
 */
export const itemMerged = defineEvent("item.merged", MODULE, z.object({
  ...mergeHeader, mergedBy: id,
  batchesMoved: z.number().int().nonnegative(), unitsMoved: qty, orderLinesMoved: z.number().int().nonnegative(),
  barcodesMoved: z.number().int().nonnegative(), ledgerEntryIds: z.array(id),
}));

// ═══ PHARMACY GAP A6b — INDENTS (`indents.ts`) ═══

const indentHeader = { indentId: id, indentNo: z.string().min(1), fromResourceId: id, toResourceId: id };

/** A sub-store asked a supplying store for stock (`from` asks, `to` supplies). Nothing moved. */
export const materialIndentRaised = defineEvent("material.indent_raised", MODULE, z.object({
  ...indentHeader, lines: z.array(z.object({ itemId: id, qtyBase: qty })).min(1),
}));
/** The supplying store issued it as a transfer: what was asked and what went, per item (0 for a line it could not give). */
export const materialIndentIssued = defineEvent("material.indent_issued", MODULE, z.object({
  ...indentHeader, transferId: id,
  lines: z.array(z.object({ itemId: id, qtyBase: qty, qtyIssued: qty })).min(1),
}));
/** The supplying store refused it, with the reason. */
export const materialIndentRejected = defineEvent("material.indent_rejected", MODULE, z.object({ ...indentHeader, reason: z.string().min(1) }));
/** The requester withdrew it before it was answered. */
export const materialIndentCancelled = defineEvent("material.indent_cancelled", MODULE, z.object({ ...indentHeader, reason: z.string().min(1) }));

// ═══ OWNER RULING 2026-09-30 — the stores' settings (`settings.ts`) ═══

/**
 * A stores setting changed: which one, what it was, what it is now, and (on the envelope) who changed it.
 * The audit of the two-person GRN rule — "who turned the second check off, and when" is the question.
 */
export const storeSettingsChanged = defineEvent("store_settings.changed", MODULE, z.object({
  setting: z.enum(["grn_qc_needs_second_person"]), from: z.boolean(), to: z.boolean(),
}));

// ═══ #1047 — the pharmacy stock-in go-live ═══

const packUnit = z.object({ uom: z.string().min(1), toBaseMultiplier: z.number().int().positive() });
/**
 * A pack unit CORRECTED in place (the loader's `strip10` was really a `strip15`), old → new. Only while
 * nothing counts or prices in the old pack (`items.ts` `replaceItemUom`); `repointed` lists what moved with it.
 */
export const itemUomReplaced = defineEvent("item.uom_replaced", MODULE, z.object({
  itemId: id, from: packUnit, to: packUnit, repointed: z.array(z.string()),
}));

/** A captured GRN cancelled before posting, with the reason. Nothing had moved; it stops holding its PO's headroom. */
export const grnCancelled = defineEvent("grn.cancelled", MODULE, z.object({
  grnId: id, grnNo: z.string().min(1), vendorId: id, fromStatus: z.string().min(1), reason: z.string().min(1),
  purchaseOrderId: id.nullable(),
}));

/**
 * A batch's MRP revised at a GRN's post, old → new, under a GRANTED `materials_mrp_revision` approval: the
 * same batch arrived at a new printed price, and the whole pile sells at it from now.
 */
export const batchMrpRevised = defineEvent("batch.mrp_revised", MODULE, z.object({
  batchId: id, itemId: id, batchNo: z.string().min(1), grnId: id, grnLineId: id, approvalId: id,
  from: z.object({ mrpPaise: paise.nullable(), mrpUom: z.string().nullable() }),
  to: z.object({ mrpPaise: paise.nullable(), mrpUom: z.string().nullable() }),
}));

/** A supplier's credit note recorded WITHOUT a return (rate difference, scheme, breakage, other). It sets off like any credit. */
export const supplierCreditNoted = defineEvent("supplier_credit.noted", MODULE, z.object({
  creditNoteId: id, creditNo: z.string().min(1), vendorId: id, kind: z.enum(["rate_difference", "scheme", "breakage", "other"]),
  vendorCreditNoteNo: z.string().min(1), creditNoteDate: z.string(), taxablePaise: paise, gstPaise: paise, amountPaise: paise,
  note: z.string().nullable(),
}));

export const MATERIALS_EVENTS = [
  itemRegistered, itemUpdated,
  vendorRegistered, vendorUpdated, vendorStatusChanged,
  grnReceived, grnRejected, grnLineRejected,
  materialIssued, materialReceived, materialDiscrepancyFlagged,
  batchRecalled, batchExpiring,
  consignmentDeployed, materialConsumed,
  stockCountScheduled, stockCounted, stockVarianceFlagged, stockCountClosed, stockCountCancelled,
  stockAdjusted,
  stockLevelSet,
  purchaseOrderDrafted, purchaseOrderUpdated, purchaseOrderSubmitted, purchaseOrderApproved, purchaseOrderRejected,
  purchaseOrderSent, purchaseOrderCancelled, purchaseOrderReceived,
  supplierBillDrafted, supplierBillUpdated, supplierBillMatched, supplierBillAccepted, supplierBillCancelled,
  paymentRunDrafted, paymentRunUpdated, paymentRunSubmitted, paymentRunAuthorised, paymentRunRejected, paymentRunCancelled,
  paymentRunCompleted, supplierPaymentRecorded,
  supplierReturnDrafted, supplierReturnUpdated, supplierReturnApproved, supplierReturnDispatched, supplierReturnCancelled,
  supplierReturnClosed, supplierCreditRecorded, supplierCreditCancelled,
  stockWriteOffRequested, stockWriteOffRefused, stockWriteOffPosted, stockRecallClosed,
  itemMergeRequested, itemMergeRefused, itemMerged,
  materialIndentRaised, materialIndentIssued, materialIndentRejected, materialIndentCancelled,
  storeSettingsChanged,
  itemUomReplaced, grnCancelled, batchMrpRevised, supplierCreditNoted,
] as const;

// ═══ #1061 — the purchase price check ═══

/**
 * A paid GRN line captured MORE than 2% above the item's last paid receipt or the supplier's contract rate, with
 * the reason the person gave (`price-check.ts`, ruling 0096). The office's Purchase analysis report reads the line.
 */
export const grnPriceAboveReference = defineEvent("grn.price_above_reference", MODULE, z.object({
  grnId: id, grnNo: z.string().min(1), grnLineId: id, itemId: id, vendorId: id,
  unitCostPaise: paise, refPaisePerBase: z.number().nonnegative(), refKind: z.enum(["last_receipt", "contract"]),
  riseBps: z.number().int(), reasonCode: z.enum(["mrp_revised", "scheme_changed", "urgent_buy", "other"]), reasonText: z.string().nullable(),
}));

// ═══ #1072 — the supplier rate claim ═══

const claimHead = { claimId: id, billId: id, billNo: z.string().min(1), vendorId: id, totalPaise: paise };

/** A matched bill's pharmacy lines cost ₹50 or more above the supplier's own contract: a claim drafted (or re-judged in place). */
export const rateClaimDrafted = defineEvent("rate_claim.drafted", MODULE, z.object({
  ...claimHead, excessPaise: paise, gstPaise: paise, lines: z.number().int().nonnegative(), redrafted: z.boolean(),
}));
/** A person sent the claim to the supplier (printed or shared from a phone) and marked it sent. */
export const rateClaimSent = defineEvent("rate_claim.sent", MODULE, z.object({ ...claimHead }));
/** A supplier credit note recorded against the claim: how much of it, and the part that settled the bill at once. */
export const rateClaimCredited = defineEvent("rate_claim.credited", MODULE, z.object({
  ...claimHead, creditNoteId: id, amountPaise: paise, settledBillPaise: paise, creditedPaise: paise,
  status: z.enum(["part_credited", "credited", "sent"]),
}));
/** The claim dropped, with its reason (a draft never sent, or a sent claim the hospital no longer presses). */
export const rateClaimDropped = defineEvent("rate_claim.dropped", MODULE, z.object({
  ...claimHead, fromStatus: z.string().min(1), reasonCode: z.enum(["contract_out_of_date", "supplier_disputes", "other"]), reason: z.string().nullable(),
}));
/** A draft claim withdrawn because its bill, matched again, no longer costs ₹50 above the contract. */
export const rateClaimWithdrawn = defineEvent("rate_claim.withdrawn", MODULE, z.object({ ...claimHead }));

// ═══ #1069 — catalogue hygiene: a new drug waits for a second look ═══

/**
 * A pending item approved (it may now be sold, dispensed and ordered) or turned away (`rejected`: never active
 * again), by somebody other than the person who asked (`items.ts` `decideItemApproval`). `note` is why it was turned
 * away; `replacedBy` the item it was a duplicate of, when "use the existing item" retired it.
 */
export const itemApprovalDecided = defineEvent("item.approval_decided", MODULE, z.object({
  itemId: id, decision: z.enum(["approved", "rejected"]), note: z.string().nullable(), replacedBy: id.nullable(),
}));
