import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { attDays, attHolidays, attLeaves, attOnDuty, attPunches, attRoster, attShifts, attStaff, attSyncState, users } from "../../kernel/db/schema";
import { CONFIRM_REASONS, DAY_WORDS, KNOWN_STATUSES, dayWord, isLateDay, lateEarly, minutesOfClock, selfWord } from "@hmis/contracts";
import { addDays, daysInclusive, isIsoDate } from "./ist";
import { EXEMPT_LATE_EARLY, exemptPins } from "./exempt";
import { linkStates, normaliseMobile } from "./linking";
import type { ConfirmReason, DayWord, RosterSlot, SelfWord } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * THE WORDS (owner 2026-10-09) live in `packages/contracts/src/attendance-view.ts` — one file the
 * server and the phone both read, so they cannot disagree about what "Present" is. Re-exported here
 * for this module's own callers.
 */
export { CONFIRM_REASONS, DAY_WORDS, KNOWN_STATUSES, dayWord, selfWord };
export type { ConfirmReason, DayWord, SelfWord };

/**
 * ═══ WHAT THE READ ROUTES ANSWER — AND WHAT NONE OF THEM EVER DOES ═══
 *
 * Every view below is built from an explicit list of columns. `att_staff.mobile`,
 * `att_staff.aadhaar_hash`, `users.phone`, `users.aadhaar_hash` and `users.aadhaar_last4` are in
 * none of those lists, so no read route can return a mobile number or a hash.
 *
 * Dates are IST strings in and out. A `status` bioattend adds after the guide of 2026-10-09 is
 * passed through as it came with `known: false` — "see bioattend", not an error.
 */
const KNOWN: ReadonlySet<string> = new Set(KNOWN_STATUSES);
export const isKnownStatus = (s: string): boolean => KNOWN.has(s);

export const MAX_READ_DAYS = 92;
/** One person's page for a manager (#1175): a whole year. */
export const MAX_PERSON_DAYS = 366;
export const MAX_DAYS_AHEAD = 14;

export class AttendanceRangeError extends Error {
  constructor(readonly code: "bad_date" | "range_reversed" | "range_too_long" | "too_far_ahead") { super(code); }
}

/** `from…to` inclusive, at most `maxDays` (92 unless a route says otherwise), nothing after today+14. Absent ends default to the last seven days. */
export function readRange(q: { from?: string; to?: string }, today: string, maxDays: number = MAX_READ_DAYS): { from: string; to: string } {
  const to = q.to ?? (q.from !== undefined && q.from > today ? q.from : today);
  const from = q.from ?? addDays(to, -6);
  if (!isIsoDate(from) || !isIsoDate(to)) throw new AttendanceRangeError("bad_date");
  if (from > to) throw new AttendanceRangeError("range_reversed");
  if (daysInclusive(from, to) > maxDays) throw new AttendanceRangeError("range_too_long");
  if (to > addDays(today, MAX_DAYS_AHEAD)) throw new AttendanceRangeError("too_far_ahead");
  return { from, to };
}

export type DayView = {
  date: string; firstIn: string | null; lastOut: string | null; hoursWorked: number | null;
  status: string; known: boolean; shiftName: string | null; locked: boolean;
  /** #1175 — past the shift's grace / before its end, for a day shift on the roster; else null. Managers only. */
  lateMinutes: number | null; earlyMinutes: number | null;
  /** #1229 D8 — HMIS could judge late (day shift on the roster, a first-in): a null `lateMinutes` is "within the grace". */
  lateKnown: boolean;
};
export type PersonView = { pin: string; name: string; dept: string | null; post: string | null };
export type TodayView = {
  date: string; status: string | null; known: boolean; firstIn: string | null; lastOut: string | null;
  onDuty: boolean; inSince: string | null;
};
export type RangeView = {
  days: DayView[];
  leaves: { date: string; reason: string | null }[];
  roster: { date: string; shiftName: string | null; start: string | null; end: string | null; off: boolean; holiday: string | null; leave: boolean }[];
  holidays: { date: string; name: string; cancelled: boolean }[];
};

