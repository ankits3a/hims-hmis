import { and, inArray, isNull } from "drizzle-orm";
import { HOSPITAL } from "../../kernel/printing/document-kit";
import { campRegistrations } from "../../kernel/db/schema";
import { enqueueNotification, expireByRef } from "../../kernel/notify/enqueue";
import { registerStopReplyHook } from "../../kernel/notify/inbound";
import { addDays, istDate, istDayStart, istHourMinute, registerVisitOpenedHook } from "../opd";
import type { VisitPassRow } from "../opd";
import type { CampRow } from "./camps";
import type { CampRegistrationRow } from "./registration";
import type { Tx } from "../../kernel/db/client";

/**
 * D7 + D3 (messages) — WHAT THE CAMP SENDS, AND WHEN IT STOPS.
 *
 *   on the pass       `patient_camp_booked`: thank you, the slot (or "any day"), the pass code, the hospital's number
 *   the day before    `patient_camp_reminder` at 18:00 IST (skipped when that moment has already passed)
 *   on a rebook       whatever is still queued is expired and both are queued again for the new slot
 *   on any visit      everything still queued for that patient's camp registrations expires (opd's visit hook)
 *
 * CONSENT (D3): a registration with neither channel agreed gets NOTHING. WhatsApp agreed ⇒ WhatsApp first (rung 0)
 * with SMS behind it only if SMS was agreed too (else the `_wa` template, which has no SMS rung); SMS only ⇒ the
 * SMS rung directly (rung 1). The kernel's STOP still silences everything on top of this.
 *
 * STOP (D3): a WhatsApp reply of "STOP" (`kernel/notify/inbound.ts`, the hook below), or the patient saying it to a
 * caller (`logCampCall` "stop_messages"), stops every camp registration on that patient: queued rows expire and
 * nothing is queued again.
 */
export const CAMP_REF_TYPE = "camp_registration";
const REMINDER_HOUR_IST = 18;

function hospitalWords(): { hospital: string; contactPhone: string } {
  return { hospital: HOSPITAL.nameTitleCase.replace(/&amp;/g, "&"), contactPhone: HOSPITAL.hotline };
}

export async function queueCampMessages(
  tx: Tx,
  input: { reg: CampRegistrationRow; camp: CampRow; pass: VisitPassRow; slot: { start: Date; doctorName: string } | null },
  now: Date,
): Promise<number> {
  const { reg, camp, pass, slot } = input;
  if (!reg.consentWhatsapp && !reg.consentSms) return 0;
  if (reg.messagesStoppedAt !== null) return 0; // the patient said STOP
  const waOnly = reg.consentWhatsapp && !reg.consentSms;
  const rung = reg.consentWhatsapp ? 0 : 1;
  const params: Record<string, unknown> = {
    ...hospitalWords(), place: camp.place, code: pass.code, validTill: istDate(pass.validTo),
    doctor: slot?.doctorName ?? "", slotDay: slot === null ? "" : istDate(slot.start), slotTime: slot === null ? "" : istHourMinute(slot.start),
    slotStart: slot === null ? "" : slot.start.toISOString(),
  };
  const slotKey = slot === null ? "none" : slot.start.toISOString();
  let queued = 0;
  const booked = await enqueueNotification(tx, {
    templateKey: waOnly ? "patient_camp_booked_wa" : "patient_camp_booked", params,
    dedupeKey: `camp:booked:${pass.id}:${slotKey}`, occurredAt: now, patientId: reg.patientId,
    refType: CAMP_REF_TYPE, refId: reg.id, rung,
  });
  if (booked !== null) queued += 1;
  if (slot !== null) {
    const at = new Date(istDayStart(addDays(istDate(slot.start), -1)).getTime() + REMINDER_HOUR_IST * 3600_000);
    if (at.getTime() > now.getTime()) {
      const reminder = await enqueueNotification(tx, {
        templateKey: waOnly ? "patient_camp_reminder_wa" : "patient_camp_reminder", params,
        dedupeKey: `camp:reminder:${pass.id}:${slotKey}`, occurredAt: now, patientId: reg.patientId,
        refType: CAMP_REF_TYPE, refId: reg.id, rung, scheduledFor: at,
      });
      if (reminder !== null) queued += 1;
    }
  }
  return queued;
}

/** Whatever is still queued for this registration stops (a rebook queues afresh; a visit ends them). */
export async function stopCampMessages(tx: Tx, registrationId: string, now: Date): Promise<number> {
  return expireByRef(tx, CAMP_REF_TYPE, registrationId, now);
}

/**
 * Registered on import, under one key, so the app (which mounts `CampsModule`) and any suite that imports the
 * camps module both get it, once. The worker never opens a visit, so it does not need it.
 */
registerVisitOpenedHook("camps.stop-messages-on-visit", async (tx, fact) => {
  const regs = await tx.select({ id: campRegistrations.id }).from(campRegistrations).where(inArray(campRegistrations.patientId, fact.chainIds));
  for (const r of regs) await stopCampMessages(tx, r.id, fact.openedAt);
});

/** Marks the patients' camp registrations stopped and expires what is still queued for them. */
export async function stopCampMessagesForPatients(tx: Tx, patientIds: string[], via: "whatsapp_reply" | "call", now: Date): Promise<number> {
  if (patientIds.length === 0) return 0;
  const regs = await tx.update(campRegistrations)
    .set({ messagesStoppedAt: now, messagesStoppedVia: via })
    .where(and(inArray(campRegistrations.patientId, patientIds), isNull(campRegistrations.messagesStoppedAt)))
    .returning({ id: campRegistrations.id });
  const all = await tx.select({ id: campRegistrations.id }).from(campRegistrations).where(inArray(campRegistrations.patientId, patientIds));
  for (const r of all) await stopCampMessages(tx, r.id, now);
  return regs.length;
}

registerStopReplyHook("camps.stop-on-reply", async (tx, patientIds, now) => {
  await stopCampMessagesForPatients(tx, patientIds, "whatsapp_reply", now);
});
