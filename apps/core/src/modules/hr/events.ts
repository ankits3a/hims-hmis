import { z } from "zod";
import { defineEvent } from "@hmis/contracts";

const MODULE = "hr";
const id = z.string().min(1);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * EVERY PAYLOAD HERE IS IDS, CODES AND DATES — never a mobile, an email, a date of birth, an emergency
 * contact or an Aadhaar digit, and never the reason anybody left. `events` is append-only: what goes in
 * stays for good. The actor is the HR person (or the exit job, `HR_EXIT_ACTOR`).
 */
export const hrStaffJoined = defineEvent("hr.staff_joined", MODULE, z.object({
  staffId: id, staffCode: z.string().min(1), joiningDate: isoDate, employmentType: z.string().min(1), needsLogin: z.boolean(), attendancePin: z.string().nullable(),
}).strict());

/** A dated job row (`kind: job`, with the row and its date) or the person's own details (`kind: details`, field NAMES only). */
export const hrStaffChanged = defineEvent("hr.staff_changed", MODULE, z.object({
  staffId: id, kind: z.enum(["job", "details"]), jobId: id.optional(), effectiveFrom: isoDate.optional(), fields: z.array(z.string().min(1)),
}).strict());

export const hrStaffConfirmed = defineEvent("hr.staff_confirmed", MODULE, z.object({ staffId: id, confirmedOn: isoDate }).strict());

export const hrAttendancePinLinked = defineEvent("hr.attendance_pin_linked", MODULE, z.object({
  staffId: id, pin: z.string().min(1), previousPin: z.string().nullable(),
}).strict());

/** Notice recorded. NO reason (category or words): the row holds it, for HR's eyes. `notified` is how many publishers were told. */
export const hrNoticeRecorded = defineEvent("hr.notice_recorded", MODULE, z.object({
  staffId: id, lastWorkingDay: isoDate, dutiesAfter: z.number().int().nonnegative(), notified: z.number().int().nonnegative(),
}).strict());

/** Access closed: by the exit job after the last working day (`via: job`) or at once (`via: now`). */
export const hrStaffLeft = defineEvent("hr.staff_left", MODULE, z.object({
  staffId: id, userId: z.string().nullable(), lastWorkingDay: isoDate, via: z.enum(["job", "now"]),
  sessionsRevoked: z.number().int().nonnegative(), placesEnded: z.number().int().nonnegative(),
}).strict());

export const hrStaffImported = defineEvent("hr.staff_imported", MODULE, z.object({
  staffId: id, userId: z.string().nullable(), pin: z.string().nullable(),
}).strict());

export const hrLoginLinked = defineEvent("hr.login_linked", MODULE, z.object({ staffId: id, userId: id }).strict());

export const hrChecklistItemUpdated = defineEvent("hr.checklist_item_updated", MODULE, z.object({
  staffId: id, list: z.enum(["joining", "exit"]), itemKey: z.string().min(1), status: z.enum(["open", "done", "not_needed"]),
}).strict());

/** #1179 HR-1 — a credential recorded on the holder's login. The key, never the register number. */
export const hrCredentialRecorded = defineEvent("hr.credential_recorded", MODULE, z.object({
  staffId: id, userId: id, credentialId: id, credentialKey: z.string().min(1),
}).strict());

/** #1179 HR-1 — a credential checked by a third login (never its adder, never its holder). */
export const hrCredentialVerified = defineEvent("hr.credential_verified", MODULE, z.object({
  staffId: id, userId: id, credentialId: id, credentialKey: z.string().min(1),
}).strict());

/** #1179 HR-1 — a procedure privilege granted; its review falls three years later. */
export const hrPrivilegeGranted = defineEvent("hr.privilege_granted", MODULE, z.object({
  staffId: id, privilegeId: id, grantedOn: isoDate, reviewDueOn: isoDate,
}).strict());

/** #1179 HR-1 — a privilege withdrawn. The reason is on the row, for HR, and not in the log. */
export const hrPrivilegeWithdrawn = defineEvent("hr.privilege_withdrawn", MODULE, z.object({
  staffId: id, privilegeId: id, withdrawnOn: isoDate,
}).strict());

/**
 * #1180 HR-2 — one leave ledger row written: by HR (opening, adjustment), by the jobs (accrual, year_credit,
 * lapse, encash_list) or by the roster consumer (taken, returned). Numbers, codes and dates; the reason
 * stays on the row and is never in the log.
 */
export const hrLeaveEntryWritten = defineEvent("hr.leave_entry_written", MODULE, z.object({
  staffId: id, entryId: id, kind: z.enum(["EL", "CL", "ML", "academic", "comp_off"]),
  source: z.enum(["opening", "accrual", "year_credit", "carry_forward", "lapse", "taken", "returned", "adjustment", "encash_list", "earned"]),
  days: z.number(), onDate: isoDate, period: z.string().max(16).nullable(), absenceId: id.nullable(),
}).strict());

/** #1180 HR-2 — a dated leave rule added by HR. */
export const hrLeaveRuleAdded = defineEvent("hr.leave_rule_added", MODULE, z.object({
  ruleId: id, employmentType: z.string().min(1).max(32), kind: z.enum(["EL", "CL", "ML", "academic"]), effectiveFrom: isoDate,
}).strict());

/** #1181 HR-3 — a training course added or changed by HR (field NAMES only). */
export const hrTrainingCourseSaved = defineEvent("hr.training_course_saved", MODULE, z.object({
  courseKey: z.string().min(1).max(40), kind: z.enum(["added", "changed"]), fields: z.array(z.string().min(1)),
}).strict());