const dayCols = {
  pin: attDays.pin, date: attDays.date, firstIn: attDays.firstIn, lastOut: attDays.lastOut, hoursWorked: attDays.hoursWorked,
  status: attDays.status, shiftName: attDays.shiftName, locked: attDays.locked,
};
type DayRow = { date: string; firstIn: string | null; lastOut: string | null; hoursWorked: number | null; status: string; shiftName: string | null; locked: boolean };
type LateEarly = { lateMinutes: number | null; earlyMinutes: number | null; lateKnown: boolean };
const toDay = (r: DayRow, le: LateEarly): DayView => ({
  date: r.date, firstIn: r.firstIn, lastOut: r.lastOut, hoursWorked: r.hoursWorked, status: r.status, known: isKnownStatus(r.status), shiftName: r.shiftName, locked: r.locked,
  lateMinutes: le.lateMinutes, earlyMinutes: le.earlyMinutes, lateKnown: le.lateKnown,
});

/* ═══ #1175 — THE SHIFT'S GRACE AND THE DAY'S PLAN, FOR MINUTES LATE AND EARLY ═══ */

/**
 * The grace of a shift BY NAME (the roster names it): the person's department's shift first, then the hospital-wide one, then any.
 * `plan` (#1230 ruling 1) is the same shift's check-in and check-out, by the same choice, for a DAY shift only (not
 * `crosses_midnight`, both times readable, start before end); null otherwise, so a night shift never lends a time.
 */
export type GraceOf = ((shiftName: string | null, dept: string | null) => number | null) & { plan: (shiftName: string | null, dept: string | null) => { start: string; end: string } | null };
export async function shiftGrace(db: Db): Promise<GraceOf> {
  const rows = await db.select({ id: attShifts.id, name: attShifts.name, dept: attShifts.dept, grace: attShifts.graceMinutes, checkin: attShifts.checkinTime, checkout: attShifts.checkoutTime, night: attShifts.crossesMidnight })
    .from(attShifts).orderBy(asc(attShifts.id));
  const pick = (name: string | null, dept: string | null) => {
    if (name === null) return undefined;
    const named = rows.filter((r) => r.name === name);
    return named.find((r) => r.dept !== null && r.dept === dept) ?? named.find((r) => r.dept === null) ?? named[0];
  };
  const grace = (name: string | null, dept: string | null): number | null => pick(name, dept)?.grace ?? null;
  const plan = (name: string | null, dept: string | null): { start: string; end: string } | null => {
    const s = pick(name, dept);
    if (s === undefined || s.night || s.checkin === null || s.checkout === null) return null;
    const start = minutesOfClock(s.checkin), end = minutesOfClock(s.checkout);
    return start === null || end === null || start >= end ? null : { start: s.checkin, end: s.checkout };
  };
  return Object.assign(grace, { plan });
}
type SlotRow = RosterSlot & { pin: string; date: string; shiftName: string | null };
/** The roster rows of these pins in the range, keyed `pin|date`. */
export async function rosterSlots(db: Db, pins: readonly string[], from: string, to: string): Promise<Map<string, SlotRow>> {
  const out = new Map<string, SlotRow>();
  if (pins.length === 0) return out;
  const rows = await db.select({ pin: attRoster.pin, date: attRoster.date, shiftName: attRoster.shiftName, start: attRoster.startTime, end: attRoster.endTime, off: attRoster.off, leave: attRoster.leave, holiday: attRoster.holiday })
    .from(attRoster).where(and(inArray(attRoster.pin, [...pins]), gte(attRoster.date, from), lte(attRoster.date, to)));
  for (const r of rows) out.set(`${r.pin}|${r.date}`, r);
  return out;
}
const blank = (t: string | null): boolean => t === null || t.trim() === "";
/**
 * THE DAY'S PLAN (#1230 ruling 1): the roster row as bioattend sent it; but when there is no row, or the row has no
 * start or no end, the times of the shift the row (else the day) names, if `plan` knows it as a day shift. A row
 * that marks off, leave or a holiday wins as it is. A time that is THERE but unreadable is never replaced: HMIS does
 * not guess, and that day gives no minutes (it is counted in `/attendance/sync-state`, `rosterBadTimes`).
 */
