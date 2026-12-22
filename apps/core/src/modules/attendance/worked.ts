import { and, gte, inArray, lte } from "drizzle-orm";
import { attDays, attHolidays, attStaff } from "../../kernel/db/schema";
import { rosterSlots } from "./reads";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * #1236 (HR-9) — WHAT THE MACHINE SAYS A PERSON WORKED ON A DAY, for overtime and comp off (`modules/hr`,
 * through this module's index). Only days the machine has a row for. No times of punches, no name.
 *
 * `hours` is null when the day cannot be measured: one punch, or no check-out. `off` is the attendance
 * roster's day off or the machine's own word for one; `holiday` is the roster's, the holiday list's (everyone's,
 * or the person's department's, unless that department works it) or the machine's word.
 */
export type WorkedDay = {
  pin: string; date: string; hours: number | null;
  /** The rostered shift, `HH:MM`, or null when the roster has no times. */
  start: string | null; end: string | null;
  off: boolean; holiday: boolean;
  /** bioattend has closed the day: it will not change. */
  locked: boolean;
};

/** Keyed `pin|date`. */
export async function workedDays(exec: Db | Tx, pins: readonly string[], from: string, to: string): Promise<Map<string, WorkedDay>> {
  const out = new Map<string, WorkedDay>();
  if (pins.length === 0) return out;
  const db = exec as Db;
  const days = await db.select({ pin: attDays.pin, date: attDays.date, lastOut: attDays.lastOut, hours: attDays.hoursWorked, status: attDays.status, locked: attDays.locked })
    .from(attDays).where(and(inArray(attDays.pin, [...pins]), gte(attDays.date, from), lte(attDays.date, to)));
  if (days.length === 0) return out;
  const slots = await rosterSlots(db, pins, from, to);
  const holidays = await db.select({ date: attHolidays.date, dept: attHolidays.dept, cancelled: attHolidays.cancelled }).from(attHolidays)
    .where(and(gte(attHolidays.date, from), lte(attHolidays.date, to)));
  const depts = new Map((await db.select({ pin: attStaff.pin, dept: attStaff.dept }).from(attStaff).where(inArray(attStaff.pin, [...pins]))).map((s) => [s.pin, s.dept]));
  for (const d of days) {
    const slot = slots.get(`${d.pin}|${d.date}`);
    const dept = depts.get(d.pin) ?? null;
    const listed = holidays.filter((h) => h.date === d.date);
    const works = listed.some((h) => h.cancelled && h.dept !== null && h.dept === dept);
    const measured = d.hours !== null && d.status !== "single_punch" && !(d.hours === 0 && d.lastOut === null);
    out.set(`${d.pin}|${d.date}`, {
      pin: d.pin, date: d.date, hours: measured ? d.hours : null, start: slot?.start ?? null, end: slot?.end ?? null,
      off: slot?.off === true || d.status === "weekly_off" || d.status === "worked_on_off_day",
      holiday: (slot?.holiday ?? null) !== null || d.status === "holiday" || d.status === "worked_on_holiday"
        || (!works && listed.some((h) => !h.cancelled && (h.dept === null || h.dept === dept))),
      locked: d.locked,
    });
  }
  return out;
}
