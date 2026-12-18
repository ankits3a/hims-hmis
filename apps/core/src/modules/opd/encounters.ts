import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, notInArray, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import type { Actor, Eye } from "@hmis/contracts";
import { appendEvent } from "../../kernel/events/append";
import { EPISODE_SERIAL_DIGITS, EPISODE_SERIES, nextEpisodeNo } from "../../kernel/episodes/series";
import { withTx } from "../../kernel/db/client";
import {
  opdDepartments, opdDoctors, opdEncounterDiagnoses, opdEncounters, opdPrescriptions, opdQueueEntries, opdQueueSessions, opdVitals, users, opdAppointments } from "../../kernel/db/schema";
import { startInstance, transition, WorkflowError } from "../../kernel/workflow/instances";
import { getPatient, listMergedLoserIds, resolvePatientId } from "../patients";
import { encounterFeeStatuses } from "../billing";
import type { EncounterFeeStatus } from "../billing";
import { withIcd11 } from "../cds";
import type { Icd11Ref } from "../cds";
import { recordPhiAccess } from "../../kernel/phi/audit";
import { loadOpdConfig } from "./config";
import { OpdError } from "./errors";
import { doctorServesDepartment } from "./secondary";
import { carryCorrectedVitals } from "./vitals-carry";
import { patientCheckedIn, visitAbandoned, visitOpened, visitTransferred, visitReclassified,
} from "./events";
import { allocateToken, getOrCreateSession, roomForDoctorDay } from "./sessions";
import { enqueuePrintJob } from "../../kernel/printing/enqueue";
import { istDate } from "./time";
import { classifyVisit, REFERRAL_FREE_DAYS } from "./visit-type";
import { passAnchorOf, usablePassForUpdate } from "./visit-pass";
import { runVisitOpenedHooks } from "./visit-hooks";
import { OPD_VISIT_DEF_KEY } from "./workflow-def";
import type { OpdVisitState } from "./workflow-def";
import type { VisitType } from "./visit-type";
import type { Db, Tx } from "../../kernel/db/client";

export type EncounterRow = typeof opdEncounters.$inferSelect;
export type QueueEntryRow = typeof opdQueueEntries.$inferSelect;
export type VitalsRow = typeof opdVitals.$inferSelect;
export type PrescriptionRow = typeof opdPrescriptions.$inferSelect;

/** Queue-entry statuses a live encounter can be sitting in. */
export const LIVE_ENTRY_STATUSES = ["waiting_vitals", "waiting", "called"] as const;
/** Encounter states an abandon may leave from (the definition's three abandon transitions). */
const ABANDONABLE: readonly string[] = ["registered", "waiting", "awaiting_results"];

export type OpenVisitInput = {
  patientId: string; departmentId: string; doctorId: string;
  intendedPayer?: "self" | "tpa" | "pmjay" | "corporate";
  referralSource?: "self" | "internal_doctor" | "external_rmp" | "camp" | "other";
  referrerName?: string;
  /**
   * FD-7 T9 / R4 — the channel-partner slip's code, as the patient presented it. Stored UNVALIDATED
   * and deliberately: billing is where a code is checked against the partner's issue book and
   * against this patient (RC-2 review MAJOR 5), and duplicating that check here would put the same
   * money rule in two places. What this buys is that the cashier does not have to re-type it.
   */
  attributionCode?: string;
  /**
   * The patient's own words from the front desk's "what brings them in?" (owner, 2026-09-23). Only
   * the TEXT comes from the client; the author and the time are stamped here from the actor and the
   * clock, so a browser cannot put words in another clerk's mouth. See `opdEncounters.deskComplaint`.
   */
  deskComplaint?: string;
  /**
   * OWNER RULING 2026-09-24 (money) — the visit whose doctor referred the patient here. Set ONLY by
   * `referInternally`; neither route body (`visitOpenBody`, `walkInBody`) declares it, so zod strips
   * it from anything a browser sends. It makes this visit free and anchors the department's 7-day
   * referral window (`classifyVisit`'s `referredAt`).
   */
  referredFromEncounterId?: string;
  appointment?: { id: string; slotStart: Date }; // set only by appointments.checkIn (T4)
  /**
   * RC-1 T3 / D4 — `bill_first` is a DEFERRED QUEUE JOIN, not a reordered transaction. The visit
   * opens with its doctor and department (both columns are NOT NULL, and the consult fee is flat
   * by charge_rules, so nothing about the bill waits on assignment); the session, token and queue
   * entry arrive with `joinQueue` after the money. Default "queue" is byte-for-byte the shipped
   * behaviour, and the appointment check-in path never defers.
   */
  join?: "queue" | "defer";
  /**
   * OWNER 2026-10-11 — `"lab"` is the lab counter's walk-in: a visit to the LABORATORY that is not an
   * OPD consultation. Every OPD reader (doctor lists, OPD reports, fee hooks, the front desk) reads
   * `type = 'opd'`, the way the pharmacy's own visit (`type = 'pharmacy'`) is kept out of them.
   * #1079 — `"imaging"` is the imaging desk's walk-in for an outside referral, kept out the same way
   * (`openImagingWalkinInTx`).
   */
  encounterType?: "opd" | "lab" | "imaging";
  /**
   * Spec #1031 (owner 2026-11-03) — set ONLY by the vitals seat's department move: the new token's
   * slips are not queued to the front desk's printer. No route body declares it, so zod strips it.
   */
  noPaper?: boolean;
};
export type OpenVisitResult = {
  encounter: EncounterRow; queueEntry: QueueEntryRow; tokenNo: number; sessionId: string; roomId: string | null;
  visitType: VisitType; doctorScheduledToday: boolean;
};
/** RC-1 T3 / D4 — what a DEFERRED open returns: the visit without its day. `joinQueue` fills the nulls. */
export type OpenVisitDeferredResult = {
  encounter: EncounterRow; queueEntry: null; tokenNo: null; sessionId: null; roomId: string | null;
  visitType: VisitType; doctorScheduledToday: boolean;
};

/**
 * The cap matches the triage body's (`opd-visits.controller.ts`, `triageBody.text.max(400)`): the
 * desk cannot have typed more into the box that feeds both. Enforced here as well as on the route
 * because the service has callers that are not the route.
 */
export const DESK_COMPLAINT_MAX = 400;
export function normaliseDeskComplaint(raw: string | undefined): string | null {
  const t = (raw ?? "").trim();
  return t === "" ? null : t.slice(0, DESK_COMPLAINT_MAX);
}

/**
 * What the consult shows above its complaint field: the words, the clerk by NAME, and when. The
 * name is resolved here rather than on the client because the consult has no staff directory and
 * should not need one to say who spoke. `null` — never an empty object — when the desk typed
 * nothing, so a screen's "is there anything to show?" is one comparison.
 */
export async function deskComplaintFor(
  db: Db, encounter: { deskComplaint: string | null; deskComplaintBy: string | null; deskComplaintAt: Date | null },
): Promise<{ text: string; by: string; at: Date } | null> {
  if (encounter.deskComplaint === null || encounter.deskComplaintBy === null || encounter.deskComplaintAt === null) return null;
  const [u] = await db.select({ fullName: users.fullName, username: users.username }).from(users).where(eq(users.id, encounter.deskComplaintBy));
  const by = (u?.fullName ?? "").trim() !== "" ? u!.fullName : (u?.username ?? "").trim() !== "" ? u!.username : encounter.deskComplaintBy;
  return { text: encounter.deskComplaint, by, at: encounter.deskComplaintAt };
}

/** Db-first: resolves the patient and its merge chain through the patients module, then runs openVisitInTx on its own transaction. */
export async function openVisit(db: Db, actor: Actor, input: OpenVisitInput & { join: "defer" }, now?: Date): Promise<OpenVisitDeferredResult>;
export async function openVisit(db: Db, actor: Actor, input: Omit<OpenVisitInput, "join"> & { join?: "queue" }, now?: Date): Promise<OpenVisitResult>;
export async function openVisit(db: Db, actor: Actor, input: OpenVisitInput, now?: Date): Promise<OpenVisitResult | OpenVisitDeferredResult>;
export async function openVisit(db: Db, actor: Actor, input: OpenVisitInput, now: Date = new Date()): Promise<OpenVisitResult | OpenVisitDeferredResult> {
  if (actor.type !== "user") throw new OpdError("user_actor_required");
  const canonical = await resolvePatientId(db, input.patientId);
  if (!canonical) throw new OpdError("patient_not_found", `unknown patient ${input.patientId}`);
  const chainIds = [canonical, ...(await listMergedLoserIds(db, canonical))];
  return withTx(db, (tx) => openVisitInTx(tx, actor, { ...input, patientId: canonical, chainIds }, now));
}

/**
 * What kind of visit a NEW visit in `departmentId` would be for this patient chain, now — the
 * department's own follow-up window and referral anchor. `openVisitInTx` classifies with it, and the
 * department move (owner 2026-10-05) previews and re-classifies with the SAME function, so the fee a
 * clerk is shown before moving is the fee the new visit opens with.
 */
export async function visitTypeIn(
  tx: Db | Tx, chainIds: string[], departmentId: string, now: Date, referredNow = false,
): Promise<VisitType> {
  const anchorRows = await tx
    .select({ consultCompletedAt: opdEncounters.consultCompletedAt, followUpDays: opdEncounters.followUpDays })
    .from(opdEncounters)
    .where(and(inArray(opdEncounters.patientId, chainIds), eq(opdEncounters.departmentId, departmentId), eq(opdEncounters.status, "completed")))
    .orderBy(desc(opdEncounters.consultCompletedAt))
    .limit(1);
  const a = anchorRows[0];
  // The referral opening THIS visit is its own anchor, at this moment; otherwise the latest earlier one.
  const referredAt = referredNow ? now : (await referralAnchorFor(tx, chainIds, departmentId))?.referredAt ?? null;
  return classifyVisit(a && a.consultCompletedAt ? { consultCompletedAt: a.consultCompletedAt, followUpDays: a.followUpDays ?? 7 } : null, now, referredAt);
}

/**
 * Tx-first core (also called by appointments.checkIn inside ITS transaction). patientId MUST already be canonical.
 *
 * OVERLOADED on `join` so the DEFERRED branch cannot leak nulls into the shipped callers: the
 * check-in and lab paths never pass `join` and keep the non-null `OpenVisitResult` they always had.
 */
export async function openVisitInTx(tx: Tx, actor: Actor, input: OpenVisitInput & { chainIds: string[]; join: "defer" }, now: Date): Promise<OpenVisitDeferredResult>;
export async function openVisitInTx(tx: Tx, actor: Actor, input: Omit<OpenVisitInput, "join"> & { chainIds: string[]; join?: "queue" }, now: Date): Promise<OpenVisitResult>;
export async function openVisitInTx(tx: Tx, actor: Actor, input: OpenVisitInput & { chainIds: string[] }, now: Date): Promise<OpenVisitResult | OpenVisitDeferredResult>;
export async function openVisitInTx(tx: Tx, actor: Actor, input: OpenVisitInput & { chainIds: string[] }, now: Date): Promise<OpenVisitResult | OpenVisitDeferredResult> {
  if (actor.type !== "user") throw new OpdError("user_actor_required");
  return openVisitCore(tx, actor, input, now, false);
}

