/**
 * THE cross-module interface of the billing module (spec §4). Later plans import from here or
 * consume events — never internals. Plan 09's accrual ledger consumes `payment.received` /
 * `payment.refunded`; Plan 08.5's worker process runs `runDailyClose` daily at 23:59 IST as the
 * sixth of its six sweeps (Plan 11 productionises the worker, it does not schedule this); the IPD
 * phase consumes the advance instrument. Everything else the counter needs is reachable over HTTP
 * only (the Plan 05/07 pattern) — `billing.controller.ts` is the wire contract.
 */
export { billingManifest } from "./manifest";
export { BillingModule } from "./billing.module";
/**
 * PLAN 15 CLOSE REVIEW PASS 2 (MAJOR-4) — the OT's discharge-bill route needs the SAME duplicate-
 * delivery guard billing's own issue route uses. It is exported rather than reimplemented: an
 * idempotency store with two writers and one table is one mechanism, and a second copy of the
 * claim/replay protocol is the kind of thing that works until two of them race (§2.54).
 */
export { requestHashOf, withIdempotency } from "./idempotency";
export { BillingError, billingHttpStatus } from "./errors";
export type { BillingErrorCode } from "./errors";
export {
  issueInvoice, memberBenefitsEnabled, previewInvoice, invoiceSettlement, getInvoice, listInvoices,
  // PLAN 15 T7 / DD11-F2 — the encounter-resolver seam. OPD registers `V`; the OT registers `D`.
  registerEncounterResolver, registeredEncounterPrefixes,
} from "./invoices";
export type { EncounterResolver, IssueInvoiceInput, IssueInvoiceResult, InvoiceRow, InvoiceLineRow, PricedDraft } from "./invoices";
/** The subject an owner-credit approval binds to (its id is the counter's draft): the pharmacy's pick sweep reads it. */
export { CREDIT_APPROVAL_SUBJECT } from "./invoices";
/**
 * PLAN 15 T3 / DD12 — `advanceOf` JOINS THIS LIST, and it is a one-line cross-module edit with a
 * reason rather than a convenience.
 *
 * `patientBalance` already exposes the same number, but it takes `Db` and an `Actor` and runs three
 * reads. The mini-OT's `holdDeposit` needs the advance INSIDE its own transaction, under the lock
 * that makes "the patient's advance minus what is already earmarked" a safe read-then-write —
 * `advanceOf(exec: Db | Tx, patientId)` is the only reader in this module with that signature.
 * Reaching around this index into `receipts.ts` would be the §4 violation; widening the index by
 * one export is the sanctioned way, and it exposes nothing `patientBalance` did not already.
 */
export { recordReceipt, recordReceiptInTx, registerReceiptGuard, recordCashThresholdBlocked, allocateReceipt, reverseAllocation, patientBalance, listDues, markEnteredInError, advanceOf, receiptUnallocatedPaise, releaseInvoiceSurplusOnTx, invoiceAllocatedPaise } from "./receipts";
export type { PatientBalance, DueRow, ReceiptRow, AllocationRow, ReceiptGuard } from "./receipts";
export type { CashThresholdDetail } from "./cash-law";
/** #785 — the episode charge sink: an inpatient admission bills its lab / imaging orders on its running bill. */
export {
  RUNNING_BILL_EPISODE_RES, episodeChargeSinkFor, episodeChargeStanding, isRunningBillEpisode, refuseRunningBillTender,
  registerEpisodeChargeSink,
} from "./episode-charges";
export type { EpisodeChargeItem, EpisodeChargeSink, EpisodeReverseOutcome, EpisodeStanding } from "./episode-charges";
export { issueCreditNote, listCreditNotes } from "./credit-notes";
/** PHARMACY P12 — the leakage triangle's billed leg (read-only). */
export { creditedInvoiceLineIdsBetween, invoiceLineCredits } from "./credit-notes";
export type { IssueCreditNoteInput, IssueCreditNoteResult, CreditNoteKind } from "./credit-notes";
export { requestRefund, issueRefundVoucher, payRefundVoucher, registerAdvanceRefundListener, cancelRefundRequestOnTx } from "./refunds";
export type { AdvanceRefundListener } from "./refunds";
export type { RefundKind, RefundMethod, RefundVoucherRow } from "./refunds";
/**
 * PLAN 09 / DD19 — the ONE new export this phase opens, and the only way the accrual consumer
 * (T6, `modules/partners`) reads billing money. `creditedPaiseOf`, `allocatedPaiseOf` and
 * `enteredInErrorDocIds` stay private and `invoiceSettlement` cannot separate credited from
 * allocated, so DD12's credit-aware base needs a reader of its own rather than a relaxed lint rule.
 */
