import { eq, inArray } from "drizzle-orm";
import { createDb, withTx, type Db } from "../src/kernel/db/client";
import { requireEnv } from "../src/kernel/config";
import { createRole, grantPermissionToRole, syncPermissions } from "../src/kernel/auth/permissions";
import { ModuleRegistry } from "../src/kernel/modules/loader";
import { ALL_MANIFESTS } from "../src/kernel/modules/manifests";
import { authManifest } from "../src/kernel/auth/manifest";
import { opsManifest } from "../src/kernel/ops/manifest";
import { usersHoldingRole } from "../src/kernel/workflow/roles";
import { fullAdministrators } from "../src/kernel/auth/users-admin.controller";
import { OPD_ROLE_KEYS } from "../src/modules/opd/config";
import { rolePermissions, roles, users } from "../src/kernel/db/schema";

/**
 * `pnpm --filter @hmis/core seed:roles` — the go-live step that makes EVERY module's permissions
 * reachable by somebody (Plan 11d, D1 + D3).
 *
 * WHY THIS EXISTS, because a script nobody understands is a script nobody runs, and because the
 * defect it closes was already closed once for one module and left open for eight.
 *
 *   - `syncPermissions` mirrors permission NAMES into `permissions` at api boot. It is a CATALOG.
 *     It grants nothing to anybody, and it never has.
 *   - Grants are `role_permissions` rows, written only by `grantPermissionToRole`. Before this
 *     script it had exactly TWO non-test callers in the whole tree: `scripts/seed-admin.ts`,
 *     whose registry holds `authManifest` ALONE (six `auth.*` strings) and which — until Plan 11e
 *     deleted its early return — did nothing at all on a deployment that already had an admin, and
 *     `scripts/seed-ops.ts`, which grants three `ops.*` strings.
 *   - `app.module.ts` installs NINE manifests declaring FIFTY-NINE permissions.
 *
 * MEASURED AGAINST PRODUCTION ON 2026-08-24 (plan §B-MEASURED, four read-only SELECTs): the
 * catalog held 59, the only user held 9 — six `auth.*` and three `ops.*` — and FIFTY declared
 * permissions were held by no role at all. Every `opd.*`, `billing.*`, `patients.*`, `tariff.*`,
 * `workflow.*` and `approvals.*` route on the live box answered 403 to the only user who existed:
 * a patient could not be registered and an invoice could not be issued. The README even
 * instructed the owner to fix it by hand — "Grant the `opd.*` permissions per the table above" —
 * naming a tool that did not exist. This is that tool.
 *
 * WHAT IT DOES, all of it idempotent, so it belongs in the re-deploy path forever:
 *   1. installs `ALL_MANIFESTS` and runs `syncPermissions` — `role_permissions.permission` FKs
 *      `permissions.permission`, so the catalog row must exist before any grant can;
 *   2. creates the nine roles of the model below if absent (`createRole` is a BARE INSERT and is
 *      NOT idempotent on its own — `ensureRole` guards it, exactly as `seed-ops.ts` does);
 *   3. grants each role its permissions, skipping rows that already exist so a second run reports
 *      `already` rather than pretending it did work;
 *   4. checks the REACHABILITY INVARIANT — every declared permission is held by at least one
 *      seeded role, or named in `NOT_YET_MODELLED` with a reason — and reports the census;
 *   5. counts holders per role, because a permission nobody holds is a 403 with extra steps;
 *   6. states a readiness verdict in its last line rather than implying one.
 *
 * IT FOLLOWS THE MANIFESTS, NOT THE README. `grantPermissionToRole` refuses any string
 * `registry.allPermissions()` does not contain, which is the leg that turns a typo into a loud
 * failure instead of a permission nobody can ever hold. If a README cell ever names a permission
 * no manifest declares, this script fails and the README is what is wrong.
 *
 * IT ASSIGNS NOBODY, DELIBERATELY. `seed:roles` mints authority; handing it to humans is a
 * separate command, so that "give Asha the cashier role" and "change what a cashier may do" can
 * never be the same act. `opd_admin`, `display` and `pharmacy` therefore get roles with grants
 * and no humans, which is correct — and a role with zero holders APPEARS IN THE REPORT rather
 * than being silently absent, the same discipline `seed-ops.ts` already applies to `owner`.
 *
 * Usage:
 *   pnpm --filter @hmis/core seed:roles
 */

/** One role and every permission the model grants it. */
export type RoleGrants = { roleKey: string; permissions: readonly string[] };

/** A declared permission no role holds yet, with the reason no grant was invented for it. */
export type NotYetModelled = { permission: string; reason: string };

/**
 * THE ROLE MODEL — the source of truth, transcribed cell for cell from the README's two
 * permission tables (the OPD table under "Permissions (14) and the recommended grants" and the
 * billing table under "Recommended permission grants") plus owner ruling 7 of 2026-08-24.
 *
 * `test/seed-roles.test.ts` parses BOTH tables out of `README.md` and compares them against this
 * constant in both directions, so the README cannot drift from it and it cannot drift from the
 * README. THREE sets of rows appear in NEITHER markdown table — owner ruling 7's eight
 * `patients.*` pairs, the 2026-08-23 workflow ruling's seven, and Plan 09 / DD18's ten
 * `membership.*` — and each is pinned by its own named constant in that test against a README
 * prose line the test quotes VERBATIM. A row that is neither table-derived nor one of those
 * twenty-five FAILS, which is what stops the subset scoping becoming a hole.
 */
