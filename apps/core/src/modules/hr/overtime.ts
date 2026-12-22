import { and, asc, desc, eq, gt, gte, inArray, lte, ne } from "drizzle-orm";
import {
  HR_COMP_OFF, HR_OVERTIME_AHEAD_DAYS, HR_OVERTIME_APPROVE_DAYS, earnsOvertime, newId,
} from "@hmis/contracts";
import { hrOvertimeRequests, hrStaff, orgDepartments, roleAssignments, tempRoleGrants, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { workedDays } from "../attendance";
import { homeDepartmentOf, homeDepartmentsOf, mayDecideLeave } from "../roster";
import { addDays, addMonths, isIsoDate, istMidnight } from "./dates";
import { HrError } from "./errors";
import { hrOvertimeCancelled, hrOvertimeDecided, hrOvertimeRead, hrOvertimeRequested } from "./events";
import { entriesOf } from "./leave";
import { payableOf } from "./overtime-hours";
import { jobsForReading, jobsOf } from "./staff";
import type {
  Actor, HrCompOffStatus, HrMyOvertimeReply, HrOvertimeActReply, HrOvertimeAskBody, HrOvertimeDecideBody, HrOvertimeEnterBody, HrOvertimeMonthReply,
  HrOvertimePeopleReply, HrOvertimeQuery, HrOvertimeRow, HrOvertimeStatus, HrOvertimeToDecideReply,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { Entry } from "./leave";

/**
 * HR-9 (#1236) — OVERTIME: ask, decide, and the month for payroll.
 *
 * WHO DECIDES is exactly who decides the person's leave: roster's own answer (`homeDepartmentOf`,
 * `mayDecideLeave`), asked of the department fixed on the request. Nobody decides their own. Approving is
 * accepted through the third IST day after the shift; declining has no limit. Nothing here reads the clock:
 * the controller hands in `today`. Payable hours are computed on read, so a late punch corrects them.
 */

/** The roles that read the month list, beside `attendance.all.read` (specs #1175 and #1178 pin their permissions). */
export const OVERTIME_READER_ROLES = ["hr_head", "hr_payroll"] as const;
const KEEP_DAYS = 60;

type Staff = typeof hrStaff.$inferSelect;
type Request = typeof hrOvertimeRequests.$inferSelect;

export const approveBy = (onDate: string): string => addDays(onDate, HR_OVERTIME_APPROVE_DAYS);

async function staffOfUser(exec: Db | Tx, actor: Actor): Promise<Staff | null> {
  if (actor.type !== "user") return null;
  return (await (exec as Db).select().from(hrStaff).where(eq(hrStaff.userId, actor.id)))[0] ?? null;
}

async function earnsOn(exec: Db | Tx, staffId: string, date: string): Promise<boolean> {
  const job = (await jobsOf(exec, [staffId], date)).get(staffId);
  return job !== undefined && earnsOvertime(job);
}

/**
 * Where a person's request waits: where their leave would. A person with no login files no leave, so theirs
 * is the department of the HR job (as HR-1's reminders); a login with no one department is hospital-wide.
 */
async function departmentFor(exec: Db | Tx, s: Staff, onDate: string): Promise<string | null> {
  if (s.userId !== null) return homeDepartmentOf(exec, s.userId, istMidnight(onDate));
  return (await jobsOf(exec, [s.id], onDate)).get(s.id)?.departmentId ?? null;
}

async function checkDate(exec: Db | Tx, s: Staff, onDate: string, today: string): Promise<void> {
  if (!isIsoDate(onDate) || onDate < s.joiningDate || (s.lastWorkingDay !== null && onDate > s.lastWorkingDay)) throw new HrError("bad_dates");
  if (onDate > addDays(today, HR_OVERTIME_AHEAD_DAYS)) throw new HrError("overtime_too_far_ahead");
  if (today > approveBy(onDate)) throw new HrError("overtime_window_passed");
  if (!(await earnsOn(exec, s.id, onDate))) throw new HrError("overtime_not_earned");
}

/** One live request per person and date: the partial unique index answers, not a read before it. */
async function insertRequest(tx: Tx, values: typeof hrOvertimeRequests.$inferInsert): Promise<void> {
  const rows = await tx.insert(hrOvertimeRequests).values(values).onConflictDoNothing().returning({ id: hrOvertimeRequests.id });
  if (rows.length === 0) throw new HrError("overtime_exists");
}

/** My own request: it waits. */
export async function askOvertime(tx: Tx, actor: Actor, body: HrOvertimeAskBody, today: string): Promise<HrOvertimeActReply> {
  const s = await staffOfUser(tx, actor);
  if (s === null) throw new HrError("not_linked");
  await checkDate(tx, s, body.onDate, today);
  const id = newId();
  await insertRequest(tx, {
    id, hrStaffId: s.id, onDate: body.onDate, hours: String(body.hours), reason: body.reason, requestedBy: actor.id,
    departmentId: await departmentFor(tx, s, body.onDate),
  });
  await appendEvent(tx, hrOvertimeRequested.make({ actor, payload: { staffId: s.id, requestId: id, onDate: body.onDate, hours: body.hours } }));
  return { id, status: "requested" };
}

/** A decider's entry for a person: approved in the same act, one audit row. */
export async function enterOvertime(tx: Tx, actor: Actor, body: HrOvertimeEnterBody, today: string): Promise<HrOvertimeActReply> {
  const s = (await tx.select().from(hrStaff).where(eq(hrStaff.id, body.staffId)))[0];
  if (s === undefined) throw new HrError("staff_not_found");
  if (s.userId !== null && s.userId === actor.id) throw new HrError("overtime_self_approval");
  const departmentId = isIsoDate(body.onDate) ? await departmentFor(tx, s, body.onDate) : null;
  if (!(await mayDecideLeave(tx, actor, departmentId))) throw new HrError("not_decider");
  await checkDate(tx, s, body.onDate, today);
  const id = newId();
  await insertRequest(tx, {
    id, hrStaffId: s.id, onDate: body.onDate, hours: String(body.hours), reason: body.reason, requestedBy: actor.id, departmentId,
    status: "approved", decidedBy: actor.id, decidedAt: new Date(),
  });
  await appendEvent(tx, hrOvertimeDecided.make({ actor, payload: { staffId: s.id, requestId: id, onDate: body.onDate, hours: body.hours, decision: "approved", entered: true } }));
  return { id, status: "approved" };
}

export async function decideOvertime(tx: Tx, actor: Actor, id: string, body: HrOvertimeDecideBody, today: string): Promise<HrOvertimeActReply> {
  const r = (await tx.select().from(hrOvertimeRequests).where(eq(hrOvertimeRequests.id, id)).for("update"))[0];
  if (r === undefined) throw new HrError("overtime_not_found");
  if (!(await mayDecideLeave(tx, actor, r.departmentId))) throw new HrError("not_decider");
  const s = (await tx.select().from(hrStaff).where(eq(hrStaff.id, r.hrStaffId)))[0]!;
  if (s.userId === actor.id || r.requestedBy === actor.id) throw new HrError("overtime_self_approval");
  if (r.status !== "requested") throw new HrError("overtime_not_waiting");
  const note = body.note?.trim() ?? "";
  if (body.approve) {
    if (today > approveBy(r.onDate)) throw new HrError("overtime_window_passed");
    if (!(await earnsOn(tx, s.id, r.onDate))) throw new HrError("overtime_not_earned");
  } else if (note === "") throw new HrError("decline_needs_reason");
  const status = body.approve ? "approved" : "declined";
  await tx.update(hrOvertimeRequests).set({ status, decidedBy: actor.id, decidedAt: new Date(), decisionNote: note === "" ? null : note }).where(eq(hrOvertimeRequests.id, id));
  await appendEvent(tx, hrOvertimeDecided.make({ actor, payload: { staffId: s.id, requestId: id, onDate: r.onDate, hours: Number(r.hours), decision: status, entered: false } }));
  return { id, status };
}

/** Take back MY OWN request while it waits. */
export async function cancelOvertime(tx: Tx, actor: Actor, id: string): Promise<HrOvertimeActReply> {
  const s = await staffOfUser(tx, actor);
  const r = (await tx.select().from(hrOvertimeRequests).where(eq(hrOvertimeRequests.id, id)).for("update"))[0];
  if (s === null || r === undefined || r.hrStaffId !== s.id) throw new HrError("overtime_not_found");
  if (r.status !== "requested") throw new HrError("overtime_not_waiting");
  await tx.update(hrOvertimeRequests).set({ status: "cancelled" }).where(eq(hrOvertimeRequests.id, id));
  await appendEvent(tx, hrOvertimeCancelled.make({ actor, payload: { staffId: s.id, requestId: id, onDate: r.onDate } }));
  return { id, status: "cancelled" };
}

// ─────────────────────────────────────────── reads ───────────────────────────────────────────

async function userNames(exec: Db | Tx, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => x !== null))];
  if (want.length === 0) return new Map();
  return new Map((await (exec as Db).select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, want))).map((u) => [u.id, u.name]));
}