/**
 * ═══ A TELE-CALL'S VISIT IS OPENED BY THE SYSTEM, AT ITS SLOT (owner 2026-10-09) ═══
 *
 * *"Doctor will see the patient name in his queue only when the patient have paid."* Nobody walks up
 * to a counter for a tele-call, so no user opens its visit: `tele.ts` calls this for an appointment
 * whose slot has come and whose fee the desk has taken. It is the SAME opening as any other — the
 * same classifier, so the free follow-up window starts exactly as an in-person visit's does; the
 * same visit number; a token in the department's own series — with three differences, all of them
 * about there being no patient in the building:
 *   · no token slip and no A4 sheet are queued (there is nobody to hand them to);
 *   · the queue entry is born `waiting`, not `waiting_vitals` — there is nobody to weigh, so the
 *     bay never holds it — and the visit is moved `registered → waiting` here, by the named system
 *     actor, the arrangement `patient-absent.ts` uses for the guardian's visit;
 *   · `consult_mode` is 'tele', which is what every later read keys on.
 */
export const TELE_OPEN_ACTOR: Actor = { type: "system", id: "opd-tele-open" };
export async function openTeleVisitInTx(
  tx: Tx,
  input: { patientId: string; departmentId: string; doctorId: string; appointment: { id: string; slotStart: Date }; chainIds: string[] },
  now: Date,
): Promise<OpenVisitResult> {
  const opened = await openVisitCore(tx, TELE_OPEN_ACTOR, input, now, true) as OpenVisitResult;
  const encounter = await moveEncounter(tx, TELE_OPEN_ACTOR, opened.encounter, "waiting", {}, now);
  return { ...opened, encounter };
}

async function openVisitCore(
  tx: Tx, actor: Actor, input: OpenVisitInput & { chainIds: string[] }, now: Date, tele: boolean,
): Promise<OpenVisitResult | OpenVisitDeferredResult> {
  await loadOpdConfig(tx); // opd_not_configured before any write
  const doctor = (await tx.select().from(opdDoctors).where(eq(opdDoctors.id, input.doctorId)))[0];
  if (!doctor) throw new OpdError("unknown_doctor");
  if (!doctor.active) throw new OpdError("doctor_inactive");
  const dept = (await tx.select().from(opdDepartments).where(eq(opdDepartments.id, input.departmentId)))[0];
  if (!dept) throw new OpdError("unknown_department");
  if (!dept.active) throw new OpdError("department_inactive");
  const serviceDate = istDate(now);
  // #914 — primary or the secondary in force today; the visit then belongs to THIS department.
  if (!await doctorServesDepartment(tx, doctor, dept.id, serviceDate)) throw new OpdError("doctor_department_mismatch");

  let visitType = await visitTypeIn(tx, input.chainIds, dept.id, now, input.referredFromEncounterId !== undefined);
  // MEDICAL CAMPS #1156 — a camp pass frees an in-person consultation that nothing else has freed
  // (`visit-pass.ts`). It makes the visit a `revisit`, the referral precedent, and the visit names it.
  let visitPassId: string | null = null;
  if (visitType !== "revisit" && !tele && (input.encounterType === undefined || input.encounterType === "opd")) {
    const pass = await usablePassForUpdate(tx, input.chainIds, now);
    if (pass !== null) {
      visitType = "revisit";
      visitPassId = pass.id;
    }
  }

  const deskWords = normaliseDeskComplaint(input.deskComplaint);
  const encounterId = newId();
  // The visit number, allocated once per encounter. A same-day re-entry after results does NOT
  // come back through here — it appends an opd_queue_entries row against THIS encounter — so
  // there is exactly one V number per visit, which is what makes it safe to print on a lab form.
  const visitNo = await nextEpisodeNo(tx, "visit", serviceDate);
  const { instanceId } = await startInstance(tx, OPD_VISIT_DEF_KEY, { type: "opd_encounter", id: encounterId, patientId: input.patientId, encounterId });
  const roomId = await roomForDoctorDay(tx, doctor.id, serviceDate);

  const [encounter] = await tx.insert(opdEncounters).values({
    id: encounterId, visitNo, patientId: input.patientId, workflowInstanceId: instanceId, departmentId: dept.id, doctorId: doctor.id,
    appointmentId: input.appointment?.id ?? null, serviceDate, visitType, visitPassId,
    ...(input.encounterType === "lab" ? { type: LAB_VISIT_TYPE }
      : input.encounterType === "imaging" ? { type: IMAGING_VISIT_TYPE } : {}),
    ...(tele ? { consultMode: "tele" } : {}),
    intendedPayer: input.intendedPayer ?? "self", referralSource: input.referralSource ?? null, referrerName: input.referrerName ?? null,
    referredFromEncounterId: input.referredFromEncounterId ?? null,
    // Trimmed, and an empty string is stored as NULL: "" is not a slip, and a blank code reaching
    // the fee quote would be a lookup for a partner that cannot exist.
    attributionCode: (input.attributionCode ?? "").trim() === "" ? null : input.attributionCode!.trim(),
    // Words and author travel together or not at all: a blank complaint must not leave a name
    // standing behind nothing, which would read on the consult as "the desk said: (nothing)".
    ...(deskWords === null
      ? {}
      : { deskComplaint: deskWords, deskComplaintBy: actor.id, deskComplaintAt: now }),
    openedBy: actor.id, openedAt: now, updatedBy: actor.id, updatedAt: now,
  }).returning();
  // MEDICAL CAMPS #1156 — a module whose messages were bringing this patient in stops them, in this transaction.
  await runVisitOpenedHooks(tx, { patientId: input.patientId, chainIds: input.chainIds, encounterId, openedAt: now });

  const env = { actor, patientId: input.patientId, encounterId, correlationId: instanceId };
  const openedPayload = {
    encounterId, patientId: input.patientId, departmentId: dept.id, doctorId: doctor.id, serviceDate,
    visitType, intendedPayer: input.intendedPayer ?? "self",
    kind: input.appointment ? ("appointment" as const) : ("walk_in" as const), appointmentId: input.appointment?.id ?? null,
  };

  // D4 — the deferred branch opens the visit and stops: no session, no token, no queue entry.
  if (input.join === "defer") {
    await appendEvent(tx, visitOpened.make({ ...env, payload: { ...openedPayload, sessionId: null, roomId, tokenNo: null } }));
    return { encounter: encounter!, queueEntry: null, tokenNo: null, sessionId: null, roomId, visitType, doctorScheduledToday: roomId !== null };
  }

  const joined = await joinSessionInTx(tx, { id: encounterId, doctorId: doctor.id, serviceDate, departmentId: dept.id, patientId: input.patientId, visitType }, input.appointment ?? null, actor, tele ? { tele: true, now } : undefined, input.noPaper === true);
  await appendEvent(tx, visitOpened.make({ ...env, payload: {
    ...openedPayload, sessionId: joined.sessionId, roomId: joined.roomId, tokenNo: joined.tokenNo,
  } }));
  await appendEvent(tx, patientCheckedIn.make({ ...env, payload: {
    encounterId, patientId: input.patientId, doctorId: doctor.id, serviceDate,
    sessionId: joined.sessionId, roomId: joined.roomId, tokenNo: joined.tokenNo, kind: "arrival",
  } }));
  // #773 — a replacement for a desk-corrected visit whose vitals were taken carries them (`vitals-carry.ts`).
  const carried = tele ? null : await carryCorrectedVitals(tx, actor, encounterId, now);
  if (carried !== null) {
    const queueEntry = (await tx.select().from(opdQueueEntries).where(eq(opdQueueEntries.id, joined.queueEntry.id)))[0]!;
    return {
      encounter: carried, queueEntry, tokenNo: joined.tokenNo, sessionId: joined.sessionId,
      roomId: joined.roomId, visitType, doctorScheduledToday: roomId !== null,
    };
  }
  return {
    encounter: encounter!, queueEntry: joined.queueEntry, tokenNo: joined.tokenNo, sessionId: joined.sessionId,
    roomId: joined.roomId, visitType, doctorScheduledToday: roomId !== null,
  };
}

/**
 * The ONE place a visit joins its doctor-day: session get-or-create, token allocation, queue-entry
 * insert. Both callers — the immediate open above and `joinQueue` below — run it inside their own
 * transaction.
 *
 * FD-20 — `departmentId` travels because the TOKEN SERIES is the department's while the SESSION is
 * still the doctor's. The queue entry belongs to a doctor-day; the number on the slip belongs to the
 * department-day. Those are two different facts and this function is where they meet.
 */
