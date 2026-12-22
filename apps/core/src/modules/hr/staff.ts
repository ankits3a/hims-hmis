import { and, asc, desc, eq, inArray, isNotNull, lte, ne, sql } from "drizzle-orm";
import { HR_JOINING_ITEMS, newId } from "@hmis/contracts";
import { ROSTER_GRADES, attStaff, events, hrChecklistItems, hrStaff, hrStaffJobs, orgDepartments, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { credentialFilterIds, privilegeReviewDueIds } from "./credentials";
import { addDays, defaultProbationEnd, isIsoDate, istDate, normaliseMobile, statusWord } from "./dates";
import { HrError } from "./errors";
import { creditOnJoin } from "./leave-jobs";
import { trainingOverdueIds } from "./training";
import { hrAttendancePinLinked, hrChecklistItemUpdated, hrStaffChanged, hrStaffConfirmed, hrStaffJoined } from "./events";
import type {
  Actor, HrChangeBody, HrChecklist, HrChecklistItemView, HrChecklistStatus, HrDetailsBody, HrDuplicateMatch, HrEmploymentType,
  HrExitReason, HrGender, HrHistoryItem, HrJobView, HrJoinBody, HrLifecycle, HrListQuery, HrStaffList, HrStaffRecord, HrStaffRow,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * HR-0 (#1178) — THE STAFF RECORD: join, dated job changes, the person's own details, confirmation,
 * the attendance pin, checklist items, and the three reads (list, record, history).
 *
 * Every act is one transaction and one audit event (`events.ts`). Every read resolves the job row in
 * force on `asOf` (`currentJobs`): the greatest `effective_from` on or before it. Nothing here selects
 * an Aadhaar hash, from `users` or from `att_staff`.
 */
export type StaffRow = typeof hrStaff.$inferSelect;
type JobRow = typeof hrStaffJobs.$inferSelect;

const GRADES: readonly string[] = ROSTER_GRADES;

async function staffFor(tx: Tx, id: string, lock = false): Promise<StaffRow> {
  const q = tx.select().from(hrStaff).where(eq(hrStaff.id, id));
  const row = (lock ? await q.for("update") : await q)[0];
  if (row === undefined) throw new HrError("staff_not_found");
  return row;
}

async function checkJobRefs(tx: Tx, job: { departmentId?: string | null; grade?: string | null; managerStaffId?: string | null }, self?: string): Promise<void> {
  if (job.departmentId !== undefined && job.departmentId !== null) {
    const d = await tx.select({ id: orgDepartments.id }).from(orgDepartments).where(eq(orgDepartments.id, job.departmentId));
    if (d.length === 0) throw new HrError("unknown_department");
  }
  if (job.grade !== undefined && job.grade !== null && !GRADES.includes(job.grade)) throw new HrError("bad_grade", { grades: GRADES });
  if (job.managerStaffId !== undefined && job.managerStaffId !== null) {
    if (job.managerStaffId === self) throw new HrError("unknown_manager");
    const m = await tx.select({ id: hrStaff.id }).from(hrStaff).where(eq(hrStaff.id, job.managerStaffId));
    if (m.length === 0) throw new HrError("unknown_manager");
  }
}

/** Optional phone input → ten digits, or a refusal naming the field. Null and absent pass through. */
function phone<T extends string | null | undefined>(raw: T, field: string): T extends string ? string : T {
  if (raw === undefined || raw === null || raw === "") return (raw === "" ? null : raw) as never;
  const m = normaliseMobile(raw);
  if (m === null) throw new HrError("bad_mobile", { field });
  return m as never;
}

/** A taken staff code: another record's, or any login's that is not this record's own. */
export async function staffCodeTaken(tx: Tx | Db, code: string, ownUserId: string | null = null): Promise<boolean> {
  const staff = await tx.select({ id: hrStaff.id }).from(hrStaff).where(sql`lower(${hrStaff.staffCode}) = lower(${code})`);
  if (staff.length > 0) return true;
  const logins = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.staffCode}) = lower(${code})`);
  return logins.some((u) => u.id !== ownUserId);
}

/** Records and logins whose mobile is `mobile` (ten digits). Names and codes, never the number. */
export async function duplicatesOf(tx: Tx | Db, mobile: string, exceptStaffId: string | null = null): Promise<HrDuplicateMatch[]> {
  const staff = await tx.select({ id: hrStaff.id, name: hrStaff.fullName, staffCode: hrStaff.staffCode, userId: hrStaff.userId }).from(hrStaff)
    .where(eq(hrStaff.mobile, mobile)).orderBy(asc(hrStaff.staffCode));
  const logins = await tx.select({ id: users.id, name: users.fullName, staffCode: users.staffCode }).from(users)
    .where(sql`right(regexp_replace(coalesce(${users.phone}, ''), '\\D', '', 'g'), 10) = ${mobile}`).orderBy(asc(users.staffCode));
  const linked = new Set(staff.map((s) => s.userId).filter((u): u is string => u !== null));
  return [
    ...staff.filter((s) => s.id !== exceptStaffId).map((s) => ({ kind: "staff" as const, id: s.id, name: s.name, staffCode: s.staffCode })),
    ...logins.filter((u) => !linked.has(u.id)).map((u) => ({ kind: "login" as const, id: u.id, name: u.name, staffCode: u.staffCode })),
  ];
}

/** Links a machine pin to a record (one pin, one record). The machine's own copy is never written. */
export async function linkPin(tx: Tx, actor: Actor, staffId: string, rawPin: string): Promise<void> {
  const pin = rawPin.trim();
  const staff = await staffFor(tx, staffId, true);
  if (staff.attendancePin === pin) return;
  const machine = await tx.select({ pin: attStaff.pin }).from(attStaff).where(eq(attStaff.pin, pin));
  if (machine.length === 0) throw new HrError("unknown_pin");
  const holder = await tx.select({ id: hrStaff.id }).from(hrStaff).where(and(eq(hrStaff.attendancePin, pin), ne(hrStaff.id, staffId)));
  if (holder.length > 0) throw new HrError("pin_taken");
  await tx.update(hrStaff).set({ attendancePin: pin, updatedBy: actor.id, updatedAt: new Date() }).where(eq(hrStaff.id, staffId));
  await appendEvent(tx, hrAttendancePinLinked.make({ actor, payload: { staffId, pin, previousPin: staff.attendancePin } }));
}

/** JOIN: one record, its first job row (from the joining date), seven joining items, optionally a pin — one act. */
export async function joinStaff(tx: Tx, actor: Actor, body: HrJoinBody, today: string = istDate(new Date())): Promise<string> {
  const mobile = phone(body.mobile, "mobile");
  const emergencyPhone = phone(body.emergencyPhone, "emergencyPhone");
  if (!isIsoDate(body.joiningDate)) throw new HrError("bad_dates", { field: "joiningDate" });
  for (const [field, d] of [["dateOfBirth", body.dateOfBirth], ["contractEndsOn", body.contractEndsOn], ["probationEndsOn", body.probationEndsOn]] as const) {
    if (d !== undefined && d !== null && !isIsoDate(d)) throw new HrError("bad_dates", { field });
  }
  if (body.employmentType === "fixed_term" && body.contractEndsOn === undefined) throw new HrError("contract_end_required");
  if (body.contractEndsOn !== undefined && body.contractEndsOn < body.joiningDate) throw new HrError("bad_dates", { field: "contractEndsOn" });
  if (body.probationEndsOn !== undefined && body.probationEndsOn !== null && body.probationEndsOn < body.joiningDate) throw new HrError("bad_dates", { field: "probationEndsOn" });
  await checkJobRefs(tx, body);

  // The code first (a hard refusal), then the person (a question HR may answer "a different person").
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('hr_staff_join'))`);
  if (await staffCodeTaken(tx, body.staffCode)) throw new HrError("staff_code_taken");
  if (mobile !== null && mobile !== undefined && body.confirmDistinct !== true) {
    const matches = await duplicatesOf(tx, mobile);
    if (matches.length > 0) throw new HrError("possible_duplicate", { matches });
  }

  const id = newId();
  const contractEndsOn = body.contractEndsOn ?? null;
  const probationEndsOn = body.probationEndsOn === undefined
    ? defaultProbationEnd(body.employmentType, body.joiningDate, contractEndsOn)
    : body.probationEndsOn;
  await tx.insert(hrStaff).values({
    id, staffCode: body.staffCode, fullName: body.fullName, gender: body.gender ?? null, dateOfBirth: body.dateOfBirth ?? null,
    mobile: mobile ?? null, email: body.email ?? null, emergencyName: body.emergencyName ?? null, emergencyPhone: emergencyPhone ?? null,
    needsLogin: body.needsLogin ?? false, joiningDate: body.joiningDate, probationEndsOn, contractEndsOn,
    createdBy: actor.id, updatedBy: actor.id,
  });
  await tx.insert(hrStaffJobs).values({
    id: newId(), staffId: id, effectiveFrom: body.joiningDate, employmentType: body.employmentType,
    departmentId: body.departmentId ?? null, grade: body.grade ?? null, designation: body.designation ?? null,
    managerStaffId: body.managerStaffId ?? null, earnsOvertime: body.earnsOvertime ?? null, reason: "joined", createdBy: actor.id,
  });
  await tx.insert(hrChecklistItems).values(HR_JOINING_ITEMS.map((itemKey) => ({ id: newId(), staffId: id, list: "joining", itemKey })));
  await appendEvent(tx, hrStaffJoined.make({
    actor, payload: { staffId: id, staffCode: body.staffCode, joiningDate: body.joiningDate, employmentType: body.employmentType, needsLogin: body.needsLogin ?? false, attendancePin: null },
  }));
  if (body.attendancePin !== undefined) await linkPin(tx, actor, id, body.attendancePin);
  // HR-2 (#1180) — a joiner of this year or later gets the year's yearly leave, pro rata from joining.
  await creditOnJoin(tx, actor, id, body.joiningDate, today);
  return id;
}

