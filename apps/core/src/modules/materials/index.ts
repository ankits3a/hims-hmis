/**
 * PLAN 14 — the materials module's public surface.
 *
 * OTHER MODULES IMPORT FROM HERE AND FROM NOWHERE ELSE (DD1, spec §4, and the `formulary/index.ts`
 * precedent): pharmacy (16c), the mini-OT (15) and the lab (17) call `stores.issue()`,
 * `postMovement` and `consumptionsFor` through this file. **None of them imports
 * `kernel/db/schema/materials` and none of them queries these tables itself.** § 4A item 2 rules
 * that there is ONE ledger and that every other module is a caller of it; this file is where that
 * ruling is mechanically true.
 *
 * T3–T8 each append their own exports here. The list grows downward, task by task, so a reader can
 * see what each task added.
 */
export { materialsManifest } from "./manifest";
export { MaterialsError, materialsHttpStatus } from "./errors";
export type { MaterialsErrorCode } from "./errors";
export { MATERIALS_EVENTS, consignmentDeployed, materialConsumed } from "./events";
// Spec #1067 — the purchase events the pharmacy's short book closes on (its consumer parses these payloads).
export { grnReceived, purchaseOrderCancelled, purchaseOrderSent, supplierReturnDispatched } from "./events";
export { MATERIALS_RESOURCE_KINDS } from "./kinds";
export {
  MATERIALS_APPROVAL_TYPES, MRP_REVISION_APPROVAL_TYPE, NEAR_EXPIRY_APPROVAL_TYPE, VENDOR_BANK_CHANGE_APPROVAL_TYPE,
  registerMaterialsApprovalTypes,
} from "./approval-types";
export {
  BANK_CHANGE_COOLING_OFF_DAYS, BATCH_MANDATORY_CLASSES, BLACKLIST_REASONS, BLACKLIST_YEARS,
  DEEMED_SUPPLY_DAYS, EXPIRY_THRESHOLD_DAYS, MRP_MANDATORY_CLASSES, NEAR_EXPIRY_MIN_FRACTION,
  NEAR_EXPIRY_MIN_MONTHS, OPENING_STOCK_SOURCE, TRANSIT_STORE_CODE,
} from "./config";
export type { BlacklistReason } from "./config";

// ── T3 — the item master, UoM conversion, barcodes and price regulations ──
export {
  addBarcode, addItemUom, effectiveRegulation, getItem, itemUomRows, itemsByIds, listItems,
  registerItem, replaceItemUom, resolveBarcode, setIssueUom, setPriceRegulation, updateItem, uomsByItems,
} from "./items";
export type { ItemBarcodeRow, ItemRow, ItemUomRow, ItemWithUoms, PriceRegulationRow, RegisterItemInput } from "./items";
/** DD7's one place a multiplier is applied. Pure; T6's gate and 16c's dispense both read it. */
export { comparePackPrices, fromBase, mrpPerBaseUnit, multiplierFor, packPriceOf, saleAmountPaise, toBase } from "./uom";
export type { PackPrice, SaleAmount, UomRow } from "./uom";

// ── T4 — the vendor master: documents, lifecycle, blacklist, the bank change ──
export {
  activateVendor, addVendorDocument, applyBankChange, assertVendorPurchasable, blacklistVendor,
  getBankChange, getVendor, hasValidDocument, listBankChanges, listVendorDocuments, listVendors,
  registerVendor, reinstateVendor, requestBankChange, suspendVendor, updateVendor,
} from "./vendors";
export type {
  BankDetails, MaskedBank, VendorBankChangeRow, VendorDocumentRow, VendorRow, VendorView,
} from "./vendors";

// ── T5 — stores, and the stock ledger: movements, balances under lock, FEFO, reservations, recall ──
export { createStore, ensureTransitStore, findStoreByCode, listStores, requireStore, setStoreCustodianRoles, storeCustodianRoles } from "./stores";
export type { StoreRow } from "./stores";
export {
  availableQty, availableQtyByItem, balances, batchLocations, consumeReservation, consumedQtyByItem, fefoPick, getBatch, movementsFor, postMovement, returnedQtyByRef,
  consumptionRowsAt, ledgerQtyByIds, refIdsWithMovementBetween, batchesByNo,
  postMovements, recallBatch, releaseReservation, renewReservations, reserveStock, expiredStockAt, sellableBatchesByItem,
} from "./ledger";
export type { BalanceRow, BatchRow, LedgerRow, MovementInput, MovementReason, ReservationRow } from "./ledger";

