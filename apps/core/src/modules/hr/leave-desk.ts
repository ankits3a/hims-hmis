import { and, eq, inArray, sql } from "drizzle-orm";
import { HR_LEDGER_KINDS } from "@hmis/contracts";
import { hrLeaveLedger, hrStaff, staffAbsences } from "../../kernel/db/schema";
import { RosterError, requireRosterAct } from "../roster";
import { addDays, addMonths, daysBetween, istDate } from "./dates";
import { HrError } from "./errors";
import {
  allRules, balancesOf, belowZeroByTaken, beyondFor, countLeaveDays, entriesOf, isEntitledKind, isTrackedKind, ledgerView, leaveStaff, leaveStaffOfUser,
  ruleFor, typeOn, usableFromOf, writeEntry,
} from "./leave";
import type {
  Actor, HrBeyondBalanceReply, HrEncashListReply, HrLeaveAdjustBody, HrLeaveOpeningBody, HrLeaveOpeningError, HrLeaveOpeningReply,
  HrLeavePreviewBody, HrLeavePreviewReply, HrLedgerKind, HrMyLeaveReply, HrStaffLeaveReply, HrUnpaidReply,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { LeaveRule, LeaveStaff } from "./leave";

/**
 * HR-2 (#1180) — WHAT THE LEAVE ROUTES ANSWER AND DO (`leave.controller.ts`). Reads take an `asOf` or a
 * `today` from the controller; nothing here reads the clock.
 */

/** How long a preview or a beyond-balance answer may count, in days (roster's longest request is 90). */
const MAX_PREVIEW_DAYS = 120;

function usableOf(rules: readonly LeaveRule[], type: string | null, s: LeaveStaff, date: string): (k: HrLedgerKind) => string | null {
  return (k) => usableFromOf(ruleFor(rules, type, k, date), s.joiningDate);
}

export async function staffLeaveReply(exec: Db | Tx, staffId: string, asOf: string): Promise<HrStaffLeaveReply> {
  const s = await leaveStaff(exec, staffId);
  const entries = await entriesOf(exec, [s.id]);
  const balances = balancesOf(entries, await allRules(exec), await typeOn(exec, s.id, asOf), s.joiningDate, asOf);
  return { staffId: s.id, asOf, balances, ledger: await ledgerView(exec, entries.filter((e) => e.onDate <= asOf || e.source === "taken" || e.source === "returned")) };
}

export async function myLeaveReply(exec: Db | Tx, actor: Actor, asOf: string): Promise<HrMyLeaveReply> {
  const s = actor.type === "user" ? await leaveStaffOfUser(exec, actor.id) : null;
  if (s === null) return { linked: false, balances: [] };
  const entries = await entriesOf(exec, [s.id]);
  return { linked: true, staffId: s.id, asOf, balances: balancesOf(entries, await allRules(exec), await typeOn(exec, s.id, asOf), s.joiningDate, asOf) };
}

export async function adjustLeave(tx: Tx, actor: Actor, staffId: string, body: HrLeaveAdjustBody, today: string): Promise<void> {
  const s = await leaveStaff(tx, staffId);
  await writeEntry(tx, actor, { staffId: s.id, kind: body.kind, onDate: today, days: body.days, source: "adjustment", reason: body.reason });
}

function badDates(from: string, to: string): void {
  if (to < from || daysBetween(from, to) + 1 > MAX_PREVIEW_DAYS) throw new HrError("bad_dates");
}

/** The filer's own preview. A caller with no staff record, or a kind HR does not track, is never beyond. */
export async function previewLeave(exec: Db | Tx, actor: Actor, body: HrLeavePreviewBody): Promise<HrLeavePreviewReply> {
  badDates(body.from, body.to);
  const userId = actor.type === "user" ? actor.id : null;
  const days = await countLeaveDays(exec, userId, body.from, body.to);
  const s = userId === null ? null : await leaveStaffOfUser(exec, userId);
  if (s === null || !isTrackedKind(body.kind)) return { days, balance: null, beyondBalanceDays: 0 };
  const type = await typeOn(exec, s.id, body.from);
  const usable = usableFromOf(ruleFor(await allRules(exec), type, body.kind, body.from), s.joiningDate);
  const { balance, beyond } = beyondFor(await entriesOf(exec, [s.id]), body.kind, days, usable, body.from);
  return { days, balance, beyondBalanceDays: beyond };
}

/**
 * For a decider's cards: only absences whose department the caller may decide (roster's own check, the
 * one `decideLeave` applies: `roster.periods.publish` there or hospital-wide), never the caller's own. An
 * approved absence answers what its `taken` row went below zero; a waiting one, what it would.
 */
export async function beyondBalance(exec: Db | Tx, actor: Actor, absenceIds: readonly string[]): Promise<HrBeyondBalanceReply> {
  if (actor.type !== "user" || absenceIds.length === 0) return { items: [] };
  const rows = await (exec as Db).select().from(staffAbsences).where(inArray(staffAbsences.id, [...new Set(absenceIds)]));
  const verdict = new Map<string, boolean>();
  const rules = await allRules(exec);
  const items: HrBeyondBalanceReply["items"] = [];
  for (const a of rows) {
    if (a.userId === actor.id) continue;
    const key = a.departmentId ?? "";
    if (!verdict.has(key)) {
      try {
        await requireRosterAct(exec, actor, "publish", a.departmentId === null ? {} : { departmentId: a.departmentId });
        verdict.set(key, true);
      } catch (e) {
        if (!(e instanceof RosterError)) throw e;
        verdict.set(key, false);
      }
    }
    if (verdict.get(key) !== true) continue;
    const s = await leaveStaffOfUser(exec, a.userId);
    if (s === null || !isTrackedKind(a.kind)) { items.push({ absenceId: a.id, beyondBalanceDays: 0 }); continue; }
    const from = istDate(a.startsAt);
    const to = istDate(new Date(a.endsAt.getTime() - 1));
    const type = await typeOn(exec, s.id, from);
    const entries = await entriesOf(exec, [s.id]);
    const taken = entries.find((e) => e.absenceId === a.id && e.source === "taken");
    if (taken !== undefined) {
      items.push({ absenceId: a.id, beyondBalanceDays: belowZeroByTaken(entries, usableOf(rules, type, s, from)).get(taken.id) ?? 0 });
      continue;
    }
    const days = await countLeaveDays(exec, a.userId, from, to);
    items.push({ absenceId: a.id, beyondBalanceDays: beyondFor(entries, a.kind, days, usableFromOf(ruleFor(rules, type, a.kind, from), s.joiningDate), from).beyond });
  }
  return { items };
}

/** Payroll's unpaid days for `month` ('YYYY-MM'): what each `taken` row dated in the month pushed below zero. */
export async function unpaidFor(exec: Db | Tx, month: string): Promise<HrUnpaidReply> {
  const first = `${month}-01`;
  const last = addDays(addMonths(first, 1), -1);
  const ids = (await (exec as Db).selectDistinct({ id: hrLeaveLedger.hrStaffId }).from(hrLeaveLedger).where(and(
    eq(hrLeaveLedger.source, "taken"), sql`${hrLeaveLedger.onDate} between ${first} and ${last}`,
  ))).map((r) => r.id);
  if (ids.length === 0) return { month, items: [] };
  const rules = await allRules(exec);
  const all = await entriesOf(exec, ids);
  const staff = await (exec as Db).select().from(hrStaff).where(inArray(hrStaff.id, ids));
  const items: HrUnpaidReply["items"] = [];
  for (const s of staff.sort((a, b) => a.staffCode.localeCompare(b.staffCode))) {
    const entries = all.filter((e) => e.staffId === s.id);
    const type = await typeOn(exec, s.id, last);
    const below = belowZeroByTaken(entries, (k) => usableFromOf(ruleFor(rules, type, k, last), s.joiningDate));
    const kinds = HR_LEDGER_KINDS.map((kind) => ({
      kind,
      days: entries.filter((e) => e.kind === kind && e.source === "taken" && e.onDate >= first && e.onDate <= last).reduce((n, e) => n + (below.get(e.id) ?? 0), 0),
    })).filter((k) => k.days > 0);
    if (kinds.length === 0) continue;
    items.push({ staffId: s.id, staffCode: s.staffCode, fullName: s.fullName, days: kinds.reduce((n, k) => n + k.days, 0), kinds });
  }
  return { month, items };
}

/** The EL excess above the cap at the close of `year`: the days are the EL `lapse` row beside each `encash_list` row. */
export async function encashListFor(exec: Db | Tx, year: number): Promise<HrEncashListReply> {
  const period = String(year);
  const rows = await (exec as Db).select({ staffId: hrLeaveLedger.hrStaffId, source: hrLeaveLedger.source, days: hrLeaveLedger.days })
    .from(hrLeaveLedger).where(and(eq(hrLeaveLedger.kind, "EL"), eq(hrLeaveLedger.period, period), inArray(hrLeaveLedger.source, ["encash_list", "lapse"])));
  const listed = new Set(rows.filter((r) => r.source === "encash_list").map((r) => r.staffId));
  if (listed.size === 0) return { year, items: [] };
  const staff = await (exec as Db).select({ id: hrStaff.id, staffCode: hrStaff.staffCode, fullName: hrStaff.fullName }).from(hrStaff).where(inArray(hrStaff.id, [...listed]));
  return {
    year,
    items: staff.sort((a, b) => a.staffCode.localeCompare(b.staffCode)).map((s) => ({
      staffId: s.id, staffCode: s.staffCode, fullName: s.fullName,
      days: -rows.filter((r) => r.staffId === s.id && r.source === "lapse").reduce((n, r) => n + Number(r.days), 0),
    })),
  };
}

/**
 * OPENING BALANCES from a CSV: `staff code,kind,days[,reason]` per line; a first line whose second column is
 * "kind" is a header. The dry run answers the plan and the errors and writes nothing; applying writes one
 * `opening` row per line (period 'opening': one per person and kind, ever) or, with any error, nothing.
 */
export async function openingBalances(tx: Tx, actor: Actor, body: HrLeaveOpeningBody, today: string): Promise<HrLeaveOpeningReply> {
  const fallback = body.reason ?? "Opening balance";
  const planned: HrLeaveOpeningReply["planned"] = [];
  const errors: HrLeaveOpeningReply["errors"] = [];
  const parsed: { line: number; code: string; kind: string; days: string; reason: string }[] = [];
  body.csv.split(/\r?\n/).forEach((raw, i) => {
    const text = raw.trim();
    if (text === "") return;
    const cols = text.split(",").map((c) => c.trim());
    if (i === 0 && (cols[1] ?? "").toLowerCase() === "kind") return;
    if (cols.length < 3 || cols[0] === "") { errors.push({ line: i + 1, code: "bad_line", staffCode: cols[0] || null }); return; }
    parsed.push({ line: i + 1, code: cols[0]!, kind: cols[1]!, days: cols[2]!, reason: cols.slice(3).join(",").trim() || fallback });
  });
  const codes = [...new Set(parsed.map((p) => p.code.toLowerCase()))];
  const staff = codes.length === 0 ? [] : await (tx as Db).select({ id: hrStaff.id, staffCode: hrStaff.staffCode }).from(hrStaff)
    .where(inArray(sql`lower(${hrStaff.staffCode})`, codes));
  const byCode = new Map(staff.map((s) => [s.staffCode.toLowerCase(), s]));
  const existing = new Set((staff.length === 0 ? [] : await (tx as Db).select({ staffId: hrLeaveLedger.hrStaffId, kind: hrLeaveLedger.kind }).from(hrLeaveLedger)
    .where(and(eq(hrLeaveLedger.source, "opening"), inArray(hrLeaveLedger.hrStaffId, staff.map((s) => s.id))))).map((r) => `${r.staffId}:${r.kind}`));
  const seen = new Set<string>();
  for (const p of parsed) {
    const fail = (code: HrLeaveOpeningError): void => { errors.push({ line: p.line, code, staffCode: p.code }); };
    const s = byCode.get(p.code.toLowerCase());
    const days = Number(p.days);
    if (s === undefined) { fail("unknown_staff"); continue; }
    if (!isEntitledKind(p.kind)) { fail("bad_kind"); continue; }
    if (p.days === "" || !Number.isFinite(days) || !Number.isInteger(days * 2) || Math.abs(days) > 365) { fail("bad_days"); continue; }
    const key = `${s.id}:${p.kind}`;
    if (seen.has(key)) { fail("duplicate_line"); continue; }
    seen.add(key);
    if (existing.has(key)) { fail("opening_exists"); continue; }
    planned.push({ line: p.line, staffId: s.id, staffCode: s.staffCode, kind: p.kind, days, reason: p.reason });
  }
  errors.sort((a, b) => a.line - b.line);
  if (body.dryRun) return { dryRun: true, planned, errors, written: 0 };
  if (errors.length > 0) throw new HrError(errors.some((e) => e.code === "opening_exists") ? "opening_exists" : "opening_invalid", { errors });
  let written = 0;
  for (const p of planned) {
    const id = await writeEntry(tx, actor, { staffId: p.staffId, kind: p.kind, onDate: today, days: p.days, source: "opening", period: "opening", reason: p.reason });
    if (id === null) throw new HrError("opening_exists", { errors: [{ line: p.line, code: "opening_exists", staffCode: p.staffCode }] });
    written += 1;
  }
  return { dryRun: false, planned, errors, written };
}