const JOB_FIELDS = ["employmentType", "departmentId", "grade", "designation", "managerStaffId", "earnsOvertime"] as const;

/** A DATED job change: a new row from `effectiveFrom`, copying every field the change does not name from the row then in force. */
export async function changeJob(tx: Tx, actor: Actor, staffId: string, body: HrChangeBody, today: string = istDate(new Date())): Promise<string> {
  const staff = await staffFor(tx, staffId, true);
  if (staff.lifecycle === "left") throw new HrError("already_left");
  if (!isIsoDate(body.effectiveFrom)) throw new HrError("bad_dates", { field: "effectiveFrom" });
  if (body.effectiveFrom < staff.joiningDate) throw new HrError("change_before_joining");
  await checkJobRefs(tx, body, staffId);
  const base = (await jobsOf(tx, [staffId], body.effectiveFrom)).get(staffId);
  if (base === undefined) throw new HrError("change_before_joining");
  if (base.effectiveFrom === body.effectiveFrom) throw new HrError("change_date_taken");
  const next = {
    employmentType: body.employmentType ?? base.employmentType,
    departmentId: body.departmentId === undefined ? base.departmentId : body.departmentId,
    grade: body.grade === undefined ? base.grade : body.grade,
    designation: body.designation === undefined ? base.designation : body.designation,
    managerStaffId: body.managerStaffId === undefined ? base.managerStaffId : body.managerStaffId,
    earnsOvertime: body.earnsOvertime === undefined ? base.earnsOvertime : body.earnsOvertime,
  };
  const fields = JOB_FIELDS.filter((f) => next[f] !== base[f]);
  if (fields.length === 0) throw new HrError("no_change");
  const jobId = newId();
  try {
    await tx.insert(hrStaffJobs).values({ id: jobId, staffId, effectiveFrom: body.effectiveFrom, ...next, reason: body.reason, createdBy: actor.id });
  } catch (e) {
    if ((e as { constraint?: string }).constraint === "hr_staff_jobs_staff_from_ux") throw new HrError("change_date_taken");
    throw e;
  }
  await appendEvent(tx, hrStaffChanged.make({ actor, payload: { staffId, kind: "job", jobId, effectiveFrom: body.effectiveFrom, fields: [...fields] } }));
  // HR-2 (#1180) — a type that first brings yearly leave credits the rest of that year (once per year: period).
  if (fields.includes("employmentType")) await creditOnJoin(tx, actor, staffId, body.effectiveFrom, today);
  return jobId;
}