// ── T6 — the GRN gate: capture, deterministic QC, near-expiry approval, post ──
export { daysBetween, nearExpiryMinDays, qcLine } from "./qc";
export type { QcContext, QcLine, QcVerdict, RuleCode } from "./qc";
export {
  cancelGrn, captureGrn, getGrn, listGrns, lotsForBatch, postGrn, requestMrpRevisionApproval, requestNearExpiryAcceptance, runGateQc,
} from "./grn";
export type { CaptureLine, GrnLineRow, GrnRow, GrnWithLines } from "./grn";

// ── T7 — two-sided issue, discrepancies, and the consignment.deployed consumer ──
export {
  getTransfer, issueStock, listDiscrepancies, listTransfers, receiveStock, transferWorklist,
} from "./transfers";
// STORES S2b (#1112) — what is left in transit after a short or an unsigned delivery, received late or returned (additive).
export { inTransitByLine, receiveLate, returnInTransit } from "./transfers";
export { ensureQuarantineStore } from "./stores";
export { QUARANTINE_STORE_CODE } from "./config";
// STORES S2c (#1119) — goods out on a returnable gate pass: a real store, created on first use (additive).
export { OUT_ON_PASS_STORE_CODE } from "./config";
export { ensureOutOnPassStore } from "./stores";
// STORES S4b (#1114) — the hold for condemned and lost tagged units: a real store, created on first use (additive).
export { CONDEMNED_STORE_CODE } from "./config";
export { ensureCondemnedStore } from "./stores";
export type { IssueLine, TransferLineRow, TransferRow, TransferView, TransferWithLines } from "./transfers";
// ── PHARMACY GAP A6b — indents: a sub-store asks, the supplying store answers with a transfer ──
export { cancelIndent, getIndent, issueIndent, listIndents, raiseIndent, rejectIndent } from "./indents";
// STORES S2a (#1112) — the caller-authorised twins and the write-once approval stamps (additive; the four above are unchanged).
export { issueIndentScoped, raiseIndentScoped, stampIndentApproval, stampIndentReview } from "./indents";
// STORES S2b (#1112) — new lines on an indent still requested ("Add to open ticket?"), caller-authorised (additive).
export { addIndentLinesScoped } from "./indents";
// OWNER RULING 2026-09-30 — the stores' settings; the two-person GRN rule is the first.
export { loadMaterialsSettings, updateMaterialsSettings } from "./settings";
export type { MaterialsSettings } from "./settings";
export type { IndentApprovalInput, IndentLineInput, IndentStatus, IndentView, IssueIndentInput, RaiseIndentInput } from "./indents";
export { MaterialsIndentsController } from "./materials-indents.controller";
/**
 * DD13's half of the interface Plan 15 imports: it appends `consignmentDeployed` (exported above,
 * from T2) and reads `consumptionsFor` to compose the discharge bill.
 */
export {
  MATERIALS_CONSUMPTION_CONSUMER, consumptionConsumer, consumptionsFor, handleConsignmentDeployed,
} from "./consumption";
export type { ConsumptionRow } from "./consumption";

// ── T8 — the routes, and the batch-expiry sweep ──
export { MaterialsController } from "./materials.controller";
export { MaterialsModule } from "./materials.module";
export { expiringBatches, sweepBatchExpiry, thresholdToAnnounce } from "./expiry";
/** Plan 14c, first slice — blind counts and the variance register. No adjustment (runbook O1). */
/** Plan 14c, second slice — booking a count's variance with a second key. */
export { ADJUSTMENT_REASONS, listAdjustments, postAdjustments, requestCountAdjustment } from "./adjustments";
export type { AdjustmentReason, AdjustmentView } from "./adjustments";
export { CONDEMNATION_OWNER_APPROVAL_TYPE, STOCK_ADJUSTMENT_APPROVAL_TYPE } from "./approval-types";
export { cancelCount, closeCount, countSheet, countVariancesBetween, getCount, listCounts, myCounts, scheduleCount, submitCount } from "./counts";
export type { CountFlag, CountHeader, CountReview, CountReviewLine, CountSheet, CountSheetLine, CountStatus, SubmitCountInput } from "./counts";
/** #1066 — the pharmacy's cycle count: one item, one person, one IST day, blind; a mismatch recounted the same day. */
export { CYCLE_COUNT_SCHEDULER, CYCLE_KIND, CYCLE_MISSED_REASON, missCycleCounts, openCycleCount, settleCycleCount } from "./cycle-counts";
export type { CycleOutcome, CycleSettlement } from "./cycle-counts";
export type { ExpiringBatch } from "./expiry";