async function joinSessionInTx(
  tx: Tx,
  /*
    FD-24 CLOSE — `visitType` joins this shape because the TOKEN SLIP's paid stamp now resolves the
    real fee status here rather than asserting a literal, and `encounterFeeStatuses` reads
    `visitType` to decide which fee service applies (a revisit inside its window is `free`). It is a
    field both callers already hold, so carrying it costs nothing and stops the projection being
    handed a half-encounter.
  */
  encounter: { id: string; doctorId: string; serviceDate: string; departmentId: string | null; patientId: string; visitType: VisitType },
  appointment: { id: string; slotStart: Date } | null,
  actor: Actor,
  /** A tele-call: born `waiting` (no bay), and no paper is queued. See `openTeleVisitInTx`. */
  tele?: { tele: true; now: Date },
  /** Spec #1031 — the vitals seat's department move: no slip is queued (`OpenVisitInput.noPaper`). */
  noPaper = false,
): Promise<{ queueEntry: QueueEntryRow; tokenNo: number; sessionId: string; roomId: string | null }> {
  const roomId = await roomForDoctorDay(tx, encounter.doctorId, encounter.serviceDate);
  const session = await getOrCreateSession(tx, encounter.doctorId, encounter.serviceDate, roomId);
  if (encounter.departmentId === null) {
    // Every OPD encounter has one; a null here would silently mint a series of its own.
    throw new OpdError("invalid_transfer", "a visit cannot join a queue without a department");
  }
  const tokenNo = await allocateToken(tx, encounter.departmentId, encounter.serviceDate);
  const [queueEntry] = await tx.insert(opdQueueEntries).values({
    id: newId(), sessionId: session.id, encounterId: encounter.id, tokenNo,
    kind: appointment ? "appointment" : "walk_in", appointmentAt: appointment?.slotStart ?? null,
    ...(tele === undefined ? { status: "waiting_vitals" } : { status: "waiting", eligibleAt: tele.now }),
  }).returning();
  // Nobody is at the counter to be handed a slip or a sheet.
  if (tele !== undefined) return { queueEntry: queueEntry!, tokenNo, sessionId: session.id, roomId: session.roomId };

  /*
    ═══ FD-24 T5 — THE PAPER IS QUEUED HERE, AND HERE IS THE ONLY HONEST PLACE FOR IT ═══

    Owner ruling R2: the A4 prescription prints at the FRONT DESK, **after the token number is
    generated**. This function is the one place a token is generated, so a token existing and its
    slips being queued are the SAME EVENT — not two, with a window between them.

    IT RIDES THIS TRANSACTION, which is why `enqueuePrintJob` takes a `Tx` and not a `Db`. A visit
    that rolls back queues no slip, and a queued slip is queued against a visit that exists. The
    alternative — the screen enqueuing after the call returns — is how a patient ends up holding a
    token for a visit that was never opened, or a visit opens and nothing prints because a browser
    tab was closed in between.

    The dedupe keys are the ENCOUNTER's, so a re-entry or a retried request queues one slip, not two.

    R7 KEEPS THIS SAFE: printing is advisory. These are single INSERTs with `on conflict do nothing`
    — the only way they fail is a database failure that would have failed the visit anyway. Nothing
    here reaches a printer, a network or a renderer; the relay does all of that, later and elsewhere.
  */
  /*
    FD-24 CLOSE — NO `unpaid` PARAM. It used to be the literal `true` here, which was wrong on every
    road where the money was already done: `queueFeeStatusHook` calls into this function EXACTLY
    when the fee is settled, free or credit-extended, so a bill-first patient was handed a slip
    stamped UNPAID and sent to the counter they had just left. Resolving it here would fix that road
    and still be wrong for a REPRINT an hour later.

    The stamp is resolved at RENDER time instead — `renderTokenSlip` reads `encounterFeeStatuses`,
    the one projection of the ledger — because printing is asynchronous by design and the only
    moment the stamp has to be true is the moment paper comes out. The queue row keeps identifiers
    and nothing else, which is what it was for.
  */
  /**
   * OWNER 2026-10-11 — a LABORATORY visit (the lab desk's walk-in, `openLabWalkinInTx`) is not an OPD
   * consultation and gets no OPD paper: no token slip, no A4 prescription sheet. The lab prints its own
   * report. ("the visit created in lab counter is seen as OPD as I can see an OPD slip generated.")
   */
  const [deptRow] = encounter.departmentId === null ? [undefined]
    : await tx.select({ code: opdDepartments.code }).from(opdDepartments).where(eq(opdDepartments.id, encounter.departmentId));
  if (deptRow?.code === LAB_DEPARTMENT_CODE || noPaper) {
    return { queueEntry: queueEntry!, tokenNo, sessionId: session.id, roomId: session.roomId };
  }
  await enqueuePrintJob(tx, {
    document: "opd_token_slip",
    params: { encounterId: encounter.id },
    dedupeKey: `token:${encounter.id}`,
    patientId: encounter.patientId,
    encounterId: encounter.id,
    requestedBy: actor.type === "user" ? actor.id : null,
  });
  await enqueuePrintJob(tx, {
    document: "opd_prescription",
    params: { encounterId: encounter.id },
    dedupeKey: `rx:${encounter.id}`,
    patientId: encounter.patientId,
    encounterId: encounter.id,
    requestedBy: actor.type === "user" ? actor.id : null,
  });

  return { queueEntry: queueEntry!, tokenNo, sessionId: session.id, roomId: session.roomId };
}

export type JoinQueueResult = {
  encounter: EncounterRow; queueEntry: QueueEntryRow; tokenNo: number; sessionId: string; roomId: string | null;
  /** True when a live entry already existed — the call is IDEMPOTENT and returns it unchanged. */
  alreadyJoined: boolean;
};

/**
 * RC-1 T3 / D4 — the second half of a bill-first walk-in: the deferred visit joins its doctor's
 * day. Idempotent per encounter, and race-safe by a lock on the ENCOUNTER row (a row outside the
 * entry's own write path, the `callNext` idiom): two concurrent joins serialize there, the loser
 * re-reads and returns the winner's entry — ONE token, ONE row, whichever interleaving.
 */
export async function joinQueue(db: Db, actor: Actor, encounterId: string, now: Date = new Date()): Promise<JoinQueueResult> {
  if (actor.type !== "user") throw new OpdError("user_actor_required");
  return withTx(db, (tx) => joinQueueInTx(tx, actor, encounterId, now));
}

/**
 * RC-4 CLOSE F1 — THE JOIN, AS A TRANSACTION STEP, so the money can call it where the money lands.
 *
 * The close review found that a deferred visit's "still owes a join" lived ONLY in the seat's
 * component state: a reload, a navigation to open the drawer, an Escape mid-settle, the palette
 * taking another patient, or the money being taken at `/billing` instead of at the seat — each
 * left a PAID patient with no token and no surface in the system able to give them one. The
 * server was ready (this function is idempotent) and had one ephemeral caller.
 *
 * So `queueFeeStatusHook` (`queue.ts`) now joins a deferred visit INSIDE the settling
 * transaction when its fee becomes covered — "the token is BORN PAID" made literal — and the
 * seat's own call afterwards answers `alreadyJoined: true` with the same token. One join path,
 * one set of preconditions, whichever road the money takes.
 */
export async function joinQueueInTx(tx: Tx, actor: Actor, encounterId: string, now: Date): Promise<JoinQueueResult> {
  const rows = await tx.select().from(opdEncounters).where(eq(opdEncounters.id, encounterId)).for("update");
  const encounter = rows[0];
  if (!encounter) throw new OpdError("unknown_encounter", `unknown encounter ${encounterId}`);
  if (encounter.status !== "registered") {
    throw new OpdError("encounter_state_conflict", `a queue join needs a registered visit, not ${encounter.status}`);
  }
  if (encounter.serviceDate !== istDate(now)) {
    throw new OpdError("encounter_state_conflict", `visit ${encounterId} belongs to ${encounter.serviceDate} — a past day's visit cannot join today's queue`);
  }
  if (encounter.doctorId === null) {
    throw new OpdError("unknown_doctor", `visit ${encounterId} has no responsible doctor to queue for`);
  }

  const existing = (await tx
    .select().from(opdQueueEntries)
    .where(and(eq(opdQueueEntries.encounterId, encounterId), inArray(opdQueueEntries.status, [...LIVE_ENTRY_STATUSES])))
    .orderBy(desc(opdQueueEntries.seq)).limit(1))[0];
  if (existing) {
    const session = (await tx.select().from(opdQueueSessions).where(eq(opdQueueSessions.id, existing.sessionId)))[0]!;
    return { encounter, queueEntry: existing, tokenNo: existing.tokenNo, sessionId: session.id, roomId: session.roomId, alreadyJoined: true };
  }

  const joined = await joinSessionInTx(tx, { id: encounter.id, doctorId: encounter.doctorId, serviceDate: encounter.serviceDate, departmentId: encounter.departmentId, patientId: encounter.patientId, visitType: encounter.visitType as VisitType }, null, actor);
  await appendEvent(tx, patientCheckedIn.make({
    actor, patientId: encounter.patientId, encounterId, correlationId: encounter.workflowInstanceId,
    payload: {
      encounterId, patientId: encounter.patientId, doctorId: encounter.doctorId, serviceDate: encounter.serviceDate,
      sessionId: joined.sessionId, roomId: joined.roomId, tokenNo: joined.tokenNo, kind: "arrival",
    },
  }));
  // #773 — a bill-first replacement for a desk-corrected visit gets its carried vitals when its token is born.
  const carried = await carryCorrectedVitals(tx, actor, encounter.id, now);
  if (carried !== null) {
    const queueEntry = (await tx.select().from(opdQueueEntries).where(eq(opdQueueEntries.id, joined.queueEntry.id)))[0]!;
    return { encounter: carried, ...joined, queueEntry, alreadyJoined: false };
  }
  return { encounter, ...joined, alreadyJoined: false };
}

export type ReviewAnchor = {
  /** `consult` — a completed consultation's follow-up window; `referral` — an internal referral into the department (2026-09-24). */
  via: "consult" | "referral" | "camp_pass";
  /** The doctor who saw the patient on `seenOn`: the consulting doctor, or the REFERRING one. */
  doctorName: string | null;
  seenOn: string;
  windowEndsOn: string;
};

/**
 * OWNER RULING 2026-09-24 — the most recent internal referral INTO a department: the visit
 * `referInternally` opened there, and when. Keyed on `referredFromEncounterId`, never on
 * `referralSource`, which is the desk's attribution dropdown. Any status counts: a patient who did
 * not wait on the day of the referral is still inside its window when they come back.
 */
export async function referralAnchorFor(
  db: Db | Tx, chainIds: string[], departmentId: string, atOrBefore?: Date,
): Promise<{ referredAt: Date; referrerName: string | null; doctorId: string | null } | null> {
  const row = (await db
    .select({ openedAt: opdEncounters.openedAt, referrerName: opdEncounters.referrerName, doctorId: opdEncounters.doctorId })
    .from(opdEncounters)
    .where(and(
      inArray(opdEncounters.patientId, chainIds), eq(opdEncounters.departmentId, departmentId), isNotNull(opdEncounters.referredFromEncounterId),
      atOrBefore === undefined ? undefined : lte(opdEncounters.openedAt, atOrBefore),
    ))
    .orderBy(desc(opdEncounters.openedAt))
    .limit(1))[0];
  return row === undefined ? null : { referredAt: row.openedAt, referrerName: row.referrerName, doctorId: row.doctorId };
}

/**
 * RC-1 T5 / D8 — the anchor that made this visit FREE, so the quote can NAME the rule instead of
 * answering a bare `free: true`. Re-derived from the same query `openVisitInTx` classified with;
 * naming only — the free BRANCH itself stays `classifyVisit`'s, and a null here never un-frees
 * anything (an anchor can be absent on a hand-edited row; the quote then says free with no story).
 */
export async function reviewAnchorFor(
  db: Db | Tx,
  encounter: {
    patientId: string; departmentId: string | null; visitType: string;
    openedAt: Date; referredFromEncounterId: string | null; referrerName: string | null;
    visitPassId?: string | null;
  },
): Promise<ReviewAnchor | null> {
  if (encounter.visitType !== "revisit" || encounter.departmentId === null) return null;
  // MEDICAL CAMPS #1156 — the visit a camp pass freed was freed by that pass, whatever else is on file.
  if (encounter.visitPassId != null) {
    const pass = await passAnchorOf(db, encounter.visitPassId);
    if (pass !== null) return { via: "camp_pass", ...pass };
  }
  const referralNamed = (at: Date, doctorName: string | null): ReviewAnchor => ({
    via: "referral", doctorName, seenOn: istDate(at),
    windowEndsOn: istDate(new Date(at.getTime() + REFERRAL_FREE_DAYS * 24 * 3600 * 1000)),
  });
  // The visit a referral opened was freed by that referral, whatever else the patient has on file.
  if (encounter.referredFromEncounterId !== null) return referralNamed(encounter.openedAt, encounter.referrerName);
  const chainIds = [encounter.patientId, ...(await listMergedLoserIds(db, encounter.patientId))];
  const anchor = (await db
    .select({ consultCompletedAt: opdEncounters.consultCompletedAt, followUpDays: opdEncounters.followUpDays, doctorId: opdEncounters.doctorId })
    .from(opdEncounters)
    .where(and(inArray(opdEncounters.patientId, chainIds), eq(opdEncounters.departmentId, encounter.departmentId), eq(opdEncounters.status, "completed")))
    .orderBy(desc(opdEncounters.consultCompletedAt))
    .limit(1))[0];
  const days = anchor?.followUpDays ?? 7;
  const consultCovers = anchor?.consultCompletedAt != null
    && classifyVisit({ consultCompletedAt: anchor.consultCompletedAt, followUpDays: days }, encounter.openedAt) === "revisit";
  if (!consultCovers) {
    // Not the consult's window at the moment the visit opened: then it was an earlier referral's.
    const referral = await referralAnchorFor(db, chainIds, encounter.departmentId, encounter.openedAt);
    if (referral !== null) return referralNamed(referral.referredAt, referral.referrerName);
  }
  if (!anchor?.consultCompletedAt) return null;
  const windowEnd = new Date(anchor.consultCompletedAt.getTime() + days * 24 * 3600 * 1000);
  const doctor = anchor.doctorId === null
    ? undefined
    : (await db.select({ displayName: opdDoctors.displayName }).from(opdDoctors).where(eq(opdDoctors.id, anchor.doctorId)))[0];
  return {
    via: "consult",
    doctorName: doctor?.displayName ?? null,
    seenOn: istDate(anchor.consultCompletedAt),
    windowEndsOn: istDate(windowEnd),
  };
}

