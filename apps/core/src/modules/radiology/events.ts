import { z } from "zod";
import { defineEvent } from "@hmis/contracts";
import {
  IMAGING_ACTED_OUTCOMES, IMAGING_AUTOMATION_KINDS, IMAGING_COLLECTOR_KINDS, IMAGING_FOLLOWUP_SOURCES, IMAGING_MEDIA_KINDS,
  IMAGING_PERSONAL_AIDS,
} from "../../kernel/db/schema/radiology";
import { BEDSIDE_LOCATION_MAX_LENGTH } from "./kinds";

/**
 * PLAN 18a T2 / §4.2 — the radiology module's event surface. `entity.verb_past`, module carried
 * separately (the `opd`, `ot`, `materials`, `membership` and `formulary` grammar, unchanged).
 *
 * ═══ NO PAYLOAD CARRIES A NAME, A PHONE, A DIAGNOSIS OR A FINDING ═══
 *
 * The rule Plan 14 bought with `vendor.updated`'s bank details and Plan 15 restated for a clinical
 * stream, and this module is the one with the sharpest reason to keep it: event payloads are read
 * by consumers, replayed into projections and dumped into logs. **`imaging.report_published` carries
 * a `criticalCategory` and NOT an impression**; `imaging.critical_flagged` carries a category and a
 * recipient id, never the read-back text. Ids and codes travel. The finding does not.
 *
 * ═══ `pcpndt.form_f_recorded` IS DECLARED IN THE PCPNDT MODULE, NOT HERE ═══
 *
 * DD1: `pcpndt` is its own manifest so that 15b and 62 can install the statutory register without
 * installing radiology. Its event belongs with it, and this module imports the name rather than
 * declaring a second one — the `consignmentDeployed` discipline Plan 15's own events file describes.
 *
 * ═══ `order.placed` IS THE KERNEL'S AND IS CONSUMED, NEVER REDECLARED ═══
 *
 * `consumers.ts` matches on the kernel definition's `.name`, not on a string literal that could
 * drift by one character.
 */
const MODULE = "radiology";
const id = z.string().min(1);

/**
 * DD5 — the slot was taken. **18b builds its modality worklist (MWL) file from this**, and 22c-F
 * puts the appointment card in the patient's app, so the payload carries everything either needs
 * without a read-back: which machine, when, and what kind of study.
 */
export const imagingStudyScheduled = defineEvent("imaging.study_scheduled", MODULE, z.object({
  studyId: id, orderItemId: id, patientId: id,
  deviceResourceId: id, scheduledAt: z.string().min(1), studyTypeCode: z.string().min(1),
}));

/**
 * DD7 — every gate outcome, including the ones nobody wants to look at. `evidenceRef` is a POINTER
 * (a document id, a result id) and never the evidence itself: a pregnancy declaration and a
 * creatinine value are both clinical facts that must not ride an event bus.
 *
 * There is no `outcome: 'refused'`. A gate that cannot be satisfied stays `open` — the state, not
 * an event — which is what makes B7's *"the creatinine arrives two minutes later"* a re-evaluation
 * rather than a second workflow.
 */
export const imagingGateEvaluated = defineEvent("imaging.gate_evaluated", MODULE, z.object({
  studyId: id, kind: z.string().min(1),
  outcome: z.enum(["satisfied", "waived", "overridden"]),
  evidenceRef: z.string().nullable(), actorId: id,
}));

/**
 * DD8 — **THE FACT THREE PLANS ARE WAITING FOR, AND EACH READS A DIFFERENT FIELD.**
 *
 *   · the COUNTER reads `serviceId`, `contrastGiven` and `repeatOfStudyId` — D2's swap and D6's
 *     repeat are money facts, and the bill decision this module raises beside them is the queue;
 *   · **18b** reads `accessionNo` and `imageSource` for its reconciliation queue;
 *   · **18c** reads `deviceResourceId` and goes to the study for the dose numbers.
 *
 * It is emitted EXACTLY ONCE per study — T7 A6's status compare-and-set is what guarantees that,
 * and the mutant that drops it makes 18c count one patient's dose twice.
 */
