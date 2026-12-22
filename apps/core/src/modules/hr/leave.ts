import { and, asc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import { HR_COMP_OFF, HR_LEAVE_KINDS, HR_LEAVE_KIND_NAMES, HR_LEDGER_KINDS, newId } from "@hmis/contracts";
import { hrLeaveLedger, hrLeaveRules, hrStaff, rosterHolidays, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { dutiesOf } from "../roster";
import { compOffFree, compOffWalk } from "./comp-off-lots";
import { addDays, addMonths, istDate, istMidnight } from "./dates";
import { HrError } from "./errors";
import { hrLeaveEntryWritten, hrLeaveRuleAdded } from "./events";
import { jobsForReading } from "./staff";
import type {
  Actor, HrLeaveAccrual, HrLeaveBalance, HrLeaveEntry, HrLeaveKind, HrLeaveRuleBody, HrLeaveRuleView, HrLeaveSource, HrLedgerKind,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * HR-2 (#1180) — THE LEAVE RULES, THE LEDGER AND HOW A LEAVE IS COUNTED.
 *
 * A balance is the sum of a person's `hr_leave_ledger` rows for one kind. Rows are written by HR (opening,
 * adjustment), by the two jobs (`leave-jobs.ts`) and by the roster consumer (taken, returned); every write
 * goes through {@link writeEntry}, which is idempotent on the table's two partial unique indexes and emits
 * one `hr.leave_entry_written` per row it actually wrote. Nothing here updates or deletes a row.
 */

/** The system actor the jobs and the roster consumer write as. */
export const HR_LEAVE_ACTOR: Actor = { type: "system", id: "hr-leave" };

/** The date the policy's rules take effect from (DECIDED, owner 2026-12-10). */
export const LEAVE_RULES_FROM = "2026-01-01";

type RuleSeed = { employmentType: string; kind: HrLeaveKind; daysPerYear: number; accrual: HrLeaveAccrual; carryForwardCap: number | null; usableAfterMonths: number };
const STAFF_RULES = (type: string): RuleSeed[] => [
  { employmentType: type, kind: "EL", daysPerYear: 18, accrual: "monthly", carryForwardCap: 30, usableAfterMonths: 6 },
  { employmentType: type, kind: "CL", daysPerYear: 10, accrual: "yearly", carryForwardCap: null, usableAfterMonths: 0 },
  { employmentType: type, kind: "ML", daysPerYear: 10, accrual: "yearly", carryForwardCap: 30, usableAfterMonths: 0 },
];
/** HR Policy v1 sections 5 and 8; residents per PGMER 2023. Every other type: no rows, no entitlement. */
export const DEFAULT_LEAVE_RULES: readonly RuleSeed[] = [
  ...STAFF_RULES("permanent"),
  ...STAFF_RULES("fixed_term"),
  { employmentType: "resident", kind: "CL", daysPerYear: 20, accrual: "yearly", carryForwardCap: null, usableAfterMonths: 0 },
  { employmentType: "resident", kind: "academic", daysPerYear: 5, accrual: "yearly", carryForwardCap: null, usableAfterMonths: 0 },
];

/**
 * The policy's rules, dated {@link LEAVE_RULES_FROM}, written once. Idempotent (the unique index on
 * type, kind and date): run at API boot (`HrModule.onModuleInit`) and by each job before it works, so
 * the worker never depends on the API having started first. A row HR added later is never touched.
 */
export async function seedLeaveRules(exec: Db | Tx): Promise<number> {
  const rows = await (exec as Db).insert(hrLeaveRules).values(DEFAULT_LEAVE_RULES.map((r) => ({
    id: newId(), employmentType: r.employmentType, kind: r.kind, daysPerYear: String(r.daysPerYear), accrual: r.accrual,
    carryForwardCap: r.carryForwardCap === null ? null : String(r.carryForwardCap), usableAfterMonths: r.usableAfterMonths,
    effectiveFrom: LEAVE_RULES_FROM, createdBy: HR_LEAVE_ACTOR.id,
  }))).onConflictDoNothing().returning({ id: hrLeaveRules.id });
  return rows.length;
}

type RuleRow = typeof hrLeaveRules.$inferSelect;
export type LeaveRule = HrLeaveRuleView;
const ruleView = (r: RuleRow): LeaveRule => ({
  id: r.id, employmentType: r.employmentType, kind: r.kind as HrLeaveKind, daysPerYear: Number(r.daysPerYear), accrual: r.accrual as HrLeaveAccrual,
  carryForwardCap: r.carryForwardCap === null ? null : Number(r.carryForwardCap), usableAfterMonths: r.usableAfterMonths, effectiveFrom: r.effectiveFrom,
});

/** Every rule row, oldest first. A hospital holds a few dozen. */
export async function allRules(exec: Db | Tx): Promise<LeaveRule[]> {
  const rows = await (exec as Db).select().from(hrLeaveRules).orderBy(asc(hrLeaveRules.employmentType), asc(hrLeaveRules.kind), asc(hrLeaveRules.effectiveFrom));
  return rows.map(ruleView);
}

/** The rule in force for a type and kind on `date`: the greatest `effective_from` on or before it. A rule of 0 days is no entitlement. */
export function ruleFor(rules: readonly LeaveRule[], type: string | null | undefined, kind: HrLedgerKind, date: string): LeaveRule | null {
  if (type === null || type === undefined) return null;
  let best: LeaveRule | null = null;
  for (const r of rules) {
    if (r.employmentType === type && r.kind === kind && r.effectiveFrom <= date && (best === null || r.effectiveFrom > best.effectiveFrom)) best = r;
  }
  return best === null || best.daysPerYear <= 0 ? null : best;
}

export async function addLeaveRule(tx: Tx, actor: Actor, body: HrLeaveRuleBody): Promise<string> {
  const id = newId();
  const rows = await tx.insert(hrLeaveRules).values({
    id, employmentType: body.employmentType, kind: body.kind, daysPerYear: String(body.daysPerYear), accrual: body.accrual,
    carryForwardCap: body.carryForwardCap === null ? null : String(body.carryForwardCap), usableAfterMonths: body.usableAfterMonths,
    effectiveFrom: body.effectiveFrom, createdBy: actor.id,
  }).onConflictDoNothing().returning({ id: hrLeaveRules.id });
  if (rows.length === 0) throw new HrError("rule_date_taken");
  await appendEvent(tx, hrLeaveRuleAdded.make({ actor, payload: { ruleId: id, employmentType: body.employmentType, kind: body.kind, effectiveFrom: body.effectiveFrom } }));
  return id;
}

// ─────────────────────────────────────────── numbers ───────────────────────────────────────────

/** Down to the step of 0.5 (the tiny epsilon keeps 1.5 × 31 / 31 from landing on 1.4999…). */
export const floorHalf = (n: number): number => Math.floor(n * 2 + 1e-9) / 2;
export const roundHalf = (n: number): number => Math.round(n * 2) / 2;
const sum = (xs: readonly number[]): number => Math.round(xs.reduce((a, b) => a + b, 0) * 2) / 2;
/** A kind the ledger holds: an approved leave of it takes days. */
export const isTrackedKind = (k: string): k is HrLedgerKind => (HR_LEDGER_KINDS as readonly string[]).includes(k);
/** A kind with an entitlement (rules, opening balances). Comp off is earned (#1236) and is not one. */
export const isEntitledKind = (k: string): k is HrLeaveKind => (HR_LEAVE_KINDS as readonly string[]).includes(k);

// ─────────────────────────────────────────── the ledger ───────────────────────────────────────────

type LedgerRow = typeof hrLeaveLedger.$inferSelect;
export type Entry = {
  id: string; staffId: string; kind: HrLedgerKind; onDate: string; days: number; source: HrLeaveSource; absenceId: string | null;
  period: string | null; by: string; reason: string | null; createdAt: Date;
};
const entryOf = (r: LedgerRow): Entry => ({
  id: r.id, staffId: r.hrStaffId, kind: r.kind as HrLedgerKind, onDate: r.onDate, days: Number(r.days), source: r.source as HrLeaveSource,
  absenceId: r.absenceId, period: r.period, by: r.by, reason: r.reason, createdAt: r.createdAt,
});

export type NewEntry = {
  staffId: string; kind: HrLedgerKind; onDate: string; days: number; source: HrLeaveSource;
  absenceId?: string | null; period?: string | null; reason?: string | null;
};

/**
 * Writes one row, or nothing when its period (per person, kind and source) or its absence (per source)
 * already has one — so a job run twice, or an event delivered twice, writes once. Returns the row's id,
 * or null when nothing was written. The event goes only for a row actually written.
 */
export async function writeEntry(tx: Tx, actor: Actor, e: NewEntry): Promise<string | null> {
  const id = newId();
  const rows = await tx.insert(hrLeaveLedger).values({
    id, hrStaffId: e.staffId, kind: e.kind, onDate: e.onDate, days: String(e.days), source: e.source,
    absenceId: e.absenceId ?? null, period: e.period ?? null, by: actor.id, reason: e.reason ?? null,
  }).onConflictDoNothing().returning({ id: hrLeaveLedger.id });
  if (rows.length === 0) return null;
  await appendEvent(tx, hrLeaveEntryWritten.make({
    actor,
    payload: { staffId: e.staffId, entryId: id, kind: e.kind, source: e.source, days: e.days, onDate: e.onDate, period: e.period ?? null, absenceId: e.absenceId ?? null },
  }));
  return id;
}

/** Every row of these people (all of them when `staffIds` is null), oldest first. */
export async function entriesOf(exec: Db | Tx, staffIds: readonly string[] | null): Promise<Entry[]> {
  if (staffIds !== null && staffIds.length === 0) return [];
  const rows = await (exec as Db).select().from(hrLeaveLedger)
    .where(staffIds === null ? undefined : inArray(hrLeaveLedger.hrStaffId, [...staffIds]))
    .orderBy(asc(hrLeaveLedger.onDate), asc(hrLeaveLedger.createdAt), asc(hrLeaveLedger.id));
  return rows.map(entryOf);
}

/** The sum of the rows dated on or before `date` (all rows when `date` is null). */
export function balanceAt(entries: readonly Entry[], kind: HrLedgerKind, date: string | null): number {
  return sum(entries.filter((e) => e.kind === kind && (date === null || e.onDate <= date)).map((e) => e.days));
}

/** The day a kind becomes usable for a person who joined on `joiningDate`, or null when it always is. */
export function usableFromOf(rule: LeaveRule | null, joiningDate: string): string | null {
  return rule === null || rule.usableAfterMonths <= 0 ? null : addMonths(joiningDate, rule.usableAfterMonths);
}

/**
 * One person's balances on `asOf`: every kind their type has a rule for on `asOf`, and every kind they have
 * rows of, in the policy's order. `booked` is approved leave dated after `asOf`.
 */
export function balancesOf(entries: readonly Entry[], rules: readonly LeaveRule[], type: string | null, joiningDate: string, asOf: string): HrLeaveBalance[] {
  const kinds = HR_LEDGER_KINDS.filter((k) => ruleFor(rules, type, k, asOf) !== null || entries.some((e) => e.kind === k));
  return kinds.map((kind) => {
    const balance = balanceAt(entries, kind, asOf);
    const booked = -sum(entries.filter((e) => e.kind === kind && e.onDate > asOf && (e.source === "taken" || e.source === "returned")).map((e) => e.days));
    const usableFrom = usableFromOf(ruleFor(rules, type, kind, asOf), joiningDate);
    return { kind, name: HR_LEAVE_KIND_NAMES[kind], balance, booked, available: sum([balance, -booked]), usableFrom: usableFrom !== null && usableFrom > asOf ? usableFrom : null };
  });
}

/**
 * The days below zero that each `taken` row pushed its kind's balance to, walking the person's rows in date
 * order (on one date, credits before leave). A taken row that has been returned, and its return, are left
 * out: a cancelled leave never was. Before the kind is usable (EL in the first six months) the balance the
 * leave draws on counts as no more than zero. Comp off (#1236) counts only the days still good on the leave's
 * date (`comp-off-lots.ts`). Keyed by the taken row's id.
 */
export function belowZeroByTaken(entries: readonly Entry[], usableFrom: (kind: HrLedgerKind) => string | null): Map<string, number> {
  const returned = new Set(entries.filter((e) => e.source === "returned").map((e) => e.absenceId));
  const live = entries.filter((e) => !(e.absenceId !== null && returned.has(e.absenceId)));
  const order = (e: Entry): number => (e.source === "taken" ? 1 : 0);
  const out = compOffWalk(entries).short;
  for (const kind of HR_LEAVE_KINDS) {
    const rows = live.filter((e) => e.kind === kind)
      .sort((a, b) => (a.onDate !== b.onDate ? (a.onDate < b.onDate ? -1 : 1) : order(a) - order(b) || a.createdAt.getTime() - b.createdAt.getTime()));
    let running = 0;
    const from = usableFrom(kind);
    for (const e of rows) {
      if (e.source === "taken") {
        const before = from !== null && e.onDate < from ? Math.min(running, 0) : running;
        out.set(e.id, Math.max(0, -(before + e.days)) - Math.max(0, -before));
      }
      running = sum([running, e.days]);
    }
  }
  return out;
}

/** What a leave of `days` would go beyond: the balance of every row (approved leave ahead included), at most zero before the kind is usable. */
export function beyondFor(entries: readonly Entry[], kind: HrLedgerKind, days: number, usableFrom: string | null, from: string): { balance: number; beyond: number } {
  const balance = balanceAt(entries, kind, null);
  if (kind === HR_COMP_OFF) return { balance, beyond: Math.max(0, sum([days, -compOffFree(entries, from)])) };
  const available = usableFrom !== null && from < usableFrom ? Math.min(balance, 0) : balance;
  return { balance, beyond: Math.max(0, sum([days, -Math.max(available, 0)])) };
}

// ─────────────────────────────────────────── counting a leave ───────────────────────────────────────────

/** The hospital's own holidays for everyone, `from` to `to` (see {@link countLeaveDays}; comp off reads them too, #1236). */
export async function hospitalHolidays(exec: Db | Tx, from: string, to: string): Promise<Set<string>> {
  const rows = await (exec as Db).select({ istDate: rosterHolidays.istDate }).from(rosterHolidays).where(and(
    gte(rosterHolidays.istDate, from), lte(rosterHolidays.istDate, to), ne(rosterHolidays.kind, "restricted"),
    sql`cardinality(${rosterHolidays.appliesTo}) = 0`,
  ));
  return new Set(rows.map((h) => h.istDate));
}

/**
 * THE DAYS A LEAVE TAKES: every calendar day from `from` to `to`, less the hospital's holidays and less
 * the days the person is rostered OFF in a published roster.
 *
 * Holidays: `roster_holidays` has no department column — every row is hospital-wide. A `restricted`
 * holiday (optional, the person's choice) is not a holiday for everyone and is not subtracted; nor is one
 * that names classes of staff (`applies_to`), because HR cannot tell which class a person is in.
 * Rostered off: roster's `dutiesOf` reads only EFFECTIVE (published, not superseded) rows; an `off` row
 * covers every IST date from its start to the instant before its end. No roster for those dates: every
 * day counts. Roster absences are whole days, so the count is a whole number.
 */
export async function countLeaveDays(exec: Db | Tx, userId: string | null, from: string, to: string): Promise<number> {
  if (to < from) return 0;
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  const skip = await hospitalHolidays(exec, from, to);
  if (userId !== null) {
    for (const duty of await dutiesOf(exec, userId, istMidnight(from), istMidnight(addDays(to, 1)))) {
      if (duty.kind !== "off") continue;
      const last = istDate(new Date(duty.endsAt.getTime() - 1));
      for (let d = istDate(duty.startsAt); d <= last; d = addDays(d, 1)) skip.add(d);
    }
  }
  return dates.filter((d) => !skip.has(d)).length;
}

// ─────────────────────────────────────────── reads ───────────────────────────────────────────

export type LeaveStaff = { id: string; staffCode: string; fullName: string; userId: string | null; joiningDate: string; lastWorkingDay: string | null; lifecycle: string };
const staffCols = {
  id: hrStaff.id, staffCode: hrStaff.staffCode, fullName: hrStaff.fullName, userId: hrStaff.userId, joiningDate: hrStaff.joiningDate,
  lastWorkingDay: hrStaff.lastWorkingDay, lifecycle: hrStaff.lifecycle,
};

export async function leaveStaff(exec: Db | Tx, id: string): Promise<LeaveStaff> {
  const row = (await (exec as Db).select(staffCols).from(hrStaff).where(eq(hrStaff.id, id)))[0];
  if (row === undefined) throw new HrError("staff_not_found");
  return row;
}

export async function leaveStaffOfUser(exec: Db | Tx, userId: string): Promise<LeaveStaff | null> {
  return (await (exec as Db).select(staffCols).from(hrStaff).where(eq(hrStaff.userId, userId)))[0] ?? null;
}

export async function leaveStaffAll(exec: Db | Tx, where: "not_left" | "all" = "all"): Promise<LeaveStaff[]> {
  return (exec as Db).select(staffCols).from(hrStaff)
    .where(where === "not_left" ? ne(hrStaff.lifecycle, "left") : undefined).orderBy(asc(hrStaff.staffCode));
}

/** The employment type a person reads on `date` (their first job while still joining). */
export async function typeOn(exec: Db | Tx, staffId: string, date: string): Promise<string | null> {
  return (await jobsForReading(exec, [staffId], date)).get(staffId)?.employmentType ?? null;
}

async function userNames(exec: Db | Tx, ids: readonly string[]): Promise<Map<string, string>> {
  const want = [...new Set(ids)];
  if (want.length === 0) return new Map();
  return new Map((await (exec as Db).select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, want))).map((u) => [u.id, u.name]));
}

export async function ledgerView(exec: Db | Tx, entries: readonly Entry[]): Promise<HrLeaveEntry[]> {
  const names = await userNames(exec, entries.map((e) => e.by));
  return [...entries].sort((a, b) => (a.onDate !== b.onDate ? (a.onDate < b.onDate ? 1 : -1) : b.createdAt.getTime() - a.createdAt.getTime()))
    .map((e) => ({
      id: e.id, kind: e.kind, onDate: e.onDate, days: e.days, source: e.source, absenceId: e.absenceId, period: e.period,
      by: names.has(e.by) ? { userId: e.by, name: names.get(e.by)! } : null, reason: e.reason, createdAt: e.createdAt.toISOString(),
    }));
}

/** The `taken` row an absence wrote, if any. */
export async function takenRowOf(exec: Db | Tx, absenceId: string): Promise<Entry | null> {
  const row = (await (exec as Db).select().from(hrLeaveLedger)
    .where(and(eq(hrLeaveLedger.absenceId, absenceId), eq(hrLeaveLedger.source, "taken"))))[0];
  return row === undefined ? null : entryOf(row);
}