/**
 * PLAN 17a T4 / DD15 — **THE LAB WALK-IN IS A `V` VISIT, NOT A FOURTH KIND OF ENCOUNTER.**
 *
 * A patient who arrives at the lab counter with an outside doctor's slip has no OPD encounter, and
 * everything downstream of a lab order needs one: `placeOrder` resolves `encounterNo` through the
 * prefix registry, `issueInvoice` reads the encounter for `intendedPayer`, and every departmental
 * report and every commission attribution keys off it. The alternatives were a nullable encounter
 * on the order (which makes every downstream reader ask "and what if there is none?") or a new
 * episode series (a new letter, which phase 0 §8 freezes). **A `V` visit in a `LAB` department,
 * with the pathologist of record as its responsible doctor, is the shape that needs no new concept
 * at all** — and it is also true: the hospital did see this person today.
 *
 * ═══ IT LIVES IN `opd/` BECAUSE `openVisitInTx` DOES, AND THAT IS SPEC §4 ═══
 *
 * The lab module may not write `opd_encounters`: a module reaches another module only through its
 * `index.ts`. So the OPD module exports the act, the lab calls it, and the visit is opened by the
 * code that owns visits — with `openVisitInTx`'s own guards intact rather than re-implemented.
 *
 * ═══ THE TWO PRECONDITIONS ARE **DATA**, AND THEIR ABSENCE IS NAMED (T4 A9) ═══
 *
 * Plan 17 §9.3 S2 measured what `openVisitInTx` requires: an ACTIVE doctor in an ACTIVE department
 * with `doctor.departmentId === dept.id`. Production has twelve departments and no `LAB` (S5), so
 * on day one this refuses — with `unknown_department`, which says exactly what the runbook must
 * create. The alternative was to pass `department_id: null` (the column is nullable) and let the
 * visit open anyway; that loses the lab from every departmental report and from every
 * `intendedPayer` read, silently, forever. **Creating the department and the pathologist row is
 * §9.9's runbook act.**
 */
export const LAB_DEPARTMENT_CODE = "LAB";
/** OWNER 2026-10-11 — the lab counter's walk-in visit type (see `openLabWalkinInTx`). */
export const LAB_VISIT_TYPE = "lab";

export type OpenLabWalkinInput = {
  patientId: string;
  /** Named by the caller when the lab has more than one pathologist of record. */
  doctorId?: string;
  intendedPayer?: OpenVisitInput["intendedPayer"];
  referralSource?: OpenVisitInput["referralSource"];
  referrerName?: string;
};

/** Tx-first, so the walk-in and the order it exists for are ONE transaction (DD6). */
/**
 * 17d T4 — the states in which a lab visit is OVER and a new walk-in is a genuinely new attendance.
 * `abandoned` is here because a walk-in the patient left without giving a sample must not lock them
 * out of coming back after lunch; `completed` because the tests were reported and this is a second
 * visit in every sense.
 */
const LAB_WALKIN_CLOSED_STATES = ["completed", "abandoned"] as const;

export async function openLabWalkinInTx(
  tx: Tx, actor: Actor, input: OpenLabWalkinInput & { chainIds: string[] }, now: Date,
): Promise<OpenVisitDeferredResult> {
  if (actor.type !== "user") throw new OpdError("user_actor_required");

  const dept = await walkinDepartmentInTx(tx, LAB_DEPARTMENT_CODE, "a lab walk-in is a visit to the laboratory");

  /**
   * ═══ 17d T4 — ONE OPEN LAB WALK-IN PER PATIENT PER DAY, ON THE SERVER (17c §8.9's may-carry) ═══
   *
   * 17c closed the ORDINARY path: the reception seat re-finds by the minted visit, so the clerk who
   * saves twice rides the first visit. What it could not close from the browser is a second CLERK,
   * a reloaded tab, or a retried request — each of which opened a SECOND `V` number for the same
   * person on the same morning. Two visit numbers for one walk-in is two encounters the report,
   * the queue and every departmental count then disagree about, and the patient has been to the
   * laboratory once.
   *
   * ═══ SCOPED TO THE LAB WALK-IN, DELIBERATELY, AND NOT TO `openVisitInTx` ═══
   *
   * A general same-day guard would change every department's behaviour: OPD legitimately opens a
   * second visit the same day (a morning physician and an evening orthopaedic are two consultations
   * with two fees), and 07d's re-entry path exists precisely because one visit can be resumed. The
   * laboratory is the case where a second visit is always a mistake — a walk-in is one draw, and
   * the tests a patient remembers on the way out are an ADD-ON to the order that exists (DD9),
   * never a new visit.
   *
   * The refusal NAMES the open visit so the seat can re-find it instead of guessing, which is what
   * makes this a conflict to resolve rather than a wall.
   */
  /**
   * ═══ 17d CLOSE §9.2 — THE GUARD BELOW IS A READ-THEN-WRITE, AND THIS IS WHAT SERIALISES IT ═══
   *
   * Without this line the check that follows is advisory under concurrency: two clerks registering
   * one patient in the same instant both SELECT nothing, both pass, and both mint a `V` number for
   * one attendance — the exact defect the guard exists to prevent, arriving through the one door it
   * did not cover. `walkin.concurrency.test.ts` opens TWO visits with this line removed.
   *
   * **A lock and not a unique index**, which is what §9.2 first proposed, for two measured reasons.
   * `department_id` is DATA, so no immutable index predicate can name the LAB department, and an
   * index without that predicate would constrain EVERY department — precisely what the note above
   * refuses ("a general same-day guard would change every department's behaviour"). And a
   * unique index on `patient_id` cannot see the MERGE CHAIN, while the guard deliberately can.
   *
   * **Not `SELECT … FOR UPDATE`**, for the reason `kernel/ops/mode.ts` already writes down: a row
   * lock can only serialise callers that can find a row, and here neither racer can find one. This
   * is `lab/desk.ts`'s order-group idiom, inherited rather than invented.
   *
   * The key is the CANONICAL patient — both entry points resolve the chain before calling — so two
   * registrations of one person serialise against each other. It is an `xact` lock, so it is
   * released by commit or rollback and there is nothing to unlock by hand.
   */
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`lab_walkin:${input.patientId}:${dept.id}:${istDate(now)}`}))`);

  const openToday = await tx
    .select({ visitNo: opdEncounters.visitNo, status: opdEncounters.status })
    .from(opdEncounters)
    .where(and(
      inArray(opdEncounters.patientId, input.chainIds),
      eq(opdEncounters.departmentId, dept.id),
      eq(opdEncounters.serviceDate, istDate(now)),
      notInArray(opdEncounters.status, [...LAB_WALKIN_CLOSED_STATES]),
    ))
    .limit(1);
  if (openToday[0]) {
    throw new OpdError(
      "lab_walkin_already_open",
      `this patient already has an open laboratory visit today (${openToday[0].visitNo}) — add the ` +
        "tests to that order rather than opening a second visit for one draw",
      { visitNo: openToday[0].visitNo, status: openToday[0].status },
    );
  }

  /** THE PATHOLOGIST OF RECORD — `doctorOfRecordInTx` below, the one rule both walk-ins use. */
  const doctorId = await doctorOfRecordInTx(tx, dept.id, LAB_DEPARTMENT_CODE, input.doctorId, "pathologist");

  /**
   * OWNER 2026-10-11 — "if the visit in lab was walkin then how came an OPD slip is created? … if the
   * report is handed to the patient then why is this visit still open?" The walk-in is a `lab` visit
   * that joins NO OPD queue: no token, no OPD paper, no place on the pathologist's OPD list, and so
   * nothing that stays "in the queue" after the report has gone home. The `V` number stays: the order,
   * the bill and the report all hang off it.
   */
  return await openVisitInTx(tx, actor, {
    join: "defer",
    encounterType: "lab",
    patientId: input.patientId,
    chainIds: input.chainIds,
    departmentId: dept.id,
    doctorId,
    intendedPayer: input.intendedPayer,
    referralSource: input.referralSource ?? "external_rmp",
    referrerName: input.referrerName,
  }, now);
}

/** A walk-in's department, by its code: absent and inactive are NAMED refusals (T4 A9's reasoning above). */
async function walkinDepartmentInTx(tx: Tx, code: string, what: string): Promise<typeof opdDepartments.$inferSelect> {
  const dept = (await tx.select().from(opdDepartments).where(eq(opdDepartments.code, code)))[0];
  if (!dept) {
    throw new OpdError(
      "unknown_department",
      `no opd_departments row with code "${code}" — ${what}, and this hospital has not declared one`,
    );
  }
  if (!dept.active) throw new OpdError("department_inactive", `department ${code} is inactive`);
  return dept;
}

/**
 * THE DOCTOR OF RECORD ON A WALK-IN — the pathologist for the lab's, the radiologist for imaging's (#1079).
 * Named by the caller, or the sole ACTIVE doctor in the department.
 *
 * **Ambiguity refuses rather than picks.** `ordering_clinician_id` is the doctor answerable for the
 * test in a medico-legal chain; choosing one of two pathologists (or radiologists) by row order would
 * put a name on a report by accident. A department with two of them names one at the counter.
 *
 * ONE definition for both walk-ins: a rule added to one copy of it would be a hole in the other.
 */
async function doctorOfRecordInTx(
  tx: Tx, departmentId: string, code: string, named: string | undefined, role: "pathologist" | "radiologist",
): Promise<string> {
  const doctors = await tx
    .select()
    .from(opdDoctors)
    .where(and(eq(opdDoctors.departmentId, departmentId), eq(opdDoctors.active, true)))
    .orderBy(asc(opdDoctors.id));
  if (named !== undefined) {
    const found = doctors.find((d) => d.id === named);
    if (found) return found.id;
    const anywhere = (await tx.select().from(opdDoctors).where(eq(opdDoctors.id, named)))[0];
    if (!anywhere) throw new OpdError("unknown_doctor", `unknown doctor ${named}`);
    if (!anywhere.active) throw new OpdError("doctor_inactive", `doctor ${named} is inactive`);
    throw new OpdError("doctor_department_mismatch", `doctor ${named} is not in ${code}`);
  }
  if (doctors.length === 0) {
    throw new OpdError(
      "unknown_doctor",
      `no active doctor in department ${code} — the ${role} of record is the ` +
        "responsible clinician on a walk-in (DD15), and this hospital has named none",
    );
  }
  if (doctors.length > 1) {
    throw new OpdError(
      "unknown_doctor",
      `department ${code} has ${doctors.length} active doctors — name the ` +
        `${role} of record for this walk-in rather than letting the counter choose one`,
    );
  }
  return doctors[0]!.id;
}

/**
 * ═══ #1079 (IM2b) — THE IMAGING WALK-IN: AN OUTSIDE REFERRAL'S VISIT TO RADIOLOGY ═══
 *
 * Spec docs/specs/1079-imaging-walk-in-visit.md. A patient with no visit today brings an outside
 * doctor's slip to the imaging desk. An imaging order needs a `V…` (or `D…`) encounter and a doctor
 * here who stays answerable, so — the lab walk-in's reasoning, above — the desk opens a `V` visit in
 * the `RAD` department under the RADIOLOGIST of record (`doctorOfRecordInTx`, the lab's own rule), and
 * places the order on it in the caller's one transaction (`radiology/desk.ts` `placeWalkInOrder`).
 *
 * What it shares with the lab walk-in, deliberately: the deferred open (no session, no token, no OPD
 * queue entry, no OPD paper), the visit type that keeps it off every OPD reader (`type = 'imaging'`:
 * `listVisits` by default, the OPD reports, flow, pace, range and recording counts, the cashier's
 * worklist and the fee hook all read `type = 'opd'`), `external_rmp` as the referral source, and the
 * advisory lock that serialises two clerks on one patient.
 *
 * What differs, and why:
 *   · **A second walk-in the same day REUSES the open visit (D2)** rather than refusing as the lab
 *     does. The lab's second visit is "always a mistake — a walk-in is one draw"; a second outside slip
 *     for imaging the same day (an X-ray after the ultrasound) is a second ORDER on the one attendance,
 *     and refusing would send the clerk looking for a visit number to type.
 *   · The reuse reads `type = 'imaging'` as well as the department, so a consultation a radiologist
 *     holds in the RAD department (an interventional clinic) is never mistaken for the walk-in.
 *
 * No consult fee, ever (decision 0003 ruling 2): nothing here quotes one, and the visit is outside
 * every fee reader scoped to `type = 'opd'`. Standing the department up is a runbook step
 * (`docs/runbooks/radiology-go-live.md`): until the `RAD` row and its radiologist exist this refuses
 * `unknown_department` / `unknown_doctor`, which say exactly what to create.
 */
export const RAD_DEPARTMENT_CODE = "RAD";
/** #1079 — the imaging desk's walk-in visit type (see `openImagingWalkinInTx`). */
export const IMAGING_VISIT_TYPE = "imaging";

export type OpenImagingWalkinInput = {
  patientId: string;
  /** Named by the caller when radiology has more than one radiologist of record. Ignored on reuse. */
  doctorId?: string;
  intendedPayer?: OpenVisitInput["intendedPayer"];
  /** The slip's doctor, recorded on the visit as the lab walk-in records it. Ignored on reuse. */
  referrerName?: string;
};
export type OpenImagingWalkinResult = {
  encounter: EncounterRow;
  /** False when the patient's open imaging walk-in of today was reused (D2). */
  opened: boolean;
};

/** The states in which an imaging walk-in is OVER, so a new one is a new attendance (the lab's pair). */
const IMAGING_WALKIN_CLOSED_STATES = ["completed", "abandoned"] as const;

/** Tx-first, so the walk-in and the order it exists for are ONE transaction. `patientId` MUST be canonical. */
export async function openImagingWalkinInTx(
  tx: Tx, actor: Actor, input: OpenImagingWalkinInput & { chainIds: string[] }, now: Date,
): Promise<OpenImagingWalkinResult> {
  if (actor.type !== "user") throw new OpdError("user_actor_required");
  const dept = await walkinDepartmentInTx(tx, RAD_DEPARTMENT_CODE, "an imaging walk-in is a visit to radiology");

  /** The lab's lock, on its own key: the read below and the open after it are one decision. */
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`imaging_walkin:${input.patientId}:${dept.id}:${istDate(now)}`}))`);

  const [open] = await tx
    .select()
    .from(opdEncounters)
    .where(and(
      inArray(opdEncounters.patientId, input.chainIds),
      eq(opdEncounters.departmentId, dept.id),
      eq(opdEncounters.type, IMAGING_VISIT_TYPE),
      eq(opdEncounters.serviceDate, istDate(now)),
      notInArray(opdEncounters.status, [...IMAGING_WALKIN_CLOSED_STATES]),
    ))
    .orderBy(asc(opdEncounters.openedAt))
    .limit(1);
  if (open) return { encounter: open, opened: false };

  const doctorId = await doctorOfRecordInTx(tx, dept.id, RAD_DEPARTMENT_CODE, input.doctorId, "radiologist");
  const visit = await openVisitInTx(tx, actor, {
    join: "defer",
    encounterType: "imaging",
    patientId: input.patientId,
    chainIds: input.chainIds,
    departmentId: dept.id,
    doctorId,
    intendedPayer: input.intendedPayer,
    referralSource: "external_rmp",
    referrerName: input.referrerName,
  }, now);
  return { encounter: visit.encounter, opened: true };
}

