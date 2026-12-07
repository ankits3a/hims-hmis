import { and, asc, eq } from "drizzle-orm";
import type { Actor } from "@hmis/contracts";
import { campRegistrations, campScreenings, camps, patients } from "../../kernel/db/schema";
import { requireCampPermission } from "./access";
import type { Db } from "../../kernel/db/client";

/**
 * D4 (and D9's first reason) — THE FOLLOW-UP CALL LIST. In this PR it holds one reason: a high-risk
 * screening, due within two hours of the screening. The coordinator and the front desk both work it
 * (`camps.calls.work`). The second PR adds "booked but not visited" and "no-show", and the call log.
 */
export const HIGH_RISK_CALL_WITHIN_MS = 2 * 3600_000;

export type CallListRow = {
  registrationId: string;
  campId: string;
  campTitle: string;
  patientId: string;
  uhid: string;
  name: string;
  phone: string | null;
  reason: "high_risk";
  flags: string[];
  /** Call by this instant. Past it, the row is overdue. */
  dueBy: Date;
};

export async function campCallList(db: Db, actor: Actor, filter: { campId?: string }, now: Date = new Date()): Promise<CallListRow[]> {
  await requireCampPermission(db, actor, "camps.calls.work");
  void now; // the second PR's reasons are judged against now; this one is not
  const rows = await db.select({
    registrationId: campRegistrations.id, campId: camps.id, campTitle: camps.title, patientId: patients.id, uhid: patients.uhid,
    name: patients.name, phone: patients.phone, flags: campScreenings.flags, recordedAt: campScreenings.recordedAt,
  })
    .from(campScreenings)
    .innerJoin(campRegistrations, eq(campRegistrations.id, campScreenings.registrationId))
    .innerJoin(camps, eq(camps.id, campRegistrations.campId))
    .innerJoin(patients, eq(patients.id, campRegistrations.patientId))
    .where(and(eq(campScreenings.highRisk, true), filter.campId === undefined ? undefined : eq(camps.id, filter.campId)))
    .orderBy(asc(campScreenings.recordedAt))
    .limit(500);
  return rows.map((r) => ({
    registrationId: r.registrationId, campId: r.campId, campTitle: r.campTitle, patientId: r.patientId, uhid: r.uhid,
    name: r.name, phone: r.phone, reason: "high_risk" as const, flags: r.flags as string[],
    dueBy: new Date(r.recordedAt.getTime() + HIGH_RISK_CALL_WITHIN_MS),
  }));
}
