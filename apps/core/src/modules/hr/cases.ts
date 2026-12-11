import { and, asc, desc, eq, inArray, isNull, like, ne, sql } from "drizzle-orm";
import { HR_CASE_CODES, HR_CASE_DUE_SOON_DAYS, HR_CASE_PERMISSIONS, HR_CASE_STEPS, newId, nextCaseSteps } from "@hmis/contracts";
import { hrCaseReads, hrCaseSteps, hrCases, hrStaff, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { raiseNotice } from "../../kernel/alerts/notices";
import { hospitalScopeHolders } from "../../kernel/auth/users-admin.controller";
import { withTx } from "../../kernel/db/client";
import { addDays, addMonths, daysBetween, istDate } from "./dates";
import { HrError } from "./errors";
import { hrCaseOpened, hrCaseRead, hrCaseStepRecorded } from "./events";
import type {
  Actor, HrCaseClock, HrCaseKind, HrCaseListQuery, HrCaseListReply, HrCaseOpenBody, HrCasePeopleReply, HrCasePerson, HrCaseRow,
  HrCaseStepBody, HrCaseView,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══ HR-6 (#1184) — CONFIDENTIAL STAFF-RELATIONS CASE FILES ═══
 *
 * Three kinds, each behind its own permission (`HR_CASE_PERMISSIONS`; the controller asks it per case). The
 * status is the last step; `nextCaseSteps` (contracts) is the one order table, shared with the web.
 *
 * Clocks (IST dates), set here and nowhere else:
 *   grievance  — decide_by = opened + 30 days (runs at received and acknowledged). Acknowledge within
 *                2 working days is shown on the web, not enforced.
 *   posh       — inquiry_by = opened + 90 (received, inquiry); action_by = report + 60 (report).
 *   discipline — reply_due = opened + 7 (charge_issued); appeal_until = decision + 15 (decision).
 *                A decision dated ON or before reply_due with no reply_received step is `reply_window_open`;
 *                closed is allowed after appeal_until, or at once after an appeal_decided step.
 * Late: a grievance whose incident is more than 1 year before opening, a POSH complaint more than 3 months,
 * needs `lateReason` (`late_needs_reason`).
 *
 * PRIVACY: events carry the case id only (no staff id, so `historyOf` never finds one); the notice is
 * "A case needs you" with an empty body; every read of one case writes `hr_case_reads` and `hr.case_read`.
 */
export const NOTICE_CASE_NEEDS_YOU = "hr_case_needs_you";
const NOTICE_TITLE = "A case needs you";
/** A reminder goes when the running clock is this many days away (or already past), once per clock date. */
export const HR_CASE_REMIND_DAYS = 2;

type CaseRow = typeof hrCases.$inferSelect;

export function kindPermission(kind: HrCaseKind): string {
  return HR_CASE_PERMISSIONS[kind];
}

/** The clock that runs at the case's status, if any. A closed case runs none. */
export function nextDueOf(c: Pick<CaseRow, "kind" | "status" | "decideBy" | "inquiryBy" | "actionBy" | "replyDue" | "appealUntil">): { clock: HrCaseClock; date: string } | null {
  const at = (clock: HrCaseClock, date: string | null): { clock: HrCaseClock; date: string } | null => (date === null ? null : { clock, date });
  if (c.kind === "grievance") return c.status === "received" || c.status === "acknowledged" ? at("decide_by", c.decideBy) : null;
  if (c.kind === "posh") {
    if (c.status === "received" || c.status === "inquiry") return at("inquiry_by", c.inquiryBy);
    return c.status === "report" ? at("action_by", c.actionBy) : null;
  }
  if (c.status === "charge_issued") return at("reply_due", c.replyDue);
  return c.status === "decision" ? at("appeal_until", c.appealUntil) : null;
}

function rowOf(c: CaseRow, asOf: string): HrCaseRow {
  const nextDue = nextDueOf(c);
  return {
    id: c.id, kind: c.kind as HrCaseKind, number: c.number, status: c.status, openedOn: c.openedOn, incidentOn: c.incidentOn, closedOn: c.closedOn,
    nextDue, dueSoon: nextDue !== null && nextDue.date <= addDays(asOf, HR_CASE_DUE_SOON_DAYS),
  };
}

/** The case's kind, for the controller's permission check before anything else is read. */
export async function caseKindOf(exec: Db | Tx, id: string): Promise<HrCaseKind> {
  const [c] = await (exec as Db).select({ kind: hrCases.kind }).from(hrCases).where(eq(hrCases.id, id));
  if (c === undefined) throw new HrError("case_not_found");
  return c.kind as HrCaseKind;
}

/** OPEN: the first step is written with it; the number is per kind per IST year, under a per-kind lock. */
export async function openCase(tx: Tx, actor: Actor, b: HrCaseOpenBody, today: string): Promise<string> {
  const people = [b.subjectStaffId, ...(b.complainantStaffId === undefined ? [] : [b.complainantStaffId])];
  const found = await tx.select({ id: hrStaff.id }).from(hrStaff).where(inArray(hrStaff.id, people));
  if (found.length !== new Set(people).size) throw new HrError("staff_not_found");
  if (b.kind !== "discipline" && b.complainantStaffId === undefined) throw new HrError("complainant_required");
  if (b.complainantStaffId === b.subjectStaffId) throw new HrError("complainant_is_subject");
  if (b.incidentOn > today) throw new HrError("bad_dates");
  const window = b.kind === "grievance" ? 12 : b.kind === "posh" ? 3 : null;
  if (window !== null && b.incidentOn < addMonths(today, -window) && b.lateReason === undefined) {
    throw new HrError("late_needs_reason", { months: window });
  }

  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hr_cases:${b.kind}`}))`);
  const prefix = `${HR_CASE_CODES[b.kind]}/${today.slice(0, 4)}/`;
  const [{ last }] = await tx.select({ last: sql<number>`coalesce(max(split_part(${hrCases.number}, '/', 3)::int), 0)::int` })
    .from(hrCases).where(like(hrCases.number, `${prefix}%`)) as [{ last: number }];
  const number = `${prefix}${String(Number(last) + 1).padStart(4, "0")}`;

  const id = newId();
  const first = HR_CASE_STEPS[b.kind][0];
  await tx.insert(hrCases).values({
    id, kind: b.kind, number, subjectStaffId: b.subjectStaffId, complainantStaffId: b.complainantStaffId ?? null,
    incidentOn: b.incidentOn, openedOn: today, status: first,
    decideBy: b.kind === "grievance" ? addDays(today, 30) : null,
    inquiryBy: b.kind === "posh" ? addDays(today, 90) : null,
    replyDue: b.kind === "discipline" ? addDays(today, 7) : null,
    lateReason: b.lateReason ?? null, createdBy: actor.id,
  });
  const stepId = newId();
  await tx.insert(hrCaseSteps).values({ id: stepId, caseId: id, step: first, onDate: today, by: actor.id, text: b.text });
  await appendEvent(tx, hrCaseOpened.make({ actor, payload: { caseId: id } }));
  await appendEvent(tx, hrCaseStepRecorded.make({ actor, payload: { caseId: id, stepId } }));
  return id;
}

/** STEP: only a next step of the order table; dated today or earlier, never before the last step. */
export async function addCaseStep(tx: Tx, actor: Actor, id: string, b: HrCaseStepBody, today: string): Promise<void> {
  const [c] = await tx.select().from(hrCases).where(eq(hrCases.id, id)).for("update");
  if (c === undefined) throw new HrError("case_not_found");
  const kind = c.kind as HrCaseKind;
  if (!nextCaseSteps(kind, c.status).includes(b.step)) throw new HrError("step_out_of_order", { status: c.status, step: b.step });
  const steps = await tx.select({ step: hrCaseSteps.step, onDate: hrCaseSteps.onDate }).from(hrCaseSteps).where(eq(hrCaseSteps.caseId, id));
  const lastDate = steps.reduce((m, s) => (s.onDate > m ? s.onDate : m), c.openedOn);
  if (b.onDate > today || b.onDate < lastDate) throw new HrError("bad_dates");
  const had = (step: string): boolean => steps.some((s) => s.step === step);

  const change: Partial<CaseRow> = { status: b.step };
  if (kind === "discipline" && b.step === "decision") {
    if (!had("reply_received") && c.replyDue !== null && b.onDate <= c.replyDue) throw new HrError("reply_window_open", { replyDue: c.replyDue });
    change.appealUntil = addDays(b.onDate, 15);
  }
  if (kind === "discipline" && b.step === "closed" && !had("appeal_decided") && c.appealUntil !== null && b.onDate <= c.appealUntil) {
    throw new HrError("appeal_window_open", { appealUntil: c.appealUntil });
  }
  if (kind === "posh" && b.step === "report") change.actionBy = addDays(b.onDate, 60);
  if (b.step === "closed") change.closedOn = b.onDate;

  await tx.update(hrCases).set(change).where(eq(hrCases.id, id));
  const stepId = newId();
  await tx.insert(hrCaseSteps).values({ id: stepId, caseId: id, step: b.step, onDate: b.onDate, by: actor.id, text: b.text });
  await appendEvent(tx, hrCaseStepRecorded.make({ actor, payload: { caseId: id, stepId } }));
}

export async function listCases(db: Db, q: HrCaseListQuery, asOf: string): Promise<HrCaseListReply> {
  const where = [eq(hrCases.kind, q.kind), ...(q.status === undefined ? [] : [eq(hrCases.status, q.status)])];
  const rows = (await db.select().from(hrCases).where(and(...where)).orderBy(desc(hrCases.openedOn), desc(hrCases.number))).map((c) => rowOf(c, asOf));
  return { asOf, cases: q.dueSoon === "true" ? rows.filter((r) => r.dueSoon) : rows };
}

async function caseView(exec: Db | Tx, id: string, asOf: string): Promise<HrCaseView> {
  const [c] = await (exec as Db).select().from(hrCases).where(eq(hrCases.id, id));
  if (c === undefined) throw new HrError("case_not_found");
  const steps = await (exec as Db).select().from(hrCaseSteps).where(eq(hrCaseSteps.caseId, id)).orderBy(asc(hrCaseSteps.createdAt), asc(hrCaseSteps.id));
  const staffIds = [c.subjectStaffId, ...(c.complainantStaffId === null ? [] : [c.complainantStaffId])];
  const staff = new Map((await (exec as Db).select({ id: hrStaff.id, fullName: hrStaff.fullName, staffCode: hrStaff.staffCode }).from(hrStaff)
    .where(inArray(hrStaff.id, staffIds))).map((s) => [s.id, s]));
  const userIds = [...new Set(steps.map((s) => s.by))];
  const names = new Map(userIds.length === 0 ? [] : (await (exec as Db).select({ id: users.id, fullName: users.fullName }).from(users)
    .where(inArray(users.id, userIds))).map((u) => [u.id, u.fullName]));
  const person = (staffId: string | null): HrCasePerson | null => {
    if (staffId === null) return null;
    const s = staff.get(staffId);
    return { staffId, fullName: s?.fullName ?? "", staffCode: s?.staffCode ?? "" };
  };
  return {
    ...rowOf(c, asOf),
    subject: person(c.subjectStaffId)!, complainant: person(c.complainantStaffId),
    decideBy: c.decideBy, inquiryBy: c.inquiryBy, actionBy: c.actionBy, replyDue: c.replyDue, appealUntil: c.appealUntil, lateReason: c.lateReason,
    steps: steps.map((s) => ({
      id: s.id, step: s.step, onDate: s.onDate, text: s.text, createdAt: s.createdAt.toISOString(),
      by: names.has(s.by) ? { userId: s.by, name: names.get(s.by)! } : null,
    })),
    nextSteps: nextCaseSteps(c.kind as HrCaseKind, c.status),
  };
}

/** READ one case: the audit row and event are written in the same transaction as the read (D5). */
export async function readCase(db: Db, actor: Actor, id: string, asOf: string, now: Date): Promise<HrCaseView> {
  return withTx(db, async (tx) => {
    const view = await caseView(tx, id, asOf);
    await tx.insert(hrCaseReads).values({ caseId: id, by: actor.id, at: now });
    await appendEvent(tx, hrCaseRead.make({ actor, payload: { caseId: id } }));
    return view;
  });
}

/** The view after an act, written by the act itself, not a read: no read row. */
export async function caseAfterAct(db: Db, id: string, asOf: string): Promise<HrCaseView> {
  return caseView(db, id, asOf);
}

/** The people a case holder may pick: every record not left, by name. Name and code only. */
export async function casePeople(db: Db): Promise<HrCasePeopleReply> {
  const rows = await db.select({ id: hrStaff.id, fullName: hrStaff.fullName, staffCode: hrStaff.staffCode }).from(hrStaff)
    .where(ne(hrStaff.lifecycle, "left")).orderBy(asc(hrStaff.fullName), asc(hrStaff.staffCode));
  return { people: rows };
}

async function tell(db: Db, kind: HrCaseKind, caseId: string, sourceKey: string, now: Date, exclude?: string): Promise<number> {
  let told = 0;
  const holders = await hospitalScopeHolders(db as unknown as Tx, kindPermission(kind), exclude === undefined ? {} : { userId: exclude });
  for (const userId of holders) {
    if (await raiseNotice(db, { userId, kind: NOTICE_CASE_NEEDS_YOU, title: NOTICE_TITLE, body: "", refType: "hr_case", refId: caseId, sourceKey, at: now })) told += 1;
  }
  return told;
}

/** After an opening commits: the kind's other holders. */
export async function tellOfNewCase(db: Db, actor: Actor, caseId: string, kind: HrCaseKind, now: Date): Promise<number> {
  return tell(db, kind, caseId, `hr-case:${caseId}:opened`, now, actor.id);
}

/**
 * THE CLOCK REMINDER — run inside the daily `sendCredentialReminders` job (07:00 IST), so no new job: every open
 * case whose running clock is within `HR_CASE_REMIND_DAYS` of today (IST at `now`), or past, tells every holder
 * of its kind once per clock date (the notice's source key).
 */
export async function sendCaseReminders(db: Db, now: Date = new Date()): Promise<{ due: number; notified: number }> {
  const today = istDate(now);
  const open = await db.select().from(hrCases).where(isNull(hrCases.closedOn));
  let due = 0;
  let notified = 0;
  for (const c of open) {
    const next = nextDueOf(c);
    if (next === null || daysBetween(today, next.date) > HR_CASE_REMIND_DAYS) continue;
    due += 1;
    notified += await tell(db, c.kind as HrCaseKind, c.id, `hr-case:${c.id}:${next.clock}:${next.date}`, now);
  }
  return { due, notified };
}