export const imagingStudyAcquired = defineEvent("imaging.study_acquired", MODULE, z.object({
  studyId: id, accessionNo: z.string().min(1), orderItemId: id, serviceId: id,
  contrastGiven: z.boolean(), repeatOfStudyId: z.string().nullable(),
  imageSource: z.string().min(1), deviceResourceId: id,
  /** 18b T2 — the DICOM identity 18b-ii's reconciliation joins on; null when no DICOM study exists. */
  studyInstanceUid: z.string().nullable(),
  /**
   * #1084 (A6) — the protocol book's version, the protocol the radiographer worked from (`chosen`, null
   * when not stated), what the indication suggested and the cue that suggested it. Null when no book is
   * published; absent on events written before #1084.
   */
  protocol: z.object({
    version: z.number().int().positive(),
    chosen: z.string().min(1).nullable(),
    suggested: z.string().min(1).nullable(),
    cue: z.string().min(1).nullable(),
  }).nullable().optional(),
}));

/**
 * DD15 — the report is visible in the app. `criticalCategory` rides so 22c-F can style the row and
 * 10's gateway can decide urgency **without reading the report**, which is the whole reason it is a
 * category rather than the impression text.
 */
export const imagingReportPublished = defineEvent("imaging.report_published", MODULE, z.object({
  studyId: id, reportId: id, version: z.number().int().positive(),
  patientId: id, encounterNo: z.string().min(1),
  criticalCategory: z.string().nullable(),
}));

/** DD15 — a `red` finding. 18a-iii's Critical Chaser is the consumer that will not let it rest. */
export const imagingCriticalFlagged = defineEvent("imaging.critical_flagged", MODULE, z.object({
  reportId: id, studyId: id, category: z.string().min(1),
  communicatedTo: z.string().nullable(),
}));

export const imagingCriticalAcknowledged = defineEvent("imaging.critical_acknowledged", MODULE, z.object({
  reportId: id, studyId: id, category: z.string().min(1), acknowledgedBy: id,
}));

/** DD12b — the counter's queue gained a row. `detail` is a shape, never a price. */
export const imagingBillDecisionRaised = defineEvent("imaging.bill_decision_raised", MODULE, z.object({
  studyId: id, kind: z.string().min(1), detail: z.record(z.string(), z.unknown()).nullable(),
}));

/**
 * 18b T3 / D6 — somebody opened the images. `viewerId` and `via` travel; the URL does not (it
 * carries the accession number). 18a §6.2 reserved this name as 18b's; the row is
 * `imaging_image_views`, written before the event.
 */
export const imagingImageViewed = defineEvent("imaging.image_viewed", MODULE, z.object({
  studyId: id, viewerId: id, via: z.string().min(1),
}));

/**
 * 18a-iii T1 — a contrast agent went into a patient. The AGENT and the ROUTE are a product name and
 * a closed token; neither is a finding, and this file's rule lets both travel. The volume travels
 * as the string the `numeric` column holds, so a consumer never has to guess a scale.
 *
 * Nothing subscribes to it yet, and that is the same posture 18c's D9 took: the hospital-wide ADR
 * and incident registers are the quality pack's (28a) and it is unbuilt. This is the seam it will
 * subscribe to, not a substitute for it.
 */
export const imagingContrastAdministered = defineEvent("imaging.contrast_administered", MODULE, z.object({
  studyId: id, administrationId: id, agent: z.string().min(1), route: z.string().min(1),
  volumeMl: z.string().min(1),
}));

/**
 * 18a-iii T2 / D1 — a patient reacted to a contrast agent. **Nothing consumes this**, and that is
 * the posture 18c's D9 took for the same reason: the hospital-wide incident and ADR registers are
 * the quality pack's (28a) and it is unbuilt. `incident.reported` exists and is `ot`-LOCAL by its
 * own docstring; radiology emitting into it would make the hospital's incident register a thing
 * `ot` owns by accident of shipping first.
 *
 * `allergyId` travels because the allergy write is the point (D2) and a consumer must be able to
 * follow it. The MANIFESTATION does not travel: it is the clinical narrative, and this module's
 * rule is that ids and codes go into payloads and findings do not.
 */
