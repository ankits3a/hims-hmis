import { z } from "zod";

/**
 * #1184 HR-6 — CONFIDENTIAL STAFF-RELATIONS CASE FILES: grievances, POSH complaints (the Internal Committee),
 * discipline. Each kind has its own permission and its own readers; nothing about a case reaches the staff
 * record, its history, My HR, search, exports or a notice's words.
 *
 * Number: `GR/<yyyy>/<seq>`, `IC/<yyyy>/<seq>`, `DC/<yyyy>/<seq>` — the sequence per kind per IST year of
 * opening, four digits. The status is the last step recorded; a step out of the order below is refused.
 */
export const HR_CASE_KINDS = ["grievance", "posh", "discipline"] as const;
export type HrCaseKind = (typeof HR_CASE_KINDS)[number];

export const HR_CASE_CODES: Record<HrCaseKind, string> = { grievance: "GR", posh: "IC", discipline: "DC" };
export const HR_CASE_PERMISSIONS: Record<HrCaseKind, string> = {
  grievance: "hr.grievance.manage", posh: "hr.posh.manage", discipline: "hr.discipline.manage",
};

/** Every step of each kind. The FIRST is written by opening the case and is never offered as a next step. */
export const HR_CASE_STEPS = {
  grievance: ["received", "acknowledged", "decided", "referred", "closed"],
  posh: ["received", "inquiry", "report", "employer_action", "closed"],
  discipline: ["charge_issued", "reply_received", "no_reply", "inquiry", "findings", "decision", "appeal_decided", "closed"],
} as const satisfies Record<HrCaseKind, readonly string[]>;
export type HrCaseStep = (typeof HR_CASE_STEPS)[HrCaseKind][number];

/** From each status, the steps that may come next (the order the law and the policy set). */
const NEXT: Record<HrCaseKind, Record<string, readonly string[]>> = {
  grievance: { received: ["acknowledged"], acknowledged: ["decided"], decided: ["closed", "referred"], referred: ["closed"], closed: [] },
  posh: { received: ["inquiry"], inquiry: ["report"], report: ["employer_action"], employer_action: ["closed"], closed: [] },
  discipline: {
    charge_issued: ["reply_received", "no_reply"], reply_received: ["inquiry"], no_reply: ["inquiry"], inquiry: ["findings"],
    findings: ["decision"], decision: ["appeal_decided", "closed"], appeal_decided: ["closed"], closed: [],
  },
};

/** The steps that may follow `status` — the server's order check and the web's "Add step" list are this one table. */
export function nextCaseSteps(kind: HrCaseKind, status: string): string[] {
  return [...(NEXT[kind][status] ?? [])];
}

/** The clocks a case can run. `nextDue` names the one that runs at its status, if any. */
export const HR_CASE_CLOCKS = ["decide_by", "inquiry_by", "action_by", "reply_due", "appeal_until"] as const;
export type HrCaseClock = (typeof HR_CASE_CLOCKS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const words = z.string().trim().min(1).max(2000);

/** `POST /hr/cases`. A grievance and a POSH complaint name the complainant; a late one needs `lateReason`. */
export const hrCaseOpenBody = z.object({
  kind: z.enum(HR_CASE_KINDS),
  subjectStaffId: z.string().min(1),
  complainantStaffId: z.string().min(1).optional(),
  incidentOn: isoDate,
  text: words,
  lateReason: z.string().trim().min(1).max(500).optional(),
}).strict();
export type HrCaseOpenBody = z.infer<typeof hrCaseOpenBody>;

/** `POST /hr/cases/:id/steps`. `onDate` is an IST date, not in the future and not before the last step. */
export const hrCaseStepBody = z.object({ step: z.string().min(1).max(40), onDate: isoDate, text: words }).strict();
export type HrCaseStepBody = z.infer<typeof hrCaseStepBody>;

/** `GET /hr/cases?kind=&status=&dueSoon=true&asOf=`. Due soon: an open case whose running clock falls within 7 days of `asOf`, or before it. */
export const hrCaseListQuery = z.object({
  kind: z.enum(HR_CASE_KINDS),
  status: z.string().min(1).max(40).optional(),
  dueSoon: z.enum(["true", "false"]).optional(),
  asOf: isoDate.optional(),
}).strict();
export type HrCaseListQuery = z.infer<typeof hrCaseListQuery>;

export const HR_CASE_DUE_SOON_DAYS = 7;

export type HrCaseRow = {
  id: string; kind: HrCaseKind; number: string; status: string; openedOn: string; incidentOn: string; closedOn: string | null;
  nextDue: { clock: HrCaseClock; date: string } | null;
  dueSoon: boolean;
};
export type HrCaseListReply = { asOf: string; cases: HrCaseRow[] };

export type HrCasePerson = { staffId: string; fullName: string; staffCode: string };
export type HrCaseStepView = { id: string; step: string; onDate: string; by: { userId: string; name: string } | null; text: string; createdAt: string };
export type HrCaseView = HrCaseRow & {
  subject: HrCasePerson; complainant: HrCasePerson | null;
  decideBy: string | null; inquiryBy: string | null; actionBy: string | null; replyDue: string | null; appealUntil: string | null;
  lateReason: string | null;
  steps: HrCaseStepView[];
  nextSteps: string[];
};

/** `GET /hr/cases/people` — the names a case holder picks from (any of the three permissions). Not-left staff only. */
export type HrCasePeopleReply = { people: { id: string; fullName: string; staffCode: string }[] };