export { invoiceAccrualView } from "./accrual-view";
export type { InvoiceAccrualLine, InvoiceAccrualView } from "./accrual-view";
export { ROUNDING_RULES, roundTotalBy, totalInvoice } from "./totals";
export type { InvoiceTotals, RoundingRule, TaxSummaryRow } from "./totals";
export { ITEM_DISCOUNT_SOURCE_KEY, SALE_DISCOUNT_SOURCE_KEY } from "./sale-discount";
export type { SaleDiscountInput } from "./sale-discount";
export { creditShare } from "./credit-share";
/** Owner 2026-10-03 — the profile's All bills and one bill in full. */
export { BILL_DEPARTMENTS, patientBillDetail, patientBills } from "./patient-bills";
export { billsAliasRows } from "./bills-alias"; // #852
export type { BillAliasRow } from "./bills-alias";
export type { BillDepartment, PatientBillDetail, PatientBillRow } from "./patient-bills";
export { settlementState } from "./settlement";
/** #1076 — `invoiceSettlement` for many invoices at once (the imaging hand-over register's dues). Additive. */
export { invoiceSettlements } from "./receipts";
export type { Settlement, SettlementState } from "./settlement";
export { runDailyClose, dayBook, gstr1Summary, chargeOrphans } from "./daily-close";
/**
 * PHARMACY P1 — the pharmacist's own shift on the desk's idle rail: the SAME cashier-day fold and
 * the SAME expected-cash formula the billing desk card reads (`desk-provider.ts`, FD-1 T3 / D5), so
 * the pharmacy's strip and the drawer's close can never disagree about one person's money. Exported
 * rather than copied: a second arithmetic on a tile is a figure nobody can defend.
 */
export { cashierDay } from "./desk-provider";
// The owner's money page in the staff app (owner 2026-10-09): sums and counts, read-only.
export { drawerState, ownerMoney } from "./owner-money";
export type { CashierDay } from "./desk-provider";
export { collectionsBlind, isDrawerSupervisor, liveExpectedCashPaise, listSessions, mayReadExpectedCash } from "./sessions";
export type { ChargeOrphanRow } from "./daily-close";
/**
 * PHARMACY PARITY P5 — the office's registers read billing's money through these, never its tables:
 * the live invoices of a period, their stored lines, the live credit notes issued in it, and how
 * each invoice was paid (by tender) and what it still owes.
 */
export {
  billingDocumentByNo, creditNotesBetween, invoiceHeadsByIds, invoiceLinesOf, invoicePayments, invoicesBetween, receiptAllocationsBetween,
  refundVouchersPaidBetween,
} from "./report-reads";
export type {
  BillingDocRef, CreditNoteLineRead, CreditNoteRead, InvoiceHead, InvoiceLineRead, InvoicePayment, ReceiptAllocationRead, RefundPaidRead, TenderMode,
} from "./report-reads";

export type { DayBook, Gstr1Row, DailyCloseResult } from "./daily-close";
export { registerBillingApprovalTypes, BILLING_APPROVAL_TYPES } from "./approval-types";
export { feeOffAt, feeOffNow, loadBillingConfig } from "./config";
export { feeSwitchesView, setFeeSwitch } from "./fee-switches";
export type { BillingConfig } from "./config";
/**
 * RC-1 T3 — the token's paid stamp, both halves. `encounterFeeStatuses` is the batched projection
 * OPD's queue read renders (D1: derived from the ledger, never a column), and
 * `registerFeeStatusHook` is the mirror of `registerConsultStartGuard`: OPD registers its
 * `queue.fee_status_changed` board flip and billing calls it inside the very transaction that covered
 * the fee (settle at issue, credit extension, or a later allocation).
 */
export { encounterFeeStatuses, standingInvoiceFor } from "./fee-status";
// Owner 2026-10-05 — a visit moved to another department takes its money with it (OPD's department move calls these).
export { carryMoneyToMovedVisit, maySettleMoveDifference, moveMoneyPlan, newConsultFeePaise } from "./visit-move";
export type { BillingOfficeReason, MoveMoneyKind, MoveMoneyPlan, MoveMoneyResult } from "./visit-move";
export type { TenderInput } from "./cash-law";
export type { EncounterFeeStatus } from "./fee-status";
export { registerFeeStatusHook } from "./settle-hooks";
export { registerDrawerCloseGuard } from "./close-guards"; // spec #1073 D7
export type { DrawerCloseGuard } from "./close-guards";
// RC-2 T2 / D3 — the pricing-side mirror of the settle hook. `partners` registers its referral
// source here because `partners` already imports `billing`, so the reverse import would be a cycle.
export { registerBenefitSourceProvider } from "./benefit-sources";
export type { BenefitSourceArgs, BenefitSourceProvider } from "./benefit-sources";
export type { FeeStatusHook, FeeStatusVia } from "./settle-hooks";
// Owner 2026-10-09 — tele-call: the consult fee for a patient on a date, with no visit behind it yet.
export { consultFeeAt, issuePrepaidConsultInvoice } from "./tele-advance";
// …and the hospital's own UPI id, for the QR the desk shows (no payment company; the cashier confirms).
export { loadUpiPayee, upiPayUri } from "./upi";
export type { UpiPayee } from "./upi";
export * from "./events";