export const ROLE_MODEL: readonly RoleGrants[] = [
  {
    roleKey: "front_office",
    permissions: [
      // ER lane 8 (#815) — mass casualty (Code Yellow): the MCI board, START / JumpSTART tags, the head count. README "Emergency mass casualty" prose.
      "er.mci",
      // ER lane 7 (#814) — call a code (Code Blue / Code Grey anywhere), the resuscitation record. README "Emergency codes" prose.
      "er.codes",
      // ER lane 1 (#808, decision 0076) — the ER desk registers arrivals and prints the band; the tracking board.
      // README "Emergency arrival" prose.
      // ER lane 4 (#811) — the MLC desk: writes the police intimation, lists belongings. README "Emergency MLC" prose.
      // ER lane 5 (#812) — records "left without being seen" at the desk. README "Emergency disposition" prose.
      // ER lane 6 (#813) — the ER bill desk: payer, advance after "stabilised", settle or dues. README "Emergency bill" prose.
      "er.board.view", "er.board.wall", "er.arrival.register", "er.mlc", "er.disposition", "er.bill",
      // IPD BEDS E1.1 (#718, decision 0072) — the capacity board; README "IPD beds" prose.
      "ipd.beds.view",
      "ipd.beds.manage",
      // E1.5 MAINTENANCE (issue #722) — the desk reports a fault it sees (Beds board "Report a fault").
      "maintenance.raise",
      // IPD ADMISSION E1.2 (#719, decision 0072) — the admission desk; README "IPD admission" prose.
      "ipd.admit.request", "ipd.admit", "ipd.payer.manage", "ipd.band.print",
      // PASSES E1.3 (#720, decision 0072) — the admission desk issues attendant and visitor passes; README passes prose.
      "passes.issue",
      // IPD CHARGES E2.1 (#725, decision 0072) — the interim bill; README "IPD running bill" prose. Never a doctor (0058).
      "ipd.bill.view",
      // MEDICAL CAMPS (#1156, decision 0103) — see the README's "Medical camps" paragraph.
      "camps.read",
      "camps.register",
      "camps.pass.issue",
      "camps.calls.work",
      "opd.masters.read",
      "opd.appointments.read",
      "opd.appointments.manage",
      "opd.visits.read",
      "opd.visits.open",
      /*
        FD-27 — HELD EXPLICITLY, NOT INHERITED. `GET /print/jobs` and `POST /print/reprint` used to
        ride `opd.visits.open`, which this role happens to hold; narrowing them onto their own string
        would have SILENTLY taken the counter's reprint rail away if this line were not added in the
        same commit. A permission that changes hands is a permission that has to be re-granted, and
        the seat that hands a patient their token slip is this one.
      */
      "opd.paper.reprint",
      "opd.queue.read",
      // Owner ruling 7 — without these the desk cannot register a patient and the OPD flow this
      // plan exists to enable dies at step one.
      "patients.register",
      "patients.read",
      "patients.update",
      // PLAN 09 / DD18 — the counter's three. This desk registers the patient who presents a card,
      // so it is where recognition has to work; requesting a grace-honor goes with it because the
      // person holding the card is standing there. Approving one does NOT (see billing_manager).
      "membership.instrument.read",
      "membership.instrument.recognise",
      "membership.grace_honor.request",
      /*
        OWNER RULING 2026-09-30 — the desk reads ONE patient's dues on the profile's Today band
        (amount, bill number, date), and does NOT get `billing.invoice.read`, which opens the whole
        invoice list. This string admits `GET /billing/patients/:patientId/dues` and nothing else.
      */
      "billing.dues.patient.read",
      // 20-U U5a — the "who is on now" board: whoever has to reach a doctor reads who is on. DECIDED
      // (the policy matrix: a roster READ costs nothing). Read only — drafting and publishing stay the MS's.
      "roster.read",
      // E1.6 TRANSPORT (#723) — the admission desk asks for the porter that takes the patient to the ward.
      "transport.request",
      // IPD DISCHARGE E3.2 (#730) — sees the discharge desk and issues / scans the gate pass at the exit; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.gate.pass", "ipd.gate.scan",
      // IPD FAMILY E3.3 (#731, decision 0072) — issues the attendant's family link and works the family's callback requests; README "IPD family link" prose.
      "ipd.family.issue",
    ],
  },
  {
    roleKey: "front_office_supervisor",
    permissions: [
      // ER lane 8 (#815) — mass casualty (Code Yellow): the MCI board, START / JumpSTART tags, the head count. README "Emergency mass casualty" prose.
      "er.mci",
      // ER lane 7 (#814) — call a code (Code Blue / Code Grey anywhere), the resuscitation record. README "Emergency codes" prose.
      "er.codes",
      // ER lane 1 (#808) — as the front office: the ER desk and the tracking board. README "Emergency arrival" prose.
      // ER lane 4 (#811) — as the front office: the MLC desk. README "Emergency MLC" prose.
      // ER lane 6 (#813) — the ER bill desk. README "Emergency bill" prose.
      "er.board.view", "er.board.wall", "er.arrival.register", "er.mlc", "er.bill",
      // IPD BEDS E1.1 (#718, decision 0072) — the capacity board; README "IPD beds" prose.
      "ipd.beds.view",
      "ipd.beds.manage",
      "ipd.beds.clean",
      // E1.5 MAINTENANCE (issue #722) — reports a fault; confirms a repair through `ipd.beds.clean` (the kind's verifier list).
      "maintenance.raise",
      // IPD ADMISSION E1.2 (#719, decision 0072) — the admission desk; README "IPD admission" prose.
      "ipd.admit.request", "ipd.admit", "ipd.payer.manage", "ipd.band.print",
      // PASSES E1.3 (#720) — issues passes, and records police custody or pauses every pass; README passes prose.
      "passes.issue", "passes.manage",
      // IPD CHARGES E2.1 (#725, decision 0072) — the interim bill; README "IPD running bill" prose. Never a doctor (0058).
      "ipd.bill.view",
      // IPD BILL DESK E2.3 (#727, decision 0072) — the exceptions-only bill desk and its deposit_low card; README "IPD bill desk" prose. Never a doctor (0058).
      "ipd.billdesk.view",
      // MEDICAL CAMPS (#1156, decision 0103) — see the README's "Medical camps" paragraph.
      "camps.manage",
      "camps.read",
      "camps.register",
      "camps.pass.issue",
      "camps.calls.work",
      "opd.masters.read",
      // RC-1 T2 / D5 — the counter-flow lock pill. DECIDED (2026-08-31): no `counter_supervisor`
      // role is minted; this role already carries the desk's SLA escalation and queue-transfer
      // authority, and the flow flip is the same altitude of act. `opd.config.manage` stays on
      // `opd_admin` alone — the pill is not the config editor.
      "opd.counter.flow.manage",
      "opd.appointments.read",
      "opd.appointments.manage",
      "opd.visits.read",
      "opd.visits.open",
      "opd.queue.read",
      "opd.queue.transfer",
      "patients.register", // owner ruling 7
      "patients.read",
      "patients.update",
      // PLAN 09 / DD18 — the same three as `front_office`: a supervisor who cannot do what the
      // desk does cannot cover it.
      "membership.instrument.read",
      "membership.instrument.recognise",
      /**
       * RC-2 T4 / D5 — ENROL IS NOT APPLY, and the supervisor is where the line falls.
       *
       * The Registration Counter handoff rules it: "this seat APPLIES membership benefits and
       * cannot ENROL — enrolment is the front-office manager. Model it as two permissions from day
       * one." `front_office` holds `recognise` and deliberately NOT this. The clerk who honours a
       * card at the counter cannot mint one.
       *
       * It guards `POST /membership/instruments/enrol`, which refuses on MEMBERSHIP_SALES_ENABLED
       * while owner ruling O-15 is open. A locked door, not an absent one — which is exactly the
       * distinction `membership.catalog.manage` below is parked for failing.
       */
      "membership.instrument.enrol",
      "membership.grace_honor.request",
      // OWNER RULING 2026-09-30 — the same one-patient dues read as `front_office`: a supervisor who
      // cannot see what the desk sees cannot cover it. Still NOT `billing.invoice.read`.
      "billing.dues.patient.read",
      /**
       * PLAN 07c T9 / DD14 — the supervisor's named-staff view, and this is the role the phrase
       * "the supervisor" in that ruling actually means. It buys the FIGURES: what a named person
       * did, how much they collected, how their week compares to their own median. It does NOT buy
       * the patient rows behind those figures — `staff.reports.drill` is a SEPARATE string, and the
       * owner ruled on 2026-08-29 that it goes to `staff_auditor` and to nobody else. This role is
       * three people; that one is one person. The split is DD14 working.
       */
      "staff.reports.read",
      /**
       * OWNER RULING 2026-09-14 — THE FRONT DESK'S SUPERVISOR REACHES BACK ONE YEAR.
       *
       * The floor is three months and it is the ABSENCE of a string, so this grant is the whole of
       * the difference between a clerk's own view and the person who runs the counter. A year is
       * what a supervisor needs to answer "is this month normal for September" — a question three
       * months of history cannot be asked.
       */
      "staff.reports.history.year",
      /**
       * THE OPD DAY REPORT — owner request and ruling 2026-09-19: the person who runs the counter
       * closes the day with it. Every department read is logged (`day_report.patients_listed`).
       */
      "opd.reports.read",
      // 20-U U5a — the "who is on now" board: whoever has to reach a doctor reads who is on. DECIDED
      // (the policy matrix: a roster READ costs nothing). Read only — drafting and publishing stay the MS's.
      "roster.read",
      // IPD DISCHARGE E3.2 (#730) — sees the discharge desk and issues / scans the gate pass at the exit; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.gate.pass", "ipd.gate.scan",
      // IPD FAMILY E3.3 (#731, decision 0072) — issues the attendant's family link and works the family's callback requests; README "IPD family link" prose.
      "ipd.family.issue",
    ],
  },
  {
    roleKey: "vitals_desk",
    permissions: [
      "opd.visits.read",
      "opd.vitals.record",
      "opd.vitals.change_doctor",
      "opd.vitals.change_department",
      "opd.queue.read",
      /**
       * VD-1 T4 — the pre-stage read, and it closes a gap the bay could not cross. Staging the
       * file before the patient sits down, and carrying a height forward greyed and locked
       * (flow3 T5's ruling), both need the LAST reading — and the only cross-visit reader was
       * gated on `opd.consult`, which this role does not and should not hold. The narrow
       * permission is the answer; the block below's own argument applies unchanged.
       */
      "opd.vitals.history.read",
      // Owner ruling 7, and the NARROWER half of it on purpose: vitals are recorded against a
      // patient who already exists, so `patients.register` stays with the two desk roles. A
      // narrow grant can be widened later without anybody being locked out in the meantime.
      "patients.read",
      "patients.update",
      // 20-U U5a — the "who is on now" board: whoever has to reach a doctor reads who is on. DECIDED
      // (the policy matrix: a roster READ costs nothing). Read only — drafting and publishing stay the MS's.
      "roster.read",
    ],
  },
  {
    roleKey: "doctor",
    permissions: [
      // ER lane 8 (#815) — mass casualty (Code Yellow): the MCI board, START / JumpSTART tags, the head count. README "Emergency mass casualty" prose.
      "er.mci",
      // ER lane 7 (#814) — call a code (Code Blue / Code Grey anywhere), the resuscitation record. README "Emergency codes" prose.
      "er.codes",
      // ER lane 1 (#808) — the tracking board (no money on it, decision 0058). README "Emergency arrival" prose.
      "er.board.view", "er.board.wall",
      // ER lane 2 (#809) — triage by ESI, vitals, bays and the ER doctor of record. README "Emergency triage" prose.
      "er.triage",
      // ER lane 3 (#810) — ER care: notes, STAT orders, the ER issue and doses, procedures, consent, calls, stabilised.
      // README "Emergency care" prose. No money behind it (0058).
      "er.care",
      // ER lane 4 (#811) — the MLC: open, addendum, countersign (a senior), intimation, custody. README "Emergency MLC" prose.
      "er.mlc",
      // ER lane 5 (#812) — decide, discharge with the summary, hand to a unit, refer out, LAMA, death. README "Emergency disposition" prose.
      "er.disposition",
      // DIET E4.4 (#736) — the doctor orders the diet, sets or lifts NPO, and reads the ward diet sheet and kitchen board.
      "diet.view", "diet.order", "diet.npo", "diet.clinical.view",
      // IPD ADMISSION E1.2 (#719) — a doctor advises admission (raises the request); answers carry no money (0058).
      "ipd.admit.request",
      // ICU IC-1 (#984) — a doctor raises an ICU request (ER, ward, OT) and reads the ICU station. README "ICU core" prose.
      "icu.view", "icu.request",
      // PASSES E1.3 (#720) — a doctor's visitor ban: pause visitor passes with a reason, and lift it.
      "passes.pause",
      // MEDICAL CAMPS (#1156, decision 0103) — see the README's "Medical camps" paragraph.
      "camps.read",
      "camps.consult",
      "opd.masters.read",
      "opd.appointments.read",
      "opd.visits.read",
      "opd.vitals.record",
      // VD-1 T4 — the doctor already reaches every reading through `opd.consult`
      // (`patientVitalsHistory`); this grant is what lets the same screens use the CHEAP one-row
      // pre-stage instead. Granted for symmetry rather than reach: a permission held by the bay
      // and not by the clinician it hands to is a permission somebody will widen the wrong way.
      "opd.vitals.history.read",
      "opd.queue.read",
      "opd.queue.operate",
      "opd.consult",
      // PLAN 16a / DD10, 2026-08-26. The spec's words are "read for any prescriber": the consult
      // screen's formulary autocomplete (T6) sets the `medicineId` that turns a free-text line into
      // a checked one, and a doctor who cannot read the formulary gets the legacy substring allergy
      // check and nothing else. READ ONLY — the master is curated at the pharmacy, not the desk.
      "formulary.read",
      /**
       * PLAN 07d T5 / DD6 — ONE of the two grants DD6 names, and only one. `tariff.read` lets the
       * cockpit browse the priced service catalogue so a doctor can advise tests WITH their prices
       * (DD4) — which is the question a patient actually asks at the chair, and which the doctor
       * currently cannot answer without walking to the counter.
       *
       * **`materials.stock.read` IS DELIBERATELY NOT GRANTED HERE.** DD6 names both, but it belongs
       * to T3/T4 — the drug-availability panel — and those are GATED on owner item O-1: zero
       * `formulary_medicines` are seeded and the `pharmacy` role has no holders, so the panel would
       * ship as a well-built empty box. Granting the permission ahead of the feature would mint
       * authority that reaches nothing, which is exactly the state `NOT_YET_MODELLED` exists to
       * make visible rather than to hide.
       */
      "tariff.read",
      // ═══ GROUP B, owner ruling 2026-08-26 — THE SHARPEST ROW IN THIS FILE ═══
      //
      // THE DOCTOR COULD NOT READ A PATIENT RECORD, AND THAT INCLUDED THE ALLERGY LIST.
      //
      // `opd-consult.tsx` fetches `GET /patients/:id` and `GET /patients/:id/allergies` to render
      // the consultation panel; both are `@RequirePermission("patients.read")`. This role held
      // seven `opd.*` strings and no `patients.*` at all, so BOTH CALLS ANSWERED 403 — measured
      // against production 2026-08-26, where all three active doctors returned
      // `has patients.read: false`. A doctor prescribing without the allergy register is the
      // failure mode the whole formulary safety layer is being designed to prevent, and it was
      // live.
      //
      // Owner ruling 7 gave `patients.read` + `patients.update` to the two desk roles and to
      // `vitals_desk` "for quick allergies" and stopped there — the omission is visible in that
      // ruling's own shape: every role that touches the patient BEFORE the doctor got it, and the
      // doctor did not.
      //
      // `patients.update` rides along for the same reason it went to `vitals_desk`: `POST
      // /patients/:id/allergies` is gated on it, and an allergy discovered DURING a consultation
      // is the single most valuable moment to record one. `patients.register` deliberately stays
      // with the desk — a doctor does not create the record, they act on it.
      "patients.read",
      "patients.update",
      /**
       * ═══ PLAN 17 T2 / DD16 — THE DOCTOR ORDERS, AND THE DOCTOR READS ═══
       *
       * `advised_tests` (07d) is a SUGGESTION the counter converts; this is the doctor placing the
       * order themselves. Both halves of the gate are granted together — `orders.place` is useless
       * alone by design (`placeOrder` requires the kernel permission AND the kind's own, so holding
       * one makes a pharmacist no imaging requester) and `lab.orders.place` is unreachable without
       * it.
       *
       * **`lab.results.read` is the safety grant of this whole phase.** DD6's interlock holds a
       * PRINTED report until a self-pay balance settles; it never holds a clinician's read, and
       * `listResultsForEncounter` returns verified results for an unpaid order (T7 A3). That rule
       * needs a permission the doctor can hold WITHOUT being able to key or sign a result, which is
       * why `lab.results.read` is separate from `.enter` and `.verify`.
       *
       * `orders.cancel` rides with them: the doctor who ordered a test is the person who calls it
       * off, and phase 0 parked that string for "the departmental decision" this plan now makes.
       */
      "lab.orders.place",
      "lab.results.read",
      "lab.catalogue.read",
      "orders.place",
      "orders.read",
      "orders.cancel",
      /**
       * ═══ PLAN 18a T2 — THE REFERRING CLINICIAN'S HALF, AND THE ROLE IS `doctor` ═══
       *
       * §5 T2's role sketch names this role `consultant`. **There is no `consultant` role in this
       * repository** — the treating clinician has been `doctor` since Plan 02, it is the key the
       * imaging workflow's own transitions name (`scheduled → cancelled`, `open → satisfied`), and
       * `lab.orders.place` was granted here rather than to an invented sibling for the same reason.
       * Declaring a second clinician role would split every future grant across two keys and make
       * "can the treating doctor do this?" a question with two answers. **DECIDED: grant to
       * `doctor`; recorded as finding F10.**
       *
       * `radiology.reports.read` and not `radiology.worklist.read`: the doctor reads the REPORT of
       * the patient in front of them. The worklist is a departmental queue and, per DD11, a
       * confidentiality-bearing one — a doctor browsing every scan in the hospital is exactly the
       * read the alias rules exist to prevent.
       */
      "radiology.orders.place",
      "radiology.reports.read",
      /**
       * FD-30 / owner ruling 2026-09-12 — the doctor holds the SCRIBE'S key as well, and that is a
       * decision rather than a convenience. `RequirePermission` takes exactly one string, so the
       * read and discard routes — which BOTH seats need — are gated on `opd.prescription.draft`
       * alone; guarding them on `opd.consult` instead would shut out the person who wrote the slip.
       * The pair is therefore made here. It grants the doctor nothing they could not already do:
       * `opd.consult` is the whole prescribing surface, and drafting is strictly less than issuing.
       */
      "opd.prescription.draft",
      // PHARMACY STAGE D1 — a doctor who sees a reaction reports it to the ADR register (PvPI form); the
      // allergy it writes blocks the drug on the next prescription. DEFAULT — owner may change.
      "pharmacy.adr.record",
      // PHARMACY STAGE D2 — a doctor who catches a medication error or near miss logs it (blame-free: the
      // log shows the role, the name only to the reviewer). DEFAULT — owner may change.
      "pharmacy.incidents.record",
      // 20-U U5a — the "who is on now" board: whoever has to reach a doctor reads who is on. DECIDED
      // (the policy matrix: a roster READ costs nothing). Read only — drafting and publishing stay the MS's.
      "roster.read",
      // IPD DISCHARGE E3.2 (#730) — declares and cancels fit, writes and signs the summary, records a death or a LAMA; never the bill (0058); README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.discharge.declare", "ipd.discharge.exit",
      // IPD FAMILY E3.3 (#731, decision 0072) — sets the condition word the family sees and turns the family link off for a sensitive admission; README "IPD family link" prose.
      "ipd.condition.set",
      // IPD NURSING E4.1 (#733) — reads the nurse station and the nursing chart, records vitals on a round, and acknowledges an
      // early-warning alert (G7 counts a doctor's acknowledgement); README "IPD nursing" prose.
      "ipd.nursing.view", "ipd.vitals.record", "ipd.ews.respond",
      // IPD ROUNDS E4.2 (#734) — the rounds list and round page, sign / co-sign a round, cross-consults; inpatient orders
      // (drugs; lab and imaging through the ordering door). Clinical, no money (0058); README "IPD rounds" prose.
      "ipd.round.sign", "ipd.order.place",
      // WM-2 (#983, decisions 0089 / 0091) — a restraint is a doctor's order and review. README "Ward safety" prose.
      "ipd.restraint.order",
      // IPD eMAR E4.3 (#735) — reads the MAR (what was given, held, refused) and holds a dose by instruction; signs verbal
      // orders with `ipd.order.place`. README "IPD eMAR" prose.
      "ipd.emar.view",
    ],
  },
  /**
   * ═══ THE OPD DOOR SCRIBE — OWNER, 2026-09-12 ═══
   *
   * *"Sometimes doctors have so tight schedule that they fail to enter his observation on the
   * operating system. They just write manually by pen on the prescription slip. So we must give
   * access to a staff who could enter details on behalf of doctor or after the doctor consulted."*
   *
   * The seat outside the OPD room: it captures the paper, transcribes what the doctor wrote into a
   * DRAFT for the doctor to tap, and raises the lab and imaging orders the slip carries.
   *
   * ═══ WHAT IT CANNOT DO, AND WHY EACH ABSENCE IS DELIBERATE ═══
   *
   *   · **`opd.consult` — NO.** This is the whole point of the owner's ruling. A draft becomes a
   *     prescription only through the treating doctor's own tap; `requireTreatingDoctor` refuses
   *     this seat even if the permission were granted, and the permission is withheld as well so
   *     the refusal is never the only thing standing between a clerk and a prescription.
   *   · **No `pharmacy.*`.** The dispense queue enqueues from an issued prescription; there is no
   *     door here to hold open.
   *   · **No `lab.results.*` and no `radiology.gates.satisfy`.** Placing an order is not reading a
   *     result and is certainly not recording that a patient is not pregnant — the same separation
   *     `radiology_receptionist` already draws in this file, drawn the same way.
   *   · **No billing.** `lab_reception` bills at order time because it IS the lab counter; this
   *     seat stands at the OPD door and the money is taken at the counter it hands to.
   *
   * `patients.update` is granted for one reason the owner named on the same day: an allergy written
   * on the slip in pen must be recordable by the person reading that slip.
   *
   * ═══ 2026-10-06 — WHAT CHANGED, AND WHAT DID NOT ═══
   *
   * The owner's later ruling (see `opd.consult.paper` below) makes this seat the one that types the
   * doctor's medicines AND tests and, by doing so, marks the visit consulted — no tap from the
   * doctor stands between the paper and the pharmacy any more (ruling A). The first bullet above
   * is therefore read as it was written and no wider: this seat still holds no `opd.consult`, still
   * cannot start, note or complete a consultation as a doctor, and still names no prescriber (the
   * visit's own doctor is read from the visit). What it CANNOT do, now stated in code rather than
   * by absence: clear a safety warning. A typed line that raises one is held for the doctor
   * (`modules/opd/paper-consult.ts`), and `issuePrescription` refuses any override on this road.
   */
  {
    roleKey: "opd_scribe",
    permissions: [
      "opd.prescription.draft",
      /**
       * FD-31 / owner ruling 2026-09-12 — the desk's MODE B key. With it this seat can send a
       * prescription the doctor wrote in pen straight to the pharmacy queue; without it the seat
       * can only draft and wait for a tap that, in a hospital with no assistant to spare, never
       * comes. The control it trades away is recovered at the pharmacy, not abandoned: the
       * dispense refuses to bill until a pharmacist cross-confirms the slip.
       */
      "opd.prescription.transcribe",
      // The visit is the thing being transcribed against, and the queue says who has been seen.
      "opd.visits.read",
      "opd.queue.read",
      "opd.masters.read",
      // Re-print the slip being captured: the same grant, for the same reason, as the cashier's.
      "opd.paper.reprint",
      "patients.read",
      "patients.update",
      /**
       * The two departments the slip names. `lab.desk.operate` rather than `lab.orders.place` alone
       * because that is the string the lab's own placement route is guarded on (`lab-desk.controller`)
       * — measured, not assumed; the pair is what `lab_reception` holds and it is what works.
       * `orders.place` rides with both: `placeOrder` requires the kernel key AND the kind's own, by
       * design, so holding one makes this seat no imaging requester by accident.
       */
      "lab.desk.operate",
      "lab.orders.place",
      "lab.catalogue.read",
      "radiology.orders.place",
      "radiology.definitions.read",
      "orders.place",
      "orders.read",
      /**
       * ═══ OWNER RULING 2026-10-06 — THE SCRIBE TYPES THE DRUGS AND THE TESTS, AND THAT CLOSES THE VISIT ═══
       *
       * *"We already have 'Desk Scribe' module. Let's enable it to type the drugs as well as lab
       * tests … will mark the patient as Consulted even if the doctor hasn't … operated dashboard."*
       *
       * `opd.consult.paper` is the closing grant (ruling B: the slip desk and the desk scribe).
       * The two reads beside it are what typing needs and nothing more: `formulary.read` is the
       * medicine typeahead the doctor's own screen uses, so the scribe picks a catalogue medicine
       * and the safety checks can see its salts; `tariff.read` is the price list the doctor's
       * screen snapshots an advised test from. Neither writes anything.
       */
      "opd.consult.paper",
      "formulary.read",
      "tariff.read",
    ],
  },
  /**
   * ═══ THE SLIP DESK — OWNER RULING 2026-10-06 (B) ═══
   *
   * *"B) Yes, the slip desk and Desk scribe."* — the two seats that may mark a visit consulted from
   * the doctor's paper. The slip desk had no role of its own: `/opd/slips` opens on
   * `patients.update`, which the front office, the vitals bay, the lab counter and MRD all hold,
   * and the owner's ruling is narrower than that. So the seat gets a role, and the role is the
   * smallest thing that works the desk: find today's visit, read the person back, photograph the
   * page, re-print a slip — and `opd.consult.paper`, which is the point of it.
   *
   * It cannot type a prescription (`opd.prescription.transcribe` is the scribe's), open or abandon a
   * visit, take money or read a result. A person who does both jobs holds both roles.
   */
  {
    roleKey: "opd_slip_desk",
    permissions: [
      "opd.consult.paper",
      "opd.visits.read",
      "opd.queue.read",
      "opd.masters.read",
      "opd.paper.reprint",
      "patients.read",
      "patients.update",
    ],
  },
  {
    roleKey: "opd_admin",
    permissions: [
      "opd.masters.read",
      "opd.masters.manage",
      "opd.config.manage",
      "opd.counter.flow.manage", // RC-1 T2 — the admin who edits the whole config can also flip the flow
      "opd.appointments.read",
      // Owner ruling 2026-08-23: the OPD masters administrator DRAFTS workflow definitions.
      // Drafting only — the SoD pair `workflow_drafter_activator` forbids the same person
      // activating what they drafted, so `.activate` deliberately lives on `owner` instead.
      "workflow.definitions.draft",
      "workflow.definitions.read",
      // ── PLAN 13 / DD14, 2026-08-26 — the registry is read by the role that reads rooms today ──
      //
      // `resources.read` guards the three registry read routes (tree, board, history). It lands on
      // `opd_admin` and NOWHERE ELSE, and that is a minimum-authority choice rather than a
      // conservative one: this role already holds `opd.masters.read` and `opd.masters.manage`, so
      // it already reads and writes the room book. After T6 those rooms ARE registry rows. Granting
      // the registry read to the role that could already see the same data creates NO NEW
      // AUTHORITY — 16a DD10's posture, and the reason this line needs no owner ruling.
      //
      // THERE IS NO `resources.manage`, deliberately (DD14). Master writes for rooms keep going
      // through the `opd.masters.manage`-guarded OPD routes, which now delegate into the registry;
      // the first module that needs a registry WRITE route declares and mounts its own permission
      // with it. A `manage` string declared here would be held by somebody and reach nothing, which
      // is the trap on line 160 seen from the other side.
      "resources.read",
      // 20-U U5a — the "who is on now" board: whoever has to reach a doctor reads who is on. DECIDED
      // (the policy matrix: a roster READ costs nothing). Read only — drafting and publishing stay the MS's.
      "roster.read",
    ],
  },
  /**
   * The kiosk TV account. 18-S RS3 adds the imaging hall board beside the OPD token board: the same
   * account drives the TV in either waiting hall, and both boards show tokens (imaging: token plus
   * first name and initial) and nothing else. Spec #1068 adds the pharmacy's pickup board: tokens only.
   */
  // ER review (2026-10-15) — the ER wall screen (`er.board.wall`: initials or the alias, no UHID, no police chip).
  // Spec #1068 — and the pharmacy's waiting-area pickup board (`pharmacy.display.read`: tokens only).
  { roleKey: "display", permissions: ["opd.display.read", "radiology.display.read", "er.board.wall", "pharmacy.display.read"] },
  {
    roleKey: "pharmacy",
    permissions: [
      // MEDICAL CAMPS (#1156, decision 0107) — the camp's medicines: issue to the camp, give with batches, bring back.
      "camps.dispense",
      "opd.prescriptions.verify",
      // GROUP B, 2026-08-26. `verifyPrescriptionQr` hands back the lines and a patient SUMMARY and
      // no allergies at all, so a pharmacist scanning an e-Rx could read what was prescribed and
      // never what the patient reacts to. Dispensing is the last gate before the drug reaches the
      // person; it is the wrong place to be blind.
      //
      // READ ONLY, deliberately. The allergy REGISTER belongs to the clinicians who examine the
      // patient — `patients.update` stays with the desk, vitals and the doctor. The `vitals_desk`
      // precedent applies: a narrow grant can be widened later without anybody being locked out in
      // the meantime, and the reverse is not true.
      "patients.read",
      // ── PLAN 16a / DD10, 2026-08-26 — the formulary is curated HERE and nowhere else ──
      //
      // The spec says "pharmacist-gated", twice (§1.1): a mined composition reaches a live table
      // only when a pharmacist admits it, one item at a time. All three strings therefore land on
      // this role, and `formulary.read` is on `doctor` as well because prescribing consumes the
      // master that dispensing curates.
      //
      // THIS GRANTS LIVE AUTHORITY TO NOBODY TODAY, and that is measured rather than hoped:
      // `pharmacy` is one of the three roles this script creates with grants and no holders (see
      // the header). The grant is a door that opens the day a pharmacist account exists — which is
      // the right order, because the alternative is a formulary nobody may curate.
      "formulary.read",
      "formulary.manage",
      "formulary.staging.review",
      // ── PLAN 14 / DD11, 2026-08-27 — THE PHARMACIST IS THE QC SIGNATORY FOR DRUGS ──
      //
      // `materials.grn.qc` is the VERDICT half of DD8's two-stage gate: a storekeeper captures what
      // came off the lorry so the lorry can leave, and somebody competent to judge a drug decides
      // whether it may go on a shelf. Doc 09 §7's "who signs what" gives that signature to the
      // pharmacist for drug classes, and `storekeeper` deliberately does NOT hold it.
      //
      // The two READ halves come with it for a reason that is about this repo rather than about
      // the ward: `pharmacy` already curates the formulary (16a, above), and an item is the shelf
      // side of a medicine. A curator who can see `Crocin 500mg tablet` in `formulary_medicines`
      // and cannot see that it is stocked as `CROC500` in three stores is curating half a fact.
      // `materials.stock.read` is what makes a QC verdict informed — "we already hold 4,000 of
      // these, expiring in March" is the context in which accepting short-dated stock is decided.
      //
      // NOT `materials.items.manage`: registering an item is a master-data act with an HSN code and
      // a GST rate on it, and it belongs to `materials_head`. Read here, write there.
      "materials.items.read",
      "materials.stock.read",
      "materials.grn.qc",
      // THE TRANSFER SCREEN (2026-09-17) — the dispensary acknowledges what the stores sent to its
      // shelf; `receiveStock` refuses the issuer and anyone who does not keep the destination.
      "materials.stock.receive",
      // PLAN 16c T1 — THE DISPENSING COUNTER, +11. The four `pharmacy.*` strings are the counter's
      // own; `orders.place/read/cancel` because the claim PLACES the `medication` order (D1, the
      // `lab_reception` shape); and the four billing strings `lab_reception` holds for the same
      // reason — a department counter that bills at the window issues the invoice itself (S3).
      // `billing.credit.extend` came later (gap A3b, below), as the right to ASK the owner — never to extend.
      "pharmacy.dispense.place",
      "pharmacy.dispense.read",
      "pharmacy.dispense.scheduled",
      "pharmacy.sale_items.manage",
      // PHARMACY P2 — the register of pharmacists: the pharmacist in charge files a colleague's state
      // council registration. `recordPharmacistRegistration` refuses one's own whatever this says.
      "pharmacy.pharmacists.manage",
      // PHARMACY P9 — the Schedule H1 register, read and printed for an inspector. The pharmacist's:
      // it lists patients by name and what they were given.
      "pharmacy.register.read",
      // SPEC #1070 — correct a posted bill's non-money details (an outside prescriber, the collector, a remark, the
      // message's phone) within 30 days, with a reason. A prescriber on a Schedule H/H1 bill needs the in-charge,
      // who did not sell it (asserted in `bill-correction.ts`). DECIDED in the approved spec.
      "pharmacy.bills.correct",
      // 14c — a pharmacist may count the main store; the counter's own store is theirs and is refused.
      "materials.counts.perform",
      // PHARMACY PARITY P2 — the pharmacist (the in-charge holds `pharmacy` too) raises the counter's
      // purchase orders and sets its min / reorder / max. DEFAULT — owner may change. The approval is
      // not theirs: the kernel routes it to materials_head, or the owner above the limit.
      "materials.po.raise",
      // PHARMACY PARITY P3 — the pharmacist (and the in-charge, who holds this role too) enters the
      // supplier's bill from the GRN the agent prefilled. DEFAULT — owner may change. Accepting a
      // difference, and paying, are not theirs.
      "materials.bills.manage",
      // PHARMACY PARITY P4 — the pharmacist drafts (or has the agent draft) the return of expired,
      // near-expiry, recalled or damaged stock to its supplier, and dispatches an approved one with
      // our debit note. DEFAULT — owner may change. Approving it is the head's, never the drafter's,
      // and whoever approved it never dispatches it (`return_approver_dispatcher`).
      "materials.returns.manage",
      // PHARMACY P5 — a paid dispense that cannot be collected: the counter that issued the invoice
      // credits it and REQUESTS the refund. The payout stays the cashier's, behind billing's approval.
      "billing.credit_note.issue",
      "billing.refund.request",
      // GAP A3b (owner ruling 2026-09-28: "nobody can issue credit except owner", whole hospital) — this
      // is the right to ASK the owner (`POST /billing/credit-requests`) and to bill against the owner's
      // GRANTED approval for that exact amount. It extends no credit on its own: `issueInvoice` refuses
      // every credit remainder without the owner's grant.
      "billing.credit.extend",
      // PHARMACY P19 — the walk-in counter: sell, and register the customer who has no UHID yet.
      // `sellRetail` asserts `patients.register` itself, and only on the branch that registers.
      "pharmacy.retail.sell",
      "patients.register",
      // PHARMACY P20 — a pharmacist enters the paper dispenses written while the screens were dark.
      "pharmacy.downtime.enter",
      // PHARMACY P6 — the controlled-drug cabinet: the pharmacist on duty holds a key (hands a narcotic or
      // Schedule X line over, receives into the cabinet, counts it) and witnesses a colleague's movement —
      // never their own (`narcotics_issuer_witness`). DEFAULT — owner may change.
      "pharmacy.ndps.custody",
      "pharmacy.ndps.witness",
      // PHARMACY P6 (patient messages) — the pharmacist at the window asks the patient and records, in one tap,
      // whether they want refill reminders, a stop to all messages, the channel and the language. DEFAULT —
      // owner may change.
      "pharmacy.messages.consent",
      "orders.place",
      "orders.read",
      "orders.cancel",
      "billing.invoice.issue",
      "billing.invoice.read",
      "billing.receipt.record",
      "billing.session.own",
      // PHARMACY STAGE D1 — the pharmacist reports a suspected adverse drug reaction (the PvPI form); the
      // report writes the patient's allergy in the same transaction. DEFAULT — owner may change.
      "pharmacy.adr.record",
      // PHARMACY STAGE D2 — the pharmacist logs a medication error or near miss from the desk line's ⋯ menu.
      // DEFAULT — owner may change.
      "pharmacy.incidents.record",
      // PHARMACY STAGE D3 — the pharmacist reads the fridge at 09:00 and 17:00 IST (current, min, max); an
      // out-of-range reading holds the store's cold batches. DEFAULT — owner may change.
      "pharmacy.coldchain.record",
      // PHARMACY STAGE D4 — the pharmacist checks the counter's own emergency tray and restocks a deficient one from
      // PHARM-OPD (the shelf the pharmacy keeps). DEFAULT — owner may change.
      "pharmacy.trays.check",
      // IPD DISCHARGE E3.2 (#730) — sees the discharge desk and confirms its own department's charges; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.discharge.confirm",
      // IPD eMAR E4.3 (#735) — the inpatient pharmacist: verify (allergy, interaction, dose, duplicate), issue to the ward with
      // patient labels, take returns back; README "IPD eMAR" prose.
      "ipd.emar.view", "ipd.emar.verify", "ipd.emar.issue",
    ],
  },
  {
    roleKey: "cashier",
    permissions: [
      // ER lane 6 (#813) — the ER bill desk. README "Emergency bill" prose.
      "er.bill",
      // IPD CHARGES E2.1 (#725, decision 0072) — the interim bill; README "IPD running bill" prose. Never a doctor (0058).
      "ipd.bill.view",
      // IPD BILL DESK E2.3 (#727, decision 0072) — the exceptions-only bill desk and its deposit_low card; README "IPD bill desk" prose. Never a doctor (0058).
      "ipd.billdesk.view",
      "billing.invoice.issue",
      "billing.invoice.read",
      "billing.credit.extend",
      "billing.receipt.record",
      "billing.credit_note.issue",
      "billing.refund.request",
      "billing.refund.pay",
      "billing.session.own",
      // PLAN 09 / DD18 — the counter that ISSUES THE INVOICE is the one that must recognise the
      // card at the moment of billing, because a benefit not applied then cannot be applied
      // afterwards without a credit note, an approval and a queue (§1's ordering argument).
      "membership.instrument.read",
      "membership.instrument.recognise",
      "membership.grace_honor.request",
      /**
       * ═══ FD-25 / OWNER RULING 2026-09-04 — THE CASHIER'S SEAT, AND THE 403 IT HAS BEEN HITTING ═══
       *
       * Two of these close a defect that is LIVE on the deployed system, and two are what the
       * redesigned `/billing` seat needs to name the person it is billing.
       *
       * `tariff.read` — THE LIVE ONE. `billing-counter.tsx`'s line editor calls `listServices()` →
       * `GET /tariff/services`, which is `@RequirePermission("tariff.read", "hospital")`. Neither
       * `cashier` nor `billing_manager` held any `tariff.*` string; the only holders in the whole
       * model were `doctor`, `owner` and `tariff_editor`. So nobody who actually works the billing
       * counter could read the service catalogue their own screen searches — a cashier who typed
       * two characters into the line editor got a 403 and no explanation.
       *
       * `patients.read` — THE ONE THAT IS LAW, AND IT IS AN OWNER RULING FOR THAT REASON.
       * `billing.controller.ts` documents, in the codebase's own words, that the cashier holds no
       * `patients.read`. Widening who may read patient identity is a DPDP question, which
       * `CLAUDE.md` reserves to the owner alongside money and procurement — so it was put to them
       * as a ruling and not decided here. Ruled YES on the standard Indian-corporate-hospital
       * argument: the cashier already has the patient standing at the window and reads their name
       * off the bill they are handing over. A counter that can take a person's money and not say
       * whose bill it is showing is not safer, it is only less accountable.
       *
       * ═══ CLOSE PASS 1 — TWO STRINGS REMOVED, BECAUSE I GRANTED MORE THAN WAS RULED ═══
       *
       * This block originally carried FOUR strings. The owner ruled on TWO — `patients.read` and
       * `tariff.read`. `opd.visits.read` and `opd.visits.open` were added here on my own reasoning,
       * and two independent reviewers found the reasoning wrong on both counts:
       *
       * `opd.visits.read` was justified as "resolving `?encounterId=` to a person is an
       * `opd.visits.*` read". It is not: `billing-counter.tsx` imports NOTHING from `opd-api`, and
       * the fee quote it calls — `GET /billing/visits/:id/fee-quote` — is guarded on
       * `billing.invoice.read`, which this role already held. The string bought nothing and opened
       * `GET /opd/patients/:id/timeline` (the patient's whole OPD history),
       * `GET /opd/visits/:id/vitals` and `GET /opd/visits/:id/prescriptions` — drug names.
       *
       * `opd.visits.open` was justified as FD-24's print pair. Also wrong, and worse: the ONLY
       * caller of `listPrintJobs`/`reprintJob` in the tree is `screens/desk-one/stages.tsx`, which
       * is `/counter` and is `front_office`. No cashier screen has a print rail. Meanwhile the
       * string guards ten routes on `opd-visits.controller.ts` including `POST /opd/walk-in`,
       * `/visits/:id/abandon`, `/visits/:id/re-enter` and — the one that matters most at a money
       * seat — `POST /opd/visits/:id/reclassify`, which changes the consult fee band. Granting it
       * would have let one actor lower a fee and then collect it, and FD-18's reasoning that
       * reclassify is safe BECAUSE the seat that opens a visit is the one that corrects it stops
       * being true the moment the money seat holds the string.
       *
       * The rule this breaks is not a subtle one: a ruling authorises what it authorises. If the
       * print rail ever reaches this seat, the grant is a fresh question with a fresh answer.*/
      "tariff.read",
      "patients.read",
      /**
       * ═══ FD-27 — THE PRINT RAIL REACHED THIS SEAT, AND THIS IS THAT FRESH ANSWER ═══
       *
       * Owner, 2026-09-06: *"A user with Billing permission don't have any way to print the OPD
       * prescription (A4 size) … if the patient comes back saying he lost the bill and OPD
       * prescription page … can he print it again?"* They are right, and the block above is exactly
       * why: the cashier could not call `GET /print/jobs` or `POST /print/reprint` at all.
       *
       * The answer is NOT to give back `opd.visits.open`. Everything the reviewers said about it is
       * still true — it still opens `POST /opd/visits/:id/reclassify`, and one actor lowering a
       * consult fee and then collecting it is still the hole it was. `opd.paper.reprint` is a new,
       * narrower string that authorises re-queueing a document ALREADY produced for a visit and
       * nothing else: no open, no abandon, no re-enter, no reclassify. The SoD argument survives
       * intact and the patient gets their paper back.
       */
      "opd.paper.reprint",
      // IPD DISCHARGE E3.2 (#730) — confirms billing last, composes and settles the final bill, issues the gate pass; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.discharge.confirm", "ipd.discharge.bill", "ipd.gate.pass",
    ],
  },
  {
    roleKey: "billing_manager",
    permissions: [
      // CN-1 CANTEEN (#977, decision 0088) — finance's canteen acts: staff meal rules and cards, the till variance, the
      // caterer's rent, the deduction list, and deciding family meals. README "Canteen" prose.
      "canteen.finance", "canteen.view",
      // LD-2 (#979, decision 0092) — finance approves, edits or rejects a laundry vendor's recovery (never its own); README "Vendor laundry" prose.
      "linen.recovery.approve",
      // ER lane 6 (#813) — the ER bill desk. README "Emergency bill" prose.
      "er.bill",
      // IPD ADMISSION E1.2 (#719) — the TPA desk sits in billing: the manual authorisation record.
      "ipd.payer.manage",
      // IPD CHARGES E2.1 (#725) — the interim bill, and the reversal line against a wrong charge (never an edit).
      "ipd.bill.view", "ipd.charges.reverse",
      // IPD BILL DESK E2.3 (#727, decision 0072) — the exceptions-only bill desk and its deposit_low card; README "IPD bill desk" prose. Never a doctor (0058).
      "ipd.billdesk.view",
      // IPD PAYER E2.2 (#726, review 11) — the letter's money terms (room-rent cap, co-pay) and the non-payables list.
      "ipd.payer.terms",
      /**
       * PLAN 17 T2 / DD6 — **THE INTERLOCK'S OVERRIDE, AND IT LIVES HERE RATHER THAN IN THE LAB.**
       *
       * A held report is a self-pay balance the hospital has not collected. Releasing it anyway is
       * a decision to carry that receivable, which is this office's decision and not the
       * pathologist's — and the pathologist is the person standing in front of the patient asking.
       * The approval type `lab_release_unpaid` names this same role as its approver, so the ask and
       * the answer are the same desk by design.
       *
       * **The release writes no credit note and moves no dues row** (T7 A4): the money was already
       * a receivable before it and is the same receivable after. A release that quietly wrote off
       * the balance would make the interlock a discount mechanism, which is 02 O-1's opposite.
       */
      "lab.reports.release_unpaid",
      /**
       * PLAN 18a T2 — the imaging BILL-DECISION queue (T7). A repeat scan, a contrast escalation
       * and an abandoned acquisition each raise a question that is only ever answered in money:
       * does the patient pay for the second film? That is this office's decision for the same
       * reason the release above is, and `radiology_receptionist` holds it too because the desk
       * settles the ordinary case at the counter without a queue.
       */
      "radiology.bill_decisions.manage",
      /**
       * ═══ PLAN 07b O-1, ANSWERED BY THE OWNER 2026-08-29: THE BILLING MANAGER COVERS ═══
       *
       * A paise mismatch at close moves a cashier session to `closing` and locks that person out of
       * ALL counter work until a `billing_manager` grants a variance approval. Under ruling R-4 —
       * ONE staffer on the counter, because traffic is low — that closes registration and
       * visit-opening too, not just billing. It closes the hospital's front door.
       *
       * The control is correct and stays. What O-1 asked was **who covers**, and whether they hold
       * counter standing or are granted it at the moment. The owner named `billing_manager`, and
       * the seven strings below are STANDING rather than a temp-role grant for one reason: the
       * counter is DOWN while the cover is arranged. A cover that first needs a `duty_manager` to
       * be on site at 21:00 to grant a temp role is a cover that exists on paper.
       *
       * ═══ WHY THESE SEVEN AND NOT `front_office` + `cashier` WHOLESALE ═══
       *
       * They are exactly what `counter-desk.tsx` calls to work one walk-in end to end: the
       * department list, the queue summary, patient search, the walk-in (which asserts
       * `patients.register` inside the service — the stacked-decorator finding), the fee quote, the
       * invoice, and the manager's OWN drawer. `billing.credit.extend` is DELIBERATELY NOT among
       * them: a credit-extended invoice is a billing exception, this role approves billing
       * exceptions, and a stopgap cover has no business creating one it could then approve.
       *
       * ═══ THE SoD CONTROL THAT MATTERS STILL HOLDS, AND IT WAS CHECKED ═══
       *
       * `assertNotSodPair(REQUESTER_APPROVER_PAIR, requester, actor)` in
       * `kernel/approvals/decisions.ts` compares the two PEOPLE on one item, not the roles a person
       * holds. So a manager covering a counter still cannot approve their own variance — which is
       * the whole reason the lockout exists. Holding both roles is not the violation; acting on
       * both sides of one approval is, and that is refused in its own transaction with a
       * `sod.violation_blocked` row.
       */
      "opd.masters.read",
      "opd.queue.read",
      "patients.read",
      "patients.register",
      "opd.visits.open",
      "billing.invoice.issue",
      "billing.session.own",
      "billing.invoice.read",
      "billing.allocation.reverse",
      "billing.session.read",
      "billing.recon.upload",
      "billing.reports.read",
      "billing.config.write",
      "billing.eie.mark",
      // The billing table's last cell is `approvals.requests.read` / `.decide` — TWO permissions
      // from a DIFFERENT manifest, written as one shorthand. `billing_manager` is the
      // `approverRole` on all five billing approval types, so it needs the generic approvals pair.
      "approvals.requests.read",
      "approvals.requests.decide",
      // PLAN 09 / DD18 — approving a grace-honor belongs with the role that already approves every
      // other billing exception, and it is the ONLY membership string this role gets. It is not
      // given `membership.instrument.read`: the approval carries its own subject, and minting a
      // read of every member's instrument to authorise one exception is authority nobody asked for.
      "membership.grace_honor.approve",
      // ═══ PLAN 15 / DD14, WITH A CORRECTION THE SPIKE FORCED (finding T2-d) ═══
      //
      // DD14 says *"`billing_counter` (existing) gains `ot.bill.compose`"*. **There is no
      // `billing_counter` role.** It is in no `ROLE_MODEL` row, no `OPD_ROLE_KEYS` entry and no
      // `LOCAL_ROLE_TITLES` key, and Spike Q3 confirmed production has none either — the counter is
      // `cashier` and its supervisor is `billing_manager`. Granting a string to a role that does
      // not exist would make `ot.bill.compose` a permission nobody can ever hold, which is the
      // exact `NOT_YET_MODELLED` failure this file was rewritten to make visible.
      //
      // It goes to `billing_manager` and NOT to `cashier`, deliberately. `composeDischargeBill`
      // does not take a typed amount: it reads the ledger, applies `min(tariff, MRP, ceiling)`,
      // allocates the deposit hold and can raise a refund request. That is the money act of the
      // whole phase, and it belongs with the role that already approves every billing exception,
      // not with the desk that takes the cash.
      "ot.bill.compose",
      // PHARMACY PARITY P5 — the billing office reads the pharmacy's registers, HSN summary and
      // GSTR-2B against the books (the accountant's work), but NOT its margin: cost and profit are
      // the owner's, the head's and the in-charge's. DEFAULT — owner may change.
      "pharmacy.reports.read",
      // PHARMACY PARITY P5 — the accountant's act: the TallyPrime export and the ledger names it uses.
      "pharmacy.tally.export",
      // IPD DISCHARGE E3.2 (#730) — confirms billing last, composes and settles the final bill, issues the gate pass; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.discharge.confirm", "ipd.discharge.bill", "ipd.gate.pass",
    ],
  },
  // ------------------------------------------------------------------------------------------
  // THE TWO GOVERNANCE ROLES (owner ruling 2026-08-23). Both keys are ALREADY declared by
  // `OPD_ROLE_KEYS` — the `opd_visit` definition names them in its Class A policy
  // (`definitions.ts` CHANGE_CLASS_POLICY.A) — and `seed:opd` creates them holding nothing.
  // Until this ruling they were role keys with no permission column anywhere, which is why
  // production carried an `owner` role with ZERO grants and no `medical_superintendent` at all,
  // and why runbook step 4 could not be performed by any account that existed.
  //
  // They grant DEFINITION-GOVERNANCE only, never `workflow.instances.*`: approving a change to
  // the OPD state machine and driving a patient through it are different authorities, and the
  // second one the OPD module exercises in-process rather than over HTTP.
  // ------------------------------------------------------------------------------------------
  {
    roleKey: "owner",
    permissions: [
      // MEDICAL CAMPS (#1156, decision 0103) — see the README's "Medical camps" paragraph.
      "camps.manage",
      "camps.read",
      // STORES S2a (#1112, decision 16) — the owner reads the Stores audit pack (every movement and signature).
      "stores.audit.read",
      // STORES S3 (#1113, decisions 5, 15, 16) — the control tower (its phone line "3 stuck · 4B, OT") and its spend tile.
      "stores.tower.read", "stores.spend.read",
      // STORES S4a (#1114, decision 16) — the asset register, every unit's passport, cost included.
      "stores.assets.read",
      // STORES S5a (#1115, decision 15) — sets the departments' month budgets beside finance (warned, never blocked).
      "stores.budget.manage",
      // STORES S6a (#1116, decision 8; ruling 0101 Q6) — releases a payment hold above ₹50,000, or when the materials
      // head is barred; the paying switches are the owner's by role (asked in the intent).
      "stores.holds.release",
      // LD-2 (#979, decision 0092) — the owner approves, edits or rejects a laundry vendor's recovery; README "Vendor laundry" prose.
      "linen.recovery.approve",
      // IPD BEDS E1.1 (#718, decision 0072) — the capacity board; README "IPD beds" prose.
      "ipd.beds.view",
      // IPD CHARGES E2.1 (#725, decision 0072) — the interim bill; README "IPD running bill" prose. Never a doctor (0058).
      "ipd.bill.view",
      // IPD BILL DESK E2.3 (#727, decision 0072) — the exceptions-only bill desk and its deposit_low card; README "IPD bill desk" prose. Never a doctor (0058).
      "ipd.billdesk.view",
      "workflow.definitions.approve",
      // The ACTIVATOR half of the two-key ceremony. `opd_admin` drafts; whoever holds `owner`
      // activates; `sod.ts`'s `workflow_drafter_activator` pair means they cannot be one person.
      "workflow.definitions.activate",
      "workflow.definitions.read",
      // ─── GROUP A, owner ruling 2026-08-26: the ACTIVATOR half of the tariff, too ───
      //
      // The price list had NO holder for any of its five strings: nobody could add a service or
      // publish a revision from a screen, and the README's own tariff section described a flow no
      // account could perform. `tariff_editor` below drafts; `owner` activates. That is the
      // workflow-definition ceremony applied to money, and it is deliberate rather than symmetric
      // by accident — a price list that one person can both write and publish is the single
      // control every revenue audit asks about first. `tariff_revision` already routes the
      // submission through `billing_manager` for approval, so the published version has three
      // hands on it.
      //
      // `tariff.read` rides along because activating a version you cannot open is not a ceremony,
      // it is a coin flip.
      "tariff.read",
      "tariff.versions.activate",
      // Rounding, GST posture and the pricing knobs. A configuration act over money, which is the
      // same authority class as activating a version.
      "tariff.config.manage",
      // Registering or editing an APPROVAL TYPE changes who may approve what, for every module at
      // once — the approvals engine's own governance. It belongs with the role that already holds
      // the activator key, and nowhere below it.
      "approvals.types.manage",
      // ─── THE APPROVALS SPINE, owner ruling R1 of 2026-09-20 ───
      //
      // The owner opened `/approvals` and reported: *"It lacks action button."* It does not. The
      // screen renders "you cannot decide this" wherever `approvals.requests.decide` is absent, and
      // this role held `approvals.types.manage` — the authority to define what an approval IS —
      // and neither of the two strings that let a person answer one. The role could write the rules
      // of a queue it could not open.
      //
      // R3 of the same day makes the owner the LAST RUNG of every money type's escalation ladder.
      // A last rung that cannot read the request is not a rung, so R1 is what makes R3 reachable:
      // the pair is granted together, or the ladder dead-ends one step below the top.
      //
      // THIS NARROWS THE 2026-08-26 MINIMUM-NECESSARY RULING, and the narrowing is deliberate. An
      // approval carries its subject's name, so deciding one means reading one. `patients.read`
      // itself is still NOT granted below — the approval carries its own subject, and the right to
      // decide about one patient is not the right to browse the register.
      "approvals.requests.read",
      "approvals.requests.decide",
      // ─── GROUP B, 2026-08-26: the owner can finally see the money ───
      //
      // This role held three `workflow.*` strings and could not open a single invoice, dues ledger
      // or daybook — the person who carries the hospital's financial risk had no read on its
      // revenue. These three are what the back-office and dues screens are gated on
      // (`billing.reports.read`, `billing.invoice.read`) plus oversight of cashier sessions
      // somebody else owns (`billing.session.read`, the same string `billing_manager` holds).
      //
      // `patients.read` IS DELIBERATELY ABSENT, and the absence is the ruling. The owner is an
      // administrative principal, not a clinical one: DPDP minimum-necessary and spec §14's
      // confidential-record posture both argue against a blanket clinical read for a role whose
      // job is governance and money. If the owner is ALSO a clinician on this deployment, that is
      // a second role assignment, visible on the admin screen, rather than a permission quietly
      // folded into this one.
      "billing.reports.read",
      "billing.invoice.read",
      "billing.session.read",
      /**
       * ═══ OWNER RULING 2026-09-14 — AND THE FIRST HALF OF IT IS A DEFECT, NOT A DECISION ═══
       *
       * This role held NO staff-report string at all. Not the read, not the drill. The person who
       * carries the hospital's risk could not open `/staff` — the same shape of gap GROUP B found
       * above, where the owner could not open an invoice, and found the same way: by someone asking
       * for a report and the measurement coming back empty.
       *
       * `staff.reports.read` is the figures. `staff.reports.history.full` is the horizon, unbounded,
       * because a governance question about a seasonal pattern is a multi-year question.
       *
       * `staff.reports.drill` IS DELIBERATELY ABSENT, on exactly the reasoning `patients.read`'s
       * absence above records: the drill returns PATIENT ROWS, the owner is an administrative
       * principal rather than a clinical one, and the 2026-08-29 ruling put that string with
       * `staff_auditor` and nobody else. The horizon widens how far back the owner may look; it
       * does not widen what they may look AT.
       */
      "staff.reports.read",
      "staff.reports.history.full",
      /**
       * THE OPD DAY REPORT — owner request and ruling 2026-09-19: the day by department, and each
       * department's patient list, on the letterhead and as a spreadsheet. Every department read is
       * logged (`day_report.patients_listed`).
       */
      "opd.reports.read",
      /**
       * PHASE R (R1) — THE ROSTER, to READ. The owner sees who is meant to be on; the owner does
       * not make the rota (the MS does), for the reason the owner does not write prescriptions.
       */
      "roster.read",
      /**
       * OWNER, 2026-10-09 — "nickname-Undo permission for owner role: yes".
       *
       * The Learning page in the staff app lists the medicine nicknames the suggestion system learned
       * this week; taking one back (and putting it back) rides `opd.masters.manage`, the gate the two
       * routes have carried since they shipped (decisions 0051, 0055). This role did not hold it, so
       * the owner's own list had no Undo. No existing owner grant means "decide what the suggestion
       * system has learned", so the routes' gate is NOT widened; the string is granted instead.
       *
       * IT OPENS MORE THAN THE UNDO, and that is said here rather than discovered: the same string
       * guards the rest of OPD masters — departments, rooms, doctors and their schedules and leaves,
       * the look-alike pairs, the voice settings, the vocabulary map. Acceptable: he is the owner.
       * `opd.masters.read` is NOT added (nothing on the phone needs it), nor `opd.config.manage`.
       * The grant is a capability only: seeding it writes one `role_permissions` row, flips no
       * clinical gate and switches nothing on — nickname learning stays off until its own switch.
       */
      "opd.masters.manage",
      // PHARMACY P17 — the Schedule H1 register, and its unredacted copy for an inspector: the
      // licensee answers for the register.
      "pharmacy.register.read",
      "pharmacy.register.read_sealed",
      // PHARMACY P19 — the retail licence is the licensee's document.
      "pharmacy.retail.manage",
      // PHARMACY PARITY P5 — the pharmacy office's reports, and what the pharmacy earns on what it
      // sells: the person who carries the money reads the registers, valuation, GSTR-2B and the
      // margin. Read-only. DEFAULT — owner may change.
      "pharmacy.reports.read",
      "pharmacy.reports.margin",
      // PHARMACY PARITY P5 — the TallyPrime export of the pharmacy's vouchers and its ledger names: the
      // books are the owner's. DEFAULT — owner may change.
      "pharmacy.tally.export",
      // PHARMACY P6 — the controlled-drug licences (RMI recognition, Form 20F) are the hospital's, and the
      // owner files them. DEFAULT — owner may change.
      "pharmacy.licences.manage",
      // PHARMACY P6 (patient messages) — the owner contracts the SMS / WhatsApp provider, so the owner may
      // record the ids its portals issue and read what was sent. DEFAULT — owner may change.
      "pharmacy.messages.manage",
      // STAFF ATTENDANCE (owner 2026-10-09: "The owner and College+hospital attandance committe can
      // access it inside their app") — everyone's attendance from the attendance machine, including
      // the machine-listed people who have no login here.
      "attendance.all.read",
      // COPILOT LEDGER E0.1 (decision 0064, owner-approved spec 2026-10-10) — the copilot's health
      // page: counts, routes and timings for a day. Aggregate only; it names nobody.
      "copilot.health.read",
      // COPILOT HALT E0.3 (plan, decision 0064; built overnight 2026-10-11, awaiting owner review) —
      // the owner throws and clears every halt, and is the ONLY one who may clear a global halt.
      "copilot.halt.set", "copilot.halt.clear", "copilot.halt.clear_global",
      // LAB NUMBERS (owner 2026-10-13, #768) — the lab's counts and turnaround times. Aggregate only; names nobody.
      "lab.metrics.read",
      // HOSPITAL NUMBERS (owner 2026-10-13, #777) — imaging's and the pharmacy's counts, amounts and times. Aggregate only.
      "radiology.metrics.read", "pharmacy.metrics.read",
      // #1065 (ruling 0097) — the pharmacy's daily exceptions page and its 08:00 phone digest: the owner
      // alone. Giving it to anybody else is a new ruling.
      "pharmacy.exceptions.view",
      // HR-0 (#1178, owner 2026-12-10) — reads every staff record (job, contact, links, checklist, history). Acts are HR's.
      "hr.staff.read",
      // HR-6 (#1184, owner 2026-12-10) — discipline case files, with the HR head. NOT grievances, NOT POSH (the
      // Internal Committee's alone, unless the owner is made a member).
      "hr.discipline.manage",
    ],
  },
  {
    roleKey: "medical_superintendent",
    permissions: [
      // HR-0 (#1178, owner 2026-12-10) — reads every staff record. Joining, changes and exits are the HR head's.
      "hr.staff.read",
      // STORES S2a (#1112, decision 3) — the HOD's STAND-IN for a ticket: held at hospital scope, so it approves for an
      // HOD on leave or a requester who is the department's only approver; the timeline reads "for HOD". And the audit pack.
      "stores.indents.approve", "stores.audit.read",
      // STORES S3 (#1113, decisions 5, 15) — the control tower and its spend tile.
      "stores.tower.read", "stores.spend.read",
      // STORES S4a (#1114, decision 16) — the asset register and every unit's passport.
      "stores.assets.read",
      // STORES S5b (#1115, decision 9; ruling 0101 Q3) — the medical superintendent's seat of the purchase committee.
      "stores.award.sign",
      // ER lane 8 (#815) — mass casualty (Code Yellow): the MCI board, START / JumpSTART tags, the head count. README "Emergency mass casualty" prose.
      "er.mci",
      // ER lane 7 (#814) — call a code (Code Blue / Code Grey anywhere), the resuscitation record. README "Emergency codes" prose.
      "er.codes",
      // ER lane 1 (#808) — the tracking board. README "Emergency arrival" prose.
      // ER lane 4 (#811) — the MLC desk: the countersign breach reaches the MS. README "Emergency MLC" prose.
      // ER lane 5 (#812) — arbitrates an admission a specialty refused. README "Emergency disposition" prose.
      "er.board.view", "er.board.wall", "er.mlc", "er.disposition",
      // IPD BEDS E1.1 (#718, decision 0072) — the capacity board; README "IPD beds" prose.
      "ipd.beds.view",
      // PASSES E1.3 (#720) — a visitor ban, and the manager's pause and police custody.
      "passes.pause", "passes.manage",
      // STAFF ATTENDANCE (owner 2026-10-09: "the rules doesn't apply to owner/admin/superitendent/
      // Unit head/committee") — the superintendent is among those who see everyone's attendance in full.
      "attendance.all.read",
      // OWNER 2026-10-02 — the physician's review of a drug monograph the pharmacy wrote (Drugs and
      // Therapeutics Committee practice). The pharmacy holds `formulary.manage` and NOT this: the
      // reviewer is never the department that wrote the text.
      "formulary.monograph.review",
      // COPILOT HALT #581 (OWNER RULING 2026-10-15: the owner, the MS and the steward halt and clear) —
      // the superintendent halts the copilot and clears a read/act/draft halt, and reads the health page
      // where those buttons are. Never a global clear: that stays the owner's alone.
      "copilot.health.read", "copilot.halt.set", "copilot.halt.clear",
      // The clinical half of Class A. CHANGE_CLASS_POLICY.A requires an approval from THIS role
      // as well as from `owner`, so a patient-journey flow cannot be activated on the strength of
      // administrative sign-off alone. No `.activate`: approving and activating stay separate.
      "workflow.definitions.approve",
      "workflow.definitions.read",
      // ─── GROUP C, owner ruling 2026-08-26: the two REVIEW desks leave the superuser ───
      //
      // Both of these used to be held by `admin` and by nobody else, because `seed:admin` grants
      // the whole `authManifest` to that role and no model row ever mentioned them. That put the
      // review of EXCEPTIONAL ACCESS with the technical administrator — the account that exists to
      // repair the deployment — when spec §14 and role card #39 both put medical-record governance
      // with the Medical Superintendent. `admin` KEEPS them (seed:admin is unchanged); what
      // changes is that the person whose job this is can finally do it.
      //
      // `auth.elevation.review` is the live one: the emergency-elevation queue shipped in
      // `fc9e49a` and, until this row, answered 403 to everyone but `admin`. Reviewing who handed
      // themselves authority is exactly the "worklist of governance decisions" card #39 describes.
      //
      // `auth.break_glass.review` is granted in the SAME breath deliberately, even though its
      // queue could not fill then (see the `auth.break_glass.use` note below; since 2026-09-28 the
      // MS's own sealed-merge break-glasses fill it): the two reviews are one
      // desk, and splitting them across two commits would leave a second correction to remember.
      "auth.break_glass.review",
      /**
       * OWNER RULING 2026-09-28 — the Medical Superintendent holds the break-glass key, and nobody
       * else in this model does. Why now: break-glass used to unlock nothing (the note beneath
       * ROLE_MODEL), so a grant would have been a key to no door. PR #373 gives it one door: merging
       * a SEALED (confidential) patient record refuses with `sealed_needs_break_glass` until the MS
       * who approved the merge records a break-glass on that record (`modules/patients/merge.ts`).
       * WHAT IT STILL DOES NOT DO: no route sets `breakGlassBypass`, so a grant opens no screen and
       * crosses no confidential gate; "ER opens any record" stays an open question, and no clinical
       * or ER role holds this string. Every use still lands in the break-glass review queue.
       */
      "auth.break_glass.use",
      /**
       * PLAN 07c T9 / DD14 — the same figures, for the same reason the two review desks moved here
       * in the first place: medical-record and staff governance is this role's job (spec §14, role
       * card #39). A Medical Superintendent asked why a department's throughput fell should be able
       * to look without borrowing the technical administrator's account.
       */
      "staff.reports.read",
      /** OWNER RULING 2026-09-14 — hospital-level governance is not a one-year question. */
      "staff.reports.history.full",
      /**
       * THE OPD DAY REPORT — owner request and ruling 2026-09-19: the day by department, and each
       * department's patient list, on the letterhead and as a spreadsheet. Every department read is
       * logged (`day_report.patients_listed`).
       */
      "opd.reports.read",
      /**
       * PHASE R (R1) — THE ROSTER. The medical superintendent is the authority a clinical roster
       * answers to, so the MS may draft one, PUBLISH one (the governed act, D3) and read them all.
       * The MS holds these at HOSPITAL scope, which satisfies every department's check; the people
       * who will draft day to day — a unit's senior resident, its head, the nursing superintendent —
       * get their strings, scoped to their own department, with their roles in phase R's successors.
       * Until then a roster can exist only because the MS made it, which is the right default for a
       * thing that decides who is woken at 02:00.
       */
      "roster.periods.manage",
      "roster.periods.publish",
      "roster.read",
      "auth.elevation.review",
      // ─── The merge approver's kit, owner ruling 2026-08-26 ───
      //
      // `patient_merge` and `patient_unmerge` name THIS role as `approverRole`, and an approver who
      // cannot reach the worklist is an approval nobody can decide. The pair is generic
      // (`approvals.*` is one engine for every module), which is the same reason `billing_manager`
      // holds it.
      "approvals.requests.read",
      "approvals.requests.decide",
      // AND THE RECORDS THEMSELVES, because approving a merge without being able to open the two
      // patients is not an approval, it is a coin flip. This is also the narrow half of Group B's
      // "the MS cannot read a patient record": `patients.update` and `.register` stay with the desk
      // roles — the superintendent decides about records, they do not keep them.
      "patients.read",
      // PLAN 15 / DD14 — THE OT DEFINITION DESK. `ot_definition_publish` names this role as its
      // `approverRole`, and DD6 puts the criteria whitelist, the privilege list, the deposit policy
      // and the PACU thresholds behind it: what the unit may operate on, and who may operate. That
      // is a clinical-governance decision, which is exactly what this office is. `.read` comes with
      // it because approving a whitelist you cannot open is a coin flip — the same sentence three
      // lines up, applied to a definition instead of a patient.
      "ot.definitions.read",
      "ot.definitions.manage",
      // PHARMACY P17 — the administrative head answers the drug inspector too.
      "pharmacy.register.read",
      "pharmacy.register.read_sealed",
      // PHARMACY P19 — and records the retail licence when the owner is away.
      "pharmacy.retail.manage",
      // PHARMACY P6 — the MS answers to the Drugs Controller for the hospital's recognition as an RMI: records
      // the controlled-drug licences, and witnesses at the cabinet (a destruction, a discrepancy booked).
      // DEFAULT — owner may change.
      "pharmacy.licences.manage",
      "pharmacy.ndps.witness",
      // PHARMACY STAGE D1 — the MS chairs pharmacovigilance: assesses causality, sends to PvPI, closes.
      // DEFAULT — owner may change.
      "pharmacy.adr.manage",
      // PHARMACY STAGE D2 — the MS reviews medication errors and near misses (root cause, action taken) and
      // closes them; the only other reader told the reporter's name. DEFAULT — owner may change.
      "pharmacy.incidents.review",
      // IPD DISCHARGE E3.2 (#730) — reads the discharge desk; README "IPD discharge" prose.
      "ipd.discharge.view",
    ],
  },
  // ------------------------------------------------------------------------------------------
  // GROUP C, owner ruling 2026-08-26 — THE DUTY MANAGER GAINS THE MECHANISM BUILT FOR THEM.
  //
  // `duty_manager` has existed since `seed:ops` and held THREE `ops.*` strings, so it appears in
  // `GRANTED_BY_OTHER_SEEDS` and, until now, in no model row. `temp_role_grants` — the table, the
  // route, the auto-expiry sweep — was built for the staffing spec's §10 night-shift bundling
  // matrix and its workforce mechanism 4 (surge rosters, "pre-verified locum pool with
  // auto-expiring grants"). Every one of those is a duty-manager act at 2 a.m., and the permission
  // sat on `admin`: the one person the mechanism exists to avoid waking.
  //
  // ═══ THIS ROW WAS UNSAFE TO WRITE BEFORE `fc9e49a`, AND THAT IS THE POINT ═══
  //
  // `grantTempRole` used to accept ANY role key. A duty manager holding this permission could have
  // granted a colleague `admin` — a twelve-hour hospital-scope superuser, invisible to both the
  // lockout invariant and the takeover rule, and long enough to mint a permanent assignment. The
  // elevation ceiling (`temp-roles.ts`) now refuses any role carrying authority over access on
  // BOTH grant doors, which is why the header there says "one rule, both doors" and names this
  // exact move as the reason the admin-granted door had to be guarded too.
  //
  // It gets ONLY `auth.temp_role.grant`. Not `auth.users.manage`, not `auth.roles.manage`: the
  // night shift needs to lend authority for an hour, never to create an account or change what a
  // role means.
  // ------------------------------------------------------------------------------------------
  // 20-U U6 (register I22) — and `roster.read`: the who-is-on board is where a ward flags a wrong
  // name on duty ("this is wrong"), and the duty manager is the person that flag is for. A READ: the
  // duty manager still drafts, publishes and approves nothing on a roster.
  //
  // COPILOT LEDGER E0.1 / HALT E0.3 — the duty manager reads the copilot health page. OWNER RULING
  // 2026-10-15 (#581): the duty manager no longer halts or clears the copilot — the halt belongs to
  // the owner, the MS and the copilot steward.
  {
    roleKey: "duty_manager",
    // E0.1 TASK ENGINE (issue #713) — the duty manager sees the task board and may assign, cancel and take back a
    // task out of hours, when no services supervisor is on.
    permissions: [
      // ER lane 8 (#815) — mass casualty (Code Yellow): the MCI board, START / JumpSTART tags, the head count. README "Emergency mass casualty" prose.
      "er.mci",
      // ER lane 7 (#814) — call a code (Code Blue / Code Grey anywhere), the resuscitation record. README "Emergency codes" prose.
      "auth.temp_role.grant", "roster.read", "copilot.health.read", "er.codes",
      // STORES S2a (#1112, decision 5) — a keeper of the night store (`GEN-NIGHT` custodianRoles): issues an emergency
      // ticket outside the central store's hours, through `issueIndentScoped`; no `materials.*` string.
      // STORES S3 (#1113, decisions 13, 15) — the control tower and its "Stuck" Now card (an approval past 60 min is theirs).
      "stores.nightstore.issue", "stores.tower.read",
      // ER lane 1 (#808) — runs the ER desk at night and reads the board. README "Emergency arrival" prose.
      // ER lane 4 (#811) — the MLC desk at night; the intimation climb reaches the duty manager. README "Emergency MLC" prose.
      // ER lane 5 (#812) — LAMA and abscond at night. README "Emergency disposition" prose.
      // ER lane 6 (#813) — the ER bill desk at night; opens a mass-casualty event account. README "Emergency bill" prose.
      "er.board.view", "er.board.wall", "er.arrival.register", "er.mlc", "er.disposition", "er.bill",
      "tasks.view", "tasks.supervise",
      // IPD BEDS E1.1 (#718) — the duty manager approves overflow beds (spec §4.1) and runs the board at night.
      "ipd.beds.view", "ipd.beds.manage", "ipd.beds.clean", "ipd.beds.overflow",
      // E1.4 HOUSEKEEPING (issue #721) — the housekeeping board out of hours (not the terminal-clean check).
      "housekeeping.view",
      // E1.5 MAINTENANCE (issue #722) — the maintenance board, raise, confirm a repair and cancel or re-dispatch a ticket out of hours.
      "maintenance.view", "maintenance.raise", "maintenance.confirm", "maintenance.manage",
      // IPD ADMISSION E1.2 (#719) — the duty manager runs the admission desk at night (and the emergency lane).
      "ipd.admit.request", "ipd.admit", "ipd.payer.manage", "ipd.band.print",
      // PASSES E1.3 (#720) — the duty manager holds all four at night: issue, scan at a door, a ban, custody.
      "passes.issue", "passes.scan", "passes.pause", "passes.manage",
      // IPD CHARGES E2.1 (#725) — the interim bill at night (a discharge or a deposit question at the desk).
      "ipd.bill.view",
      // E1.6 TRANSPORT (#723) — asks for moves at night and runs the transport board when no supervisor is on.
      "transport.request", "transport.manage",
      // IPD TRANSFER E3.1 (#729) — starts and accepts transfers (and swaps beds) until the ipd-nursing lane seeds
      // ward_nurse / nursing_supervisor; README "IPD transfer" prose. The sender may never accept their own handover.
      "ipd.transfer.start", "ipd.transfer.accept",
      // IPD BILL DESK E2.3 (#727, decision 0072) — the exceptions-only bill desk and its deposit_low card; README "IPD bill desk" prose. Never a doctor (0058).
      "ipd.billdesk.view",
      // IPD DISCHARGE E3.2 (#730) — confirms the ward at night, issues and scans gate passes, records LAMA / absconding, keeps the mortuary register; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.discharge.confirm", "ipd.gate.pass", "ipd.gate.scan", "ipd.discharge.exit", "ipd.mortuary.manage",
      // IPD FAMILY E3.3 (#731, decision 0072) — issues the attendant's family link and works the family's callback requests; README "IPD family link" prose.
      "ipd.family.issue",
      // IPD NURSING E4.1 (#733) — the nurse station at night (oversight; records nothing clinical); README "IPD nursing" prose.
      "ipd.nursing.view",
    ],
  },
  /**
   * PASSES E1.3 (#720, decision 0072) — THE GUARD AT THE WARD DOOR. No role for security existed; the scan needs one.
   * It scans and does nothing else: no patient record, no bed board. Its scan answer names the pass holder and the
   * ward, never the patient.
   */
  {
    roleKey: "security_guard",
    // STORES S2c (#1119, decision 3) — and the gate pass scan (merged here from the Stores row; see there).
    permissions: ["er.codes", "passes.scan", "stores.gatepass.scan"],
  },
  /**
   * ═══ PLAN 07c T9 / DD14 — OWNER RULING 2026-08-29: ONE NAMED PERSON MAY OPEN THE ROWS ═══
   *
   * `staff.reports.drill` reveals the PATIENT ROWS behind a colleague's figures. 07c shipped it
   * held by nobody on purpose, because who may read another person's shift is a question for
   * whoever is answerable under DPDP rather than a default. The owner has now answered it.
   *
   * **IT IS ITS OWN ROLE, ASSIGNED TO ONE PERSON, AND THAT IS THE POINT.** The obvious shortcut was
   * to add the permission to `duty_manager`, which the named person already holds — and that would
   * have handed patient rows from every shift to THREE people instead of one, undoing the narrowness
   * DD14 exists to create. A permission whose whole design is "deliberately narrow" must not be
   * widened by the convenience of an existing role.
   *
   * It carries `staff.reports.read` as well, because drilling without reading is incoherent: the
   * drill opens the rows BEHIND a figure, and a holder who cannot see the figure has nothing to
   * drill from.
   *
   * `seed:roles` mints the role and assigns NOBODY (this file's own header rule). Handing it to a
   * human is a separate, deliberate act — the runbook records who.
   */
  {
    roleKey: "staff_auditor",
    permissions: [
      "staff.reports.read", "staff.reports.drill",
      /**
       * OWNER RULING 2026-09-14 — unbounded, because an audit that stops at a year is an audit with
       * a date the subject can wait out.
       */
      "staff.reports.history.full",
    ],
  },
  // ------------------------------------------------------------------------------------------
  // GROUP A, owner ruling 2026-08-26 — THREE ROLES FOR PERMISSIONS THAT HAD NO HOLDER AT ALL.
  //
  // Each of these guarded LIVE ROUTES that answered 403 to every account on the deployment. That
  // is the state `NOT_YET_MODELLED` exists to make visible rather than to excuse, and the entries
  // for these strings said "no owner ruling exists yet" — a decision waiting to be made. It has
  // been made; the eight strings leave that list in this commit and the census moves to prove it.
  // ------------------------------------------------------------------------------------------
  {
    roleKey: "tariff_editor",
    permissions: [
      "tariff.read",
      "tariff.services.manage",
      // DRAFT ONLY. `tariff.versions.activate` is `owner`'s (above), so the person who writes a
      // price cannot be the person who publishes it. There is no `tariff_drafter_activator` SoD
      // pair to enforce that at act time — the separation here is the whole control, which is why
      // it is a role boundary rather than a convention in a runbook.
      "tariff.versions.draft",
    ],
  },
  {
    roleKey: "membership_admin",
    permissions: [
      // The holder book arrives as an operator import and lands in quarantine; somebody has to
      // work the queue that never auto-links (Plan 09 DD5). Both strings guard live routes.
      "membership.import.run",
      "membership.reconcile.operate",
      // RC-2 T4 / D5 — the role that works the holder book is also the role that may put somebody
      // INTO it from the counter. Guards a real route that refuses on MEMBERSHIP_SALES_ENABLED
      // while O-15 is open; see the supervisor block above for the ruling.
      "membership.instrument.enrol",
      // `membership.catalog.manage` is NOT here and that is measured, not squeamish: it guards NO
      // ROUTE ANYWHERE IN THE TREE. Its only occurrence is the manifest. Granting it would hand
      // somebody a key to a door that does not exist — the same mistake `auth.break_glass.use`
      // would have been. It stays in `NOT_YET_MODELLED` with that reason.
      //
      // RC-2 T4 RE-MEASURED IT AND THE ANSWER IS UNCHANGED: still 0 occurrences outside the
      // manifest. `membership.instrument.enrol` was minted beside it in the same commit and DOES
      // get granted, which is the distinction drawn sharply: enrol guards a door that exists and is
      // locked by a flag; catalog.manage guards no door at all. RC-2 builds no catalog screen —
      // that is Plan 22 T1 — so this waits, still, for the screen that would justify it.
    ],
  },
  {
    roleKey: "mrd_officer",
    permissions: [
      // Card #7: "every record findable, releasable only lawfully, retained per schedule". Merging
      // two records for one person is the sharp end of "findable".
      "patients.read",
      "patients.update",
      // THE PERMISSION GROUP A REFUSED TO GRANT ON ITS OWN. It was not a ruling that was missing —
      // it was the machinery: `patient_merge` was registered by no seed, so `requestApproval` threw
      // `unknown_type` and the lane was dead at step one for every account. `seed:patients` closes
      // that, and the two land in the same commit so the button this grants is a button that works.
      //
      // IT IS NOT A UNILATERAL POWER. `executeMerge` refuses anything but a `granted` approval, the
      // approver is `medical_superintendent`, and `assertNotSodPair("requester_approver", …)` means
      // one person holding both roles still cannot approve their own merge.
      "patients.merge",
      /**
       * OWNER RULING 2026-08-29, after Plan 22c-A deployed — THE PRIVACY WRITE SPLIT GETS ITS HOLDER.
       *
       * 22c-A declared these two and granted them to NOBODY on purpose (DD7): the phase that removes
       * a power from `patients.update` must not hand it straight back, and WHO may hide a patient or
       * mark one dead is an owner ruling rather than an engineering choice. The ruling is now made,
       * and it is the MRD officer — the custodian of the medical record, already the only holder of
       * `patients.merge`, and one person in this hospital.
       *
       * Read them beside `patients.merge` above: merging two records for one person and deciding
       * that a person is invisible or deceased are the same kind of authority over the same object,
       * and they now sit with the same role. `patients.confidential.read` stays unheld — seeing a
       * confidential record is a separate question the owner has not been asked yet.
       */
      "patients.confidential.write",
      "patients.deceased.write",
    ],
  },
  {
    roleKey: "biomedical_engineer",
    permissions: [
      // Card #33. Registering an analyzer or device feed, and deactivating one, is this person's
      // job — they are the reason the interface exists. `duty_manager` KEEPS it (via `seed:ops`,
      // untouched): the night shift must be able to silence a screaming interface without waking
      // the engineer, which is the §10 bundling matrix working as designed. This is a second
      // holder, not a transfer.
      "ops.interface.manage",
      // STORES S4a (#1114, decision 16) — the asset passport: tag units, record warranty, AMC/CMC and calibration, open
      // and close repairs, link a unit to its radiology or lab device, run the go-live opening sweep; read every unit.
      "stores.assets.manage", "stores.assets.read",
      // STORES S4b (#1114, decision 13) — the biomedical seat of the condemnation committee (medical equipment).
      "stores.assets.condemn",
      // STORES S5a (#1115, decision 14) — signs a non-drug GRN's QC (technical items), no pharmacist needed.
      "stores.grn.qc",
      // STORES S5b (#1115, decision 9; ruling 0101 Q3) — the biomedical seat of the purchase committee (medical equipment).
      "stores.award.sign",
      // STORES S6a (#1116, decision 12) — confirms an AMC visit's service entry sheet (hospital scope: any department).
      "stores.ses.confirm",
      // E1.5 MAINTENANCE (issue #722) — biomedical engineering takes the EQUIPMENT repair tasks (skill `biomedical`):
      // the task engine's list and acts, the maintenance board, and reporting a fault it finds.
      "tasks.view", "tasks.work", "maintenance.view", "maintenance.work", "maintenance.raise",
    ],
  },
  // ------------------------------------------------------------------------------------------
  // PLAN 14 / DD11, 2026-08-27 — TWO ROLES FOR THE STORES, AND THE SPLIT BETWEEN THEM IS THE POINT.
  //
  // Both are created by this script with grants and NO HOLDERS — the `pharmacy` / `tariff_editor`
  // precedent, and it is measured rather than hoped: production held 33 users and no storekeeper at
  // kickoff. The grant is a door that opens the day a storekeeper account exists, which is the
  // right order, because the alternative is a store nobody may operate.
  //
  // ═══ WHY TWO ROLES AND NOT ONE ═══
  //
  // A single `stores` role would be the cheap thing to write and it would collapse the only
  // separation this phase can honestly express. `storekeeper` is an OPERATOR: receive the lorry,
  // move stock between stores, read what is on a shelf. `materials_head` is ACCOUNTABLE: what the
  // hospital may buy, who it may buy from, whose stock is frozen, and whether short-dated goods are
  // accepted.
  //
  // The SoD pairs doc 09 §10 names — PO-approver/GRN-receiver, custodian/counter — cannot be built
  // in this phase, because neither a purchase order (14b) nor a cycle count (14c) exists, and
  // because a two-key rule needs a SECOND APPROVING ACTOR that production does not have (runbook
  // O1: one full admin, 33 users). Inventing a third pair here would be a rule nobody ruled. What
  // IS built is the permission SPLIT those pairs will hang on, so that the day O1 is discharged the
  // strings are already distinct and the pair is a `sod_pairs` row rather than a refactor.
  // ------------------------------------------------------------------------------------------
  {
    roleKey: "materials_head",
    permissions: [
      // LD-2 (#979, decision 0092) — stores approves a laundry vendor bill's excess over the accepted pieces; README "Vendor laundry" prose.
      "linen.bill.approve",
      // All eleven. The person accountable for what the hospital owns holds every string the module
      // declares — including `materials.recall.manage`, which is the narrowest grant in the phase:
      // DD14's freeze is one action that stops every location's stock of a batch at once, and the
      // people who should be able to fire it are the people who will answer for having fired it.
      "materials.items.read",
      "materials.items.manage",
      "materials.vendors.read",
      "materials.vendors.manage",
      "materials.stores.manage",
      "materials.stock.read",
      "materials.grn.capture",
      "materials.grn.qc",
      "materials.stock.issue",
      "materials.stock.receive",
      "materials.recall.manage",
      // PLAN 14c, FIRST SLICE — the head schedules and reviews counts, and may count a store someone
      // else scheduled. The act keeps the scheduler and the store's custodians off the sheet.
      "materials.counts.manage",
      "materials.counts.perform",
      // PHARMACY PARITY P2 — the head raises orders too. Approving is the approvals pair below: the
      // head is `materials_po_approval`'s approverRole, and the kernel refuses a head deciding an
      // order they submitted or drafted.
      "materials.po.raise",
      // PHARMACY PARITY P3 — the head enters bills, accepts a held bill's difference (never one they
      // entered), prepares the payment run and records it paid. The OWNER authorises the run through
      // `materials_payment_run_approval`; the preparer never can, and the authoriser never records.
      "materials.bills.manage",
      "materials.bills.accept_difference",
      "materials.payments.prepare",
      "materials.payments.record",
      // PHARMACY PARITY P4 — the head drafts and dispatches returns to suppliers, APPROVES a return
      // somebody else drafted (never their own; never one they then dispatch), and raises the
      // destruction write-off of stock that cannot go back. The write-off's approval is the medical
      // superintendent's, through `materials_stock_adjustment`. DEFAULTS — owner may change.
      "materials.returns.manage",
      "materials.returns.approve",
      "materials.writeoffs.manage",
      // PHARMACY P6 (hygiene) — the head raises the merge of a duplicate item into the one that stays,
      // with the reason, and carries it out once approved. The approval is the medical superintendent's,
      // through `materials_stock_adjustment` (never the head who raised it). DEFAULT — owner may change.
      "materials.items.merge",
      // #1069 (catalogue hygiene) — the head approves a NEW drug item as the in-charge does (never one they added),
      // and reads the items view's data checks. DEFAULT — owner may change.
      "pharmacy.items.approve",
      // PHARMACY PARITY P5 — the office's reports, and the margin: the head buys, so the head reads
      // what the buying earned and what the shelf is worth. DEFAULT — owner may change.
      "pharmacy.reports.read",
      "pharmacy.reports.margin",
      // ─── THE APPROVALS SPINE, 2026-09-20: the same defect as the owner's, one store over ───
      //
      // `materials_head` is the `approverRole` on `materials_near_expiry_acceptance` and held
      // neither string that lets a person answer one, so that type was unanswerable by anybody: the
      // engine routes it to this role, the worklist is scoped to the roles the reader holds, and no
      // holder of this role could see the queue. The failure mode is SILENCE, not a refusal — the
      // request sits in a list nobody can open — which is why it went unreported while the owner's
      // identical defect was noticed the day somebody looked at the screen.
      //
      // This mints no authority the model had not already assigned: naming a role as `approverRole`
      // IS the grant of that decision. The pair only makes the assignment reachable. The invariant
      // in `test/seed-roles.test.ts` now fails if any future type names a role that cannot answer it.
      "approvals.requests.read",
      "approvals.requests.decide",
      // PHARMACY P6 — the head of stores witnesses a movement at the controlled-drug cabinet (a receipt, a
      // destruction, a discrepancy booked) but holds no key to it. DEFAULT — owner may change.
      "pharmacy.ndps.witness",
      // PHARMACY STAGE D3 — the head of stores keeps the fridges' master (which store, what range) and closes
      // an excursion: release each held batch with its reason, or write it off. DEFAULT — owner may change.
      "pharmacy.coldchain.manage",
      // STORES S1 (#1111, decision 0099) — the non-drug Stores masters: categories, items, stores, shelves,
      // par and the new-item queue. The spec's own words: "The materials head holds stores.masters.manage."
      "stores.masters.manage",
      // STORES S2a (#1112, decision 16) — the audit pack.
      "stores.audit.read",
      // STORES S2c (#1119, decision 3) — raise, print and close a gate pass (never scan one: the guard does).
      "stores.gatepass.raise",
      // STORES S3 (#1113, decisions 5, 13, 15) — the control tower, its "Stuck" Now card, and the month's spend tile.
      "stores.tower.read", "stores.spend.read",
      // STORES S4a (#1114, decision 16) — tag units, contracts, calibration, repairs, the opening sweep; read every passport.
      "stores.assets.manage", "stores.assets.read",
      // STORES S4b (#1114, decision 13) — the materials head's seat of the condemnation committee (and disposal).
      "stores.assets.condemn",
      // STORES S5a (#1115, decisions 14, 16) — the buying desk (the store's requests, bands, supplier fields) and the
      // non-drug GRN QC that needs no pharmacist.
      "stores.buying.manage", "stores.grn.qc",
      // STORES S5b (#1115, decision 9) — the materials head's committee seat and its band B award approval.
      "stores.award.sign",
      // STORES S6a (#1116, decision 8; ruling 0101 Q6) — releases or keeps a payment hold up to ₹50,000, never on a bill it
      // booked or whose PO it approved (asked in the intent).
      "stores.holds.release",
      // STORES S7 (#1117, decision 14) — the stock planner: pause it per department, the safety-days table, and the T3
      // switch (only when the planner's score passes and the owner approved it for that department).
      "stores.planner.manage",
    ],
  },
  {
    roleKey: "storekeeper",
    permissions: [
      // The six an operator needs, and the five absences are the decision. NOT `items.manage` or
      // `vendors.manage`: a storekeeper who could register a vendor could receive from one nobody
      // approved, which is the whole of what a vendor master is for. NOT `grn.qc`: see the
      // `pharmacy` row above. NOT `stores.manage`: creating a stock location changes the shape of
      // the ledger's key space, and `ensureTransitStore` creates the only one an operator needs.
      // NOT `recall.manage`.
      "materials.items.read",
      "materials.vendors.read",
      "materials.stock.read",
      "materials.grn.capture",
      "materials.stock.issue",
      "materials.stock.receive",
      // 14c — the storekeeper counts other stores (the pharmacy's, a ward's), never the one they keep.
      "materials.counts.perform",
      // PHARMACY STAGE D3 — the storekeeper reads the main store's fridge on the same schedule as the counter's.
      // DEFAULT — owner may change.
      "pharmacy.coldchain.record",
      // STORES S2c (#1119, decision 3) — raise, print and close a gate pass for what leaves the store.
      "stores.gatepass.raise",
      // STORES S3 (#1113, decisions 13, 15) — the control tower and its "Stuck" Now card (a pick past its clock is the store's).
      // NOT `stores.spend.read`: money is the owner's, the materials head's and the superintendent's (decision 5).
      "stores.tower.read",
    ],
  },
  // ------------------------------------------------------------------------------------------
  // PLAN 15 T2 / DD14 — THE MINI-OT'S SIX ROLES, AND THE THREE SEPARATIONS THAT ARE THE POINT.
  //
  // A day-care theatre is where this system finally has authority worth separating: the person who
  // runs the list, the two who may override a clinical gate, the two who touch the patient, and the
  // one who books. Every separation below is a rule somebody can point at, not an org chart.
  //
  //   1. **`ot_incharge` does NOT hold `ot.gates.override`, `ot.definitions.manage` or
  //      `ot.bill.compose`.** The person under the most pressure to start the list on time is
  //      exactly the person who must not be able to wave a gate through, redefine what the unit may
  //      operate on, or bill for it.
  //   2. **`surgeon` AND `anaesthetist` both hold `ot.gates.override`**, because DD5's override
  //      requires two DISTINCT actors holding those two roles. One role holding it would make the
  //      two-key rule satisfiable by one person with two logins — which is the theatre this
  //      repository already refuses elsewhere.
  //   3. **`recovery_nurse` holds `ot.discharge` and `ot_nurse` does not.** A day-care patient
  //      leaves from the bay, and the person who signs her out is the person who scored her.
  //
  // Every one of these six is minted with grants and NO HOLDERS — the `pharmacy` and
  // `materials_head` precedent, and `seed:roles` assigns nobody by design. Spike Q3 measured
  // production: none of these six role keys exists there yet, so this seed creates all six empty.
  // ------------------------------------------------------------------------------------------
  {
    roleKey: "ot_incharge",
    permissions: [
      "ot.definitions.read",
      "ot.cases.read",
      "ot.cases.book",
      "ot.cases.cancel",
      "ot.list.manage",
      "ot.gates.satisfy",
      "ot.cockpit.operate",
      "ot.implants.scan",
      "ot.counts.record",
      "ot.recovery.operate",
      "ot.discharge",
      // PLAN 17 T2 / DD16 — the pre-op panel. A day-care case's fitness bloods are ordered from the
      // theatre, not from an OPD chair, and the booking coordinator is who does it. Both halves of
      // the gate together, for the reason the `doctor` row above gives at length.
      "lab.orders.place",
      "lab.catalogue.read",
      "orders.place",
      "orders.read",
      // IPD DISCHARGE E3.2 (#730) — sees the discharge desk and confirms its own department's charges; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.discharge.confirm",
      // LD-1 (#978, decision 0087) — the OT nurse in-charge signs for washed theatre sets at CSSD; README "Laundry" prose.
      "linen.cssd_receive",
    ],
  },
  {
    roleKey: "surgeon",
    permissions: [
      "ot.cases.read", "ot.definitions.read", "ot.gates.override", "ot.cockpit.operate",
      // PLAN 17 T2 / DD16 — the surgeon orders the pre-op panel and reads it. NOT `orders.cancel`:
      // calling off a lab order the coordinator placed is the coordinator's act, and the surgeon
      // asking for it is one message rather than one permission.
      "lab.orders.place", "lab.results.read", "lab.catalogue.read", "orders.place", "orders.read",
    ],
  },
  {
    roleKey: "anaesthetist",
    permissions: ["ot.cases.read", "ot.definitions.read", "ot.gates.override", "ot.cockpit.operate"],
  },
  {
    roleKey: "ot_nurse",
    // NOT `ot.discharge` — see separation 3 above. NOT `ot.gates.satisfy`: the gates are the
    // coordinator's and the clinicians', and a scrub nurse satisfying a consent gate is the
    // documentation-gate failure mode this module is built to remove.
    // PHARMACY STAGE D4 — the OT's emergency tray is the theatre nurse's to check (daily seal, monthly, after use) and
    // to receive its restock into. DEFAULT — owner may change.
    permissions: [
      "ot.cases.read", "ot.cockpit.operate", "ot.implants.scan", "ot.counts.record", "pharmacy.trays.check",
      // E1.5 MAINTENANCE (issue #722) — a nurse reports a fault and confirms its repair (the ward nurse role arrives with ipd-nursing).
      "maintenance.raise", "maintenance.confirm",
      // E1.6 TRANSPORT (#723) — the theatre nurse asks for the porter (patient to OT, back to the ward).
      "transport.request",
    ],
  },
  {
    roleKey: "recovery_nurse",
    // PHARMACY STAGE D4 — the recovery bay's emergency tray. DEFAULT — owner may change.
    permissions: [
      "ot.cases.read", "ot.recovery.operate", "ot.discharge", "pharmacy.trays.check",
      // E1.5 MAINTENANCE (issue #722) — a nurse reports a fault and confirms its repair.
      "maintenance.raise", "maintenance.confirm",
      // E1.6 TRANSPORT (#723) — recovery sends the patient back to the ward.
      "transport.request",
    ],
  },
  {
    roleKey: "daycare_coordinator",
    // PHARMACY STAGE D4 — the day-care ward's emergency tray. DEFAULT — owner may change.
    permissions: ["ot.cases.read", "ot.cases.book", "ot.cases.cancel", "ot.gates.satisfy", "ot.list.manage", "ot.definitions.read", "pharmacy.trays.check"],
  },
  // ══════════════ PLAN 17 T2 / DD16 — THE LABORATORY'S FOUR ROLES ══════════════
  //
  // S10 cards 16 (`pathologist`), 17 (`lab_technician`) and 36 (`phlebotomist`), plus the counter
  // role the brainstorm calls lab reception. Four separations decide every row below, and each one
  // is a rule the module ENFORCES rather than a preference:
  //
  //   1. **`lab.results.verify` is the pathologist's alone.** DD11's SoD is enforced per RESULT ROW
  //      (`verified_by <> entered_by`), not by role — but a technologist who could verify would make
  //      the row-level check the ONLY thing standing between a keyed number and a signed report, and
  //      one person with two logins would defeat it. The role separation and the row check are two
  //      controls on one risk, deliberately.
  //   2. **`lab_reception` holds NO `lab.results.*` at all.** It is a counter: it orders, bills,
  //      prints and hands over. A front-office login that could read every result in the building
  //      is exactly the confidentiality hole `restricted` and the alias rule exist to close, and
  //      granting `lab.results.read` "for convenience" would open it at the busiest desk.
  //      **Amended by the OWNER 2026-09-02 (Plan 17c §7, decision 2):** printing IS reading the
  //      paper. The report centre (`/lab/reports`) renders a SIGNED report to `lab.reports.print`
  //      holders — aliased, one `phi_access_log` row per read, and only once the interlock allows
  //      the hand-over; a HELD report never reaches the counter as a page. What stays refused is the
  //      worklist's numbers before signature and every list's restricted test NAMES: the paper is
  //      the decision, the lists are the guard (17c §8.8).
  //   3. **`phlebotomist` reads the worklist and touches no result.** The chair needs to know WHO
  //      is next and WHAT tube; it never needs a number.
  //   4. **`lab.reports.release_unpaid` — the DECISION is the owner's approval, the ACT is the
  //      counter's.** The interlock collects a self-pay balance (DD6); handing the document over
  //      anyway is carrying a receivable, which since 2026-09-28 only the OWNER approves
  //      (`lab_release_unpaid_owner`). `lab_reception` performs the approved hand-over (it holds the
  //      print it needs); `billing_manager` keeps the string from DD6. See `modules/lab/approval-types.ts`.
  //
  // ═══ `billing.credit.extend` ON THREE OF THE FOUR, AND IT IS A MEASUREMENT, NOT A PREFERENCE ═══
  //
  // Spike S1, read from `modules/billing/invoices.ts:783,801`: `issueInvoice` REFUSES an invoice
  // that would leave a remainder unless the caller passes `credit: {reason}` AND **holds
  // `billing.credit.extend`**. DD6 has the lab issue exactly such invoices for the three lines the
  // counter never sees — reflex (T6), add-on (T4) and walk-in accession (T5) — so without this
  // grant those three paths throw `credit_permission_required` at the bench, at the chair and in the
  // verifying transaction. `phlebotomist` does not get it: nothing that role does creates a line.
  //
  // This is a grant of an EXISTING billing permission to new roles, not a new permission, and it is
  // recorded as finding F2 of this phase because DD16 did not predict it.
  {
    roleKey: "pathologist",
    permissions: [
      // The lab's clinical head curates the catalogue: the range book, the critical bands and the
      // reflex rules are clinical documents, and NABL asks who signed them off.
      "lab.catalogue.read",
      "lab.catalogue.manage",
      // 17-E T1 — the bench's machines are the lab head's estate for the same reason the range book
      // is: which analyser reports which test, and under whose code, is a document NABL asks about.
      // The BRIDGE never holds this — it authenticates as an agent and may not enrol itself.
      "lab.instruments.manage",
      "lab.worklist.read",
      "lab.accession.operate",
      "lab.results.enter",
      "lab.results.verify",
      "lab.results.read",
      "lab.criticals.close",
      "lab.reports.publish",
      "lab.reports.print",
      "lab.reports.amend",
      // The pathologist of record is the responsible clinician on a walk-in (DD15) and places the
      // add-on the doctor asks for at the chair (DD9). The kernel half and the kind's half are
      // granted together, which phase 0's own NOT_YET_MODELLED entry calls "the only moment either
      // of them means anything".
      "lab.orders.place",
      "orders.place",
      "orders.read",
      "orders.cancel",
      "billing.credit.extend",
      // LAB NUMBERS (owner 2026-10-13, #768) — the lab head reads the lab's counts and turnaround times.
      "lab.metrics.read",
    ],
  },
  {
    roleKey: "lab_technician",
    permissions: [
      /**
       * 17-E T6 — the interface INBOX is the bench's seat. Naming which patient a stray analyser
       * number belongs to is the same judgement as keying the number in the first place, so it sits
       * beside `lab.results.enter` and not with the lab head's machine estate.
       */
      "lab.instruments.operate",
      "lab.catalogue.read",
      "lab.worklist.read",
      "lab.accession.operate",
      "lab.results.enter",
      "lab.results.read",
      // DD12 — the tech OPENS the critical call at entry and closes it on the read-back. The
      // 15-minute clinical need is the call, not the signature: a ladder that could only be closed
      // by a pathologist would sit open all night in the very case it exists for (02 F1).
      "lab.criticals.close",
      "orders.read",
      // T5's walk-in accession with no prior invoice bills on credit — see the header above.
      "billing.credit.extend",
    ],
  },
  {
    roleKey: "phlebotomist",
    permissions: ["lab.catalogue.read", "lab.worklist.read", "lab.collection.operate", "orders.read"],
  },
  {
    roleKey: "lab_reception",
    permissions: [
      "lab.desk.operate",
      "lab.catalogue.read",
      "lab.worklist.read",
      "lab.orders.place",
      "lab.reports.print",
      "orders.place",
      "orders.read",
      "orders.cancel",
      // The front-office half: the desk registers the walk-in who arrives with an outside slip
      // (DD15) and searches for the patient the doctor advised tests for.
      "patients.register",
      "patients.read",
      "patients.update",
      // The cashier half: DD6 posts the money AT ORDER TIME, at this counter, in the placement
      // transaction. A desk that could place but not bill would be the split that makes the
      // interlock necessary in the first place.
      "billing.invoice.issue",
      "billing.invoice.read",
      "billing.receipt.record",
      "billing.session.own",
      "billing.credit.extend",
      /**
       * OWNER RULING 2026-09-02 (Plan 17c §7, decision 1) — the counter RAISES the release request
       * for a HELD report. DD6 keeps the DECISION with `billing_manager` (the approve/reject pair);
       * this is only the right to ask, and the approval type it asks for (`lab_release_unpaid`) is
       * bound to one order and spent on one hand-over. Until this grant no human role could raise
       * it at all, and the seat's button was a 403 for everyone (17c close review pass 1, F2a).
       */
      "approvals.requests.create",
      /**
       * OWNER RULING 2026-09-28 (credit is the owner's, gap A3) + THE §13 WALK FINDING (same day).
       * The DECISION to release a held report unpaid is the OWNER's approval (`lab_release_unpaid_owner`),
       * bound to one order and spent on one hand-over. The ACT is a print at this counter, and
       * `releaseUnpaid` is `printReport`: it needs `lab.reports.print` (held here) AND this route's
       * grant. The billing manager held this string without `lab.reports.print`, so NOBODY could complete
       * a release — the counter got 403 and the billing office could not open the counter. The control
       * is the approval (`assertReleaseApproval`: granted, owner type, this order, used once), not who
       * clicks; the counter asks, the owner decides, the counter hands over.
       */
      "lab.reports.release_unpaid",
      // IPD DISCHARGE E3.2 (#730) — sees the discharge desk and confirms its own department's charges; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.discharge.confirm",
    ],
  },
  /**
   * ═══ PLAN 18a T2 — THE FOUR RADIOLOGY ROLES, AND THE THREE SEPARATIONS THEY ENCODE ═══
   *
   * All four are DECLARED by this phase and production holds ZERO humans in each (S4). That is the
   * `formulary`/`materials`/`ot` shape: the menu entries exist, every one is gated on a permission
   * whose only holders are these roles, and the window stays empty until somebody is assigned.
   *
   * **The three separations are the point, and a permission census cannot see any of them** — it
   * counts to 147 whether or not `radiographer` can sign. T2 A3 pins all three BY NAME in
   * `test/seed-roles.test.ts`, and the gate separation is additionally pinned in
   * `modules/radiology/workflow-def.test.ts` because the workflow engine gates on ROLE KEYS and
   * never consults a permission (finding F9 — the two planes must both say no).
   */
  {
    roleKey: "radiologist",
    permissions: [
      /**
       * The clinical head of the department: reads the worklist, reports, signs, amends, and
       * acknowledges criticals. **`radiology.gates.override` and NOT `radiology.gates.satisfy`** —
       * DD7 makes the radiologist the second clinical opinion on a gate the technologist raised,
       * and `overrideGate` demands a reason and events it. Satisfying a gate is the floor's act;
       * overriding one is the clinician's, and they are different permissions because they are
       * different decisions with different evidence.
       *
       * `pcpndt.form_f.write` because the sonologist IS a radiologist and is the registered person
       * who signs the Form F. **NOT `pcpndt.form_f.verify`** — see `pcpndt_incharge` below.
       */
      "radiology.worklist.read",
      "radiology.gates.override",
      "radiology.acquire",
      "radiology.reports.write",
      "radiology.reports.sign",
      "radiology.reports.amend",
      "radiology.reports.read",
      "radiology.criticals.ack",
      "radiology.definitions.read",
      /** 18-S RS5 — the contrast injection and reaction (split off `radiology.acquire`). */
      "radiology.contrast.record",
      /** HOSPITAL NUMBERS (owner 2026-10-13, #777) — the department head reads imaging's counts and turnaround times. */
      "radiology.metrics.read",
      /**
       * 18-S RS5 T2 — the radiologist is the approver of `imaging_gate_override`, the prep bay's
       * "please override". The approvals spine's reachability invariant (every approver role holds
       * read + decide) is what makes the grant necessary; the radiology route decides AND applies.
       */
      "approvals.requests.read",
      "approvals.requests.decide",
      /**
       * The study-type book — gate sets, pregnancy policy, critical categories — is a CLINICAL
       * document, and NABL and the AERB both ask who signed it off. The lab's precedent is exact:
       * `lab.catalogue.manage` went to the `pathologist` and for the same reason.
       *
       * This does not let the radiologist publish alone. `imaging_definition_publish` names
       * `medical_superintendent` as approver with `actFirstAllowed: false`, so the drafter and the
       * activator are different people by construction (T4's governance). The permission buys the
       * right to DRAFT; the MS decides whether it goes live.
       */
      "radiology.definitions.manage",
      /**
       * 18-S RS4 — the machine register: register an imaging machine, set its AE title, and take it
       * out of service with a reason. The same holder as the books above, for the same reason: the
       * department's head answers for what its machines are and whether they may be booked. A QA
       * block is still lifted only by the RSO's passing QA record (`aerb/qa.ts`), not by this grant.
       */
      "radiology.devices.manage",
      /**
       * 18-S RS12 — the PACS inbox: attach an archive study no order could claim to the study it
       * belongs to, or reject it (a phantom, a test), with a reason. The radiologist and the
       * technologist both hold it; the machine never attaches on a name.
       */
      "radiology.pacs.reconcile",
      "pcpndt.form_f.read",
      "pcpndt.form_f.write",
      "pcpndt.registrations.read",
      "orders.read",
      /** PLAN 18c T1 / D2 — the cumulative-dose nudge at protocolling (O4). Reads doses, not the file. */
      "aerb.doses.read",
      // 18-S RS11 — the radiologist-in-charge (HOD) reads the radiation incident register.
      "aerb.incidents.read",
    ],
  },
  {
    roleKey: "radiographer",
    permissions: [
      /**
       * The technologist: checks the patient in, satisfies the safety gates with evidence,
       * acquires. **NOT `radiology.reports.sign`** — the separation the whole department exists
       * around, and T2 A3's mutant is precisely a grant of it here: the census still counts to 147
       * and the separation is gone.
       *
       * `pcpndt.form_f.read` and not `.write`: the radiographer must be able to see that a Form F
       * exists before acquiring (DD14's cannot-close rule refuses the acquisition without one), and
       * writing the statutory declaration is the registered person's act.
       */
      "radiology.worklist.read",
      "radiology.checkin",
      "radiology.gates.satisfy",
      "radiology.acquire",
      /** 18-S RS5 — the contrast injection and reaction (split off `radiology.acquire`). */
      "radiology.contrast.record",
      "radiology.reports.read",
      "radiology.definitions.read",
      "pcpndt.form_f.read",
      "orders.read",
      // PLAN 18b T1 — the worklist export, so a radiographer can check what the console will show.
      "radiology.mwl.read",
      // 18-S RS12 — the PACS inbox: the technologist knows who was on the table.
      "radiology.pacs.reconcile",
      /**
       * PLAN 18c T1 / D2 — the patient's twelve-month cumulative dose, which is the nudge the
       * console shows before a repeat CT (O4). **`aerb.doses.read` and NOT `aerb.registers.read`**:
       * the licence file, the QA book and the badge register are the RSO's, and a radiographer has
       * no business in any of them.
       */
      "aerb.doses.read",
      // PHARMACY STAGE D4 — the CT / MRI room's emergency tray (a contrast reaction is the use). DEFAULT — owner may change.
      "pharmacy.trays.check",
    ],
  },
  {
    roleKey: "radiology_receptionist",
    permissions: [
      /**
       * The counter: places the order the outside slip carries, schedules it, takes the money and
       * works the bill-decision queue.
       *
       * **NOT `radiology.gates.satisfy`.** The person who books the scan and takes the money does
       * not get to record that the patient is not pregnant. This is the first of the three
       * separations, it is pinned by name in `seed-roles.test.ts`, and — because the workflow
       * engine reads role keys rather than permissions — the role is also absent from the
       * `imaging_gate` definition's `open → satisfied` transition (F8). Withholding it here alone
       * would have been a separation that did not hold.
       *
       * **`radiology.checkin` — 18-S RS3, DECIDED.** 18a withheld it ("check-in is the
       * radiographer's act at the console"), while the `imaging_study` definition already named
       * `radiology_receptionist` on `scheduled → checked_in`. The owner-approved board (SPINE H3,
       * plan rule "presence is derived") makes opening the patient at the desk on the day of the
       * slot the check-in, so the desk's route matched its workflow edge. Check-in OPENS the gate
       * set; it satisfies nothing, so the first separation above is untouched.
       */
      "radiology.orders.place",
      "radiology.schedule",
      "radiology.checkin",
      /** 18-S RS3 — the desk turns on the waiting-hall TV and can see what it shows. */
      "radiology.display.read",
      "radiology.worklist.read",
      "radiology.bill_decisions.manage",
      "radiology.definitions.read",
      "orders.place",
      "orders.read",
      "patients.register",
      "patients.read",
      "billing.invoice.issue",
      "billing.invoice.read",
      "billing.receipt.record",
      "billing.session.own",
      // IPD DISCHARGE E3.2 (#730) — sees the discharge desk and confirms its own department's charges; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.discharge.confirm",
    ],
  },
  /**
   * ═══ 18-S RS5 — THE RADIOLOGY NURSE: the prep & safety bay (DECIDED, top-Indian-hospital standard) ═══
   *
   * The approved board seats a nurse in the prep bay: she satisfies the prep gates with evidence
   * (pregnancy, contrast consent, kidney, prior reaction, MRI screening, chaperone, MLC), cannulates,
   * injects contrast and watches for the reaction. There was no such role — only the radiographer
   * held `radiology.gates.satisfy` — so the bay could not be staffed by the person who staffs it.
   *
   *   · `radiology.gates.satisfy` — and the `imaging_gate` definition names `radiology_nurse` on
   *     `open → satisfied` (the engine's plane; F9: both planes must agree).
   *   · `radiology.contrast.record` — the injection and the reaction, WITHOUT `radiology.acquire`:
   *     the nurse does not start or finish an acquisition.
   *   · **NOT `radiology.gates.override`** — the override is the radiologist's; the nurse ASKS for
   *     one (an `imaging_gate_override` approval routed to the radiologist).
   *   · **NOT `radiology.checkin`** — the desk and the technologist check in; the bay works what
   *     check-in opened.
   */
  {
    roleKey: "radiology_nurse",
    permissions: [
      "radiology.worklist.read",
      "radiology.gates.satisfy",
      "radiology.contrast.record",
      // E1.5 MAINTENANCE (issue #722) — a nurse reports a fault and confirms its repair.
      "maintenance.raise", "maintenance.confirm",
      // E1.6 TRANSPORT (#723) — imaging sends the patient back to the ward.
      "transport.request",
    ],
  },
  {
    roleKey: "pcpndt_incharge",
    permissions: [
      /**
       * The statutory officer. Manages the facility registration, the registered machines and the
       * registered persons, and VERIFIES the Form F.
       *
       * **NOT `pcpndt.form_f.write`.** The in-charge verifies what others wrote — the third
       * separation. `verifyFormF` additionally refuses when the verifier IS `signed_by`
       * (`same_actor`), so the rule survives one person holding two roles, which is the state a
       * hospital with one sonologist will actually be in. An officer who could write and
       * self-verify a statutory declaration is a single point of failure with a criminal statute
       * behind it.
       */
      "pcpndt.registrations.manage",
      "pcpndt.registrations.read",
      "pcpndt.form_f.read",
      "pcpndt.form_f.verify",
    ],
  },
  {
    /**
     * PLAN 18c T1 / D2 — **THE RADIOLOGICAL SAFETY OFFICER, the other statutory officer, and the
     * role the Rules require by name.**
     *
     * AERB approves an RSO for the institution; the appointment is a row in `aerb_persons` and this
     * is the login that goes with it. The RSO files the equipment licences, records the quality-
     * assurance results (and thereby blocks a machine that failed one), issues the TLD badges and
     * enters the readings that come back from the laboratory.
     *
     * **Holds no clinical string at all** — not `radiology.acquire`, not `radiology.reports.sign`.
     * The recommended appointee is a senior radiographer (O-13) who will ALSO hold `radiographer`,
     * and the separation that matters survives that: the QA record blocks the device through the
     * registry, so an RSO cannot both fail a machine and quietly scan on it, whichever hat they are
     * wearing.
     */
    roleKey: "radiation_safety_officer",
    permissions: [
      "aerb.registers.manage",
      "aerb.registers.read",
      "aerb.doses.read",
      // 18-S RS11 — the incident register, read (writing it is `aerb.registers.manage`).
      "aerb.incidents.read",
      // LD-1 (#978) — releases a radioactive patient's linen hold (also checked against the AERB appointment).
      "linen.hold.release",
    ],
  },
  {
    /**
     * PLAN 18b T1 — **A MACHINE ACCOUNT, AND THE ONLY ROLE IN THIS MODEL WITH ONE STRING.**
     *
     * The bridge on the PACS host pulls `GET /radiology/mwl` every few seconds and writes what it
     * gets into the modality worklist directory. It needs exactly that read and nothing else, and
     * the role exists so that it never holds anything else: the shortcut — a bridge logging in as a
     * `radiographer` — would hand a cron job `radiology.gates.satisfy`, which is a clinical
     * declaration about a patient's pregnancy. The kernel has no service-account door (18b S1), so
     * the bridge is a user with this role and a password in the runbook's vault line.
     */
    roleKey: "modality_bridge",
    // 18-S RS12 — and the way back: the same bridge posts Orthanc's arrivals and dose reports.
    // Still no clinical string: `pacs.interface` writes image counts and a dose RECEIPT, and the
    // register is written only when the technologist presses Send.
    permissions: ["radiology.mwl.read", "radiology.pacs.interface"],
  },
  /**
   * PLAN 17-E T2 — THE LAB'S BRIDGE, AND IT IS `modality_bridge`'S SHAPE ON PURPOSE.
   *
   * A machine account holding exactly what a machine needs: the right to ASK WHAT TO RUN on a tube
   * it has in front of it. NOT `lab.instruments.manage` — an account that could register machines
   * and re-map their codes could rename any test it reports, and the bench PC is on a flat hospital
   * LAN speaking a clear-text protocol.
   *
   * A USER rather than an agent, and that is forced rather than chosen: `guards.ts` throws
   * `agents hold no permissions yet` for any non-user actor before `hasPermission` is reached, so
   * the `agents` table cannot carry a permission until Plan 12's `agent_permissions` ships. 18b met
   * this first and `modality_bridge` is its answer.
   */
  {
    roleKey: "lab_bridge",
    permissions: ["lab.instruments.read", "lab.results.interface"],
  },
  /**
   * PLAN 16c T1 — THE DISPENSING AIDE (doc 16 role 25c). May claim, verify-assist and pick; may
   * read the patient and the formulary (stock is read for it by the counter's own routes, under the
   * pharmacy permission). **Holds no `pharmacy.dispense.scheduled`**:
   * the Pharmacy Act 1948 §42 reserves the completion of a Schedule H/H1 dispense to a registered
   * pharmacist, and `handOver` refuses the transition rather than trusting a screen to hide it.
   * Holds no billing string either — the aide picks, the pharmacist bills.
   */
  {
    roleKey: "pharmacy_assistant",
    permissions: [
      "pharmacy.dispense.place",
      "pharmacy.dispense.read",
      "orders.read",
      "patients.read",
      "formulary.read",
      // PHARMACY STAGE D2 — the aide who picks is the one who sees the look-alike box: a near miss is theirs
      // to log. Blame-free; the reviewer alone is told who. DEFAULT — owner may change.
      "pharmacy.incidents.record",
      // PHARMACY STAGE D3 — the aide reads the fridge when the pharmacist is at the window. DEFAULT — owner may change.
      "pharmacy.coldchain.record",
      // PHARMACY STAGE D4 — the aide checks a tray and carries its restock. DEFAULT — owner may change.
      "pharmacy.trays.check",
    ],
  },  /**
   * PHARMACY P17 — THE PHARMACIST IN CHARGE, held IN ADDITION to `pharmacy`. The pharmacist named on
   * the drug licence maintains the statutory registers and produces them to the inspector, so the
   * unredacted H1 copy is theirs; every other pharmacist reads the sealed rows as the alias.
   */
  {
    roleKey: "pharmacy_incharge",
    permissions: [
      // IPD eMAR E4.3 (#735) — the in-charge covers the inpatient verify and issue like any pharmacist; README "IPD eMAR" prose.
      "ipd.emar.view", "ipd.emar.verify", "ipd.emar.issue",
      // MEDICAL CAMPS (#1156, decision 0107) — the camp's medicines: issue to the camp, give with batches, bring back.
      "camps.dispense",
      // OWNER 2026-10-02 — an item's standing discount to the patient (0 to 25%) is set by the in-charge,
      // whose own discount limit under the 2026-09-30 ruling is 25%. The counter does not hold it.
      "pharmacy.sale_items.discount",
      // #1069 (catalogue hygiene) — the in-charge approves a NEW drug item before it is sold, dispensed or ordered,
      // and reads the items view's data checks. Never one they added: the act refuses the asker. DEFAULT — owner may change.
      "pharmacy.items.approve",
      "pharmacy.register.read",
      "pharmacy.register.read_sealed",
      // SPEC #1070 — the in-charge corrects a posted bill too, and alone may correct the prescriber on a Schedule
      // H/H1 bill they did not sell (`bill-correction.ts`).
      "pharmacy.bills.correct",
      // P19 — the pharmacist named on the Form 20/21 licence records it.
      "pharmacy.retail.manage",
      // PHARMACY PARITY P3 — the in-charge prepares the pharmacy's supplier payment run and records it
      // paid, as the materials head does. DEFAULT — owner may change. The owner authorises.
      "materials.payments.prepare",
      "materials.payments.record",
      // PHARMACY PARITY P4 — the pharmacist named on the drug licence raises the destruction write-off
      // of expired stock (the medical superintendent approves it) and acts on a CDSCO drug alert: the
      // recall freeze and its register. DECIDED / DEFAULT — owner may change.
      "materials.writeoffs.manage",
      "materials.recall.manage",
      // PHARMACY PARITY P5 — the pharmacist in charge reads the office's reports and the margin; the
      // counter's `pharmacy` role reads neither (Healthray's live profit on the sale screen is not
      // copied). DEFAULT — owner may change.
      "pharmacy.reports.read",
      "pharmacy.reports.margin",
      // HOSPITAL NUMBERS (owner 2026-10-13, #777) — the in-charge reads the pharmacy's numbers tab. DEFAULT — owner may change.
      "pharmacy.metrics.read",
      // PHARMACY P6 — the pharmacist in charge holds the controlled-drug cabinet's key, witnesses, and records
      // its licences and the doctors trained to prescribe a narcotic drug. DEFAULT — owner may change.
      "pharmacy.ndps.custody",
      "pharmacy.ndps.witness",
      "pharmacy.licences.manage",
      // PHARMACY P6 (patient messages) — the in-charge records a patient's messaging consent at the desk, and
      // keeps the office's Messages side: the DLT ids, the WhatsApp names, the pharmacy's phone. DEFAULT —
      // owner may change.
      "pharmacy.messages.consent",
      "pharmacy.messages.manage",
      // PHARMACY STAGE D1 — the in-charge reports ADRs and manages the register: WHO-UMC causality, sent to
      // PvPI, closed. DEFAULT — owner may change.
      "pharmacy.adr.record",
      "pharmacy.adr.manage",
      // PHARMACY STAGE D2 — the in-charge logs medication errors and near misses and reviews them: root
      // cause, action taken, closed. DEFAULT — owner may change.
      "pharmacy.incidents.record",
      "pharmacy.incidents.review",
      // PHARMACY STAGE D3 — the in-charge adds and edits the fridges and closes an excursion: every held batch
      // released with its stability reason or written off. DEFAULT — owner may change.
      "pharmacy.coldchain.manage",
      // PHARMACY STAGE D4 — the in-charge sets up the emergency trays, names who keeps each and keeps its list (item,
      // par, expiry margin); and checks one like any pharmacist. DEFAULT — owner may change.
      "pharmacy.trays.check",
      "pharmacy.trays.manage",
      // OWNER RULINGS 2026-09-30 (money) — the in-charge approves a sale discount above 10% and up to 25%
      // (`pharmacy_discount_incharge`); an approver role that cannot open the queue is the silence
      // `materials_head` once had. Never their own ask: the kernel refuses the requester as approver.
      "approvals.requests.read",
      "approvals.requests.decide",
      // IPD DISCHARGE E3.2 (#730) — sees the discharge desk and confirms its own department's charges; README "IPD discharge" prose.
      "ipd.discharge.view", "ipd.discharge.confirm",
    ],
  },
  /**
   * PHARMACY STAGE D5 — THE ANTIMICROBIAL STEWARD, held IN ADDITION to a clinical role, as `pharmacy_incharge` is held
   * with `pharmacy`. DECIDED 2026-09-28 (owner: "I leave upon you to choose the right and logical role"), per ICMR
   * AMSP 2018: admin grants it to the infectious-disease physician; else the clinical microbiologist; else a senior
   * physician the medical superintendent names as AMSP lead. It is the `approverRole` of
   * `pharmacy_restricted_antimicrobial`, so it holds the generic approvals pair (a role named as approver that cannot
   * open the queue is the silence `materials_head` once had), and its own grant to read the request's prescription
   * line. It may not approve its own prescription: the counter's gate refuses a grant the prescriber gave.
   */
  {
    roleKey: "antimicrobial_steward",
    permissions: [
      "approvals.requests.read",
      "approvals.requests.decide",
      "pharmacy.antimicrobial.approve",
    ],
  },
  /**
   * PLAN 18-S RS8b — THE RADIOLOGY RESIDENT (DNB/MD trainee), appended. DECIDED, the Indian
   * teaching-hospital standard: a resident drafts, may issue a PRELIM to the treating doctor for
   * ER/STAT work, telephones and closes a critical call — and a FINAL report needs a consultant's
   * co-sign. So the role holds `radiology.reports.sign`, and `signReport` turns a resident's
   * signature into `awaiting_cosign` (never `signed`), which `publishReport` refuses with
   * `cosign_required` until a `radiologist` co-signs under their own second factor. The separation
   * is enforced on ROLE KEYS in `reports.ts` (`signsAsResident`, `cosignReport`), not on this
   * list — the resident needs `.sign` to reach the route at all.
   *
   * **NOT `radiology.reports.amend`** (an amendment is a consultant's signed correction), **NOT
   * `radiology.gates.override`** (the second clinical opinion on a gate is the consultant's) and
   * **NOT `radiology.definitions.manage` or `pcpndt.form_f.write`** (the books and the statutory
   * declaration are the consultant's). No holders at seed time: residents are rostered by the HOD.
   */
  {
    roleKey: "radiology_resident",
    permissions: [
      "radiology.worklist.read",
      "radiology.reports.write",
      "radiology.reports.sign",
      "radiology.reports.read",
      "radiology.criticals.ack",
      "radiology.definitions.read",
    ],
  },
  /**
   * STAFF ATTENDANCE (owner 2026-10-09) — THE ATTENDANCE COMMITTEE. It holds `attendance.all.read`
   * and NOTHING else: opening the app, one's own attendance and one's own notices need no
   * permission at all. A meeting request about a "Confirm" day is sent to this role's holders.
   * NOBODY is assigned to it here or in any seed — the owner assigns its members himself.
   */
  { roleKey: "attendance_committee", permissions: ["attendance.all.read"] },
  /**
   * COPILOT LEDGER E0.1 (decision 0064, owner-approved spec 2026-10-10, D2) — THE COPILOT STEWARD.
   * Plan §5 names the quality manager as steward: the monthly name sample (G6c), the eval refresh
   * and the halt drill. No quality role existed, so this one is minted holding the health read and
   * nothing else. NOBODY is assigned to it by any seed — the owner names the steward.
   */
  // OWNER RULING 2026-10-15 (#581) — the copilot steward halts (the monthly halt drill, G6d) and clears a
  // read/act/draft halt, like the owner and the MS. A global clear stays the owner's alone.
  { roleKey: "quality_manager", permissions: ["copilot.health.read", "copilot.halt.set", "copilot.halt.clear"] },
  /**
   * COPILOT LEDGER E0.1 (D2) — IT reads the copilot's health too (latency, failures, the cost meter
   * to come). `admin`'s `auth.*` set is `seed:admin`'s to write (GRANTED_BY_OTHER_SEEDS); this row
   * adds the one non-`auth` string, so `fullAdministrators` (which counts `auth.*` only) is unchanged.
   */
  // OWNER RULING 2026-10-15 (#581) — IT no longer halts the copilot; it keeps the health read.
  // LAB NUMBERS (owner 2026-10-13, #768) — admin reads the lab's counts and turnaround times too (owner's request).
  // HOSPITAL NUMBERS (owner 2026-10-13, #777) — and imaging's and the pharmacy's (owner: "not just admin but owner").
  // IPD BEDS E1.1 (#718) — and the Beds board.
  // E1.7 BIO-MEDICAL WASTE (#724) — and the waste board and its two legal reports.
  // E2.4 LINEN (issue #728) — the administration reads the linen board and holds the par levels and the condemn
  // approvals (a write-off needs a second person); it does not count or carry linen.
  { roleKey: "admin", permissions: ["copilot.health.read", "lab.metrics.read", "radiology.metrics.read", "pharmacy.metrics.read", "ipd.beds.view", "bmw.view", "bmw.manage", "linen.view", "linen.manage"] },
  /**
   * #618 / DECISION 0053 — the Pharmacology department's REVIEWER-ONLY seat. It signs CRK formulary entries
   * (`formulary.crk.sign`) and reads the formulary it signs for (`formulary.read`, the catalogue doctors read).
   * It does NOT hold `formulary.monograph.review`, the physician's review of the pharmacy monograph (owner
   * 2026-10-02), and no stock, sale or patient string. The owner names the faculty and residents who hold it.
   */
  {
    roleKey: "pharmacology_reviewer",
    permissions: ["formulary.read", "formulary.crk.sign"],
  },
  /**
   * STORES S1 (#1111, decision 0099) — THE NON-DRUG STORES. Two new DEPARTMENT-SCOPED roles: a holder is
   * assigned at an org department (`scope_type = 'department'`), and every shelf act is asked at the
   * shelf's department, so the in-charge of Housekeeping cannot touch Laundry's shelf. Neither holds a
   * `materials.*` string (the materials keeper check ignores scope). NOBODY is assigned by any seed.
   *   · `department_store_incharge` — receives at, uses from, checks and drafts a reorder for the shelf.
   *   · `department_head` — reads the shelf (and approves the department's tickets in S2).
   * The materials head keeps the Stores masters (`stores.masters.manage`, in its own row above).
   */
  // STORES S5a (#1115, decision 16): + `stores.purchase.request` (asked AT the department), "Ask to buy".
  // STORES S6a (#1116, decision 12): + `stores.ses.confirm` (AT the department), "Service to confirm".
  { roleKey: "department_store_incharge", permissions: ["stores.shelf.read", "stores.shelf.work", "stores.purchase.request", "stores.ses.confirm"] },
  // STORES S4b (#1114, decision 13): + `stores.assets.condemn`, the user department's seat (asked AT the department).
  // STORES S5a (#1115, decisions 14, 16): + `stores.purchase.request` and `stores.grn.qc` (the department's nominee), AT it.
  // STORES S5b (#1115, decision 9): + `stores.award.sign`, the user HOD's committee seat (asked AT the department).
  // STORES S6a (#1116, decision 12): + `stores.ses.confirm` (AT the department).
  { roleKey: "department_head", permissions: ["stores.shelf.read", "stores.indents.approve", "stores.assets.condemn", "stores.purchase.request", "stores.grn.qc", "stores.award.sign", "stores.ses.confirm"] },
  /**
   * STORES S2a (#1112, decisions 3, 5, 16). `department_head` above approves its department's tickets
   * (`stores.indents.approve`, asked AT the department). Two more roles, assigned by nobody:
   *   · `nursing_supervisor` — the duty nursing supervisor, a keeper of the night store (`stores.nightstore.issue`).
   *     The IPD train (#967) carries the same key and title; whichever lands second drops its copy at rebase.
   *   · `stores_auditor` — the internal auditor's seat: reads the Stores audit pack and nothing else.
   */
  // (stage-all) `nursing_supervisor`'s `stores.nightstore.issue` is merged into the IPD train's row below.
  { roleKey: "stores_auditor", permissions: ["stores.audit.read", "stores.assets.read"] },
  /**
   * STORES S2b (#1112, decision 7) — the porter: `support_staff`, the IPD train's (#967) key and title, whichever lands
   * second merges its grants into this row at rebase. Here it holds only `stores.carry`: take custody of an issued
   * ticket by scanning its label (or typing its last four digits), hand it on, bring it back undelivered. Assigned by nobody.
   */
  // (stage-all) `support_staff`'s `stores.carry` is merged into the IPD train's row below.
  /**
   * STORES S2c (#1119, decision 3) — the guard at the hospital gate: `security_guard`, the IPD train's (#967) key and
   * title, whichever lands second merges its grants into this row at rebase. Here it holds only `stores.gatepass.scan`:
   * scan a gate pass out and in. It never raises one, and the person who raised a pass is refused as its scanner.
   * Assigned by nobody.
   */
  // (stage-all) `security_guard`'s `stores.gatepass.scan` is merged into the IPD train's row above.
  /**
   * STORES S4a (#1114, decision 16) — the accounts seat: `accounts_officer`, the key and title S5 and S6 use (whichever
   * lands second merges its grants into this row at rebase). Here it holds only `stores.assets.export`: the month's
   * asset additions for Tally's fixed-asset register (cost, GST, put-to-use date, GRN and bill). Assigned by nobody.
   */
  // STORES S4b (#1114, decision 13): + `stores.assets.condemn`, the accounts seat of the condemnation committee.
  // STORES S5a (#1115, decision 15): + `stores.budget.manage`, the departments' month budgets.
  // STORES S5b (#1115, decision 9): + `stores.award.sign`, the accounts head's committee seat.
  // STORES S6a (#1116, decision 12): + the paying desk — books bills, prepares and records payments, the Tally export, the
  // audit pack. Still assigned by nobody.
  {
    roleKey: "accounts_officer",
    permissions: [
      "stores.assets.export", "stores.assets.condemn", "stores.budget.manage", "stores.award.sign",
      "materials.bills.manage", "materials.payments.prepare", "materials.payments.record", "pharmacy.tally.export", "stores.audit.read",
      // STORES S6b (#1116, decision 12) — keeps the CA's TDS and GST-credit tables (save, record the CA's signature),
      // lower-deduction certificates and MSME objections. Shipped with no table: nothing is computed until the CA signs.
      "stores.tax.manage",
    ],
  },
  /**
   * STORES S5a (#1115, decision 16) — the buyer: `purchase_officer`, seeded with no holders (the materials head buys
   * until one is appointed). The buying desk only: the store's requests, bands and the supplier's Stores fields. Never
   * an approval: the buyer approves nothing it will buy (and is refused as an HOD's delegate).
   */
  { roleKey: "purchase_officer", permissions: ["stores.buying.manage"] },
  /**
   * E0.1 TASK ENGINE (issue #713, decision 0072) — no housekeeping or nursing-supervisor role existed, so two are
   * minted, by the standard Indian corporate-hospital split: the people who DO service work (ward attendants,
   * housekeeping, porters) hold `tasks.work` and nothing else; the services supervisor sees the board, assigns,
   * cancels and verifies. A kind's escalations go to `services_supervisor`. NOBODY is assigned to either by any seed.
   */
  // E1.7 BIO-MEDICAL WASTE (issue #724) — the people who carry waste generate, weigh, collect and store bags
  // (`bmw.handle`); the services supervisor is the BMW supervisor: the board, the handover to the treatment
  // facility, disputes and the legal reports. DECIDED by the standard Indian corporate-hospital split.
  // E2.4 LINEN (issue #728) — the ward attendants and linen handlers top up, return soiled and infected linen, count,
  // send and receive laundry and raise a condemn (`linen.handle`); the services supervisor is the linen supervisor: the
  // board, par levels and condemn approvals. DECIDED by the standard Indian corporate-hospital split.
  // E1.6 TRANSPORT (#723) — porters are support staff (one cadre with ward attendants): their transport card details.
  // E4.4 DIET (#736) — the ward's food-service attendant takes the meal-delivery task and taps a tray delivered or refused.
  // LD-1 (#978, decision 0087) — the laundry's washermen are support staff: they run the machines (`linen.plant`).
  // LD-2 (#979) — and they exchange staff uniforms at the laundry counter (`linen.uniform`).
  // STORES S2b (#1112, decision 7) — the porter's `stores.carry` (merged here from the Stores row).
  { roleKey: "support_staff", permissions: ["tasks.work", "bmw.handle", "linen.handle", "linen.plant", "linen.uniform", "transport.work", "diet.serve", "stores.carry"] },
  /**
   * E1.4 HOUSEKEEPING (issue #721, decision 0072) — the services supervisor IS the housekeeping supervisor: the
   * housekeeping board, and the check of a TERMINAL clean (isolation, infection, death), which NABH infection
   * control keeps with the supervisor alone. A routine clean is also checked by `ipd.beds.clean` holders.
   */
  {
    roleKey: "services_supervisor",
    permissions: [
      "tasks.view", "tasks.work", "tasks.supervise", "bmw.view", "bmw.handle", "bmw.manage", "linen.view", "linen.handle", "linen.manage",
      // LD-1 (#978, decision 0087) — the linen supervisor runs the plant and its quality check.
      "linen.plant", "linen.qc",
      // LD-2 (#979, decisions 0087 and 0092) — and the vendor desk (challans, returns, reports, bills, tags, licences) and uniforms.
      "linen.vendor", "linen.uniform",
      "housekeeping.view", "housekeeping.verify_terminal",
      // HK-1 (#973, decision 0086) — the housekeeping supervisor sets up areas and staff, publishes the rota and
      // confirms cleans and rounds.
      "housekeeping.setup.manage", "housekeeping.rota.manage", "housekeeping.confirm",
      // HK-2 (#974, decision 0086) — the floor supervisor keeps each floor's housekeeping store: raises its indents on the
      // central store and receives what is issued (the existing materials flow; the store names this role its custodian).
      "materials.stock.read", "materials.stock.receive",
      // E1.5 MAINTENANCE (issue #722) — the maintenance board; raise; cancel a ticket raised in error or re-dispatch
      // one whose task was cancelled. Told when an item is flagged for replacement. NOT the confirmation: that is
      // the nurse's (`ipd.beds.clean` or `maintenance.confirm`).
      "maintenance.view", "maintenance.raise", "maintenance.manage",
      // E1.6 TRANSPORT (#723) — the services supervisor runs the transport board too.
      "transport.manage",
    ],
  },
  /**
   * HK-1 (#973, decision 0086) — no infection-control role existed, so one is minted, by the standard NABH split: the
   * infection control nurse/officer checks terminal cleans beside the housekeeping supervisor and reads the boards.
   */
  {
    roleKey: "infection_control",
    permissions: ["tasks.view", "housekeeping.view", "housekeeping.verify_terminal", "housekeeping.confirm"],
  },
  /**
   * E1.5 MAINTENANCE (issue #722, decision 0072) — no engineering role existed, so one is minted, by the standard
   * Indian corporate-hospital split: the ENGINEERING department's technicians (electrician, plumber, AC, carpenter)
   * take the general repair tasks (skill `maintenance`); biomedical engineering keeps the equipment. They hold the
   * task engine's list and acts, the maintenance board and raise. NOBODY is assigned to it by any seed.
   */
  {
    roleKey: "maintenance_staff",
    permissions: ["tasks.view", "tasks.work", "maintenance.view", "maintenance.work", "maintenance.raise"],
  },
  /**
   * E4.4 DIET (issue #736, decision 0072) — no dietary role existed, so two are minted by the standard Indian
   * corporate-hospital split: the DIETICIAN (clinical nutrition: orders and changes diets, NPO, the consult queue, the
   * meal rounds' cut-offs, and the kitchen's lists when the kitchen is short) and the KITCHEN STAFF (food service:
   * build, print and dispatch the meal lists). The ward nurse gets `diet.view`, `diet.npo`, `diet.serve` and `diet.clinical.view` when the ipd-nursing
   * lane seeds the nursing roles (the `transport.request` precedent). NOBODY is assigned by any seed.
   */
  { roleKey: "dietician", permissions: ["diet.view", "diet.order", "diet.npo", "diet.serve", "diet.kitchen", "diet.manage", "diet.clinical.view", "tasks.view"] },
  { roleKey: "kitchen_staff", permissions: ["diet.view", "diet.kitchen"] },
  /**
   * CN-1 CANTEEN (#977, decision 0088) — the canteen's two roles. The cashier sells at a till, closes the day and asks
   * finance for a family meal; the canteen manager keeps the outlets, tills, menu, prices, cost centres, free-meal rules,
   * bed-class meals and bed QRs, and may sell. Finance (`billing_manager`) holds the money rules. NOBODY is assigned.
   */
  { roleKey: "canteen_cashier", permissions: ["canteen.sell", "canteen.view"] },
  { roleKey: "canteen_manager", permissions: ["canteen.manage", "canteen.sell", "canteen.view"] },
  /**
   * IPD NURSING E4.1 (#733, decision 0072) — THE WARD NURSING ROLES, which no seed had: the admission workflow, the
   * transfer and the discharge cascade already NAME `ward_nurse` and `nursing_supervisor` (`admission-workflow.ts`
   * `IPD_ACTOR_ROLE_KEYS`, `discharge.ts` `IPD_DEPARTMENT_ROLES.ward`). DECIDED by the standard Indian corporate-hospital
   * ladder: staff nurse (`ward_nurse`) → shift in-charge / nursing supervisor (`nursing_supervisor`) → nursing
   * superintendent (`nursing_superintendent`, the head of nursing). NONE holds `ipd.condition.set`: the condition word
   * the family sees is the doctor's alone. The family's callback requests go to the nurse in charge (spec §4.9 G), so
   * `nursing_supervisor` holds `ipd.family.issue`. NOBODY is assigned to these roles by any seed.
   */
  {
    roleKey: "ward_nurse",
    permissions: [
      // ER lane 7 (#814) — call a code (Code Blue / Code Grey anywhere), the resuscitation record. README "Emergency codes" prose.
      "er.codes",
      "ipd.nursing.view", "ipd.vitals.record", "ipd.assessment.record", "ipd.handover.shift",
      "ipd.beds.view", "ipd.beds.clean", "ipd.transfer.start", "ipd.transfer.accept", "ipd.discharge.view", "ipd.discharge.confirm",
      "maintenance.raise", "maintenance.confirm", "transport.request",
      // INTEGRATION (ipd-stage, DECIDED — owed by diet's MAP §5): the ward nurse sees the diet, marks NPO and serves.
      "diet.view", "diet.npo", "diet.serve", "diet.clinical.view",
      // IPD eMAR E4.3 (#735) — the bedside: scan, give, hold, refuse, miss, the second-nurse PIN, infusions, narcotic wastage, a
      // read-back verbal order; reprints an unreadable wristband; a dose given in error goes to the medication-incident log.
      // README "IPD eMAR" prose.
      "ipd.emar.view", "ipd.emar.give", "ipd.band.print", "pharmacy.incidents.record",
      // WM-2 (#983, decisions 0089 / 0091) — ward stock used on a patient goes on the bill. README "Ward safety" prose.
      "ipd.ward_stock.use",
      // ICU IC-1 (#984) — the ICU bedside: link devices, chart and sign hours, acknowledge alarms, bundles, the family log.
      // README "ICU core" prose.
      "icu.view", "icu.care",
      // LD-1 (#978) — seals linen bags at the bed and places linen holds; README "Laundry" prose.
      "linen.handle",
    ],
  },
  {
    roleKey: "nursing_supervisor",
    permissions: [
      // STORES S2a (#1112, decision 5) — a keeper of the night store (merged here from the Stores row).
      "stores.nightstore.issue",
      // ER lane 7 (#814) — call a code (Code Blue / Code Grey anywhere), the resuscitation record. README "Emergency codes" prose.
      "er.codes",
      "ipd.nursing.view", "ipd.vitals.record", "ipd.assessment.record", "ipd.handover.shift", "ipd.ews.respond",
      "ipd.beds.view", "ipd.beds.clean", "ipd.transfer.start", "ipd.transfer.accept", "ipd.discharge.view", "ipd.discharge.confirm",
      "ipd.family.issue",
      // WM-1 (#982, decision 0089) — the supervisor assigns as the in-charge does, and floats nurses between wards.
      // README "Ward nurses" prose.
      "ipd.nursing.assign", "ipd.nursing.float",
      "maintenance.raise", "maintenance.confirm", "transport.request",
      // INTEGRATION (ipd-stage, DECIDED — owed by diet's MAP §5): as the ward nurse.
      "diet.view", "diet.npo", "diet.serve", "diet.clinical.view",
      // IPD eMAR E4.3 (#735) — as the ward nurse, and reads the override counts; README "IPD eMAR" prose.
      "ipd.emar.view", "ipd.emar.give", "ipd.band.print", "pharmacy.incidents.record",
      // WM-2 (#983) — as the ward nurse, and reads the ward's quality and the restraint register; README "Ward safety" prose.
      "ipd.ward_stock.use", "ipd.ward.quality",
      // ICU IC-1 (#984) — as the ward nurse (the station rung falls back to the supervisor). README "ICU core" prose.
      "icu.view", "icu.care",
      // LD-1 (#978) — as the ward nurse, and as the nurse in-charge releases an MLC linen hold to the police.
      "linen.handle", "linen.hold.release",
    ],
  },
  {
    roleKey: "nursing_superintendent",
    // INTEGRATION (ipd-stage, DECIDED): the nursing superintendent reads the diet (`diet.view`, `diet.clinical.view`).
    // IPD eMAR E4.3 (#735): reads the MAR and the override counts (`ipd.emar.view`); README "IPD eMAR" prose.
    // WM-1 (#982): reads every ward's cockpit and floats nurses across the hospital; README "Ward nurses" prose.
    permissions: [
      "ipd.nursing.view", "ipd.ews.respond", "ipd.beds.view", "ipd.discharge.view", "ipd.family.issue", "diet.view", "diet.clinical.view", "ipd.emar.view",
      "ipd.nursing.assign", "ipd.nursing.float",
      // WM-2 (#983): every ward's quality read and the restraint register (the MHCA monthly report); README "Ward safety" prose.
      "ipd.ward.quality",
      // #1009 (decision 0089 rule 5): verifies a nurse's council registration (an agency nurse witnesses only then).
      "ipd.nursing.registration.verify",
    ],
  },
  /**
   * WM-1 (#982, decision 0089) — THE WARD IN-CHARGE: the shift's charge nurse, who publishes the ward's assignment (every
   * occupied bed to one registered nurse), reassigns with a reason and watches the cockpit. Held BESIDE `ward_nurse` (she
   * is a registered nurse; the bedside strings come from that role). NOBODY is assigned by any seed. README "Ward nurses"
   * prose.
   */
  // WM-2 (#983, decisions 0089 / 0091): the ward's quality read and restraint register. #1008: the par top-up is a
  // materials indent raised from the ward's store, so the in-charge receives there (`materials.stock.receive`, the
  // README materials table's `ward_incharge` column). README "Ward safety" prose.
  { roleKey: "ward_incharge", permissions: ["ipd.nursing.view", "ipd.nursing.assign", "ipd.beds.view", "ipd.ward.quality", "materials.stock.receive"] },
  /**
   * WM-1 (#982, decision 0089) — THE STUDENT NURSE: paired with a registered nurse on the shift map, never a bed's only
   * nurse. Reads the ward and records vitals; medicines and every signature stay with the registered nurse (student
   * medicine limits are WM-2, #983). NOBODY is assigned by any seed. README "Ward nurses" prose.
   */
  { roleKey: "student_nurse", permissions: ["ipd.nursing.view", "ipd.vitals.record", "ipd.beds.view"] },
  /**
   * WM-2 (#983, decision 0089 rule 5) — THE AGENCY NURSE: a registered nurse from an agency, held BESIDE `ward_nurse` (the
   * bedside strings come from that role). The role is a marker the acts read: an agency nurse never takes the ward's
   * narcotic keys and never counts or signs a narcotic count. NOBODY is assigned by any seed. README "Ward safety" prose.
   */
  { roleKey: "agency_nurse", permissions: ["ipd.nursing.view"] },
  /**
   * ER lane 1 (#808, decision 0076) — the CASUALTY NURSE. No role existed for the emergency department's nurses; the
   * standard Indian corporate-hospital split keeps them apart from the ward nurse (different clocks, different acts).
   * Lane 1 grants the arrival and the board: at night the casualty nurse registers the arrival and prints the band
   * when no clerk is at the ER desk. Triage (`er.triage`) arrives with lane 2. NOBODY is assigned by any seed.
   */
  // ER lane 2 (#809) — `er.triage`: the casualty nurse triages by ESI, re-triages, records vitals, places in bays.
  // ER lane 3 (#810) — `er.care`: notes, the ER issue and the doses (a high-alert dose with a second person), consent.
  // ER lane 4 (#811) — `er.mlc`: the intimation, belongings and the evidence chain (a second person's PIN).
  // ER lane 5 (#812) — `er.disposition`: LWBS and abscond (the doctor's acts check the doctor role).
  // ER lane 8 (#815) — `er.mci`: START / JumpSTART tags and the MCI board during a Code Yellow.
  { roleKey: "er_nurse", permissions: ["er.mci", "er.codes", "er.board.view", "er.board.wall", "er.arrival.register", "er.triage", "er.care", "er.mlc", "er.disposition"] },
  /**
   * ER lane 9 review (#894, DECIDED) — the ER WAITING-AREA TV. A public screen shows tokens and stage words
   * (`er.board.waiting`) and nothing else; it is a seat of its own so that its sign-in cannot open the staff wall board
   * (`er.board.wall`, which the `display` seat keeps). NOBODY is assigned to it by any seed. README "Emergency arrival" prose.
   */
  { roleKey: "waiting_display", permissions: ["er.board.waiting"] },
  /**
   * ICU IC-1 (#984, decision 0090) — THE TWO ICU ROLES no seed had. DECIDED by the standard Indian corporate-hospital
   * ICU: the INTENSIVIST (the ICU consultant: decides ICU requests — the `ipd_icu_admission` approval's second decider,
   * `approval-types.ts` — sets alarm limits, is the ladder's last rung, gives the family's daily update) and the ICU
   * IN-CHARGE (the hall's senior nurse: the station rung, the gateway and its maps, missed bundles, alarm storms, the
   * "set on the monitor" tasks). Both read the ward nursing chart and record vitals. NOBODY is assigned by any seed.
   * README "ICU core" prose.
   */
  {
    roleKey: "intensivist",
    permissions: ["icu.view", "icu.request", "icu.decide", "icu.care", "ipd.nursing.view", "ipd.vitals.record", "ipd.beds.view"],
  },
  {
    roleKey: "icu_incharge",
    permissions: ["icu.view", "icu.care", "icu.manage", "ipd.nursing.view", "ipd.vitals.record", "ipd.beds.view"],
  },
  /**
   * ATTENDANCE REGISTER (#1175, owner 2026-12-10) — HR & PAYROLL. Everyone's attendance with check-in
   * and check-out times, the register and the year, and their downloads: `attendance.all.read` and
   * NOTHING else. Meeting requests stay with the Attendance Committee (they go to that ROLE, not to the
   * permission). The admin role does not get it automatically; an administrator assigns it.
   */
  { roleKey: "hr_payroll", permissions: ["attendance.all.read"] },
  /**
   * HR-0 (#1178, owner 2026-12-10) — THE HR HEAD: staff records (`hr.staff.read`), joining, job changes,
   * notice and exit (`hr.staff.manage`), and everyone's attendance (`attendance.all.read`). Login
   * creation stays with the administrator; `hr_payroll` is unchanged. Seeded with no holders.
   */
  { roleKey: "hr_head", permissions: ["hr.staff.read", "hr.staff.manage", "attendance.all.read"] },
  /**
   * HR-6 (#1184, owner 2026-12-10) — THE GRIEVANCE COMMITTEE: grievance case files and nothing else (no staff
   * records). Seeded with no holders.
   */
  { roleKey: "grievance_committee", permissions: ["hr.grievance.manage"] },
  /**
   * HR-6 (#1184, owner 2026-12-10) — THE POSH INTERNAL COMMITTEE (POSH Act 2013): POSH complaint files and
   * nothing else. The only holders of `hr.posh.manage`. Seeded with no holders.
   */
  { roleKey: "posh_internal_committee", permissions: ["hr.posh.manage"] },
  /**
   * HR-6 (#1184, amended 2026-12-11) — THE DISCIPLINARY AUTHORITY: discipline case files and nothing else. The
   * HR head reaches grievance and discipline files by ALSO holding `grievance_committee` and this role (Admin →
   * Users): spec #1178 D1 pins `hr_head`'s exact permissions. Seeded with no holders.
   */
  { roleKey: "disciplinary_authority", permissions: ["hr.discipline.manage"] },
  /**
   * HR-7 (#1185, owner 2026-12-10) — THE STAFF HEALTH DOCTOR: the occupational health register (hepatitis B,
   * exposures with PEP, the yearly health check), `hr.occhealth.manage` and nothing else. Nobody else holds
   * it — not the HR head, the owner or the administrator. Seeded with no holders.
   */
  { roleKey: "staff_health_doctor", permissions: ["hr.occhealth.manage"] },
];

