import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { appendEvent } from "../../kernel/events/append";
import { hasPermission } from "../../kernel/auth/permissions";
import { imagingBillDecisions, imagingStudies } from "../../kernel/db/schema/radiology";
import { daycareEncounters } from "../../kernel/db/schema/ot";
import { opdEncounters } from "../../kernel/db/schema/opd";
import { creditNoteLines, enteredInErrorMarks, invoiceLines, invoices } from "../../kernel/db/schema/billing";
import { ipdAdmissions } from "../../kernel/db/schema/ipd";
import { EPISODE_SERIES } from "../../kernel/episodes/series";
import { getEncounter } from "../opd";
import { BillingError, episodeChargeSinkFor, feeOffAt, loadBillingConfig } from "../billing";
import { IPD_PLACED_STATES } from "@hmis/contracts";
import { RadiologyError } from "./errors";
import { imagingBillDecisionRaised, imagingInvoiceCarried } from "./events";
import { AUTOMATION_ACTOR } from "./automation-actor";
import type { ImagingAuthorisation, ImagingBillDecisionKind } from "../../kernel/db/schema/radiology";
import type { Db, Tx } from "../../kernel/db/client";
import type { Actor } from "@hmis/contracts";

/**
 * PLAN 18a T7 / DD12 — **WHY THIS SCAN WAS ALLOWED TO START, AND WHAT THE COUNTER MUST DECIDE
 * AFTERWARDS.**
 *
 * ═══ DD12a — THE FOUR AUTHORISATIONS ARE NOT INTERCHANGEABLE ═══
 *
 * A radiology department that starts a scan has been authorised by exactly one of four facts, and
 * the row records WHICH rather than a boolean, because the four are answerable to different people:
 *
 *   · **`invoice`** — money was actually taken. A line exists.
 *   · **`daycare`** — a `D…` encounter, whose discharge bill composes this scan (Plan 15).
 *   · **`payer_branch`** — a TPA / PMJAY / corporate patient whose pre-authorisation object is
 *     Plan 46's and does not exist yet. The department proceeds and the payer is billed later.
 *   · **`stat`** — D3, and it is the one that matters most: **an emergency never waits on the
 *     cashier**, and the fact that it did not is RECORDED rather than inferred. A month later,
 *     "why was this CT never paid for" has an answer that is not a shrug.
 *
 * A4's mutant treats a NULL payer as authorised, and I1 is what it costs: the study is done, no
 * line exists, nobody is ever billed, and no queue can see it because nothing was raised.
 *
 * ═══ IT IS PURE, AND THE CALLER BRINGS THE ENCOUNTER ═══
 *
 * The rule is four comparisons and no I/O, for `applicability.ts`'s reason: a rule that decides
 * whether a hospital gets paid should be walkable at every boundary without a database, so no
 * branch is left to whichever payer the e2e fixture happened to use.
 */

/** The facts the rule reads from the STUDY. Three fields, so a caller cannot pass a whole row. */
export type AuthorisationStudyFacts = {
  invoiceLineId: string | null;
  priority: string;
  encounterNo: string;
  /**
   * #785 review — the study's order item is charged on an inpatient RUNNING BILL (billing's episode charge sink answers
   * `covers`). Read by `studyOnRunningBill`; it outlives the stay, so a scan ordered in it and done after discharge is
   * still never sent to the cashier.
   */
  onRunningBill?: boolean;
};

/**
 * The facts it reads from the ENCOUNTER. `intendedPayer` is `self | tpa | pmjay | corporate`. `liveAdmission` (E4.2 #734):
 * the encounter is an inpatient admission number whose stay has not ended — read by `encounterPayer`, never inferred.
 */
export type AuthorisationEncounterFacts = { intendedPayer: string; liveAdmission?: boolean };

/**
 * E4.2 (#734) — the inpatient admission number, EXACTLY (`modules/ipd` `IPD_ADMISSION_NO_RE`, written out because
 * radiology cannot import ipd without a cycle), and the stay states in which it is live (ipd `IPD_PLACED_STATES`).
 */
