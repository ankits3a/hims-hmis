import { z } from "zod";

/**
 * #1183 HR-5 — HR letters printed from the staff record, with a numbered register (`hr_letters`).
 *
 * Number: `HR/<code>/<yyyy>/<seq>` — the sequence per kind per IST year of issue, four digits
 * (`HR/APT/2026/0001`). Re-issuing a kind to the same person makes a new number and marks the earlier
 * letter superseded. A letter is rendered from its stored snapshot (`fields`), never from today's record.
 *
 * `monthlyGross` (whole rupees) is typed by HR for an appointment letter only — payroll is outsourced and
 * HMIS holds no salary. It lives only in that letter's snapshot, which goes only to `hr.staff.manage`.
 */
export const HR_LETTER_KINDS = ["appointment", "confirmation", "relieving", "experience"] as const;
export type HrLetterKind = (typeof HR_LETTER_KINDS)[number];

export const HR_LETTER_CODES: Record<HrLetterKind, string> = { appointment: "APT", confirmation: "CNF", relieving: "REL", experience: "EXP" };
export const HR_LETTER_NAMES: Record<HrLetterKind, string> = {
  appointment: "Appointment letter", confirmation: "Confirmation of probation", relieving: "Relieving letter", experience: "Experience certificate",
};

/** `POST /hr/staff/:id/letters`. `monthlyGross` is required for an appointment letter and refused for the others. */
export const hrLetterIssueBody = z.object({
  kind: z.enum(HR_LETTER_KINDS),
  monthlyGross: z.number().int().positive().max(100_000_000).optional(),
}).strict();
export type HrLetterIssueBody = z.infer<typeof hrLetterIssueBody>;

export const HR_LETTER_FORMATS = ["html", "pdf"] as const;
export type HrLetterFormat = (typeof HR_LETTER_FORMATS)[number];
/** `GET /hr/letters/:id/print?format=html|pdf` (default html). */
export const hrLetterPrintQuery = z.object({ format: z.enum(HR_LETTER_FORMATS).default("html") }).strict();

/** Everything a letter prints, frozen at issue. Dates are IST calendar dates. Fields a kind does not print are null. */
export type HrLetterFields = {
  letterDate: string;
  fullName: string;
  staffCode: string;
  designation: string | null;
  grade: string | null;
  departmentName: string | null;
  employmentType: string;
  joiningDate: string;
  probationEndsOn: string | null;
  contractEndsOn: string | null;
  confirmedOn: string | null;
  lastWorkingDay: string | null;
  workingHours: string | null;
  leaveSummary: string | null;
  noticePeriod: string | null;
  placeOfWork: string | null;
  monthlyGross: number | null;
  signatory: { name: string; title: string };
};

export type HrLetterRow = {
  id: string;
  number: string;
  kind: HrLetterKind;
  issuedOn: string;
  issuedBy: { userId: string; name: string } | null;
  /** The letter that replaced this one, or null while it is the one in force. */
  supersededBy: string | null;
  /** Only for `hr.staff.manage` holders: an appointment letter's snapshot carries the pay figure. */
  fields?: HrLetterFields;
};
export type HrLettersReply = { letters: HrLetterRow[] };
export type HrLetterIssueReply = { id: string; number: string };
/** The rendered letter: self-contained A4 HTML the browser prints, or saves as PDF (`format: pdf`). */
export type HrLetterDocument = { html: string; title: string; page: { widthMm: number; heightMm: number | null }; format: HrLetterFormat };
