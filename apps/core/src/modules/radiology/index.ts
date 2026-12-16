/**
 * PLAN 18a T2 — the radiology module's public surface.
 *
 * Every later task in this phase widens this file and no earlier one does, which is the shape
 * `modules/ot/index.ts` uses: T3 adds the placement function and the consumer constant, T4 the
 * scheduler and the definitions, T5 the gates, T7 acquisition, T8 the readers and the reports.
 *
 * **The kernel never imports this.** `collectOrderKinds` and `collectResourceKinds` read the
 * MANIFEST off `ALL_MANIFESTS`; the seam is a declaration, not an import, which is the property
 * phase 0 §6.1 sells and the reason claiming an order kind edits no kernel file.
 */
export { radiologyManifest } from "./manifest";
export { RadiologyError, RADIOLOGY_ERROR_CODES, radiologyHttpStatus } from "./errors";
export type { RadiologyErrorCode } from "./errors";
export {
  RADIOLOGY_RESOURCE_KINDS, SCHEDULABLE_DEVICE_STATUSES, DEVICE_MODALITY_ATTRIBUTE,
  DEVICE_PORTABLE_ATTRIBUTE, IMAGING_MODALITIES, BEDSIDE_LOCATION_MAX_LENGTH,
} from "./kinds";
export type { ImagingModality } from "./kinds";
export {
  IMAGING_STUDY_DEF_KEY, IMAGING_GATE_DEF_KEY, RADIOLOGY_WORKFLOW_DEFINITIONS,
  imagingStudyDefinition, imagingGateDefinition,
} from "./workflow-def";
export {
  IMAGING_DEFINITION_PUBLISH_APPROVAL_TYPE, IMAGING_GATE_OVERRIDE_APPROVAL_TYPE, IMAGING_RELEASE_UNPAID_APPROVAL_TYPE, RADIOLOGY_APPROVAL_TYPES,
  registerRadiologyApprovalTypes,
} from "./approval-types";
export {
  RADIOLOGY_ORDER_PLACED_CONSUMER, handleOrderPlaced, orderPlacedConsumer,
} from "./consumers";
export type { CreatedStudy, OrderPlacedPayload } from "./consumers";
/** 18-S RS9b T2 — the "report ready" message for a bill paid after release. */
export {
  RADIOLOGY_READY_ON_PAYMENT_CONSUMER, READY_ON_PAYMENT_EVENTS, handleSettlementEvent, readyOnPaymentConsumer,
} from "./ready-on-payment";
/** 18-S RS9b T1 — the patient's copy held for dues; the owner's unpaid release. */
export { assertPatientCopyReleasable, patientCopyHold, requestUnpaidRelease } from "./held";
export type { HoldRelease, PatientCopyHold } from "./held";
export {
  COMPLETED_VISIT_GRACE_DAYS, DUPLICATE_WINDOW_HOURS, addImagingViews, placeImagingOrder,
} from "./place";
export type {
  ExternalReferrerInput, PlaceImagingItemInput, PlaceImagingOrderInput, PlaceImagingOrderResult,
} from "./place";
/** 18-S RS2 — the ordering door's read (the consult and the imaging desk). */
export { ADVISORY_DUPLICATE_DAYS, imagingDoorFor } from "./advised";
export type {
  AdvisedImagingLine, ImagingBookEntry, ImagingDoorView, ImagingOrderable, ImagingRecentItem, ImagingStudyForecast, ImagingVisitOrder,
} from "./advised";
/** #1084 (IM6b) — the readiness forecast at booking, the protocol the indication suggests. */
export { BLOCKING_FORECAST_KINDS, READINESS_ALERT_KIND, readinessForecast } from "./readiness-forecast";
export type { ReadinessForecast } from "./readiness-forecast";
export { protocolsFor, suggestProtocol } from "./definitions";
export type { ImagingProtocol, ProtocolSuggestion } from "./definitions";
export {
  IMAGING_DEFINITION_KINDS, VIEWER_URL_PLACEHOLDERS, activateSeededDefinition, activeDefinition, activeDefinitionRow, draftDefinition,
  parseDefinitionBody, publishDefinition, requestDefinitionPublish,
} from "./definitions";
export type {
  CriticalCategoriesBody, ImagingDefinitionRow, PacsSettingsBody, PregnancyPolicyBody, StudyType, StudyTypesBody,
} from "./definitions";
export {
  STUDY_TYPE_SEEDS, activeStudyTypes, requireStudyType, studyTypeByService, studyTypeFor,
} from "./study-types";
export type { StudyTypeSeed } from "./study-types";
export {
  PROPOSAL_HORIZON_DAYS, SLOT_STEP_MINUTES,
  autoSlotWalkIn, cancelStudy, deviceDiary, markNoShow, proposeFreeSlot, rescheduleStudy, scheduleStudy,
} from "./schedule";
export type { ScheduleInput, ScheduleResult, SlotProposal } from "./schedule";
// #1078 (IM2) — the imaging desk's server acts: arrival, collect, walk-in now, the slot proposal, today's visits.
export { DESK_COLLECT_ROUTE, arriveAtDesk, collectAtDesk, deskVisitsToday, proposeSlot, walkInNow } from "./desk";
export type { DeskArrival, DeskCollectInput, DeskCollectResult, DeskTender, DeskVisit, DeskWalkIn } from "./desk";
// #1079 (IM2b) — the outside referral with no visit today: the imaging walk-in visit and its order, one act.
export { DESK_WALK_IN_ROUTE, deskWalkInView, placeWalkInOrder } from "./desk";
export type { DeskWalkInOrderInput, DeskWalkInOrderResult, DeskWalkInView } from "./desk";
export {
  PCPNDT_AGE_MAX_YEARS, PCPNDT_AGE_MIN_YEARS, ageInYearsOn, pcpndtApplicability,
} from "./applicability";
export { checkIn, deriveGateSet } from "./checkin";
export type { CheckInResult, DerivedGateSet } from "./checkin";
export {
  CONTRAST_ALLERGEN_TERMS, DEFAULT_PREGNANCY_POLICY, IMAGING_TERMINAL_GATE_STATES,
  LMP_REASSURING_DAYS, NEVER_OVERRIDABLE_KINDS, NEVER_WAIVABLE_KINDS,
  RENAL_CREATININE_CEILING_UMOL_L, RENAL_VALIDITY_DAYS_ADMITTED, RENAL_VALIDITY_DAYS_CKD,
  RENAL_VALIDITY_DAYS_OPD, WAIVABLE_KINDS, evaluateReadiness, gateState, isContrastAllergen,
  openStudyGate, overrideGate, pregnancyPolicy, readiness, requireStudyGate, satisfyGate,
  studyGates, studyState, waiveGate,
} from "./gates";
export type { GateRow, StudyGate, StudyRow } from "./gates";
// ── 18-S RS5 — eGFR in the kidney gate, the prep bay's reads, the override request ──
export {
  CREATININE_UMOL_PER_MG_DL, EGFR_HOLD_BELOW, EGFR_HYDRATE_BELOW, EGFR_METFORMIN_BELOW,
  IV_HYDRATION_INSTRUCTION, METFORMIN_NOTE, assessEgfr, ckdEpi2021, renalBand,
} from "./egfr";
export type { EgfrAssessment, RenalBand } from "./egfr";
export { ROOM_GATE_KINDS, isRoomGate, prepBayList, prepStudyView } from "./prep-bay";
export type { PrepBayRow, PrepGate, PrepStudyView } from "./prep-bay";
export { applyGrantedGateOverride, decideGateOverride, gateOverrideRequests, requestGateOverride } from "./override-requests";
export type { GateOverrideDecision, GateOverrideRequest } from "./override-requests";
export {
  LATE_ENTRY_MINUTES, abortAcquisition, recordAcquired, resolveStudyInstanceUid, startAcquisition,
} from "./acquisition";
export type { RecordAcquiredInput, StartAcquisitionResult } from "./acquisition";
export {
  CONTRAST_RECORDABLE_STATUSES, assertContrastPermissible, contrastAdministrationsFor,
  recordContrastAdministration, summariseContrast,
} from "./contrast";
export type { ContrastAdministrationRow, RecordContrastInput } from "./contrast";
export {
  CONTRAST_ALLERGY_SUFFIX, contrastAllergySubstance, contrastReactionHistory, contrastReactionsFor,
  recordContrastReaction,
} from "./reactions";
export type { ContrastReactionRow, RecordContrastReactionInput } from "./reactions";
export { outsideStudyFor, registerOutsideStudy } from "./outside";
export type { OutsideStudyRow, RegisterOutsideStudyInput } from "./outside";
/** 18a-iii T5 — the worker's two chasers. `jobs.ts` imports them through this barrel, as it does the lab's. */
export {
  CHASER_ACTOR, UNREAD_ESCALATE_HOURS, UNREAD_REPORT_HOURS, sweepCriticalChaser, sweepUnreadWatchman,
} from "./chasers";
export type { CriticalChaseResult, UnreadChaseResult, UnreadRung } from "./chasers";
export {
  NO_SHOW_REBOOK_DAYS, authorisationOf, carryNoShowInvoice, encounterPayer, hasBillDecision, imagingFreeAt, linkInvoiceLine,
  openBillDecisions, raiseBillDecision, resolveBillDecision,
} from "./money";
export type { AuthorisationEncounterFacts, AuthorisationStudyFacts } from "./money";
// #1077 — `reports.ts` split by act: authoring (draft, proposal, prelim), the signature (sign, co-sign,
// amend, publish, the patient's notice, the over-read) and the criticals. Every name it exported is here.
export { draftReport, latestSigned, proposeDraft, savePrelim } from "./report-authoring";
// #1081 — the reading room: autosave (the reader's working draft, a version every ten minutes), the
// claim ("Dr X is reading" without a PACS), assignment to a named reader, and the reading pools.
export { AUTOSAVE_VERSION_MINUTES, autosaveDraft } from "./report-authoring";
export { assignReader, claimReading } from "./reading-claim";
export type { ClaimResult } from "./reading-claim";
export { activeReadingPools, readingPoolFor } from "./definitions";
export type { ReadingPool } from "./definitions";
export { SECOND_FACTOR_WINDOW_MINUTES, amendReport, enqueueReportReady, publishReport, signReport } from "./report-signature";
export { acknowledgeCritical, flagCritical } from "./criticals";
export { DRAFT_SOURCE_KINDS, activeDrafter, offlineTemplateDrafter, proposalLockoutHits, proposalNumberHits } from "./drafter";
export type { DraftProposal, DraftSection, DraftSource, DraftSourceKind, DrafterFacts, ReportDrafter } from "./drafter";
export type { ReportContent, ReportRow } from "./report-authoring";
export { REPORT_TEMPLATES, templateFor, templateKeyFor } from "./templates";
export type { ReportTemplate } from "./templates";
// 18-S RS8a — the reading room: the pre-sign pipeline (a later guard joins PRE_SIGN_CHECKS), the
// signer block (ruling 4), the governed templates/signatories books and the reading reads.
export { CRITICAL_TERMS, PRE_SIGN_CHECKS, criticalTermsIn, runPreSignChecks } from "./checks";
export type { PreSignCheck, PreSignContext, PreSignFinding, PreSignLevel } from "./checks";
export { dryRunPreSign } from "./report-signature";
export type { SignChecksRecord } from "./report-signature";
export { signedContentDigest, signerSnapshot } from "./signer";
export type { SignerBlock } from "./signer";
// 18-S RS8b — co-sign (the resident signs, the consultant co-signs) and the critical-call ladder.
export { CONSULTANT_ROLE, RESIDENT_ROLE, cosignReport, signsAsResident } from "./report-signature";
export {
  ACKNOWLEDGED_LOG_HOURS, CRITICAL_RUNG_ROLES, criticalCallBoard, readBackNamesFinding, recordCallAttempt,
} from "./critical-ladder";
export type { CriticalCallView, LadderRungView } from "./critical-ladder";
export type { ResidentSignature } from "./signer";
export { REPORT_SECTION_KEYS, templatesFor } from "./definitions";
export type { GovernedReportTemplate, ReportSignatoriesBody, ReportTemplatesBody } from "./definitions";
export { READING_LIST_VIEWS, TAT_MINUTES, readingContext, readingWorklist, reportPrintView, tatClassOf } from "./reading";
export type { ReadingContext, ReadingListView, ReadingRow, ReadingTemplate, ReportPrintView, TatClass } from "./reading";
export { WORKLIST_VIEWS, reportView, studyView, worklist } from "./read";
// 18-S RS2b — the machine list, the portable round, and `bedsideStudiesFor`: THE IPD SEAM. The ward
// screen the IPD plan builds imports it from here; it has no route of its own until then.
export { imagingDevices } from "./devices";
export type { ImagingDeviceRow } from "./devices";
export { bedsideStudiesFor, portableRound } from "./bedside";
// 18-S RS4 — the machine register's write door and the Setup station's reads.
export {
  BOOKED_STUDY_STATUSES, DEVICE_AE_TITLE_RE, RADIOLOGY_DEVICES_MANAGE, SETTABLE_DEVICE_STATUSES,
  bookedStudiesOn, createImagingDevice, editImagingDevice, isIonisingModality, setImagingDeviceStatus,
} from "./machines";
export type { BookedStudyRow, CreateImagingDeviceInput, EditImagingDevicePatch, SettableDeviceStatus } from "./machines";
export {
  INVESTIGATION_GST_CATEGORY, RADIOLOGY_RULED_SERVICES, setupBooks, setupPrices, setupRooms,
} from "./setup";
export type { BookRow, BookVersionRow, SetupPriceRow, SetupRoomRow } from "./setup";
export type { BedsideStudyRow } from "./bedside";
export { DICOM_UID_MAX_LENGTH, STUDY_UID_ROOT, isValidDicomUid, mintStudyInstanceUid } from "./uid";
export {
  DEVICE_AE_TITLE_ATTRIBUTE, DICOM_MODALITY, MWL_READ, MWL_STATUSES, istDayWindow, mwlExport,
  renderMwlDump, toPersonName,
} from "./mwl";
export type { MwlExport, MwlRow } from "./mwl";
export { IMAGES_READ, openImages, renderViewerUrl, studyImageViews } from "./views";
export type { ImageViewRow } from "./views";
// 18-S RS12 — the archive's doors in and the PACS inbox.
export {
  PACS_INTERFACE, PACS_RECONCILE, attachUnmatched, doseDisagreement, ingestArrival, ingestDoseSr, matchVerdict,
  openUnmatchedCount, pacsArchiveConfigured, pacsInbox, parseDoseSr, parseOrthancStudy, rejectUnmatched,
} from "./pacs";
export type { ArrivalNotice, ArrivalOutcome, DoseConflictRow, DoseSrNotice, InboxRow as PacsInboxRow } from "./pacs"; // RS9 exports its own InboxRow (the doctor's results); the archive's is re-exported by this name
export type { ReportView, StudyView, WorklistRow, WorklistView } from "./read";
export type {
  PcpndtApplicability, PcpndtPatientFacts, PcpndtStudyTypeFacts,
} from "./applicability";
export * from "./events";
// ── ABDM S2 — what radiology releases to the national network (modules/abdm reads only this) ──
export { signedImagingReportsForRelease } from "./abdm-release";
export type { ImagingReleaseReport } from "./abdm-release";
// ── 18-S RS9 — the closed loop: who the treating doctor is, acted-upon, and the north star RS10's floor reads ──
export { isTreatingDoctor, treatingDoctorsOf } from "./closed-loop";
export type { InboxRow, TreatingDoctors } from "./closed-loop";
export { NORTH_STAR_SOURCES, northStar } from "./north-star";
// #1077 — where a study came from: one rule for the metrics, the north star, the HOD and the reading clock.
export { STUDY_SOURCES, studySource } from "./study-source";
export type { StudySource } from "./study-source";
export type { NorthStar, NorthStarRow, NorthStarSource } from "./north-star";
// ── 18-S RS12b — the IR suite: the list and the Ka,r triggers RS10's spine will consume ──
export { IR_KAR_SKIN_FOLLOWUP_MGY, IR_KAR_SRDL_MGY, IR_THRESHOLDS, irCaseList, skinDoseLevels } from "./ir";
export type { IrCaseView, IrListRow } from "./ir";
// 18-S RS10 — the HOD's escalations on the kernel obligation spine, and the inbox-grant consumer.
export {
  ESCALATION_SPECS, IMAGING_ESCALATION_CAUSES, RADIOLOGY_ESCALATION_DEFINITIONS, ensureEscalationDefinitions,
  escalationCauses, escalationList, sweepImagingEscalations,
} from "./escalations";
export type { EscalationCauseRow, EscalationListRow, ImagingEscalationCause } from "./escalations";
export { RADIOLOGY_APPROVAL_GRANTED_CONSUMER, approvalGrantedConsumer } from "./approval-consumer";
export {
  supervisorAccessLog, supervisorApprovals, supervisorEquipment, supervisorFloor, supervisorMoney, supervisorQuality,
  supervisorRoster,
} from "./supervisor";
export type { SupervisorFloor } from "./supervisor";
// ── 18-S RS8c — the reading room, part 3: follow-ups (IR's skin-dose follow-up and RS10's floor read these),
// peer review, night reads. The worker's daily sweeps are imported by `jobs.ts` through this barrel.
export {
  FOLLOWUP_SWEEP_ACTOR, addInterval, bookFollowup, closeFollowup, doctorFollowups, followupBoard, followupsFromBody,
  markFollowupNotified, openFollowupsAtSignature, sweepOverdueFollowups,
} from "./followups";
export type { FollowupBoard, FollowupDraft, FollowupSource, FollowupView } from "./followups";
export {
  PEER_SAMPLE_RATE, drawPeerSample, peerBoard, peerCase, sampleSize, scorePeerReview, sweepPeerSample,
} from "./peer-review";
export type { PeerBoard, PeerCase, PeerScore, ReaderAgreement } from "./peer-review";
export { assertNotTeleReader, teleBoard, teleReaderOf } from "./tele";
export type { TeleBoard, TeleQueueRow, TeleReader } from "./tele";
export { overReadNightPrelim } from "./report-signature";
export type { TeleradiologyBody } from "./definitions";
// DOCTOR DESK DD-0.2 (#626) — the treating doctor's imaging rows: unread released reports and open criticals.
export { unreadReportsForClinician } from "./clinician-reads";
export type { ClinicianImagingRow } from "./clinician-reads";
// #1085 (IM6c) — the imaging morning sweep: no-shows, reminders behind a switch, the HOD digest, register
// completeness, the film/CD queue, the switches. `jobs.ts` runs `runMorningSweep` inside the 08:00 IST job.
export { AUTOMATION_ACTOR, assertNotAutomation, isAutomationActor } from "./automation-actor";
export type { ClinicalAct } from "./automation-actor";
export {
  AUTOMATION_DEFAULTS, NO_SHOW_REASON, REMINDER_MIN_DAYS_AHEAD, automationEnabled, automationSettings, noShowsToRebook,
  sendPatientReminders, sweepNoShows, switchAutomation,
} from "./automation";
export type { AutomationSetting, NoShowSweep, NoShowToRebook, ReminderSweep } from "./automation";
// #1108 — the aids one person can hide for themselves (department OFF wins).
export { aidState, isPersonalAid, personalAids, setPersonalAid } from "./aids";
export type { AidState, PersonalAid } from "./aids";
export { REGISTER_GAPS_ALERT_KIND, registerCompleteness, sweepRegisterCompleteness } from "./completeness";
export type { CompletenessSweep, RegisterCompleteness, RegisterGap, RegisterGapKind } from "./completeness";
export { DIGEST_ALERT_KIND, buildHodDigest, digestBell, radiologyHeads, sendHodDigest, storedDigest } from "./digest";
export type { DigestModalityRow, DigestSweep, HodDigest } from "./digest";
export { runMorningSweep } from "./morning-sweep";
export type { MorningSweep } from "./morning-sweep";
export { MEDIA_QUEUE_LIMIT, mediaQueue } from "./release";
export type { MediaQueueRow } from "./release";