/**
 * ═══ 2026-09-30 — THE PHARMACY VISIT: A NO-FEE ATTENDANCE THE PHARMACY DESK OPENS ITSELF (OWNER) ═══
 *
 * Owner, at the live counter: *"the pharmacy counter [should] open a no-fee visit itself for a patient
 * who has no hospital visit that day."* A paper prescription becomes a real `opd_prescriptions` row, and
 * that row (and the dispense, and the medication order's `V` number) needs an encounter by FK — the
 * lab walk-in's reasoning (`openLabWalkinInTx` above): a `V` visit is the shape that needs no new
 * concept. What differs from the lab walk-in, each deliberately:
 *
 *   - `type = 'pharmacy'`, not `'opd'`. The column has existed since 0001 with only `'opd'` written;
 *     the cashier's collection worklist already reads `type = 'opd'`, and so now do `listVisits` (by
 *     default), the OPD reports and the range counts — so this visit is never an OPD consultation on
 *     any doctor's list, any OPD report, or the day's charge-orphan scan;
 *   - NO doctor and NO department. There is no consultation: the prescriber (hospital or outside) is
 *     on the prescription row. With `doctor_id` null the visit can join no queue (`joinQueueInTx`
 *     refuses a visit with no responsible doctor, and the fee hook returns for a non-OPD visit), gets
 *     no token, and no doctor-keyed read can find it;
 *   - NO fee. Nothing quotes it: every fee reader above is scoped to `type = 'opd'`.
 *
 * The workflow instance is still started (`workflow_instance_id` is NOT NULL and every visit read
 * joins it); the visit stays `registered` — the pharmacy has nothing to move it through.
 * `serviceDate` is the date on the paper, which is how the paper door has always found its visit.
 */
export const PHARMACY_VISIT_TYPE = "pharmacy";

export async function openPharmacyVisitInTx(
  tx: Tx, actor: Actor, input: { patientId: string; serviceDate: string }, now: Date,
): Promise<EncounterRow> {
  if (actor.type !== "user") throw new OpdError("user_actor_required");
  const encounterId = newId();
  const visitNo = await nextEpisodeNo(tx, "visit", input.serviceDate);
  const { instanceId } = await startInstance(tx, OPD_VISIT_DEF_KEY, { type: "opd_encounter", id: encounterId, patientId: input.patientId, encounterId });
  const [encounter] = await tx.insert(opdEncounters).values({
    id: encounterId, visitNo, patientId: input.patientId, type: PHARMACY_VISIT_TYPE, workflowInstanceId: instanceId,
    departmentId: null, doctorId: null, serviceDate: input.serviceDate, visitType: "new", intendedPayer: "self",
    openedBy: actor.id, openedAt: now, updatedBy: actor.id, updatedAt: now,
  }).returning();
  return encounter!;
}

/** Db-first: resolves the merge chain, then runs the walk-in on its own transaction. */
export async function openLabWalkin(
  db: Db, actor: Actor, input: OpenLabWalkinInput, now: Date = new Date(),
): Promise<OpenVisitDeferredResult> {
  if (actor.type !== "user") throw new OpdError("user_actor_required");
  const canonical = await resolvePatientId(db, input.patientId);
  if (!canonical) throw new OpdError("patient_not_found", `unknown patient ${input.patientId}`);
  const chainIds = [canonical, ...(await listMergedLoserIds(db, canonical))];
  return withTx(db, (tx) => openLabWalkinInTx(tx, actor, { ...input, patientId: canonical, chainIds }, now));
}

/** THE only writer of opd_encounters.status: engine transition first (single-winner), then the mirror. */
export async function moveEncounter(
  tx: Tx, actor: Actor, encounter: EncounterRow, to: OpdVisitState,
  patch: Partial<Pick<EncounterRow, "consultStartedAt" | "consultCompletedAt" | "abandonedAt" | "abandonReason" | "followUpDays" | "followUpExtended"
    | "chiefComplaint" | "diagnosis" | "icd10Code" | "advice" | "admissionAdvised" | "referralTo" | "referralNote"
    | "layoutDefaultId" | "layoutOverlayId">> = {},
  now: Date = new Date(),
): Promise<EncounterRow> {
  try {
    await transition(tx, encounter.workflowInstanceId, to, actor);
  } catch (e) {
    if (e instanceof WorkflowError && (e.code === "stale_transition" || e.code === "instance_not_active" || e.code === "unknown_transition")) {
      throw new OpdError("encounter_state_conflict", `${encounter.status}→${to}: ${e.code}`);
    }
    throw e; // role_denied, unknown_instance, no_active_definition stay WorkflowErrors (403 / 409 at the edge)
  }
  const rows = await tx
    .update(opdEncounters)
    .set({ status: to, updatedBy: actor.id, updatedAt: now, ...patch })
    .where(and(eq(opdEncounters.id, encounter.id), eq(opdEncounters.status, encounter.status)))
    .returning();
  if (rows.length === 0) throw new OpdError("encounter_state_conflict", "mirror desync"); // unreachable while the invariant holds — a loud belt
  return rows[0]!;
}

/**
 * A well-formed visit NUMBER — `V` + `YYMMDD` + the four-digit daily serial. Built from the episode
 * constants rather than written out, so a change to either cannot leave this pattern behind.
 */
const VISIT_NO_RE = new RegExp(`^${EPISODE_SERIES.visit}\\d{${6 + EPISODE_SERIAL_DIGITS}}$`);

/** The encounter behind a visit NUMBER (`V2608290001`), which is not its row id. */
export async function getEncounterByVisitNo(db: Db | Tx, visitNo: string): Promise<EncounterRow | null> {
  const rows = await db.select().from(opdEncounters).where(eq(opdEncounters.visitNo, visitNo));
  return rows[0] ?? null;
}