export const INPATIENT_ADMISSION_NO_RE = /^IP\d{2}-\d{6}$/;
const LIVE_ADMISSION_STATES: readonly string[] = IPD_PLACED_STATES;

/** #785 review — is this study's order item on an inpatient running bill? (No sink registered: no.) */
export async function studyOnRunningBill(exec: Db | Tx, study: { encounterNo: string; orderItemId: string }): Promise<boolean> {
  const sink = episodeChargeSinkFor(study.encounterNo);
  return sink === null ? false : sink.covers(exec, study.orderItemId);
}

/**
 * DD12a's rule. Returns `null` when NOTHING authorises the scan — the caller turns that into
 * `payment_required` (402), which is the one refusal a receptionist resolves by taking money.
 *
 * **The order is a precedence and not a preference.** A `D…` encounter with an invoice line is
 * `invoice`, because money actually taken is a stronger fact than a bill that will be composed at
 * discharge; and a `stat` scan on a TPA patient is `payer_branch`, because the payer is who gets
 * billed and the urgency did not change that. `stat` is LAST for exactly that reason: it is the
 * authorisation of last resort, and reading it earlier would hide every other answer behind it.
 */
export function authorisationOf(
  study: AuthorisationStudyFacts,
  encounter: AuthorisationEncounterFacts,
  /** The imaging fee switch was off when the study was ordered (`imagingFreeAt`). */
  imagingFree = false,
): ImagingAuthorisation | null {
  if (study.invoiceLineId !== null) return "invoice";
  if (study.encounterNo.startsWith(EPISODE_SERIES.daycare)) return "daycare";
  // #785 review: the scan is a line of the admission's running bill — live or not, it never waits on the cashier.
  if (study.onRunningBill === true) return "ipd_admission";
  // E4.2 (#734): a LIVE inpatient's scan never waits on the cashier — the IPD bill settles at discharge (#785 bills it).
  if (INPATIENT_ADMISSION_NO_RE.test(study.encounterNo) && encounter.liveAdmission === true) return "ipd_admission";
  if (encounter.intendedPayer !== "self") return "payer_branch";
  if (imagingFree) return "free";
  if (study.priority === "stat") return "stat";
  return null;
}

/**
 * THE IMAGING FEE SWITCH (owner 2026-10-10, decision 0067) — was imaging free when this study was
 * ordered? Read at the ORDER's time, like the consult switch: a patient sent while imaging was free
 * stays free if the office switches charging on while they wait. An unconfigured billing module has
 * no switches, so imaging is charged.
 */
export async function imagingFreeAt(exec: Db | Tx, orderedAt: Date): Promise<boolean> {
  try {
    return feeOffAt((await loadBillingConfig(exec as Db)).chargeRules, "imaging", orderedAt);
  } catch (e) {
    if (e instanceof BillingError) return false;
    throw e;
  }
}

/**
 * Reads the encounter's payer, whichever kind of episode it is.
 *
 * The day-care leg goes to the KERNEL SCHEMA table rather than to an OT export, exactly as T3's
 * `assertEncounterOpen` does and for the reason F12 records: OT exports no reader, the table is
 * `kernel/db/schema/ot.ts` rather than a module internal, and a later phase adding one to
 * `modules/ot/index.ts` should collapse both call sites at once.
 *
 * **An encounter that cannot be found is `self`**, which is the strict direction: an unknown payer
 * must not authorise a scan, and `self` is the only value that can leave `authorisationOf` null.
 */
