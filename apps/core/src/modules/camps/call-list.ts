import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import { withTx } from "../../kernel/db/client";
import {
  CAMP_CALL_OUTCOMES, campCalls, campRegistrations, campScreenings, camps, opdAppointments, opdDoctors, opdEncounters,
  opdVisitPasses, patients,
} from "../../kernel/db/schema";
import {
  addDays, attachAppointmentToPass, bookAppointmentInTx, istDate, istDayStart, repointPassAppointment, rescheduleAppointmentInTx,
} from "../opd";
import { requireCampPermission } from "./access";
import { campOrThrow } from "./camps";
import { CampError } from "./errors";
import { queueCampMessages, stopCampMessages, stopCampMessagesForPatients } from "./messages";
import { registrationOrThrow } from "./registration";
import type { CampCallOutcome } from "../../kernel/db/schema";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * D4 + D9 — THE ONE FOLLOW-UP CALL LIST. The coordinator and the front desk both work it (`camps.calls.work`).
 *
 * A registration is on the list for a REASON, from the moment the reason opens:
 *   high_risk           a high-risk screening                        opens at the screening, due within 2 hours
 *   no_show             the booked slot passed with no visit         opens 09:00 IST the day after the slot
 *   booked_not_visited  a pass, no visit, no slot still ahead        opens three days before the pass ends
 * Any hospital visit since the camp day closes every reason. A call whose outcome reaches the patient
 * ("coming", "rebooked", "not coming", "wrong number", "stop messages") closes the reasons open at the time of the
 * call; "no answer" brings the patient back in four hours, "call later" at the time they asked for. A reason that
 * opens AFTER a closing call (a rebooked slot missed again) puts the patient back on the list.
 *
 * Computed when read, from rows the camp, OPD and the call log already hold: no job, no stored queue to drift.
 */
export const HIGH_RISK_CALL_WITHIN_MS = 2 * 3600_000;
export const NO_ANSWER_RETRY_MS = 4 * 3600_000;
const CLOSING: ReadonlySet<CampCallOutcome> = new Set(["coming", "rebooked", "not_coming", "wrong_number", "stop_messages"]);

export type CallReason = "high_risk" | "no_show" | "booked_not_visited";

export type CallListRow = {
  registrationId: string;
  campId: string;
  campTitle: string;
  patientId: string;
  uhid: string;
  name: string;
  phone: string | null;
  /** The most urgent open reason; `reasons` lists them all. */
  reason: CallReason;
  reasons: CallReason[];
  flags: string[];
  /** Call by this instant. Past it, the row is overdue. */
  dueBy: Date;
  attempts: number;
  lastOutcome: CampCallOutcome | null;
  lastNote: string | null;
  slotStart: Date | null;
  passCode: string | null;
  passValidTo: Date | null;
};

type Opened = { reason: CallReason; openAt: Date; dueBy: Date };

async function candidates(exec: Db | Tx, filter: { campId?: string; registrationIds?: string[] }) {
  const where = [];
  if (filter.campId !== undefined) where.push(eq(campRegistrations.campId, filter.campId));
  if (filter.registrationIds !== undefined) where.push(inArray(campRegistrations.id, filter.registrationIds.length === 0 ? [""] : filter.registrationIds));
  const regs = await exec.select({
    reg: campRegistrations, campTitle: camps.title, campDate: camps.campDate, uhid: patients.uhid, name: patients.name, phone: patients.phone,
  }).from(campRegistrations)
    .innerJoin(camps, eq(camps.id, campRegistrations.campId))
    .innerJoin(patients, eq(patients.id, campRegistrations.patientId))
    .where(and(...where))
    .limit(5000);
  if (regs.length === 0) return [];
  const regIds = regs.map((r) => r.reg.id);
  const patientIds = [...new Set(regs.map((r) => r.reg.patientId))];
  const screenings = new Map((await exec.select().from(campScreenings).where(inArray(campScreenings.registrationId, regIds))).map((s) => [s.registrationId, s]));
  const passes = await exec.select({ pass: opdVisitPasses, slotStart: opdAppointments.slotStart, apptStatus: opdAppointments.status })
    .from(opdVisitPasses).leftJoin(opdAppointments, eq(opdAppointments.id, opdVisitPasses.appointmentId))
    .where(and(eq(opdVisitPasses.source, "camp"), inArray(opdVisitPasses.patientId, patientIds)));
  const visits = await exec.select({ patientId: opdEncounters.patientId, openedAt: opdEncounters.openedAt })
    .from(opdEncounters).where(and(inArray(opdEncounters.patientId, patientIds), ne(opdEncounters.status, "abandoned")));
  const calls = await exec.select().from(campCalls).where(inArray(campCalls.registrationId, regIds)).orderBy(asc(campCalls.calledAt));
  return regs.map((r) => {
    const start = istDayStart(r.campDate);
    const pass = passes.find((p) => p.pass.patientId === r.reg.patientId && p.pass.sourceRef === r.reg.campId) ?? null;
    const visitedAt = visits.filter((v) => v.patientId === r.reg.patientId && v.openedAt.getTime() >= start.getTime())
      .map((v) => v.openedAt).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    return {
      ...r, screening: screenings.get(r.reg.id) ?? null, pass, visitedAt,
      calls: calls.filter((c) => c.registrationId === r.reg.id),
    };
  });
}

