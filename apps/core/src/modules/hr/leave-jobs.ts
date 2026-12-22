import { rosterAbsenceApproved, rosterAbsenceCancelled } from "../roster";
import { withTx } from "../../kernel/db/client";
import { addDays, addMonths, daysBetween, istDate } from "./dates";
import {
  HR_LEAVE_ACTOR, allRules, balanceAt, countLeaveDays, entriesOf, floorHalf, isTrackedKind, leaveStaffAll, leaveStaffOfUser, roundHalf,
  ruleFor, seedLeaveRules, takenRowOf, typeOn, writeEntry,
} from "./leave";
import { jobsOf } from "./staff";
import type { Actor, HrLedgerKind } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { DispatchedEvent, Handler } from "../../kernel/events/subscriptions";
import type { LeaveRule, LeaveStaff } from "./leave";

/**
 * HR-2 (#1180) — THE TWO LEAVE JOBS AND THE ROSTER CONSUMER.
 *
 * Both jobs are `dailyIst` (`kernel/worker/jobs.ts`) and do work only on their day: `accrueLeave` on the
 * 1st of a month at 01:00 IST, `closeLeaveYear` on 1 January at 02:00 IST. Each writes through `writeEntry`
 * with a `period`, so a second run — a restart, a manual re-run — writes nothing.
 */

const lastDayOfMonth = (monthStart: string): string => addDays(addMonths(monthStart, 1), -1);

/**
 * MONTHLY ACCRUAL, for the month before `now`'s IST date. Everyone employed on any day of that month whose
 * type has a MONTHLY rule (in force on the month's last day) is credited `days_per_year / 12` rounded to
 * 0.5 — pro rata to the days employed when they joined or left within the month, rounded DOWN to 0.5.
 * The row is dated the 1st it is credited on; `period` is the month credited ('2027-01').
 */
export async function accrueLeave(db: Db, now: Date = new Date()): Promise<{ ran: boolean; credited: number }> {
  const today = istDate(now);
  if (today.slice(8) !== "01") return { ran: false, credited: 0 };
  await seedLeaveRules(db);
  const monthStart = addMonths(today, -1);
  const monthEnd = lastDayOfMonth(monthStart);
  const daysInMonth = Number(monthEnd.slice(8));
  const period = monthStart.slice(0, 7);
  const rules = (await allRules(db)).filter((r) => r.accrual === "monthly");
  const staff = (await leaveStaffAll(db)).filter((s) => s.joiningDate <= monthEnd && (s.lastWorkingDay === null || s.lastWorkingDay >= monthStart));
  const jobs = await jobsOf(db, staff.map((s) => s.id), monthEnd);
  let credited = 0;
  for (const s of staff) {
    const type = jobs.get(s.id)?.employmentType ?? null;
    const first = s.joiningDate > monthStart ? s.joiningDate : monthStart;
    const last = s.lastWorkingDay !== null && s.lastWorkingDay < monthEnd ? s.lastWorkingDay : monthEnd;
    const employed = daysBetween(first, last) + 1;
    for (const kind of ["EL", "CL", "ML", "academic"] as const) {
      const rule = ruleFor(rules, type, kind, monthEnd);
      if (rule === null) continue;
      const monthly = roundHalf(rule.daysPerYear / 12);
      const days = employed >= daysInMonth ? monthly : floorHalf((monthly * employed) / daysInMonth);
      if (days <= 0) continue;
      const wrote = await withTx(db, (tx) => writeEntry(tx, HR_LEAVE_ACTOR, { staffId: s.id, kind, onDate: today, days, source: "accrual", period }));
      if (wrote !== null) credited += 1;
    }
  }
  return { ran: true, credited };
}

/**
 * THE YEAR'S YEARLY CREDITS for one person: each kind whose rule (in force on `from`) is YEARLY gets its
 * `days_per_year` — pro rata from `from` to 31 December, rounded down to 0.5, when `from` is after 1 January.
 * `period` is the year, so the join path and the 1 January job never both credit it.
 */
export async function creditYearFor(tx: Tx, actor: Actor, s: { id: string }, year: number, from: string, rules?: readonly LeaveRule[]): Promise<number> {
  const all = (rules ?? await allRules(tx)).filter((r) => r.accrual === "yearly");
  const type = await typeOn(tx, s.id, from);
  const jan1 = `${String(year)}-01-01`;
  const dec31 = `${String(year)}-12-31`;
  const daysInYear = daysBetween(jan1, dec31) + 1;
  const remaining = daysBetween(from, dec31) + 1;
  let written = 0;
  for (const kind of ["EL", "CL", "ML", "academic"] as const) {
    const rule = ruleFor(all, type, kind, from);
    if (rule === null) continue;
    const days = from <= jan1 ? rule.daysPerYear : floorHalf((rule.daysPerYear * remaining) / daysInYear);
    if (days <= 0) continue;
    if (await writeEntry(tx, actor, { staffId: s.id, kind, onDate: from, days, source: "year_credit", period: String(year) }) !== null) written += 1;
  }
  return written;
}

/**
 * Called when a record is created or its employment type changes: a person who joins (or first gets a type
 * with yearly rules) in the CURRENT year or later is credited pro rata for the rest of that year. A record
 * for somebody who joined in an earlier year is not: their balance comes in as an opening balance.
 */
export async function creditOnJoin(tx: Tx, actor: Actor, staffId: string, from: string, today: string): Promise<void> {
  const year = Number(from.slice(0, 4));
  if (year < Number(today.slice(0, 4))) return;
  await creditYearFor(tx, actor, { id: staffId }, year, from);
}