/** My requests: the last 60 days' and every one ahead. No machine hours here: the month list is payroll's. */
export async function myOvertime(exec: Db | Tx, actor: Actor, today: string): Promise<HrMyOvertimeReply> {
  const s = await staffOfUser(exec, actor);
  if (s === null) return { linked: false, earns: false, items: [] };
  const rows = await (exec as Db).select().from(hrOvertimeRequests)
    .where(and(eq(hrOvertimeRequests.hrStaffId, s.id), gte(hrOvertimeRequests.onDate, addDays(today, -KEEP_DAYS))))
    .orderBy(desc(hrOvertimeRequests.onDate), desc(hrOvertimeRequests.createdAt));
  const names = await userNames(exec, rows.map((r) => r.decidedBy));
  return {
    linked: true, earns: await earnsOn(exec, s.id, today),
    items: rows.map((r) => ({
      id: r.id, onDate: r.onDate, hours: Number(r.hours), reason: r.reason, status: r.status as HrOvertimeStatus,
      declineNote: r.status === "declined" ? r.decisionNote : null, decidedBy: r.decidedBy === null ? null : names.get(r.decidedBy) ?? null,
      canCancel: r.status === "requested",
    })),
  };
}

/** Roster's answer, once per department. */
function decides(exec: Db | Tx, actor: Actor): (departmentId: string | null) => Promise<boolean> {
  const verdict = new Map<string, boolean>();
  return async (departmentId) => {
    const key = departmentId ?? "";
    if (!verdict.has(key)) verdict.set(key, await mayDecideLeave(exec, actor, departmentId));
    return verdict.get(key) === true;
  };
}