type Candidate = Awaited<ReturnType<typeof candidates>>[number];

function openReasons(c: Candidate, now: Date): Opened[] {
  if (c.visitedAt !== null && c.visitedAt.getTime() <= now.getTime()) return [];
  const out: Opened[] = [];
  if (c.screening?.highRisk === true) {
    out.push({ reason: "high_risk", openAt: c.screening.recordedAt, dueBy: new Date(c.screening.recordedAt.getTime() + HIGH_RISK_CALL_WITHIN_MS) });
  }
  const slot = c.pass?.slotStart ?? null;
  const slotLive = slot !== null && c.pass?.apptStatus !== "cancelled";
  if (c.pass !== null && slotLive && slot!.getTime() < now.getTime()) {
    const openAt = new Date(istDayStart(addDays(istDate(slot!), 1)).getTime() + 9 * 3600_000);
    out.push({ reason: "no_show", openAt, dueBy: openAt });
  }
  if (c.pass !== null && !(slotLive && slot!.getTime() >= now.getTime()) && c.pass.pass.validTo.getTime() >= now.getTime()) {
    const openAt = istDayStart(addDays(istDate(c.pass.pass.validTo), -2));
    if (!out.some((o) => o.reason === "no_show")) out.push({ reason: "booked_not_visited", openAt, dueBy: openAt });
  }
  return out.filter((o) => o.openAt.getTime() <= now.getTime());
}

function rowOf(c: Candidate, now: Date): CallListRow | null {
  let open = openReasons(c, now);
  const calls = c.calls.filter((k) => k.calledAt.getTime() <= now.getTime());
  // A reaching call closes every reason that was already open when it was made.
  open = open.filter((o) => !calls.some((k) => CLOSING.has(k.outcome as CampCallOutcome) && k.calledAt.getTime() >= o.openAt.getTime()));
  if (open.length === 0) return null;
  const since = Math.min(...open.map((o) => o.openAt.getTime()));
  const relevant = calls.filter((k) => k.calledAt.getTime() >= since);
  const last = relevant[relevant.length - 1] ?? null;
  open.sort((a, b) => a.dueBy.getTime() - b.dueBy.getTime());
  let dueBy = open[0]!.dueBy;
  if (last !== null && last.outcome === "no_answer") dueBy = new Date(last.calledAt.getTime() + NO_ANSWER_RETRY_MS);
  if (last !== null && last.outcome === "call_later" && last.nextCallAt !== null) dueBy = last.nextCallAt;
  return {
    registrationId: c.reg.id, campId: c.reg.campId, campTitle: c.campTitle, patientId: c.reg.patientId, uhid: c.uhid, name: c.name,
    phone: c.phone, reason: open[0]!.reason, reasons: open.map((o) => o.reason), flags: (c.screening?.flags as string[] | undefined) ?? [],
    dueBy, attempts: relevant.length, lastOutcome: (last?.outcome as CampCallOutcome | undefined) ?? null, lastNote: last?.note ?? null,
    slotStart: c.pass?.slotStart ?? null, passCode: c.pass?.pass.code ?? null, passValidTo: c.pass?.pass.validTo ?? null,
  };
}

export async function campCallList(db: Db, actor: Actor, filter: { campId?: string }, now: Date = new Date()): Promise<CallListRow[]> {
  await requireCampPermission(db, actor, "camps.calls.work");
  const rows = (await candidates(db, filter)).map((c) => rowOf(c, now)).filter((r): r is CallListRow => r !== null);
  return rows.sort((a, b) => a.dueBy.getTime() - b.dueBy.getTime() || a.name.localeCompare(b.name));
}

export type LogCallInput = { outcome: CampCallOutcome; note?: string; nextCallAt?: Date };