export async function encounterPayer(exec: Db | Tx, encounterNo: string): Promise<{ intendedPayer: string; liveAdmission?: boolean }> {
  if (INPATIENT_ADMISSION_NO_RE.test(encounterNo)) {
    // The kernel schema table, the day-care leg's pattern below: ipd exports no reader radiology may import (cycle).
    const a = (await (exec as Db).select({ state: ipdAdmissions.state, payerKind: ipdAdmissions.payerKind })
      .from(ipdAdmissions).where(eq(ipdAdmissions.admissionNo, encounterNo)))[0];
    if (a === undefined) return { intendedPayer: "self", liveAdmission: false };
    const payer = a.payerKind === "insurance_cashless" ? "tpa" : a.payerKind === "corporate" ? "corporate"
      : a.payerKind === "pmjay" || a.payerKind === "state_scheme" ? "pmjay" : "self";
    return { intendedPayer: payer, liveAdmission: LIVE_ADMISSION_STATES.includes(a.state) };
  }
  if (encounterNo.startsWith(EPISODE_SERIES.daycare)) {
    const rows = await (exec as Db)
      .select({ payerClass: daycareEncounters.payerClass })
      .from(daycareEncounters)
      .where(eq(daycareEncounters.encounterNo, encounterNo));
    return { intendedPayer: rows[0]?.payerClass ?? "self" };
  }
  const encounter = await getEncounter(exec as Db, encounterNo);
  return { intendedPayer: encounter?.intendedPayer ?? "self" };
}

/**
 * #1076 — `encounterPayer` for many encounters in at most two reads (day-care by number; OPD by visit
 * number, or by row id as `getEncounter` also reads it). An encounter nobody holds answers `self`, as the
 * one-encounter reader does.
 */
export async function encounterPayers(exec: Db | Tx, encounterNos: readonly string[]): Promise<Map<string, string>> {
  const nos = [...new Set(encounterNos)];
  const daycare = nos.filter((n) => n.startsWith(EPISODE_SERIES.daycare));
  const visits = nos.filter((n) => !n.startsWith(EPISODE_SERIES.daycare));
  const found = new Map<string, string>();
  if (daycare.length > 0) {
    const rows = await (exec as Db)
      .select({ no: daycareEncounters.encounterNo, payer: daycareEncounters.payerClass })
      .from(daycareEncounters).where(inArray(daycareEncounters.encounterNo, daycare));
    for (const r of rows) found.set(r.no, r.payer);
  }
  if (visits.length > 0) {
    const rows = await (exec as Db)
      .select({ id: opdEncounters.id, visitNo: opdEncounters.visitNo, payer: opdEncounters.intendedPayer })
      .from(opdEncounters).where(or(inArray(opdEncounters.visitNo, visits), inArray(opdEncounters.id, visits)));
    for (const r of rows) {
      if (visits.includes(r.visitNo)) found.set(r.visitNo, r.payer);
      else if (visits.includes(r.id) && !found.has(r.id)) found.set(r.id, r.payer);
    }
  }
  return new Map(nos.map((n) => [n, found.get(n) ?? "self"] as const));
}

/**
 * DD12a — the counter raised a line and it is attached to the study.
 *
 * **This module composes NO invoice.** It records the LINK, so that `authorisationOf` can answer
 * `invoice` and so 18a-iii's reconciliation has a join. The line itself belongs to billing, and a
 * radiology module that could price a scan would be a second tariff.
 */
/**
 * ═══ F54 (CLOSE REVIEW) — THIS PROVED ONLY THAT A ROW EXISTED ═══
 *
 * The single validation was `SELECT id FROM invoice_lines WHERE id = ?`. It did not check that the
 * line's invoice belongs to this study's PATIENT, that the line is for this study's SERVICE, or
 * that the study is not already linked to a different line — and yet `authorisationOf` reads a
 * non-NULL `invoice_line_id` as *"money was actually taken"* and `recordAcquired` reads it as proof
 * the scan is billed.
 *
 * A receptionist with two bills open — Mr Rao's ₹250 consultation and Mrs Pillai's ₹9,000 CT with
 * contrast — who pasted the wrong line id got: `authorisationOf` answering `invoice`, the CT
 * proceeding, and `acquired_unbilled` SUPPRESSED because the column was not null. Nine thousand
 * rupees never collected, no decision on the counter's queue, and 18a-iii's reconciliation joining
 * to another patient's line. `money.test.ts` had no test of this function at all: its fourteen
 * cases pass a literal `"il_1"` to the pure `authorisationOf`, which is true of a correct linker
 * and a broken one alike.
 *
 * The three checks below are the three facts that make the link MEAN what its readers think it
 * means. What is deliberately NOT checked here is whether the invoice is settled — `authorisationOf`
 * treats an issued line as authorisation by DD12a's own design (the counter took the booking), and
 * `report-signature.ts`'s `invoiceIsSettled` owns the settlement question for delivery.
 */