/** The requests waiting for THIS reader's yes or no, never their own; oldest shift first. */
export async function overtimeToDecide(exec: Db | Tx, actor: Actor, today: string): Promise<HrOvertimeToDecideReply> {
  if (actor.type !== "user") return { items: [] };
  const rows = await (exec as Db).select({ r: hrOvertimeRequests, name: hrStaff.fullName, userId: hrStaff.userId, department: orgDepartments.name })
    .from(hrOvertimeRequests).innerJoin(hrStaff, eq(hrStaff.id, hrOvertimeRequests.hrStaffId))
    .leftJoin(orgDepartments, eq(orgDepartments.id, hrOvertimeRequests.departmentId))
    .where(eq(hrOvertimeRequests.status, "requested")).orderBy(asc(hrOvertimeRequests.onDate), asc(hrOvertimeRequests.createdAt));
  const mine = decides(exec, actor);
  const items: HrOvertimeToDecideReply["items"] = [];
  for (const { r, name, userId, department } of rows) {
    if (userId === actor.id || r.requestedBy === actor.id || !(await mine(r.departmentId))) continue;
    items.push({
      id: r.id, staffId: r.hrStaffId, name, department, onDate: r.onDate, hours: Number(r.hours), reason: r.reason, requestedAt: r.createdAt.toISOString(),
      approveBy: approveBy(r.onDate), canApprove: today <= approveBy(r.onDate),
    });
  }
  return { items };
}

/** Whom the reader may enter overtime for: people not left who earn it today and whose leave the reader decides. */
export async function overtimePeople(exec: Db | Tx, actor: Actor, today: string): Promise<HrOvertimePeopleReply> {
  if (actor.type !== "user") return { items: [] };
  const staff = await (exec as Db).select().from(hrStaff).where(ne(hrStaff.lifecycle, "left")).orderBy(asc(hrStaff.fullName), asc(hrStaff.staffCode));
  const jobs = await jobsForReading(exec, null, today);
  const homes = await homeDepartmentsOf(exec, staff.flatMap((s) => (s.userId === null ? [] : [s.userId])), istMidnight(today));
  const mine = decides(exec, actor);
  const items: HrOvertimePeopleReply["items"] = [];
  for (const s of staff) {
    const job = jobs.get(s.id);
    if (s.userId === actor.id || job === undefined || !earnsOvertime(job)) continue;
    if (!(await mine(s.userId === null ? job.departmentId : homes.get(s.userId) ?? null))) continue;
    items.push({ staffId: s.id, staffCode: s.staffCode, fullName: s.fullName });
  }
  return { items };
}

