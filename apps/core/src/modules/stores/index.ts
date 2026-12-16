/**
 * STORES S1 (#1111, decision 0099) — the non-drug Stores module's public surface. A leaf over `materials`:
 * other modules reach Stores only through this file (lint-enforced), and Stores reaches materials only
 * through `materials/index.ts`.
 */
export { storesManifest } from "./manifest";
export { StoresError, STORES_ERROR_CODES, storesHttpStatus } from "./errors";
export type { StoresErrorCode } from "./errors";
export { STORES_ACTS, STORES_ACT_EVENT, STORES_EVENTS, storesActRecorded } from "./events";
export type { StoresAct } from "./events";
export { STORES_AUDIT_READ, STORES_GATEPASS_RAISE, STORES_GATEPASS_SCAN, STORES_INDENTS_APPROVE, STORES_MASTERS, STORES_NIGHTSTORE_ISSUE, STORES_SHELF_READ, STORES_SHELF_WORK } from "./access";
export {
  CENTRAL_STORE_CODE, NIGHT_STORE_CODE, STORES_TOP_CATEGORIES, createCategory, importStoresItems, listCategories, listNewItemRequests,
  listStoresItems, registerStoresItem, requestNewItem, resolveNewItemRequest, searchStoresItems, seedStoresMasters, updateStoresItem,
} from "./items";
export { createShelf, createStoresStore, listShelves, listStoresStores, openShelf, openStore, setShelfPar } from "./shelves";
export {
  EXPENSED_REF, REVERSAL_REF, SHELF_CHECK_REF, SHELF_USE_REF, receiveAtShelf, recordShelfCheck, recordShelfUse, reverseShelfUse,
  saveReorderDraft, shelfReorderDraft,
} from "./use";
export { departmentChargeOn, floorShelfUseByMonth, myShelves, overBookCards, shelfView, storesPickers } from "./reads";
export { STORES_ITEM_CLASSES, TICKET_CHANNELS, TICKET_PRIORITIES, TRACK_MODES } from "./types";
export type * from "./types";
export { StoresModule } from "./stores.module";
export {
  CLAIM_IDLE_MS, EMERGENCY_REVIEW_MS, approveTicket, claimPicking, declineTicket, getTicket, issueTicket, overdueEmergencyReviews, raiseTicket,
  reRaiseTicket, reviewEmergency, ticketsToApprove, ticketsToPick, ticketsToReceive, withinServiceHours,
} from "./tickets";
export { ticketTimeline } from "./timeline";
export { storesAuditPack } from "./audit-pack";
export { STORES_DESK_PROVIDERS, storesApproveDesk, storesPickDesk, storesReceiveDesk, storesStuckDesk, storesTakeBackDesk } from "./desk";
export {
  LATE_SCAN_MS, STORES_CARRY, acceptReturn, confirmLateScan, deliverTicket, handOver, lateScansToConfirm, myCustody, postTransitLoss, raiseReturn,
  receiveReturn, resolveShort, returnUndelivered, returnsToReceive, scanClock, takeCustody, takeOverCustody, custodyLookup, ticketsComingBack,
} from "./custody";
export { ISSUE_VOUCHER_DOCUMENT, addToOpenTicket, openTicketFor, reAskShort, shelfTickets, whoToAsk } from "./tickets";
export { registerStoresPrinting, renderIssueVoucher } from "./voucher";
// S2c (#1119) — gate passes: raise, the guard's lookup and scan, close, the overdue list and its notice, the print.
export {
  GATE_PASS_DOCUMENT, closeGatePass, gatePassForm, gatePassLookup, gatePassSources, getGatePass, listGatePasses, notifyOverdueGatePasses,
  overdueGatePasses, raiseGatePass, scanGatePass,
} from "./gate-pass";
export { renderGatePass } from "./gate-pass-print";
// S3 (#1113): the control tower, the owner's one line, the Stuck Now card, the chaser, the concierge.
export { CLOCKS, RED_CARD_LIMIT, STORES_SPEND_READ, STORES_TOWER_READ, boardCards, departmentSpendByMonth, towerSummary, towerView } from "./tower";
export { APPROVAL_NUDGE_MIN, CHASER_WORDS, runStoresChaser } from "./chaser";
export { storesCopilotIntents } from "./copilot-intents";
export { indentNoOf, storesCopilotReadTools } from "./copilot-tools";
export { reorderTool } from "./copilot-acts";
// S4a (#1114): the asset passport — tag rule and decisions, units and events, passport, transfer, found here, repairs,
// device link, reminders, verification, the opening sweep, the additions export.
export { TAG_THRESHOLD_PAISE, categoryRules, tagDecisionFor, taggedBatchIds } from "./asset-rules";
export {
  ASSET_LABEL_DOCUMENT, ASSET_WORDS, STORES_ASSETS_EXPORT, STORES_ASSETS_MANAGE, STORES_ASSETS_READ, acceptUnitTransfer, addAssetDetails, assetPassport,
  assetRegister, closeRepair, fillUnitCost, grnLineTagging, linkDevice, myAssets, openRepair, openUnit, proposeUnitTransfer, reportFault, reportFoundHere,
  addRegulatorPaper, retag, returnToUse, setItemRegulation, tagUnits, unitsToAccept, voidTag, withdrawUnit,
} from "./assets";
export { assetAdditions, assetLedgerCheck, assetsCostUnknown, assetsDue, equipmentReceivedByMonth, runAssetReminders } from "./asset-reads";
export { closeVerification, roundView, scanVerification, startVerification, verificationRounds } from "./verification";
export { renderAssetLabel } from "./asset-label";
// S4b (#1114): condemnation, loss, disposal.
export {
  CONDEMN_OWNER_LINE_PAISE, STORES_ASSETS_CONDEMN, assetRemovals, condemnationsToSign, disposeUnit, getCondemnation, listCondemnations, markFound,
  objectCondemnation, proposeCondemnation, runLossProposals, settleCondemnations, signCondemnation, writeOffLoss,
} from "./condemnation";
// S5a (#1115): the front of the buying desk — purchase requests, bands and the split check, budgets, delegation and
// bulk approval, non-drug GRN QC, supplier KYC levels.
export {
  PR_WORDS, approvePurchaseRequest, bulkApprovePurchaseRequests, cancelPurchaseRequest, declinePurchaseRequest, getPurchaseRequest,
  myPurchaseRequests, purchaseRequestsToApprove, raisePurchaseRequest, setPurchaseRequestBand,
} from "./purchase-requests";
export type { PurchaseRequestLineInput, RaisePurchaseRequestInput } from "./purchase-requests";
export { BAND_A_MAX_PAISE, BAND_B_MAX_PAISE, bandFor } from "./bands";
export { BUDGET_WORDS, budgetView, departmentBudget, setDepartmentBudget, sweepBudgetWarnings } from "./budgets";
export { DELEGATION_MAX_DAYS, delegateApprovals, myDelegations } from "./delegations";
export { postStoresGrn, signStoresQc, storesGrnsForQc } from "./grn-qc";
export { approveSupplierCategory, setSupplierFields, storesSuppliers, supplierKyc } from "./suppliers";
export { STORES_BUDGET_MANAGE, STORES_BUYING_MANAGE, STORES_GRN_QC, STORES_PURCHASE_REQUEST } from "./access";
// S5b (#1115): the buying desk by hand — Buy now, the buyer's groups, RFQs, quotes, the comparative, awards and the
// committee, PO from award (one sheet, two stamps), bulk, the delivery ticket from a request.
export { STORES_AWARD_SIGN } from "./access";
export { buyGroups, buyNow, getBuyGroup, groupRequests, groupableRequests, moveGroupLine } from "./buy-groups";
export { RFQ_DOCUMENT, closeRfq, createRfq, getRfq, inviteSuppliers, listRfqs, moveReplyBy, sendRfq } from "./rfq";
export { admitLateQuote, enterQuote, getQuote, markTechnical, openQuote } from "./quotes";
export { comparativeStatement } from "./comparative";
export {
  AWARD_WORDS, PAY_AFTER_GRN, approveAward, approveAwardAndPo, approvePoFromSheet, bulkApprove, committeeSeats, getAward, listAwards, makePoFromAward,
  makePoFromGroup, objectAward, poSheet, proposeAward, sendStoresPo, setCommitteeSeat, signAward, submitStoresPo,
} from "./awards";
export { purchaseDeliveries } from "./purchase-delivery";
export { renderRfq } from "./rfq-print";
export { buyingDesk } from "./buying-desk";
// S5c (#1115): the buyer agent (night grouping, central shortfall, RFQ and PO drafts, quotes read from PDFs), the supplier
// scorecard, single-source and emergency purchases, equipment advances, the owner's over-budget list, the two Now cards.
export {
  AGENT_TOOLS, BUYER_AGENT, PROPOSAL_CAP_PER_DEPARTMENT, agentProposals, confirmGroupingProposal, confirmPoDraft, confirmRfqDraft, dismissProposal, draftPo,
  draftRfq, getProposal, raiseCentralShortfall, runBuyerNight,
} from "./buyer-agent";
export type { BuyerNightRun } from "./buyer-agent";
export { QUOTE_READ_INTENT, confirmQuoteLine, readQuotePdf, readByRules } from "./quote-reader";
export type { QuoteReadDeps } from "./quote-reader";
export { pdfPages } from "./pdf-text";
export { quarterBounds, quarterOf, supplierScorecard } from "./scorecard";
export { EMERGENCY_CONFIRM_MS, EXCEPTION_WORDS, advanceBuyException, getBuyException, listBuyExceptions, refuseBuyException, requestBuyException } from "./buy-exceptions";
export { ADVANCE_MAX_BPS, ADVANCE_WORDS, advancesToDecide, decidePoAdvance, payTermsOf, requestPoAdvance } from "./advances";
export { OVER_BUDGET_WORDS, overBudgetList, sendOwnerOverBudgetList } from "./budgets";
export { storesAwardSignDesk, storesPurchaseApproveDesk } from "./desk";
// S6a (#1116): the paying desk — service entry sheets and the bill from one, payment holds and their release, the
// switches (off at merge) and their dry run, payables by item group and department, the desk's reads. Importing these
// registers the service-entry reader and the payment-hold hooks with materials.
export { STORES_HOLDS_RELEASE, STORES_SES_CONFIRM } from "./access";
export { billDraftFromSes, confirmServiceEntry, getServiceEntry, myServiceDepartments, previousMonth, readServiceEntry, servicesToConfirm, unbilledServiceEntries } from "./service-entries";
export type { ServiceEntryInput, SesBillDraft } from "./service-entries";
export { HOLD_RELEASE_LIMIT_PAISE, HOLD_WORDS, heldBillIds, holdsDryRun, holdsForBill, holdsToClear, keepHold, openHoldKinds, recheckBillHolds, releaseHold } from "./holds";
export { PAYING_DEFAULTS, payingSettings, setPayingSettings } from "./paying-settings";
export { decideRunFromPhone, payablesByGroup, payingDesk, runToAuthorise, submitRunFromDesk } from "./paying-reads";
export { bookDraft, bookFromDesk } from "./paying-book";
// S6b (#1116): tax on the bill (GST credit marks, reverse charge, TDS from a CA-signed table, the IRN hold), the MSME
// clock of the Act behind its switch, the Tally split. Importing these registers the tax and MSME hooks and the
// purchase split with materials; with every switch off and no signed table, pharmacy is as before.
export { STORES_TAX_MANAGE } from "./access";
export {
  addTdsCertificate, billTaxProposal, gstNotCreditedOn, natureOf, proposeCredit, saveTaxTable, setBillTds, signTaxTable, signedTaxTable, taxTables, tdsDryRun, tdsFor,
} from "./tax-on-bill";
export { MSME_ACT_DAYS, MSME_ACT_MAX_DAYS, actDueDate, closeMsmeObjection, msmeDryRun, onTheClock, recordMsmeObjection } from "./msme";
export { setStoresTallyLedgers, storesTallyLedgerNames } from "./tally-split";
export type { PayingSwitches } from "./paying-settings";
// S6c (#1116): the auditor agent (T1: it flags, a person decides) and its review, the reversing service entry, the
// half-yearly MSME dues report, the "Service to confirm" and "MSME bill due soon" notices, the desk's tax screens' reads.
export {
  AUDITOR_AGENT, AUDITOR_TOOL, AUDIT_FLAGS_PER_NIGHT, AUDIT_FLAG_WORDS, auditFlags, flagsToReview, ownerMonthlyList, reviewFlag, runAuditorNight, runAuditorNightIfDue,
} from "./auditor-agent";
export type { AuditorNightRun } from "./auditor-agent";
export { reverseServiceEntry, serviceEntriesAt } from "./service-entries";
export { MSME_REPORT_DAYS, msmeDuesReport, msmeHalfBounds, msmeHalfOf, msmeObjections } from "./msme";
export { MSME_DUE_SOON_DAYS, MSME_DUE_WORDS, SERVICE_WORDS, msmeBillsDueSoon, sendMsmeDueSoon, sendServiceToConfirm, servicesDue } from "./paying-notices";
export { gstNotCreditedBetween, payingSuppliers, tdsCertificates } from "./tax-on-bill";
export { storesFlagsDesk, storesMsmeDueDesk, storesServicesDesk } from "./desk";
// S7 (#1117): the stock planner — forecasts, warnings (also at every shelf use and receipt), one top-up proposal per
// department, central `planner` requests, quarterly par suggestions only a person accepts, the score and the T3 switch.
export { PLANNER_AGENT, PROPOSAL_CAP, STORES_PLANNER_MANAGE, recheckShelfItem } from "./planner-core";
export {
  BUDGET_DRAFT_WORDS, NOT_NOW_REASONS, PLANNER_TOOLS, approvePlannerT3, departmentPlannerScore, myTopUps, notNowTopUp, plannerForecast, plannerMonthlyLine,
  plannerSettingsView, plannerTrail, returnSlowStock, sendTopUp, setPlannerSettings, topUpProposal,
} from "./planner";
export { NO_WARNING_WINDOW_MS, plannerMonthly, plannerScore, stockOutsWithoutWarning } from "./planner-score";
export { acceptParSuggestion, keepParSuggestion, parSuggestions, suggestPars } from "./par-suggestions";
export { planCentral } from "./planner-central";
export { plannerNightOf, runPlannerNight, runPlannerNightIfDue } from "./planner-night";
export type { PlannerNightRun } from "./planner-night";
export { storesTopUpDesk } from "./desk";
// #1164 (decision 0106): add items, and a store's opening count, in bulk from photos or any sheet. The agent reads and
// matches; a person confirms (Save, through `importStoresItems`); a second person signs the quantities.
export {
  BULK_MAX_LINES, BULK_MAX_PAGES, BULK_READ_INTENT, addBulkPage, addBulkSheet, bulkPageImage, bulkSetup, declineBulkOpening, discardBulkBatch,
  getBulkBatch, listBulkBatches, matchBulkNames, readBulkPages, saveBulkBatch, signBulkOpening, startBulkBatch,
} from "./bulk";
export type { BulkDeps, BulkSaveLine } from "./bulk";
// #1164: the caller-neutral document reader and line matcher (files + context in, matched lines out; writes nothing).
// The bulk-add batch uses it; the GRN's "fill from the supplier's bill or sheet" is the next caller.
export {
  DOC_PAGE_PROMPT, DOC_PAGE_SCHEMA, DOC_READ_DEFAULT_CAP_INR, assertDocumentReadRoom, docPageCeilingMicroInr, docReadState, matchDocumentLines,
  billDateOf, matchDocumentNames, mergeDocHeaders, normalUnit, parseDocumentPage, readDocumentPages, readDocuments, sheetGridToDocLines, sheetLinesToDocLines,
} from "./doc-reader";
export type {
  DocHeader, DocLine, DocMatchContext, DocPage, DocPageFailure, DocPageResult, DocReadContext, DocReadDeps, DocSheetLineInput,
} from "./doc-reader";
// #1154 (spec items 3 and 4, slice R2): Today (one work list composed from the tower, the planner's levels, the POs,
// the counts and the holds) and Stock (every Stores item: central store, departments, on the way — D3, from the ledger).
export { ARRIVING_WITHIN_DAYS, storesToday } from "./today";
export { EXPIRING_DAYS, NOT_MOVED_DAYS, STOCK_READ, USE_WINDOW_DAYS, centralStoreStock, stockItem, stockList } from "./stock";
// #1154 (R3): Requests (the board's own read, the slip from the browser), Receive goods and Counts for Stores places only.
export { goodsInView, goodsItems, receiveGoods, startStoresCount, storesCounts, storesPlacesFor } from "./goods-in";
export type { GoodsInInput, StoresPlaceUse } from "./goods-in";
// #1166 (decision 0110): Receive goods filled from the bill's photo or sheet; the same reading drafts the bill at post.
export {
  BILL_READ_INTENT, BILL_READ_MAX_PAGES, addBillPage, addBillSheet, billPageImage, billReadSetup, draftBillFromRead, getBillRead, readBillPages,
  startBillRead,
} from "./bill-read";
export type { BillReadDeps } from "./bill-read";
export { issueSlip, requestBoard } from "./request-board";