/** One call and what came of it. "Stop messages" ends every camp message to the patient (spec D3). */
export async function logCampCall(db: Db, actor: Actor, registrationId: string, input: LogCallInput, now: Date = new Date()): Promise<{ id: string }> {
  await requireCampPermission(db, actor, "camps.calls.work");
  if (!(CAMP_CALL_OUTCOMES as readonly string[]).includes(input.outcome)) throw new CampError("invalid_call", `unknown outcome "${input.outcome}"`);
  if (input.outcome === "call_later" && (input.nextCallAt === undefined || input.nextCallAt.getTime() <= now.getTime())) {
    throw new CampError("invalid_call", "call later needs a time in the future");
  }
  return withTx(db, async (tx) => {
    const reg = await registrationOrThrow(tx, registrationId);
    const [c] = await candidates(tx, { registrationIds: [reg.id] });
    const reason = c === undefined ? null : rowOf(c, now)?.reason ?? null;
    const id = newId();
    await tx.insert(campCalls).values({
      id, campId: reg.campId, registrationId: reg.id, reason: reason ?? "manual", outcome: input.outcome,
      note: input.note === undefined || input.note.trim() === "" ? null : input.note.trim().slice(0, 500),
      nextCallAt: input.outcome === "call_later" ? input.nextCallAt! : null, calledBy: actor.id, calledAt: now,
    });
    if (input.outcome === "stop_messages") await stopCampMessagesForPatients(tx, [reg.patientId], "call", now);
    return { id };
  });
}

/**
 * D9 — rebook from the list: the pass's slot moves to `slotStart` (a reschedule when the booking can move, a new
 * booking when it cannot), the camp messages are queued again for the new slot, and the call is logged.
 */
export async function rebookCampVisit(
  db: Db, actor: Actor, registrationId: string, input: { slotStart: Date; doctorId?: string }, now: Date = new Date(),
): Promise<{ appointmentId: string; slotStart: Date }> {
  await requireCampPermission(db, actor, "camps.calls.work");
  return withTx(db, async (tx) => {
    const reg = await registrationOrThrow(tx, registrationId);
    const camp = await campOrThrow(tx, reg.campId);
    const [pass] = await tx.select().from(opdVisitPasses)
      .where(and(eq(opdVisitPasses.patientId, reg.patientId), eq(opdVisitPasses.source, "camp"), eq(opdVisitPasses.sourceRef, camp.id)))
      .orderBy(desc(opdVisitPasses.issuedAt)).limit(1);
    if (pass === undefined) throw new CampError("no_pass", "issue the camp pass first");
    const doctorId = input.doctorId ?? pass.doctorId;
    if (doctorId === null) throw new CampError("no_doctor_for_pass", "pick the doctor the patient will see");
    const [current] = pass.appointmentId === null ? [] : await tx.select().from(opdAppointments).where(eq(opdAppointments.id, pass.appointmentId));
    let appointmentId: string;
    if (current !== undefined && (current.status === "booked" || current.status === "needs_rebooking")) {
      const { to } = await rescheduleAppointmentInTx(tx, actor, current.id, { slotStart: input.slotStart, doctorId, reason: "Medical camp follow-up call" }, now);
      appointmentId = to.id;
      await repointPassAppointment(tx, pass.id, to.id);
    } else {
      const { appointment } = await bookAppointmentInTx(tx, actor, {
        patientId: reg.patientId, doctorId, slotStart: input.slotStart, source: "phone", note: `Medical camp: ${camp.title} (${camp.campDate}), rebooked`,
      }, now);
      appointmentId = appointment.id;
      if (pass.appointmentId === null) await attachAppointmentToPass(tx, pass.id, appointment.id);
      else await repointPassAppointment(tx, pass.id, appointment.id);
    }
    const [fresh] = await tx.select().from(opdVisitPasses).where(eq(opdVisitPasses.id, pass.id));
    const [d] = await tx.select({ name: opdDoctors.displayName }).from(opdDoctors).where(eq(opdDoctors.id, doctorId));
    await stopCampMessages(tx, reg.id, now);
    await queueCampMessages(tx, { reg, camp, pass: fresh!, slot: { start: input.slotStart, doctorName: d?.name ?? "" } }, now);
    const [c] = await candidates(tx, { registrationIds: [reg.id] });
    await tx.insert(campCalls).values({
      id: newId(), campId: reg.campId, registrationId: reg.id, reason: (c === undefined ? null : rowOf(c, now)?.reason) ?? "manual",
      outcome: "rebooked", note: null, nextCallAt: null, calledBy: actor.id, calledAt: now,
    });
    return { appointmentId, slotStart: input.slotStart };
  });
}
