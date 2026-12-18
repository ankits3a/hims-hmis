import { and, desc, eq, inArray } from "drizzle-orm";
import type { Actor } from "@hmis/contracts";
import type { AppConfig } from "../../kernel/config";
import { HOSPITAL, esc } from "../../kernel/printing/document-kit";
import type { RenderedDocument } from "../../kernel/printing/document-kit";
import { qrSvg } from "../../kernel/printing/qr";
import {
  campConsults, campScreenings, opdAppointments, opdDoctors, opdVisitPasses, patients, users,
} from "../../kernel/db/schema";
import { dayWords, istDate, istHourMinute, istWeekday } from "../opd";
import { buildQrPayload } from "../patients";
import { requireCampPermission } from "./access";
import { campOrThrow } from "./camps";
import { CampError } from "./errors";
import { registrationOrThrow } from "./registration";
import { FLAG_WORDS } from "./screening";
import { campDispensesOf } from "./stock";
import type { CampMedicine } from "./consult";
import type { Db } from "../../kernel/db/client";

/**
 * D6 — THE CAMP CARD. The one thing the patient takes home: what the camp found, what the doctor
 * said and gave, the booked hospital slot, the pass code, and the patient's own signed QR (the one the
 * desk scanner already reads, `patients/qr.ts`). Two layouts, one content: a 72 mm thermal strip
 * printed at the camp table, and an A4 sheet for the family file.
 *
 * Printed from the laptop through the browser's print dialog (spec §Decisions), so the page carries
 * its own CSS and fonts and fetches nothing. Every interpolated value goes through `esc`.
 *
 * Words are English with a Hindi line under the parts a patient must act on: the slot, the pass and
 * what to bring.
 */
export type CardPaper = "thermal" | "a4";

/** The hospital clock is opd's (`opd/time.ts`); the IST clock census forbids a copy here. */
function istParts(at: Date): { day: string; time: string; weekday: string } {
  const day = istDate(at);
  return { day, time: istHourMinute(at), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][istWeekday(day)]! };
}

function ageOf(dob: Date | null, at: Date): string {
  if (dob === null) return "";
  return `${Math.floor((at.getTime() - dob.getTime()) / (365.25 * 86_400_000))} y`;
}