// ── PHARMACY PARITY P2 — levels, purchase orders, and the GRN against one ──
export {
  PO_APPROVAL_TYPE, PO_OWNER_APPROVAL_TYPE,
} from "./approval-types";
export { PO_HEAD_APPROVAL_LIMIT_PAISE, PO_RECEIPT_TOLERANCE_BPS, PRICE_CHECK_THRESHOLD_BPS } from "./config";
export {
  OPEN_PO_STATUSES, allowedReceiptBase, netRatePaise, approvalTierFor, assertNotPoApprover, purchaseOrderOfGrn, cancelPurchaseOrder, createPurchaseOrder, decidePurchaseOrder,
  getPurchaseOrder, lastPurchaseByItem, lineGstPaise, listPurchaseOrders, onOrderAt, overduePurchaseOrders,
  purchasableVendors, purchaseOrdersAwaiting, receivableLines, registerAwardPoGuard, sendPurchaseOrder, setStockLevel, settlePurchaseOrders, writeStockLevel,
  stockLevelsAt, submitPurchaseOrder, updatePurchaseOrder,
} from "./purchase-orders";
export type { AwardPoGuard, LastPurchase, PoFilter, PoInput, PoLineInput, PoLineView, PoStatus, PoSummary, PoView, StockLevel } from "./purchase-orders";
/** Owner 2026-10-04 — a vendor's rate contract: quoted rates per item, what orders to that vendor are priced at. */
export { contractRatesFor, endVendorRate, setVendorRates, vendorRates } from "./vendor-rates";
export {
  PRICE_CHECKED_SOURCES, PRICE_REASON_CODES, isAboveReference, judgePrice, priceCheckLines, purchaseAnalysisReport, purchaseHistoryByItem,
  reasonAnswers,
} from "./price-check";
export type { PriceCheck, PriceContract, PriceReason, PriceReasonCode, PriceReceipt, PurchaseAnalysisReport, PurchaseAnalysisRow } from "./price-check";
export type { ContractRate, VendorRateInput, VendorRateResult, VendorRateView } from "./vendor-rates";
/** #1072 (ruling 0103) — the supplier rate claim: drafted at the bill's match, sent, credited or dropped; withheld by the run. */
export { RATE_CLAIM_MIN_EXCESS_PAISE, RATE_CLAIM_UNANSWERED_DAYS } from "./config";
export {
  RATE_CLAIM_DROP_REASONS, RATE_CLAIM_STATUSES, claimHoldsByBill, contractPerBase, contractValuePaise, dropRateClaim, getRateClaim, judgeClaimLine,
  listRateClaims, rateClaimGapsBetween, sendRateClaim, unansweredRateClaims,
} from "./rate-claims";
export type {
  ClaimLineJudgement, ClaimTerms, RateClaimDropReason, RateClaimFilter, RateClaimGap, RateClaimLineView, RateClaimStatus, RateClaimSummary, RateClaimView,
} from "./rate-claims";