export const imagingContrastReaction = defineEvent("imaging.contrast_reaction", MODULE, z.object({
  studyId: id, administrationId: id, reactionId: id, allergyId: id,
  severity: z.enum(["mild", "moderate", "severe"]), onset: z.enum(["immediate", "delayed"]),
}));

/**
 * 18a-iii T4 / D5 — a film from another centre entered the register. 18b's D8 deferred `outside` to
 * this phase; the event is how the rest of the hospital learns a study it can see is not one we
 * performed. The centre's NAME travels because it is provenance rather than a finding — a reader
 * needs to know whose machine irradiated this patient, and it is on the film's own label.
 */
export const imagingOutsideStudyRegistered = defineEvent("imaging.outside_study_registered", MODULE, z.object({
  studyId: id, outsideStudyId: id, centreName: z.string().min(1), studyDate: z.string().min(1),
  modality: z.string().min(1), arrival: z.string().min(1),
}));

/**
 * ═══ 18a-iii T5 / D7 — THE TWO CHASERS' VOICES ═══
 *
 * Each is emitted once per row, by a worker sweep, when a promise the department made to itself has
 * gone past its window. **Neither changes anything**: the alerts consumer turns them into a row in
 * front of a human, and the human decides.
 *
 * The payloads carry ids, a tier and a NUMBER OF MINUTES OR HOURS. They carry no finding, no
 * impression and no name — this module's rule, and here it is doubly load-bearing: the alerts
 * consumer builds its title and body exclusively from structural payload fields **because an alert
 * is fanned straight to a browser**, and its own header says so in as many words.
 */
export const imagingCriticalOverdue = defineEvent("imaging.critical_overdue", MODULE, z.object({
  criticalId: id, reportId: id, studyId: id,
  category: z.enum(["red", "orange", "yellow"]), overdueMin: z.number().int().positive(),
  /** 18-S RS8b — the ladder rung the call escalated to (treating_doctor · unit_head · duty_rmo · hod). */
  rung: z.enum(["treating_doctor", "unit_head", "duty_rmo", "hod"]).optional(),
}));

export const imagingReportUnread = defineEvent("imaging.report_unread", MODULE, z.object({
  reportId: id, studyId: id, unreadHours: z.number().int().nonnegative(),
  /**
   * DOCTOR DESK DD-0.11 — the rung. `ordering_clinician` goes to `notifyUserIds` (the order's
   * ordering clinician); `department` goes to the duty-manager route (`escalationRecipients`). An
   * event written before DD-0.11 has neither field and is read as `department`, which is what it was.
   */
  rung: z.enum(["ordering_clinician", "department"]).optional(),
  /** Staff ids only, never a patient (rung `ordering_clinician`). */
  notifyUserIds: z.array(id).optional(),
}));

/**
 * ═══ 18-S RS2b — THE ORDER ASKED FOR THE MACHINE TO COME TO THE BED ═══
 *
 * The ward door's core half, built ahead of IPD. `placeImagingOrder` appends this, in the ORDER's
 * transaction, when an item carries a `bedsideLocation`; the `radiology.order_placed` consumer reads
 * it back by the order id and copies each place onto the study it creates.
 *
 * **Why an event rather than a column.** The study does not exist at placement — the consumer makes
 * it — and `order_items` is the kernel's envelope, with no field a department may write its own
 * facts into. A radiology side table would be a migration for one string per item. The event log
 * is already this module's to append to, is visible to the consumer because it commits with the
 * order (`order.placed` is dispatched after the same commit), and is itself the record a later
 * question needs: *who asked for the trolley to go to bed 12, and when*.
 *
 * The payload carries the place, which is a ward and a bed and not a finding; no name.
 */
export const imagingBedsideRequested = defineEvent("imaging.bedside_requested", MODULE, z.object({
  orderId: id,
  items: z.array(z.object({ orderItemId: id, bedsideLocation: z.string().min(1).max(BEDSIDE_LOCATION_MAX_LENGTH) })).min(1),
}));