export function planOf(pin: string, date: string, dayShift: string | null, slots: Map<string, SlotRow>, shifts: GraceOf, dept: string | null): SlotRow | undefined {
  const slot = slots.get(`${pin}|${date}`);
  if (slot !== undefined && (slot.off || slot.leave || slot.holiday !== null)) return slot;
  if (slot !== undefined && !blank(slot.start) && !blank(slot.end)) return slot;
  if (slot !== undefined && ((!blank(slot.start) && minutesOfClock(slot.start) === null) || (!blank(slot.end) && minutesOfClock(slot.end) === null))) return slot;
  const shiftName = slot?.shiftName ?? dayShift;
  const times = shifts.plan(shiftName, dept);
  if (times === null) return slot;
  return { pin, date, shiftName, start: times.start, end: times.end, off: false, leave: false, holiday: null };
}
/**
 * Late and early for one stored day: the roster's shift name first (the plan), the day's own second. A pin in
 * `exempt` (decision 0060 ruling 3, `exemptPins`) has none, whatever the day says.
 */
export function lateEarlyOf(day: DayRow & { pin: string }, slots: Map<string, SlotRow>, grace: GraceOf, dept: string | null, exempt: ReadonlySet<string>): LateEarly {
  if (exempt.has(day.pin)) return EXEMPT_LATE_EARLY;
  // #1230 ruling 1: no roster row (or one with no start or end) takes the named day shift's own times.
  const slot = planOf(day.pin, day.date, day.shiftName, slots, grace, dept);
  return lateEarly(day, slot, grace(slot?.shiftName ?? day.shiftName, dept));
}

export async function personOf(db: Db, pin: string): Promise<(PersonView & { userId: string | null }) | null> {
  const rows = await db.select({ pin: attStaff.pin, name: attStaff.name, dept: attStaff.dept, post: attStaff.post, userId: attStaff.userId }).from(attStaff).where(eq(attStaff.pin, pin));
  return rows[0] ?? null;
}

export async function personOfUser(db: Db, userId: string): Promise<PersonView | null> {
  const rows = await db.select({ pin: attStaff.pin, name: attStaff.name, dept: attStaff.dept, post: attStaff.post }).from(attStaff).where(eq(attStaff.userId, userId));
  return rows[0] ?? null;
}

/** Why a login has no attendance to show — said in words the app can turn into one sentence. */
export type UnlinkedReason = "no_mobile_or_aadhaar" | "two_matches" | "no_match";
export async function unlinkedReason(db: Db, userId: string): Promise<UnlinkedReason> {
  const u = (await db.select({ phone: users.phone, aadhaarHash: users.aadhaarHash }).from(users).where(eq(users.id, userId)))[0];
  if (u === undefined || (normaliseMobile(u.phone) === null && u.aadhaarHash === null)) return "no_mobile_or_aadhaar";
  // The same judgement that withheld the link (`decideLinks`), so the app and the Users screen agree.
  return (await linkStates(db)).get(userId) === "two_matches" ? "two_matches" : "no_match";
}

export async function personRange(db: Db, person: PersonView, from: string, to: string): Promise<RangeView> {
  const days = await db.select(dayCols).from(attDays).where(and(eq(attDays.pin, person.pin), gte(attDays.date, from), lte(attDays.date, to))).orderBy(asc(attDays.date));
  const leaves = await db.select({ date: attLeaves.date, reason: attLeaves.reason }).from(attLeaves)
    .where(and(eq(attLeaves.pin, person.pin), gte(attLeaves.date, from), lte(attLeaves.date, to))).orderBy(asc(attLeaves.date));
  const roster = await db.select({
    date: attRoster.date, shiftName: attRoster.shiftName, start: attRoster.startTime, end: attRoster.endTime, off: attRoster.off, holiday: attRoster.holiday, leave: attRoster.leave,
  }).from(attRoster).where(and(eq(attRoster.pin, person.pin), gte(attRoster.date, from), lte(attRoster.date, to))).orderBy(asc(attRoster.date));
  // A holiday is this person's when it is for everyone (`dept` null) or for their department.
  const holidays = await db.select({ date: attHolidays.date, name: attHolidays.name, cancelled: attHolidays.cancelled }).from(attHolidays)
    .where(and(gte(attHolidays.date, from), lte(attHolidays.date, to), person.dept === null ? isNull(attHolidays.dept) : or(isNull(attHolidays.dept), eq(attHolidays.dept, person.dept))))
    .orderBy(asc(attHolidays.date), asc(attHolidays.name));
  const grace = await shiftGrace(db);
  const slots = new Map(roster.map((r) => [`${person.pin}|${r.date}`, { ...r, pin: person.pin }] as const));
  const exempt = await exemptPins(db, new Date(), [person.pin]);
  return { days: days.map((r) => toDay(r, lateEarlyOf(r, slots, grace, person.dept, exempt))), leaves, roster, holidays };
}

