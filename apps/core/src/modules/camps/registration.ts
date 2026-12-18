import { and, asc, eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import { withTx } from "../../kernel/db/client";
import { appendEvent } from "../../kernel/events/append";
import { campRegistrations, patients } from "../../kernel/db/schema";
import { phoneKey } from "../opd";
import { registerPatient, resolvePatientId } from "../patients";
import { requireCampPermission } from "./access";
import { campOrThrow } from "./camps";
import { CampError } from "./errors";
import { campPatientRegistered } from "./events";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * D2 + D3 (capture) — a patient registered at a camp.
 *
 * FOUND, NOT DUPLICATED: a person is the same person when the phone's last ten digits match AND the
 * name matches once case and spacing are ignored. A village household commonly shares one phone, so
 * the phone alone is NOT the person — the wife on her husband's number is a second patient, and the
 * household lookup (`householdOf`) lists everyone on the number so the desk picks the right one.
 * A fuzzier match (a misspelt name) is the hospital's existing near-match review, not a camp guess.
 *
 * Every new patient is tagged `referred_by_source = 'camp'`, naming the camp, and the registration row
 * ties patient to camp; a returning patient keeps their first referral source, and the registration
 * row is what ties them to this camp.
 *
 * CONSENT is per registration (D3): the channels the patient agreed to, and who asked and when. Both
 * off is a registration with no consent at all, which the schema's check enforces.
 */
export type CampRegistrationRow = typeof campRegistrations.$inferSelect;

export type RegisterAtCampInput = {
  campId: string;
  /** An existing patient picked from the household list; otherwise the person is found or created. */
  patientId?: string;
  name: string;
  phone: string;
  ageYears: number;
  sex: "male" | "female" | "other";
  village?: string;
  consent: { whatsapp: boolean; sms: boolean };
};

export type RegisterAtCampResult = {
  registration: CampRegistrationRow;
  patientId: string;
  uhid: string;
  returning: boolean;
};

export function nameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/** `patients.phone` is stored normalised to ten digits (D-34), so the match is plain equality. */
function phoneMatches(key: string) {
  return eq(patients.phone, key);
}

function validate(input: RegisterAtCampInput): void {
  const bad = (why: string) => new CampError("invalid_registration", why);
  if (input.patientId === undefined && nameKey(input.name) === "") throw bad("a patient needs a name");
  if (phoneKey(input.phone).length !== 10) throw bad("a 10-digit mobile number is needed");
  if (!Number.isInteger(input.ageYears) || input.ageYears < 0 || input.ageYears > 120) throw bad("age is 0 to 120 years");
  if (!["male", "female", "other"].includes(input.sex)) throw bad("sex is male, female or other");
}

async function findSamePerson(tx: Tx, name: string, key: string): Promise<{ id: string; uhid: string } | null> {
  const rows = await tx.select({ id: patients.id, uhid: patients.uhid, name: patients.name })
    .from(patients).where(phoneMatches(key)).orderBy(asc(patients.createdAt));
  const same = rows.find((r) => nameKey(r.name) === nameKey(name));
  if (same === undefined) return null;
  const canonical = (await resolvePatientId(tx, same.id)) ?? same.id;
  if (canonical === same.id) return { id: same.id, uhid: same.uhid };
  const [c] = await tx.select({ id: patients.id, uhid: patients.uhid }).from(patients).where(eq(patients.id, canonical));
  return c ?? { id: same.id, uhid: same.uhid };
}

export async function registerAtCamp(db: Db, actor: Actor, input: RegisterAtCampInput, now: Date = new Date()): Promise<RegisterAtCampResult> {
  await requireCampPermission(db, actor, "camps.register");
  validate(input);
  return withTx(db, async (tx) => {
    const camp = await campOrThrow(tx, input.campId);
    const key = phoneKey(input.phone);

    let patient: { id: string; uhid: string } | null = null;
    let returning = true;
    if (input.patientId !== undefined) {
      const canonical = await resolvePatientId(tx, input.patientId);
      if (canonical === null) throw new CampError("unknown_patient", `unknown patient ${input.patientId}`);
      const [p] = await tx.select({ id: patients.id, uhid: patients.uhid }).from(patients).where(eq(patients.id, canonical));
      patient = p ?? null;
    } else {
      patient = await findSamePerson(tx, input.name, key);
    }
    if (patient === null) {
      returning = false;
      const { patient: created } = await registerPatient(tx, actor, {
        name: input.name.trim().replace(/\s+/g, " "), phone: key, ageYears: input.ageYears, sex: input.sex,
        ...(input.village !== undefined && input.village.trim() !== "" ? { addressLine: input.village.trim() } : {}),
        referredBySource: "camp", referredByName: `${camp.title} (${camp.campDate})`,
      });
      patient = { id: created.id, uhid: created.uhid };
    }

    const consented = input.consent.whatsapp || input.consent.sms;
    const [inserted] = await tx.insert(campRegistrations).values({
      id: newId(), campId: camp.id, patientId: patient.id,
      village: input.village === undefined || input.village.trim() === "" ? null : input.village.trim(),
      consentWhatsapp: input.consent.whatsapp, consentSms: input.consent.sms,
      consentAt: consented ? now : null, consentBy: consented ? actor.id : null,
      registeredBy: actor.id, registeredAt: now,
    }).onConflictDoNothing({ target: [campRegistrations.campId, campRegistrations.patientId] }).returning();

    if (inserted === undefined) {
      // Already registered at this camp: the one registration, unchanged.
      const [existing] = await tx.select().from(campRegistrations)
        .where(and(eq(campRegistrations.campId, camp.id), eq(campRegistrations.patientId, patient.id)));
      return { registration: existing!, patientId: patient.id, uhid: patient.uhid, returning: true };
    }
    await appendEvent(tx, campPatientRegistered.make({
      actor, occurredAt: now, patientId: patient.id,
      payload: {
        campId: camp.id, registrationId: inserted.id, patientId: patient.id, returning,
        consentWhatsapp: inserted.consentWhatsapp, consentSms: inserted.consentSms,
      },
    }));
    return { registration: inserted, patientId: patient.id, uhid: patient.uhid, returning };
  });
}

export type HouseholdMember = { patientId: string; uhid: string; name: string; sex: string; ageYears: number | null };

/** Everyone registered on this phone number (last ten digits), oldest registration first. */
export async function householdOf(db: Db, actor: Actor, phone: string): Promise<HouseholdMember[]> {
  await requireCampPermission(db, actor, "camps.register");
  const key = phoneKey(phone);
  if (key.length !== 10) return [];
  const rows = await db.select({
    id: patients.id, uhid: patients.uhid, name: patients.name, sex: patients.sex, dob: patients.dob, mergedInto: patients.mergedIntoPatientId,
  }).from(patients).where(phoneMatches(key)).orderBy(asc(patients.createdAt)).limit(50);
  const now = Date.now();
  return rows.filter((r) => r.mergedInto === null).map((r) => ({
    patientId: r.id, uhid: r.uhid, name: r.name, sex: r.sex,
    ageYears: r.dob === null ? null : Math.floor((now - r.dob.getTime()) / (365.25 * 86_400_000)),
  }));
}

/** The registration, or `unknown_registration`. No permission check: callers have made theirs. */
export async function registrationOrThrow(exec: Db | Tx, registrationId: string): Promise<CampRegistrationRow> {
  const [row] = await exec.select().from(campRegistrations).where(eq(campRegistrations.id, registrationId));
  if (row === undefined) throw new CampError("unknown_registration", `unknown camp registration ${registrationId}`);
  return row;
}
