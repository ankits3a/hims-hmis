import { asc, desc, eq, inArray, ne } from "drizzle-orm";
import { HR_HEPB_IMMUNE_MIU, newId } from "@hmis/contracts";
import { hrExposures, hrHealthChecks, hrHepbDoses, hrHepbTitres, hrStaff, orgDepartments } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { raiseNotice } from "../../kernel/alerts/notices";
import { dutyManagersAt, onDutyNow, orgDepartmentByCode } from "../roster";
import { addDays, addMonths, istDate } from "./dates";
import { HrError } from "./errors";
import { hrOccHealthRecorded } from "./events";
import { jobsForReading } from "./staff";
import type {
  Actor, HrCheckOutcome, HrChecksView, HrExposureKind, HrExposureReportBody, HrExposureUpdateBody, HrExposureView, HrFollowUp,
  HrHealthCheckBody, HrHepbDose, HrHepbDoseBody, HrHepbView, HrMeHealthReply, HrOccHealthDue, HrOccHealthRegister, HrOccPerson, HrPepBand, HrTitreBody,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { HR_OCCHEALTH_ACTS } from "./events";

/**
 * ═══ HR-7 (#1185) — THE OCCUPATIONAL HEALTH REGISTER ═══
 *
 * The staff health doctor's alone (`hr.occhealth.manage`). Every status and due date is computed here at
 * the caller's `asOf` and never stored. Every write appends one `hr.occhealth_recorded` carrying ids and the
 * kind of act. Nothing here is read by `recordOf`, `historyOf`, `meReply`, the list or an export.
 */
type DoseRow = typeof hrHepbDoses.$inferSelect;
type TitreRow = typeof hrHepbTitres.$inferSelect;
type ExposureRow = typeof hrExposures.$inferSelect;
type CheckRow = typeof hrHealthChecks.$inferSelect;
type Act = (typeof HR_OCCHEALTH_ACTS)[number];

/** The alert kind (`kernel/notify/reach.ts` lane `now`, `kernel/push/phone-push.ts` category `alert`). */
export const NOTICE_EXPOSURE_REPORTED = "hr_exposure_reported";
/** The Emergency department's code in the org masters (roster `ORG_DEPARTMENTS`: "Casualty"). */
export const EMERGENCY_DEPARTMENT_CODE = "CAS";
/** Due lists look this far ahead for a dose, a titre or a follow-up (a health check is listed only once overdue). */
export const OCC_DUE_AHEAD_DAYS = 14;
/** A report or a PEP time a few minutes "ahead" is a phone clock, not the future. */
const CLOCK_SKEW_MS = 5 * 60_000;

/* ═══════════════════════════════ pure rules ═══════════════════════════════ */

const PREVIOUS: Record<HrHepbDose, HrHepbDose | null> = { "1": null, "2": "1", "3": "2", booster: "3" };

/**
 * Hepatitis B at `asOf` (doses and titres dated after `asOf` are not yet there). Schedule 0, 1, 6 months
 * from dose 1. After dose 3 — or a booster — the titre is due a month later; the newest titre taken on or
 * after the last shot decides Immune (≥ 10 mIU/mL) or Titre low.
 */
export function hepbView(doses: readonly Pick<DoseRow, "id" | "dose" | "givenOn">[], titres: readonly Pick<TitreRow, "id" | "valueMiu" | "testedOn">[], asOf: string): HrHepbView {
  const given = doses.filter((d) => d.givenOn <= asOf);
  const on = new Map(given.map((d) => [d.dose, d.givenOn]));
  const d1 = on.get("1") ?? null;
  const schedule: HrHepbView["schedule"] = [
    { dose: "1", dueOn: d1, givenOn: d1 },
    { dose: "2", dueOn: d1 === null ? null : addMonths(d1, 1), givenOn: on.get("2") ?? null },
    { dose: "3", dueOn: d1 === null ? null : addMonths(d1, 6), givenOn: on.get("3") ?? null },
  ];
  const view = (status: HrHepbView["status"], nextDueOn: string | null): HrHepbView => ({
    status, nextDueOn, schedule,
    doses: [...doses].sort((a, b) => a.givenOn.localeCompare(b.givenOn)).map((d) => ({ id: d.id, dose: d.dose as HrHepbDose, givenOn: d.givenOn })),
    titres: [...titres].sort((a, b) => a.testedOn.localeCompare(b.testedOn)).map((t) => ({ id: t.id, valueMiu: Number(t.valueMiu), testedOn: t.testedOn })),
  });
  if (given.length === 0) return view("not_started", null);
  const d3 = on.get("3");
  if (d3 === undefined) return view("in_progress", d1 === null ? null : on.has("2") ? addMonths(d1, 6) : addMonths(d1, 1));
  const booster = on.get("booster");
  const lastShot = booster !== undefined && booster > d3 ? booster : d3;
  const latest = titres.filter((t) => t.testedOn <= asOf && t.testedOn >= lastShot).sort((a, b) => b.testedOn.localeCompare(a.testedOn))[0];
  if (latest === undefined) return view("titre_due", addMonths(lastShot, 1));
  return view(Number(latest.valueMiu) >= HR_HEPB_IMMUNE_MIU ? "immune" : "titre_low", null);
}

export function pepBandOf(minutes: number): HrPepBand {
  if (minutes <= 120) return "within_2h";
  if (minutes <= 4320) return "2_to_72h";
  return "over_72h";
}

/** One exposure: the PEP delay in minutes (null until PEP starts) and the follow-ups from the IST date it happened. */
export function exposureView(e: ExposureRow): HrExposureView {
  const minutes = e.pepStartedAt === null ? null : Math.round((e.pepStartedAt.getTime() - e.occurredAt.getTime()) / 60_000);
  const day = istDate(e.occurredAt);
  const followUps: { key: HrFollowUp; dueOn: string; doneOn: string | null }[] = [
    { key: "6w", dueOn: addDays(day, 42), doneOn: e.fu6wDoneOn },
    { key: "3m", dueOn: addMonths(day, 3), doneOn: e.fu3mDoneOn },
    { key: "6m", dueOn: addMonths(day, 6), doneOn: e.fu6mDoneOn },
  ];
  return {
    id: e.id, occurredAt: e.occurredAt.toISOString(), kind: e.kind as HrExposureKind, sourceKnown: e.sourceKnown,
    pepStartedAt: e.pepStartedAt?.toISOString() ?? null, pepDelayMinutes: minutes, pepBand: minutes === null ? null : pepBandOf(minutes),
    reportedAt: e.createdAt.toISOString(), followUps,
  };
}

/** Next due = the newest check on or before `asOf` + 12 months; nobody checked yet: joining + 30 days. Overdue only after that date. */
export function checksView(checks: readonly CheckRow[], joiningDate: string, asOf: string): HrChecksView {
  const latest = checks.filter((c) => c.doneOn <= asOf).sort((a, b) => b.doneOn.localeCompare(a.doneOn))[0];
  const nextDueOn = latest === undefined ? addDays(joiningDate, 30) : addMonths(latest.doneOn, 12);
  return {
    nextDueOn, overdue: nextDueOn < asOf,
    items: [...checks].sort((a, b) => b.doneOn.localeCompare(a.doneOn)).map((c) => ({ id: c.id, doneOn: c.doneOn, outcome: c.outcome as HrCheckOutcome })),
  };
}

/* ═══════════════════════════════ reads ═══════════════════════════════ */

type StaffBit = { id: string; fullName: string; staffCode: string; joiningDate: string };

async function peopleOf(exec: Db | Tx, staff: readonly StaffBit[], asOf: string): Promise<Map<string, HrOccPerson>> {
  const jobs = await jobsForReading(exec, staff.map((s) => s.id), asOf);
  const deptIds = [...new Set([...jobs.values()].map((j) => j.departmentId).filter((d): d is string => d !== null))];
  const names = new Map(deptIds.length === 0 ? [] : (await (exec as Db).select({ id: orgDepartments.id, name: orgDepartments.name })
    .from(orgDepartments).where(inArray(orgDepartments.id, deptIds))).map((d) => [d.id, d.name]));
  return new Map(staff.map((s) => {
    const dept = jobs.get(s.id)?.departmentId ?? null;
    return [s.id, { staffId: s.id, fullName: s.fullName, staffCode: s.staffCode, departmentName: dept === null ? null : names.get(dept) ?? null }];
  }));
}

const staffCols = { id: hrStaff.id, fullName: hrStaff.fullName, staffCode: hrStaff.staffCode, joiningDate: hrStaff.joiningDate };

/** One person's register at `asOf`. */
export async function occHealthRegister(exec: Db | Tx, staffId: string, asOf: string): Promise<HrOccHealthRegister> {
  const s = (await (exec as Db).select(staffCols).from(hrStaff).where(eq(hrStaff.id, staffId)))[0];
  if (s === undefined) throw new HrError("staff_not_found");
  const person = (await peopleOf(exec, [s], asOf)).get(s.id)!;
  const doses = await (exec as Db).select().from(hrHepbDoses).where(eq(hrHepbDoses.hrStaffId, staffId));
  const titres = await (exec as Db).select().from(hrHepbTitres).where(eq(hrHepbTitres.hrStaffId, staffId));
  const exposures = await (exec as Db).select().from(hrExposures).where(eq(hrExposures.hrStaffId, staffId)).orderBy(desc(hrExposures.occurredAt), desc(hrExposures.id));
  const checks = await (exec as Db).select().from(hrHealthChecks).where(eq(hrHealthChecks.hrStaffId, staffId));
  return { ...person, asOf, hepb: hepbView(doses, titres, asOf), exposures: exposures.map(exposureView), checks: checksView(checks, s.joiningDate, asOf) };
}

function groupBy<T extends { hrStaffId: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(r.hrStaffId, [...(out.get(r.hrStaffId) ?? []), r]);
  return out;
}
const byDue = <T extends { dueOn: string; fullName: string }>(a: T, b: T): number => a.dueOn.localeCompare(b.dueOn) || a.fullName.localeCompare(b.fullName);

/**
 * The four due lists at `asOf`, over everyone not left: the next hepatitis B dose and the titre due within
 * `OCC_DUE_AHEAD_DAYS` (or past), every exposure follow-up not yet done within the same window, and health
 * checks past their due date. Hepatitis B lists only people whose series has begun: who has patient, sample
 * or waste contact is the doctor's call, not a field here.
 */
export async function occHealthDue(exec: Db | Tx, asOf: string): Promise<HrOccHealthDue> {
  const horizon = addDays(asOf, OCC_DUE_AHEAD_DAYS);
  const staff = await (exec as Db).select(staffCols).from(hrStaff).where(ne(hrStaff.lifecycle, "left")).orderBy(asc(hrStaff.fullName));
  const reply: HrOccHealthDue = { asOf, people: [], hepbDue: [], titreDue: [], exposureFollowUpsDue: [], checksOverdue: [] };
  if (staff.length === 0) return reply;
  const ids = staff.map((s) => s.id);
  const people = await peopleOf(exec, staff, asOf);
  reply.people = staff.map((s) => people.get(s.id)!);
  const doses = groupBy(await (exec as Db).select().from(hrHepbDoses).where(inArray(hrHepbDoses.hrStaffId, ids)));
  const titres = groupBy(await (exec as Db).select().from(hrHepbTitres).where(inArray(hrHepbTitres.hrStaffId, ids)));
  const exposures = groupBy(await (exec as Db).select().from(hrExposures).where(inArray(hrExposures.hrStaffId, ids)));
  const checks = groupBy(await (exec as Db).select().from(hrHealthChecks).where(inArray(hrHealthChecks.hrStaffId, ids)));
  for (const s of staff) {
    const p = people.get(s.id)!;
    const hepb = hepbView(doses.get(s.id) ?? [], titres.get(s.id) ?? [], asOf);
    if (hepb.status === "in_progress" && hepb.nextDueOn !== null && hepb.nextDueOn <= horizon) {
      reply.hepbDue.push({ ...p, dose: hepb.schedule[1]!.givenOn === null ? "2" : "3", dueOn: hepb.nextDueOn });
    }
    if (hepb.status === "titre_due" && hepb.nextDueOn !== null && hepb.nextDueOn <= horizon) reply.titreDue.push({ ...p, dueOn: hepb.nextDueOn });
    for (const e of exposures.get(s.id) ?? []) {
      for (const f of exposureView(e).followUps) {
        if (f.doneOn === null && f.dueOn <= horizon) reply.exposureFollowUpsDue.push({ ...p, exposureId: e.id, followUp: f.key, dueOn: f.dueOn });
      }
    }
    const c = checksView(checks.get(s.id) ?? [], s.joiningDate, asOf);
    if (c.overdue) reply.checksOverdue.push({ ...p, dueOn: c.nextDueOn });
  }
  reply.hepbDue.sort(byDue);
  reply.titreDue.sort(byDue);
  reply.exposureFollowUpsDue.sort(byDue);
  reply.checksOverdue.sort(byDue);
  return reply;
}

/**
 * #1205 — `GET /hr/me/health`: the caller's OWN due dates at `asOf`, by the due lists' rules and window (on or
 * before `asOf` + `OCC_DUE_AHEAD_DAYS`, or past): the next hepatitis B dose, the titre, each follow-up not done
 * (earliest first), and the health check (here shown from 14 days ahead, not only once overdue: it is the
 * person's own reminder). Dates only: no status, value, outcome, exposure kind or source. The record is the one
 * whose login is the caller's; none → `{ linked: false }`. A person who has left is on no list, so nothing is due.
 */
export async function myHealthDue(exec: Db | Tx, actor: Actor, asOf: string): Promise<HrMeHealthReply> {
  const s = actor.type !== "user" ? undefined
    : (await (exec as Db).select({ id: hrStaff.id, joiningDate: hrStaff.joiningDate, lifecycle: hrStaff.lifecycle }).from(hrStaff).where(eq(hrStaff.userId, actor.id)))[0];
  if (s === undefined) return { linked: false };
  const reply: HrMeHealthReply = { linked: true, asOf, hepbDoseDueOn: null, titreDueOn: null, exposureFollowUpsDueOn: [], healthCheckDueOn: null };
  if (s.lifecycle === "left") return reply;
  const horizon = addDays(asOf, OCC_DUE_AHEAD_DAYS);
  const doses = await (exec as Db).select().from(hrHepbDoses).where(eq(hrHepbDoses.hrStaffId, s.id));
  const titres = await (exec as Db).select().from(hrHepbTitres).where(eq(hrHepbTitres.hrStaffId, s.id));
  const exposures = await (exec as Db).select().from(hrExposures).where(eq(hrExposures.hrStaffId, s.id));
  const checks = await (exec as Db).select().from(hrHealthChecks).where(eq(hrHealthChecks.hrStaffId, s.id));
  const hepb = hepbView(doses, titres, asOf);
  if (hepb.status === "in_progress" && hepb.nextDueOn !== null && hepb.nextDueOn <= horizon) reply.hepbDoseDueOn = hepb.nextDueOn;
  if (hepb.status === "titre_due" && hepb.nextDueOn !== null && hepb.nextDueOn <= horizon) reply.titreDueOn = hepb.nextDueOn;
  reply.exposureFollowUpsDueOn = exposures.flatMap((e) => exposureView(e).followUps)
    .filter((f) => f.doneOn === null && f.dueOn <= horizon).map((f) => f.dueOn).sort();
  const c = checksView(checks, s.joiningDate, asOf);
  if (c.nextDueOn <= horizon) reply.healthCheckDueOn = c.nextDueOn;
  return reply;
}

/* ═══════════════════════════════ the doctor's acts ═══════════════════════════════ */

async function existingStaff(tx: Tx, staffId: string): Promise<void> {
  const row = (await tx.select({ id: hrStaff.id }).from(hrStaff).where(eq(hrStaff.id, staffId)).for("update"))[0];
  if (row === undefined) throw new HrError("staff_not_found");
}

async function logged(tx: Tx, actor: Actor, personId: string, recordId: string, act: Act): Promise<void> {
  await appendEvent(tx, hrOccHealthRecorded.make({ actor, payload: { personId, recordId, act } }));
}

/** A dose: one row per person and dose (`dose_recorded`), in order (2 after 1, 3 after 2, the booster after 3), never in the future. */
export async function recordDose(tx: Tx, actor: Actor, staffId: string, b: HrHepbDoseBody, today: string): Promise<void> {
  await existingStaff(tx, staffId);
  if (b.givenOn > today) throw new HrError("bad_dates");
  const mine = await tx.select().from(hrHepbDoses).where(eq(hrHepbDoses.hrStaffId, staffId));
  if (mine.some((d) => d.dose === b.dose)) throw new HrError("dose_recorded");
  const before = PREVIOUS[b.dose];
  if (before !== null) {
    const prior = mine.find((d) => d.dose === before);
    if (prior === undefined || prior.givenOn > b.givenOn) throw new HrError("dose_out_of_order", { needs: before });
  }
  const id = newId();
  const won = await tx.insert(hrHepbDoses).values({ id, hrStaffId: staffId, dose: b.dose, givenOn: b.givenOn, by: actor.id })
    .onConflictDoNothing({ target: [hrHepbDoses.hrStaffId, hrHepbDoses.dose] }).returning({ id: hrHepbDoses.id });
  if (won.length === 0) throw new HrError("dose_recorded");
  await logged(tx, actor, staffId, id, "hepb_dose");
}

export async function recordTitre(tx: Tx, actor: Actor, staffId: string, b: HrTitreBody, today: string): Promise<void> {
  await existingStaff(tx, staffId);
  if (b.testedOn > today) throw new HrError("bad_dates");
  const id = newId();
  await tx.insert(hrHepbTitres).values({ id, hrStaffId: staffId, valueMiu: String(b.valueMiu), testedOn: b.testedOn, by: actor.id });
  await logged(tx, actor, staffId, id, "titre");
}

export async function recordCheck(tx: Tx, actor: Actor, staffId: string, b: HrHealthCheckBody, today: string): Promise<void> {
  await existingStaff(tx, staffId);
  if (b.doneOn > today) throw new HrError("bad_dates");
  const id = newId();
  await tx.insert(hrHealthChecks).values({ id, hrStaffId: staffId, doneOn: b.doneOn, outcome: b.outcome, by: actor.id });
  await logged(tx, actor, staffId, id, "health_check");
}

/**
 * The doctor's update of an exposure: source known, PEP started at (on or after the exposure, not in the
 * future) and the follow-up dates (on or after the day it happened, not after today). Returns the person's id.
 */
export async function updateExposure(tx: Tx, actor: Actor, exposureId: string, b: HrExposureUpdateBody, now: Date): Promise<string> {
  const e = (await tx.select().from(hrExposures).where(eq(hrExposures.id, exposureId)).for("update"))[0];
  if (e === undefined) throw new HrError("exposure_not_found");
  const today = istDate(now);
  const day = istDate(e.occurredAt);
  const set: Partial<typeof hrExposures.$inferInsert> = {};
  if (b.sourceKnown !== undefined) set.sourceKnown = b.sourceKnown;
  if (b.pepStartedAt !== undefined) {
    const pep = new Date(b.pepStartedAt);
    if (pep.getTime() < e.occurredAt.getTime() || pep.getTime() > now.getTime() + CLOCK_SKEW_MS) throw new HrError("bad_dates");
    set.pepStartedAt = pep;
  }
  for (const [key, col] of [["fu6wDoneOn", "fu6wDoneOn"], ["fu3mDoneOn", "fu3mDoneOn"], ["fu6mDoneOn", "fu6mDoneOn"]] as const) {
    const v = b[key];
    if (v === undefined) continue;
    if (v < day || v > today) throw new HrError("bad_dates");
    set[col] = v;
  }
  await tx.update(hrExposures).set(set).where(eq(hrExposures.id, exposureId));
  await logged(tx, actor, e.hrStaffId, exposureId, "exposure_updated");
  return e.hrStaffId;
}

/* ═══════════════════════════════ the report, by anyone ═══════════════════════════════ */

export type ReportedExposure = { id: string; reportedAt: string; fullName: string; mobile: string | null };

/**
 * `POST /hr/exposures/report` — the signed-in person reports their OWN exposure: who (their staff record),
 * when and what kind. A login with no staff record is refused `not_linked`. The alert goes after commit.
 */
export async function reportExposure(tx: Tx, actor: Actor, b: HrExposureReportBody, now: Date): Promise<ReportedExposure> {
  const s = actor.type !== "user" ? undefined
    : (await tx.select({ id: hrStaff.id, fullName: hrStaff.fullName, mobile: hrStaff.mobile }).from(hrStaff).where(eq(hrStaff.userId, actor.id)))[0];
  if (s === undefined) throw new HrError("not_linked");
  const occurredAt = new Date(b.occurredAt);
  if (occurredAt.getTime() > now.getTime() + CLOCK_SKEW_MS) throw new HrError("bad_dates");
  const id = newId();
  const [row] = await tx.insert(hrExposures).values({ id, hrStaffId: s.id, occurredAt, kind: b.kind, reportedBy: actor.id, createdAt: now })
    .returning({ createdAt: hrExposures.createdAt });
  await logged(tx, actor, s.id, id, "exposure_reported");
  return { id, reportedAt: row!.createdAt.toISOString(), fullName: s.fullName, mobile: s.mobile };
}

/**
 * WHO IS TOLD. The people on duty now in the Emergency department (roster `onDutyNow` for org department
 * `CAS`, every position it declares) when a PUBLISHED roster names somebody; otherwise the duty managers on
 * duty now (roster `dutyManagersAt`: the published duty manager, else every `duty_manager` role holder).
 * The reporter is never their own addressee. A `static` answer (resolver off, nothing published) is not used:
 * it would be every holder of the position's role, i.e. every doctor in the hospital.
 */
export async function exposureRecipients(exec: Db | Tx, reporterUserId: string | null, now: Date): Promise<{ userIds: string[]; via: "emergency_roster" | "duty_managers" }> {
  const cas = await orgDepartmentByCode(exec, EMERGENCY_DEPARTMENT_CODE);
  if (cas !== undefined) {
    const on = await onDutyNow(exec, cas.id, now);
    if (on.source === "published") {
      const ids = [...new Set(on.positions.flatMap((p) => p.userIds))].filter((u) => u !== reporterUserId).sort();
      if (ids.length > 0) return { userIds: ids, via: "emergency_roster" };
    }
  }
  const managers = (await dutyManagersAt(exec, now)).userIds.filter((u) => u !== reporterUserId);
  return { userIds: [...new Set(managers)].sort(), via: "duty_managers" };
}

/** The alert's whole text. Never the kind, the source or a test: only enough to call the person back. */
export function exposureAlertText(fullName: string, mobile: string | null): string {
  return `Exposure reported — ${fullName}, ${mobile ?? "no number"}`;
}

/** Raised after the report commits; returns how many were told. */
export async function alertExposure(db: Db, actor: Actor, r: ReportedExposure, now: Date): Promise<number> {
  const { userIds } = await exposureRecipients(db, actor.type === "user" ? actor.id : null, now);
  let told = 0;
  for (const userId of userIds) {
    if (await raiseNotice(db, {
      userId, kind: NOTICE_EXPOSURE_REPORTED, title: "Exposure reported", body: exposureAlertText(r.fullName, r.mobile),
      refType: "hr_exposure", refId: r.id, sourceKey: `hr-exposure:${r.id}`, at: now,
    })) told += 1;
  }
  return told;
}
