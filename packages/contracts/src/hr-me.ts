import { z } from "zod";
import { hrDetailsBody } from "./hr-staff";
import type { HrCredentialKey, HrCredentialStatus } from "./hr-credentials";
import type { HrLeaveBalance } from "./hr-leave";
import type { HrEmploymentType } from "./hr-staff";
import type { HrTrainingStatus } from "./hr-training";

/**
 * #1182 HR-4 — MY HR: a person's own HR record, and correction requests to HR.
 *
 * `GET /hr/me` answers the caller's own record only: job, dates, own contact details, leave balances,
 * credentials and training with their status words, and one short warning line per thing that needs the
 * person. It never carries checklist items, exit or notice data, HR-only notes, a letter, a pay figure or
 * anything about another person. Every date is an IST calendar date (`YYYY-MM-DD`).
 */
export const HR_CORRECTION_FIELDS = ["mobile", "email", "emergency_name", "emergency_phone", "date_of_birth", "full_name"] as const;
export type HrCorrectionField = (typeof HR_CORRECTION_FIELDS)[number];
export const HR_CORRECTION_STATUSES = ["open", "applied", "declined"] as const;
export type HrCorrectionStatus = (typeof HR_CORRECTION_STATUSES)[number];

/** The `PATCH /hr/staff/:id` key each correctable field is applied through. */
export const HR_CORRECTION_DETAIL_KEY = {
  mobile: "mobile", email: "email", emergency_name: "emergencyName", emergency_phone: "emergencyPhone",
  date_of_birth: "dateOfBirth", full_name: "fullName",
} as const satisfies Record<HrCorrectionField, keyof z.infer<typeof hrDetailsBody>>;

/** The value is checked by the SAME rules HR's own edit uses (`hrDetailsBody`); phones are normalised by the server. */
export const hrCorrectionBody = z.object({
  field: z.enum(HR_CORRECTION_FIELDS),
  newValue: z.string().trim().min(1).max(120),
  note: z.string().trim().max(200).optional(),
}).strict().superRefine((b, ctx) => {
  const r = hrDetailsBody.safeParse({ [HR_CORRECTION_DETAIL_KEY[b.field]]: b.newValue });
  if (!r.success) ctx.addIssue({ code: "custom", path: ["newValue"], message: r.error.issues[0]?.message ?? "invalid value" });
});
export type HrCorrectionBody = z.infer<typeof hrCorrectionBody>;

export const hrCorrectionDeclineBody = z.object({ note: z.string().trim().min(1).max(200) }).strict();
export type HrCorrectionDeclineBody = z.infer<typeof hrCorrectionDeclineBody>;

export const hrCorrectionsQuery = z.object({ status: z.enum(HR_CORRECTION_STATUSES).default("open") });

export type HrMeCredential = {
  credentialKey: HrCredentialKey; name: string; validFrom: string; validTo: string | null; status: HrCredentialStatus; daysLeft: number | null;
};
export type HrMeTraining = { courseKey: string; name: string; status: HrTrainingStatus; dueOn: string | null; validUntil: string | null };

export type HrMeRecord = {
  linked: true; staffId: string; asOf: string;
  fullName: string; staffCode: string; designation: string | null; departmentName: string | null; grade: string | null;
  employmentType: HrEmploymentType | null; managerName: string | null;
  joiningDate: string; probationEndsOn: string | null; confirmedOn: string | null; contractEndsOn: string | null;
  dateOfBirth: string | null; mobile: string | null; email: string | null; emergencyName: string | null; emergencyPhone: string | null;
  /** HR-2 balances. */
  leave: HrLeaveBalance[];
  /** HR-1: the current credential of each key (a renewed one's older row is history), with its word at `asOf`. */
  credentials: HrMeCredential[];
  /** HR-3: every active course the person is in the audience of, with its status at `asOf`. */
  training: HrMeTraining[];
  /** One short line each, e.g. "BLS expires in 20 days", "Induction overdue". Empty when nothing needs the person. */
  warnings: string[];
};
export type HrMeReply = { linked: false } | HrMeRecord;

/** The person's own request. `decisionNote` is shown to the person only, never in a notification. */
export type HrMyCorrection = {
  id: string; field: HrCorrectionField; newValue: string; note: string | null; status: HrCorrectionStatus;
  createdAt: string; decidedAt: string | null; decisionNote: string | null;
};
export type HrMyCorrectionsReply = { items: HrMyCorrection[] };

/** HR's Requests list: who, which field, what it is now and what is asked. */
export type HrCorrectionRow = HrMyCorrection & {
  staffId: string; staffCode: string; fullName: string; currentValue: string | null;
  decidedBy: { userId: string; name: string } | null;
};
export type HrCorrectionsReply = { items: HrCorrectionRow[] };