/**
 * ═══ WHY `auth.break_glass.use` IS NOT GRANTED TO ANY CLINICAL ROLE — MEASURED 2026-08-26 ═══
 *
 * AMENDED 2026-09-28 (owner ruling): `medical_superintendent` now holds it — see its ROLE_MODEL
 * row. That grant has ONE door, the sealed-record merge step (`modules/patients/merge.ts`, PR #373);
 * everything below about ROUTES is still true, and it is why no clinical or ER role holds the
 * string. The measurement that follows is the 2026-08-26 one, kept as written.
 *
 * It is the obvious fourth Group C row and it is DELIBERATELY ABSENT, because granting it today
 * would ship a lie. Spec §14 promises "ER staff can open any record instantly"; the honest state of
 * the tree is that **break-glass unlocks nothing at all**.
 *
 * `PermissionGuard` consults `hasActiveBreakGlass` only when a route's requirement carries
 * `breakGlassBypass: true` (`guards.ts`). **NO ROUTE IN THIS TREE SETS IT.** The only occurrences of
 * that flag are its own type definition, the decorator signature, the guard's check, and one
 * comment. Separately, the confidentiality gate that would matter most is not a route guard at all:
 * `patients.confidential.read` is read through direct `hasPermission` calls inside
 * `search-provider.ts`, `search.ts` and `qr.ts`, which the guard's bypass could never reach.
 *
 * So a doctor granted this permission could record a grant, fill the review queue, and open exactly
 * nothing. That is worse than the current gap: it manufactures the APPEARANCE of an emergency path,
 * and the first person to rely on it would do so in an emergency.
 *
 * WHAT IT NEEDS IS A RULING PLUS WIRING, not a role row: which routes accept a bypass, whether a
 * bypass may cross the confidential gate (spec §14 says a VIP record is restricted BEYOND normal
 * RBAC, so "open any record" and "confidential stays sealed" are in direct tension and only the
 * owner can resolve it), and only then which roles hold the key. It is written up in
 * `docs/superpowers/plans/reports/2026-08-26-roles-access-relay.md` §7.
 */

