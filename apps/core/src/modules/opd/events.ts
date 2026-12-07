import { z } from "zod";
import { GUARDIAN_RELATIONS, defineEvent } from "@hmis/contracts";
import { SKIP_REASONS } from "./skip-reasons";

/**
 * The OPD module's complete event surface (Plan 07): seventeen §10.6 P1 names plus qr.signature_failed
 * (Plan 05's name and grammar, for e-Rx scans). queue.called, queue.skipped and visit.abandoned are catalog
 * ADDITIONS ratified by the owner on 2026-08-15 (the written catalog omitted the queue-call facts §11.1
 * describes). module "opd" on every one. Nothing else in this module emits.
 */
const MODULE = "opd";
const id = z.string().min(1);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/); // IST calendar date
const iso = z.string().min(1); // ISO instant

/** Doctor-day location fields — the realtime router topics on these. roomId is null when the doctor-day has no template room. */
const where = {
  doctorId: id,
  serviceDate: isoDate,
  sessionId: id,
  roomId: z.string().nullable(),
  tokenNo: z.number().int().positive(),
};

export const dangerFlagSchema = z.object({
  // VD-1 T1 — `muacCm` APPENDED. A widened enum parses every flag already persisted, and MUAC's
  // zones fit the shape exactly: `bound: "min"` with the limit of the zone actually breached
  // (11.5 for SAM, 12.5 for MAM), so a consumer that knows nothing about malnutrition still
  // renders "below 11.5" correctly.
  vital: z.enum(["sbp", "dbp", "pulse", "rr", "spo2", "tempC", "muacCm"]),
  value: z.number(),
  bound: z.enum(["min", "max"]),
  limit: z.number(),
  /**
   * ═══ VD-1 CLOSE / F1 — A FLAG THE DOCTOR SEES IS NOT ALWAYS A FLAG THE QUEUE OBEYS ═══
   *
   * `danger` is the shipped meaning and stays the default, so every flag already persisted parses
   * unchanged and every existing consumer reads what it always read.
   *
   * `notice` is new and exists for one clinical rule the signed-off design has and this phase had
   * not built: **a paediatric fever is flagged to the doctor AHEAD OF THE CALL without moving the
   * queue.** A 4-year-old at 38.9 °C sits inside the `child_1_5` danger band (max 39.5) and so
   * produced NOTHING at all — no flag, no event, nothing on the doctor's screen — while demo story
   * 6 requires exactly that it reach them early.
   *
   * The distinction is load-bearing rather than cosmetic. Emitting it as a `danger` flag would have
   * been the easy fix and would be WRONG: `danger` sets `opd_queue_entries.danger`, which is queue
   * class 0, and a febrile toddler would then be seated ahead of a stroke. The prototype's own
   * treatment says the same thing in its own idiom — `note(…, "warn")`, never the brick.
   */
  severity: z.enum(["danger", "notice"]).default("danger"),
});
export type DangerFlag = z.infer<typeof dangerFlagSchema>;

export const appointmentBooked = defineEvent("appointment.booked", MODULE, z.object({
  appointmentId: id, patientId: id, doctorId: id, departmentId: id, serviceDate: isoDate, slotStart: iso,
  source: z.enum(["desk", "phone"]),
}));

export const appointmentRescheduled = defineEvent("appointment.rescheduled", MODULE, z.object({
  fromAppointmentId: id, toAppointmentId: id, patientId: id, doctorId: id, departmentId: id,
  serviceDate: isoDate, slotStart: iso, previousDoctorId: id, previousSlotStart: iso,
  /**
   * Owner 2026-10-05 — a booking moved because it was made in the WRONG department says so and why.
   * Optional and only written then: an ordinary reschedule carries neither, as before.
   */
  previousDepartmentId: z.string().optional(), reason: z.string().min(1).optional(),
}));

export const appointmentCancelled = defineEvent("appointment.cancelled", MODULE, z.object({
  appointmentId: id, patientId: id, doctorId: id, serviceDate: isoDate, slotStart: iso, reason: z.string().min(1),
}));

export const appointmentNoShow = defineEvent("appointment.no_show", MODULE, z.object({
  appointmentId: id, patientId: id, doctorId: id, serviceDate: isoDate, slotStart: iso,
}));

/** #914 — a doctor starts serving a second OPD department (the primary is unchanged). */
export const doctorSecondaryDepartmentSet = defineEvent("doctor.secondary_department_set", MODULE, z.object({
  secondaryId: id, doctorId: id, departmentId: id, fromDate: isoDate,
}));

/** #914 — the secondary ends after `lastDate`; booked appointments there after it go to needs_rebooking. */
export const doctorSecondaryDepartmentEnded = defineEvent("doctor.secondary_department_ended", MODULE, z.object({
  secondaryId: id, doctorId: id, departmentId: id, lastDate: isoDate,
  affectedAppointmentIds: z.array(id),
}));

