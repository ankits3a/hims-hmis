/**
 * MEDICAL CAMPS v1 (#1156, decision 0103) — the module's declared interface. A leaf: nothing imports it.
 */
export { campsManifest } from "./manifest";
export { CampsModule } from "./camps.module";
export { CAMPS_EVENTS } from "./events";
export { CampError } from "./errors";
export type { CampErrorCode } from "./errors";
export { createCamp, getCamp, listCamps } from "./camps";
export type { CampDetail, CampRow, CreateCampInput } from "./camps";
export { householdOf, registerAtCamp } from "./registration";
export type { CampRegistrationRow, HouseholdMember, RegisterAtCampInput, RegisterAtCampResult } from "./registration";
export { FLAG_WORDS, HIGH_RISK_FLAGS, bmiOf, recordScreening, riskFlags } from "./screening";
export type { CampScreeningRow, ScreeningInput } from "./screening";
export { recordCampConsult } from "./consult";
export type { CampConsultInput, CampConsultRow, CampMedicine } from "./consult";
export { issueCampPass } from "./pass";
export type { IssueCampPassInput } from "./pass";
export { renderCampCard } from "./card";
export type { CardPaper } from "./card";
export { campCallList } from "./call-list";
export type { CallListRow } from "./call-list";
export { campRoster } from "./reads";
export type { CampRosterRow } from "./reads";
// Part 2 (#1156): camp stock (D5), messages (D7, D3), the call log and rebook (D9), the report (D10).
export { campDispensesOf, campStockInTransit, campStockOnHand, stockItemsAt, campStockReconciliation, dispenseCampMedicines, issueCampStock, receiveCampStock, returnCampStock } from "./stock";
export type { CampDispenseRow, ReconciliationLine, StockLine } from "./stock";
export { CAMP_REF_TYPE, queueCampMessages, stopCampMessages, stopCampMessagesForPatients } from "./messages";
export { logCampCall, rebookCampVisit } from "./call-list";
export type { CallReason, LogCallInput } from "./call-list";
export { addCampCost, campReport } from "./report";
export type { CampReport } from "./report";