/** The person's own details. The event names the FIELDS changed, never their values. */
export async function changeDetails(tx: Tx, actor: Actor, staffId: string, body: HrDetailsBody): Promise<void> {
  const staff = await staffFor(tx, staffId, true);
  const set: Partial<typeof hrStaff.$inferInsert> = {};
  if (body.fullName !== undefined) set.fullName = body.fullName;
  if (body.gender !== undefined) set.gender = body.gender;
  if (body.dateOfBirth !== undefined) set.dateOfBirth = body.dateOfBirth;
  if (body.mobile !== undefined) set.mobile = phone(body.mobile, "mobile");
  if (body.email !== undefined) set.email = body.email;
  if (body.emergencyName !== undefined) set.emergencyName = body.emergencyName;
  if (body.emergencyPhone !== undefined) set.emergencyPhone = phone(body.emergencyPhone, "emergencyPhone");
  if (body.needsLogin !== undefined) set.needsLogin = body.needsLogin;
  if (body.probationEndsOn !== undefined) set.probationEndsOn = body.probationEndsOn;
  if (body.contractEndsOn !== undefined) set.contractEndsOn = body.contractEndsOn;
  for (const d of [set.dateOfBirth, set.probationEndsOn, set.contractEndsOn]) {
    if (d !== undefined && d !== null && !isIsoDate(d)) throw new HrError("bad_dates");
  }
  const fields = (Object.keys(set) as (keyof typeof set)[]).filter((k) => set[k] !== staff[k as keyof StaffRow]);
  if (fields.length === 0) throw new HrError("no_change");
  await tx.update(hrStaff).set({ ...set, updatedBy: actor.id, updatedAt: new Date() }).where(eq(hrStaff.id, staffId));
  await appendEvent(tx, hrStaffChanged.make({ actor, payload: { staffId, kind: "details", fields: fields.map(String) } }));
}

