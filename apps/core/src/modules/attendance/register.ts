import { and, asc, eq, exists, gte, ilike, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { attDays, attStaff } from "../../kernel/db/schema";
import { MANAGER_WORD_ENGLISH, dayNoteEnglish, dayNotes, dayWord, isLateDay } from "@hmis/contracts";
import { addDays } from "./ist";
import { exemptPins } from "./exempt";
import { lateEarlyOf, rosterSlots, shiftGrace, type PersonView } from "./reads";
import type { DayWord } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * ═══ THE ATTENDANCE REGISTER (#1175, owner 2026-12-10) ═══
 *
 * For HR & payroll and every other holder of `attendance.all.read`: everybody's days with check-in,
 * check-out, hours, and minutes late and early, a week or a month at a time; and a year as monthly
 * totals per person. The year is built FROM the register month by month, so its totals cannot drift
 * from what the register shows for the same month.
 *
 * Who is listed: every ACTIVE person on the machine's list, and anybody else with a day in the range
 * (somebody who left mid-month still has their days). No mobile number and no Aadhaar hash is selected.
 * "Partial" is not a manager's word (ruling 4): totals count it as a SHORT day, and the file prints
 * "Short day" with the minutes beside it.
 */
export const MAX_REGISTER_DAYS = 31;

export type RegisterDay = {
  date: string; word: DayWord; status: string; firstIn: string | null; lastOut: string | null; hours: number | null;
  lateMinutes: number | null; earlyMinutes: number | null; onePunch: boolean;
  /** #1229 D8 — HMIS could judge late for this day: a null `lateMinutes` is "within the grace", not "cannot say". */
  lateKnown: boolean;
};
export type RegisterTotals = {
  present: number; absent: number; leave: number; off: number; short: number; unknown: number;
  lateDays: number; lateMinutes: number; earlyMinutes: number; hours: number;
};
export type RegisterPerson = PersonView & { hasLogin: boolean; days: RegisterDay[]; totals: RegisterTotals };
export type RegisterFilter = { dept?: string; q?: string };

const zeroTotals = (): RegisterTotals => ({ present: 0, absent: 0, leave: 0, off: 0, short: 0, unknown: 0, lateDays: 0, lateMinutes: 0, earlyMinutes: 0, hours: 0 });
const round2 = (n: number): number => Math.round(n * 100) / 100;

export function totalsOf(days: readonly RegisterDay[]): RegisterTotals {
  const t = zeroTotals();
  for (const d of days) {
    if (d.word === "partial") t.short += 1; else t[d.word] += 1;
    // #1229 D8: minutes past the grace, or the machine's "late" when HMIS cannot judge.
    if (isLateDay(d)) t.lateDays += 1;
    t.lateMinutes += d.lateMinutes ?? 0;
    if (d.earlyMinutes !== null) t.earlyMinutes += d.earlyMinutes;
    t.hours += d.hours ?? 0;
  }
  t.hours = round2(t.hours);
  return t;
}
function addTotals(a: RegisterTotals, b: RegisterTotals): RegisterTotals {
  const out = zeroTotals();
  for (const k of Object.keys(out) as (keyof RegisterTotals)[]) out[k] = a[k] + b[k];
  out.hours = round2(out.hours);
  return out;
}

/** `%` and `_` are a search's own characters, not wildcards. */
const likeSafe = (q: string): string => q.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The departments of active people, for the filter. */
export async function deptsOf(db: Db): Promise<string[]> {
  return (await db.selectDistinct({ dept: attStaff.dept }).from(attStaff).where(and(eq(attStaff.status, "active"), isNotNull(attStaff.dept))).orderBy(asc(attStaff.dept)))
    .map((r) => r.dept!);
}

/** `exempt` (decision 0060 ruling 3): the pins with no late or early, if the caller already has them; else read once here. */
export async function registerOf(db: Db, from: string, to: string, filter: RegisterFilter, exempt?: ReadonlySet<string>): Promise<{ people: RegisterPerson[]; depts: string[]; rows: number }> {
  const hasDay = exists(db.select({ one: sql`1` }).from(attDays).where(and(eq(attDays.pin, attStaff.pin), gte(attDays.date, from), lte(attDays.date, to))));
  const conds = [or(eq(attStaff.status, "active"), hasDay)];
  if (filter.dept !== undefined) conds.push(eq(attStaff.dept, filter.dept));
  if (filter.q !== undefined) {
    const q = likeSafe(filter.q);
    conds.push(or(ilike(attStaff.name, `%${q}%`), ilike(attStaff.pin, `${q}%`)));
  }
  const staff = await db.select({ pin: attStaff.pin, name: attStaff.name, dept: attStaff.dept, post: attStaff.post, userId: attStaff.userId })
    .from(attStaff).where(and(...conds)).orderBy(asc(attStaff.name), asc(attStaff.pin));
  const depts = await deptsOf(db);
  const pins = staff.map((s) => s.pin);
  const byPin = new Map<string, RegisterDay[]>(pins.map((p) => [p, []]));
  let rows = 0;
  if (pins.length > 0) {
    const dayRows = await db.select({
      pin: attDays.pin, date: attDays.date, firstIn: attDays.firstIn, lastOut: attDays.lastOut, hoursWorked: attDays.hoursWorked,
      status: attDays.status, shiftName: attDays.shiftName, locked: attDays.locked,
    }).from(attDays).where(and(inArray(attDays.pin, pins), gte(attDays.date, from), lte(attDays.date, to))).orderBy(asc(attDays.pin), asc(attDays.date));
    const grace = await shiftGrace(db);
    const slots = await rosterSlots(db, pins, from, to);
    const deptOf = new Map(staff.map((s) => [s.pin, s.dept] as const));
    const exempted = exempt ?? await exemptPins(db, new Date(), pins);
    for (const r of dayRows) {
      const le = lateEarlyOf(r, slots, grace, deptOf.get(r.pin) ?? null, exempted);
      byPin.get(r.pin)!.push({
        date: r.date, word: dayWord(r.status, r.firstIn !== null), status: r.status, firstIn: r.firstIn, lastOut: r.lastOut, hours: r.hoursWorked,
        lateMinutes: le.lateMinutes, earlyMinutes: le.earlyMinutes, onePunch: r.status === "single_punch", lateKnown: le.lateKnown,
      });
      rows += 1;
    }
  }
  const people = staff.map((s) => {
    const days = byPin.get(s.pin)!;
    return { pin: s.pin, name: s.name, dept: s.dept, post: s.post, hasLogin: s.userId !== null, days, totals: totalsOf(days) };
  });
  return { people, depts, rows };
}

export type YearMonth = RegisterTotals & { month: string };
export type YearPerson = PersonView & { hasLogin: boolean; months: YearMonth[]; totals: RegisterTotals };

/** Twelve register months, folded to totals. A month after today reads zeros (nothing is stored for it). */
export async function yearOf(db: Db, year: number, today: string, filter: RegisterFilter): Promise<{ year: number; people: YearPerson[]; depts: string[]; rows: number }> {
  const people = new Map<string, YearPerson>();
  let depts: string[] = [];
  let rows = 0;
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const exempt = await exemptPins(db, new Date()); // once for the whole year, not per month
  for (const [i, month] of months.entries()) {
    const from = `${month}-01`;
    if (from > today) continue;
    const next = i === 11 ? `${year + 1}-01-01` : `${months[i + 1]!}-01`;
    const reg = await registerOf(db, from, addDays(next, -1), filter, exempt);
    depts = reg.depts;
    rows += reg.rows;
    for (const p of reg.people) {
      let y = people.get(p.pin);
      if (y === undefined) {
        y = { pin: p.pin, name: p.name, dept: p.dept, post: p.post, hasLogin: p.hasLogin, months: months.map((m) => ({ month: m, ...zeroTotals() })), totals: zeroTotals() };
        people.set(p.pin, y);
      }
      y.months[i] = { month, ...p.totals };
      y.totals = addTotals(y.totals, p.totals);
    }
  }
  if (depts.length === 0) depts = await deptsOf(db);
  const list = [...people.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.pin < b.pin ? -1 : 1));
  return { year, people: list, depts, rows };
}

/* ═══ the downloads — the house CSV writer (BOM, formula cells neutralised), opened in Excel ═══ */

export function registerCsvRows(people: readonly RegisterPerson[]): string[][] {
  const out: string[][] = [["Pin", "Name", "Department", "Post", "Date", "Day", "Check-in", "Check-out", "Hours", "Late (min)", "Early (min)", "Note"]];
  for (const p of people) {
    for (const d of p.days) {
      out.push([
        p.pin, p.name, p.dept ?? "", p.post ?? "", d.date, MANAGER_WORD_ENGLISH[d.word], d.firstIn ?? "", d.lastOut ?? "",
        d.hours === null ? "" : String(d.hours), d.lateMinutes === null ? "" : String(d.lateMinutes), d.earlyMinutes === null ? "" : String(d.earlyMinutes),
        dayNotes(d).map(dayNoteEnglish).join("; "),
      ]);
    }
  }
  return out;
}

export function yearCsvRows(people: readonly YearPerson[]): string[][] {
  const out: string[][] = [["Pin", "Name", "Department", "Post", "Month", "Present", "Absent", "Leave", "Off", "Short days", "Late days", "Late (min)", "Early (min)", "Hours"]];
  for (const p of people) {
    for (const m of p.months) {
      out.push([p.pin, p.name, p.dept ?? "", p.post ?? "", m.month, ...[m.present, m.absent, m.leave, m.off, m.short, m.lateDays, m.lateMinutes, m.earlyMinutes, m.hours].map(String)]);
    }
  }
  return out;
}