/**
 * THE TWENTY-THREE DECLARED PERMISSIONS NO ROLE HOLDS YET, EACH WITH ITS REASON.
 *
 * SEVENTEEN until 2026-08-23, when the owner ruled the four `workflow.definitions.*` strings onto
 * roles and this list shrank by four — exactly the mechanism the last paragraph below predicted.
 *
 * THIS IS NOT AN EXCEPTIONS LIST AND MUST NOT BE READ AS ONE. An exception says "unreachable on
 * purpose". Nine of the thirteen still say "no owner ruling exists yet" — a decision waiting to be
 * made rather than a door deliberately nailed shut, and writing the second as the first is how a
 * gap becomes a decision nobody made. The four `workflow.instances.*` strings are now the OTHER
 * kind and say so in their reason: they guard a controller no live path traverses.
 *
 * The day any of them gains a holder this list shrinks by one, the census in
 * `test/seed-roles.test.ts` fails, and the commit that grants it has to say so.
 */
export const NOT_YET_MODELLED: readonly NotYetModelled[] = [
  // The four `workflow.definitions.*` strings LEFT this list on 2026-08-23: the owner ruled the
  // Class A ceremony onto `opd_admin` (draft), `owner` (approve + activate) and
  // `medical_superintendent` (approve). See ROLE_MODEL above and the README paragraph beneath the
  // OPD permission table. The four below stay, and the reason is now specific rather than pending.
  ...[
    "workflow.instances.start",
    "workflow.instances.transition",
    "workflow.instances.read",
    "workflow.instances.remediate",
  ].map((permission) => ({
    permission,
    reason:
      "the generic workflow-instance controller is not on any live path: `modules/opd/encounters.ts` " +
      "calls `startInstance` and `transition` in-process, so the OPD flow never traverses these " +
      "routes; granting them would mint authority no role needs (owner ruling 2026-08-23)",
  })),
  {
    permission: "patients.confidential.read",
    reason:
      "spec section 14 confidential/VIP visibility beyond normal RBAC — it wants an owner ruling " +
      "about WHO may see a confidential record, and Plan 11d does not have one",
  },
  // PLAN 22c-A T1/DD7's two privacy-write strings LEFT this list on 2026-08-29, the day after they
  // joined it: the owner ruled that `mrd_officer` holds both, beside the `patients.merge` it already
  // had. That is the shortest stay any entry has had bar `staff.reports.drill`, and it is what this
  // list is FOR — a permission parked with a reason until somebody rules, never a permanent home.
  // `patients.confidential.read` stays: SEEING a confidential record is a different question, and it
  // has not been asked.
  // ─────────── PLAN 17 PHASE 0 T5 — the four `orders.*` strings, held by nobody ───────────
  //
  // THE ENVELOPE HAS NO CONSUMERS ON THE DAY IT LANDS, and that is what makes granting any of
  // these premature rather than cautious: no manifest claims an order KIND, so `placeOrder`
  // refuses everything with `unknown_kind` and there is no route to reach. A role granted
  // `orders.place` today would hold authority over nothing — and would be the reason nobody
  // checks the grant again when Plan 17's lab module gives it something to do.
  //
  // Each string gets its holder from the plan that gives it a surface: 17 grants `orders.place`
  // and `orders.read` beside its own `lab.orders.place`; 18a does the same for imaging.
  // ─────────── PLAN 17 T2 — THREE OF THE FOUR `orders.*` STRINGS LEFT THIS LIST ───────────
  //
  // `orders.place`, `orders.read` and `orders.cancel` are GRANTED as of this commit, exactly as
  // phase 0's own entries above predicted: *"Each string gets its holder from the plan that gives
  // it a surface: 17 grants `orders.place` and `orders.read` beside its own `lab.orders.place`."*
  // The pair is granted together because `placeOrder` requires BOTH, so either alone is authority
  // over nothing. `orders.cancel` goes with them under the same entry's own rule — *"a departmental
  // decision"* — and Plan 17 is the department making it: `doctor`, `pathologist` and
  // `lab_reception` may call off a lab order, and nobody else can.
  //
  // Holders as of this commit: `doctor`, `pathologist`, `lab_reception` (all three strings);
  // `lab_technician`, `phlebotomist`, `surgeon`, `ot_incharge` (read, and place for the two OT
  // roles' pre-op panel).
  //
  // **`orders.read.restricted` STAYS**, and it is the one that matters: it is the Class-A grant
  // phase 0 handed to the owner, and this phase deliberately does not take it. Nothing in Plan 17
  // needs it — the lab's own worklists read the lab's own tables, and the ordering clinician
  // already sees their own restricted item through `read.ts`'s clinician leg. Granting it to run a
  // bench would decide, without anyone noticing, that a role may read every restricted
  // investigation in the building.
  {
    permission: "orders.read.restricted",
    reason:
      "PLAN 17 PHASE 0 / DD11 — the same argument `patients.confidential.read` above is still " +
      "waiting on an owner for, one door over. This buys the HIV order, the exposure-protocol " +
      "source test and the PCPNDT-class USG that the ward's list omits; the ordering clinician " +
      "already sees their own without it. Handing it out with `orders.read` would decide, " +
      "without anyone noticing, that every clerk may read every restricted investigation in the " +
      "building — so it is a Class-A grant the runbook hands to the owner",
  },
  // `approvals.requests.create` LEFT this list on 2026-09-02: the owner ruled it onto
  // `lab_reception` (Plan 17c §7, decision 1) — the counter asks, the billing manager decides.
  // ──────────────────────────────── PLAN 09 / DD18 — the ten ────────────────────────────────
  //
  // DD18 grants the counter's four (see ROLE_MODEL above) and enters everything partner-facing
  // here, WITH ITS REASON. The reason is the tariff precedent word for word, and it has three
  // parts that all have to be true at once: no role model for these is published anywhere, the
  // pilot's catalogs and agreements are seeded by script rather than maintained by a human at a
  // route (DD3), and every lane they guard ships structurally OFF pending the owner's O-8 ruling
  // on the CA/counsel register. Granting them now would mint authority nobody has asked for, on a
  // trust hospital, for routes that refuse to do anything.
  //
  // AND THIS LIST IS STILL NOT AN EXCEPTIONS LIST. The day the owner rules O-8, these entries
  // leave it, the census below fails, and the commit that grants them has to say so. That is the
  // mechanism working.
  {
    permission: "membership.catalog.manage",
    reason:
      "IT GUARDS NO ROUTE (measured 2026-08-26): its only occurrence in the tree is the membership " +
      "manifest itself. The pilot's plan and coupon catalogs are CONFIG ROWS loaded at " +
      "commissioning rather than maintained by a human at a route (Plan 09 DD3), so there is " +
      "nothing for a holder to reach. Its two siblings — import.run and reconcile.operate — DO " +
      "guard live routes and left this list on 2026-08-26 with the membership_admin role. This one " +
      "waits for the screen that would justify it",
  },
  ...[
    "partners.counterparty.manage",
    "partners.agreement.manage",
    "partners.attribution.issue",
    "partners.ledger.read",
    "partners.statement.import",
    "partners.receivable.operate",
    "partners.pnl.read",
  ].map((permission) => ({
    permission,
    reason:
      "every partner-facing lane ships structurally OFF pending the owner's ruling on the " +
      "CA/counsel register (Plan 09 O-8, deliberately NOT taken this phase): commission accrual, " +
      "receivable expectations and coupon issuance are each gated by a config flag that defaults " +
      "false, no role model for partner administration is published anywhere, and the pilot's " +
      "partners and agreements are seeded at commissioning (Plan 09 DD3/DD18)",
  })),
];