/**
 * 18-S RS3 — a booking was moved, marked a no-show or cancelled at the desk, and WHY.
 *
 * `imaging.study_scheduled` stays the MWL's feed and its payload stays frozen; this is the audit
 * answer to "who changed this booking, from what, to what, and for what reason". `reason` is the
 * desk's own words and never a finding; `to*` is present only on a move.
 */
export const imagingBookingChanged = defineEvent("imaging.booking_changed", MODULE, z.object({
  studyId: id,
  act: z.enum(["rescheduled", "no_show", "cancelled"]),
  reason: z.string().min(1).max(400),
  fromDeviceResourceId: id.nullable(),
  fromScheduledAt: z.string().min(1).nullable(),
  toDeviceResourceId: id.optional(),
  toScheduledAt: z.string().min(1).optional(),
}));

/**
 * 18-S RS6 — an exposure was REPEATED at the console, and why. The reject analysis the Rooms station
 * reads (repeat rate per machine and technologist, reasons) is this event's projection; the money
 * half is the `repeat_no_charge` bill decision raised beside it. The reason is a CODE from a closed
 * list — never free text, never a finding.
 */
export const REPEAT_REASON_CODES = ["positioning", "motion", "exposure", "artefact", "equipment"] as const;
export type RepeatReasonCode = (typeof REPEAT_REASON_CODES)[number];

export const imagingExposureRepeated = defineEvent("imaging.exposure_repeated", MODULE, z.object({
  studyId: id,
  deviceResourceId: id,
  studyTypeCode: z.string().min(1),
  reason: z.enum(REPEAT_REASON_CODES),
}));

/**
 * 18-S RS12 — the archive holds this study's images: matched by accession (or UID) AND the UHID,
 * or attached at Send from a held notice. Emitted ONCE per study, on the first arrival — a later
 * notice for the same UID refreshes the counts and emits nothing. Ids and counts only.
 */
export const imagingImagesArrived = defineEvent("imaging.images_arrived", MODULE, z.object({
  studyId: id,
  studyInstanceUid: z.string().min(1),
  instanceCount: z.number().int().min(0),
  via: z.enum(["notice", "send", "reconciled"]),
}));

/**
 * 18-S RS12 — a human resolved an archive study no order could claim: attached to a study (the
 * patient is the study's) or rejected (a phantom, a test, a duplicate). The reason is typed and
 * kept on the inbox row, not here — it may name a patient.
 */
export const imagingImagesReconciled = defineEvent("imaging.images_reconciled", MODULE, z.object({
  unmatchedId: id,
  outcome: z.enum(["attached", "rejected"]),
  studyId: id.nullable(),
  unmatchedReason: z.string().min(1),
}));

/**
 * ═══ 18-S RS9 — THE LOOP CLOSES, AND THE REPORT LEAVES THE BUILDING ═══
 *
 * `report_acted_upon` is the north-star's stop: the treating doctor said what the report changed.
 * The payload carries the OUTCOME CODE and never the doctor's line (a free-text clinical sentence,
 * the header's rule). `report_handed_over` carries the collector's TYPE, never the name or the ID
 * digits. `media_requested` is a film or CD asked for at the window (ruling 1).
 */
export const imagingReportActedUpon = defineEvent("imaging.report_acted_upon", MODULE, z.object({
  reportId: id, studyId: id, version: z.number().int().positive(), outcome: z.enum(IMAGING_ACTED_OUTCOMES),
}));
export const imagingReportHandedOver = defineEvent("imaging.report_handed_over", MODULE, z.object({
  handoverId: id, reportId: id, studyId: id,
  collectorKind: z.enum(IMAGING_COLLECTOR_KINDS),
  filmSheets: z.number().int().nonnegative(), cd: z.boolean(),
}));
/**
 * #1076 — a released report was printed (the reading room's print, or the hand-over desk's reprint).
 * Ids and the version only; the actor is the person who printed it.
 */