/** A hospital-scope holder of `hr_head` or `hr_payroll` (a temporary grant counts, as it does for a permission). */
export async function readsOvertimeMonth(exec: Db | Tx, actor: Actor, now: Date): Promise<boolean> {
  if (actor.type !== "user") return false;
  const held = await (exec as Db).select({ id: roleAssignments.id }).from(roleAssignments)
    .where(and(eq(roleAssignments.userId, actor.id), eq(roleAssignments.scopeType, "hospital"), inArray(roleAssignments.roleKey, [...OVERTIME_READER_ROLES]))).limit(1);
  if (held.length > 0) return true;
  return (await (exec as Db).select({ roleKey: tempRoleGrants.roleKey }).from(tempRoleGrants)
    .where(and(eq(tempRoleGrants.userId, actor.id), gt(tempRoleGrants.expiresAt, now), inArray(tempRoleGrants.roleKey, [...OVERTIME_READER_ROLES]))).limit(1)).length > 0;
}

const half = (n: number): number => Math.round(n * 2) / 2;

/** A ledger row as payroll reads it. `null`: not a movement of days. */
function compOffStatus(e: Entry): HrCompOffStatus | null {
  if (e.days === 0) return null;
  if (e.source === "earned" || e.source === "taken") return e.source;
  if (e.source === "lapse") return e.days < 0 ? "lapsed" : "lapse_reversed";
  return e.source === "adjustment" ? "adjusted" : null;
}

/** The month's comp-off movements, by the ledger's date. A leave that was taken back never was: neither of its rows shows. */
async function compOffMoves(tx: Tx, from: string, to: string): Promise<{ e: Entry; status: HrCompOffStatus }[]> {
  const all = (await entriesOf(tx, null)).filter((e) => e.kind === HR_COMP_OFF);
  const returned = new Set(all.filter((e) => e.source === "returned").map((e) => e.absenceId));
  return all.flatMap((e) => {
    const status = compOffStatus(e);
    return status === null || e.onDate < from || e.onDate > to || (e.absenceId !== null && returned.has(e.absenceId)) ? [] : [{ e, status }];
  });
}