export async function confirmStaff(tx: Tx, actor: Actor, staffId: string, confirmedOn: string): Promise<void> {
  const staff = await staffFor(tx, staffId, true);
  if (staff.lifecycle === "left") throw new HrError("already_left");
  if (!isIsoDate(confirmedOn) || confirmedOn < staff.joiningDate) throw new HrError("bad_dates", { field: "confirmedOn" });
  await tx.update(hrStaff).set({ confirmedOn, updatedBy: actor.id, updatedAt: new Date() }).where(eq(hrStaff.id, staffId));
  await appendEvent(tx, hrStaffConfirmed.make({ actor, payload: { staffId, confirmedOn } }));
}

export async function updateChecklistItem(
  tx: Tx, actor: Actor, staffId: string, list: HrChecklist, itemKey: string, status: HrChecklistStatus, note: string | undefined,
): Promise<void> {
  await staffFor(tx, staffId);
  const done = status === "open" ? { doneBy: null, doneAt: null } : { doneBy: actor.id, doneAt: new Date() };
  const updated = await tx.update(hrChecklistItems).set({ status, ...done, ...(note === undefined ? {} : { note: note === "" ? null : note }) })
    .where(and(eq(hrChecklistItems.staffId, staffId), eq(hrChecklistItems.list, list), eq(hrChecklistItems.itemKey, itemKey)))
    .returning({ id: hrChecklistItems.id });
  if (updated.length === 0) throw new HrError("unknown_checklist_item");
  await appendEvent(tx, hrChecklistItemUpdated.make({ actor, payload: { staffId, list, itemKey, status } }));
}

// ─────────────────────────────────────────── reads ───────────────────────────────────────────

/** The job row in force on `asOf` for each staff id (`ids` null: everyone): the greatest `effective_from` ≤ `asOf`. */
export async function jobsOf(exec: Db | Tx, ids: readonly string[] | null, asOf: string): Promise<Map<string, JobRow>> {
  if (ids !== null && ids.length === 0) return new Map();
  const rows = await (exec as Db).selectDistinctOn([hrStaffJobs.staffId]).from(hrStaffJobs)
    .where(and(lte(hrStaffJobs.effectiveFrom, asOf), ids === null ? undefined : inArray(hrStaffJobs.staffId, [...ids])))
    .orderBy(asc(hrStaffJobs.staffId), desc(hrStaffJobs.effectiveFrom));
  return new Map(rows.map((r) => [r.staffId, r]));
}

/**
 * The job a person reads on `asOf`: the row in force, or — before their first row (a person still
 * joining) — the first row, the job they join into. Everyone with any row has one.
 */
