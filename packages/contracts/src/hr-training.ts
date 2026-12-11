import { z } from "zod";

/**
 * #1181 HR-3 — the mandatory training register. Courses (`hr_training_courses`), sessions
 * (`hr_training_sessions`) and one record per person trained (`hr_training_records`). Every date is an
 * IST calendar date (`YYYY-MM-DD`). A record's `validUntil` is its LAST valid day (null: no end).
 *
 * Status per person and course at `asOf`, from the newest record that is not void:
 * - with a record: `done` while validUntil is null or more than 30 days after asOf; `due_soon` within
 *   30 days (inclusive) and not past; `overdue` once validUntil < asOf;
 * - with none: due on joining date + `dueAfterJoiningDays`; `due_soon` while asOf ≤ dueOn, then `overdue`;
 * - `not_needed` when the person is outside the course's audience.
 */
export const HR_TRAINING_AUDIENCES = ["everyone", "clinical", "nurses"] as const;
export type HrTrainingAudience = (typeof HR_TRAINING_AUDIENCES)[number];

export const HR_TRAINING_STATUSES = ["done", "due_soon", "overdue", "not_needed"] as const;
export type HrTrainingStatus = (typeof HR_TRAINING_STATUSES)[number];

/** "Due soon" reaches this many days ahead of a record's last valid day. */
export const HR_TRAINING_DUE_SOON_DAYS = 30;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const courseKey = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);
const validityMonths = z.number().int().min(1).max(120);
const dueAfterJoiningDays = z.number().int().min(0).max(365);

/** `POST /hr/training/courses`. No `validityMonths`: done once, never expires. */
export const hrTrainingCourseBody = z.object({
  key: courseKey,
  name: z.string().trim().min(1).max(200),
  audience: z.enum(HR_TRAINING_AUDIENCES),
  validityMonths: validityMonths.nullable().optional(),
  dueAfterJoiningDays,
}).strict();
export type HrTrainingCourseBody = z.infer<typeof hrTrainingCourseBody>;

/** `PATCH /hr/training/courses/:key` — at least one field. `validityMonths: null` makes it a once-only course. */
export const hrTrainingCoursePatch = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  audience: z.enum(HR_TRAINING_AUDIENCES).optional(),
  validityMonths: validityMonths.nullable().optional(),
  dueAfterJoiningDays: dueAfterJoiningDays.optional(),
  active: z.boolean().optional(),
}).strict().refine((b) => Object.keys(b).length > 0, { message: "nothing to change" });
export type HrTrainingCoursePatch = z.infer<typeof hrTrainingCoursePatch>;

/** `POST /hr/training/sessions` — one session, one record per person ticked. */
export const hrTrainingSessionBody = z.object({
  courseKey,
  heldOn: isoDate,
  trainerName: z.string().trim().min(1).max(120),
  note: z.string().trim().max(500).optional(),
  staffIds: z.array(z.string().min(1).max(40)).min(1).max(200),
}).strict();
export type HrTrainingSessionBody = z.infer<typeof hrTrainingSessionBody>;

export const hrTrainingVoidBody = z.object({ reason: z.string().trim().min(1).max(200) }).strict();
export type HrTrainingVoidBody = z.infer<typeof hrTrainingVoidBody>;

/** `GET /hr/training/due`. */
export const hrTrainingDueQuery = z.object({
  course: courseKey.optional(),
  departmentId: z.string().min(1).max(40).optional(),
  status: z.enum(["due_soon", "overdue"]).optional(),
  asOf: isoDate.optional(),
});
export type HrTrainingDueQuery = z.infer<typeof hrTrainingDueQuery>;

type Who = { userId: string; name: string } | null;

export type HrTrainingCourseView = {
  key: string; name: string; audience: HrTrainingAudience; validityMonths: number | null; dueAfterJoiningDays: number; active: boolean;
};
export type HrTrainingCoursesReply = { courses: HrTrainingCourseView[] };

export type HrTrainingRecordView = {
  id: string; courseKey: string; doneOn: string; validUntil: string | null;
  sessionId: string | null; trainerName: string | null; note: string | null; recordedBy: Who;
  voidedAt: string | null; voidedBy: Who; voidReason: string | null;
};

export type HrTrainingSessionReply = { sessionId: string; records: HrTrainingRecordView[] };

/** One person on one course at `asOf`. `dueOn` only when there is no valid record; `validUntil` from the record. */
export type HrTrainingStatusView = {
  courseKey: string; name: string; status: HrTrainingStatus; dueOn: string | null; validUntil: string | null;
};

export type HrStaffTrainingReply = {
  staffId: string; asOf: string;
  /** Every ACTIVE course, with the person's status, the record it reads from and every record, newest first (void ones too). */
  courses: (HrTrainingStatusView & { last: HrTrainingRecordView | null; history: HrTrainingRecordView[] })[];
};

export type HrTrainingDueRow = {
  staffId: string; fullName: string; staffCode: string; departmentName: string | null;
  courseKey: string; status: "due_soon" | "overdue"; dueOn: string | null; validUntil: string | null;
};
export type HrTrainingDueReply = {
  asOf: string; rows: HrTrainingDueRow[];
  /** One per ACTIVE course, for the course cards; the department filter applies, the course and status filters do not. */
  counts: { courseKey: string; overdue: number; dueSoon: number }[];
};
