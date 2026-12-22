import { isNotNull } from "drizzle-orm";
import { HR_COMP_OFF } from "@hmis/contracts";
import { hrStaff } from "../../kernel/db/schema";
import { withTx } from "../../kernel/db/client";
import { workedDays } from "../attendance";
import { lapsesDue } from "./comp-off-lots";
import { addDays, istDate } from "./dates";
import { HR_LEAVE_ACTOR, entriesOf, hospitalHolidays, writeEntry } from "./leave";
import { shiftMinutes, workedMinutes } from "./overtime-hours";
import { jobsOf } from "./staff";
import type { WorkedDay } from "../attendance";
import type { Db } from "../../kernel/db/client";

/**
 * HR-9 (#1236) — COMP OFF EARNED AND LAPSED, the worker's daily job (`runCompOff`, `kernel/worker/jobs.ts`).
 * Both halves write only through `writeEntry` with a `period`, so a second run writes nothing.
 */

/** Who earns a comp off (owner 2026-12-22 / DECIDED). Guest consultants, outsourced and unconfirmed types do not. */
const EARNING_TYPES: readonly string[] = ["permanent", "fixed_term", "resident", "intern"];
/** The days over that each run reads, so late punches are picked up. */
export const COMP_OFF_LOOK_BACK_DAYS = 7;
const HALF_DAY_MINUTES = 4 * 60;

/** A full shift on a day off or a holiday earns 1, four hours or more 0.5, less nothing. */
export function compOffEarned(day: Pick<WorkedDay, "hours" | "start" | "end">): 0 | 0.5 | 1 {
  const minutes = workedMinutes(day.hours);
  if (minutes === null) return 0;
  if (minutes >= shiftMinutes(day.start, day.end)) return 1;
  return minutes >= HALF_DAY_MINUTES ? 0.5 : 0;
}

async function earn(db: Db, today: string): Promise<number> {
  const from = addDays(today, -COMP_OFF_LOOK_BACK_DAYS);
  const to = addDays(today, -1);
  const staff = await db.select({ id: hrStaff.id, pin: hrStaff.attendancePin, joiningDate: hrStaff.joiningDate, lastWorkingDay: hrStaff.lastWorkingDay })
    .from(hrStaff).where(isNotNull(hrStaff.attendancePin));
  const days = await workedDays(db, staff.map((s) => s.pin!), from, to);
  const holidays = await hospitalHolidays(db, from, to);
  let earned = 0;
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const jobs = await jobsOf(db, staff.map((s) => s.id), date);
    for (const s of staff) {
      const day = days.get(`${s.pin!}|${date}`);
      if (day === undefined || !(day.off || day.holiday || holidays.has(date))) continue;
      if (date < s.joiningDate || (s.lastWorkingDay !== null && date > s.lastWorkingDay)) continue;
      if (!EARNING_TYPES.includes(jobs.get(s.id)?.employmentType ?? "")) continue;
      const amount = compOffEarned(day);
      // One row per date, never corrected: a short day waits until the machine has settled it (a night shift's
      // own row is complete only after the attendance sync's next nightly re-read).
      if (amount === 0 || (amount === 0.5 && !day.locked && date >= to)) continue;
      const wrote = await withTx(db, (tx) => writeEntry(tx, HR_LEAVE_ACTOR, { staffId: s.id, kind: HR_COMP_OFF, onDate: date, days: amount, source: "earned", period: date }));
      if (wrote !== null) earned += 1;
    }
  }
  return earned;
}

async function lapse(db: Db, today: string): Promise<number> {
  const all = (await entriesOf(db, null)).filter((e) => e.kind === HR_COMP_OFF);
  let lapsed = 0;
  for (const staffId of new Set(all.map((e) => e.staffId))) {
    for (const l of lapsesDue(all.filter((e) => e.staffId === staffId), today)) {
      const reason = l.back ? "Comp off used in time: the lapse is taken back" : "Comp off not used within 60 days";
      const wrote = await withTx(db, (tx) => writeEntry(tx, HR_LEAVE_ACTOR, { staffId, kind: HR_COMP_OFF, onDate: l.onDate, days: l.days, source: "lapse", period: l.period, reason }));
      if (wrote !== null) lapsed += 1;
    }
  }
  return lapsed;
}

export async function runCompOff(db: Db, now: Date = new Date()): Promise<{ earned: number; lapsed: number }> {
  const today = istDate(now);
  const earned = await earn(db, today);
  return { earned, lapsed: await lapse(db, today) };
}
