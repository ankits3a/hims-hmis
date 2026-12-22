import { z } from "zod";
import { HR_EMPLOYMENT_TYPES } from "./hr-staff";

/**
 * #1180 HR-2 — leave balances per person and kind of leave, kept as a ledger (`hr_leave_ledger`), under
 * dated rules (`hr_leave_rules`). Every date is an IST calendar date (`YYYY-MM-DD`). Days are numbers in
 * steps of 0.5; a balance is the sum of the person's rows and may be negative (leave beyond the balance).
 */
export const HR_LEAVE_KINDS = ["EL", "CL", "ML", "academic"] as const;
export type HrLeaveKind = (typeof HR_LEAVE_KINDS)[number];
/** #1236 HR-9 — what the ledger holds: the four entitlements above, and comp off, which is EARNED (no rule, no opening balance). */
export const HR_LEDGER_KINDS = [...HR_LEAVE_KINDS, "comp_off"] as const;
export type HrLedgerKind = (typeof HR_LEDGER_KINDS)[number];

/** English names, for the drawer and My leave. ML is shown as "Sick leave" (policy section 8). */
export const HR_LEAVE_KIND_NAMES: Record<HrLedgerKind, string> = {
  EL: "Earned leave", CL: "Casual leave", ML: "Sick leave", academic: "Academic leave", comp_off: "Comp off",
};

export const HR_LEAVE_SOURCES = [
  "opening", "accrual", "year_credit", "carry_forward", "lapse", "taken", "returned", "adjustment", "encash_list", "earned",
] as const;
export type HrLeaveSource = (typeof HR_LEAVE_SOURCES)[number];

export const HR_LEAVE_ACCRUALS = ["monthly", "yearly"] as const;
export type HrLeaveAccrual = (typeof HR_LEAVE_ACCRUALS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A number of days in steps of 0.5. */
const halfDays = z.number().finite().refine((n) => Number.isInteger(n * 2), { message: "days come in steps of 0.5" });

/** `POST /hr/leave/rules` — a new dated rule. There is no edit: a change is a later row. */
export const hrLeaveRuleBody = z.object({
  employmentType: z.enum(HR_EMPLOYMENT_TYPES),
  kind: z.enum(HR_LEAVE_KINDS),
  daysPerYear: halfDays.refine((n) => n >= 0 && n <= 365),
  accrual: z.enum(HR_LEAVE_ACCRUALS),
  carryForwardCap: halfDays.refine((n) => n >= 0 && n <= 999).nullable(),
  usableAfterMonths: z.number().int().min(0).max(120).default(0),
  effectiveFrom: isoDate,
}).strict();
export type HrLeaveRuleBody = z.infer<typeof hrLeaveRuleBody>;

/** `POST /hr/staff/:id/leave/adjust` — a correction by HR. The reason stays on the row, never in the event. */
export const hrLeaveAdjustBody = z.object({
  kind: z.enum(HR_LEDGER_KINDS),
  days: halfDays.refine((n) => n !== 0 && Math.abs(n) <= 365, { message: "between -365 and 365, not 0" }),
  reason: z.string().trim().min(1).max(300),
}).strict();
export type HrLeaveAdjustBody = z.infer<typeof hrLeaveAdjustBody>;

/** `POST /hr/leave/opening-balances` — lines `staff code,kind,days[,reason]`; a first line naming "kind" is a header. */
export const hrLeaveOpeningBody = z.object({
  csv: z.string().max(200_000),
  dryRun: z.boolean(),
  /** The reason written on a line that names none. Default "Opening balance". */
  reason: z.string().trim().min(1).max(300).optional(),
}).strict();
export type HrLeaveOpeningBody = z.infer<typeof hrLeaveOpeningBody>;

/** `POST /hr/me/leave/preview` — any kind of leave a person may ask for; untracked kinds answer 0 beyond. */
export const hrLeavePreviewBody = z.object({ kind: z.string().min(1).max(32), from: isoDate, to: isoDate }).strict();
export type HrLeavePreviewBody = z.infer<typeof hrLeavePreviewBody>;

export type HrLeaveRuleView = {
  id: string; employmentType: string; kind: HrLeaveKind; daysPerYear: number; accrual: HrLeaveAccrual;
  carryForwardCap: number | null; usableAfterMonths: number; effectiveFrom: string;
};

/**
 * One kind's balance on `asOf`: `balance` sums the rows dated on or before it; `booked` is approved leave
 * dated after it (positive days); `available` = balance − booked. `usableFrom` is set while the rule's
 * "usable after N months of service" has not yet passed (EL in the first six months).
 */
export type HrLeaveBalance = {
  kind: HrLedgerKind; name: string; balance: number; booked: number; available: number; usableFrom: string | null;
};

export type HrLeaveEntry = {
  id: string; kind: HrLedgerKind; onDate: string; days: number; source: HrLeaveSource; absenceId: string | null;
  period: string | null; by: { userId: string; name: string } | null; reason: string | null; createdAt: string;
};

export type HrStaffLeaveReply = { staffId: string; asOf: string; balances: HrLeaveBalance[]; ledger: HrLeaveEntry[] };
export type HrMyLeaveReply = { linked: false; balances: [] } | { linked: true; staffId: string; asOf: string; balances: HrLeaveBalance[] };
export type HrLeavePreviewReply = { days: number; balance: number | null; beyondBalanceDays: number };
export type HrBeyondBalanceReply = { items: { absenceId: string; beyondBalanceDays: number }[] };

/** The excess above the EL carry-forward cap at the close of `year`, for payroll to encash in the January after. */
export type HrEncashListReply = { year: number; items: { staffId: string; staffCode: string; fullName: string; days: number }[] };

/** Days of leave below zero attributable to `month` (by the leave's first day), per person. */
export type HrUnpaidReply = {
  month: string;
  items: { staffId: string; staffCode: string; fullName: string; days: number; kinds: { kind: HrLedgerKind; days: number }[] }[];
};

export const HR_LEAVE_OPENING_ERRORS = ["bad_line", "unknown_staff", "bad_kind", "bad_days", "duplicate_line", "opening_exists"] as const;
export type HrLeaveOpeningError = (typeof HR_LEAVE_OPENING_ERRORS)[number];
export type HrLeaveOpeningReply = {
  dryRun: boolean;
  planned: { line: number; staffId: string; staffCode: string; kind: HrLeaveKind; days: number; reason: string }[];
  errors: { line: number; code: HrLeaveOpeningError; staffCode: string | null }[];
  written: number;
};
