import { and, desc, eq, inArray } from "drizzle-orm";
import { HR_CORRECTION_DETAIL_KEY, HR_CREDENTIAL_EXPIRING_DAYS, newId } from "@hmis/contracts";
import { hrCorrectionRequests, hrStaff, orgDepartments, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { raiseNotice } from "../../kernel/alerts/notices";
import { hospitalScopeHolders } from "../../kernel/auth/users-admin.controller";
import { credentialsReply } from "./credentials";
import { isIsoDate, normaliseMobile } from "./dates";
import { HrError } from "./errors";
import { hrCorrectionApplied, hrCorrectionDeclined, hrCorrectionRequested } from "./events";
import { myLeaveReply } from "./leave-desk";
import { HR_STAFF_MANAGE } from "./manifest";
import { changeDetails, jobsForReading } from "./staff";
import { staffTraining } from "./training";
import type {
  Actor, HrCorrectionBody, HrCorrectionField, HrCorrectionRow, HrCorrectionStatus, HrDetailsBody, HrEmploymentType, HrMeCredential, HrMeReply,
  HrMeTraining, HrMyCorrection,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { StaffRow } from "./staff";

/**
 * HR-4 (#1182) — MY HR: the signed-in person's own record (`GET /hr/me`) and their correction requests,
 * which HR applies or declines (`me.controller.ts`).
 *
 * "Me" is the HR record whose `user_id` is the caller's login, as `GET /hr/me/leave` resolves it. The reply
 * is built field by field from the record — never `recordOf`'s whole shape — so checklist items, exit and
 * notice data, HR's notes and other people never reach it. Credentials, training and leave reuse HR-1,
 * HR-3 and HR-2's own readers. Nothing here reads the clock: reads take `asOf`, acts take `now`.
 */
export const NOTICE_CORRECTION_REQUEST = "hr_correction_request";
export const NOTICE_CORRECTION_DECIDED = "hr_correction_decided";

type RequestRow = typeof hrCorrectionRequests.$inferSelect;

async function staffOfUser(exec: Db | Tx, actor: Actor): Promise<StaffRow | null> {
  if (actor.type !== "user") return null;
  return (await (exec as Db).select().from(hrStaff).where(eq(hrStaff.userId, actor.id)))[0] ?? null;
}

const dayWord = (n: number): string => `${String(n)} ${n === 1 ? "day" : "days"}`;
/** A course's short name: "Induction (fire safety, …)" reads "Induction". */
const shortCourse = (name: string): string => name.split(" (")[0]!.trim();

/** One short line per credential expired or inside the 90-day window, and per course due soon or overdue. */
export function warningsOf(credentials: readonly HrMeCredential[], training: readonly HrMeTraining[]): string[] {
  const out: string[] = [];
  for (const c of credentials) {
    if (c.status === "expired") out.push(`${c.name} expired`);
    else if (c.daysLeft !== null && c.daysLeft <= HR_CREDENTIAL_EXPIRING_DAYS) out.push(`${c.name} expires in ${dayWord(c.daysLeft)}`);
  }
  for (const t of training) {
    if (t.status === "overdue") out.push(`${shortCourse(t.name)} overdue`);
    else if (t.status === "due_soon") out.push(`${shortCourse(t.name)} due`);
  }
  return out;
}

export async function meReply(exec: Db | Tx, actor: Actor, asOf: string): Promise<HrMeReply> {
  const s = await staffOfUser(exec, actor);
  if (s === null) return { linked: false };
  const job = (await jobsForReading(exec, [s.id], asOf)).get(s.id);
  const department = job?.departmentId == null ? null
    : (await (exec as Db).select({ name: orgDepartments.name }).from(orgDepartments).where(eq(orgDepartments.id, job.departmentId)))[0]?.name ?? null;
  const manager = job?.managerStaffId == null ? null
    : (await (exec as Db).select({ name: hrStaff.fullName }).from(hrStaff).where(eq(hrStaff.id, job.managerStaffId)))[0]?.name ?? null;
  const leave = await myLeaveReply(exec, actor, asOf);
  const creds = await credentialsReply(exec, s.id, asOf, async () => job);
  const credentials = creds.credentials.filter((c) => c.current).map((c): HrMeCredential => ({
    credentialKey: c.credentialKey, name: c.name, validFrom: c.validFrom, validTo: c.validTo, status: c.status, daysLeft: c.daysLeft,
  }));
  const training = (await staffTraining(exec, s.id, asOf)).courses.filter((c) => c.status !== "not_needed").map((c): HrMeTraining => ({
    courseKey: c.courseKey, name: c.name, status: c.status, dueOn: c.dueOn, validUntil: c.validUntil,
  }));
  return {
    linked: true, staffId: s.id, asOf,
    fullName: s.fullName, staffCode: s.staffCode, designation: job?.designation ?? null, departmentName: department, grade: job?.grade ?? null,
    employmentType: (job?.employmentType ?? null) as HrEmploymentType | null, managerName: manager,
    joiningDate: s.joiningDate, probationEndsOn: s.probationEndsOn, confirmedOn: s.confirmedOn, contractEndsOn: s.contractEndsOn,
    dateOfBirth: s.dateOfBirth, mobile: s.mobile, email: s.email, emergencyName: s.emergencyName, emergencyPhone: s.emergencyPhone,
    leave: leave.linked ? leave.balances : [],
    credentials, training, warnings: warningsOf(credentials, training),
  };
}

// ─────────────────────────────────────────── corrections ───────────────────────────────────────────

/** The value as HR's edit would store it: phones as ten digits (or `bad_mobile`), a date of birth a real date. */
function storedValue(field: HrCorrectionField, raw: string): string {
  const v = raw.trim();
  if (field === "mobile" || field === "emergency_phone") {
    const m = normaliseMobile(v);
    if (m === null) throw new HrError("bad_mobile", { field: HR_CORRECTION_DETAIL_KEY[field] });
    return m;
  }
  if (field === "date_of_birth" && !isIsoDate(v)) throw new HrError("bad_dates", { field: "dateOfBirth" });
  return v;
}

function mineView(r: RequestRow): HrMyCorrection {
  return {
    id: r.id, field: r.field as HrCorrectionField, newValue: r.newValue, note: r.note, status: r.status as HrCorrectionStatus,
    createdAt: r.createdAt.toISOString(), decidedAt: r.decidedAt === null ? null : r.decidedAt.toISOString(), decisionNote: r.decisionNote,
  };
}

/** FILE: one open request per person and field (`request_open`); `hr.correction_requested` with the field name only. */
export async function fileCorrection(tx: Tx, actor: Actor, body: HrCorrectionBody): Promise<HrMyCorrection> {
  const s = await staffOfUser(tx, actor);
  if (s === null) throw new HrError("not_linked");
  const id = newId();
  const note = body.note === undefined || body.note.trim() === "" ? null : body.note.trim();
  const inserted = await tx.insert(hrCorrectionRequests)
    .values({ id, hrStaffId: s.id, field: body.field, newValue: storedValue(body.field, body.newValue), note, createdBy: actor.id })
    .onConflictDoNothing().returning();
  const row = inserted[0];
  if (row === undefined) throw new HrError("request_open", { field: body.field });
  await appendEvent(tx, hrCorrectionRequested.make({ actor, payload: { staffId: s.id, requestId: id, field: body.field } }));
  return mineView(row);
}

/** After the request commits: every hospital-wide `hr.staff.manage` holder but the asker. No field, no value. */
export async function tellHrOfRequest(db: Db, actor: Actor, requestId: string, now: Date): Promise<number> {
  let told = 0;
  for (const userId of await hospitalScopeHolders(db as unknown as Tx, HR_STAFF_MANAGE, { userId: actor.id })) {
    if (await raiseNotice(db, {
      userId, kind: NOTICE_CORRECTION_REQUEST, title: "A correction request needs you", body: "Open HR requests to see it.",
      refType: "hr_correction_request", refId: requestId, sourceKey: `hr-correction:${requestId}:requested`, at: now,
    })) told += 1;
  }
  return told;
}

export async function myCorrections(exec: Db | Tx, actor: Actor): Promise<HrMyCorrection[]> {
  const s = await staffOfUser(exec, actor);
  if (s === null) return [];
  const rows = await (exec as Db).select().from(hrCorrectionRequests).where(eq(hrCorrectionRequests.hrStaffId, s.id))
    .orderBy(desc(hrCorrectionRequests.createdAt), desc(hrCorrectionRequests.id));
  return rows.map(mineView);
}

const CURRENT: Record<HrCorrectionField, (s: StaffRow) => string | null> = {
  mobile: (s) => s.mobile, email: (s) => s.email, emergency_name: (s) => s.emergencyName, emergency_phone: (s) => s.emergencyPhone,
  date_of_birth: (s) => s.dateOfBirth, full_name: (s) => s.fullName,
};

/** HR's Requests list by status, newest first: who, the field, its value now and the value asked for. */
export async function correctionsList(exec: Db | Tx, status: HrCorrectionStatus): Promise<HrCorrectionRow[]> {
  const rows = await (exec as Db).select({ r: hrCorrectionRequests, s: hrStaff }).from(hrCorrectionRequests)
    .innerJoin(hrStaff, eq(hrStaff.id, hrCorrectionRequests.hrStaffId))
    .where(eq(hrCorrectionRequests.status, status)).orderBy(desc(hrCorrectionRequests.createdAt), desc(hrCorrectionRequests.id));
  const deciders = [...new Set(rows.map(({ r }) => r.decidedBy).filter((x): x is string => x !== null))];
  const names = new Map(deciders.length === 0 ? [] : (await (exec as Db).select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, deciders))).map((u) => [u.id, u.name]));
  return rows.map(({ r, s }): HrCorrectionRow => ({
    ...mineView(r), staffId: s.id, staffCode: s.staffCode, fullName: s.fullName, currentValue: CURRENT[r.field as HrCorrectionField](s),
    decidedBy: r.decidedBy === null || !names.has(r.decidedBy) ? null : { userId: r.decidedBy, name: names.get(r.decidedBy)! },
  }));
}