/** #1181 HR-3 — a training session recorded; each person trained gets its own `hr.training_recorded`. */
export const hrTrainingSessionRecorded = defineEvent("hr.training_session_recorded", MODULE, z.object({
  sessionId: id, courseKey: z.string().min(1).max(40), heldOn: isoDate, attendees: z.number().int().positive(),
}).strict());

/** #1181 HR-3 — one person's training record. */
export const hrTrainingRecorded = defineEvent("hr.training_recorded", MODULE, z.object({
  staffId: id, recordId: id, courseKey: z.string().min(1).max(40), doneOn: isoDate, validUntil: isoDate.nullable(), sessionId: id.nullable(),
}).strict());

/** #1181 HR-3 — a training record voided. The reason is on the row, never in the log. */
export const hrTrainingRecordVoided = defineEvent("hr.training_record_voided", MODULE, z.object({
  staffId: id, recordId: id, courseKey: z.string().min(1).max(40),
}).strict());

/**
 * #1182 HR-4 — a correction request filed by the person, applied or declined by HR. The field NAME only:
 * the value, the person's note and HR's decision note stay on the row. Applying also writes the record's
 * own `hr.staff_changed` (kind `details`), through the same path as `PATCH /hr/staff/:id`.
 */
const correctionField = z.enum(["mobile", "email", "emergency_name", "emergency_phone", "date_of_birth", "full_name"]);
export const hrCorrectionRequested = defineEvent("hr.correction_requested", MODULE, z.object({ staffId: id, requestId: id, field: correctionField }).strict());
export const hrCorrectionApplied = defineEvent("hr.correction_applied", MODULE, z.object({ staffId: id, requestId: id, field: correctionField }).strict());
export const hrCorrectionDeclined = defineEvent("hr.correction_declined", MODULE, z.object({ staffId: id, requestId: id, field: correctionField }).strict());

/**
 * #1183 HR-5 — an HR letter issued. The number, kind and staff id (and the letter it replaced), NEVER the
 * pay figure or anything else the letter prints: that stays in the register row's snapshot.
 */
export const hrLetterIssued = defineEvent("hr.letter_issued", MODULE, z.object({
  staffId: id, letterId: id, number: z.string().min(1).max(40), kind: z.enum(["appointment", "confirmation", "relieving", "experience"]),
  supersedes: id.nullable(),
}).strict());

/**
 * #1184 HR-6 — CASE FILES. The case id and nothing else: no staff id (so no staff history can find one), no
 * kind, no number, no words, no step. The case's own tables hold the rest, behind the kind's permission.
 * `hr.case_read` is the audit of a read; `hr_case_reads` holds the same as a row.
 */
export const hrCaseOpened = defineEvent("hr.case_opened", MODULE, z.object({ caseId: id }).strict());
export const hrCaseStepRecorded = defineEvent("hr.case_step_recorded", MODULE, z.object({ caseId: id, stepId: id }).strict());
export const hrCaseRead = defineEvent("hr.case_read", MODULE, z.object({ caseId: id }).strict());

/**
 * #1185 HR-7 — one occupational-health write: WHOSE record (`personId`, the hr_staff id), WHICH row and the
 * KIND of act. Never a value: no dose, titre, exposure kind, source, PEP time, follow-up or outcome. The key
 * is `personId`, not `staffId`, so the staff history (`historyOf` reads `payload->>'staffId'`) never meets it.
 */
export const HR_OCCHEALTH_ACTS = ["hepb_dose", "titre", "health_check", "exposure_reported", "exposure_updated"] as const;
export const hrOccHealthRecorded = defineEvent("hr.occhealth_recorded", MODULE, z.object({
  personId: id, recordId: id, act: z.enum(HR_OCCHEALTH_ACTS),
}).strict());

/**
 * #1236 HR-9 — overtime. Ids, the shift date and the hours; the reason asked with and the decline note stay
 * on the row. One `hr.overtime_decided` per decision (`entered`: the decider entered it for the person).
 * `hr.overtime_read` is one read of the month list, or one download: counts only.
 */
const overtimeHours = z.number().min(0.5).max(12);
export const hrOvertimeRequested = defineEvent("hr.overtime_requested", MODULE, z.object({ staffId: id, requestId: id, onDate: isoDate, hours: overtimeHours }).strict());
export const hrOvertimeDecided = defineEvent("hr.overtime_decided", MODULE, z.object({
  staffId: id, requestId: id, onDate: isoDate, hours: overtimeHours, decision: z.enum(["approved", "declined"]), entered: z.boolean(),
}).strict());
export const hrOvertimeCancelled = defineEvent("hr.overtime_cancelled", MODULE, z.object({ staffId: id, requestId: id, onDate: isoDate }).strict());
export const hrOvertimeRead = defineEvent("hr.overtime_read", MODULE, z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/), people: z.number().int().nonnegative(), rows: z.number().int().nonnegative(), format: z.enum(["csv"]).optional(),
}).strict());

export const HR_EVENTS = [
  hrStaffJoined, hrStaffChanged, hrStaffConfirmed, hrAttendancePinLinked, hrNoticeRecorded, hrStaffLeft, hrStaffImported, hrLoginLinked, hrChecklistItemUpdated,
  hrCredentialRecorded, hrCredentialVerified, hrPrivilegeGranted, hrPrivilegeWithdrawn,
  hrLeaveEntryWritten, hrLeaveRuleAdded,
  hrTrainingCourseSaved, hrTrainingSessionRecorded, hrTrainingRecorded, hrTrainingRecordVoided,
  hrCorrectionRequested, hrCorrectionApplied, hrCorrectionDeclined,
  hrLetterIssued,
  hrCaseOpened, hrCaseStepRecorded, hrCaseRead,
  hrOccHealthRecorded,
  hrOvertimeRequested, hrOvertimeDecided, hrOvertimeCancelled, hrOvertimeRead,
] as const;