export const imagingReportPrinted = defineEvent("imaging.report_printed", MODULE, z.object({
  reportId: id, studyId: id, version: z.number().int().positive(),
}));
export const imagingMediaRequested = defineEvent("imaging.media_requested", MODULE, z.object({
  requestId: id, studyId: id, kind: z.enum(IMAGING_MEDIA_KINDS), quantity: z.number().int().positive(), included: z.boolean(),
}));

/**
 * 18-S RS12b — the IR suite. `imaging.ir_coagulation_overridden`: the radiologist accepted a
 * missing or out-of-range INR / platelet count for a high-bleeding-risk procedure (the reason stays
 * on `imaging_ir_cases`; the verdict kind travels, the numbers do not).
 * `imaging.ir_skin_dose_alert`: at Send, the recorded reference-point air kerma reached a trigger —
 * `skin_followup` at 3 Gy (SIR / NCRP 168: patient told, skin check at 2–4 weeks) and
 * `substantial_radiation_dose_level` at 5 Gy (the SRDL: the RSO reviews the case). One event per
 * level reached. The measured Ka,r is on the dose register, not on the bus. The RSO's obligation
 * that consumes it is RS10's spine (not merged when RS12b shipped).
 */
export const IR_COAGULATION_VERDICTS = ["missing", "stale", "inr_high", "platelets_low"] as const;
export const IR_SKIN_DOSE_LEVELS = ["skin_followup", "substantial_radiation_dose_level"] as const;
export const imagingIrCoagulationOverridden = defineEvent("imaging.ir_coagulation_overridden", MODULE, z.object({
  studyId: id, verdicts: z.array(z.enum(IR_COAGULATION_VERDICTS)).min(1),
}));
export const imagingIrSkinDoseAlert = defineEvent("imaging.ir_skin_dose_alert", MODULE, z.object({
  studyId: id, accessionNo: z.string().min(1), deviceResourceId: id,
  level: z.enum(IR_SKIN_DOSE_LEVELS), thresholdMgy: z.number().positive(),
}));

/**
 * 18-S RS9b — a HELD patient copy left the window on the owner's granted release. The audit of the
 * decision itself is the approval (requester, reason, the owner's note); this is the fact that the
 * grant was USED, and how much was still due when it was. The dues stay on the account.
 */
export const imagingReportReleasedUnpaid = defineEvent("imaging.report_released_unpaid", MODULE, z.object({
  handoverId: id, reportId: id, studyId: id, approvalId: id,
  outstandingPaise: z.number().int().nonnegative(),
}));

/**
 * ═══ 18-S RS8c — THE FOLLOW-UP AND THE NIGHT READ ═══
 *
 * `followup_overdue` is the daily sweep's voice (once per row): the source code and the due day,
 * never the recommendation text (a clinical sentence). `followup_booked` names the NEW order the
 * booking placed. `overread_recorded` is the morning consultant's grade of a night prelim — the
 * discrepancy log's spine event; the note stays on the row.
 */
export const imagingFollowupOverdue = defineEvent("imaging.followup_overdue", MODULE, z.object({
  followupId: id, studyId: id, source: z.enum(IMAGING_FOLLOWUP_SOURCES),
  dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), overdueDays: z.number().int().nonnegative(),
}));
export const imagingFollowupBooked = defineEvent("imaging.followup_booked", MODULE, z.object({
  followupId: id, studyId: id, orderId: id, source: z.enum(IMAGING_FOLLOWUP_SOURCES),
}));
export const imagingOverreadRecorded = defineEvent("imaging.overread_recorded", MODULE, z.object({
  teleReadId: id, studyId: id, grade: z.enum(["concur", "minor", "major"]), finalReportId: id,
  providerKey: z.string().min(1),
}));

/**
 * #1081 — a reader opened a study in the reading room and it is now theirs to read: "Dr X is reading",
 * with no PACS. `previousReaderId` names who held it before (a lapsed claim, or a live one this reader
 * took over — `tookOver`), so a hand-over is on the record. Appended for a new claim and a take-over,
 * never for a reader refreshing their own live claim. Ids only, as this file's rule says.
 */
export const imagingReadingClaimed = defineEvent("imaging.reading_claimed", MODULE, z.object({
  studyId: id, readerId: id, previousReaderId: id.nullable(), tookOver: z.boolean(),
}));

