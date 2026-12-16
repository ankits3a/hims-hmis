import { and, asc, eq, inArray } from "drizzle-orm";
import type { Actor } from "@hmis/contracts";
import {
  campConsults, campRegistrations, campScreenings, opdAppointments, opdDoctors, opdVisitPasses, patients,
} from "../../kernel/db/schema";
import { requireCampPermission } from "./access";
import { campOrThrow } from "./camps";
import type { CampMedicine } from "./consult";
import type { CampScreeningRow } from "./screening";
import { campDispensesOf } from "./stock";
import type { Db } from "../../kernel/db/client";

/**
 * The camp table's list: everyone registered at one camp, and how far each has got — screened,
 * seen by the doctor, pass issued and slot booked. The screens step a patient through those four.
 */
export type CampRosterRow = {
  registrationId: string;
  patientId: string;
  uhid: string;
  name: string;
  sex: string;
  dob: Date | null;
  phone: string | null;
  village: string | null;
  registeredAt: Date;
  consentWhatsapp: boolean;
  consentSms: boolean;
  screening: Omit<CampScreeningRow, "id" | "registrationId"> | null;
  consult: { doctorId: string; doctorName: string; findings: string | null; advice: string | null; medicines: CampMedicine[] } | null;
  pass: { id: string; code: string; validTo: Date; doctorId: string | null; slotStart: Date | null } | null;
  /** D5 — what the pharmacist gave at the camp, with batches. */
  dispensed: { itemName: string; batchNo: string; qty: number; dispensedAt: Date }[];
  messagesStopped: boolean;
};

export async function campRoster(db: Db, actor: Actor, campId: string): Promise<CampRosterRow[]> {
  await requireCampPermission(db, actor, "camps.read");
  await campOrThrow(db, campId);
  const regs = await db.select({ reg: campRegistrations, p: patients })
    .from(campRegistrations).innerJoin(patients, eq(patients.id, campRegistrations.patientId))
    .where(eq(campRegistrations.campId, campId))
    .orderBy(asc(campRegistrations.registeredAt))
    .limit(2000);
  if (regs.length === 0) return [];
  const regIds = regs.map((r) => r.reg.id);
  const screenings = await db.select().from(campScreenings).where(inArray(campScreenings.registrationId, regIds));
  const consults = await db.select({ c: campConsults, doctorName: opdDoctors.displayName })
    .from(campConsults).innerJoin(opdDoctors, eq(opdDoctors.id, campConsults.doctorId))
    .where(inArray(campConsults.registrationId, regIds));
  const passes = await db.select({ pass: opdVisitPasses, slotStart: opdAppointments.slotStart })
    .from(opdVisitPasses).leftJoin(opdAppointments, eq(opdAppointments.id, opdVisitPasses.appointmentId))
    .where(and(eq(opdVisitPasses.source, "camp"), eq(opdVisitPasses.sourceRef, campId)));
  const given = await campDispensesOf(db, regIds);
  const sOf = new Map(screenings.map((s) => [s.registrationId, s]));
  const cOf = new Map(consults.map((c) => [c.c.registrationId, c]));
  const pOf = new Map(passes.map((p) => [p.pass.patientId, p]));
  return regs.map(({ reg, p }) => {
    const s = sOf.get(reg.id);
    const c = cOf.get(reg.id);
    const ps = pOf.get(reg.patientId);
    const screening: CampRosterRow["screening"] = s === undefined ? null : {
      bpSystolic: s.bpSystolic, bpDiastolic: s.bpDiastolic, sugarMgdl: s.sugarMgdl, hbGdl: s.hbGdl, spo2: s.spo2,
      heightCm: s.heightCm, weightKg: s.weightKg, bmi: s.bmi, visionLeft: s.visionLeft, visionRight: s.visionRight,
      flags: s.flags, highRisk: s.highRisk, recordedBy: s.recordedBy, recordedAt: s.recordedAt,
    };
    return {
      registrationId: reg.id, patientId: p.id, uhid: p.uhid, name: p.name, sex: p.sex, dob: p.dob, phone: p.phone,
      village: reg.village, registeredAt: reg.registeredAt, consentWhatsapp: reg.consentWhatsapp, consentSms: reg.consentSms,
      screening,
      consult: c === undefined ? null : {
        doctorId: c.c.doctorId, doctorName: c.doctorName, findings: c.c.findings, advice: c.c.advice,
        medicines: c.c.medicines as CampMedicine[],
      },
      dispensed: given.filter((g) => g.registrationId === reg.id)
        .map((g) => ({ itemName: g.itemName, batchNo: g.batchNo, qty: g.qty, dispensedAt: g.dispensedAt })),
      messagesStopped: reg.messagesStoppedAt !== null,
      pass: ps === undefined ? null : {
        id: ps.pass.id, code: ps.pass.code, validTo: ps.pass.validTo, doctorId: ps.pass.doctorId, slotStart: ps.slotStart ?? null,
      },
    };
  });
}