export async function todayOf(db: Db, pin: string, today: string): Promise<TodayView> {
  const d = (await db.select(dayCols).from(attDays).where(and(eq(attDays.pin, pin), eq(attDays.date, today))))[0];
  const duty = (await db.select({ inSince: attOnDuty.inSince }).from(attOnDuty).where(eq(attOnDuty.pin, pin)))[0];
  return {
    date: today, status: d?.status ?? null, known: d === undefined ? true : isKnownStatus(d.status), firstIn: d?.firstIn ?? null, lastOut: d?.lastOut ?? null,
    onDuty: duty !== undefined, inSince: duty?.inSince ?? null,
  };
}

/** A person's own "Confirm" days are listed for this many days back, for the home card. */
export const NEEDS_CONFIRM_DAYS = 31;

/**
 * A person's OWN day: the word (and why, for `confirm`), and — only with `ATTENDANCE_SELF_SHOWS_TIMES` on — the times. The time keys are ABSENT otherwise, not null.
 *
 * #1229 — ALWAYS, whatever that setting: `late` (the machine said late; never for an exempt person, `exemptPins`), `onePunch` (the machine said single punch), `lateKnown`, and
 * the minutes late and early the register gives a manager for the same day (`lateEarlyOf`). A minutes key is present
 * only when there are minutes to show; absent means none, as `null` does in the register.
 */
export type SelfDayView = {
  date: string; status: SelfWord; reason?: ConfirmReason; late: boolean; onePunch: boolean; lateKnown: boolean; lateMinutes?: number; earlyMinutes?: number;
  firstIn?: string | null; lastOut?: string | null; hoursWorked?: number | null;
};
/**
 * Today, three states, BY COUNT of today's stored punches — the guide says a punch's direction is
 * unreliable ("many devices send `in` for every punch"): none = not in; an odd number = in; an even
 * number (two or more) = out. The day's word is given only once checked out.
 */
export type SelfTodayState = "not_checked_in" | "checked_in" | "checked_out";
export type SelfTodayView = { date: string; state: SelfTodayState; status: SelfWord | null; firstIn?: string | null; lastOut?: string | null; inSince?: string | null };

async function punchedDays(db: Db, pin: string, from: string, to: string): Promise<Set<string>> {
  const rows = await db.selectDistinct({ day: attPunches.day }).from(attPunches).where(and(eq(attPunches.pin, pin), gte(attPunches.day, from), lte(attPunches.day, to)));
  return new Set(rows.map((r) => r.day));
}

export async function selfDays(db: Db, person: Pick<PersonView, "pin" | "dept">, from: string, to: string, today: string, withTimes: boolean): Promise<SelfDayView[]> {
  const { pin } = person;
  const days = await db.select(dayCols).from(attDays).where(and(eq(attDays.pin, pin), gte(attDays.date, from), lte(attDays.date, to))).orderBy(asc(attDays.date));
  const punched = await punchedDays(db, pin, from, to);
  const grace = await shiftGrace(db);
  const slots = await rosterSlots(db, [pin], from, to);
  const exempt = await exemptPins(db, new Date(), [pin]);
  return days.map((d) => {
    const le = lateEarlyOf(d, slots, grace, person.dept, exempt);
    return {
      date: d.date, ...selfWord(d.status, d.firstIn !== null || punched.has(d.date), d.date, today),
      late: d.status === "late" && !exempt.has(pin), onePunch: d.status === "single_punch", lateKnown: le.lateKnown,
      ...(le.lateMinutes === null ? {} : { lateMinutes: le.lateMinutes }), ...(le.earlyMinutes === null ? {} : { earlyMinutes: le.earlyMinutes }),
      ...(withTimes ? { firstIn: d.firstIn, lastOut: d.lastOut, hoursWorked: d.hoursWorked } : {}),
    };
  });
}