const BASE_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: "Noto Sans", "Noto Sans Devanagari", Arial, sans-serif; color: #000; }
  .hd { text-align: center; border-bottom: 1px solid #000; padding-bottom: 2mm; margin-bottom: 2mm; }
  .hd .nm { font-weight: 700; }
  .ttl { font-weight: 700; text-transform: uppercase; letter-spacing: .04em; margin: 1.5mm 0; }
  .sec { margin: 2mm 0; }
  .sec h3 { font-size: 1em; border-bottom: 1px dashed #000; margin-bottom: 1mm; }
  .row { display: flex; justify-content: space-between; gap: 2mm; }
  .hi { font-size: .9em; }
  .pass { border: 2px solid #000; padding: 2mm; text-align: center; margin: 2mm 0; }
  .pass .code { font-size: 1.6em; font-weight: 700; letter-spacing: .08em; }
  .qr { text-align: center; margin-top: 2mm; }
  .flags { font-weight: 700; }
  .ft { font-size: .85em; text-align: center; margin-top: 2mm; }
`;
const THERMAL_CSS = `@page { size: 72mm auto; margin: 0; } body { width: 72mm; padding: 3mm; font-size: 9pt; line-height: 1.3; }`;
const A4_CSS = `@page { size: A4; margin: 12mm; } body { font-size: 11pt; line-height: 1.4; } .hd .nm { font-size: 16pt; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 8mm; }`;

export async function renderCampCard(
  db: Db, cfg: AppConfig, actor: Actor, registrationId: string, paper: CardPaper,
): Promise<RenderedDocument> {
  await requireCampPermission(db, actor, "camps.read");
  if (paper !== "thermal" && paper !== "a4") throw new CampError("invalid_registration", "paper is thermal or a4");
  const reg = await registrationOrThrow(db, registrationId);
  const camp = await campOrThrow(db, reg.campId);
  const [patient] = await db.select().from(patients).where(eq(patients.id, reg.patientId));
  if (patient === undefined) throw new CampError("unknown_patient");
  const [screening] = await db.select().from(campScreenings).where(eq(campScreenings.registrationId, reg.id));
  const [note] = await db.select({ consult: campConsults, doctorName: opdDoctors.displayName })
    .from(campConsults).innerJoin(opdDoctors, eq(opdDoctors.id, campConsults.doctorId))
    .where(eq(campConsults.registrationId, reg.id));
  const [passRow] = await db.select({ pass: opdVisitPasses, doctorName: opdDoctors.displayName })
    .from(opdVisitPasses).leftJoin(opdDoctors, eq(opdDoctors.id, opdVisitPasses.doctorId))
    .where(and(eq(opdVisitPasses.patientId, reg.patientId), eq(opdVisitPasses.source, "camp"), eq(opdVisitPasses.sourceRef, camp.id)))
    .orderBy(desc(opdVisitPasses.issuedAt)).limit(1);
  const pass = passRow?.pass ?? null;
  const [appt] = pass?.appointmentId == null ? [] : await db.select().from(opdAppointments).where(eq(opdAppointments.id, pass.appointmentId));

  const at = reg.registeredAt;
  const sex = patient.sex === "male" ? "M" : patient.sex === "female" ? "F" : "O";

  const findings: string[] = [];
  if (screening !== undefined) {
    if (screening.bpSystolic !== null && screening.bpDiastolic !== null) findings.push(`BP ${screening.bpSystolic}/${screening.bpDiastolic} mmHg`);
    if (screening.sugarMgdl !== null) findings.push(`Sugar (random) ${screening.sugarMgdl} mg/dL`);
    if (screening.hbGdl !== null) findings.push(`Hb ${screening.hbGdl} g/dL`);
    if (screening.spo2 !== null) findings.push(`SpO2 ${screening.spo2}%`);
    if (screening.bmi !== null) findings.push(`BMI ${screening.bmi}`);
    if (screening.visionLeft !== null || screening.visionRight !== null) {
      findings.push(`Vision R ${screening.visionRight ?? "—"} · L ${screening.visionLeft ?? "—"}`);
    }
  }
  const flags = screening === undefined ? [] : (screening.flags as string[]).map((f) => FLAG_WORDS[f] ?? f);
  const medicines = (note?.consult.medicines ?? []) as CampMedicine[];
  const given = await campDispensesOf(db, [reg.id]);
  const giverIds = [...new Set(given.map((g) => g.dispensedBy))];
  const givers = giverIds.length === 0 ? [] : await db.select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, giverIds));

  const header = `<div class="hd"><div class="nm">${HOSPITAL.name}</div><div>${HOSPITAL.address}</div><div>${HOSPITAL.contact}</div>
    <div class="ttl">Medical camp card · मेडिकल कैंप कार्ड</div>
    <div>${esc(camp.title)} · ${esc(dayWords(camp.campDate))} · ${esc(camp.place)}</div></div>`;

  const who = `<div class="sec"><div class="row"><b>${esc(patient.name)}</b><span>${esc(ageOf(patient.dob, at))} ${sex}</span></div>
    <div class="row"><span>UHID ${esc(patient.uhid)}</span><span>${esc(patient.phone ?? "")}</span></div></div>`;

  const found = `<div class="sec"><h3>Camp screening · जाँच</h3>
    ${findings.length === 0 ? "<div>Not screened.</div>" : findings.map((f) => `<div>${esc(f)}</div>`).join("")}
    ${flags.length === 0 ? "" : `<div class="flags">${esc(flags.join(" · "))}</div>`}</div>`;

  const doctor = note === undefined ? "" : `<div class="sec"><h3>Doctor · डॉक्टर: ${esc(note.doctorName)}</h3>
    ${note.consult.findings === null ? "" : `<div>${esc(note.consult.findings)}</div>`}
    ${note.consult.advice === null ? "" : `<div><b>Advice:</b> ${esc(note.consult.advice)}</div>`}
    ${medicines.length === 0 ? "" : `<div><b>Medicines advised:</b></div>${medicines.map((m) =>
      `<div>• ${esc(m.name)} — ${esc(m.dose)}, ${esc(m.frequency)}, ${m.days} days (${m.qty})</div>`).join("")}`}</div>`;
  const handed = given.length === 0 ? "" : `<div class="sec"><h3>Medicines given free · मुफ़्त दवाइयाँ</h3>
    ${given.map((g) => `<div>• ${esc(g.itemName)} × ${g.qty} <span class="hi">(batch ${esc(g.batchNo)})</span></div>`).join("")}
    <div class="hi">Given by ${esc(givers.map((u) => u.name).join(", "))}</div></div>`;

  let visit = "";
  if (pass !== null) {
    const slot = appt === undefined ? null : istParts(appt.slotStart);
    const validTo = istDate(pass.validTo);
    const slotDoctor = passRow?.doctorName ?? "";
    visit = `<div class="pass">
      ${slot === null ? "" : `<div><b>Hospital visit:</b> ${slot.weekday}, ${esc(dayWords(slot.day))} · ${slot.time}</div>
        <div class="hi">अस्पताल में आपका समय: ${esc(dayWords(slot.day))}, ${slot.time}</div>`}
      ${slotDoctor === "" ? "" : `<div>with ${esc(slotDoctor)}</div>`}
      <div class="code">${esc(pass.code)}</div>
      <div><b>One free consult</b> — valid till ${esc(dayWords(validTo))}</div>
      <div class="hi">एक परामर्श मुफ़्त — ${esc(dayWords(validTo))} तक मान्य</div>
      ${camp.testDiscountPercent > 0 ? `<div>${camp.testDiscountPercent}% off lab tests · जाँच पर ${camp.testDiscountPercent}% छूट</div>` : ""}
    </div>`;
  }

  const qr = `<div class="qr">${qrSvg(buildQrPayload(cfg, patient), paper === "thermal" ? 150 : 180)}
    <div>Show this card at the front desk · यह कार्ड रिसेप्शन पर दिखाएँ</div></div>`;
  const foot = `<div class="ft">Bring this card and your medicines. Screening only, not a diagnosis.</div>`;

  const title = `Camp card ${patient.uhid}`;
  if (paper === "thermal") {
    return {
      title, page: { widthMm: 72, heightMm: null },
      html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${BASE_CSS}${THERMAL_CSS}</style></head><body>${header}${who}${found}${doctor}${handed}${visit}${qr}${foot}</body></html>`,
    };
  }
  return {
    title, page: { widthMm: 210, heightMm: 297 },
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${BASE_CSS}${A4_CSS}</style></head><body>${header}${who}<div class="cols"><div>${found}${doctor}${handed}</div><div>${visit}${qr}</div></div>${foot}</body></html>`,
  };
}
