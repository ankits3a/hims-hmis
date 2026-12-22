import type { HrOvertimeWhy } from "@hmis/contracts";
import type { WorkedDay } from "../attendance";

/**
 * HR-9 (#1236) — THE HOURS, in whole minutes (the machine sends hours as a decimal: 8.83 is 8 h 50 min).
 * Pure; read by the month list (`overtime.ts`) and the comp-off job (`comp-off.ts`).
 */
/** The length of a shift the attendance roster has no times for. */
export const DEFAULT_SHIFT_MINUTES = 8 * 60;
const CLOCK = /^(\d{1,2}):(\d{2})/;
const minutesOf = (clock: string | null): number | null => {
  const m = clock === null ? null : CLOCK.exec(clock);
  return m === null || Number(m[1]) > 24 || Number(m[2]) > 59 ? null : Number(m[1]) * 60 + Number(m[2]);
};

/** A shift that ends at or before its start ends the next day (20:00–08:00 is 12 hours, 08:00–08:00 is 24). */
export function shiftMinutes(start: string | null, end: string | null): number {
  const a = minutesOf(start), b = minutesOf(end);
  if (a === null || b === null) return DEFAULT_SHIFT_MINUTES;
  return b > a ? b - a : b - a + 24 * 60;
}
export const workedMinutes = (hours: number | null): number | null => (hours === null ? null : Math.round(hours * 60));

/** Payable = the smaller of approved and worked beyond the shift, in half hours rounded down; and why it is 0. */
export function payableOf(approvedHours: number, day: Pick<WorkedDay, "hours" | "start" | "end"> | undefined, hasPin: boolean): {
  workedBeyondHours: number | null; payableHours: number; why: HrOvertimeWhy | null;
} {
  const none = (why: HrOvertimeWhy, beyond: number | null = null) => ({ workedBeyondHours: beyond, payableHours: 0, why });
  if (!hasPin) return none("no_pin");
  if (day === undefined) return none("no_day");
  const worked = workedMinutes(day.hours);
  if (worked === null) return none("no_hours");
  const extra = worked - shiftMinutes(day.start, day.end);
  if (extra <= 0) return none("not_beyond_shift", 0);
  const beyond = Math.round((extra / 60) * 100) / 100;
  if (extra < 30) return none("under_half_hour", beyond);
  return { workedBeyondHours: beyond, payableHours: Math.floor(Math.min(approvedHours * 60, extra) / 30) / 2, why: null };
}