/**
 * ONE ENCOUNTER, BY ROW ID **OR** BY VISIT NUMBER — and the second half is a defect repair.
 *
 * ═══ WHAT WAS BROKEN, PROVED BY EXECUTION BEFORE IT WAS FIXED ═══
 *
 * `opd.module.ts` registers this module's encounter resolver under the prefix
 * `EPISODE_SERIES.visit` (`"V"`), so `resolveEncounterByPrefix` hands it a visit NUMBER — and the
 * resolver called `getEncounter`, which read `opd_encounters.id`. **That column is a `newId()`
 * ULID; the visit number lives in `visit_no`.** So the resolver returned
 * `{matched: true, resolved: null}` for every real visit, and `placeOrder` refused
 * `unknown_encounter` for a lab order placed on a genuine OPD encounter — 17a T4's `deskOrder`
 * passes a caller-supplied `encounterNo` straight through. `modules/ot`'s resolver, one file over,
 * reads `daycare_encounters.encounter_no` and is correct; this was a divergence between two
 * implementations of one seam, not a design.
 *
 * Nothing caught it because every suite that reaches this seam registers its OWN fake `V` resolver
 * — phase 0's four order suites, `duplicates.test.ts`, and 17a's `test/helpers/lab.ts`. The fixture
 * supplied the answer the code got wrong. `encounter-resolver.test.ts` registers the REAL
 * registration against a REAL visit, which is the one arrangement that can see it, and it was
 * written RED first: `expect(received).not.toBeNull() / Received: null`.
 *
 * ═══ WHY THE FIX IS HERE AND NOT IN THE RESOLVER, WHICH IS WHERE IT BELONGS ═══
 *
 * The one-line repair is in `opd.module.ts`'s resolver body. **17a §8 freezes `modules/opd/*`
 * except `encounters.ts` and `index.ts`**, and a frozen path is not something to edit quietly. So
 * the repair lands in the reader the resolver already calls, which this phase does own, and the
 * deviation is disclosed rather than taken: **a later phase that owns `opd.module.ts` should move
 * the discrimination into the resolver and narrow this reader back to its row id.**
 *
 * ═══ THE DISCRIMINATION IS BY SHAPE, AND THAT IS WHAT KEEPS IT SAFE ═══
 *
 * A ULID can never match `VISIT_NO_RE`, so every existing caller — all of which pass a row id
 * (`invoice.encounterId`, `entry.encounterId`, the OPD controllers) — takes exactly the path it
 * took before. Billing's own fallback is unaffected for the same reason: a bare row id matches no
 * registered prefix, falls through, and is read by id here as it always was.
 */
export async function getEncounter(db: Db | Tx, id: string): Promise<EncounterRow | null> {
  if (VISIT_NO_RE.test(id)) return await getEncounterByVisitNo(db, id);
  const rows = await db.select().from(opdEncounters).where(eq(opdEncounters.id, id));
  return rows[0] ?? null;
}

/**
 * The encounter's newest queue entry (seq, never id — ledger §3.26) plus its session, for the
 * doctor-day event fields. RC-1 CLOSE C1: `null` when the encounter has NO entry at all — a
 * deferred (bill-first) visit that never joined. The old non-null assertion made abandoning a
 * walked-away deferred patient a 500, which made the visit unclosable.
 */
async function newestEntryWhere(
  tx: Tx, encounterId: string,
): Promise<{ entry: QueueEntryRow; sessionRoomId: string | null } | null> {
  const entries = await tx
    .select().from(opdQueueEntries).where(eq(opdQueueEntries.encounterId, encounterId))
    .orderBy(desc(opdQueueEntries.seq)).limit(1);
  const entry = entries[0];
  if (!entry) return null;
  const sessions = await tx.select().from(opdQueueSessions).where(eq(opdQueueSessions.id, entry.sessionId));
  return { entry, sessionRoomId: sessions[0]!.roomId };
}

/** §11.1 walk-away. One transaction: the mirror move, the queue entry cancelled, one visit.abandoned. */
/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-18 — CORRECT A MISREAD VISIT TYPE. The owner's chosen override: the premise, not the price.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * `classifyVisit` is right about the data it has and can be wrong about the world: it needs the
 * previous consultation to be `completed` with a `consultCompletedAt`, so a doctor who never closed
 * one leaves no anchor, the visit reads `new`, and a patient plainly on a revisit is charged. The
 * fee is then correct arithmetic on a wrong premise, which is why this corrects the premise.
 *
 * ═══ WHAT THIS DOES AND DOES NOT REACH ═══
 *
 * `feeServiceFor` reads `encounter.visitType` live, so a corrected encounter re-quotes on its own —
 * a revisit reaches the free branch with no discount, no category and nothing to explain away in
 * the discount reporting.
 *
 * IT DOES NOT REWRITE AN ISSUED INVOICE, and it must not: an invoice is immutable and its lines are
 * money that has been quoted or taken. Correcting the type afterwards changes what the NEXT quote
 * says and leaves the issued bill exactly as it was — which is why the desk refuses to offer this
 * once a bill exists, rather than letting a clerk believe they have fixed one. Unwinding money is a
 * credit note, and it has its own permission and its own audit.
 *
 * NO APPROVAL GATE, BY OWNER RULING (2026-09-04): *"cashier alone, fully audited"*. With one
 * supervisor in the building, gating this would strand the patient at the counter — the exact dead
 * end FD-11's drawer re-count had to undo. The event below is the control: who, from what, to what,
 * and a mandatory why.
 */
export async function reclassifyVisit(
  db: Db,
  actor: Actor,
  encounterId: string,
  input: { visitType: VisitType; reason: string },
  now: Date = new Date(),
): Promise<{ encounter: EncounterRow }> {
  const reason = input.reason.trim();
  if (reason === "") throw new OpdError("reason_required", "a corrected visit type records why");
  const current = await getEncounter(db, encounterId);
  if (!current) throw new OpdError("unknown_encounter", `unknown encounter ${encounterId}`);
  if (current.status === "abandoned") {
    throw new OpdError("encounter_state_conflict", "an abandoned visit is not re-classified");
  }
  if (current.visitType === input.visitType) {
    // Not an error and not a write: the clerk asked for the state it is already in.
    return { encounter: current };
  }

  return withTx(db, async (tx) => {
    const updated = await tx
      .update(opdEncounters)
      .set({ visitType: input.visitType, updatedBy: actor.id, updatedAt: now })
      .where(and(eq(opdEncounters.id, encounterId), eq(opdEncounters.visitType, current.visitType)))
      .returning();
    if (updated.length === 0) {
      // Somebody else re-classified it between the read and the write.
      throw new OpdError("encounter_state_conflict", "the visit type moved while you were correcting it");
    }
    const encounter = updated[0]!;
    await appendEvent(tx, visitReclassified.make({
      actor,
      patientId: encounter.patientId,
      encounterId,
      correlationId: encounter.workflowInstanceId,
      payload: {
        encounterId,
        patientId: encounter.patientId,
        departmentId: encounter.departmentId,
        doctorId: encounter.doctorId,
        serviceDate: encounter.serviceDate,
        from: current.visitType as VisitType,
        to: input.visitType,
        reason,
      },
    }));
    return { encounter };
  });
}

export async function abandonVisit(db: Db, actor: Actor, encounterId: string, reason: string, now: Date = new Date()): Promise<{ encounter: EncounterRow }> {
  if (reason.trim() === "") throw new OpdError("reason_required", "an abandoned visit records why");
  const current = await getEncounter(db, encounterId);
  if (!current) throw new OpdError("unknown_encounter", `unknown encounter ${encounterId}`);
  if (!ABANDONABLE.includes(current.status)) throw new OpdError("encounter_state_conflict", `cannot abandon from ${current.status}`);
  return withTx(db, async (tx) => {
    const encounter = await moveEncounter(tx, actor, current, "abandoned", { abandonedAt: now, abandonReason: reason }, now);
    await tx
      .update(opdQueueEntries)
      .set({ status: "cancelled" })
      .where(and(eq(opdQueueEntries.encounterId, encounterId), inArray(opdQueueEntries.status, [...LIVE_ENTRY_STATUSES])))
      .returning({ id: opdQueueEntries.id });
    /*
      TELE-CALL (fix round 2026-10-09) — a tele visit left before the doctor spoke to the patient has
      consumed nothing: no bill was raised. Its appointment goes back to the desk's re-booking list
      with the payment still stamped on it, so the money is never stranded on a `checked_in` row
      nobody can move or cancel.
    */
    if (encounter.consultMode === "tele" && encounter.teleOutcome !== "spoke" && encounter.appointmentId !== null) {
      await tx.update(opdAppointments)
        .set({ status: "needs_rebooking", updatedBy: actor.id, updatedAt: now })
        .where(and(eq(opdAppointments.id, encounter.appointmentId), eq(opdAppointments.status, "checked_in")));
    }
    // C1: a deferred visit has no entry — the abandon still happens; the event carries nulls,
    // exactly as visit.opened does for the same state.
    const located = await newestEntryWhere(tx, encounterId);
    await appendEvent(tx, visitAbandoned.make({
      actor, patientId: encounter.patientId, encounterId, correlationId: encounter.workflowInstanceId,
      payload: {
        encounterId, patientId: encounter.patientId, doctorId: encounter.doctorId, serviceDate: encounter.serviceDate,
        sessionId: located?.entry.sessionId ?? null, roomId: located?.sessionRoomId ?? null,
        tokenNo: located?.entry.tokenNo ?? null,
        fromState: current.status, reason,
      },
    }));
    return { encounter };
  });
}

/** Same-day return with results: the SAME encounter and the SAME token, a new queue entry in the re-entry class. */
export async function reEnterVisit(db: Db, actor: Actor, encounterId: string, now: Date = new Date()): Promise<{ encounter: EncounterRow; queueEntry: QueueEntryRow }> {
  const current = await getEncounter(db, encounterId);
  if (!current) throw new OpdError("unknown_encounter", `unknown encounter ${encounterId}`);
  if (current.status !== "awaiting_results") throw new OpdError("encounter_state_conflict", `re-entry needs awaiting_results, not ${current.status}`);
  if (istDate(now) !== current.serviceDate) throw new OpdError("encounter_state_conflict", "re-entry is same-IST-day only");
  return withTx(db, async (tx) => {
    const encounter = await moveEncounter(tx, actor, current, "waiting", {}, now);
    const previous = await tx
      .select().from(opdQueueEntries).where(eq(opdQueueEntries.encounterId, encounterId))
      .orderBy(desc(opdQueueEntries.seq)).limit(1);
    const prev = previous[0]!;
    await tx
      .update(opdQueueEntries)
      .set({ status: "done", doneAt: now })
      .where(and(eq(opdQueueEntries.id, prev.id), inArray(opdQueueEntries.status, [...LIVE_ENTRY_STATUSES, "in_consult"])));
    const [queueEntry] = await tx.insert(opdQueueEntries).values({
      id: newId(), sessionId: prev.sessionId, encounterId, tokenNo: prev.tokenNo, kind: prev.kind,
      appointmentAt: null, status: "waiting", danger: encounter.dangerFlagged, reEntry: true, eligibleAt: now,
    }).returning();
    const sessions = await tx.select().from(opdQueueSessions).where(eq(opdQueueSessions.id, prev.sessionId));
    await appendEvent(tx, patientCheckedIn.make({
      actor, patientId: encounter.patientId, encounterId, correlationId: encounter.workflowInstanceId,
      payload: {
        encounterId, patientId: encounter.patientId, doctorId: encounter.doctorId, serviceDate: encounter.serviceDate,
        sessionId: prev.sessionId, roomId: sessions[0]!.roomId, tokenNo: prev.tokenNo, kind: "re_entry",
      },
    }));
    return { encounter, queueEntry: queueEntry! };
  });
}