/**
 * The grants OTHER seed scripts already write, derived from the SAME manifests those scripts
 * install so this file cannot become a second copy of them (§2.54). The reachability census
 * counts them as held: they are, on any deployment where those two scripts have run — which
 * production has, measured.
 */
export const GRANTED_BY_OTHER_SEEDS: readonly {
  seed: string;
  roleKey: string;
  permissions: readonly string[];
}[] = [
  { seed: "seed:admin", roleKey: "admin", permissions: authManifest.permissions },
  { seed: "seed:ops", roleKey: "duty_manager", permissions: opsManifest.permissions },
];

/**
 * Titles for the three roles no shipped constant carries. `pharmacy` is a column in the README's
 * OPD permission table and is in NO role-keys constant anywhere in the tree; `cashier` and
 * `billing_manager` are created by `seed:billing` and are absent from `OPD_ROLE_KEYS`. The other
 * six titles are IMPORTED from `OPD_ROLE_KEYS` rather than re-listed, because a fourth copy of
 * "the role keys" is exactly the mechanism this plan exists to close.
 */
export const LOCAL_ROLE_TITLES: Readonly<Record<string, string>> = {
  /**
   * FD-30 — declared HERE and not in `OPD_ROLE_KEYS` for the reason that constant's own users give:
   * `OPD_ROLE_KEYS` is the set the `opd_visit` workflow definition names in its Class A policy, and
   * the scribe is not a party to that policy. It is a station on the OPD road, not a signatory.
   */
  opd_scribe: "OPD Door Scribe (paper-slip transcription)",
  // Owner ruling 2026-10-06 (B) — the seat that photographs the doctor's paper and, by doing so, marks the visit consulted.
  opd_slip_desk: "OPD Slip Desk (photographs the prescription slip)",
  // #618 / decision 0053 — signs the CRK formulary; no stock, sale or patient access.
  pharmacology_reviewer: "Pharmacology Reviewer (signs CRK formulary entries)",
  pharmacy: "Pharmacy (prescription verification)",
  cashier: "Cashier",
  billing_manager: "Billing Manager",
  // Group A, 2026-08-26. None of the three is in `OPD_ROLE_KEYS` and none should be: they are not
  // OPD stations. `tariff_editor` has no staffing card of its own — the price list is maintained by
  // whoever the owner designates, and the card list is a workforce document rather than an RBAC one.
  tariff_editor: "Tariff Editor (drafts the price list; the owner activates)",
  membership_admin: "Membership Administrator (holder-book import and the reconcile queue)",
  biomedical_engineer: "Biomedical Engineer (device and analyzer interfaces, equipment repairs)",
  mrd_officer: "MRD Officer (records; requests merges, never approves one)",
  // PLAN 14 / DD11, 2026-08-27. Neither is an OPD station, so neither is in `OPD_ROLE_KEYS`.
  // § 4A item 5: these KEYS are the brainstorm's S10 names and they are what the code matches on.
  // If the owner's org chart says "Purchase Manager" or "Store In-charge", the TITLE changes here
  // and the key does not — `ensureRole(db, key, title)` takes both, and a key rename would orphan
  // every `role_assignments` row and every `role_permissions` grant already written against it.
  materials_head: "Materials Head (item and vendor masters, QC verdicts, recall freeze)",
  storekeeper: "Storekeeper (receives, issues and moves stock; does not sign the QC verdict)",
  // PLAN 15 / DD14, 2026-08-28. None is an OPD station, so none is in `OPD_ROLE_KEYS`. The KEYS are
  // spec §11.16-A's names and are what the code matches on — `signIn` checks `anaesthetist`,
  // `overrideGate` checks `surgeon` AND `anaesthetist`. If the owner's org chart says "OT Manager"
  // or "Scrub Nurse", the TITLE changes here and the key does not: a key rename would orphan every
  // `role_assignments` row and every `role_permissions` grant already written against it.
  ot_incharge: "OT In-charge (runs the list; cannot override a gate, publish criteria or bill)",
  surgeon: "Surgeon (operates; one half of the two-actor clinical gate override)",
  anaesthetist: "Anaesthetist (signs the case in; the other half of the override)",
  ot_nurse: "OT Nurse (cockpit, counts and implant scanning; does not discharge)",
  recovery_nurse: "Recovery Nurse (PACU scoring and the escort-gated discharge)",
  // OWNER RULING 2026-08-29 (Plan 07c T9 / DD14). Not an OPD station — a governance seat, held by
  // ONE person on purpose. The key is what the code matches on; if the org chart calls the person
  // something else, the TITLE changes here and the key does not.
  security_guard: "Security Guard (scans attendant and visitor passes at the ward door)",
  staff_auditor: "Staff Auditor (reads a named colleague's figures, and may open the patient rows behind them)",
  daycare_coordinator: "Day-care Coordinator (books cases, chases gates, publishes the list)",
  // PLAN 17 T2 / DD16, 2026-08-29. None of the four is an OPD station — a bench is not a consulting
  // room — so none is in `OPD_ROLE_KEYS`. The KEYS are 02 S10's names (cards 16, 17 and 36) and are
  // what the code matches on: the `lab_item` definition's `verify` transition declares
  // `pathologist`, and DD11's SoD refusal reads `entered_by` rather than a role. If the owner's org
  // chart says "Chief Pathologist" or "Lab Front Desk", the TITLE changes here and the key does not
  // — a key rename would orphan every `role_assignments` row and every `role_permissions` grant
  // already written against it.
  pathologist: "Pathologist (verifies and signs reports; the only role that may release a result)",
  lab_technician: "Lab Technician (accessions, runs the bench and keys results; never verifies)",
  phlebotomist: "Phlebotomist (calls the queue, scans the patient, draws and labels the tube)",
  lab_reception: "Lab Reception (orders, bills, prints the signed report and hands it over; reads no result before signature)",
  // PLAN 18a T2 — the four radiology roles. Each title names the SEPARATION the role is defined by,
  // because a staffing card is where a hospital administrator decides who to assign, and "can this
  // person sign a report?" is the question the card has to answer without reading the code.
  radiologist: "Radiologist (reports, signs, amends; overrides a gate with a reason; writes Form F)",
  radiographer: "Radiographer (checks in, satisfies the safety gates, acquires; signs no report)",
  radiation_safety_officer:
    "Radiological Safety Officer (AERB licences, QA records and the machine block, TLD badges; no clinical act)",
  radiology_receptionist: "Imaging Reception (orders, schedules, bills; satisfies no safety gate)",
  // 18-S RS5 — the prep & safety bay's nurse.
  radiology_nurse: "Radiology Nurse (prep bay: satisfies the prep gates, records contrast and reactions; overrides nothing — asks the radiologist)",
  pcpndt_incharge: "PCPNDT In-charge (registration, machines, persons; VERIFIES Form F, writes none)",
  // PLAN 18b T1 — a machine account. The title says so, because a staffing card is where an
  // administrator would otherwise assign it to a person.
  modality_bridge: "Modality bridge (a MACHINE account: pulls the worklist export, posts the archive's arrivals and dose reports; holds nothing else)",
  // PLAN 17-E T2 — the analyser bridge, the same shape one department over.
  lab_bridge: "Laboratory instrument bridge (a MACHINE account: asks what to run on a tube and posts what it measured; holds nothing else)",
  // PLAN 16c T1 — the aide's title names the one thing the role cannot do.
  pharmacy_assistant: "Pharmacy Assistant (claims, picks and labels; completes NO Schedule H/H1 dispense)",
  pharmacy_incharge: "Pharmacist in Charge (held with pharmacy; the unredacted H1 register for the inspector)",
  // PHARMACY STAGE D5 — held IN ADDITION to a clinical role (DECIDED 2026-09-28, stage D doc; ICMR AMSP 2018).
  antimicrobial_steward: "Antimicrobial Steward (held with a clinical role; approves Reserve and restricted antimicrobials, never their own prescription)",
  // 18-S RS8b — the title names the separation: the resident's signature is not a final report.
  // COPILOT LEDGER E0.1 — the steward (plan §5) and the IT administrator `seed:admin` creates.
  quality_manager: "Quality Manager (copilot steward; reads the copilot's health page)",
  admin: "Administrator",
  attendance_committee: "Attendance Committee (reads everyone's attendance from the attendance machine; handles meeting requests)",
  // STORES S1 (#1111) — both assigned AT a department, never hospital-wide.
  department_store_incharge: "Department Store In-charge (receives, uses and counts the department's own Stores shelf)",
  department_head: "Head of Department (reads the department's Stores shelf; approves its requests from S2)",
  nursing_supervisor: "Nursing Supervisor (shift in-charge: the ward's nurses, early-warning escalations, family callbacks)",
  stores_auditor: "Stores Auditor (internal audit: reads the Stores audit pack, changes nothing)",
  // STORES S2b (#1112) — the IPD train's exact key and title.
  support_staff: "Support Staff (ward attendants, housekeeping, porters: takes and does tasks)",
  // STORES S2c (#1119) — the IPD train's exact key and title (defined once, above).
  // STORES S4a (#1114) — the accounts seat S5 and S6 also use.
  accounts_officer: "Accounts Officer (accounts: the month's asset additions for Tally)",
  // STORES S5a (#1115) — the buyer of the non-drug store.
  purchase_officer: "Purchase Officer (the Stores buying desk: requests, quotes and suppliers; approves nothing)",
  services_supervisor: "Services Supervisor (task board: assigns, cancels and verifies service tasks)",
  // HK-1 (#973).
  infection_control: "Infection Control (checks terminal cleans; reads the housekeeping boards)",
  // E4.4 DIET (#736).
  dietician: "Dietician (diet orders, NPO, consults, meal rounds and the kitchen lists)",
  kitchen_staff: "Kitchen Staff (builds, prints and dispatches the meal lists)",
  // CN-1 CANTEEN (#977).
  canteen_cashier: "Canteen Cashier (sells at a canteen till, closes the day, confirms bed orders; asks finance for family meals)",
  canteen_manager: "Canteen Manager (outlets, tills, menu, prices, cost centres, free-meal rules, bed QRs; may sell)",
  er_nurse: "Casualty Nurse (registers ER arrivals, prints the ER band, triages by ESI; the tracking board)",
  waiting_display: "ER Waiting-Area Display (tokens and stage words only; no names, no clinical text)",
  maintenance_staff: "Maintenance Staff (engineering technicians: electrical, plumbing, AC, carpentry repairs)",
  // IPD NURSING E4.1 (#733) — the ward nursing ladder.
  ward_nurse: "Ward Nurse (staff nurse: vitals, assessment, intake/output, notes, shift handover, transfers)",
  nursing_superintendent: "Nursing Superintendent (head of nursing: every ward's station and escalations)",
  // WM-1 (#982).
  ward_incharge: "Ward In-charge (charge nurse, beside Ward Nurse: publishes the shift's bed-to-nurse assignment, the ward cockpit)",
  student_nurse: "Student Nurse (paired with a registered nurse; reads the ward, records vitals)",
  // WM-2 (#983).
  agency_nurse: "Agency Nurse (beside Ward Nurse: no narcotic keys, no narcotic count)",
  hr_payroll: "HR & payroll (reads everyone's attendance with check-in and check-out times; downloads the register; no meeting requests)",
  hr_head: "HR head (staff records: joining, job changes, notice and exit; reads attendance)",
  grievance_committee: "Grievance Committee (grievance case files only)",
  disciplinary_authority: "Disciplinary authority (discipline case files only)",
  posh_internal_committee: "POSH Internal Committee (POSH complaint files only)",
  staff_health_doctor: "Staff health doctor (the occupational health register: hepatitis B, exposures with PEP, health checks)",
  radiology_resident: "Radiology Resident (drafts, issues prelims, calls criticals; signs for a consultant's co-sign — publishes nothing alone)",
  // ICU IC-1 (#984).
  intensivist: "Intensivist (ICU consultant: decides ICU requests, sets alarm limits, the alarm ladder's last rung, the family's daily update)",
  icu_incharge: "ICU In-charge (the hall's senior nurse: the station rung, the gateway, missed bundles, alarm storms)",
};

