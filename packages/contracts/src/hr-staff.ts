import { z } from "zod";

/**
 * #1178 HR-0 — the staff record: one per person, joining in one step, leaving in one step.
 *
 * Server: `apps/core/src/modules/hr/`. Web: `/hr/staff`. Every date is an IST calendar date
 * (`YYYY-MM-DD`); `at` and `leftAt` are ISO instants. Contact fields (mobile, email, date of birth,
 * emergency contact) reach `hr.staff.read` holders only; nothing here ever carries an Aadhaar hash.
 */
export const HR_EMPLOYMENT_TYPES = ["permanent", "fixed_term", "resident", "intern", "guest_consultant", "outsourced", "to_confirm"] as const;
export type HrEmploymentType = (typeof HR_EMPLOYMENT_TYPES)[number];
export const HR_GENDERS = ["male", "female", "other"] as const;
export type HrGender = (typeof HR_GENDERS)[number];
export const HR_LIFECYCLES = ["active", "on_notice", "left"] as const;
export type HrLifecycle = (typeof HR_LIFECYCLES)[number];
/** The word a person reads: `joining` is an active record whose joining date is still ahead. */
export const HR_STATUS_WORDS = ["joining", "active", "on_notice", "left"] as const;
export type HrStatusWord = (typeof HR_STATUS_WORDS)[number];
export const HR_EXIT_REASONS = ["resigned", "retired", "contract_ended", "terminated", "dismissed", "death", "absconded"] as const;
export type HrExitReason = (typeof HR_EXIT_REASONS)[number];
/** Notice is the ordinary way out; these four have a last working day ahead of or on the notice. */
export const HR_NOTICE_REASONS = ["resigned", "retired", "contract_ended", "terminated"] as const;
/** Exit now: access closes at once. `dismissal` is stored as `dismissed`. */
export const HR_EXIT_NOW_REASONS = ["death", "dismissal", "absconded"] as const;
export const HR_JOINING_ITEMS = [
  "documents", "registration_verified", "health_check", "police_verification", "induction", "id_card", "appointment_letter_signed",
] as const;
export const HR_EXIT_ITEMS = [
  "id_card_returned", "uniforms_returned", "stores_items_returned", "library_cleared", "hostel_cleared", "canteen_cleared", "exit_conversation",
] as const;
export const HR_CHECKLISTS = ["joining", "exit"] as const;
export type HrChecklist = (typeof HR_CHECKLISTS)[number];
export const HR_CHECKLIST_STATUSES = ["open", "done", "not_needed"] as const;
export type HrChecklistStatus = (typeof HR_CHECKLIST_STATUSES)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Loose on the way in (`+91 98…`, spaces, dashes); the server keeps the last ten digits or refuses. */
const phoneIn = z.string().trim().max(20);
const text = (max: number) => z.string().trim().min(1).max(max);
const email = z.string().trim().max(120).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);

export const hrJoinBody = z.object({
  staffCode: z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9][A-Za-z0-9/._-]*$/),
  fullName: text(120),
  gender: z.enum(HR_GENDERS).optional(),
  dateOfBirth: isoDate.optional(),
  mobile: phoneIn.optional(),
  email: email.optional(),
  emergencyName: text(120).optional(),
  emergencyPhone: phoneIn.optional(),
  needsLogin: z.boolean().optional(),
  joiningDate: isoDate,
  employmentType: z.enum(HR_EMPLOYMENT_TYPES),
  departmentId: z.string().min(1).max(40).nullable().optional(),
  grade: z.string().min(1).max(40).nullable().optional(),
  designation: text(80).nullable().optional(),
  managerStaffId: z.string().min(1).max(40).nullable().optional(),
  /** Absent: the house default (permanent six months; fixed term three months on a contract of a year or more). Null: none. */
  probationEndsOn: isoDate.nullable().optional(),
  contractEndsOn: isoDate.optional(),
  attendancePin: z.string().trim().min(1).max(40).optional(),
  /** #1236 — HR's yes or no on earning overtime; null or absent: the default for the grade and type. */
  earnsOvertime: z.boolean().nullable().optional(),
  /** The person is not the one whose mobile matched. */
  confirmDistinct: z.boolean().optional(),
}).strict();
export type HrJoinBody = z.infer<typeof hrJoinBody>;

/** A dated job change: at least one job field, a date and a reason. */
export const hrChangeBody = z.object({
  effectiveFrom: isoDate,
  reason: text(200),
  employmentType: z.enum(HR_EMPLOYMENT_TYPES).optional(),
  departmentId: z.string().min(1).max(40).nullable().optional(),
  grade: z.string().min(1).max(40).nullable().optional(),
  designation: text(80).nullable().optional(),
  managerStaffId: z.string().min(1).max(40).nullable().optional(),
  /** #1236 — absent: carried from the job in force; null: back to the default. */
  earnsOvertime: z.boolean().nullable().optional(),
}).strict();
export type HrChangeBody = z.infer<typeof hrChangeBody>;

/** The person's own details (not the job): contact, emergency contact, the login task, contract and probation dates. */
export const hrDetailsBody = z.object({
  fullName: text(120).optional(),
  gender: z.enum(HR_GENDERS).nullable().optional(),
  dateOfBirth: isoDate.nullable().optional(),
  mobile: phoneIn.nullable().optional(),
  email: email.nullable().optional(),
  emergencyName: text(120).nullable().optional(),
  emergencyPhone: phoneIn.nullable().optional(),
  needsLogin: z.boolean().optional(),
  probationEndsOn: isoDate.nullable().optional(),
  contractEndsOn: isoDate.nullable().optional(),
}).strict();
export type HrDetailsBody = z.infer<typeof hrDetailsBody>;