/** THE MONTH: overtime requests by the date of the shift (not the cancelled ones), and comp off earned, taken, lapsed and adjusted. One audit row per read. */
export async function overtimeMonth(tx: Tx, actor: Actor, q: HrOvertimeQuery, today: string, format?: "csv"): Promise<HrOvertimeMonthReply> {
  const from = `${q.month}-01`;
  const to = addDays(addMonths(from, 1), -1);
  const requests: Request[] = await tx.select().from(hrOvertimeRequests)
    .where(and(gte(hrOvertimeRequests.onDate, from), lte(hrOvertimeRequests.onDate, to), ne(hrOvertimeRequests.status, "cancelled")));
  const moves = await compOffMoves(tx, from, to);
  const ids = [...new Set([...requests.map((r) => r.hrStaffId), ...moves.map((m) => m.e.staffId)])];
  const staff = new Map(ids.length === 0 ? [] : (await tx.select().from(hrStaff).where(inArray(hrStaff.id, ids))).map((s) => [s.id, s]));
  const jobs = await jobsForReading(tx, ids, to);
  const departments = await tx.select({ id: orgDepartments.id, name: orgDepartments.name, active: orgDepartments.active }).from(orgDepartments);
  const names = new Map(departments.map((d) => [d.id, d.name]));
  const days = await workedDays(tx, [...staff.values()].flatMap((s) => (s.attendancePin === null ? [] : [s.attendancePin])), from, to);

  const who = (staffId: string) => {
    const s = staff.get(staffId)!;
    const departmentId = jobs.get(staffId)?.departmentId ?? null;
    return { staffId, staffCode: s.staffCode, fullName: s.fullName, departmentName: departmentId === null ? null : names.get(departmentId) ?? null };
  };
  const all: HrOvertimeRow[] = [
    ...requests.map((r): HrOvertimeRow => {
      const pin = staff.get(r.hrStaffId)!.attendancePin;
      const hours = Number(r.hours);
      const p = payableOf(hours, pin === null ? undefined : days.get(`${pin}|${r.onDate}`), pin !== null);
      const base = { id: r.id, kind: "overtime" as const, ...who(r.hrStaffId), onDate: r.onDate, hours, compOffDays: null, workedBeyondHours: p.workedBeyondHours };
      if (r.status === "approved") return { ...base, status: "approved", payableHours: p.payableHours, why: p.why };
      if (r.status === "declined") return { ...base, status: "declined", payableHours: 0, why: null };
      return { ...base, status: "requested", payableHours: 0, why: today > approveBy(r.onDate) ? "not_approved_in_time" : "waiting" };
    }),
    ...moves.map(({ e, status }): HrOvertimeRow => ({
      id: e.id, kind: "comp_off", ...who(e.staffId), onDate: e.onDate, status, hours: null, workedBeyondHours: null, payableHours: null,
      compOffDays: e.days, why: null,
    })),
  ];
  const needle = (q.q ?? "").toLowerCase();
  const rows = all.filter((r) => {
    if (q.show === "comp_off" ? r.kind !== "comp_off" : q.show !== undefined && r.status !== (q.show === "waiting" ? "requested" : q.show)) return false;
    if (q.departmentId !== undefined && (jobs.get(r.staffId)?.departmentId ?? null) !== q.departmentId) return false;
    return needle === "" || r.fullName.toLowerCase().includes(needle) || r.staffCode.toLowerCase().includes(needle);
  }).sort((a, b) => a.fullName.localeCompare(b.fullName) || a.staffCode.localeCompare(b.staffCode) || (a.onDate < b.onDate ? -1 : a.onDate > b.onDate ? 1 : a.kind === b.kind ? 0 : a.kind < b.kind ? 1 : -1));
  const daysOf = (...of: HrCompOffStatus[]): number => half(rows.reduce((n, r) => n + ((of as string[]).includes(r.status) ? r.compOffDays ?? 0 : 0), 0));
  await appendEvent(tx, hrOvertimeRead.make({
    actor, payload: { month: q.month, people: new Set(rows.map((r) => r.staffId)).size, rows: rows.length, ...(format === undefined ? {} : { format }) },
  }));
  return {
    month: q.month, departments: departments.filter((d) => d.active).map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    totals: {
      payableHours: half(rows.reduce((n, r) => n + (r.payableHours ?? 0), 0)),
      waiting: rows.filter((r) => r.why === "waiting").length,
      compOffEarned: daysOf("earned"), compOffTaken: 0 - daysOf("taken"), compOffLapsed: 0 - daysOf("lapsed", "lapse_reversed"), compOffAdjusted: daysOf("adjusted"),
    },
    rows,
  };
}

const STATUS_WORD: Record<HrOvertimeRow["status"], string> = {
  requested: "Waiting", approved: "Approved", declined: "Declined",
  earned: "Earned", taken: "Taken", lapsed: "Lapsed", lapse_reversed: "Lapse taken back", adjusted: "Adjusted by HR",
};
const WHY_WORD: Record<NonNullable<HrOvertimeRow["why"]>, string> = {
  waiting: "Not approved yet", not_approved_in_time: "Not approved within 3 days", no_pin: "No attendance PIN", no_day: "No attendance for this day",
  no_hours: "Hours not known (check-in or check-out missing)", not_beyond_shift: "Did not work beyond the shift", under_half_hour: "Less than 30 minutes beyond the shift",
};
/** The list as rows of a CSV, header first: the same rows, in the same order. */
export function overtimeCsvRows(rows: readonly HrOvertimeRow[]): string[][] {
  const n = (x: number | null): string => (x === null ? "" : String(x));
  return [
    ["Staff code", "Name", "Department", "Date", "Type", "Status", "Hours asked", "Hours beyond shift", "Payable hours", "Comp-off days", "Note"],
    ...rows.map((r) => [
      r.staffCode, r.fullName, r.departmentName ?? "", r.onDate, r.kind === "overtime" ? "Overtime" : "Comp off", STATUS_WORD[r.status],
      n(r.hours), n(r.workedBeyondHours), n(r.payableHours), n(r.compOffDays), r.why === null ? "" : WHY_WORD[r.why],
    ]),
  ];
}