/**
 * E2 coverage: a supervisor moves a doctor's live queue to another doctor OF THE SAME DEPARTMENT. New tokens in the
 * target session, original eligibility preserved (the patient does not lose their place), consent recorded.
 */
export async function transferQueue(
  db: Db,
  actor: Actor,
  input: { fromDoctorId: string; toDoctorId: string; serviceDate: string; entryIds?: string[]; consented: boolean; reason: string },
  now: Date = new Date(),
): Promise<{ transferred: number; toSessionId: string }> {
  if (input.consented !== true) throw new OpdError("invalid_transfer", "a queue transfer needs the patient's consent (E2)");
  if (input.reason.trim() === "") throw new OpdError("invalid_transfer", "a queue transfer records why");
  if (input.fromDoctorId === input.toDoctorId) throw new OpdError("invalid_transfer", "source and target doctor are the same");
  return withTx(db, async (tx) => {
    const from = (await tx.select().from(opdDoctors).where(eq(opdDoctors.id, input.fromDoctorId)))[0];
    const to = (await tx.select().from(opdDoctors).where(eq(opdDoctors.id, input.toDoctorId)))[0];
    if (!from || !to) throw new OpdError("invalid_transfer", "unknown doctor");
    if (!from.active || !to.active) throw new OpdError("invalid_transfer", "both doctors must be active");
    if (from.departmentId !== to.departmentId) throw new OpdError("invalid_transfer", "a transfer stays inside the department");

    const toRoomId = await roomForDoctorDay(tx, to.id, input.serviceDate);
    const toSession = await getOrCreateSession(tx, to.id, input.serviceDate, toRoomId);
    const fromSessions = await tx
      .select().from(opdQueueSessions)
      .where(and(eq(opdQueueSessions.doctorId, from.id), eq(opdQueueSessions.serviceDate, input.serviceDate)));
    const fromSession = fromSessions[0];
    if (!fromSession) return { transferred: 0, toSessionId: toSession.id };

    const all = await tx
      .select().from(opdQueueEntries)
      .where(and(eq(opdQueueEntries.sessionId, fromSession.id), inArray(opdQueueEntries.status, [...LIVE_ENTRY_STATUSES])))
      .orderBy(asc(opdQueueEntries.seq));
    const live = input.entryIds === undefined ? all : all.filter((e) => input.entryIds!.includes(e.id));

    let transferred = 0;
    for (const entry of live) {
      const claimed = await tx
        .update(opdQueueEntries)
        .set({ status: "transferred" })
        .where(and(eq(opdQueueEntries.id, entry.id), eq(opdQueueEntries.status, entry.status)))
        .returning({ id: opdQueueEntries.id });
      if (claimed.length === 0) continue; // moved concurrently — skip, never overwrite
      const encounter = (await tx.select().from(opdEncounters).where(eq(opdEncounters.id, entry.encounterId)))[0]!;
      /*
        FD-20 — THE TOKEN SURVIVES THE TRANSFER, and that is the department series paying for
        itself. A transfer is same-department by the guard above, so the number on the patient's
        slip is still valid: moving them from one doctor to another inside Medicine used to mint a
        SECOND number and leave them holding a stale one. Now they keep "MED-4" and simply wait in
        front of a different door.
      */
      const tokenNo = entry.tokenNo;
      await tx.insert(opdQueueEntries).values({
        id: newId(), sessionId: toSession.id, encounterId: entry.encounterId, tokenNo, kind: entry.kind,
        appointmentAt: entry.appointmentAt, status: entry.status === "called" ? "waiting" : entry.status,
        danger: entry.danger, reEntry: entry.reEntry, perk: entry.perk, eligibleAt: entry.eligibleAt,
      });
      await tx
        .update(opdEncounters)
        .set({ doctorId: to.id, updatedBy: actor.id, updatedAt: now })
        .where(and(eq(opdEncounters.id, entry.encounterId), eq(opdEncounters.doctorId, from.id)));
      await appendEvent(tx, visitTransferred.make({
        actor, patientId: encounter.patientId, encounterId: encounter.id, correlationId: encounter.workflowInstanceId,
        payload: {
          encounterId: encounter.id, patientId: encounter.patientId, serviceDate: input.serviceDate,
          fromDoctorId: from.id, toDoctorId: to.id, fromSessionId: fromSession.id, toSessionId: toSession.id,
          roomId: toSession.roomId, tokenNo, consented: input.consented, reason: input.reason,
        },
      }));
      transferred++;
    }
    return { transferred, toSessionId: toSession.id };
  });
}

export async function getVisit(
  db: Db,
  actor: Actor,
  encounterId: string,
): Promise<{
  encounter: EncounterRow; queueEntries: QueueEntryRow[]; vitals: VitalsRow[];
  prescriptions: PrescriptionRow[]; diagnoses: VisitDiagnosisOnScreen[];
} | null> {
  // PLAN 07a T1 FOLLOW-UP — this route was the FOURTH instance of the same hole and the first fix
  // missed it. It returns the encounter's diagnosis and ICD-10 code AND the visit's vitals AND its
  // prescriptions; only the patient's NAME was protected, by `getPatientSummaries` aliasing it in
  // the controller. The clinical payload went to any holder of `opd.visits.read`. Same null a
  // missing encounter returns, so sealed and absent stay indistinguishable (07a DD2).
  const encounter = await getEncounter(db, encounterId);
  if (!encounter) return null;
  const visible = await getPatient(db, actor, encounter.patientId);
  if (visible === null) return null;
  await recordPhiAccess(db, {
    actor, patientId: visible.patient.id, surface: "opd.visit", encounterId,
    sealed: visible.patient.isConfidential, reason: visible.breakGlass?.reason ?? null,
  });
  const queueEntries = await db.select().from(opdQueueEntries).where(eq(opdQueueEntries.encounterId, encounterId)).orderBy(asc(opdQueueEntries.seq));
  const vitals = await db.select().from(opdVitals).where(eq(opdVitals.encounterId, encounterId)).orderBy(asc(opdVitals.recordedAt));
  const prescriptions = await db.select().from(opdPrescriptions).where(eq(opdPrescriptions.encounterId, encounterId)).orderBy(asc(opdPrescriptions.version));
  /*
    ═══ THE DIAGNOSES COME BACK CODED, OR REOPENING THE NOTE SILENTLY STRIPS THE CODES ═══

    `encounter.diagnosis` is the de-normalised display string and the codes are not in it. A screen
    that loaded only that string, then saved the note again after the doctor changed one word,
    would send back tags with no codes and the coded rows would be REPLACED by uncoded ones. Both
    ends would be individually correct and the record would lose the coding on an ordinary edit.
    Returning the rows is what closes that seam — and the same holds for the eye (2026-09-25).

    ═══ AND ICD-11 BESIDE EACH CODE — ON THIS READ ONLY, NEVER ON THE ROW ═══

    The consult shows WHO's ICD-11 code next to each coded tag (2026-09-25). It is looked up here,
    at read time, from the latest loaded release of WHO's one-to-one table (`cds/icd11-lookup.ts`),
    and it is null until someone loads one. It is attached to THIS read and not to `visitDiagnoses`:
    the print and the prescription's issue path share that select, and neither has any use for it.
  */
  const diagnoses = await withIcd11(db, await visitDiagnoses(db, encounterId), (d) => d.icd10Code);
  return { encounter, queueEntries, vitals, prescriptions, diagnoses };
}

/** A coded row as the consult screen reads it: the stored row, and WHO's ICD-11 answer beside it (or null). */
export type VisitDiagnosisOnScreen = VisitDiagnosis & { icd11: Icd11Ref | null };

/** One coded diagnosis row as the readers return it. `laterality` is set only on an eye code. */
export type VisitDiagnosis = { text: string; icd10Code: string | null; laterality: Eye | null };

/**
 * The encounter's diagnosis rows in the doctor's order — the ONE select the visit and the print
 * share, so a column added here (the eye, 2026-09-25) reaches both rather than one of them.
 */
export async function visitDiagnoses(db: Db | Tx, encounterId: string): Promise<VisitDiagnosis[]> {
  const rows = await db
    .select({ text: opdEncounterDiagnoses.text, icd10Code: opdEncounterDiagnoses.icd10Code, laterality: opdEncounterDiagnoses.laterality })
    .from(opdEncounterDiagnoses)
    .where(eq(opdEncounterDiagnoses.encounterId, encounterId))
    .orderBy(asc(opdEncounterDiagnoses.seq));
  return rows.map((r) => ({ ...r, laterality: r.laterality as Eye | null }));
}

/**
 * RC-4 CLOSE / pass 2 N2+N3 — WHAT THE COUNTER NEEDS TO KNOW ABOUT A VISIT IN HAND, AND NOTHING
 * THAT IS PHI. The seat polls this while a patient is in hand, so it must not be `getVisit`: that
 * route ships vitals, prescriptions and the diagnosis and writes a `phi_access_log` row per call —
 * four rows a minute per seat, for a screen that reads a token number. And it must not be "does an
 * invoice exist" (`GET /billing/invoices`): an entered-in-error fee invoice or a lab invoice is an
 * invoice and is not the fee covered. The predicate is `encounterFeeStatuses`, the ONE projection
 * the board reads too (D4), so the seat and the board cannot disagree about the money.
 */
export type CounterState = {
  encounterId: string;
  status: string;
  serviceDate: string;
  feeStatus: EncounterFeeStatus | null;
  /** Has the visit EVER had a queue entry? A deferred visit is `false` until the money joins it. */
  everJoined: boolean;
  /** The latest entry's token, whatever its state — the number the clerk reads out. */
  tokenNo: number | null;
  /**
   * FD-28 — the department's CODE, because a token reads by department ("MED-4", "PED-1") on the
   * owner's ruling and `tokenLabel` needs it to spell one. It is resolved HERE rather than by the
   * caller so that the billing counter — whose cashier holds no `opd.masters.read` and therefore
   * cannot list departments — can still print the same label the patient's slip carries.
   */
  departmentCode: string | null;
};

/**
 * PLAN 16c T0a (part 2) — THE TOKEN DOOR, for a department counter that is handed a slip.
 *
 * "T-14" is what a patient says at the pharmacy window, and a token is a number on a QUEUE ENTRY,
 * not on an encounter: the same number recurs every day and can recur within a day across
 * sessions. So the read is scoped to the service date first (the visits of the day) and then to
 * the entry, latest `seq` first, so a re-entered visit answers with its current token. No PHI is
 * read here — the caller resolves the encounter through `getVisit`, which logs.
 */