export async function jobsForReading(exec: Db | Tx, ids: readonly string[] | null, asOf: string): Promise<Map<string, JobRow>> {
  const inForce = await jobsOf(exec, ids, asOf);
  const rest = ids === null ? null : ids.filter((id) => !inForce.has(id));
  if (rest !== null && rest.length === 0) return inForce;
  const firsts = await (exec as Db).selectDistinctOn([hrStaffJobs.staffId]).from(hrStaffJobs)
    .where(rest === null ? undefined : inArray(hrStaffJobs.staffId, rest))
    .orderBy(asc(hrStaffJobs.staffId), asc(hrStaffJobs.effectiveFrom));
  for (const f of firsts) if (!inForce.has(f.staffId)) inForce.set(f.staffId, f);
  return inForce;
}

async function namesOf(exec: Db | Tx, table: "departments" | "staff" | "users", ids: (string | null)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => x !== null))];
  if (want.length === 0) return new Map();
  const rows = table === "departments"
    ? await (exec as Db).select({ id: orgDepartments.id, name: orgDepartments.name }).from(orgDepartments).where(inArray(orgDepartments.id, want))
    : table === "staff"
      ? await (exec as Db).select({ id: hrStaff.id, name: hrStaff.fullName }).from(hrStaff).where(inArray(hrStaff.id, want))
      : await (exec as Db).select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, want));
  return new Map(rows.map((r) => [r.id, r.name]));
}

function jobView(j: JobRow, depts: Map<string, string>, staffNames: Map<string, string>): HrJobView {
  return {
    id: j.id, effectiveFrom: j.effectiveFrom, employmentType: j.employmentType as HrEmploymentType,
    departmentId: j.departmentId, departmentName: j.departmentId === null ? null : depts.get(j.departmentId) ?? null,
    grade: j.grade, designation: j.designation, managerStaffId: j.managerStaffId,
    managerName: j.managerStaffId === null ? null : staffNames.get(j.managerStaffId) ?? null, reason: j.reason, earnsOvertime: j.earnsOvertime,
  };
}

function rowOf(s: StaffRow, job: JobRow | undefined, depts: Map<string, string>, asOf: string): HrStaffRow {
  return {
    id: s.id, staffCode: s.staffCode, fullName: s.fullName, status: statusWord(s.lifecycle as HrLifecycle, s.joiningDate, asOf),
    employmentType: (job?.employmentType ?? null) as HrEmploymentType | null,
    departmentId: job?.departmentId ?? null, departmentName: job?.departmentId ? depts.get(job.departmentId) ?? null : null,
    designation: job?.designation ?? null, grade: job?.grade ?? null,
    joiningDate: s.joiningDate, probationEndsOn: s.probationEndsOn, confirmedOn: s.confirmedOn, lastWorkingDay: s.lastWorkingDay,
    needsLogin: s.needsLogin, hasLogin: s.userId !== null, attendancePin: s.attendancePin, mobile: s.mobile,
  };
}

export const LIST_LIMIT = 500;

/**
 * THE LIST, as of `asOf`. Search by name, staff code or mobile digits; every chip is a filter here, not
 * on the screen. A job filter (type, department) reads the row in force on `asOf`; a person whose first
 * row is still ahead has no type or department yet. Hospital-sized (a few thousand rows), so the
 * filters run over one read.
 */
