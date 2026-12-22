import { and, eq, gt, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { phiAccessLog, retentionLegalHolds } from "../db/schema";
import { withTx } from "../db/client";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../db/client";

/**
 * PLAN 07a T2 — WRITING THE PHI ACCESS LOG.
 *
 * The table's own header carries the why. This file carries the two behaviours that are easy to
 * get wrong and silent when you do.
 */

/** The surfaces that read a patient's record. Extended by each module that adds one. */
export type PhiSurface =
  | "patient.detail" | "patient.allergies"
  /** A bills read (list or one bill in full) of a restricted record by a reader without the restricted-records grant. */
  | "billing.sealed_bill_read"
  /**
   * #657 — the patient profile's two own reads. `patient.profile_mobile` is the logged "Show" of the
   * full mobile (the screen masks it to the last four by default); `patient.profile_alias` is the
   * alias-only view of a restricted record a reader may not open (alias, UHID, age, allergies).
   * Their own names, so the access log tells the profile apart from the merge review's Show.
   */
  | "patient.profile_mobile" | "patient.profile_alias"
  /** #1234 — the logged "Show" of a GUARDIAN's mobile on the profile: another person's number, so not `patient.profile_mobile`. */
  | "patient.guardian_mobile"
  /** #849 — the alias variant of the patient card (`GET /patients/:id/qr/alias`): alias, UHID, gender, the signed QR. */
  | "patient.card_alias"
  /** #852 — billing's alias read of a sealed record's bills (`billing/bills-alias.ts`): date, number, status only. */
  | "billing.bills_alias"
  /**
   * #653 — the merge review's "Show": the masked mobiles, and on a merge request the masked phone,
   * DOB, address and ABHA. Its own name: the comparison masks them by default, and revealing them is
   * the act a records-access enquiry asks about. One row per ORIGINAL record id.
   */
  | "patient.merge_reveal"
  /**
   * The desk's photograph of a paper slip, and they are TWO surfaces rather than one.
   *
   * Seeing that a document EXISTS on a patient's history and OPENING the prescription are different
   * acts, and the access log is kept to answer "who looked at this patient's prescription". A single
   * name would make a doctor who scrolled past a list indistinguishable from one who read the slip.
   */
  | "patient.documents" | "patient.document.image"
  | "opd.timeline" | "opd.vitals" | "opd.prescriptions" | "opd.visit"
  /** DD-0.8 (#626) — the Doctor Desk OPD desk's NEXT card: complaint, vitals, allergies, last prescription, labs since. */
  | "doctor_desk.next"
  /** PLAN 16c T3 — the dispensing counter's read of a dispense (its Rx lines): its own name, so the pharmacy's reads count apart from the consult's. */
  | "pharmacy.dispense"
  /**
   * FD-7 T2 — the front desk asking "has this patient been seen in THIS department, and by whom?"
   * before it routes a walk-in. Its own name rather than a reuse of `opd.visit`: this read answers
   * about a department the clerk named, without opening a visit, and a desk that runs it on every
   * arrival should be countable apart from the consult reads.
   */
  | "opd.continuity"
  /**
   * PLAN 07d T1 / DD5 — THE TWO CROSS-VISIT SURFACES, and they are their own names rather than a
   * reuse of `opd.vitals` / `opd.prescriptions`.
   *
   * Those two are ENCOUNTER-scoped: one visit, one consultation, the record the doctor is writing.
   * These are PATIENT-scoped and span the merge chain — a doctor opening them reads every
   * prescription this person has ever been issued, across departments and across doctors who have
   * left. That is a materially larger read and an audit log that could not tell the two apart would
   * answer "what did they actually see" wrong, which is the only question it exists for.
   */
  | "opd.rx_history" | "opd.vitals_history"
  /**
   * PLAN 17 T2 — **KERNEL EDIT 1 OF 4, and it is an APPEND to a union.**
   *
   * `orders.patient` is the ENVELOPE's own reader, and phase 0 §6A.8 left it owed in as many
   * words: *"The readers do NOT record PHI access … `listOrdersForPatient` returns a patient's
   * investigation list and display name and logs nothing … the honest fix is one `recordPhiAccess`
   * call inside `read.ts`, and it is left to the plan that mounts the first route because the
   * audit row wants a `purpose` this phase has no caller to supply."* Plan 17 is that plan: T8
   * mounts the first routes over these readers, so the debt is paid at the task that incurs it.
   *
   * `lab.results` and `lab.report` are the LAB's two reads, and they are two names rather than one
   * for the reason `opd.rx_history` is not `opd.prescriptions`: a worklist read of unverified
   * numbers by a technologist and a signed report handed to a counter are materially different
   * disclosures, and a log that could not tell them apart would answer "what did they actually
   * see" wrong — the only question it exists for.
   *
   * **18a appends `radiology.*` and rebases if it lands second** (phase document §6.10).
   */
  | "orders.patient" | "lab.results" | "lab.report"
  /**
   * ═══ FD-24 CLOSE — THE RELAY, AND THE ONE PLACE AN AGENT CREDENTIAL READS PHI ═══
   *
   * `POST /print/claim` hands a relay the fully RENDERED document — patient name, UHID, age and
   * sex, visit number, doctor, department — because the brief's binding constraint is that patient
   * care must never depend on internet connectivity, so the relay has to be autonomous the moment
   * it holds a job. The controller's own header says this in as many words and calls it "the one
   * place in the system where an agent credential reaches PHI". It then logged nothing.
   *
   * That is the worst shape an audit gap can take: the disclosure was noticed, written down, and
   * not recorded. `imaging.worklist` is the exact analogue — a machine-facing export that discloses
   * one row per patient to a device credential — and it is followed here, including its close
   * review's rule of ONE ROW PER PATIENT DISCLOSED rather than one per request.
   *
   * `print.reprint` is separate rather than a reuse. A relay claiming a queue is a machine draining
   * work it was assigned; a clerk pressing Reprint is a NAMED PERSON asking for a second copy of one
   * patient's document, minutes or hours later. "The relay printed 40 slips at 09:00" and "Sunita
   * reprinted Farida Khatoon's prescription at 16:20" are materially different disclosures, and a
   * log that merged them would answer *what did they actually see* wrong — which is the only
   * question it exists for.
   */
  | "print.claim" | "print.reprint"
  /**
   * FD-28 — the same document, rendered to a SCREEN so it can be saved as a PDF. Its own name, on
   * the same reasoning that separates `print.reprint` from `print.claim`: producing a patient's
   * prescription on a monitor is the same disclosure as producing it on paper, and an enquiry asking
   * "who saw this" must be able to tell the two apart — a saved PDF can be forwarded, and a sheet of
   * paper is handed over once. Added because the relay is not installed anywhere yet, so a screen is
   * currently the only way a patient gets their document at all.
   */
  | "print.view"
  /**
   * FD-25 — A PHONE NUMBER HANDED TO A CLERK WHO HAS TO RING SOMEBODY.
   *
   * The appointment seat's rebooking rail answers "the doctor is away — who do I have to call?",
   * which needs a number per row. `PatientSummary` deliberately carries no contact field, so this
   * is an OPT-IN read (`getPatientSummaries(..., { withContact })`) and it gets its own surface
   * rather than reusing `patient.detail`: reading a whole record because a clerk opened it, and
   * pulling five phone numbers because a doctor went on leave, are different disclosures with
   * different reasons — and the reason is the only thing this log is ever asked about.
   */
  | "patient.contact"
  /**
   * FD-25 — the patient's PAYER ARRANGEMENTS, read back for the first time since FD-12 wrote them.
   *
   * Its own name rather than a reuse of `patient.detail`, because the disclosure is different in
   * kind and not only in scope: a coverage row says who somebody's employer is, which government
   * scheme they qualify for, and what their insurer thinks they are worth. `pmjay` on a record is a
   * statement about household income. Disclosed beside a name, that is a profile, and an enquiry
   * asking "who read this patient's payer details" must be able to get an answer that is not buried
   * in every ordinary record open.
   */
  | "patient.coverage"
  /**
   * 17d T5 / D6 — the doctor reading UNSIGNED numbers before the pathologist has verified them
   * (design board EdgeCases #18). Its own name for exactly the reason the sentence above gives
   * about `lab.results` and `lab.report`: "the prescriber saw a provisional value at 21:40" and
   * "the prescriber saw a signed report" are materially different disclosures, and a log that
   * merged them would answer *what did they actually see* wrong — which is the only question it
   * exists for. It is also the one an audit is most likely to ask about after a clinical incident.
   */
  | "lab.results.provisional"
  /**
   * VD-1 T4 — the vitals bay's opening read: the LAST reading for one patient, the derived band,
   * and what that reading would flag today. Its own name rather than a reuse of `opd.vitals` or
   * `opd.vitals_history`, for the reason `opd.rx_history` is not `opd.prescriptions`: `opd.vitals`
   * is encounter-scoped and `opd.vitals_history` is every reading this person has ever had, while
   * this is one row read to stage a bench. A log that could not tell the three apart would answer
   * "what did they actually see" wrong, which is the only question it exists for.
   */
  | "opd.vitals_prestage"
  /**
   * ═══ FD-COPILOT — A CLERK ASKED THE DESK AGENT ABOUT SOMEBODY BY NAME ═══
   *
   * Its own name rather than a reuse of `opd.visit`, and the distinction is the one this log exists
   * to make. `opd.visit` is a screen a clerk opened; this is a QUESTION a clerk typed — "has
   * U00110012 been seen yet" — answered without any record being opened at all. The disclosure is
   * small (are they here, have they seen the doctor, what is their token) and the act is different
   * in kind: it is cheap, it leaves no other trace, and it can be repeated about anybody whose UHID
   * somebody has. An enquiry asking "who was looking this patient up" must be able to see that.
   *
   * `counterState`, which produces the answer, deliberately reads no patient record and writes no
   * row — right for a screen polling it every few seconds, and not enough when a person has
   * deliberately asked about somebody by name.
   */
  | "copilot.visit_status"
  /** E1.6 — "what does U00110012 owe": a typed question about one patient's dues (billing/copilot-tools.ts). */
  | "copilot.patient_dues"
  /** E2.1 — a patient offered for an appointment from the copilot chat (opd/copilot-appointments.ts). */
  | "copilot.appointment"
  /**
   * ═══ PLAN 18a T3 / DD11 — THE FOUR IMAGING SURFACES, AND THIS IS AN APPEND AND NOTHING ELSE ═══
   *
   * The line above predicted this edit in as many words: *"18a appends `radiology.*` and rebases if
   * it lands second."* It landed second. `orders.patient` was already here, written by Lane A along
   * with the `recordPhiAccess` calls inside `kernel/orders/read.ts` — so **this phase writes NO
   * second call** (spike S8, re-answered at T2's kickoff: the count went 0 → 5 in `39beff0`).
   * Appending only the names is the whole of DD11's kernel edit for this lane.
   *
   * They are FOUR names rather than one for the reason `opd.rx_history` is not `opd.prescriptions`:
   *
   *   · `imaging.worklist` — every patient with a pending scan, by name, on one screen. It is the
   *     largest PHI surface this module has, and a technologist opening the day's list is a
   *     materially different disclosure from a radiologist opening one study.
   *   · `imaging.study` — one study, its indication and its gates.
   *   · `imaging.report` — a signed finding, which is the disclosure a patient would most mind.
   *   · `pcpndt.form_f` — the statutory register, and the ONE surface in this system that reads a
   *     sealed patient's REAL name by design (DD14/J1). A read of it is a read of a pregnancy, and
   *     a log that could not name it separately could not answer for it separately.
   */
  | "imaging.worklist" | "imaging.study" | "imaging.report" | "pcpndt.form_f"
  /**
   * PLAN 18c T3 / D7 — **THE PATIENT DOSE REGISTER, and it is a surface of its own for the reason
   * `imaging.worklist` is.**
   *
   * The AERB registers are almost entirely about MACHINES — a licence, a QA report, a badge — and
   * none of those is patient data. This one is the exception: a dose register is a list of patients
   * and what was done to them, and reading a date range of it is a materially different disclosure
   * from opening one study. It is also the surface a radiologist touches through the cumulative
   * nudge, under `aerb.doses.read` rather than any `imaging.*` permission, so a log that folded it
   * into `imaging.study` could not answer for it separately.
   */
  | "aerb.dose_register"
  /**
   * 18-S RS11 — the radiation incident register names the patient who was exposed. Reading it is a
   * list of patients and what went wrong for them, a disclosure of its own: one row per patient
   * disclosed, the `aerb.dose_register` rule. An APPEND to the union and nothing else.
   */
  | "aerb.incident_register"
  /**
   * FD-23 CLOSE REVIEW — **THE COLLECTION WORKLIST, AND IT IS AN APPEND AND NOTHING ELSE.**
   *
   * `GET /billing/worklist` answers "of today's visits, which still owe money?" and returns a
   * patient NAME, a UHID and a confidential flag for every one of them — deliberately, because a
   * confidential patient who owes money must still be billable. That makes it a PHI surface by the
   * same reasoning `imaging.worklist` is one: a cashier opening the day's list is a materially
   * different disclosure from opening one invoice, and it was the one read of this class in the
   * tree that recorded nothing at all. Its own name rather than a reuse of any `opd.*` surface —
   * this is the MONEY desk's read, under `billing.invoice.read`, and a log that folded it into a
   * consult read could not answer for it separately.
   */
  | "billing.collection_worklist"
  /**
   * FD-34 — **THE HOUSEHOLD READ, and it is an APPEND to a union and nothing else.**
   *
   * `GET /patients/:id/linked` answers "who else is registered on this person's mobile?" and
   * returns a NAME, a UHID, an age and a sex for every one of them. Its own name rather than a
   * reuse of `patient.detail` for the reason `patient.coverage` is its own name: opening one record
   * and pulling the household off the back of it are different disclosures, and the second is the
   * one an enquiry would ask about — it is how a clerk with a legitimate reason to open ONE record
   * reaches the names of everyone who shares a phone with them.
   */
  | "patient.linked"
  /**
   * PHARMACY P9 — **THE SCHEDULE H1 REGISTER, and it is an APPEND to a union and nothing else.**
   *
   * Drugs and Cosmetics Rules 1945 r.65(3A): the register names the patient, the prescriber and the
   * drug, and is produced to an inspector. Reading a month of it is the `aerb.dose_register` shape,
   * a list of patients and what was given to them. It is its own name because a pharmacist opening
   * one dispense and an inspector's copy of a month are different disclosures.
   */
  | "pharmacy.h1_register"
  /**
   * APPROVALS-UX — **THE APPROVER'S INBOX, and it is an APPEND to a union and nothing else.**
   *
   * `GET /approvals` now names the patient each request is about (display name under the reader's
   * clearance, and the UHID), because a refund or a discount cannot be decided on an id. That makes
   * it a list-of-patients read of the `billing.collection_worklist` shape, logged one row per
   * distinct patient for the same reason. Its own name: an approver reading their queue is a
   * different disclosure from opening a record, and an enquiry must be able to tell them apart.
   */
  | "approvals.worklist"
  /**
   * CONSULT V2 (2026-09-24) — the doctor's brief reads three PATIENT-scoped histories it never read
   * before: signed lab values, signed imaging reports, and what the pharmacy handed over. Three names,
   * one per owning module, because "saw her HbA1c", "saw her ultrasound" and "saw what she bought" are
   * three different disclosures. Appended; nothing above changes.
   */
  | "lab.patient_results" | "imaging.patient_reports" | "pharmacy.patient_dispenses"
  /** Consult engine (2026-09-24) — a visit's specialty sections (the eye grids), read with the consult. Appended. */
  | "opd.sections"
  /**
   * ABDM S0 — the ABDM message log (`abdm_messages`): what the hospital sent the national network
   * and what the network sent back — from S1 on, ABHA profiles, consent artefacts and FHIR bundles.
   * One row per distinct patient a read returns. Appended; nothing above changes.
   */
  | "abdm.messages"
  /**
   * PHARMACY P6 — the controlled-drug cabinet's register (Form 3H / the Schedule X register), a month of
   * patients and the narcotic or Schedule X drug each was given. Its own name, the H1 register's reason.
   * Appended; nothing above changes.
   */
  | "pharmacy.controlled_register"
  /**
   * ABDM S1 — the patient's ABHA profile (and card) as ABDM returned it after an OTP verification,
   * read for a named patient: at the OTP step when the flow was opened from their record, and at the
   * comparison and the link. Appended.
   */
  | "abdm.abha_profile"
  /** ABDM S1 — a scan-and-share profile, audited against the patient it was linked to. Appended. */
  | "abdm.profile_share"
  /**
   * ABDM S2 — a visit's records RELEASED to another institution under the patient's ABDM consent
   * (one row per care context per release, the encounter named). The reader is the connector acting
   * for the patient's consent, not a person, and the row is what answers "who received her records".
   * Appended.
   */
  | "abdm.health_information"
  /**
   * ABDM S3 — records RECEIVED from other facilities under the patient's ABDM consent (the hospital
   * as HIU), read in the consult's history ("Records from other hospitals"). One row per read that
   * returned any. Appended; nothing above changes.
   */
  | "abdm.external_records"
  /**
   * LAB QUICK MODE (decision 0061) — a patient's quick lab reports, read from the profile or the
   * doctor's consult. Its own name: an unsigned quick report is a different disclosure from the
   * signed values `lab.patient_results` names. Appended; nothing above changes.
   */
  | "lab.quick_reports";

/** How the reader was connected to this patient's care AT THE MOMENT OF THE READ. */
export type CareContext = "treating" | "serving" | "none";

/**
 * ═══ WHO ANSWERS "WAS THIS READER LOOKING AFTER THIS PATIENT?" ═══
 *
 * The kernel cannot: care relationships live in clinical modules, and `patients` cannot ask `opd`
 * because `opd` already imports `patients` and the cycle would be real. So modules REGISTER an
 * answer here and the kernel composes them — the same dependency inversion `registerConsultStartGuard`
 * and `registerEncounterResolver` already use in this tree, copied rather than re-invented.
 *
 * KEYED, so re-registering under the same key REPLACES. Jest shares one worker across testing
 * modules and an array would double-register, which is the bug that pattern exists to avoid.
 */
export type CareContextProvider = (
  db: Db, actor: Actor, patientId: string, now: Date,
) => Promise<CareContext>;

const careContextProviders = new Map<string, CareContextProvider>();

/** Registers (or replaces) the provider under `key` and returns the unregister function. */
export function registerCareContextProvider(key: string, provider: CareContextProvider): () => void {
  careContextProviders.set(key, provider);
  return () => {
    careContextProviders.delete(key);
  };
}

const CONTEXT_RANK: Record<CareContext, number> = { none: 0, serving: 1, treating: 2 };

/**
 * THE STRONGEST ANSWER WINS. A person may be a patient's treating doctor in OPD and merely part of
 * the desk serving them elsewhere; recording the weaker of the two would put a clinician on an
 * out-of-context review worklist for reading their own patient's chart. With no provider registered
 * the answer is `none`, which is honest — nothing in the system can vouch for this read.
 *
 * A provider that throws is treated as `none` rather than taking the read down with it: this whole
 * path runs inside a request that must not be disturbed (see `recordPhiAccess`).
 */
async function resolveCareContext(db: Db, actor: Actor, patientId: string, now: Date): Promise<CareContext> {
  let best: CareContext = "none";
  for (const provider of careContextProviders.values()) {
    try {
      const answer = await provider(db, actor, patientId, now);
      if (CONTEXT_RANK[answer] > CONTEXT_RANK[best]) best = answer;
    } catch {
      // a provider that cannot answer does not get to fail the read
    }
  }
  return best;
}

export type RecordPhiAccessInput = {
  actor: Actor;
  /** The CANONICAL patient id — callers resolve the merge chain before writing. */
  patientId: string;
  surface: PhiSurface;
  encounterId?: string | null;
  /** Omit to let the registered providers answer — which is what every call site should do. */
  context?: CareContext;
  sealed?: boolean;
  reason?: string | null;
  now?: Date;
};

/**
 * ═══ A LOGGING FAILURE MUST NEVER FAIL THE READ ═══
 *
 * This function does not throw. Ever. If the audit write fails, the clinician still sees the
 * chart, because the alternative — a full disk or a lock timeout on an audit table taking the
 * allergy list away from someone holding a syringe — is a worse outcome than a missing audit row,
 * and it is not a close call.
 *
 * The trade is stated rather than hidden: a broken log is invisible from here, which is why the
 * absence of rows is itself a monitored signal (a working day with zero `phi_access_log` writes
 * means the recorder is broken, not that nobody opened a chart) rather than something this
 * function tries to shout about from inside a request it must not disturb.
 */
export async function recordPhiAccess(db: Db, input: RecordPhiAccessInput): Promise<void> {
  const now = input.now ?? new Date();
  try {
    const context = input.context ?? await resolveCareContext(db, input.actor, input.patientId, now);
    await db.insert(phiAccessLog).values({
      id: newId(),
      actorId: input.actor.id,
      actorType: input.actor.type,
      patientId: input.patientId,
      surface: input.surface,
      encounterId: input.encounterId ?? null,
      context,
      sealed: input.sealed ?? false,
      reason: input.reason ?? null,
      at: now,
    });
  } catch {
    // Deliberately swallowed — see the header. The read is the priority.
  }
}

/** #1076 / ruling 0098 — a list screen logs each patient once per reader and surface in this window. */
export const PHI_LIST_WINDOW_MINUTES = 30;

export type RecordPhiAccessManyInput = {
  actor: Actor;
  /** The CANONICAL patient ids the list disclosed; duplicates are folded. */
  patientIds: Iterable<string>;
  surface: PhiSurface;
  reason?: string | null;
  /** The clock the window is measured on. Omit for the real one. */
  now?: Date;
  windowMinutes?: number;
};

/**
 * ═══ #1076 / RULING 0098 — A LIST SCREEN, LOGGED ONCE PER READER, PATIENT AND SURFACE PER WINDOW ═══
 *
 * The imaging lists poll every 30 to 60 seconds, and each poll wrote one row per patient, awaited one by
 * one: a day of polling buried "who saw this patient" under thousands of identical rows. The owner's
 * ruling keeps DD11 and F42 whole — one row per patient DISCLOSED, never one row per read — and adds a
 * window: a patient already logged for this reader on this surface inside the last `windowMinutes`
 * (measured on `now`, so a test can hand it a clock) is not logged again. A patient new to the reader's
 * list is logged at once. Every new row goes in ONE statement.
 *
 * Only list readers call this. Opening one study, report, print or image set still calls
 * `recordPhiAccess`, which logs every time.
 *
 * Never throws, for the reason `recordPhiAccess` gives. A race between two polls by the same reader can
 * write a duplicate row; it can never drop one.
 */
export async function recordPhiAccessMany(db: Db, input: RecordPhiAccessManyInput): Promise<void> {
  const ids = [...new Set(input.patientIds)];
  if (ids.length === 0) return;
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - (input.windowMinutes ?? PHI_LIST_WINDOW_MINUTES) * 60_000);
  try {
    const logged = await db
      .select({ patientId: phiAccessLog.patientId })
      .from(phiAccessLog)
      .where(and(
        eq(phiAccessLog.actorId, input.actor.id),
        eq(phiAccessLog.surface, input.surface),
        inArray(phiAccessLog.patientId, ids),
        gt(phiAccessLog.at, since),
        lte(phiAccessLog.at, now),
      ));
    const seen = new Set(logged.map((r) => r.patientId));
    const fresh = ids.filter((id) => !seen.has(id));
    if (fresh.length === 0) return;
    const rows = [];
    for (const patientId of fresh) {
      rows.push({
        id: newId(),
        actorId: input.actor.id,
        actorType: input.actor.type,
        patientId,
        surface: input.surface,
        encounterId: null,
        context: await resolveCareContext(db, input.actor, patientId, now),
        sealed: false,
        reason: input.reason ?? null,
        at: now,
      });
    }
    await db.insert(phiAccessLog).values(rows);
  } catch {
    // Deliberately swallowed — see `recordPhiAccess`. The read is the priority.
  }
}

