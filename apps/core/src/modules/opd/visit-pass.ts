import { randomInt } from "node:crypto";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import { hasPermission } from "../../kernel/auth/permissions";
import { appendEvent } from "../../kernel/events/append";
import { opdDoctors, opdEncounters, opdVisitPasses, patients } from "../../kernel/db/schema";
import { listMergedLoserIds } from "../patients";
import { OpdError } from "./errors";
import { visitPassIssued } from "./events";
import { istDate } from "./time";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══ MEDICAL CAMPS #1156 (decision 0103) — THE FREE-VISIT PASS ═══
 *
 * A camp patient leaves with a pass: ONE consult in any OPD department, free, until the 15th IST day
 * after the camp. OPD owns it because OPD owns the free visit it grants, exactly as it owns the
 * internal-referral window (owner ruling 2026-09-24); `modules/camps` issues it through opd's index.
 *
 * How it frees the visit: `openVisitCore` asks `usablePassForUpdate` when the patient's own follow-up
 * and referral windows have NOT already made the visit free. A usable pass makes it a `revisit` (the
 * referral precedent) and is written on the encounter (`visit_pass_id`). Billing never charges a visit
 * that names a pass (`billing/charge-rules.ts`), even if a revisit fee is priced later.
 *
 * "Used" is DERIVED, never written: a pass is used while a visit that names it is not `abandoned`. The
 * partial unique index on `opd_encounters(visit_pass_id)` is the database's half of "one use"; the
 * `FOR UPDATE` on the pass row below serialises two desks opening visits for one patient at once.
 *
 * The pass covers in-person consultations only: a tele-call has its own prepaid road, and a lab or
 * imaging walk-in is not a consultation.
 */

export type VisitPassRow = typeof opdVisitPasses.$inferSelect;
export type VisitPassState = "usable" | "used" | "expired" | "not_yet" | "none";

export type VisitPassStanding = {
  state: VisitPassState;
  passId: string | null;
  code: string | null;
  source: string | null;
  sourceRef: string | null;
  /** IST calendar days, `YYYY-MM-DD`. */
  validFrom: string | null;
  validTo: string | null;
  usedOn: string | null;
  usedEncounterId: string | null;
  doctorName: string | null;
  /** One sentence for the desk: why the pass will or will not free this visit. */
  reason: string;
};

/** No 0/O/1/I: read out over the phone and typed at a desk. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function newPassCode(pick: (n: number) => number = (n) => randomInt(n)): string {
  let s = "";
  for (let i = 0; i < 8; i += 1) s += CODE_ALPHABET[pick(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** `abcd efgh`, `ABCDEFGH` and `ABCD-EFGH` are one code. */
