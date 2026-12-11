import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { HR_CREDENTIAL_KEYS, HR_TRAINING_DUE_SOON_DAYS, clinicalGroupOf, newId } from "@hmis/contracts";
import { hrStaff, hrTrainingCourses, hrTrainingRecords, hrTrainingSessions, orgDepartments, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { RosterError, recordCredentialForHr } from "../roster";
import { addDays, addMonths, isIsoDate, istMidnight } from "./dates";
import { HrError } from "./errors";
import { hrCredentialRecorded, hrTrainingCourseSaved, hrTrainingRecordVoided, hrTrainingRecorded, hrTrainingSessionRecorded } from "./events";
import { jobsForReading } from "./staff";
import type {
  Actor, HrCredentialKey, HrStaffTrainingReply, HrTrainingAudience, HrTrainingCourseBody, HrTrainingCoursePatch, HrTrainingCourseView, HrTrainingDueQuery,
  HrTrainingDueReply, HrTrainingDueRow, HrTrainingRecordView, HrTrainingSessionBody, HrTrainingSessionReply, HrTrainingStatus,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { StaffRow } from "./staff";

/**
 * HR-3 (#1181) — THE MANDATORY TRAINING REGISTER.
 *
 * A course has an audience (everyone not left; clinical = any HR-1 clinical group; nurses = the nurse
 * group, by `clinicalGroupOf` on the job row read at the date), a validity (null: once) and a window
 * after joining. HR records a SESSION and ticks people; each gets a RECORD (`valid_until` = held on +
 * validity months, the last valid day). A record is never edited: a wrong one is voided once, with a
 * reason, and the status falls back to the newest record left. Status is computed at `asOf`, never
 * stored ({@link trainingStatus}). A switched-off course is in no due list and no status.
 */

/** The system actor the seeded courses are written as. */
export const HR_TRAINING_ACTOR: Actor = { type: "system", id: "hr-training" };

type CourseSeed = { key: string; name: string; audience: HrTrainingAudience; validityMonths: number | null; dueAfterJoiningDays: number };
/** HR Policy v1 section 13 (DECIDED, owner 2026-12-10). */
export const DEFAULT_TRAINING_COURSES: readonly CourseSeed[] = [
  {
    key: "induction",
    name: "Induction (fire safety, biomedical waste, infection control, hand hygiene, patient rights, emergency codes, POSH awareness, data privacy)",
    audience: "everyone", validityMonths: null, dueAfterJoiningDays: 7,
  },
  { key: "bls", name: "Basic Life Support", audience: "clinical", validityMonths: 24, dueAfterJoiningDays: 30 },
  { key: "fire_drill", name: "Fire drill", audience: "everyone", validityMonths: 12, dueAfterJoiningDays: 30 },
  { key: "nursing_competency", name: "Nursing competency assessment", audience: "nurses", validityMonths: 12, dueAfterJoiningDays: 30 },
];

/**
 * The policy's four courses, written once (idempotent on the key): run at API boot (`HrModule.onModuleInit`).
 * A course HR changed or switched off is never touched again.
 */
export async function seedTrainingCourses(exec: Db | Tx): Promise<number> {
  const rows = await (exec as Db).insert(hrTrainingCourses).values(DEFAULT_TRAINING_COURSES.map((c) => ({ ...c, createdBy: HR_TRAINING_ACTOR.id })))
    .onConflictDoNothing().returning({ key: hrTrainingCourses.key });
  return rows.length;
}

type CourseRow = typeof hrTrainingCourses.$inferSelect;
type RecordRow = typeof hrTrainingRecords.$inferSelect;
type Job = { grade: string | null; employmentType: string } | undefined;

const courseView = (c: CourseRow): HrTrainingCourseView => ({
  key: c.key, name: c.name, audience: c.audience as HrTrainingAudience, validityMonths: c.validityMonths, dueAfterJoiningDays: c.dueAfterJoiningDays, active: c.active,
});

/** Every course (active first, then by name); `activeOnly` for the statuses and due lists. */
export async function listCourses(exec: Db | Tx, activeOnly = false): Promise<HrTrainingCourseView[]> {
  const rows = await (exec as Db).select().from(hrTrainingCourses).where(activeOnly ? eq(hrTrainingCourses.active, true) : undefined)
    .orderBy(asc(hrTrainingCourses.createdAt), asc(hrTrainingCourses.key));
  return rows.map(courseView).sort((a, b) => Number(b.active) - Number(a.active));
}

export async function addCourse(tx: Tx, actor: Actor, body: HrTrainingCourseBody): Promise<void> {
  const inserted = await tx.insert(hrTrainingCourses).values({
    key: body.key, name: body.name.trim(), audience: body.audience, validityMonths: body.validityMonths ?? null,
    dueAfterJoiningDays: body.dueAfterJoiningDays, createdBy: actor.id,
  }).onConflictDoNothing().returning({ key: hrTrainingCourses.key });
  if (inserted.length === 0) throw new HrError("course_key_taken");
  await appendEvent(tx, hrTrainingCourseSaved.make({ actor, payload: { courseKey: body.key, kind: "added", fields: Object.keys(body).filter((k) => k !== "key").sort() } }));
}

export async function changeCourse(tx: Tx, actor: Actor, key: string, patch: HrTrainingCoursePatch): Promise<void> {
  const row = (await tx.select().from(hrTrainingCourses).where(eq(hrTrainingCourses.key, key)).for("update"))[0];
  if (row === undefined) throw new HrError("course_not_found");
  const set: Partial<CourseRow> = {};
  if (patch.name !== undefined) set.name = patch.name.trim();
  if (patch.audience !== undefined) set.audience = patch.audience;
  if (patch.validityMonths !== undefined) set.validityMonths = patch.validityMonths;
  if (patch.dueAfterJoiningDays !== undefined) set.dueAfterJoiningDays = patch.dueAfterJoiningDays;
  if (patch.active !== undefined) set.active = patch.active;
  const fields = (Object.keys(set) as (keyof CourseRow)[]).filter((k) => set[k] !== row[k]).sort();
  if (fields.length === 0) throw new HrError("no_change");
  await tx.update(hrTrainingCourses).set(set).where(eq(hrTrainingCourses.key, key));
  await appendEvent(tx, hrTrainingCourseSaved.make({ actor, payload: { courseKey: key, kind: "changed", fields } }));
}

/** In the course's audience on the date the job is read at. A person who has left is in none. */
export function inAudience(audience: HrTrainingAudience, staff: Pick<StaffRow, "lifecycle">, job: Job): boolean {
  if (staff.lifecycle === "left") return false;
  if (audience === "everyone") return true;
  const group = clinicalGroupOf(job?.grade ?? null, job?.employmentType ?? null);
  return audience === "clinical" ? group !== null : group === "nurse";
}

/** Newest first: by the date done, then the time recorded. */
const newestFirst = (a: RecordRow, b: RecordRow): number =>
  a.doneOn !== b.doneOn ? (a.doneOn < b.doneOn ? 1 : -1) : b.createdAt.getTime() - a.createdAt.getTime();

export type TrainingStatus = { status: HrTrainingStatus; dueOn: string | null; validUntil: string | null; last: RecordRow | null };

/**
 * ONE PERSON, ONE COURSE, AT `asOf`. `records` are theirs for this course, any order, void ones included.
 * The newest record not void (done on or before `asOf`) decides: done while it has no end or ends more
 * than 30 days after `asOf`, due soon within 30 days (inclusive), overdue once its last valid day is past.
 * With none: due on joining + the course's window, due soon until then, overdue after.
 */
export function trainingStatus(
  course: Pick<HrTrainingCourseView, "audience" | "dueAfterJoiningDays">, staff: Pick<StaffRow, "lifecycle" | "joiningDate">, job: Job,
  records: readonly RecordRow[], asOf: string,
): TrainingStatus {
  if (!inAudience(course.audience, staff, job)) return { status: "not_needed", dueOn: null, validUntil: null, last: null };
  const last = records.filter((r) => r.voidedAt === null && r.doneOn <= asOf).sort(newestFirst)[0] ?? null;
  if (last === null) {
    const dueOn = addDays(staff.joiningDate, course.dueAfterJoiningDays);
    return { status: asOf <= dueOn ? "due_soon" : "overdue", dueOn, validUntil: null, last: null };
  }
  const until = last.validUntil;
  if (until === null || until > addDays(asOf, HR_TRAINING_DUE_SOON_DAYS)) return { status: "done", dueOn: null, validUntil: until, last };
  return { status: until < asOf ? "overdue" : "due_soon", dueOn: null, validUntil: until, last };
}

async function recordViews(exec: Db | Tx, rows: readonly RecordRow[]): Promise<Map<string, HrTrainingRecordView>> {
  if (rows.length === 0) return new Map();
  const sessionIds = [...new Set(rows.map((r) => r.sessionId).filter((x): x is string => x !== null))];
  const sessions = sessionIds.length === 0 ? [] : await (exec as Db).select({ id: hrTrainingSessions.id, trainerName: hrTrainingSessions.trainerName })
    .from(hrTrainingSessions).where(inArray(hrTrainingSessions.id, sessionIds));
  const trainers = new Map(sessions.map((s) => [s.id, s.trainerName]));
  const userIds = [...new Set(rows.flatMap((r) => [r.recordedBy, r.voidedBy]).filter((x): x is string => x !== null))];
  const names = new Map((userIds.length === 0 ? [] : await (exec as Db).select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, userIds)))
    .map((u) => [u.id, u.name]));
  const who = (id: string | null) => (id === null || !names.has(id) ? null : { userId: id, name: names.get(id)! });
  return new Map(rows.map((r) => [r.id, {
    id: r.id, courseKey: r.courseKey, doneOn: r.doneOn, validUntil: r.validUntil, sessionId: r.sessionId,
    trainerName: r.sessionId === null ? null : trainers.get(r.sessionId) ?? null, note: r.note, recordedBy: who(r.recordedBy),
    voidedAt: r.voidedAt === null ? null : r.voidedAt.toISOString(), voidedBy: who(r.voidedBy), voidReason: r.voidReason,
  }]));
}