/** Default window. Longer than `search_audit`'s 90 days: a records-access enquiry arrives late. */
export const PHI_ACCESS_RETAIN_DAYS = 1095; // three years

/**
 * ═══ THIS PRUNE *IS* LEGAL-HOLD CLAMPED, AND THAT IS A DEPARTURE FROM ITS OWN PRECEDENT ═══
 *
 * `pruneSearchAudit` is deliberately NOT hold-aware, and its comment explains why: a search row
 * references no patient, only a query string, so a per-patient hold "has no answer this code could
 * compute" and a check there would read like protection while doing nothing.
 *
 * **This table is the opposite case.** Every row names a patient, so a hold on that patient has an
 * exact answer here — and the rows a legal hold exists to preserve are precisely the ones a
 * records-access enquiry asks for: who looked at this chart, and when. Pruning them under an
 * active hold would destroy the evidence the hold was raised to keep.
 *
 * A GLOBAL hold (`patient_id IS NULL`) suspends the prune entirely, matching the events sweep.
 */
export async function prunePhiAccessLog(
  db: Db,
  opts: { retainDays?: number; batchSize?: number; now?: Date } = {},
): Promise<number> {
  const retainDays = opts.retainDays ?? PHI_ACCESS_RETAIN_DAYS;
  const batchSize = opts.batchSize ?? 5000;
  const cutoff = new Date((opts.now ?? new Date()).getTime() - retainDays * 24 * 60 * 60 * 1000);

  const holds = await db
    .select({ patientId: retentionLegalHolds.patientId })
    .from(retentionLegalHolds)
    .where(isNull(retentionLegalHolds.releasedAt));
  // A global hold holds everything: nothing is prunable while one is active.
  if (holds.some((h) => h.patientId === null)) return 0;
  const held = holds.map((h) => h.patientId).filter((p): p is string => p !== null);

  /*
    WASA M-07 — THE TABLE IS APPEND-ONLY AT THE DATABASE (`phi_access_log_append_only`), AND THIS IS
    ITS ONE DOOR. The trigger lets a DELETE through only when (1) this transaction has named itself
    the retention prune and (2) the row is older than the database's own floor (1094 days by the
    DB clock — one day of skew margin under PHI_ACCESS_RETAIN_DAYS). The setting is `set_config(…,
    true)`: TRANSACTION-LOCAL, so it ends with this transaction and can never ride a pooled
    connection into somebody else's statement. Lowering `retainDays` below the floor is refused by
    the database, loudly — a shorter window is a migration, not an argument.
  */
  const deleted = await withTx(db, async (tx) => {
    await tx.execute(sql`select set_config('hmis.retention_prune', 'phi_access_log', true)`);
    return tx
      .delete(phiAccessLog)
      .where(sql`${phiAccessLog.id} in (
        select id from ${phiAccessLog}
        where ${lt(phiAccessLog.at, cutoff)}
        ${held.length === 0 ? sql`` : sql`and ${phiAccessLog.patientId} not in ${held}`}
        limit ${batchSize}
      )`)
      .returning({ id: phiAccessLog.id });
  });
  return deleted.length;
}