/**
 * #1127 (owner 2026-11-19) — the doctor master's change history, which the OPD Admin panel reads back.
 * `from`/`to` are the stored values as text (`active` as "true"/"false", a department as its id).
 */
const doctorFieldChange = z.object({ field: z.string().min(1), from: z.string().nullable(), to: z.string().nullable() });
export const doctorCreated = defineEvent("doctor.created", MODULE, z.object({
  doctorId: id, code: z.string().min(1), displayName: z.string().min(1), departmentId: id,
}));
/** A department change or a deactivation marks the stranded bookings needs_rebooking in the same transaction. */
export const doctorProfileChanged = defineEvent("doctor.profile_changed", MODULE, z.object({
  doctorId: id, changes: z.array(doctorFieldChange).min(1), affectedAppointmentIds: z.array(id),
}));

export const doctorLeaveScheduled = defineEvent("doctor_leave.scheduled", MODULE, z.object({
  leaveId: id, doctorId: id, fromDate: isoDate, toDate: isoDate, reason: z.string().min(1),
  affectedAppointmentIds: z.array(id), // marked needs_rebooking in the same transaction (§11.5 cascade)
}));

export const visitOpened = defineEvent("visit.opened", MODULE, z.object({
  encounterId: id, patientId: id, departmentId: id, ...where,
  // RC-1 T3 / D4 — a bill-first open has no queue join yet: null session/token means DEFERRED,
  // and `patient.checked_in` carries the real token when the join happens. Every queue-first
  // open still writes both, so nothing that reads the shipped shape loses a value it had.
  sessionId: z.string().min(1).nullable(),
  tokenNo: z.number().int().positive().nullable(),
  visitType: z.enum(["new", "revisit", "renewal"]),
  intendedPayer: z.enum(["self", "tpa", "pmjay", "corporate"]),
  kind: z.enum(["walk_in", "appointment"]),
  appointmentId: z.string().nullable(),
}));

/**
 * RC-1 T3 / D2 — the board flip. Appended by the OPD hook billing calls inside the settling
 * transaction (`registerFeeStatusHook`), only when the encounter's consult fee is actually
 * covered per `encounterFeeStatuses` — the one projection, so the flip cannot disagree with the
 * stamp a queue read would compute.
 */
/**
 * RC-3 T3 / D4 — M3 DISCHARGED. RENAMED FROM `queue.fee_settled`, AND THE RENAME HAD A DEADLINE.
 *
 * (Corrected at RC-3's close review, F10: a blanket find-and-replace rewrote this paragraph's own
 * HISTORY, so the docstring read "renamed from `queue.fee_status_changed`" — documenting the rename
 * as a no-op and leaving no way to recover what the old name had been. In a repository whose
 * censuses are text and whose docstrings ARE the contract, a global rename must stop at the prose
 * that describes the thing being renamed.)
 *
 * RC-1 shipped this as `queue.fee_settled` and its own CLOSE carried the defect as a named carry to
 * this phase: **nothing un-flips the board.** `emitFeeSettled` had two call sites, both on the way
 * IN — `invoices.ts` at issue and `receipts.ts` at allocation — while the three writers that move an
 * encounter OUT of settled (`reverseAllocation`, `markEnteredInError`, `issueCreditNote`) reached
 * neither. The derived read self-corrects on refetch, so the stamp was stale in the OPTIMISTIC
 * direction: **PAID still showing after the money had been reversed**, which is the direction that
 * matters.
 *
 * The rename happens NOW because RC-3 is the phase that gives the event its first consumer. An event
 * with no consumers is renamed by editing one file; an event with a board reading it is renamed by
 * migrating a meaning. RC-1's CLOSE said to do it "while it is still unconsumed" and this is the last
 * moment that is true.
 *
 * `status` gains `"unsettled"` and now spans the whole of `EncounterFeeStatus` — the truth function
 * has always had four states while this enum carried three, which is precisely why the hook could
 * not describe a reversal. `via` gains the three ways money leaves.
 */
export const queueFeeStatusChanged = defineEvent("queue.fee_status_changed", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  status: z.enum(["settled", "credit", "free", "unsettled"]),
  invoiceId: id,
  via: z.enum([
    "invoice", "credit_extended", "allocation",
    "allocation_reversed", "receipt_entered_in_error", "credit_note",
  ]),
}));

/**
 * Owner 2026-10-09 — the minute job that opens covered tele-calls at their slot. COUNTS ONLY: no
 * patient, no number, no money. Written only for a tick that found something due.
 */
export const teleVisitsOpened = defineEvent("tele.visits_opened", MODULE, z.object({
  serviceDate: isoDate, due: z.number().int().nonnegative(), opened: z.number().int().nonnegative(), failed: z.number().int().nonnegative(),
}));

