import { z } from "zod";
import { HR_LEDGER_KINDS } from "./hr-leave";

/**
 * #1236 HR-9 — overtime approved by the person's department decider, and comp off for work on a weekly off
 * or a holiday. HOURS and DAYS for the outsourced payroll team, never money. Every date is an IST calendar
 * date (`YYYY-MM-DD`). Server: `apps/core/src/modules/hr/overtime.ts` and `comp-off.ts`.
 */
export const HR_OVERTIME_MAX_HOURS = 12;
/** A request may be entered this many days ahead. */
export const HR_OVERTIME_AHEAD_DAYS = 30;
/** An approval is accepted until the end of this many IST days after the shift date (owner 2026-12-22). */
export const HR_OVERTIME_APPROVE_DAYS = 3;
/** The last day to use a comp off is this many days after the day worked (owner 2026-12-22). */
export const HR_COMP_OFF_DAYS = 60;

export const HR_OVERTIME_STATUSES = ["requested", "approved", "declined", "cancelled"] as const;
export type HrOvertimeStatus = (typeof HR_OVERTIME_STATUSES)[number];

/** Owner 2026-12-22: nurses, technicians, support and office staff earn overtime; doctors, faculty, residents and managers do not. */
export const HR_OVERTIME_GRADES: readonly string[] = ["staff_nurse", "technician", "pharmacist", "admin", "support"];
const OVERTIME_TYPES: readonly string[] = ["permanent", "fixed_term"];
export function earnsOvertimeByDefault(grade: string | null, employmentType: string): boolean {
  return grade !== null && HR_OVERTIME_GRADES.includes(grade) && OVERTIME_TYPES.includes(employmentType);
}
/** HR's yes or no on the job; empty means the default. */
export function earnsOvertime(job: { grade: string | null; employmentType: string; earnsOvertime?: boolean | null }): boolean {
  return job.earnsOvertime ?? earnsOvertimeByDefault(job.grade, job.employmentType);
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hours = z.number().min(0.5).max(HR_OVERTIME_MAX_HOURS).refine((n) => Number.isInteger(n * 2), { message: "hours come in steps of 0.5" });
const reason = z.string().trim().min(1).max(300);

/** `POST /hr/me/overtime` — my own request. */
export const hrOvertimeAskBody = z.object({ onDate: isoDate, hours, reason }).strict();
export type HrOvertimeAskBody = z.infer<typeof hrOvertimeAskBody>;
/** `POST /hr/overtime` — a decider enters one for a person, which approves it. */
export const hrOvertimeEnterBody = z.object({ staffId: z.string().min(1).max(40), onDate: isoDate, hours, reason }).strict();
export type HrOvertimeEnterBody = z.infer<typeof hrOvertimeEnterBody>;
/** `POST /hr/overtime/:id/decide` — declining needs a note, which the person reads. */
export const hrOvertimeDecideBody = z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional() }).strict();
export type HrOvertimeDecideBody = z.infer<typeof hrOvertimeDecideBody>;

export const HR_OVERTIME_SHOW = ["approved", "waiting", "declined", "comp_off"] as const;
export type HrOvertimeShow = (typeof HR_OVERTIME_SHOW)[number];
/** `GET /hr/overtime` and `GET /hr/overtime/csv`. */
export const hrOvertimeQuery = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  q: z.string().trim().max(80).optional(),
  departmentId: z.string().min(1).max(40).optional(),
  show: z.enum(HR_OVERTIME_SHOW).optional(),
});
export type HrOvertimeQuery = z.infer<typeof hrOvertimeQuery>;

export type HrMyOvertimeItem = {
  id: string; onDate: string; hours: number; reason: string; status: HrOvertimeStatus;
  declineNote: string | null; decidedBy: string | null; canCancel: boolean;
};
export type HrMyOvertimeReply = { linked: boolean; earns: boolean; items: HrMyOvertimeItem[] };

export type HrOvertimeToDecide = {
  id: string; staffId: string; name: string; department: string | null; onDate: string; hours: number; reason: string; requestedAt: string;
  /** The last IST day an approval is accepted; `canApprove` is false once it has passed (declining stays open). */
  approveBy: string; canApprove: boolean;
};
export type HrOvertimeToDecideReply = { items: HrOvertimeToDecide[] };
export type HrOvertimePeopleReply = { items: { staffId: string; staffCode: string; fullName: string }[] };
export type HrOvertimeActReply = { id: string; status: HrOvertimeStatus };

/** Why the payable hours of a row are 0. */
export const HR_OVERTIME_WHY = [
  "waiting", "not_approved_in_time", "no_pin", "no_day", "no_hours", "not_beyond_shift", "under_half_hour",
] as const;
export type HrOvertimeWhy = (typeof HR_OVERTIME_WHY)[number];

/**
 * What a comp-off row of the month is: a row of the leave ledger, in its own sign. `lapse_reversed` gives a lapsed
 * day back (a leave inside the 60 days that was approved after them).
 */
export type HrCompOffStatus = "earned" | "taken" | "lapsed" | "lapse_reversed" | "adjusted";
/** One line of the month: an overtime request (hours), or a movement of comp off (days). */
export type HrOvertimeRow = {
  id: string; kind: "overtime" | "comp_off"; staffId: string; staffCode: string; fullName: string; departmentName: string | null;
  onDate: string; status: Exclude<HrOvertimeStatus, "cancelled"> | HrCompOffStatus;
  /** The hours asked for (approved, once approved). */
  hours: number | null;
  /** What the machine shows beyond the shift's length, in hours; null when it cannot be told. */
  workedBeyondHours: number | null;
  payableHours: number | null;
  /** Signed: earned +1, taken -1. */
  compOffDays: number | null; why: HrOvertimeWhy | null;
};
export type HrOvertimeMonthReply = {
  month: string; departments: { id: string; name: string }[];
  /** Days taken and lapsed are counted as positive days; adjusted keeps its sign. */
  totals: { payableHours: number; waiting: number; compOffEarned: number; compOffTaken: number; compOffLapsed: number; compOffAdjusted: number };
  rows: HrOvertimeRow[];
};

/** The ledger kind comp off is kept under (`hr_leave_ledger`). */
export const HR_COMP_OFF = "comp_off" satisfies (typeof HR_LEDGER_KINDS)[number];