/**
 * RECORD A SESSION: one session and one record per person, in one act. Refused whole — nothing written —
 * when the course is unknown or off, the date is ahead of `today`, a person is unknown, or a person is
 * outside the course's audience on the session date (`not_in_audience`, with their ids).
 *
 * #1200: a course whose key is also a credential kind roster records (today `bls`) also gives each
 * attendee WITH an active login that credential, in the same transaction, through roster's
 * `recordCredentialForHr`: valid from the session date until the day after the record's valid-until (a
 * credential stores the day it EXPIRES; the record its last valid day), so both lapse together; by the same
 * person, reference "Training session <id>", NOT verified (verifying stays another person's act). An
 * attendee without a login, or whose login is switched off, gets the training record only.
 */
export async function recordSession(tx: Tx, actor: Actor, body: HrTrainingSessionBody, today: string): Promise<HrTrainingSessionReply> {
  const course = (await tx.select().from(hrTrainingCourses).where(eq(hrTrainingCourses.key, body.courseKey)))[0];
  if (course === undefined) throw new HrError("course_not_found");
  if (!course.active) throw new HrError("course_inactive");
  if (!isIsoDate(body.heldOn) || body.heldOn > today) throw new HrError("bad_dates", { field: "heldOn" });
  const ids = [...new Set(body.staffIds)];
  const staff = await tx.select().from(hrStaff).where(inArray(hrStaff.id, ids));
  if (staff.length !== ids.length) {
    const found = new Set(staff.map((s) => s.id));
    throw new HrError("staff_not_found", { staffIds: ids.filter((id) => !found.has(id)) });
  }
  const jobs = await jobsForReading(tx, ids, body.heldOn);
  const outside = staff.filter((s) => !inAudience(course.audience as HrTrainingAudience, s, jobs.get(s.id))).map((s) => s.id);
  if (outside.length > 0) throw new HrError("not_in_audience", { staffIds: outside });

  const sessionId = newId();
  await tx.insert(hrTrainingSessions).values({
    id: sessionId, courseKey: course.key, heldOn: body.heldOn, trainerName: body.trainerName.trim(), note: body.note?.trim() || null, recordedBy: actor.id,
  });
  const validUntil = course.validityMonths === null ? null : addMonths(body.heldOn, course.validityMonths);
  const rows = await tx.insert(hrTrainingRecords).values(ids.map((hrStaffId) => ({
    id: newId(), hrStaffId, courseKey: course.key, doneOn: body.heldOn, validUntil, sessionId, recordedBy: actor.id, note: null,
  }))).returning();
  await appendEvent(tx, hrTrainingSessionRecorded.make({ actor, payload: { sessionId, courseKey: course.key, heldOn: body.heldOn, attendees: ids.length } }));
  for (const r of rows) {
    await appendEvent(tx, hrTrainingRecorded.make({ actor, payload: { staffId: r.hrStaffId, recordId: r.id, courseKey: r.courseKey, doneOn: r.doneOn, validUntil: r.validUntil, sessionId } }));
  }
  if ((HR_CREDENTIAL_KEYS as readonly string[]).includes(course.key)) {
    await recordTrainingCredentials(tx, actor, course.key as HrCredentialKey, sessionId, body.heldOn, validUntil, staff);
  }
  const views = await recordViews(tx, rows);
  return { sessionId, records: rows.map((r) => views.get(r.id)!) };
}

