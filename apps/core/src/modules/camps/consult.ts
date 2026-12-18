import { and, eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import { withTx } from "../../kernel/db/client";
import { appendEvent } from "../../kernel/events/append";
import { campConsults, campDoctors } from "../../kernel/db/schema";
import { requireCampPermission } from "./access";
import { CampError } from "./errors";
import { campConsultRecorded } from "./events";
import { registrationOrThrow } from "./registration";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * The camp doctor's note: what they found, what they advised, and the medicines given (D5's
 * prescription half; issuing them from camp stock with batches is the second PR). One note per
 * registration; a correction replaces it and says who and when.
 */
export type CampMedicine = { name: string; dose: string; frequency: string; days: number; qty: number };
export type CampConsultInput = { doctorId: string; findings?: string; advice?: string; medicines: CampMedicine[] };
export type CampConsultRow = typeof campConsults.$inferSelect;

export async function assertDoctorAtCamp(exec: Db | Tx, campId: string, doctorId: string): Promise<void> {
  const [row] = await exec.select({ id: campDoctors.id }).from(campDoctors)
    .where(and(eq(campDoctors.campId, campId), eq(campDoctors.doctorId, doctorId)));
  if (row === undefined) throw new CampError("doctor_not_at_camp", "this doctor is not on the camp's doctor list");
}

function validate(input: CampConsultInput): CampMedicine[] {
  const lines = input.medicines.map((m) => ({
    name: m.name.trim(), dose: m.dose.trim(), frequency: m.frequency.trim(), days: m.days, qty: m.qty,
  }));
  for (const m of lines) {
    if (m.name === "") throw new CampError("invalid_consult", "a medicine line needs a name");
    if (!Number.isInteger(m.days) || m.days < 1 || m.days > 90) throw new CampError("invalid_consult", "days are 1 to 90");
    if (!Number.isInteger(m.qty) || m.qty < 1 || m.qty > 500) throw new CampError("invalid_consult", "quantity is 1 to 500");
  }
  if (lines.length > 20) throw new CampError("invalid_consult", "at most 20 medicine lines");
  return lines;
}

export async function recordCampConsult(
  db: Db, actor: Actor, registrationId: string, input: CampConsultInput, now: Date = new Date(),
): Promise<CampConsultRow> {
  await requireCampPermission(db, actor, "camps.consult");
  const medicines = validate(input);
  const text = (v: string | undefined) => (v === undefined || v.trim() === "" ? null : v.trim());
  return withTx(db, async (tx) => {
    const reg = await registrationOrThrow(tx, registrationId);
    await assertDoctorAtCamp(tx, reg.campId, input.doctorId);
    const values = {
      doctorId: input.doctorId, findings: text(input.findings), advice: text(input.advice), medicines,
      recordedBy: actor.id, recordedAt: now,
    };
    const [row] = await tx.insert(campConsults).values({ id: newId(), registrationId: reg.id, ...values })
      .onConflictDoUpdate({ target: campConsults.registrationId, set: values })
      .returning();
    await appendEvent(tx, campConsultRecorded.make({
      actor, occurredAt: now, patientId: reg.patientId, payload: { registrationId: reg.id, doctorId: input.doctorId },
    }));
    return row!;
  });
}