async function openRequest(tx: Tx, requestId: string): Promise<RequestRow> {
  const row = (await tx.select().from(hrCorrectionRequests).where(eq(hrCorrectionRequests.id, requestId)).for("update"))[0];
  if (row === undefined) throw new HrError("correction_not_found");
  if (row.status !== "open") throw new HrError("not_open");
  return row;
}

/**
 * APPLY: the record changes through `changeDetails` — the path `PATCH /hr/staff/:id` takes — so its
 * `hr.staff_changed` and history are the same; then the row is closed and `hr.correction_applied` written.
 * A value the record already holds is refused `no_change` (HR declines it instead).
 */
export async function applyCorrection(tx: Tx, actor: Actor, requestId: string, now: Date): Promise<RequestRow> {
  const row = await openRequest(tx, requestId);
  const field = row.field as HrCorrectionField;
  const patch = { [HR_CORRECTION_DETAIL_KEY[field]]: row.newValue } as HrDetailsBody;
  await changeDetails(tx, actor, row.hrStaffId, patch);
  await tx.update(hrCorrectionRequests).set({ status: "applied", decidedBy: actor.id, decidedAt: now })
    .where(and(eq(hrCorrectionRequests.id, requestId), eq(hrCorrectionRequests.status, "open")));
  await appendEvent(tx, hrCorrectionApplied.make({ actor, payload: { staffId: row.hrStaffId, requestId, field } }));
  return row;
}