/**
 * #619 — decision 0006: a doctor turned the copilot's drafting of clinical prose on or off. Written so
 * an audit can answer "was the copilot permitted to draft on the day this note was signed?"
 * (`copilotDraftProseAt`). The proactive toggle is UX and writes no event (brainstorm §4.2).
 */
export const copilotDraftProseSet = defineEvent("opd.copilot_draft_prose_set", MODULE, z.object({
  userId: z.string().min(1), draftProse: z.boolean(), previous: z.boolean(),
}));

/**
 * Fix round 2026-10-09 — a tele-call's bill could not be raised, so the doctor's 'spoke' was NOT
 * recorded. For the desk and billing side (the doctor is told only "Could not save — try again").
 * `code` is the refusing error's own code; no amount and no number is carried.
 */
export const teleBillFailed = defineEvent("tele.bill_failed", MODULE, z.object({
  encounterId: id, appointmentId: z.string().nullable(), code: z.string().min(1),
}));

export const patientCheckedIn = defineEvent("patient.checked_in", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  kind: z.enum(["arrival", "re_entry"]), // family lifecycle, type in payload (§10.5)
}));

export const visitTransferred = defineEvent("visit.transferred", MODULE, z.object({
  encounterId: id, patientId: id, serviceDate: isoDate,
  fromDoctorId: id, toDoctorId: id, fromSessionId: id, toSessionId: id,
  roomId: z.string().nullable(), tokenNo: z.number().int().positive(), // the NEW token in the target session
  consented: z.boolean(), reason: z.string().min(1),
}));

export const visitAbandoned = defineEvent("visit.abandoned", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  // RC-1 CLOSE C1 — a DEFERRED visit abandons with no session and no token, like visit.opened.
  sessionId: z.string().min(1).nullable(),
  tokenNo: z.number().int().positive().nullable(),
  fromState: z.enum(["registered", "waiting", "awaiting_results"]), reason: z.string().min(1),
}));

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-18 — THE DESK CORRECTS A MISREAD VISIT TYPE, IN THE OPEN
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Owner ruling 2026-09-04, choosing between three ways to build a billing override: *"re-classify
 * the visit, not the price"*, and *"cashier alone, fully audited"*.
 *
 * WHY THAT IS THE RIGHT SHAPE. The failure the owner described — a patient on a revisit being
 * charged — is a CLASSIFICATION that went wrong, not a price that needs adjusting. `classifyVisit`
 * needs the previous consult to be `completed` with a `consultCompletedAt`; when a doctor never
 * closed it properly the anchor does not exist, the visit reads `new`, and the fee follows
 * correctly from a wrong premise. Discounting the fee would paper over that and book the correction
 * as charity, overstating charity by exactly these mistakes forever after. Correcting the premise
 * lets `feeServiceFor` reach the free branch on its own, and the money reporting stays true.
 *
 * THE AUDIT IS THE CONTROL, because the owner ruled the cashier acts alone. With one supervisor in
 * the building an approval gate would strand the patient at the counter — the FD-11 drawer trap,
 * rebuilt. So every correction carries WHO, FROM WHAT, TO WHAT and WHY, and the reason is mandatory.
 */
export const visitReclassified = defineEvent("visit.reclassified", MODULE, z.object({
  encounterId: id, patientId: id,
  /*
    NOT the `...where` envelope the queue events carry. That one answers "which session, room and
    token" — a correction to what KIND of visit this is happens at a counter and has nothing to do
    with where the patient is sitting, and `sessionId`/`tokenNo` would be required and meaningless.
    Department and doctor travel because they are what the classification was made AGAINST, and both
    are nullable on an encounter.
  */
  departmentId: z.string().nullable(),
  doctorId: z.string().nullable(),
  serviceDate: isoDate,
  from: z.enum(["new", "revisit", "renewal"]),
  to: z.enum(["new", "revisit", "renewal"]),
  /** Free text: the clerk is explaining a judgement, and an enum cannot anticipate these. */
  reason: z.string().min(1),
}));

/**
 * Owner 2026-10-05 — "Wrong department — move patient". The front desk seated the patient in the
 * wrong department; ONE act abandons that visit (its own `visit.abandoned` is also written) and
 * opens the right one. This event is the link between the two and the record of who, from what, to
 * what and why. The OPD report needs nothing from it: it reads the visits live, and the abandoned
 * one no longer counts.
 */