/**
 * ═══ "MY SHIFTS" (#1230 ruling 3) — the caller's own PLAN for today and the next 7 days ═══
 *
 * One entry per date: the roster row, with the shift's own times when the row gives none (`planOf`, the same
 * rule minutes late are counted by). These are SCHEDULE times, which the owner allows a person to see; no punch
 * time is in here (decision 0060 ruling 1 still holds). A date with no plan reads all null / false.
 */
export const MY_SHIFTS_DAYS_AHEAD = 7;
export type ShiftDayView = { date: string; shiftName: string | null; start: string | null; end: string | null; off: boolean; leave: boolean; holiday: string | null };
export async function selfShifts(db: Db, person: Pick<PersonView, "pin" | "dept">, from: string, to: string): Promise<ShiftDayView[]> {
  const { pin } = person;
  const slots = await rosterSlots(db, [pin], from, to);
  const shifts = await shiftGrace(db);
  const named = new Map((await db.select({ date: attDays.date, shiftName: attDays.shiftName }).from(attDays)
    .where(and(eq(attDays.pin, pin), gte(attDays.date, from), lte(attDays.date, to)))).map((d) => [d.date, d.shiftName] as const));
  const out: ShiftDayView[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const p = planOf(pin, date, named.get(date) ?? null, slots, shifts, person.dept);
    out.push({ date, shiftName: p?.shiftName ?? null, start: p?.start ?? null, end: p?.end ?? null, off: p?.off ?? false, leave: p?.leave ?? false, holiday: p?.holiday ?? null });
  }
  return out;
}

/** The person's own days in the last 31 that read `confirm` — so a home card can warn without loading a month. */
export async function needsConfirm(db: Db, pin: string, today: string): Promise<string[]> {
  const rows = await db.select({ date: attDays.date }).from(attDays)
    .where(and(eq(attDays.pin, pin), eq(attDays.status, "single_punch"), gte(attDays.date, addDays(today, -NEEDS_CONFIRM_DAYS)), lt(attDays.date, today))).orderBy(asc(attDays.date));
  return rows.map((r) => r.date);
}

export async function selfToday(db: Db, pin: string, today: string, withTimes: boolean): Promise<SelfTodayView> {
  const d = (await db.select(dayCols).from(attDays).where(and(eq(attDays.pin, pin), eq(attDays.date, today))))[0];
  const n = (await db.select({ n: sql<number>`count(*)::int` }).from(attPunches).where(and(eq(attPunches.pin, pin), eq(attPunches.day, today))))[0]!.n;
  const state: SelfTodayState = n === 0 ? "not_checked_in" : n % 2 === 1 ? "checked_in" : "checked_out";
  const duty = withTimes ? (await db.select({ inSince: attOnDuty.inSince }).from(attOnDuty).where(eq(attOnDuty.pin, pin)))[0] : undefined;
  return {
    date: today, state, status: state === "checked_out" && d !== undefined ? dayWord(d.status, true) : null,
    ...(withTimes ? { firstIn: d?.firstIn ?? null, lastOut: d?.lastOut ?? null, inSince: duty?.inSince ?? null } : {}),
  };
}

export type PunchView = { time: string; direction: string | null; device: string | null; verify: string | null };
export async function punchesOf(db: Db, pin: string, date: string): Promise<PunchView[]> {
  const rows = await db.select({ ts: attPunches.ts, direction: attPunches.direction, device: attPunches.device, verify: attPunches.verify })
    .from(attPunches).where(and(eq(attPunches.pin, pin), eq(attPunches.day, date))).orderBy(asc(attPunches.ts), asc(attPunches.id));
  return rows.map((r) => ({ time: r.ts.slice(11), direction: r.direction, device: r.device, verify: r.verify }));
}

/**
 * #1230 D7 — `late` and `lateMinutes` are the REGISTER's judgement of today (decision 0112): minutes past the grace
 * from the rostered start (`lateEarlyOf`, so the shift's times when the roster has none), never for an exempt
 * person, and the machine's own `late` only when HMIS cannot judge (`isLateDay`). The lists tag and count by
 * `late`, not by `status`.
 */