export function normalisePassCode(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-08-17` → `17 Aug 2026`: the words the desk, the card and the message all use. */
export function dayWords(isoDay: string): string {
  const [y, m, d] = isoDay.split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
}

/** The end of an IST calendar day: `2026-08-31` → 2026-08-31T23:59:59.999 IST. */
export function istDayEnd(isoDay: string): Date {
  return new Date(Date.parse(`${isoDay}T23:59:59.999+05:30`));
}

/** The start of an IST calendar day. */
export function istDayStart(isoDay: string): Date {
  return new Date(Date.parse(`${isoDay}T00:00:00.000+05:30`));
}

export type IssueVisitPassInput = {
  patientId: string;
  source: "camp";
  sourceRef: string;
  doctorId?: string | null;
  appointmentId?: string | null;
  validFrom: Date;
  validTo: Date;
};

/** Issues one pass inside the caller's transaction. The code is retried on the (rare) collision. */
export async function issueVisitPass(tx: Tx, actor: Actor, input: IssueVisitPassInput, now: Date): Promise<VisitPassRow> {
  if (actor.type !== "user") throw new OpdError("user_actor_required");
  if (!(input.validTo.getTime() > input.validFrom.getTime())) {
    throw new OpdError("invalid_visit_pass", "a pass must end after it starts");
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const [row] = await tx.insert(opdVisitPasses).values({
      id: newId(), code: newPassCode(), patientId: input.patientId, source: input.source, sourceRef: input.sourceRef,
      doctorId: input.doctorId ?? null, appointmentId: input.appointmentId ?? null,
      validFrom: input.validFrom, validTo: input.validTo, issuedBy: actor.id, issuedAt: now,
    }).onConflictDoNothing({ target: opdVisitPasses.code }).returning();
    if (row !== undefined) {
      await appendEvent(tx, visitPassIssued.make({
        actor, occurredAt: now, patientId: input.patientId,
        payload: {
          passId: row.id, patientId: row.patientId, source: row.source, sourceRef: row.sourceRef,
          validFrom: row.validFrom.toISOString(), validTo: row.validTo.toISOString(),
        },
      }));
      return row;
    }
  }
  throw new OpdError("invalid_visit_pass", "could not mint a unique pass code");
}

/** Passes of a patient chain, with the live visit (if any) that used each one. */
async function passesWithUse(exec: Db | Tx, chainIds: string[]): Promise<{ pass: VisitPassRow; usedAt: Date | null; usedEncounterId: string | null; doctorName: string | null }[]> {
  if (chainIds.length === 0) return [];
  const passes = await exec.select().from(opdVisitPasses)
    .where(inArray(opdVisitPasses.patientId, chainIds))
    .orderBy(asc(opdVisitPasses.validTo), asc(opdVisitPasses.issuedAt));
  if (passes.length === 0) return [];
  const uses = await exec.select({ visitPassId: opdEncounters.visitPassId, id: opdEncounters.id, openedAt: opdEncounters.openedAt })
    .from(opdEncounters)
    .where(and(inArray(opdEncounters.visitPassId, passes.map((p) => p.id)), ne(opdEncounters.status, "abandoned")));
  const useOf = new Map(uses.map((u) => [u.visitPassId!, u]));
  const doctorIds = [...new Set(passes.map((p) => p.doctorId).filter((d): d is string => d !== null))];
  const doctors = doctorIds.length === 0 ? [] : await exec.select({ id: opdDoctors.id, displayName: opdDoctors.displayName })
    .from(opdDoctors).where(inArray(opdDoctors.id, doctorIds));
  const nameOf = new Map(doctors.map((d) => [d.id, d.displayName]));
  return passes.map((pass) => {
    const use = useOf.get(pass.id);
    return {
      pass, usedAt: use?.openedAt ?? null, usedEncounterId: use?.id ?? null,
      doctorName: pass.doctorId === null ? null : nameOf.get(pass.doctorId) ?? null,
    };
  });
}

function standingOf(
  p: { pass: VisitPassRow; usedAt: Date | null; usedEncounterId: string | null; doctorName: string | null }, at: Date,
): VisitPassStanding {
  const validFrom = istDate(p.pass.validFrom);
  const validTo = istDate(p.pass.validTo);
  const base = {
    passId: p.pass.id, code: p.pass.code, source: p.pass.source, sourceRef: p.pass.sourceRef, validFrom, validTo,
    usedOn: p.usedAt === null ? null : istDate(p.usedAt), usedEncounterId: p.usedEncounterId, doctorName: p.doctorName,
  };
  if (p.usedAt !== null) {
    return { ...base, state: "used", reason: `Camp pass ${p.pass.code} was used on ${dayWords(istDate(p.usedAt))}.` };
  }
  if (at.getTime() > p.pass.validTo.getTime()) {
    return { ...base, state: "expired", reason: `Camp pass ${p.pass.code} expired on ${dayWords(validTo)}.` };
  }
  if (at.getTime() < p.pass.validFrom.getTime()) {
    return { ...base, state: "not_yet", reason: `Camp pass ${p.pass.code} starts on ${dayWords(validFrom)}.` };
  }
  return { ...base, state: "usable", reason: `Camp pass ${p.pass.code}: free consult till ${dayWords(validTo)}.` };
}

const NONE: VisitPassStanding = {
  state: "none", passId: null, code: null, source: null, sourceRef: null, validFrom: null, validTo: null,
  usedOn: null, usedEncounterId: null, doctorName: null, reason: "No camp pass.",
};

/** The order the desk is told about passes in: one it can use first, then the newest. */
const RANK: Record<VisitPassState, number> = { usable: 0, not_yet: 1, used: 2, expired: 3, none: 4 };

function best(standings: VisitPassStanding[]): VisitPassStanding {
  if (standings.length === 0) return NONE;
  return [...standings].sort((a, b) => RANK[a.state] - RANK[b.state] || (b.validTo ?? "").localeCompare(a.validTo ?? ""))[0]!;
}

/** What the desk is told about this patient's camp pass at `at` (the patient's merge chain included). */
export async function visitPassStanding(db: Db | Tx, patientId: string, at: Date): Promise<VisitPassStanding> {
  const chainIds = [patientId, ...(await listMergedLoserIds(db as Db, patientId))];
  return best((await passesWithUse(db, chainIds)).map((p) => standingOf(p, at)));
}

/** The digits a phone number is matched on: the last ten. */
export function phoneKey(raw: string): string {
  return raw.replace(/\D/g, "").slice(-10);
}

/**
 * D8 — the desk finds a pass by PHONE: everyone registered on that number who holds a pass, each with
 * the standing of their most useful one. The QR on the card is the patient's own signed QR, so the
 * scanner already finds the patient and `visitPassStanding` answers for them.
 */
export async function visitPassesByPhone(
  db: Db, actor: Actor, phone: string, at: Date,
): Promise<(VisitPassStanding & { patientId: string; uhid: string; name: string })[]> {
  if (actor.type !== "user") throw new OpdError("user_actor_required");
  if (!(await hasPermission(db, actor.id, "opd.visits.open", "hospital"))) {
    throw new OpdError("registration_not_permitted", "finding a camp pass is the front desk's work (opd.visits.open)");
  }
  const key = phoneKey(phone);
  if (key.length !== 10) return [];
  const people = await db.select({ id: patients.id, uhid: patients.uhid, name: patients.name })
    .from(patients)
    .where(eq(patients.phone, key)) // stored normalised to ten digits (D-34)
    .orderBy(asc(patients.name));
  const out: (VisitPassStanding & { patientId: string; uhid: string; name: string })[] = [];
  for (const p of people) {
    const s = await visitPassStanding(db, p.id, at);
    if (s.state !== "none") out.push({ ...s, patientId: p.id, uhid: p.uhid, name: p.name });
  }
  return out;
}

/**
 * Inside `openVisitCore`'s transaction: the pass that will free this visit, locked, or null. The
 * earliest-ending usable pass is spent first. Called only when nothing else has made the visit free.
 */
export async function usablePassForUpdate(tx: Tx, chainIds: string[], now: Date): Promise<VisitPassRow | null> {
  if (chainIds.length === 0) return null;
  const candidates = await tx.select().from(opdVisitPasses)
    .where(and(
      inArray(opdVisitPasses.patientId, chainIds),
      sql`${opdVisitPasses.validFrom} <= ${now}`, sql`${opdVisitPasses.validTo} >= ${now}`,
    ))
    .orderBy(asc(opdVisitPasses.validTo), asc(opdVisitPasses.issuedAt))
    .for("update");
  for (const pass of candidates) {
    const live = await tx.select({ id: opdEncounters.id }).from(opdEncounters)
      .where(and(eq(opdEncounters.visitPassId, pass.id), ne(opdEncounters.status, "abandoned")))
      .limit(1);
    if (live.length === 0) return pass;
  }
  return null;
}

/** For the fee quote's reason: the pass a visit used, named. */
export async function passAnchorOf(
  db: Db | Tx, visitPassId: string,
): Promise<{ doctorName: string | null; seenOn: string; windowEndsOn: string } | null> {
  const [row] = await db.select({ pass: opdVisitPasses, doctorName: opdDoctors.displayName })
    .from(opdVisitPasses)
    .leftJoin(opdDoctors, eq(opdDoctors.id, opdVisitPasses.doctorId))
    .where(eq(opdVisitPasses.id, visitPassId));
  if (row === undefined) return null;
  return { doctorName: row.doctorName ?? null, seenOn: istDate(row.pass.validFrom), windowEndsOn: istDate(row.pass.validTo) };
}

/**
 * A pass issued before its slot was booked names the slot once it is. The appointment is the only
 * thing on a pass that changes: the window and the patient never do, and "used" is derived.
 */
export async function attachAppointmentToPass(tx: Tx, passId: string, appointmentId: string): Promise<VisitPassRow> {
  const [row] = await tx.update(opdVisitPasses).set({ appointmentId })
    .where(and(eq(opdVisitPasses.id, passId), sql`${opdVisitPasses.appointmentId} is null`)).returning();
  if (row === undefined) throw new OpdError("invalid_visit_pass", "this pass already names a slot");
  return row;
}

/** A camp pass's slot moved (a rebook from the call list): the pass names the new appointment. */
export async function repointPassAppointment(tx: Tx, passId: string, appointmentId: string): Promise<VisitPassRow> {
  const [row] = await tx.update(opdVisitPasses).set({ appointmentId }).where(eq(opdVisitPasses.id, passId)).returning();
  if (row === undefined) throw new OpdError("invalid_visit_pass", "unknown pass");
  return row;
}