/** #1200 — the credential a credential-kind course gives each attendee with an active login; `hr.credential_recorded` each. */
async function recordTrainingCredentials(
  tx: Tx, actor: Actor, credentialKey: HrCredentialKey, sessionId: string, heldOn: string, validUntil: string | null, staff: readonly StaffRow[],
): Promise<void> {
  for (const s of staff) {
    if (s.userId === null) continue;
    const userId = s.userId;
    const recorded = await recordCredentialForHr(tx, actor, {
      userId, credentialKey, reference: `Training session ${sessionId}`,
      validFrom: istMidnight(heldOn), validTo: validUntil === null ? null : istMidnight(addDays(validUntil, 1)),
    }).catch((e: unknown) => {
      if (e instanceof RosterError && e.code === "unknown_user") return null; // login switched off: the record only
      throw e;
    });
    if (recorded === null) continue;
    await appendEvent(tx, hrCredentialRecorded.make({ actor, payload: { staffId: s.id, userId, credentialId: recorded.credentialId, credentialKey } }));
  }
}

/** VOID: once, with a reason (the body requires one) and who; `hr.training_record_voided` without the reason. Answers the staff id. */
export async function voidRecord(tx: Tx, actor: Actor, recordId: string, reason: string): Promise<string> {
  const row = (await tx.select().from(hrTrainingRecords).where(eq(hrTrainingRecords.id, recordId)).for("update"))[0];
  if (row === undefined) throw new HrError("training_record_not_found");
  if (row.voidedAt !== null) throw new HrError("already_voided");
  await tx.update(hrTrainingRecords).set({ voidedAt: new Date(), voidedBy: actor.id, voidReason: reason.trim() })
    .where(and(eq(hrTrainingRecords.id, recordId), isNull(hrTrainingRecords.voidedAt)));
  await appendEvent(tx, hrTrainingRecordVoided.make({ actor, payload: { staffId: row.hrStaffId, recordId, courseKey: row.courseKey } }));
  return row.hrStaffId;
}