export async function listStaff(db: Db, query: HrListQuery, today: string): Promise<HrStaffList> {
  const asOf = query.asOf ?? today;
  const staff = await db.select().from(hrStaff).orderBy(asc(hrStaff.fullName), asc(hrStaff.staffCode));
  const jobs = await jobsForReading(db, null, asOf);
  const deptRows = await db.select({ id: orgDepartments.id, name: orgDepartments.name, active: orgDepartments.active }).from(orgDepartments);
  const depts = new Map(deptRows.map((d) => [d.id, d.name]));
  const q = (query.q ?? "").toLowerCase();
  const digits = q.replace(/\D/g, "");
  const dueBy = query.probationDueDays === undefined ? null : addDays(asOf, query.probationDueDays);
  // #1179 HR-1 — the credential and privilege-review filters, each one read for the whole list.
  const credentialHit = query.credentials === undefined ? null : await credentialFilterIds(db, staff, jobs, query.credentials, asOf);
  const reviewHit = query.privilegeReview === undefined ? null : await privilegeReviewDueIds(db, asOf);
  // #1181 HR-3 — overdue on any active training course.
  const trainingHit = query.training === undefined ? null : await trainingOverdueIds(db, staff, jobs, asOf);
  const rows = staff.filter((s) => {
    const job = jobs.get(s.id);
    const word = statusWord(s.lifecycle as HrLifecycle, s.joiningDate, asOf);
    if (q !== "" && !(s.fullName.toLowerCase().includes(q) || s.staffCode.toLowerCase().includes(q) || (digits.length >= 3 && (s.mobile ?? "").includes(digits)))) return false;
    if (query.type !== undefined && job?.employmentType !== query.type) return false;
    if (query.departmentId !== undefined && job?.departmentId !== query.departmentId) return false;
    if (query.status !== undefined && word !== query.status) return false;
    if (query.needsLogin === true && !(s.needsLogin && s.userId === null && s.lifecycle !== "left")) return false;
    if (query.noPin === true && s.attendancePin !== null) return false;
    if (query.toConfirm === true && job?.employmentType !== "to_confirm") return false;
    if (credentialHit !== null && !credentialHit.has(s.id)) return false;
    if (reviewHit !== null && !reviewHit.has(s.id)) return false;
    if (trainingHit !== null && !trainingHit.has(s.id)) return false;
    if (dueBy !== null && !(s.probationEndsOn !== null && s.confirmedOn === null && s.lifecycle !== "left" && s.probationEndsOn >= asOf && s.probationEndsOn <= dueBy)) return false;
    return true;
  });
  return {
    asOf, total: rows.length,
    rows: rows.slice(0, LIST_LIMIT).map((s) => rowOf(s, jobs.get(s.id), depts, asOf)),
    departments: deptRows.filter((d) => d.active).map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** THE RECORD as of `asOf`: the job in force and the next one, checklist, links and machine suggestions by mobile. */
export async function recordOf(exec: Db | Tx, id: string, asOf: string): Promise<HrStaffRecord> {
  const s = await staffFor(exec as Tx, id);
  const all = await (exec as Db).select().from(hrStaffJobs).where(eq(hrStaffJobs.staffId, id)).orderBy(asc(hrStaffJobs.effectiveFrom));
  const job = [...all].reverse().find((j) => j.effectiveFrom <= asOf) ?? all[0];
  const next = all.find((j) => j.effectiveFrom > asOf && j.id !== job?.id);
  const depts = await namesOf(exec, "departments", all.map((j) => j.departmentId));
  const managers = await namesOf(exec, "staff", all.map((j) => j.managerStaffId));
  const checklist = await (exec as Db).select().from(hrChecklistItems).where(eq(hrChecklistItems.staffId, id))
    .orderBy(asc(hrChecklistItems.list), asc(hrChecklistItems.itemKey));
  const login = s.userId === null ? null
    : (await (exec as Db).select({ userId: users.id, username: users.username, active: users.active }).from(users).where(eq(users.id, s.userId)))[0] ?? null;
  const machine = s.attendancePin === null ? null
    : (await (exec as Db).select({ pin: attStaff.pin, name: attStaff.name, dept: attStaff.dept, status: attStaff.status }).from(attStaff).where(eq(attStaff.pin, s.attendancePin)))[0] ?? null;
  return {
    ...rowOf(s, job, depts, asOf),
    lifecycle: s.lifecycle as HrLifecycle, gender: s.gender as HrGender | null, dateOfBirth: s.dateOfBirth, email: s.email,
    emergencyName: s.emergencyName, emergencyPhone: s.emergencyPhone, contractEndsOn: s.contractEndsOn,
    noticeGivenOn: s.noticeGivenOn, exitReason: s.exitReason as HrExitReason | null, leftAt: s.leftAt === null ? null : s.leftAt.toISOString(),
    asOf,
    job: job === undefined ? null : jobView(job, depts, managers),
    nextJob: next === undefined ? null : jobView(next, depts, managers),
    checklist: checklist.map((c): HrChecklistItemView => ({
      list: c.list as HrChecklist, itemKey: c.itemKey, status: c.status as HrChecklistStatus, doneBy: c.doneBy,
      doneAt: c.doneAt === null ? null : c.doneAt.toISOString(), note: c.note,
    })),
    links: { login, attendancePin: s.attendancePin, machine },
    suggestions: s.attendancePin === null ? await machineSuggestions(exec, s.mobile) : [],
  };
}

/**
 * Machine people whose mobile is this record's and whom no HR record holds yet. The machine's mobiles
 * are not normalised, so the comparison is the same ten-digit normalisation on both sides.
 */
export async function machineSuggestions(exec: Db | Tx, mobile: string | null): Promise<HrStaffRecord["suggestions"]> {
  if (mobile === null) return [];
  const rows = await (exec as Db).select({ pin: attStaff.pin, name: attStaff.name, dept: attStaff.dept, post: attStaff.post, status: attStaff.status, mobile: attStaff.mobile })
    .from(attStaff).where(and(isNotNull(attStaff.mobile), sql`right(regexp_replace(${attStaff.mobile}, '\\D', '', 'g'), 10) = ${mobile}`))
    .orderBy(asc(attStaff.pin));
  const taken = new Set((await (exec as Db).select({ pin: hrStaff.attendancePin }).from(hrStaff).where(isNotNull(hrStaff.attendancePin))).map((r) => r.pin));
  return rows.filter((r) => normaliseMobile(r.mobile) === mobile && !taken.has(r.pin))
    .map(({ pin, name, dept, post, status }) => ({ pin, name, dept, post, status }));
}

const KIND_BY_EVENT: Record<string, HrHistoryItem["kind"]> = {
  "hr.staff_joined": "joined", "hr.staff_confirmed": "confirmed", "hr.attendance_pin_linked": "attendance_pin_linked",
  "hr.login_linked": "login_linked", "hr.notice_recorded": "notice_recorded", "hr.staff_left": "left", "hr.staff_imported": "imported",
  "hr.checklist_item_updated": "checklist_item_updated",
  // #1179 HR-1 — credentials and privileges.
  "hr.credential_recorded": "credential_recorded", "hr.credential_verified": "credential_verified",
  "hr.privilege_granted": "privilege_granted", "hr.privilege_withdrawn": "privilege_withdrawn",
  // #1181 HR-3 — training.
  "hr.training_recorded": "training_recorded", "hr.training_record_voided": "training_voided",
  // #1183 HR-5 — letters (the label only; the pay figure is never in the event).
  "hr.letter_issued": "letter_issued",
};

/**
 * HISTORY, newest first: every job row (when it was recorded, its date, who and why) and every other
 * act on the record from the audit log (who and when). A notice's reason is not shown here: it is on
 * the record, for HR, and nowhere in the log.
 */
export async function historyOf(exec: Db | Tx, id: string): Promise<HrHistoryItem[]> {
  await staffFor(exec as Tx, id);
  const jobs = await (exec as Db).select().from(hrStaffJobs).where(eq(hrStaffJobs.staffId, id));
  const acts = await (exec as Db).select({ name: events.name, occurredAt: events.occurredAt, actorType: events.actorType, actorId: events.actorId, payload: events.payload })
    .from(events).where(and(eq(events.module, "hr"), sql`${events.payload}->>'staffId' = ${id}`));
  const people = await namesOf(exec, "users", [...jobs.map((j) => j.createdBy), ...acts.map((a) => a.actorId)]);
  const depts = await namesOf(exec, "departments", jobs.map((j) => j.departmentId));
  const managers = await namesOf(exec, "staff", jobs.map((j) => j.managerStaffId));
  const who = (userId: string): HrHistoryItem["who"] => (people.has(userId) ? { userId, name: people.get(userId)! } : null);
  const items: HrHistoryItem[] = [
    ...jobs.filter((j) => j.reason !== "joined" && j.reason !== "import").map((j): HrHistoryItem => ({
      kind: "job_changed", at: j.createdAt.toISOString(), effectiveFrom: j.effectiveFrom, who: who(j.createdBy), why: j.reason, job: jobView(j, depts, managers),
    })),
    ...acts.flatMap((a): HrHistoryItem[] => {
      const p = a.payload as { kind?: string; effectiveFrom?: string; joiningDate?: string };
      if (a.name === "hr.staff_changed") {
        if (p.kind === "job") return []; // the job row itself is the item, with its reason
        return [{ kind: "details_changed", at: a.occurredAt.toISOString(), who: who(a.actorId), why: null }];
      }
      const kind = KIND_BY_EVENT[a.name];
      if (kind === undefined) return [];
      const first = jobs.find((j) => j.reason === "joined" || j.reason === "import");
      return [{
        kind, at: a.occurredAt.toISOString(), who: who(a.actorId), why: null,
        ...(kind === "joined" || kind === "imported" ? { effectiveFrom: p.joiningDate ?? first?.effectiveFrom, ...(first ? { job: jobView(first, depts, managers) } : {}) } : {}),
      }];
    }),
  ];
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
