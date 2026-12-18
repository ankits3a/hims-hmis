import { z } from "zod";
import { defineEvent } from "@hmis/contracts";

/**
 * MEDICAL CAMPS #1156 — the audit trail of a camp. Payloads carry ids and verdicts, never a name, a
 * phone number or a reading: the rows hold those, and an event stream is read far more widely.
 */
const MODULE = "camps";
const id = z.string().min(1);

export const campCreated = defineEvent("camp.created", MODULE, z.object({ campId: id, campDate: z.string() }));
export const campPatientRegistered = defineEvent("camp.patient_registered", MODULE, z.object({
  campId: id, registrationId: id, patientId: id, returning: z.boolean(), consentWhatsapp: z.boolean(), consentSms: z.boolean(),
}));
export const campScreeningRecorded = defineEvent("camp.screening_recorded", MODULE, z.object({
  registrationId: id, highRisk: z.boolean(), flags: z.array(z.string()),
}));
export const campConsultRecorded = defineEvent("camp.consult_recorded", MODULE, z.object({ registrationId: id, doctorId: id }));
export const campPassIssued = defineEvent("camp.pass_issued", MODULE, z.object({
  registrationId: id, passId: id, appointmentId: id.nullable(),
}));

export const CAMPS_EVENTS = [campCreated, campPatientRegistered, campScreeningRecorded, campConsultRecorded, campPassIssued] as const;