// ── PHARMACY PARITY P3 — supplier bills, payables, payment runs ──
export { PAYMENT_RUN_APPROVAL_TYPE } from "./approval-types";
export {
  BILL_MATCH_TOLERANCE_BPS, BILL_MATCH_TOLERANCE_MIN_PAISE, CASH_PAYMENT_DAILY_LIMIT_PAISE, DEFAULT_SUPPLIER_TERMS_DAYS,
  MSME_MAX_PAYMENT_DAYS, PAYMENT_RUN_HORIZON_DAYS,
} from "./config";
export {
  AGE_BUCKETS, PAYABLE_BILL_STATUSES, acceptBillDifference, acceptSupplierBill, ageBucketOf, billDraftFromGrn, billsDueBy,
  cancelSupplierBill, createSupplierBill, dueDateFor, financialYearOf, getSupplierBill, lineMismatches, listSupplierBills,
  matchSupplierBill, matchTolerancePaise, payables, supplierLedger, unbilledGrns, updateSupplierBill, vendorBillKey, vendorCredits, withinMatch,
  // STORES S6a (#1116): the service entry reader and the payment-hold hooks Stores registers.
  billHoldHooks, registerBillHoldHooks, registerServiceEntrySource,
  // STORES S6b (#1116): the tax-on-bill and MSME-rule hooks and the Tally split Stores registers.
  BILL_GST_CREDITS, addDays, purchaseSplitsFor, registerBillTaxHooks, registerPurchaseSplitSource, writeBillLineTds,
} from "./supplier-bills";
export type {
  AgeBucket, BillDraft, BillFilter, BillInput, BillLineInput, BillLineView, BillMismatch, BillStatus, BillSummary, BillView,
  LedgerEntry, PayableRow, Payables, SupplierLedger, SupplierSummaryRow, UnbilledGrn, VendorCredit,
  BillHoldHooks, ServiceEntryLine, ServiceEntrySource,
  BillBookingTax, BillGstCredit, BillTaxHooks, PurchaseSplit, PurchaseSplitEntry, PurchaseSplitSource,
} from "./supplier-bills";
export {
  PAYMENT_MODES, REFERENCE_SHAPES, normaliseReference, assertNotRunAuthoriser, cancelPaymentRun, createPaymentRun, decidePaymentRun, draftPaymentRun, getPaymentRun,
  listPaymentRuns, planPaymentRun, recordVendorPayment, settlePaymentRuns, submitPaymentRun, updatePaymentRun,
} from "./payments";
export type {
  PaymentInput, PaymentMode, PaymentPlan, PlanBill, PlanGroup, RunLineInput, RunLineView, RunStatus, RunSummary, RunVendorView, RunView,
} from "./payments";

// ── PHARMACY PARITY P4 — the expiry report, returns to the supplier, credit notes, write-offs, recalls ──
export {
  EXPIRY_REPORT_PRESET_DAYS, EXPIRY_RETURN_WINDOW_DAYS, NEAR_EXPIRY_RETURN_DAYS, NON_SUPPLIER_VENDOR_CODES,
} from "./config";
export {
  EXPIRY_PRESETS, RETURN_LINE_REASONS, STANDALONE_CREDIT_KINDS, approveSupplierReturn, assertNotReturnApprover, cancelStandaloneCredit,
  cancelSupplierReturn, cancelVendorCredit, closeSupplierReturn, createSupplierReturn, dispatchSupplierReturn, draftReturnFromRecall,
  draftSupplierReturns, expiryRange, expiryReport, getSupplierReturn, listStandaloneCredits, listSupplierReturns, planSupplierReturns,
  recordStandaloneCredit, recordVendorCredit, returnVerdict, returnWindowDays, returnableUntil, supplierKindOf, updateSupplierReturn,
  // #1063 — the pharmacy's weekly expiry action list: its read and the run's one-draft-per-supplier writer.
  expiryCandidates, topUpAgentReturns,
} from "./supplier-returns";
export type { AgentReturnLine, AgentReturnsResult, DraftReturnsResult, ExpiryCandidate } from "./supplier-returns";
export type {
  CreditInput, DestroyCandidate, ExpiryPreset, ExpiryReport, ExpiryReportRow, ExpirySupplierRow, ReturnFilter, ReturnInput,
  ReturnLineInput, ReturnLineReason, ReturnLineView, ReturnPlan, ReturnPlanGroup, ReturnPlanLine, ReturnSource, ReturnStatus,
  ReturnSummary, ReturnVerdict, ReturnView, StandaloneCreditInput, StandaloneCreditKind, StandaloneCreditView, SupplierKind,
} from "./supplier-returns";
export {
  WRITE_OFF_REASONS, getWriteOff, listWriteOffs, postWriteOff, raiseWriteOff, settleWriteOffs, writeOffsAwaitingApproval, writeOffsReadyToPost,
} from "./write-offs";
export type { DisposalInput, WriteOffLineInput, WriteOffLineView, WriteOffReason, WriteOffStatus, WriteOffSummary, WriteOffView } from "./write-offs";
export { RECALL_SOURCES, closeRecall, getRecall, listRecalls, raiseRecall, recallableBatches } from "./recalls";
export type { RecallSource, RecallStatus, RecallSummary, RecallView } from "./recalls";