/** The title for a model role key. Throws rather than inventing one — an unresolved role is a defect. */
export function roleTitle(roleKey: string): string {
  const fromOpd = OPD_ROLE_KEYS.find((r) => r.key === roleKey);
  if (fromOpd !== undefined) return fromOpd.title;
  const local = LOCAL_ROLE_TITLES[roleKey];
  if (local !== undefined) return local;
  throw new Error(
    `role "${roleKey}" resolves to no title — it is in neither OPD_ROLE_KEYS nor LOCAL_ROLE_TITLES. ` +
      `Add it to LOCAL_ROLE_TITLES in the same commit that adds it to ROLE_MODEL.`,
  );
}

/** Every permission the model itself grants, deduped and sorted. */
export function modelPermissions(): string[] {
  return [...new Set(ROLE_MODEL.flatMap((r) => r.permissions))].sort();
}

/**
 * THE MODEL'S CLAIM about what is held once every seed script has run — deduped and sorted.
 *
 * **This is a PREDICTION, not a measurement, and MAJOR 1 was what happens when the two are
 * confused.** Until 2026-08-23 `seedRoles` computed its census and its READY verdict from this
 * function, so it reported permissions as held on the strength of `GRANTED_BY_OTHER_SEEDS` saying
 * `seed:admin` grants them — on a box where `seed-admin.ts` RETURNED EARLY because an admin already
 * existed, and therefore never granted a newly declared `auth.*` string at all (Plan 11e T5 removed
 * that early return; the distinction between a PREDICTION and a MEASUREMENT below is why this
 * function still exists). The census counted
 * 42 held where 33 were granted, which is MAJOR 4's mechanism living inside the artefact built to
 * abolish it.
 *
 * It is still the right thing to state — the model SHOULD be able to say what it expects — but it
 * is now compared against `heldInDatabase()` rather than substituted for it.
 */