export async function linkInvoiceLine(
  tx: Tx, studyId: string, invoiceLineId: string,
): Promise<{ studyId: string; invoiceLineId: string }> {
  const studyRows = await (tx as unknown as Db)
    .select({
      patientId: imagingStudies.patientId, serviceId: imagingStudies.serviceId,
      existing: imagingStudies.invoiceLineId,
    })
    .from(imagingStudies).where(eq(imagingStudies.id, studyId));
  const study = studyRows[0];
  if (!study) throw new RadiologyError("unknown_study", `no study ${studyId}`, { studyId });

  const line = await (tx as unknown as Db)
    .select({
      id: invoiceLines.id, serviceId: invoiceLines.serviceId,
      patientId: invoices.patientId,
    })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(eq(invoiceLines.id, invoiceLineId));
  if (!line[0]) {
    throw new RadiologyError(
      "unknown_invoice_line", `no invoice line ${invoiceLineId}`, { invoiceLineId },
    );
  }
  const found = line[0];

  if (found.patientId !== study.patientId) {
    throw new RadiologyError(
      "evidence_invalid",
      `invoice line ${invoiceLineId} is billed to patient ${found.patientId} and this study is `
      + `${study.patientId} — linking another patient's line would authorise this scan and silence `
      + "the unbilled queue at the same time",
      { invoiceLineId, linePatientId: found.patientId, studyPatientId: study.patientId },
    );
  }
  if (found.serviceId !== study.serviceId) {
    throw new RadiologyError(
      "evidence_invalid",
      `invoice line ${invoiceLineId} is for service ${found.serviceId} and this study is `
      + `${study.serviceId} — a scan is authorised by the line that charges for IT`,
      { invoiceLineId, lineServiceId: found.serviceId, studyServiceId: study.serviceId },
    );
  }
  if (study.existing !== null && study.existing !== invoiceLineId) {
    throw new RadiologyError(
      "already_acquired",
      `study ${studyId} is already linked to invoice line ${study.existing} — re-linking would `
      + "orphan the first link and leave two lines believing they paid for one scan",
      { studyId, existing: study.existing, invoiceLineId },
    );
  }

  /**
   * ═══ F54, SECOND PASS — THE UNIQUENESS RAN ONE WAY ONLY ═══
   *
   * The first fix asked whether THIS STUDY was already linked. Nothing asked whether THIS LINE was
   * already linked to another study — and two studies for one patient and one service exist by
   * design on the `duplicate_confirmed` path. Link both to one line and `authorisationOf` answers
   * `invoice` for both while `acquired_unbilled` is suppressed for both: one charge paying for two
   * scans, which is the same "money was actually taken" misreading F54 is about, pointed the other
   * way. There is no unique index on `invoice_line_id` to catch it.
   */
  const alreadyPaidFor = await (tx as unknown as Db)
    .select({ id: imagingStudies.id, accessionNo: imagingStudies.accessionNo })
    .from(imagingStudies)
    .where(and(eq(imagingStudies.invoiceLineId, invoiceLineId), ne(imagingStudies.id, studyId)));
  if (alreadyPaidFor[0]) {
    throw new RadiologyError(
      "already_resolved",
      `invoice line ${invoiceLineId} already pays for ${alreadyPaidFor[0].accessionNo} — one line `
      + "cannot authorise two scans, and a repeat is its own charge or its own bill decision",
      { invoiceLineId, studyId, alreadyPaidFor: alreadyPaidFor[0].accessionNo },
    );
  }

  await tx.update(imagingStudies).set({ invoiceLineId }).where(eq(imagingStudies.id, studyId));
  return { studyId, invoiceLineId };
}