/** The drawer's Training section: every active course, the person's status, the record it reads and the history. */
export async function staffTraining(exec: Db | Tx, staffId: string, asOf: string): Promise<HrStaffTrainingReply> {
  const s = (await (exec as Db).select().from(hrStaff).where(eq(hrStaff.id, staffId)))[0];
  if (s === undefined) throw new HrError("staff_not_found");
  const job = (await jobsForReading(exec, [staffId], asOf)).get(staffId);
  const courses = await listCourses(exec, true);
  const rows = await (exec as Db).select().from(hrTrainingRecords).where(eq(hrTrainingRecords.hrStaffId, staffId));
  const views = await recordViews(exec, rows);
  return {
    staffId, asOf,
    courses: courses.map((c) => {
      const mine = rows.filter((r) => r.courseKey === c.key);
      const st = trainingStatus(c, s, job, mine, asOf);
      return {
        courseKey: c.key, name: c.name, status: st.status, dueOn: st.dueOn, validUntil: st.validUntil,
        last: st.last === null ? null : views.get(st.last.id)!,
        history: [...mine].sort(newestFirst).map((r) => views.get(r.id)!),
      };
    }),
  };
}

type Everyone = { staff: StaffRow[]; jobs: Map<string, { grade: string | null; employmentType: string; departmentId: string | null }>; courses: HrTrainingCourseView[]; byStaff: Map<string, RecordRow[]> };