export type TodayRow = PersonView & {
  status: string | null; known: boolean; firstIn: string | null; lastOut: string | null; onDuty: boolean; hasLogin: boolean;
  late: boolean; lateMinutes: number | null;
};
export type CountsByStatus = Record<string, number>;
const NOT_YET = "not_yet";

function countBy(rows: readonly { status: string | null }[]): CountsByStatus {
  const out: CountsByStatus = {};
  for (const r of rows) out[r.status ?? NOT_YET] = (out[r.status ?? NOT_YET] ?? 0) + 1;
  return out;
}

/**
 * Everyone on the machine's list today — INCLUDING people with no HMIS login (college staff: the
 * owner's ruling, "committee sees them from machine's list"). A person who has left is listed only
 * if bioattend still has a row for them today. `pins` narrows it to a team.
 */
export async function todayList(db: Db, today: string, filter: { dept?: string; pins?: readonly string[] } = {}): Promise<{
  people: TodayRow[]; byStatus: CountsByStatus; byDept: { dept: string | null; total: number; byStatus: CountsByStatus }[];
}> {
  if (filter.pins !== undefined && filter.pins.length === 0) return { people: [], byStatus: {}, byDept: [] };
  const conds = [or(ne(attStaff.status, "left"), sql`${attDays.pin} is not null`)];
  if (filter.dept !== undefined) conds.push(eq(attStaff.dept, filter.dept));
  if (filter.pins !== undefined) conds.push(inArray(attStaff.pin, [...filter.pins]));
  const rows = await db.select({
    pin: attStaff.pin, name: attStaff.name, dept: attStaff.dept, post: attStaff.post, userId: attStaff.userId,
    status: attDays.status, firstIn: attDays.firstIn, lastOut: attDays.lastOut, hoursWorked: attDays.hoursWorked, shiftName: attDays.shiftName, locked: attDays.locked, dutyPin: attOnDuty.pin,
  }).from(attStaff)
    .leftJoin(attDays, and(eq(attDays.pin, attStaff.pin), eq(attDays.date, today)))
    .leftJoin(attOnDuty, eq(attOnDuty.pin, attStaff.pin))
    .where(and(...conds)).orderBy(asc(attStaff.dept), asc(attStaff.name), asc(attStaff.pin));
  const pins = rows.map((r) => r.pin);
  const grace = await shiftGrace(db);
  const slots = await rosterSlots(db, pins, today, today);
  const exempt = await exemptPins(db, new Date(), pins);
  const people: TodayRow[] = rows.map((r) => {
    const le = r.status === null ? null
      : lateEarlyOf({ pin: r.pin, date: today, firstIn: r.firstIn, lastOut: r.lastOut, hoursWorked: r.hoursWorked, status: r.status, shiftName: r.shiftName, locked: r.locked ?? false }, slots, grace, r.dept, exempt);
    return {
      pin: r.pin, name: r.name, dept: r.dept, post: r.post, status: r.status, known: r.status === null ? true : isKnownStatus(r.status),
      firstIn: r.firstIn, lastOut: r.lastOut, onDuty: r.dutyPin !== null, hasLogin: r.userId !== null,
      late: le !== null && r.status !== null && isLateDay({ status: r.status, lateMinutes: le.lateMinutes, lateKnown: le.lateKnown }), lateMinutes: le?.lateMinutes ?? null,
    };
  });
  const depts = [...new Set(people.map((p) => p.dept))];
  return {
    people, byStatus: countBy(people),
    byDept: depts.map((dept) => { const mine = people.filter((p) => p.dept === dept); return { dept, total: mine.length, byStatus: countBy(mine) }; }),
  };
}