export function heldPermissions(): string[] {
  return [
    ...new Set([...modelPermissions(), ...GRANTED_BY_OTHER_SEEDS.flatMap((g) => g.permissions)]),
  ].sort();
}

/**
 * Every permission ACTUALLY held by some role in THIS database, deduped and sorted.
 *
 * Deliberately unfiltered by `ROLE_MODEL`: a permission is reachable if ANY role holds it, and a
 * role this file has never heard of still makes its routes reachable to whoever holds that role.
 * Production carried exactly such a role — `owner`, created by `seed:opd`, holding nothing — for
 * the whole of Plan 11d, and a model-scoped query could not have seen it.
 */
export async function heldInDatabase(db: Db): Promise<string[]> {
  const rows = await db.select({ permission: rolePermissions.permission }).from(rolePermissions);
  return [...new Set(rows.map((r) => r.permission))].sort();
}

export type RoleOutcome = {
  roleKey: string;
  title: string;
  created: boolean;
  granted: string[];
  already: string[];
  holders: number;
};

export type SeedRolesReport = {
  declared: number;
  /** MEASURED from `role_permissions`, never derived from the model (MAJOR 1). */
  held: number;
  notYetModelled: number;
  /** Permissions the model EXPECTS another seed to have granted, which this database does not hold. */
  expectedElsewhereAbsent: number;
  /**
   * The takeover rule's mitigation, MEASURED (11f D2): usernames of the active users holding the
   * whole `auth.*` set at hospital scope. Usernames rather than ids because this is a transcript a
   * person reads — and a username is not credential material, which is why it may appear here.
   */
  fullAdministrators: string[];
  /**
   * States an operator must ACT on that are not verdicts about roles and grants, so they print
   * loudly and leave `ready` — and therefore the exit code — alone. Today: the two-admin shortfall.
   */
  warnings: string[];
  roles: RoleOutcome[];
  problems: string[];
  ready: boolean;
};