/**
 * Closes `closing` (31 December) for one person. For each kind their type has a rule for on that date:
 * - a balance BELOW zero is cleared by a `lapse` row of the deficit: those days were counted unpaid in their
 *   month (`/hr/leave/unpaid`), so carrying them into the new year would charge them twice;
 * - a rule with no carry-forward cap (CL, academic) lapses the whole balance;
 * - a capped kind (EL 30, ML 30) lapses the excess above the cap; for EL the excess also goes on the
 *   encash list (an `encash_list` row of 0 days whose reason names it, beside the lapse that holds the days).
 * Kinds the type has no rule for (a hand adjustment for an intern) are left for HR.
 */
async function closeYearFor(tx: Tx, s: LeaveStaff, closing: number, rules: readonly LeaveRule[]): Promise<void> {
  const dec31 = `${String(closing)}-12-31`;
  const type = (await jobsOf(tx, [s.id], dec31)).get(s.id)?.employmentType ?? null;
  if (type === null) return;
  const entries = await entriesOf(tx, [s.id]);
  const period = String(closing);
  for (const kind of ["EL", "CL", "ML", "academic"] as const) {
    const rule = ruleFor(rules, type, kind, dec31);
    if (rule === null) continue;
    const balance = balanceAt(entries, kind, dec31);
    const lapse = (days: number, reason: string): Promise<string | null> =>
      writeEntry(tx, HR_LEAVE_ACTOR, { staffId: s.id, kind, onDate: dec31, days, source: "lapse", period, reason });
    if (balance < 0) {
      await lapse(-balance, `Deficit cleared at the close of ${period}; counted unpaid in its month`);
    } else if (rule.carryForwardCap === null) {
      if (balance > 0) await lapse(-balance, `Lapsed at the close of ${period}`);
    } else if (balance > rule.carryForwardCap) {
      const excess = roundHalf(balance - rule.carryForwardCap);
      await lapse(-excess, `Above the carry-forward cap of ${String(rule.carryForwardCap)} at the close of ${period}`);
      if (kind === "EL") {
        await writeEntry(tx, HR_LEAVE_ACTOR, { staffId: s.id, kind, onDate: dec31, days: 0, source: "encash_list", period, reason: `excess ${String(excess)}` });
      }
    }
  }
}

/**
 * YEAR END, on 1 January IST only: for every person not yet left, close the year that ended (above) and
 * credit the yearly kinds of the new one (in full, or pro rata from a joining date still ahead).
 */
export async function closeLeaveYear(db: Db, now: Date = new Date()): Promise<{ ran: boolean; people: number }> {
  const today = istDate(now);
  if (today.slice(5) !== "01-01") return { ran: false, people: 0 };
  await seedLeaveRules(db);
  const year = Number(today.slice(0, 4));
  const rules = await allRules(db);
  const staff = await leaveStaffAll(db, "not_left");
  for (const s of staff) {
    await withTx(db, async (tx) => {
      await closeYearFor(tx, s, year - 1, rules);
      await creditYearFor(tx, HR_LEAVE_ACTOR, s, year, s.joiningDate > today ? s.joiningDate : today, rules);
    });
  }
  return { ran: true, people: staff.length };
}

// ─────────────────────────────────────────── the roster consumer ───────────────────────────────────────────

/** The consumer key `hrManifest` declares and the worker's consumers map is keyed by. */
export const HR_LEAVE_CONSUMER = "hr.leave";

/**
 * ROSTER → HR. `roster.absence_approved` of a CL, EL, ML, academic or comp-off absence of a person with a staff record
 * writes a `taken` row of minus the days it takes (`countLeaveDays`, counted when it is approved), dated its
 * first day. `roster.absence_cancelled` writes a `returned` row of the same days back. Idempotent under
 * at-least-once delivery: one row per absence and source (unique index). The other kinds are not balance-
 * tracked. A comp off approved before #1236 went live wrote no `taken` row (its event was already consumed),
 * so cancelling it returns nothing.
 */
export function hrLeaveConsumer(db: Db): Handler {
  return async (e: DispatchedEvent): Promise<void> => {
    if (e.name === rosterAbsenceApproved.name) {
      const p = rosterAbsenceApproved.payloadSchema.parse(e.payload);
      if (!isTrackedKind(p.kind)) return;
      const s = await leaveStaffOfUser(db, p.userId);
      if (s === null) return;
      const from = istDate(new Date(p.startsAt));
      const to = istDate(new Date(Date.parse(p.endsAt) - 1));
      const days = await countLeaveDays(db, p.userId, from, to);
      if (days <= 0) return;
      const kind: HrLedgerKind = p.kind;
      await withTx(db, (tx) => writeEntry(tx, HR_LEAVE_ACTOR, { staffId: s.id, kind, onDate: from, days: -days, source: "taken", absenceId: p.absenceId }));
      return;
    }
    if (e.name === rosterAbsenceCancelled.name) {
      const p = rosterAbsenceCancelled.payloadSchema.parse(e.payload);
      const taken = await takenRowOf(db, p.absenceId);
      if (taken === null) return;
      await withTx(db, (tx) => writeEntry(tx, HR_LEAVE_ACTOR, {
        staffId: taken.staffId, kind: taken.kind, onDate: taken.onDate, days: -taken.days, source: "returned", absenceId: p.absenceId,
      }));
    }
  };
}