export const visitMovedDepartment = defineEvent("visit.moved_department", MODULE, z.object({
  patientId: id, serviceDate: isoDate,
  fromEncounterId: id, toEncounterId: id,
  fromDepartmentId: z.string().nullable(), toDepartmentId: id,
  fromDoctorId: z.string().nullable(), toDoctorId: id,
  fromVisitType: z.enum(["new", "revisit", "renewal"]), toVisitType: z.enum(["new", "revisit", "renewal"]),
  fromTokenNo: z.number().int().positive().nullable(), toTokenNo: z.number().int().positive().nullable(),
  /** The booking that brought the patient in, moved with them so the report's booked count follows. */
  appointmentId: z.string().nullable(),
  reason: z.string().min(1),
  /**
   * Owner 2026-10-05 — what the move did with the visit's money (billing's `visit-move.ts`). Absent on
   * moves written before it, and `none` when the visit carried no bill. The ledger rows (credit note,
   * allocation moves, the new invoice) carry their own events; this names them together.
   */
  money: z.object({
    kind: z.enum(["none", "zero_bill", "transfer", "difference"]),
    fromInvoiceNo: z.string().nullable(), creditNoteNo: z.string().nullable(), toInvoiceNo: z.string().nullable(),
    paidPaise: z.number().int().nonnegative(), newFeePaise: z.number().int().nonnegative(),
    advancePaise: z.number().int().nonnegative(), collectedPaise: z.number().int().nonnegative(),
  }).optional(),
}));

export const vitalsRecorded = defineEvent("vitals.recorded", MODULE, z.object({
  encounterId: id, patientId: id, vitalsId: id, ...where,
  band: z.enum(["infant", "child_1_5", "child_6_12", "adult"]),
  dangerCount: z.number().int().nonnegative(),
  /** F1 — flags the doctor should see that did NOT move the queue. Defaulted for rows written before. */
  noticeCount: z.number().int().nonnegative().default(0),
}));

/**
 * Owner 2026-10-07 — a revisit where the guardian came with the reports and the patient did not.
 * The visit skipped the bay and joined the doctor's line (`patient-absent.ts`). The guardian's NAME
 * is on the encounter row only, never in the ledger: `named` says whether one was given.
 */
export const visitPatientAbsent = defineEvent("visit.patient_absent", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  relation: z.enum(GUARDIAN_RELATIONS), // #971: "self" joined the list — the patient came, reports only
  named: z.boolean(),
}));

/**
 * #771 — the guardian mark was a mistake: the patient IS here. The mark is cleared and the token goes
 * back to the bay (`undoPatientAbsent`). Carries the relation the mark named and whether a name was
 * given, as `visit.patient_absent` does — never the name.
 */
export const visitPatientAbsentUndone = defineEvent("visit.patient_absent_undone", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  relation: z.enum(GUARDIAN_RELATIONS), // #971: "self" joined the list — the patient came, reports only
  named: z.boolean(),
  markedBy: id,
}));

/**
 * #773 — a desk correction ("Wrong department? Move patient", "change the doctor") closed a visit
 * whose vitals were already taken; its ACTIVE chart rows now belong to the replacement visit
 * (`vitals-carry.ts`). The rows keep their recorder and time; this names the move.
 */
export const visitVitalsMoved = defineEvent("visit.vitals_moved", MODULE, z.object({
  patientId: id, ...where,
  fromEncounterId: id, toEncounterId: id,
  vitalsIds: z.array(id).min(1),
}));

export const vitalsDangerFlagged = defineEvent("vitals.danger_flagged", MODULE, z.object({
  encounterId: id, patientId: id, vitalsId: id, ...where,
  flags: z.array(dangerFlagSchema).min(1),
}));

/**
 * PLAN 07c T6 — THE DOCTOR-DAY OPENING AND CLOSING, WHICH NOTHING EMITTED BEFORE.
 *
 * `setSessionStatus` was the only writer of `opd_queue_sessions.status` and it appended NO event,
 * so the single most useful thing a supervisor's desk can show — a session opened late, with no
 * delay declared — could not be computed from anything. It is not a missing audit trail so much as
 * a missing ALARM: a queue that was never opened raises no waiting alert, because nobody is waiting
 * on a queue that does not exist.
 *
 * They carry the full `where` block so `opdTopicsFor` routes them to `queue:<doctorId>:<date>` like
 * every other queue fact — minus `tokenNo`, which a session has none of. `scheduledStart` is the
 * template's own start time when the doctor-day has a schedule, so a consumer can compute lateness
 * without a second query; null when the doctor is unscheduled, where "late" has no meaning.
 */
/**
 * ═══ VD-1 T3 — THE DANGER PROTOCOL, AS THREE FACTS ═══
 *
 * They carry the full `where` block, so `opdTopicsFor` routes them to `queue:<doctorId>:<date>`
 * like every other queue fact — which IS the doctor-board flash. An escalation the doctor's
 * screen does not hear about is not an escalation.
 *
 * **These three are also the audit trail, and that is deliberate.** RC-4 owns the `agent_ledger`
 * the footer bar reads, and it does not exist yet; every act the bay's agent takes is a domain
 * fact and belongs on the append-only log this module already writes to. RC-4 projects them.
 * Building a second store here would duplicate the one shared primitive the handoff forbids
 * duplicating — and a trail that can disagree with the record is worse than no trail.
 */