/**
 * ═══ #1085 / RULING 0098 §3 — A PAID NO-SHOW: THE INVOICE STAYS GOOD FOR A REBOOKING, 30 DAYS ═══
 *
 * No automatic refund (a refund is billing's own path, a deliberate act with its own audit). Instead, when
 * the SAME study (same patient, same service) is ordered again within 30 days of the slot the patient
 * missed, the new study is born authorised by the original invoice: its line MOVES from the no-show to the
 * rebooking, in the study's own creation transaction, and `imaging.invoice_carried` records which line
 * went where. A no_show is terminal and `order_item_id` is unique, so a rebooking is always a new study
 * under a new order item — this is the seam that carries the money across.
 *
 * **One line still pays for one study** (`linkInvoiceLine`'s F54 rule, unweakened): the no-show gives the
 * line up in a conditional UPDATE before the rebooking takes it, so the line is never on two rows and two
 * concurrent rebookings cannot both win it. A line that was refunded or credited (any credit-note line), or
 * whose invoice was marked entered-in-error, is NOT carried — that money went back, and the desk bills
 * the rebooking as usual. The no-show keeps its history: the event names both studies.
 */
export const NO_SHOW_REBOOK_DAYS = 30;

export async function carryNoShowInvoice(
  tx: Tx, study: { id: string; patientId: string; serviceId: string }, placedAt: Date,
): Promise<{ fromStudyId: string; invoiceLineId: string } | null> {
  const exec = tx as unknown as Db;
  const since = new Date(placedAt.getTime() - NO_SHOW_REBOOK_DAYS * 86_400_000);
  const candidates = await exec.select({ id: imagingStudies.id, invoiceLineId: imagingStudies.invoiceLineId }).from(imagingStudies)
    .where(and(
      eq(imagingStudies.status, "no_show"), eq(imagingStudies.patientId, study.patientId), eq(imagingStudies.serviceId, study.serviceId),
      isNotNull(imagingStudies.invoiceLineId), gte(imagingStudies.scheduledAt, since), lte(imagingStudies.scheduledAt, placedAt),
      ne(imagingStudies.id, study.id),
    ))
    .orderBy(desc(imagingStudies.scheduledAt)).limit(5);
  for (const c of candidates) {
    const line = c.invoiceLineId!;
    const refunded = await exec.select({ id: creditNoteLines.id }).from(creditNoteLines).where(eq(creditNoteLines.invoiceLineId, line)).limit(1);
    const voided = await exec.select({ id: enteredInErrorMarks.id }).from(enteredInErrorMarks)
      .where(and(eq(enteredInErrorMarks.docType, "invoice"),
        sql`${enteredInErrorMarks.docId} = (select ${invoiceLines.invoiceId} from ${invoiceLines} where ${invoiceLines.id} = ${line})`)).limit(1);
    if (refunded.length > 0 || voided.length > 0) continue;
    const freed = await tx.update(imagingStudies).set({ invoiceLineId: null })
      .where(and(eq(imagingStudies.id, c.id), eq(imagingStudies.invoiceLineId, line), eq(imagingStudies.status, "no_show")))
      .returning({ id: imagingStudies.id });
    if (freed.length === 0) continue;
    const taken = await tx.update(imagingStudies).set({ invoiceLineId: line })
      .where(and(eq(imagingStudies.id, study.id), isNull(imagingStudies.invoiceLineId)))
      .returning({ id: imagingStudies.id });
    if (taken.length === 0) {
      await tx.update(imagingStudies).set({ invoiceLineId: line }).where(eq(imagingStudies.id, c.id));
      return null;
    }
    await appendEvent(tx, imagingInvoiceCarried.make({
      actor: AUTOMATION_ACTOR, patientId: study.patientId, occurredAt: placedAt,
      payload: { fromStudyId: c.id, toStudyId: study.id, invoiceLineId: line },
    }));
    return { fromStudyId: c.id, invoiceLineId: line };
  }
  return null;
}

/**
 * ═══ DD12b — THE COUNTER'S QUEUE, AND A5's MUTANT IS RAISING ON EVERY ACQUISITION ═══
 *
 * Four facts can diverge from what was billed, and each is a decision a human takes with money:
 * contrast that was charged and not given, a repeat that should not be charged twice, a study
 * performed and then cancelled, and a scan acquired with nothing billed at all.
 *
 * **A decision is raised only when one of those four is TRUE.** A5's mutant raises on every
 * acquisition, and the harm it names is precise: *"the counter's queue is the whole worklist and
 * stops being read"* — which turns a control that recovers money into a list somebody clears in
 * bulk every Friday.
 */