export const hrConfirmBody = z.object({ confirmedOn: isoDate }).strict();
export const hrPinBody = z.object({ pin: z.string().trim().min(1).max(40) }).strict();
export const hrNoticeBody = z.object({ lastWorkingDay: isoDate, exitReason: z.enum(HR_NOTICE_REASONS) }).strict();
export const hrExitNowBody = z.object({ lastWorkingDay: isoDate, exitReason: z.enum(HR_EXIT_NOW_REASONS) }).strict();
export const hrChecklistBody = z.object({ status: z.enum(HR_CHECKLIST_STATUSES), note: z.string().trim().max(200).optional() }).strict();
export const hrImportBody = z.object({ dryRun: z.boolean() }).strict();

const flag = z.enum(["true", "false"]).transform((v) => v === "true");
export const hrListQuery = z.object({
  q: z.string().trim().max(80).optional(),
  type: z.enum(HR_EMPLOYMENT_TYPES).optional(),
  departmentId: z.string().min(1).max(40).optional(),
  status: z.enum(HR_STATUS_WORDS).optional(),
  needsLogin: flag.optional(),
  noPin: flag.optional(),
  toConfirm: flag.optional(),
  probationDueDays: z.coerce.number().int().min(0).max(366).optional(),
  asOf: isoDate.optional(),
  /** #1179 HR-1 — a person with a credential in this state (`missing`: a clinical person with no valid registration). */
  credentials: z.enum(["expired", "expiring", "missing", "unverified"]).optional(),
  /** #1179 HR-1 — a person with a privilege whose review falls within 60 days (or is past). */
  privilegeReview: z.enum(["due"]).optional(),
  /** #1181 HR-3 — a person overdue on any active training course at `asOf`. */
  training: z.enum(["overdue"]).optional(),
});
export type HrListQuery = z.infer<typeof hrListQuery>;

export type HrJobView = {
  id: string; effectiveFrom: string; employmentType: HrEmploymentType;
  departmentId: string | null; departmentName: string | null; grade: string | null; designation: string | null;
  managerStaffId: string | null; managerName: string | null; reason: string;
  /** #1236 — HR's own yes or no; null: the default (`earnsOvertime` in `hr-overtime.ts` reads both). */
  earnsOvertime: boolean | null;
};

export type HrStaffRow = {
  id: string; staffCode: string; fullName: string; status: HrStatusWord;
  employmentType: HrEmploymentType | null; departmentId: string | null; departmentName: string | null;
  designation: string | null; grade: string | null;
  joiningDate: string; probationEndsOn: string | null; confirmedOn: string | null; lastWorkingDay: string | null;
  needsLogin: boolean; hasLogin: boolean; attendancePin: string | null; mobile: string | null;
};
export type HrStaffList = { asOf: string; total: number; rows: HrStaffRow[]; departments: { id: string; name: string }[] };

export type HrChecklistItemView = { list: HrChecklist; itemKey: string; status: HrChecklistStatus; doneBy: string | null; doneAt: string | null; note: string | null };

export type HrStaffRecord = HrStaffRow & {
  lifecycle: HrLifecycle; gender: HrGender | null; dateOfBirth: string | null; email: string | null;
  emergencyName: string | null; emergencyPhone: string | null;
  contractEndsOn: string | null; noticeGivenOn: string | null; exitReason: HrExitReason | null; leftAt: string | null;
  asOf: string;
  /** The job row in force on `asOf` (before the joining date: the job joined into), and the next dated change after it, if any. */
  job: HrJobView | null;
  nextJob: HrJobView | null;
  checklist: HrChecklistItemView[];
  links: {
    login: { userId: string; username: string; active: boolean } | null;
    attendancePin: string | null;
    machine: { pin: string; name: string; dept: string | null; status: string } | null;
  };
  /** Machine people (attendance) whose mobile matches this record's, not linked to anyone in HR. */
  suggestions: { pin: string; name: string; dept: string | null; post: string | null; status: string }[];
};

export type HrHistoryItem = {
  kind: "joined" | "job_changed" | "details_changed" | "confirmed" | "attendance_pin_linked" | "login_linked" | "notice_recorded" | "left" | "imported" | "checklist_item_updated"
    // #1179 HR-1
    | "credential_recorded" | "credential_verified" | "privilege_granted" | "privilege_withdrawn"
    // #1181 HR-3
    | "training_recorded" | "training_voided"
    // #1183 HR-5 (the number and kind only; never what the letter prints)
    | "letter_issued";
  /** When it was recorded. */
  at: string;
  /** A job row's own date. */
  effectiveFrom?: string;
  who: { userId: string; name: string } | null;
  why: string | null;
  job?: HrJobView;
};

export type HrDuplicateMatch = { kind: "staff" | "login"; id: string; name: string; staffCode: string };

export type HrImportProposal = {
  userId: string | null; pin: string | null; staffCode: string; fullName: string; mobile: string | null;
  departmentId: string | null; departmentName: string | null; joiningDate: string; employmentType: "to_confirm";
};
export type HrImportReply = {
  dryRun: boolean; created: number; proposed: HrImportProposal[];
  counts: { logins: number; machineOnly: number; pairs: number; total: number; alreadyInHr: number; codeClashes: number };
};

/** The administrator's "Waiting for a login" row: these five fields and nothing else (D9). */
export type HrWaitingForLogin = { hrStaffId: string; fullName: string; staffCode: string; mobileLast4: string | null; departmentName: string | null };