export const vitalsRecheckDemanded = defineEvent("vitals.recheck_demanded", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  flags: z.array(dangerFlagSchema).min(1),
  /** The arm/site the bay is being told to use. One danger reading demands the OTHER arm, now. */
  demand: z.literal("other_arm_now"),
  /** VD-2 T0 / F4 — the first reading, so the confirm can refuse its own replay. Optional: older rows lack it. */
  reading: z.record(z.string(), z.number()).optional(),
}));

/** VD-2 CLOSE — the other arm was inside the band: the demand is withdrawn, the pair goes to the doctor on the chart. */
export const vitalsRecheckWithdrawn = defineEvent("vitals.recheck_withdrawn", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  reading: z.record(z.string(), z.number()),
}));

export const queueEscalated = defineEvent("queue.escalated", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  entryId: id, fromClass: z.number().int().min(0).max(4), toClass: z.literal(0),
  flags: z.array(dangerFlagSchema).min(1),
  /** The instant the ten-second cancel window opened. A stored instant, never a server timer (D8). */
  escalatedAt: iso,
  /** The agent acted alone — the one case the ladder permits (design schema, divergence 3). */
  by: z.literal("agent"),
}));

export const queueEscalationCancelled = defineEvent("queue.escalation_cancelled", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  entryId: id, restoredClass: z.number().int().min(0).max(4),
  /** How far into the window the cancel landed — the honest measure of whether ten seconds is enough. */
  withinMs: z.number().int().nonnegative(),
}));

/**
 * VD-1 T4 — the bench. Where a patient physically is between arriving at the bay and having her
 * vitals taken: on the rest chairs with a recall time, or stepped out with her turn held. `state`
 * is nullable because coming BACK is the same act as going, and "she is at the bench again" is a
 * fact worth a row rather than an absence of one.
 */
export const benchStateSet = defineEvent("bench.state_set", MODULE, z.object({
  encounterId: id, patientId: id, ...where,
  state: z.enum(["resting", "away"]).nullable(),
  recallAt: iso.nullable(),
  note: z.string().nullable(),
}));

/**
 * VD-1 T5 / D2 — a chart corrected at the bay. The `where` fields are NULLABLE here and nowhere
 * else in this file, and that is deliberate: an amendment can outlive its queue entry — the token
 * is `done`, the patient has left the bench, and the nurse notices the transposed digit afterwards.
 * A required `tokenNo` would make the honest case unrecordable.
 *
 * `changed` is the field-level trail the owner ruled — each corrected value with both numbers —
 * carried on the event as well as derivable from the rows, because this is the payload a
 * supervisor's screen reads without joining anything.
 */
export const vitalsAmended = defineEvent("vitals.amended", MODULE, z.object({
  encounterId: id, patientId: id, vitalsId: id, supersededId: id,
  doctorId: id.nullable(), serviceDate: isoDate, sessionId: id.nullable(),
  roomId: z.string().nullable(), tokenNo: z.number().int().positive().nullable(),
  reason: z.string().min(1),
  changed: z.array(z.object({ field: z.string(), from: z.number().nullable(), to: z.number().nullable() })),
  dangerCount: z.number().int().nonnegative(),
}));

export const queueSessionOpened = defineEvent("queue_session.opened", MODULE, z.object({
  sessionId: id, doctorId: id, serviceDate: isoDate, roomId: z.string().nullable(),
  openedAt: iso, scheduledStart: z.string().nullable(),
}));

export const queueSessionClosed = defineEvent("queue_session.closed", MODULE, z.object({
  sessionId: id, doctorId: id, serviceDate: isoDate, roomId: z.string().nullable(),
  closedAt: iso, seen: z.number().int().nonnegative(),
}));

/**
 * ═══ THE DAY THAT WAS CLOSED BY MISTAKE ═══
 *
 * Owner, 2026-09-13: closing the session is one click on a dropdown a doctor uses all day, and it
 * was IRREVERSIBLE — `setSessionStatus` refused every move out of `closed`, so the misclick ended
 * the clinic. Every patient still waiting became uncallable (`callNext` refuses a closed session)
 * and the doctor-day left the corridor board, with no act in the system that could put it back.
 *
 * A reopen is a CORRECTION OF THE RECORD rather than a second morning, and the event says so: the
 * `queue_session.closed` it undoes stays in the log, `openedBy`/`openedAt` are untouched (the
 * morning had one opener and still does), and `closedMs` measures how long the day was shut — the
 * figure that separates a misclick from a clinic somebody restarted an hour later.
 */
