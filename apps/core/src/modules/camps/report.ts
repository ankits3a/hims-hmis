import { and, desc, eq, gte, inArray, lt, ne, notInArray, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import {
  campCosts, campRegistrations, campScreenings, enteredInErrorMarks, invoices, opdEncounters, opdVisitPasses,
} from "../../kernel/db/schema";
import { istDayStart } from "../opd";
import { requireCampPermission } from "./access";
import { campOrThrow } from "./camps";
import { CampError } from "./errors";
import { campMedicineCostPaise } from "./stock";
import type { Db } from "../../kernel/db/client";

/**
 * D10 — WHAT A CAMP PRODUCED, AGAINST WHAT IT COST.
 *
 *   registered          patients registered at the camp
 *   highRisk            of them, screened high-risk
 *   booked              passes issued with a hospital slot
 *   visitedWithinPass   patients who opened any OPD visit between the camp day and the end of their pass
 *   revenue30/90Paise   net of every bill issued to a camp patient from the camp day for 30 / 90 days (a bill
 *                       marked entered-in-error does not count). Before day 30 or 90 it is "so far".
 *   medicinesCostPaise  medicines given at the camp at their batches' landed cost
 *   otherCostsPaise     costs entered by hand (tent, transport, food, printing)
 *
 * Attribution is deliberately simple and stated on the screen: a camp patient's bills in the window count for the
 * camp, whatever brought them. A patient registered at two camps counts at both.
 */
export type CampReport = {
  campId: string;
  registered: number;
  highRisk: number;
  booked: number;
  passes: number;
  visitedWithinPass: number;
  revenue30Paise: number;
  revenue90Paise: number;
  revenue30Final: boolean;
  revenue90Final: boolean;
  medicinesCostPaise: number;
  otherCostsPaise: number;
  costs: { id: string; label: string; amountPaise: number; addedAt: Date }[];
};

const DAY_MS = 86_400_000;

export async function campReport(db: Db, actor: Actor, campId: string, now: Date = new Date()): Promise<CampReport> {
  await requireCampPermission(db, actor, "camps.read");
  const camp = await campOrThrow(db, campId);
  const regs = await db.select({ id: campRegistrations.id, patientId: campRegistrations.patientId })
    .from(campRegistrations).where(eq(campRegistrations.campId, campId));
  const patientIds = [...new Set(regs.map((r) => r.patientId))];
  const start = istDayStart(camp.campDate);
  const highRisk = regs.length === 0 ? 0 : (await db.select({ id: campScreenings.id }).from(campScreenings)
    .where(and(inArray(campScreenings.registrationId, regs.map((r) => r.id)), eq(campScreenings.highRisk, true)))).length;
  const passes = await db.select().from(opdVisitPasses).where(and(eq(opdVisitPasses.source, "camp"), eq(opdVisitPasses.sourceRef, campId)));
  let visited = 0;
  if (passes.length > 0) {
    const encounters = await db.select({ patientId: opdEncounters.patientId, openedAt: opdEncounters.openedAt }).from(opdEncounters)
      .where(and(inArray(opdEncounters.patientId, passes.map((p) => p.patientId)), ne(opdEncounters.status, "abandoned"), gte(opdEncounters.openedAt, start)));
    visited = passes.filter((p) => encounters.some((e) => e.patientId === p.patientId && e.openedAt.getTime() <= p.validTo.getTime())).length;
  }
  const revenue = async (days: number): Promise<number> => {
    if (patientIds.length === 0) return 0;
    const errored = db.select({ id: enteredInErrorMarks.docId }).from(enteredInErrorMarks).where(eq(enteredInErrorMarks.docType, "invoice"));
    const [row] = await db.select({ total: sql<string>`coalesce(sum(${invoices.netPayablePaise}), 0)` }).from(invoices)
      .where(and(
        inArray(invoices.patientId, patientIds), gte(invoices.issuedAt, start), lt(invoices.issuedAt, new Date(start.getTime() + days * DAY_MS)),
        notInArray(invoices.id, errored),
      ));
    return Number(row?.total ?? 0);
  };
  const costs = await db.select({ id: campCosts.id, label: campCosts.label, amountPaise: campCosts.amountPaise, addedAt: campCosts.addedAt })
    .from(campCosts).where(eq(campCosts.campId, campId)).orderBy(desc(campCosts.addedAt));
  return {
    campId,
    registered: regs.length,
    highRisk,
    booked: passes.filter((p) => p.appointmentId !== null).length,
    passes: passes.length,
    visitedWithinPass: visited,
    revenue30Paise: await revenue(30),
    revenue90Paise: await revenue(90),
    revenue30Final: now.getTime() >= start.getTime() + 30 * DAY_MS,
    revenue90Final: now.getTime() >= start.getTime() + 90 * DAY_MS,
    medicinesCostPaise: await campMedicineCostPaise(db, campId),
    otherCostsPaise: costs.reduce((n, c) => n + c.amountPaise, 0),
    costs,
  };
}

export async function addCampCost(
  db: Db, actor: Actor, campId: string, input: { label: string; amountPaise: number }, now: Date = new Date(),
): Promise<{ id: string }> {
  await requireCampPermission(db, actor, "camps.manage");
  if (input.label.trim() === "" || input.label.length > 160) throw new CampError("invalid_cost", "say what the cost was for");
  if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0 || input.amountPaise > 1_00_00_000_00) {
    throw new CampError("invalid_cost", "the amount is in whole paise, more than zero");
  }
  await campOrThrow(db, campId);
  const id = newId();
  await db.insert(campCosts).values({ id, campId, label: input.label.trim(), amountPaise: input.amountPaise, addedBy: actor.id, addedAt: now });
  return { id };
}