/** One read of everything the due list and the staff list's chip need: staff not left, jobs at `asOf`, active courses, records not void. */
async function everyone(exec: Db | Tx, asOf: string, staffRows?: readonly StaffRow[], jobs?: Everyone["jobs"]): Promise<Everyone> {
  const staff = (staffRows ?? await (exec as Db).select().from(hrStaff).orderBy(asc(hrStaff.fullName), asc(hrStaff.staffCode))).filter((s) => s.lifecycle !== "left");
  const courses = await listCourses(exec, true);
  const records = await (exec as Db).select().from(hrTrainingRecords).where(isNull(hrTrainingRecords.voidedAt));
  const byStaff = new Map<string, RecordRow[]>();
  for (const r of records) byStaff.set(r.hrStaffId, [...(byStaff.get(r.hrStaffId) ?? []), r]);
  return { staff, jobs: jobs ?? await jobsForReading(exec, null, asOf), courses, byStaff };
}

/** The staff list's "Training overdue" chip: the ids (not left) overdue on any active course at `asOf`. */
export async function trainingOverdueIds(exec: Db | Tx, staffRows: readonly StaffRow[], jobs: Everyone["jobs"], asOf: string): Promise<Set<string>> {
  const all = await everyone(exec, asOf, staffRows, jobs);
  const out = new Set<string>();
  for (const s of all.staff) {
    const mine = all.byStaff.get(s.id) ?? [];
    if (all.courses.some((c) => trainingStatus(c, s, all.jobs.get(s.id), mine.filter((r) => r.courseKey === c.key), asOf).status === "overdue")) out.add(s.id);
  }
  return out;
}

/** THE DUE LIST at `asOf`: due soon and overdue rows (overdue first, earliest date first), and the cards' counts per active course. */
export async function dueList(exec: Db | Tx, query: HrTrainingDueQuery, asOf: string): Promise<HrTrainingDueReply> {
  const all = await everyone(exec, asOf);
  const deptNames = new Map((await (exec as Db).select({ id: orgDepartments.id, name: orgDepartments.name }).from(orgDepartments)).map((d) => [d.id, d.name]));
  const counts = new Map(all.courses.map((c) => [c.key, { courseKey: c.key, overdue: 0, dueSoon: 0 }]));
  const rows: HrTrainingDueRow[] = [];
  for (const s of all.staff) {
    const job = all.jobs.get(s.id);
    if (query.departmentId !== undefined && job?.departmentId !== query.departmentId) continue;
    const mine = all.byStaff.get(s.id) ?? [];
    for (const c of all.courses) {
      const st = trainingStatus(c, s, job, mine.filter((r) => r.courseKey === c.key), asOf);
      if (st.status !== "overdue" && st.status !== "due_soon") continue;
      const count = counts.get(c.key)!;
      if (st.status === "overdue") count.overdue += 1; else count.dueSoon += 1;
      if (query.course !== undefined && c.key !== query.course) continue;
      if (query.status !== undefined && st.status !== query.status) continue;
      rows.push({
        staffId: s.id, fullName: s.fullName, staffCode: s.staffCode,
        departmentName: job?.departmentId ? deptNames.get(job.departmentId) ?? null : null,
        courseKey: c.key, status: st.status, dueOn: st.dueOn, validUntil: st.validUntil,
      });
    }
  }
  const when = (r: HrTrainingDueRow): string => r.dueOn ?? r.validUntil ?? "";
  rows.sort((a, b) => (a.status !== b.status ? (a.status === "overdue" ? -1 : 1) : when(a).localeCompare(when(b)) || a.fullName.localeCompare(b.fullName)));
  return { asOf, rows, counts: [...counts.values()] };
}