export const queueSessionReopened = defineEvent("queue_session.reopened", MODULE, z.object({
  sessionId: id, doctorId: id, serviceDate: isoDate, roomId: z.string().nullable(),
  reopenedAt: iso, closedAt: iso.nullable(), closedMs: z.number().int().nonnegative().nullable(),
}));

export const queueCalled = defineEvent("queue.called", MODULE, z.object({
  encounterId: id, patientId: id, entryId: id, ...where,
  callCount: z.number().int().positive(),
}));

export const queueSkipped = defineEvent("queue.skipped", MODULE, z.object({
  encounterId: id, patientId: id, entryId: id, ...where,
  skips: z.number().int().positive(),
  left: z.boolean(), // true when max_skips_before_left was reached and the entry left the queue
  /**
   * WHY, ADDED 2026-09-13 — the one question a skip exists to answer and the one this event could
   * not. It is REQUIRED rather than optional: an optional reason is a reason the busy path omits,
   * and the busy path is every skip. The coded value is what makes "how many turns were lost to
   * the billing queue this month" answerable; `note` is the free text and is non-null only when it
   * was typed (mandatory under `other`, allowed beside any of them).
   */
  reason: z.enum(SKIP_REASONS),
  note: z.string().nullable(),
}));

/**
 * ═══ THE SKIP TAKEN BACK ═══
 *
 * A correction, and like every correction in this tree it ADDS a fact rather than deleting one: the
 * `queue.skipped` it undoes stays in the log with its reason, and this row says who took it back,
 * when, and what the patient's state was — `wasLeft` marks the ones that had already fallen out of
 * the queue entirely, which is the population worth counting. If that number is not small, the
 * three-skip cap is set wrong for this hospital and the log is where that shows.
 */
export const queueSkipUndone = defineEvent("queue.skip_undone", MODULE, z.object({
  encounterId: id, patientId: id, entryId: id, ...where,
  skips: z.number().int().nonnegative(), // the counter AFTER the undo
  reason: z.enum(SKIP_REASONS).nullable(), // what the skip being undone had said
  /** Null when the skip predates `skipped_at` — a `left` row is its own evidence that one happened. */
  skippedAt: iso.nullable(),
  undoneAt: iso,
  wasLeft: z.boolean(),
}));

/**
 * OWNER RULING 2026-09-20 — the doctor opened an unsettled token from their own dashboard. NOT
 * `...where`: the decision is made about a VISIT and can be made before the token is called, so
 * the session/room/token fields would be a snapshot of a queue position the act does not depend on.
 * The reason travels in the payload because a month-end asking why the day's collection is short
 * wants the sentence, not a join.
 */
export const consultFeeOverridden = defineEvent("consultation.fee_overridden", MODULE, z.object({
  encounterId: id, patientId: id, doctorId: id, serviceDate: isoDate, reason: z.string().min(1),
}));

export const consultationStarted = defineEvent("consultation.started", MODULE, z.object({
  encounterId: id, patientId: id, departmentId: id, ...where,
}));

export const consultationCompleted = defineEvent("consultation.completed", MODULE, z.object({
  encounterId: id, patientId: id, departmentId: id, ...where,
  visitType: z.enum(["new", "revisit", "renewal"]),
  followUpDays: z.number().int().positive(),
  followUpExtended: z.boolean(), // §11.19-C fix 14: each extension is evented; the pattern report derives from this
  admissionAdvised: z.boolean(),
  referralIssued: z.boolean(),
  prescriptionCount: z.number().int().nonnegative(),
  icd10Code: z.string().nullable(),
}));

/**
 * ═══ PARKED AND RESUMED — the patient who stepped out mid-consultation ═══
 *
 * Owner, 2026-09-13: *"in between the patient decide to stop and he gets outside for 15 minutes."*
 * The consultation does not end and does not start again: the encounter stays `in_consultation`
 * throughout and the queue entry stays `in_consult`, so a park emits NEITHER a completion nor a
 * second `consultation.started` — either would make the doctor's own day-report count one patient
 * twice, and `consultation.started` is what `awaiting_results` and the wait-time figures are
 * measured from.
 *
 * `parkedMs` on the resume is the honest measure of "fifteen minutes", and the reason the park
 * carries a timestamp at all rather than a boolean.
 */
export const consultationParked = defineEvent("consultation.parked", MODULE, z.object({
  encounterId: id, patientId: id, entryId: id, ...where,
  parkedAt: iso,
}));

export const consultationResumed = defineEvent("consultation.resumed", MODULE, z.object({
  encounterId: id, patientId: id, entryId: id, ...where,
  parkedAt: iso, parkedMs: z.number().int().nonnegative(),
}));

