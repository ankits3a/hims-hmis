export { rosterManifest } from "./manifest";
export { RosterModule } from "./roster.module";
export { ROSTER_ERROR_CODES, ROSTER_ERROR_SENTENCES, RosterError, rosterHttpStatus } from "./errors";
export type { RosterErrorCode } from "./errors";
export {
  ROSTER_ACTS, ROSTER_ACTOR_KINDS, ROSTER_MANAGE, ROSTER_PERMISSIONS, ROSTER_PUBLISH, ROSTER_READ,
  ROSTER_VIAS, rosterActMatrix, rosterActPolicy,
} from "./policy";
export type { RosterAct, RosterActorKind, RosterPermission, RosterVia } from "./policy";
export { requireRosterAct } from "./access";
export type { RosterScope } from "./access";
export {
  ORG_DEPARTMENTS, ROSTER_POSITIONS, listOrgDepartments, listRosterPositions, orgDepartmentByCode,
  rosterMasterCounts, seedOrgDepartments, seedRosterPositions,
} from "./masters";
export type {
  OrgDepartmentRow, OrgDepartmentSeed, RosterPositionRow, RosterPositionSeed, SeedCount,
} from "./masters";
export {
  ROSTER_EVENTS, rosterAmendmentApplied, rosterDutyChanged, rosterPeriodDrafted,
  rosterPeriodPublished, rosterPeriodSuperseded,
} from "./events";
export {
  MAX_PRESENCE_HOURS, amend, asKnownAt, assign, contentHash, draftPeriod, effectiveDrift,
  livePeriodCount, periodWithAssignments,
  periodsTouching, presenceClashes, publishPeriod, publishPeriods, unassign,
} from "./periods";
export type {
  AmendInput, AssignInput, DraftPeriodInput, PresenceClash, PublishRequest, PublishResult,
  RosterAmendmentRow, RosterAssignmentRow, RosterPeriodRow, RosterScopeRef,
} from "./periods";
export {
  COMBINED_ICU_BEDS, SURPLUS_REASON, UNIT_COUNT, UNIT_ESTABLISHMENT, closeTeam, retireSurplusUnits, confirmTeam, countingUnits, createTeam, listTeams, nightPoolFor,
  seedUnits, teamByCode, teamMembers, unconfirmedTeams, unitCountsAt,
} from "./teams";
export type { CreateTeamInput, RosterTeamRow, TeamMember } from "./teams";
export {
  addMembership, endMembership, endPlacesOfLeaver, importMemberships, membershipsOf, parentTeamOf,
} from "./memberships";
export type {
  AddMembershipInput, ImportProblem, MembershipImportRow, RosterMembershipRow,
} from "./memberships";
export { endOfficiating, officiatingAt, recordOfficiating } from "./officiating";
export type { OfficiatingInput, RosterOfficiatingRow } from "./officiating";
export { AUTHORITY_PERMISSION, delegationsInForce, recordDelegation } from "./delegations";
export type { DelegationInput, RosterDelegationRow } from "./delegations";
export {
  CRMI_LEAVE_DAYS, CRMI_TABLE, CRMI_TOTAL_WEEKS, MAX_BLOCK_WEEKS, crmiBlocks, crmiWeeksTotal,
  extensionPostings, internYear, splitBlock,
} from "./interns";
export type { CrmiBlock, InternAbsence, InternPosting, InternYearInput } from "./interns";
export {
  absentUserIds, approveAbsence, attendanceProjection, cancelAbsence, listAbsences,
  markAebasEntered, recordAbsence, recordAbsenceUnchecked, recordAbsences, redactReason,
  rejectAbsence, requestAbsence,
} from "./absences";
export type {
  AbsenceQuery, AttendanceProjection, RequestAbsenceInput, StaffAbsenceRow,
} from "./absences";
export {
  allCredentialsOf, credentialsOf, expiringCredentials, holdsCredential, recordCredential, recordCredentialForHr,
  verifyCredential, verifyCredentialForHr,
} from "./credentials";
export type { RecordCredentialInput, StaffCredentialRow } from "./credentials";
export { rosterAbsenceApproved, rosterAbsenceCancelled, rosterAbsenceRefused, rosterAbsenceRequested } from "./events";
export {
  LEAVE_REASON_MAX, MAX_LEAVE_DAYS, SELF_LEAVE_KINDS, cancelOwnLeave, checkLeave, decideLeave, fileOwnLeave,
  homeDepartmentOf, homeDepartmentsOf, leaveDeciders, leaveForAlert, leaveToDecide, mayDecideLeave, myLeave,
} from "./leave";
export type { FileLeaveInput, LeaveForAlert, LeaveStatus, LeaveToDecideView, MyLeaveView, SelfLeaveKind } from "./leave";
export {
  LOOK_BACK_DAYS, ROSTER_RESOLVER_FLAG, calloutList, dutiesOf, onDutyNow, resolverEnabled,
  whoIsAt, whoIsOn,
} from "./resolve";
export type {
  CallRung, Duty, OnDutyNow, RosterAnswerSource, WhoIsOnAnswer, WhoIsOnQuery,
} from "./resolve";
export {
  DUTY_MANAGER_POSITION, dutyManagersAt,
  escalationRecipients, escalationTarget, listEscalationTargets, setEscalationTarget,
} from "./escalation";
export type {
  EscalationContext, EscalationRecipients, RosterEscalationTargetRow, SetEscalationTargetInput,
} from "./escalation";
export {
  HORIZON_DAYS, SHORT_OPD_MINUTES, addIstDays, backupUnit, declareHoliday, holidaysBetween,
  departmentsWithTakeGaps, expandCycle, extendWindows, istMidnightUtc, istWeekday,
  departmentsWithoutPublishedCycle, materialiseWindows, publishCycle, publishedCycleCount,
  sweepRosterWindows, takeGaps,
  unitOnTake,
} from "./calendar";
export type {
  CycleEntrySpec, CycleSpec, DeclareHolidayInput, HolidaySpec, OnTakeAnswer, OverlayEntrySpec,
  PlannedWindow, PublishCycleResult, WindowGap,
} from "./calendar";
export { CYCLE_TEMPLATES, cycleTemplate, draftCycle, draftCycleFromTemplate } from "./templates";
export type { CycleTemplate, DraftCycleInput } from "./templates";
export { istDateOfInstant, istMinutesOfInstant } from "./calendar";
// PHASE R (R8) — whether a roster is any good.
export {
  BLOCKING_RULE_KEYS, ROSTER_RULES, ROSTER_RULE_COUNT, rulesInForce, seedRosterRules,
} from "./rules";
export type { EffectiveRule, RosterRuleSeed } from "./rules";
export { blockingFindings, findingKey, templateFeasibility, validate } from "./validator";
export type {
  Feasibility, FeasibilityInput, HypotheticalRoster, RosterFinding, ValidateInput,
} from "./validator";
export {
  PROPOSAL_DAY_OF_MONTH, PROPOSAL_STRATEGIES, PROPOSER_ACTOR, fairnessOf, fairnessSpread,
  proposeMonth, runMonthlyProposals,
} from "./proposer";
export type {
  FairnessCounters, ProposalResult, ProposalStrategy, ProposeMonthInput,
} from "./proposer";
export { hoursCarried, simulate } from "./simulate";
export type { Exclusion, SimulateDelta, SimulateOptions, SimulateResult } from "./simulate";
export {
  acceptFinding, acceptedFindingKeys, asFinding, listFindings, recordFindings,
} from "./findings";
export type { RosterFindingRow } from "./findings";
export {
  declareSkeletonMode, modeDeclarations, skeletonModeOn, withdrawSkeletonMode,
} from "./modes";
export type { DeclareModeInput, RosterModeDeclarationRow } from "./modes";
// 20-U U5a — who is on now: the hospital's unit board.
export { BOARD_HORIZON_MS, boardColumn, onNowBoard } from "./board";
export { staffToday } from "./staff-today";
export type {
  BoardDepartment, BoardHole, BoardHoleKind, BoardPerson, BoardRung, BoardService, BoardUnit, OnNowBoard,
} from "./board";
// 20-U U5b — the unit's month: draft, problems as sentences, publish.
export {
  acceptUnitFinding, draftUnitMonth, editSlot, monthWindow, publishUnitMonth, rosterUnits, unitMonth,
} from "./month";
export type {
  FindingKeyInput, MonthAssignment, MonthFinding, MonthRef, RosterUnitsDepartment, UnitMonth,
} from "./month";
export { proposalSeedFor, proposalStrategyFor } from "./proposer";
// 20-U U5c/U6 — my duties; covers and swaps, asked, answered and approved as an amendment; "this is wrong".
export {
  answerCover, coverOptions, coverRequests, decideCover, myDutyRows, requestCover, withdrawCover,
} from "./swaps";
export type {
  CoverCandidate, CoverDecision, CoverOptions, CoverReason, CoverRefusal, CoverRequestView, DutyRef, MyDuty,
  RequestCoverInput,
} from "./swaps";
export { flagForAlert, myDuties, openFlags, raiseFlag, resolveFlag } from "./my-duties";
export {
  BOARD_PRINT_CATCH_UP_MS, BOARD_PRINT_DESTINATION, BOARD_PRINT_SLOTS_IST, BOARD_PRINT_STALE_MS,
  boardPrintDocument, boardPrinterGranted, boardSlotAtOrBefore, lastBoardPrint, nextBoardSlot,
  printBoardIfDue, registerRosterPrinting, renderBoardPrintJob, renderBoardSheet,
} from "./board-print";
export type { BoardPrintResult, BoardPrintView } from "./board-print";
export type { MyDuties, RaiseFlagInput, RosterFlagView } from "./my-duties";
export {
  rosterCoverAnswered, rosterCoverDecided, rosterCoverRequested, rosterFlagRaised,
} from "./events";
// 20-U I1 / I5 / I23 — holidays and skeleton cover declared; the board as it stood.
export { DECLARATIONS_DAYS, declarationsView, declareHolidayAct, declareModeAct, withdrawModeAct } from "./declarations";
export type { DeclarationsView, DeclaredHoliday, DeclaredMode } from "./declarations";
export { boardAsItStood } from "./as-it-stood";
export { windowAsKnownAt } from "./calendar";
export type { AsItStoodBoard, AsItStoodChange, ChangedSlot } from "./as-it-stood";
export { publishedAsKnownAt } from "./periods";
export { rosterHolidayDeclared, rosterModeDeclared, rosterModeWithdrawn } from "./events";
// 20-U U8 — the duty-evidence report (RU-3): facts per person per day, never a verdict.
export {
  EVIDENCE_MAX_DAYS, EVIDENCE_MAX_PEOPLE, assertEvidenceAsk, dutyEvidence, evidencePeople, evidenceRef,
  registerTheatreEvidenceSource,
} from "./evidence";
export type {
  TheatreEvidenceRow, TheatreEvidenceSource, DutyEvidence, EvidenceDay, EvidenceDuty, EvidencePerson, EvidencePickerDepartment, EvidenceTheatre,
} from "./evidence";
export {
  printDutyEvidence, recordLines, registerRosterEvidencePrinting, renderDutyEvidence, renderEvidenceHtml, rosteredText,
} from "./evidence-print";
// 20-U U8b — the AEBAS to-do list for the college's nodal officer. HMIS never talks to AEBAS.
export {
  AEBAS_ABSENCE_KINDS, AEBAS_MISSED_DAYS, aebasCensus, aebasTodo, markHolidayAebasEntered,
} from "./aebas";
export type { AebasItem, AebasItemState, AebasTodo } from "./aebas";
// 20-U U7 — OPD reads the unit calendar, read-only: which unit (and doctors) hold a clinic's OPD on a day.
export { opdSittingAt, opdUnitsOn, shortUnitName } from "./opd-units";
// 2026-10-04 (owner) — the unit beside a doctor's name on the OPD screens.
export { doctorUnitsOn, prescriberPrint, unitHeadsWithoutRegn } from "./doctor-units";
export type { DoctorUnit, PrescriberPrint } from "./doctor-units";
export type { OpdDepartmentUnits, OpdSitting, OpdUnit, OpdUnitDoctor } from "./opd-units";
// 20-U U9 — the copilot's roster tools (who is on, the unit on take, my duties, a cover DRAFT).
export { DUTY_LOOKAHEAD_DAYS, departmentOf, rosterCopilotTools, whenOf } from "./copilot-tools";
export type { AskedWhen, RosterToolOptions } from "./copilot-tools";

// MOBILE §3i (owner 2026-10-07) — what the bell says about a person's own duties, and the reminder sweep.
export {
  ROSTER_DUTY_REF_TYPE, ROSTER_DUTY_REMINDER_KIND, amendmentIsOfCover, coverForAlert, dueDutyReminders,
  dutyWindowLabel, dutyWindowsForAlert, longReminderAt, sweepDutyReminders, wantsLongReminder,
} from "./staff-notices";
export type { CoverForAlert, DutyReminder } from "./staff-notices";
