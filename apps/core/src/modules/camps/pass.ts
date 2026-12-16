import { and, eq } from "drizzle-orm";
import type { Actor } from "@hmis/contracts";
import { withTx } from "../../kernel/db/client";
import { appendEvent } from "../../kernel/events/append";
import { campConsults, opdAppointments, opdDoctors, opdVisitPasses } from "../../kernel/db/schema";
import { attachAppointmentToPass, bookAppointmentInTx, issueVisitPass, istDayEnd, istDayStart } from "../opd";
import type { VisitPassRow } from "../opd";
import { requireCampPermission } from "./access";
import { campDoctorsOf, campOrThrow } from "./camps";
import { assertDoctorAtCamp } from "./consult";
import { CampError } from "./errors";
import { campPassIssued } from "./events";
import { queueCampMessages, stopCampMessages } from "./messages";
import { registrationOrThrow } from "./registration";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * D6 — the health guide books the hospital slot and issues the pass.
 *
 * WHICH DOCTOR: the one named, else the doctor who saw the patient at the camp (the spec's "same
 * doctor"), else the camp's only doctor. A camp with several doctors and no note asks the guide to pick.
 *
 * THE WINDOW: from the start of the camp day to the end of the camp day + `pass_validity_days`, in IST
 * calendar days (owner 2026-12-07: 15 days). A camp on 16 Aug gives a pass valid through 31 Aug.
 *
 * ONE PASS PER REGISTRATION: asking again returns the pass already issued (and books a slot only if
 * the first time booked none, which the pass then names), so a double tap on a slow 5G link prints the
 * same card twice, not two passes.
 */
export type IssueCampPassInput = { doctorId?: string; slotStart?: Date };
export type AppointmentRef = { id: string; slotStart: Date; doctorId: string };

function addDays(isoDay: string, n: number): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function issueCampPass(
  db: Db, actor: Actor, registrationId: string, input: IssueCampPassInput, now: Date = new Date(),
): Promise<{ pass: VisitPassRow; appointment: AppointmentRef | null }> {
  await requireCampPermission(db, actor, "camps.pass.issue");
  return withTx(db, async (tx) => {
    const reg = await registrationOrThrow(tx, registrationId);
    const camp = await campOrThrow(tx, reg.campId);

    let doctorId = input.doctorId ?? null;
    if (doctorId === null) {
      const [note] = await tx.select({ doctorId: campConsults.doctorId }).from(campConsults).where(eq(campConsults.registrationId, reg.id));
      doctorId = note?.doctorId ?? null;
    }
    if (doctorId === null) {
      const doctors = await campDoctorsOf(tx, camp.id);
      if (doctors.length !== 1) throw new CampError("no_doctor_for_pass", "pick the doctor the patient will see at the hospital");
      doctorId = doctors[0]!.doctorId;
    }
    await assertDoctorAtCamp(tx, camp.id, doctorId);

    const [existing] = await tx.select().from(opdVisitPasses).where(and(
      eq(opdVisitPasses.patientId, reg.patientId), eq(opdVisitPasses.source, "camp"), eq(opdVisitPasses.sourceRef, camp.id),
    ));
    if (existing !== undefined && (existing.appointmentId !== null || input.slotStart === undefined)) {
      return { pass: existing, appointment: await appointmentRef(tx, existing.appointmentId) };
    }

    let appointment: AppointmentRef | null = null;
    if (input.slotStart !== undefined) {
      const { appointment: booked } = await bookAppointmentInTx(tx, actor, {
        patientId: reg.patientId, doctorId, slotStart: input.slotStart, source: "desk", note: `Medical camp: ${camp.title} (${camp.campDate})`,
      }, now);
      appointment = { id: booked.id, slotStart: booked.slotStart, doctorId: booked.doctorId };
    }
    const slotFor = async (a: AppointmentRef | null) => {
      if (a === null) return null;
      const [d] = await tx.select({ name: opdDoctors.displayName }).from(opdDoctors).where(eq(opdDoctors.id, a.doctorId));
      return { start: a.slotStart, doctorName: d?.name ?? "" };
    };
    if (existing !== undefined && appointment !== null) {
      // The pass was issued without a slot; this call booked one, and the pass now names it. The "any day"
      // message still queued gives way to one that names the slot, with its reminder.
      const pass = await attachAppointmentToPass(tx, existing.id, appointment.id);
      await stopCampMessages(tx, reg.id, now);
      await queueCampMessages(tx, { reg, camp, pass, slot: await slotFor(appointment) }, now);
      return { pass, appointment };
    }
    const pass = await issueVisitPass(tx, actor, {
      patientId: reg.patientId, source: "camp", sourceRef: camp.id, doctorId, appointmentId: appointment?.id ?? null,
      validFrom: istDayStart(camp.campDate), validTo: istDayEnd(addDays(camp.campDate, camp.passValidityDays)),
    }, now);
    await queueCampMessages(tx, { reg, camp, pass, slot: await slotFor(appointment) }, now);
    await appendEvent(tx, campPassIssued.make({
      actor, occurredAt: now, patientId: reg.patientId,
      payload: { registrationId: reg.id, passId: pass.id, appointmentId: appointment?.id ?? null },
    }));
    return { pass, appointment };
  });
}

async function appointmentRef(tx: Tx, appointmentId: string | null): Promise<AppointmentRef | null> {
  if (appointmentId === null) return null;
  const [a] = await tx.select({ id: opdAppointments.id, slotStart: opdAppointments.slotStart, doctorId: opdAppointments.doctorId })
    .from(opdAppointments).where(eq(opdAppointments.id, appointmentId));
  return a ?? null;
}