/**
 * ═══ CONSULTED ON PAPER (owner ruling 2026-10-06) ═══
 *
 * *"If the Slip Desk or Scribe Desk staff by performing either clicking a picture of prescription
 * slip or typing the prescriptions … will mark the patient as Consulted even if the doctor hasn't
 * marked or has not operated dashboard."* `consultation.completed` is still appended for such a
 * visit — every reader of a completion keeps counting it — and this event beside it is the audit's
 * own: WHO at which desk closed it, from which state, on what evidence, and whether the fee was
 * still unpaid when they did. The workflow moves themselves are made by the application's own
 * actor (no desk holds the doctor's transition), so this event is where the person's name lives.
 */
export const consultationCompletedOnPaper = defineEvent("consultation.completed_on_paper", MODULE, z.object({
  encounterId: id, patientId: id, doctorId: id, serviceDate: isoDate,
  fromState: z.enum(["registered", "waiting", "in_consultation", "awaiting_results"]),
  evidenceKind: z.enum(["slip_photo", "transcription"]), evidenceId: id,
  feeUnsettled: z.boolean(),
}));

/** A supervisor found the wrong visit closed from paper and put the patient back in the line. */
export const consultationPaperReopened = defineEvent("consultation.paper_reopened", MODULE, z.object({
  encounterId: id, patientId: id, doctorId: id.nullable(), serviceDate: isoDate,
  reason: z.string().min(1), toState: z.enum(["registered", "waiting"]),
  voidedPrescriptionId: id.nullable(),
}));

/** The doctor's optional look at what the desk filed or typed — never a gate on the patient. */
export const consultationPaperConfirmed = defineEvent("consultation.paper_confirmed", MODULE, z.object({
  encounterId: id, patientId: id, doctorId: id, serviceDate: isoDate, corrected: z.boolean(),
}));

/** The doctor sends what the desk typed back with a reason; the desk says it has looked again (decision 0043). */
export const consultationPaperRecheckAsked = defineEvent("consultation.paper_recheck_asked", MODULE, z.object({
  encounterId: id, patientId: id, doctorId: id, serviceDate: isoDate,
}));
export const consultationPaperRecheckDone = defineEvent("consultation.paper_recheck_done", MODULE, z.object({
  encounterId: id, patientId: id, serviceDate: isoDate, bySave: z.boolean(),
}));

/** What one save at the desk scribe's screen did: lines issued, lines held for the doctor, tests advised. */
export const paperPrescriptionTranscribed = defineEvent("prescription.paper_transcribed", MODULE, z.object({
  encounterId: id, patientId: id, doctorId: id, prescriptionId: id.nullable(),
  issuedLines: z.number().int().nonnegative(), heldLines: z.number().int().nonnegative(),
  advisedTests: z.number().int().nonnegative(),
}));

export const prescriptionIssued = defineEvent("prescription.issued", MODULE, z.object({
  // null only for an OUTSIDE doctor's paper prescription entered at the pharmacy desk (2026-09-30).
  prescriptionId: id, encounterId: id, patientId: id, doctorId: id.nullable(),
  version: z.number().int().positive(), lineCount: z.number().int().positive(),
  allergyOverrideCount: z.number().int().nonnegative(), // the S10 override-rate KPI numerator
  /**
   * PLAN 16a T5 — two more numerators beside it, and `allergyOverrideCount` is UNTOUCHED so every
   * shipped reader of this payload keeps working. Separate counts rather than one total because
   * §1.4's calibration loop asks a per-KIND question: a severe interaction pair overridden 95% of
   * the time is mis-graded and needs a curator, while a duplicate override at the same rate means
   * something quite different about how refills are being written.
   */
  interactionOverrideCount: z.number().int().nonnegative().default(0),
  duplicateOverrideCount: z.number().int().nonnegative().default(0),
  /**
   * FORMULARY PHASE 3 — the lines the checks could see only in part at issue time: a component no
   * pharmacist had reviewed. Recorded because the live answer changes with the next attestation,
   * and a retro-scan of what was issued before a decision needs the answer as it stood. Defaults to
   * empty so every payload written before it still parses.
   */
  unreviewedLineIndexes: z.array(z.number().int().nonnegative()).default([]),
}));

export const referralIssued = defineEvent("referral.issued", MODULE, z.object({
  encounterId: id, patientId: id, doctorId: id, referralTo: z.string().min(1), note: z.string().nullable(),
}));

/** IPD-phase stub: records the intent only. Bed/admission machinery is rollout stage 4. */
export const admissionRequested = defineEvent("admission.requested", MODULE, z.object({
  encounterId: id, patientId: id, doctorId: id, departmentId: id, note: z.string().nullable(),
}));