export type SummaryGroup = { key: string | null; total: number; byStatus: CountsByStatus; byWord: Record<DayWord, number> };
const noWords = (): Record<DayWord, number> => ({ present: 0, absent: 0, leave: 0, off: 0, partial: 0, unknown: 0 });
/** Counts only — nobody's name, pin or time. Each group carries the machine's statuses AND the five-word tally (`dayWord`). */
export async function summary(db: Db, from: string, to: string, groupBy: "dept" | "status" | "day"): Promise<SummaryGroup[]> {
  const key = groupBy === "dept" ? attStaff.dept : groupBy === "day" ? sql<string>`${attDays.date}::text` : attDays.status;
  const punched = sql<boolean>`(${attDays.firstIn} is not null or exists (select 1 from ${attPunches} where ${attPunches.pin} = ${attDays.pin} and ${attPunches.day} = ${attDays.date}))`;
  const rows = await db.select({ key: sql<string | null>`${key}`, status: attDays.status, punched, n: sql<number>`count(*)::int` })
    .from(attDays).leftJoin(attStaff, eq(attStaff.pin, attDays.pin))
    .where(and(gte(attDays.date, from), lte(attDays.date, to))).groupBy(sql`1`, attDays.status, sql`3`).orderBy(sql`1`);
  const groups = new Map<string | null, SummaryGroup>();
  for (const r of rows) {
    const g = groups.get(r.key) ?? { key: r.key, total: 0, byStatus: {}, byWord: noWords() };
    g.total += r.n;
    g.byStatus[r.status] = (g.byStatus[r.status] ?? 0) + r.n;
    g.byWord[dayWord(r.status, r.punched)] += r.n;
    groups.set(r.key, g);
  }
  return [...groups.values()];
}

/** The linked pins of a set of logins — a team's attendance records. */
export async function peopleOfUsers(db: Db, userIds: readonly string[]): Promise<(PersonView & { userId: string })[]> {
  if (userIds.length === 0) return [];
  const rows = await db.select({ pin: attStaff.pin, name: attStaff.name, dept: attStaff.dept, post: attStaff.post, userId: attStaff.userId })
    .from(attStaff).where(inArray(attStaff.userId, [...userIds]));
  return rows.filter((r): r is typeof r & { userId: string } => r.userId !== null);
}

export async function daysOfPins(db: Db, pins: readonly string[], from: string, to: string): Promise<Map<string, DayView[]>> {
  const out = new Map<string, DayView[]>(pins.map((p) => [p, []]));
  if (pins.length === 0) return out;
  const rows = await db.select(dayCols).from(attDays).where(and(inArray(attDays.pin, [...pins]), gte(attDays.date, from), lte(attDays.date, to))).orderBy(asc(attDays.date));
  const grace = await shiftGrace(db);
  const slots = await rosterSlots(db, pins, from, to);
  const depts = new Map((await db.select({ pin: attStaff.pin, dept: attStaff.dept }).from(attStaff).where(inArray(attStaff.pin, [...pins]))).map((r) => [r.pin, r.dept] as const));
  const exempt = await exemptPins(db, new Date(), pins);
  for (const r of rows) out.get(r.pin)!.push(toDay(r, lateEarlyOf(r, slots, grace, depts.get(r.pin) ?? null, exempt)));
  return out;
}

export type StageState = { lastAttemptAt: string | null; lastOkAt: string | null; lastOutcome: string | null };
export type SyncStateView = {
  cursor: number | null;
  /** bioattend's own "as of" for who is in right now — IST text, e.g. `2026-10-09 16:20:00`. */
  onDutyAsOf: string | null;
  stages: Record<string, StageState>;
  /** The outcome NAME of the newest failure still standing (`bad_key`, `ip_not_allowed`, `network`, …), or null. */
  lastErrorClass: string | null;
  /** #1230 — what the last roster read left standing: `roster_empty` = bioattend answered no rows, so HMIS kept its own. */
  warnings: "roster_empty"[];
  /** #1230 — roster rows in the window that plan work but have no usable start or end (HR fixes them in bioattend); null before the first read. */
  rosterBadTimes: number | null;
};
export async function syncState(db: Db): Promise<SyncStateView> {
  const rows = await db.select().from(attSyncState);
  const stages: Record<string, StageState> = {};
  let lastErrorClass: string | null = null;
  let newest = 0;
  for (const r of rows) {
    // `roster` is the roster read's own memory (`replaceRoster` in sync.ts), not a stage: it is read below.
    if (r.stage === "refused" || r.stage === "roster") continue;
    stages[r.stage] = { lastAttemptAt: r.lastAttemptAt?.toISOString() ?? null, lastOkAt: r.lastOkAt?.toISOString() ?? null, lastOutcome: r.lastOutcome };
    const at = r.lastAttemptAt?.getTime() ?? 0;
    if (r.lastOutcome !== null && r.lastOutcome !== "ok" && at >= newest) { newest = at; lastErrorClass = r.lastOutcome; }
  }
  const roster = rows.find((r) => r.stage === "roster");
  return {
    cursor: rows.find((r) => r.stage === "punches")?.cursor ?? null,
    onDutyAsOf: rows.find((r) => r.stage === "today")?.note ?? null,
    stages, lastErrorClass,
    warnings: roster?.lastOutcome === "roster_empty" ? ["roster_empty"] : [],
    rosterBadTimes: roster?.note === undefined || roster.note === null || !/^\d+$/.test(roster.note) ? null : Number(roster.note),
  };
}