export async function raiseBillDecision(
  tx: Tx,
  actor: Actor,
  input: { studyId: string; kind: ImagingBillDecisionKind; detail?: Record<string, unknown> | null },
): Promise<{ billDecisionId: string }> {
  const billDecisionId = newId();
  await tx.insert(imagingBillDecisions).values({
    id: billDecisionId, studyId: input.studyId, kind: input.kind, detail: input.detail ?? null,
  });
  await appendEvent(tx, imagingBillDecisionRaised.make({
    actor,
    payload: { studyId: input.studyId, kind: input.kind, detail: input.detail ?? null },
  }));
  return { billDecisionId };
}

const BILL_DECISIONS_MANAGE = "radiology.bill_decisions.manage";

/** What the counter DID. A resolution is an actor, an instant and a word — the CHECK insists. */
export async function resolveBillDecision(
  tx: Tx,
  actor: Actor,
  input: { billDecisionId: string; resolution: string },
): Promise<{ billDecisionId: string; resolvedAt: Date }> {
  if (actor.type !== "user"
    || !(await hasPermission(tx as unknown as Db, actor.id, BILL_DECISIONS_MANAGE, "hospital"))) {
    /**
     * F41 — this was `payment_required` (402), so a radiographer who opened the counter's queue by
     * mistake was shown the TAKE-PAYMENT screen. 402 exists in this union for the one refusal a
     * receptionist resolves by taking money; an authorisation refusal is a 403 and now says so.
     */
    throw new RadiologyError(
      "forbidden",
      `resolving a bill decision needs ${BILL_DECISIONS_MANAGE}`,
      { permission: BILL_DECISIONS_MANAGE },
    );
  }
  if (input.resolution.trim() === "") {
    throw new RadiologyError("reason_required", "a bill decision is resolved with a word, not a click");
  }
  const rows = await (tx as unknown as Db).select().from(imagingBillDecisions)
    .where(eq(imagingBillDecisions.id, input.billDecisionId));
  const decision = rows[0];
  if (!decision) {
    throw new RadiologyError("unknown_study", `no bill decision ${input.billDecisionId}`);
  }
  if (decision.resolvedAt !== null) {
    /** F41 — `already_acquired` was carrying this meaning as well as its own. */
    throw new RadiologyError(
      "already_resolved",
      `bill decision ${input.billDecisionId} was resolved on ${decision.resolvedAt.toISOString()}`,
    );
  }
  const resolvedAt = new Date();
  await tx.update(imagingBillDecisions)
    .set({ resolvedBy: actor.id, resolvedAt, resolution: input.resolution.trim() })
    .where(eq(imagingBillDecisions.id, input.billDecisionId));
  return { billDecisionId: input.billDecisionId, resolvedAt };
}

/** The queue the counter reads: everything unresolved, oldest first (the table's own index). */
export async function openBillDecisions(
  exec: Db | Tx,
): Promise<{ id: string; studyId: string; kind: string; detail: unknown; raisedAt: Date }[]> {
  return await (exec as Db)
    .select({
      id: imagingBillDecisions.id, studyId: imagingBillDecisions.studyId,
      kind: imagingBillDecisions.kind, detail: imagingBillDecisions.detail,
      raisedAt: imagingBillDecisions.raisedAt,
    })
    .from(imagingBillDecisions)
    .where(isNull(imagingBillDecisions.resolvedAt))
    .orderBy(asc(imagingBillDecisions.raisedAt));
}

/** Whether a study already carries a decision of a kind — so redelivery cannot raise a second. */
export async function hasBillDecision(
  exec: Db | Tx, studyId: string, kind: ImagingBillDecisionKind,
): Promise<boolean> {
  const rows = await (exec as Db).select({ id: imagingBillDecisions.id })
    .from(imagingBillDecisions)
    .where(and(eq(imagingBillDecisions.studyId, studyId), eq(imagingBillDecisions.kind, kind)));
  return rows.length > 0;
}