/** DECLINE: with a note the person reads on their own list; the record is untouched; `hr.correction_declined` without the note. */
export async function declineCorrection(tx: Tx, actor: Actor, requestId: string, note: string, now: Date): Promise<RequestRow> {
  const row = await openRequest(tx, requestId);
  await tx.update(hrCorrectionRequests).set({ status: "declined", decidedBy: actor.id, decidedAt: now, decisionNote: note.trim() })
    .where(and(eq(hrCorrectionRequests.id, requestId), eq(hrCorrectionRequests.status, "open")));
  await appendEvent(tx, hrCorrectionDeclined.make({ actor, payload: { staffId: row.hrStaffId, requestId, field: row.field as HrCorrectionField } }));
  return row;
}

/** After the decision commits: the person (the record's login), told applied or not — NEVER the decline note. */
export async function tellPersonOfDecision(db: Db, row: RequestRow, applied: boolean, now: Date): Promise<boolean> {
  const userId = (await db.select({ userId: hrStaff.userId }).from(hrStaff).where(eq(hrStaff.id, row.hrStaffId)))[0]?.userId ?? null;
  if (userId === null) return false;
  return raiseNotice(db, {
    userId, kind: NOTICE_CORRECTION_DECIDED,
    title: applied ? "Your correction request was applied" : "Your correction request was not applied",
    body: "Open My HR to see it.",
    refType: "hr_correction_request", refId: row.id, sourceKey: `hr-correction:${row.id}:decided`, at: now,
  });
}