/**
 * ═══ TODAY, ONE WORD PER MAPPED LOGIN — THE USERS LIST'S COLUMN (#1161) ═══
 *
 * For holders of `attendance.all.read` only (the caller checks): the manager shape, so the time of the
 * first punch and, once out, of the last one, as `HH:MM`. In / Out / Not in by COUNT of today's
 * stored punches, as the self view counts them (direction is unreliable); with no punch, Leave when the
 * leave list, the roster or the machine's day says so, Off when a holiday, the roster or the machine's
 * day says so, else Not in.
 */
export type UserTodayWord = "in" | "out" | "not_in" | "leave" | "off";
export type UserTodayView = { word: UserTodayWord; firstIn: string | null; lastOut: string | null };

export async function todayByUser(db: Db, today: string): Promise<Map<string, UserTodayView>> {
  const linked = await db.select({ pin: attStaff.pin, userId: attStaff.userId, dept: attStaff.dept }).from(attStaff).where(sql`${attStaff.userId} is not null`);
  const out = new Map<string, UserTodayView>();
  if (linked.length === 0) return out;
  const punches = await db.select({ pin: attPunches.pin, n: sql<number>`count(*)::int`, first: sql<string>`min(${attPunches.ts})`, last: sql<string>`max(${attPunches.ts})` })
    .from(attPunches).where(eq(attPunches.day, today)).groupBy(attPunches.pin);
  const days = await db.select({ pin: attDays.pin, status: attDays.status }).from(attDays).where(eq(attDays.date, today));
  const leaves = await db.select({ pin: attLeaves.pin }).from(attLeaves).where(eq(attLeaves.date, today));
  const roster = await db.select({ pin: attRoster.pin, off: attRoster.off, holiday: attRoster.holiday, leave: attRoster.leave }).from(attRoster).where(eq(attRoster.date, today));
  const holidays = await db.select({ dept: attHolidays.dept, cancelled: attHolidays.cancelled }).from(attHolidays).where(eq(attHolidays.date, today));
  const punchOf = new Map(punches.map((p) => [p.pin, p]));
  const dayOf = new Map(days.map((d) => [d.pin, d.status]));
  const onLeave = new Set(leaves.map((l) => l.pin));
  const rosterOf = new Map(roster.map((r) => [r.pin, r]));
  // A holiday for everyone or for the department, unless that department's row says it works today.
  const holidayFor = (dept: string | null): boolean =>
    holidays.some((h) => !h.cancelled && (h.dept === null || h.dept === dept)) && !holidays.some((h) => h.cancelled && h.dept !== null && h.dept === dept);
  const hhmm = (ts: string): string => ts.slice(11, 16);
  for (const l of linked) {
    const p = punchOf.get(l.pin);
    if (p !== undefined && p.n > 0) {
      const isOut = p.n % 2 === 0;
      out.set(l.userId!, { word: isOut ? "out" : "in", firstIn: hhmm(p.first), lastOut: isOut ? hhmm(p.last) : null });
      continue;
    }
    const day = dayOf.get(l.pin);
    const word = day === undefined ? null : dayWord(day, false);
    const r = rosterOf.get(l.pin);
    const leave = onLeave.has(l.pin) || r?.leave === true || word === "leave";
    const off = r?.off === true || (r?.holiday ?? null) !== null || word === "off" || holidayFor(l.dept);
    out.set(l.userId!, { word: leave ? "leave" : off ? "off" : "not_in", firstIn: null, lastOut: null });
  }
  return out;
}