export async function findVisitByToken(db: Db, filter: { serviceDate: string; tokenNo: number }): Promise<EncounterRow | null> {
  const visits = await listVisits(db, { serviceDate: filter.serviceDate });
  if (visits.length === 0) return null;
  const byId = new Map(visits.map((v) => [v.id, v]));
  const entries = await db.select({ encounterId: opdQueueEntries.encounterId, seq: opdQueueEntries.seq })
    .from(opdQueueEntries)
    .where(and(inArray(opdQueueEntries.encounterId, [...byId.keys()]), eq(opdQueueEntries.tokenNo, filter.tokenNo)))
    .orderBy(desc(opdQueueEntries.seq))
    .limit(1);
  const hit = entries[0];
  return hit === undefined ? null : (byId.get(hit.encounterId) ?? null);
}

/**
 * ═══ FD-32 — THE FRONT DESK OPENS THE DOOR, AND SIGNS FOR IT (OWNER RULING 2026-09-13) ═══
 *
 * Owner: *"in case of emergency or VIP patient, the front desk could enable the patient to bypass
 * the billing with a warning sign/disclaimer/notification on each desk where the patient goes."*
 *
 * THE REASON IS MANDATORY AND IT IS NOT A CHECKBOX. "Emergency" and "VIP" are different facts with
 * different consequences — one is clinical urgency and the other is a commercial courtesy — and a
 * two-value dropdown would let the second hide inside the first. The clerk types what happened, and
 * that sentence is what every downstream desk is shown.
 *
 * IT DOES NOT WAIVE THE FEE. The bill is still owed and still raised; what is waived is the ORDER,
 * which is why this writes nothing to the ledger and `fee_status` keeps saying `unsettled` until
 * the money actually lands. A bypass that silently marked a visit paid would be a hole in the day's
 * collection, not a courtesy.
 *
 * IDEMPOTENT AND NOT RE-ASSIGNABLE: the first clerk's name and reason stand. A second call is a
 * no-op rather than an overwrite, because the audit question is who opened the door FIRST.
 *
 * ═══ AND THE BAY HOLDS THE SAME HANDLE IN AN EMERGENCY (OWNER RULING 2026-09-20) ═══
 *
 * `Db | Tx`, because `recordVitals` calls this INSIDE the save's transaction when the emergency
 * button walks a patient through a shut fee gate: the waiver and the chart land together or not at
 * all. Nothing else changes — same column, same first-writer-wins rule, same sentence carried to
 * every desk — which is the point. A second mechanism for "who let this patient past the counter"
 * would be a second answer to the audit question, and there is only one.
 */
export async function grantFeeBypass(
  db: Db | Tx, actor: Actor, encounterId: string, reason: string, now: Date = new Date(),
): Promise<EncounterRow> {
  if (actor.type !== "user") throw new OpdError("user_actor_required", "a bypass is a person's decision");
  const trimmed = reason.trim();
  if (trimmed.length < 3) {
    throw new OpdError("reason_required", "say why this patient may pass the counter — it is shown at every desk after this one");
  }
  const enc = await getEncounter(db, encounterId);
  if (!enc) throw new OpdError("unknown_encounter", `unknown encounter ${encounterId}`);
  if (enc.feeBypassBy !== null) return enc;
  const updated = await db
    .update(opdEncounters)
    .set({ feeBypassBy: actor.id, feeBypassReason: trimmed, feeBypassAt: now })
    .where(and(eq(opdEncounters.id, enc.id), isNull(opdEncounters.feeBypassBy)))
    .returning();
  return updated[0] ?? enc;
}

export async function counterState(db: Db, encounterId: string): Promise<CounterState | null> {
  const encounter = await getEncounter(db, encounterId);
  if (!encounter) return null;
  /*
    DESK-FIXES D (2026-09-28) — the queue is asked by the RESOLVED row id, never the caller's string.
    `getEncounter` accepts either spelling (row id or visit number, the one on the slip), and the
    cashier types the visit number; asking `opd_queue_entries` with that string matched nothing, so
    /billing said "no token yet" beside a visit holding MED-1.
  */
  const entries = await db.select({ tokenNo: opdQueueEntries.tokenNo, seq: opdQueueEntries.seq })
    .from(opdQueueEntries).where(eq(opdQueueEntries.encounterId, encounter.id)).orderBy(desc(opdQueueEntries.seq)).limit(1);
  const feeStatus = (await encounterFeeStatuses(db, [encounter])).get(encounter.id) ?? null;
  const dept = encounter.departmentId === null ? [] : await db
    .select({ code: opdDepartments.code })
    .from(opdDepartments)
    .where(eq(opdDepartments.id, encounter.departmentId));
  return {
    encounterId: encounter.id, status: encounter.status, serviceDate: encounter.serviceDate, feeStatus,
    everJoined: entries.length > 0, tokenNo: entries[0]?.tokenNo ?? null,
    departmentCode: dept[0]?.code ?? null,
  };
}

export async function listVisits(
  db: Db,
  /**
   * `patientId` added by FD-COPILOT. The desk copilot answers "has this patient been seen today?" —
   * one patient, one day — and without this filter the only way to ask was to fetch the whole day
   * and filter in memory, against a default cap of 200 rows. On a quiet morning that is merely
   * wasteful; on a busy one it silently TRUNCATES, and the copilot would answer "no visit today"
   * about somebody sitting in the waiting room. A filter the database can apply is the difference
   * between a right answer and a plausible one.
   */
  /**
   * `type` added 2026-09-30: the pharmacy desk's no-fee visit (`openPharmacyVisitInTx`) is not an OPD
   * consultation, so by DEFAULT this lists `'opd'` visits only — the front desk's list, the day's
   * charge-orphan scan, the copilot and the token door never see a pharmacy visit. `"any"` is for the
   * pharmacy's own readers, which must find the paper prescription they wrote.
   */
  filter: { status?: OpdVisitState; departmentId?: string; doctorId?: string; serviceDate?: string; patientId?: string; type?: "opd" | "any" },
  limit = 200,
): Promise<EncounterRow[]> {
  const clauses = [
    filter.type === "any" ? undefined : eq(opdEncounters.type, "opd"),
    filter.status === undefined ? undefined : eq(opdEncounters.status, filter.status),
    filter.departmentId === undefined ? undefined : eq(opdEncounters.departmentId, filter.departmentId),
    filter.doctorId === undefined ? undefined : eq(opdEncounters.doctorId, filter.doctorId),
    filter.serviceDate === undefined ? undefined : eq(opdEncounters.serviceDate, filter.serviceDate),
    filter.patientId === undefined ? undefined : eq(opdEncounters.patientId, filter.patientId),
  ].filter((c) => c !== undefined);
  return db.select().from(opdEncounters).where(clauses.length === 0 ? undefined : and(...clauses)).orderBy(asc(opdEncounters.openedAt)).limit(limit);
}

export type TimelineItem = {
  /** CONSULT V2 (owner, 2026-09-23) — the History browser lists each visit by its number, the one printed on the slip. */
  encounterId: string; visitNo: string; serviceDate: string; openedAt: Date; status: string; visitType: string;
  doctorId: string | null; doctorName: string | null; departmentId: string | null; departmentName: string | null;
  diagnosis: string | null; icd10Code: string | null; prescriptionLineCount: number; dangerFlagged: boolean;
  /**
   * DESK-FIXES B (2026-09-28) — the visit an internal referral opened this one FROM, or null. Only
   * `referInternally` sets it (see the column), so a non-null here is the fact "a doctor referred
   * them here", which the desk labels REFERRAL rather than offering a fresh seating.
   */
  referredFromEncounterId: string | null;
};

/**
 * The patient's OPD history, newest first, spanning the merge chain: encounters keep the patient_id they were opened
 * with and a merge never rewrites another module's rows (§6), so the chain is walked at read time.
 */
export async function patientTimeline(db: Db, actor: Actor, patientId: string, limit = 50): Promise<TimelineItem[]> {
  // PLAN 07a T1 — `getPatient`, NOT `resolvePatientId`. The latter is id mapping and says so
  // ("no gate"); using it here left a sealed patient's diagnoses and ICD-10 codes readable to any
  // holder of `opd.visits.read`, which `front_office` holds, while `GET /patients/:id` correctly
  // existence-hid the same person. The refusal below is the SAME `patient_not_found` an absent id
  // produces, so it cannot confirm existence (07a DD2).
  const visible = await getPatient(db, actor, patientId);
  if (!visible) throw new OpdError("patient_not_found", `unknown patient ${patientId}`);
  const canonical = visible.patient.id;
  // PLAN 07a T2 — the read happened; record who saw it. Successful reads only: a refusal produced
  // no PHI, and a row naming a patient the reader was refused would be a leak in the audit log.
  await recordPhiAccess(db, {
    actor, patientId: canonical, surface: "opd.timeline",
    sealed: visible.patient.isConfidential, reason: visible.breakGlass?.reason ?? null,
  });
  const chainIds = [canonical, ...(await listMergedLoserIds(db, canonical))];
  const rows = await db
    .select({ encounter: opdEncounters, doctorName: opdDoctors.displayName, departmentName: opdDepartments.name, departmentCode: opdDepartments.code })
    .from(opdEncounters)
    .leftJoin(opdDoctors, eq(opdEncounters.doctorId, opdDoctors.id))
    .leftJoin(opdDepartments, eq(opdEncounters.departmentId, opdDepartments.id))
    .where(inArray(opdEncounters.patientId, chainIds))
    .orderBy(desc(opdEncounters.openedAt))
    .limit(limit);
  const encounterIds = rows.map((r) => r.encounter.id);
  const rx = encounterIds.length === 0
    ? []
    : await db
      .select({ encounterId: opdPrescriptions.encounterId, lines: opdPrescriptions.lines })
      .from(opdPrescriptions)
      .where(and(inArray(opdPrescriptions.encounterId, encounterIds), eq(opdPrescriptions.status, "active")));
  const lineCounts = new Map(rx.map((r) => [r.encounterId, Array.isArray(r.lines) ? r.lines.length : 0] as const));
  return rows.map((r) => ({
    encounterId: r.encounter.id, visitNo: r.encounter.visitNo, serviceDate: r.encounter.serviceDate, openedAt: r.encounter.openedAt,
    status: r.encounter.status, visitType: r.encounter.visitType,
    doctorId: r.encounter.doctorId, doctorName: r.doctorName,
    departmentId: r.encounter.departmentId, departmentName: r.departmentName,
    /** Owner 2026-10-11 — `LAB` marks the lab desk's walk-in visit, which the front desk must not treat as OPD. */
    departmentCode: r.departmentCode,
    /** `opd`, `lab` (the lab counter's walk-in), `imaging` (the imaging desk's walk-in, #1079) or `pharmacy` — what kind of visit this row is. */
    type: r.encounter.type,
    diagnosis: r.encounter.diagnosis, icd10Code: r.encounter.icd10Code,
    prescriptionLineCount: lineCounts.get(r.encounter.id) ?? 0, dangerFlagged: r.encounter.dangerFlagged,
    referredFromEncounterId: r.encounter.referredFromEncounterId,
  }));
}