/** Same catalog name and grammar as modules/patients (D-23) — the subject here is an e-Rx QR. */
export const rxQrSignatureFailed = defineEvent("qr.signature_failed", MODULE, z.object({
  reason: z.enum(["malformed", "invalid_signature", "stale_version", "unknown_prescription"]),
  payloadPrefix: z.string(),
  patientId: z.string().optional(), // only when the signature verified
}));

/**
 * THE OPD DAY REPORT — A DEPARTMENT'S PATIENT LIST LEFT THE SYSTEM (owner request 2026-09-19).
 *
 * The hospital summary is integers and is not logged. The department list is names, ages and
 * addresses, so every pull writes this row BEFORE the rows are returned — `kernel/search/audit.ts`'s
 * reasoning: a log of the exports that finished cannot answer for the ones that did not. `format`
 * says whether it went to a screen, a spreadsheet or a printable sheet; `rows` says how much.
 */
export const dayReportPatientsListed = defineEvent("day_report.patients_listed", MODULE, z.object({
  /** The day the reader anchored on — the picked day, or today for "this week"/"this month". */
  date: isoDate,
  /**
   * 2026-09-20 — the report grew weeks and months, so the row says which DAYS were listed. `period`
   * defaults and `from`/`to` are optional so the rows written before this change still parse as what
   * they were: single days, anchored on `date`.
   */
  period: z.enum(["day", "week", "month"]).default("day"),
  from: isoDate.optional(),
  to: isoDate.optional(),
  departmentId: id,
  format: z.enum(["screen", "csv", "document"]),
  rows: z.number().int().nonnegative(),
}));

/**
 * PHONE CONSULT (decision 0048) — a spoken note was sent to the speech service. WHO, HOW LONG, WHICH
 * MODEL — and nothing that was said: no encounter, no patient, no text. The words reach the record
 * only through the ordinary note route, after the doctor has read them.
 */
export const consultVoiceTranscribed = defineEvent("consultation.voice_transcribed", MODULE, z.object({
  doctorId: id, seconds: z.number().int().nonnegative(), model: z.string().min(1), ok: z.boolean(),
}));

/**
 * MEDICINE NICKNAMES (decisions 0051, 0055) — the hourly runner's summary. COUNTS ONLY: how many
 * unmatched terms it looked at and what became of them. No term, no medicine, no doctor.
 */
export const aliasRunCompleted = defineEvent("alias.run_completed", MODULE, z.object({
  proposed: z.number().int().nonnegative(), suggestion: z.number().int().nonnegative(),
  refused: z.number().int().nonnegative(), failed: z.number().int().nonnegative(),
  /** #613 — which runner: absent on the medicine runner's events (as before), "complaint" on complaint normalisation's. */
  kind: z.enum(["medicine", "complaint"]).optional(),
}));

/**
 * The owner's one-tap undo of a learned nickname, and its restore. WHO is the event's actor, WHEN its
 * time; the payload names the nickname (a typed word, never a patient's) and the medicine it pointed at.
 */
const aliasChange = z.object({ aliasId: id, term: z.string().min(1), medicineId: z.string().nullable(), previousState: z.string().min(1) });
export const aliasUndone = defineEvent("alias.undone", MODULE, aliasChange);
export const aliasRestored = defineEvent("alias.restored", MODULE, aliasChange);

/**
 * HOW LONG PATIENTS WAIT (owner 2026-10-09) — the two acts on a finding: × and "Tried it". WHO is the
 * event's actor (the owner or the Medical Superintendent), WHEN its time; the payload is the finding
 * and its numbers. No patient, no doctor, no clerk.
 */
const flowFindingAct = z.object({
  findingId: id, type: z.string().min(1), scope: z.string().min(1), observedMin: z.number(), baselineMin: z.number(),
});
export const flowFindingDismissed = defineEvent("flow.finding_dismissed", MODULE, flowFindingAct);
export const flowFindingTried = defineEvent("flow.finding_tried", MODULE, flowFindingAct);

/**
 * Decision 0050 / plan P4 (#615) — a doctor reset what the system learned from them. The actor IS the
 * doctor (nobody resets another's); the payload names the OPD doctor and the surfaces. No patient.
 */
export const learningReset = defineEvent("suggestions.learning_reset", MODULE, z.object({
  doctorId: id,
  surfaces: z.array(z.enum(["complaints", "diagnoses", "tests", "findings", "hidden"])).min(1),
  resetAt: iso,
}));

/**
 * MEDICAL CAMPS #1156 (decision 0103) — a free-visit pass was issued. "Used" is not an event of its own:
 * the visit that used it is `visit.opened`, whose encounter names the pass (`visit_pass_id`).
 */
export const visitPassIssued = defineEvent("visit_pass.issued", MODULE, z.object({
  passId: id, patientId: id, source: z.literal("camp"), sourceRef: id,
  validFrom: z.string().min(1), validTo: z.string().min(1),
}));