/** `createRole` is a bare INSERT and is not idempotent. Guarded here exactly as seed-ops.ts guards it. */
async function ensureRole(db: Db, key: string, title: string): Promise<boolean> {
  const existing = await db.select({ key: roles.key }).from(roles).where(eq(roles.key, key));
  if (existing.length > 0) return false;
  await createRole(db, key, title);
  return true;
}

/**
 * Installs every manifest, syncs the catalog, ensures the nine roles, writes the grants, and
 * returns what it did. Exported so the suite can run it TWICE against one database and prove the
 * idempotence claim by execution rather than by reading the code (Book V5).
 */
export async function seedRoles(db: Db): Promise<SeedRolesReport> {
  const registry = new ModuleRegistry();
  for (const manifest of ALL_MANIFESTS) registry.install(manifest);
  await syncPermissions(db, registry);

  const modelKeys = ROLE_MODEL.map((r) => r.roleKey);
  const existingGrants = await db
    .select({ roleKey: rolePermissions.roleKey, permission: rolePermissions.permission })
    .from(rolePermissions)
    .where(inArray(rolePermissions.roleKey, modelKeys));
  const alreadyGranted = new Set(existingGrants.map((g) => `${g.roleKey}\u0000${g.permission}`));

  const outcomes: RoleOutcome[] = [];
  for (const { roleKey, permissions } of ROLE_MODEL) {
    const title = roleTitle(roleKey);
    const created = await ensureRole(db, roleKey, title);
    const granted: string[] = [];
    const already: string[] = [];
    for (const permission of permissions) {
      if (alreadyGranted.has(`${roleKey}\u0000${permission}`)) {
        already.push(permission);
        continue;
      }
      // Refuses any string the installed manifests do not declare — the leg that turns a typo
      // into a loud failure instead of a permission nobody can ever hold.
      await grantPermissionToRole(db, registry, roleKey, permission);
      granted.push(permission);
    }
    const holders = await withTx(db, (tx) => usersHoldingRole(tx, roleKey));
    outcomes.push({ roleKey, title, created, granted, already, holders: holders.length });
  }

  const declared = registry.allPermissions();
  // MAJOR 1's fix. This was `new Set(heldPermissions())` — the model describing itself. It is now
  // read back out of the database this run just wrote to, so every verdict below is about THIS
  // deployment rather than about the constants at the top of this file.
  const held = new Set(await heldInDatabase(db));
  const notYetModelled = new Set(NOT_YET_MODELLED.map((n) => n.permission));

  const problems: string[] = [];
  const orphans = declared.filter((p) => !held.has(p) && !notYetModelled.has(p)).sort();
  if (orphans.length > 0) {
    problems.push(
      `${orphans.length} declared permission(s) are held by NO role and are not listed as ` +
        `not-yet-modelled: ${orphans.join(", ")}. Each one is a route that answers 403 to ` +
        `everybody, for ever, with nothing anywhere saying so.`,
    );
  }
  const both = declared.filter((p) => held.has(p) && notYetModelled.has(p)).sort();
  if (both.length > 0) {
    problems.push(
      `${both.length} permission(s) are BOTH granted and listed as not-yet-modelled: ` +
        `${both.join(", ")}. That list is where a gap is recorded, never where a grant is hidden.`,
    );
  }
  const undeclared = [...held, ...notYetModelled].filter((p) => !declared.includes(p)).sort();
  if (undeclared.length > 0) {
    problems.push(
      `${undeclared.length} string(s) in the role model or the not-yet-modelled list are declared ` +
        `by NO installed manifest: ${undeclared.join(", ")}.`,
    );
  }
  // The leg MAJOR 1 was missing. `GRANTED_BY_OTHER_SEEDS` asserts that `seed:admin` and `seed:ops`
  // have granted their manifests' permissions; this is where that assertion meets the database.
  // Before Plan 11e, `seed-admin.ts` returned early on any deployment that already had an admin,
  // so a permission declared AFTER first boot was never granted there and nothing else would ever
  // have noticed. T5 deleted that early return; this check stays, because it is what MEASURES
  // whether the repair was actually run.
  const expectedElsewhere = heldPermissions().filter((p) => !modelPermissions().includes(p));
  const expectedElsewhereAbsent = expectedElsewhere.filter((p) => !held.has(p)).sort();
  if (expectedElsewhereAbsent.length > 0) {
    problems.push(
      `${expectedElsewhereAbsent.length} permission(s) the role model EXPECTS another seed to have ` +
        `granted are not held by any role in this database: ${expectedElsewhereAbsent.join(", ")}. ` +
        `GRANTED_BY_OTHER_SEEDS names ${GRANTED_BY_OTHER_SEEDS.map((g) => g.seed).join(" and ")}; ` +
        `run the missing one. Since Plan 11e, RE-RUNNING seed:admin IS the repair: it reconciles ` +
        `its grants on every invocation instead of returning early on a deployment that already ` +
        `has an admin.`,
    );
  }

  /**
   * PLAN 11f D2 — THE TWO-ADMIN DETECTOR. The count comes from `fullAdministrators`, the helper
   * `assertMayTakeOver` reads, and NOT from a join written here: §2.89's rule, and C2 was the price
   * of ignoring it. This census is the surface an operator runs before go-live, so it is where an
   * unmet operational mitigation belongs.
   *
   * ═══ IT IS A WARNING, NOT A PROBLEM, AND THE DIFFERENCE IS THE EXIT CODE ═══
   *
   * CORRECTED at 11f's close, on the independent reviewer's M1. This first shipped in `problems`,
   * which feeds `ready`, which feeds `process.exitCode` — so a deployment with one administrator
   * exited 1 for ever, and that is CODE ENFORCEMENT of the very invariant D2 marked dead in place
   * as unsatisfiable. Worse, it is enforcement through the one channel 11d built to mean something
   * else: `seed:roles`'s exit value is a verdict about ROLES AND GRANTS, the deploy checklist says
   * "confirm it exits 0", and a permanently-1 exit teaches an operator to stop reading it — which
   * is §2.63(b)'s dead-watchdog problem arriving from the other direction.
   *
   * `warnings` prints as loudly as `problems` and changes no verdict. That is exactly what D2 says
   * ships: the census "prints the full-administrator count and warns by name when it is below two".
   */
  const adminIds = await withTx(db, (tx) => fullAdministrators(tx));
  const adminNames = adminIds.length === 0
    ? []
    : (await db.select({ username: users.username, id: users.id }).from(users)
        .where(inArray(users.id, adminIds))).map((u) => u.username).sort();
  const warnings: string[] = [];
  if (adminNames.length < 2) {
    warnings.push(
      `${adminNames.length} user(s) hold the FULL auth.* set at hospital scope` +
        (adminNames.length === 0 ? "" : `: ${adminNames.join(", ")}`) +
        `. The takeover rule (2026-08-24) lets a credential reset be performed only by somebody ` +
        `whose auth.* set is a SUPERSET of the target's — so below TWO holders, a forgotten ` +
        `password at the TOP of this deployment may have no repair but direct database access. ` +
        `Create a second one and assign it the admin role; this line goes quiet at two.`,
    );
  }

  const unheld = outcomes.filter((o) => o.holders === 0).map((o) => o.roleKey);
  if (unheld.length === outcomes.length) {
    problems.push(
      `NO USER HOLDS ANY OF THE ${outcomes.length} ROLES — the grants above exist and every one ` +
        `of those routes still answers 403 to every user on this deployment. Roles are minted ` +
        `here and ASSIGNED separately, at hospital scope.`,
    );
  } else if (unheld.length > 0) {
    problems.push(`roles with zero holders: ${unheld.join(", ")} — their routes are reachable by nobody.`);
  }

  return {
    declared: declared.length,
    held: held.size,
    notYetModelled: notYetModelled.size,
    expectedElsewhereAbsent: expectedElsewhereAbsent.length,
    fullAdministrators: adminNames,
    roles: outcomes,
    problems,
    warnings,
    // `warnings` is DELIBERATELY not part of this: see the two-admin block above.
    ready: problems.length === 0,
  };
}

/** The transcript. Returned as lines so its shape is testable and `main` prints it verbatim. */
export function formatReport(report: SeedRolesReport): string[] {
  const lines: string[] = [];
  lines.push(`permissions catalog synced from ALL_MANIFESTS: ${report.declared} declared`);
  lines.push("");
  for (const role of report.roles) {
    lines.push(
      `role "${role.roleKey}": ${role.created ? "CREATED" : "already present"} · ` +
        `${role.granted.length} granted, ${role.already.length} already · ${role.holders} holder(s)`,
    );
  }
  lines.push("");
  // The census RECONCILES or it says why it does not. Before MAJOR 1's fix these three numbers
  // always summed, because two of them were computed from the same constants — a sum that proved
  // arithmetic rather than a deployment.
  const unaccounted =
    report.declared - report.held - report.notYetModelled - report.expectedElsewhereAbsent;
  lines.push(
    `census (MEASURED from role_permissions): ${report.declared} declared · ${report.held} held by ` +
      `a role in THIS database · ${report.notYetModelled} not yet modelled` +
      (report.expectedElsewhereAbsent > 0
        ? ` · ${report.expectedElsewhereAbsent} expected from another seed but ABSENT here`
        : "") +
      (unaccounted !== 0 ? ` · ${unaccounted} UNACCOUNTED` : ""),
  );
  lines.push(
    "the model is checked against the MANIFESTS, never against the README: grantPermissionToRole " +
      "refuses any string no installed manifest declares.",
  );
  // Printed on EVERY run, green or not (11f D2). A detector that speaks only when it is unhappy
  // cannot be told apart from a detector that has stopped looking — §2.63(b)'s heartbeat lesson,
  // one surface over.
  lines.push(
    `full administrators (whole auth.* set, hospital scope, active): ${report.fullAdministrators.length}` +
      (report.fullAdministrators.length === 0 ? "" : ` — ${report.fullAdministrators.join(", ")}`),
  );
  lines.push("");
  // Printed BEFORE the verdict and just as loudly, because a warning that scrolls past above a
  // green READY line is a warning nobody reads. It does not change the verdict below.
  if (report.warnings.length > 0) {
    lines.push("** ACT ON THIS — it does not change the verdict below".padEnd(72, " "));
    for (const warning of report.warnings) lines.push(`** ${warning}`);
    lines.push("");
  }
  if (report.problems.length > 0) {
    lines.push("!! NOT READY".padEnd(72, " "));
    for (const problem of report.problems) lines.push(`!! ${problem}`);
    lines.push("");
    lines.push("Roles and grants are in place; what is named above is not.");
  } else {
    lines.push(
      `READY: every one of the ${report.declared} declared permissions is reachable — ` +
        `${report.held} held by a role, ${report.notYetModelled} recorded as not yet modelled — ` +
        `and every role in the model has at least one holder.`,
    );
  }
  return lines;
}

async function main(): Promise<void> {
  const { db, pool } = createDb(requireEnv("DATABASE_URL"));
  try {
    const report = await seedRoles(db);
    for (const line of formatReport(report)) console.log(line);
    // THE EXIT CODE FOLLOWS THE VERDICT, because a caller that cannot see the transcript still has
    // to be told. This script previously exited 0 unconditionally — while reporting orphaned
    // permissions, undeclared strings, or that no user holds any role — and `seed-staff.ts` (11d
    // T2) already does the right thing, so the two disagreed about what one printed verdict meant.
    // 11d's discovery review measured the disagreement and named the cost: the deploy checklist
    // asks an operator to "confirm it exits 0", which was a check that could not fail, and
    // `seed:roles && ...` under `set -e` went green on a run that had named real problems.
    process.exitCode = report.ready ? 0 : 1;
  } finally {
    await pool.end();
  }
}

// Guarded so `test/seed-roles.test.ts` can import the model and `seedRoles` without the script
// running itself on import. `tsx scripts/seed-roles.ts` still runs it: apps/core declares no
// `"type": "module"`, so this file is CommonJS and `require.main` is this module.
if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