/**
 * #1085 — a morning-sweep automation was switched off or on, by whom (the event's actor) and why. The
 * switch is the HOD's; the reason is the sentence the audit reads back.
 */
export const imagingAutomationSwitched = defineEvent("imaging.automation_switched", MODULE, z.object({
  kind: z.enum(IMAGING_AUTOMATION_KINDS), enabled: z.boolean(), reason: z.string().min(3).max(400),
}));

/**
 * #1108 — one person hid an aid for themselves, or showed it again (the event's actor is that person). No
 * reason is asked: it changes nothing for anyone else.
 */
export const imagingPersonalAidSwitched = defineEvent("imaging.personal_aid_switched", MODULE, z.object({
  aid: z.enum(IMAGING_PERSONAL_AIDS), hidden: z.boolean(),
}));

/**
 * #1085, ruling 0098 §3 — a paid no-show's invoice line moved to the rebooking of the same study within
 * 30 days, so the rebooking is authorised by the original invoice and no second one is raised. One line
 * still pays for one study: the no-show gives the line up in the same transaction. Ids only.
 */
export const imagingInvoiceCarried = defineEvent("imaging.invoice_carried", MODULE, z.object({
  fromStudyId: id, toStudyId: id, invoiceLineId: id,
}));

/**
 * #1084 (IM6b) — what the booking found the patient short of, from facts on file, for the slot date.
 * `kinds` is headline-first; `verdict` is its head. Codes only: the creatinine travels as a POINTER (the
 * lab result id), never its value, and the eGFR not at all.
 */
export const READINESS_FORECAST_KINDS = ["radiologist_review", "creatinine_missing", "creatinine_stale", "pregnancy_screen_due"] as const;
export type ReadinessForecastKind = (typeof READINESS_FORECAST_KINDS)[number];
export const READINESS_REVIEW_REASONS = ["egfr_below_hold", "creatinine_above_ceiling", "past_contrast_reaction", "contrast_allergy"] as const;
export type ReadinessReviewReason = (typeof READINESS_REVIEW_REASONS)[number];

/**
 * #1084 — a blocker found at booking (L3 notice): the desk sees it in its lane, the ordering doctor on the
 * order card and by a bell. Appended by the booking's own transaction, once per booking or move that finds
 * one; the forecast itself decides nothing and writes to no gate.
 */
export const imagingReadinessForecast = defineEvent("imaging.readiness_forecast", MODULE, z.object({
  studyId: id, scheduledAt: z.string().min(1),
  verdict: z.enum(READINESS_FORECAST_KINDS),
  kinds: z.array(z.enum(READINESS_FORECAST_KINDS)).min(1),
  reviewReasons: z.array(z.enum(READINESS_REVIEW_REASONS)),
  creatinineResultId: z.string().nullable(),
}));

/** Every event this module declares, for the catalogue parity test. */
export const RADIOLOGY_EVENTS = [
  imagingStudyScheduled,
  imagingGateEvaluated,
  imagingStudyAcquired,
  imagingReportPublished,
  imagingCriticalFlagged,
  imagingCriticalAcknowledged,
  imagingBillDecisionRaised,
  imagingImageViewed,
  imagingContrastAdministered,
  imagingContrastReaction,
  imagingOutsideStudyRegistered,
  imagingCriticalOverdue,
  imagingReportUnread,
  imagingBedsideRequested,
  imagingBookingChanged,
  imagingExposureRepeated,
  imagingImagesArrived,
  imagingImagesReconciled,
  imagingReportActedUpon,
  imagingReportHandedOver,
  imagingMediaRequested,
  imagingIrCoagulationOverridden,
  imagingIrSkinDoseAlert,
  imagingReportReleasedUnpaid,
  imagingFollowupOverdue,
  imagingFollowupBooked,
  imagingOverreadRecorded,
  imagingReportPrinted,
  imagingReadingClaimed,
  imagingAutomationSwitched,
  imagingReadinessForecast,
  imagingInvoiceCarried,
  imagingPersonalAidSwitched,
] as const;