// ── PHARMACY PARITY P5 — the office's reports: purchases, valuation, non-moving, the GSTR-2B books, a document by number ──
export {
  BOOKED_BILL_STATUSES, NON_MOVING_PRESETS, batchesByIds, billsForReconciliation, findDocumentByNo, grnReceivedTotals, nonMovingStock, purchaseAdjustmentsBetween,
  purchaseRegister, splitLikeDebitNote, stockValuationAt, supplierPaymentsBetween, vendorDiscountReport,
} from "./reports";
export type {
  BatchFacts, MaterialsDocKind, MaterialsDocRef, NonMovingReport, NonMovingRow, NonMovingSuggestion, PurchaseAdjustment, PurchaseRegister,
  PurchaseRegisterLine, PurchaseRegisterRow, ReconBill, StockValuation, SupplierPaymentRead, ValuationGroup, ValuationRow, VendorDiscountReport,
  VendorDiscountRow,
} from "./reports";

// ── PHARMACY GAP CLOSURE C — daily stock (opening, in, out, closing), the loss-booking register, the item catalogue ──
export { LOSS_ADJUSTMENT_REASONS, STOCK_IN_KINDS, STOCK_OUT_KINDS, itemCatalogue, lossBookings, stockMovementSummary, storeReceipts } from "./stock-reports";
export type { CatalogueItem, LossBooking, StockInKind, StockMovementRow, StockMovementSummary, StockOutKind, StoreReceiptRow } from "./stock-reports";

// ── PHARMACY P6 — the controlled-drug cabinet: two keys at the ledger, its register, its balance and its daily check ──
export { CONTROLLED_ATTRIBUTE, isControlledStore, setStoreControlled } from "./controlled";
export type { Custody } from "./controlled";
export {
  controlledAdjustmentsToBook, controlledBalance, controlledCheckSheet, controlledChecksOn, controlledRegisterRows, openControlledDiscrepancies,
  recordControlledCheck,
} from "./controlled-check";
export type {
  ControlledBalance, ControlledBalanceRow, ControlledCheckResult, ControlledCheckSummary, ControlledRegister, ControlledRegisterRow,
  ControlledSheetLine,
} from "./controlled-check";

// ── PHARMACY P6 (hygiene) — item merge: the stock and the open work move to the survivor, the history stays ──
export { assertNotMerged, batchLineage, survivorsOf, withMergedAliases } from "./items";
// ── #1069 — catalogue hygiene: a new drug waits for a second look ──
export { ITEM_APPROVAL_SOURCES, decideItemApproval, refusePendingItems, regulationsInForce } from "./items";
export type { ItemApprovalSource } from "./items";
export { itemFactsThroughMerge } from "./reports";
export {
  executeItemMerge, findDuplicateItems, getItemMerge, itemMergePreview, listItemMerges, raiseItemMerge, settleItemMerges,
  similarNames,
} from "./item-merge";
export type {
  DuplicateSuggestion, DuplicateWhy, ItemMergeHooks, ItemMergeStatus, ItemMergeSummary, ItemMergeView, MergeItemSide, MergePreview,
  MergeRefusal, MergeRule, MergeStockLine, MergeTally,
} from "./item-merge";
// STORES S1 (#1111) — additive: the opening balance of a store (one `OPEN-<code>` batch per line, one
// `adjust` row, no cost centre), read and written by `modules/stores`.
export { OPENING_BALANCE_REF_TYPE, hasOpeningBalance, postOpeningBalances } from "./opening-balances";
export type { OpeningLine } from "./opening-balances";
