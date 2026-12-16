import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setupTestDb, truncateAll } from "./helpers/db";
import type { Db } from "../src/kernel/db/client";
import { ModuleRegistry } from "../src/kernel/modules/loader";
import { ALL_MANIFESTS } from "../src/kernel/modules/manifests";
import { OPD_ROLE_KEYS } from "../src/modules/opd/config";
import { BILLING_APPROVAL_TYPES } from "../src/modules/billing/approval-types";
import { LAB_APPROVAL_TYPES } from "../src/modules/lab/approval-types";
import { MATERIALS_APPROVAL_TYPES } from "../src/modules/materials/approval-types";
import { MEMBERSHIP_APPROVAL_TYPES } from "../src/modules/membership/approval-types";
import { OT_APPROVAL_TYPES } from "../src/modules/ot/approval-types";
import { PHARMACY_APPROVAL_TYPES } from "../src/modules/pharmacy/approval-types";
import { PATIENT_APPROVAL_TYPES } from "../src/modules/patients/approval-types";
import { RADIOLOGY_APPROVAL_TYPES } from "../src/modules/radiology/approval-types";
import { TARIFF_APPROVAL_TYPES } from "../src/modules/tariff/approval-types";
import {
  GRANTED_BY_OTHER_SEEDS,
  LOCAL_ROLE_TITLES,
  NOT_YET_MODELLED,
  ROLE_MODEL,
  heldInDatabase,
  heldPermissions,
  modelPermissions,
  formatReport,
  roleTitle,
  seedRoles,
} from "../scripts/seed-roles";
import { assignRole, createRole, grantPermissionToRole } from "../src/kernel/auth/permissions";
import { createUser } from "../src/kernel/auth/identity";
import { authManifest } from "../src/kernel/auth/manifest";
import { rolePermissions } from "../src/kernel/db/schema";

/**
 * Plan 11d / D1 + D3, Book rows V1, V2, V3 and V5 — the role model is CODE, the README is pinned
 * to it, and every declared permission is reachable by somebody.
 *
 * WHAT EACH LEG BUYS, because a parity test that has never been watched to fail is §2.22's "not a
 * pre-flight":
 *   V1  every string the model grants is DECLARED by an installed manifest — catches a typo
 *       (`billing.invoice.isue`) and an orphan grant.
 *   V2  every DECLARED permission is held by at least one role or named in `NOT_YET_MODELLED`
 *       WITH ITS REASON — the reachability invariant, which is the assertion that fails the build
 *       the day a module adds a permission and forgets the role model. That failure mode produced
 *       MAJOR 4 twice.
 *   V3  the README's two markdown tables and the model agree cell for cell, BOTH DIRECTIONS, over
 *       the TABLE-DERIVED subset — plus a leg of its own for the eight `patients.*` pairs owner
 *       ruling 7 added, which appear in NEITHER table. A model row that is neither table-derived
 *       nor one of those eight FAILS: that is what stops the subset scoping becoming a hole.
 *   V5  the seed is idempotent, proven by running it twice against one database.
 *
 * §2.49 / GC15 — THIS TEST CAN PASS VACUOUSLY AND MUST NOT. Two parsers that both return `[]`
 * agree with each other forever. Three things prevent it here, copied from
 * `caddyfile-parity.test.ts`'s discipline: both README parsers THROW rather than return empty on
 * a shape they do not recognise (a missing header, a mismatched column count, a cell that is
 * neither a tick nor blank, a permission cell that is not a backticked dotted name); the CENSUS
 * BLOCK below pins every count — manifests, roles, pairs, table shapes — BEFORE anything is
 * compared; and one test drives the parsers against deliberately garbled input to watch them
 * throw.
 *
 * THE BILLING TABLE'S LAST ROW IS `approvals.requests.read` / `.decide` IN ONE CELL — two
 * permissions from a DIFFERENT manifest written as a shorthand. The parser EXPANDS it. It must
 * never silently skip it: skipping is how a parity test passes vacuously, and the pair count in
 * the census is what proves the expansion happened.
 */
const REPO_ROOT = resolve(__dirname, "..", "..", "..");
const README = resolve(REPO_ROOT, "README.md");

/** The README prose line that authorises owner ruling 7's `patients.*` grants. Quoted, not paraphrased. */
const RULING_7_README_PROSE =
  "Plan 05's `patients.register` / `patients.read` (and `patients.update` for quick allergies) stay";

/** The eight (role, permission) pairs owner ruling 7 added, which appear in NEITHER README table. */
const RULING_7_PAIRS: readonly string[] = [
  "front_office/patients.read",
  "front_office/patients.register",
  "front_office/patients.update",
  "front_office_supervisor/patients.read",
  "front_office_supervisor/patients.register",
  "front_office_supervisor/patients.update",
  "vitals_desk/opd.vitals.change_doctor", // spec #1025
  "vitals_desk/opd.vitals.change_department", // spec #1031
  "vitals_desk/patients.read",
  "vitals_desk/patients.update",
];

/** The README prose line that authorises the 2026-08-23 workflow ruling. Quoted, not paraphrased. */
const WORKFLOW_RULING_README_PROSE =
  "Owner ruling of 2026-08-23 assigns the four `workflow.definitions.*` strings, which appear in no";

/**
 * The seven (role, permission) pairs the 2026-08-23 workflow ruling added, which appear in NEITHER
 * README table. The SECOND set of non-table rows, and the reason V3's last leg compares against a
 * union rather than a single constant: `workflow.*` is declared by the workflow manifest and has no
 * permission column anywhere, exactly as ruling 7's `patients.*` pairs do not.
 */
const WORKFLOW_RULING_PAIRS: readonly string[] = [
  "medical_superintendent/workflow.definitions.approve",
  "medical_superintendent/workflow.definitions.read",
  "opd_admin/workflow.definitions.draft",
  "opd_admin/workflow.definitions.read",
  "owner/workflow.definitions.activate",
  "owner/workflow.definitions.approve",
  "owner/workflow.definitions.read",
];

/** The README prose line that authorises Plan 09's DD18 grants. Quoted, not paraphrased. */
const PLAN_09_README_PROSE =
  "Plan 09's four `membership.*` strings appear in neither table above";

/**
 * The ten (role, permission) pairs Plan 09's DD18 added, which appear in NEITHER README table.
 *
 * THE THIRD set of non-table rows, landed the same way the two above did — a named constant here
 * plus a README prose line this test quotes verbatim — because `membership.*` is declared by a new
 * manifest and has no permission column anywhere, exactly as `patients.*` and `workflow.*` do not.
 * The alternative was restructuring the two shipped tables to carry a third module, which would
 * have made a role-model ruling look like a documentation refactor in the diff.
 *
 * The SHAPE of the ruling is visible in the list: three roles get the counter's three, ONE role
 * gets the approval, and nothing else is granted at all. Every partner-facing string is in
 * `NOT_YET_MODELLED` with its reason instead.
 */
const PLAN_09_PAIRS: readonly string[] = [
  "billing_manager/membership.grace_honor.approve",
  "cashier/membership.grace_honor.request",
  "cashier/membership.instrument.read",
  "cashier/membership.instrument.recognise",
  "front_office/membership.grace_honor.request",
  "front_office/membership.instrument.read",
  "front_office/membership.instrument.recognise",
  "front_office_supervisor/membership.grace_honor.request",
  "front_office_supervisor/membership.instrument.read",
  "front_office_supervisor/membership.instrument.recognise",
];

/** The README prose line that authorises RC-2 T4's enrol/apply split. Quoted, not paraphrased. */
const RC2_ENROL_README_PROSE =
  "RC-2 adds a fifth `membership.*` string, `membership.instrument.enrol`";

/**
 * The two (role, permission) pairs RC-2 T4 added, which appear in NEITHER README table.
 *
 * THE FIFTH set of non-table rows, landed exactly as the four above were — a named constant here
 * plus a README prose line this test quotes verbatim.
 *
 * ═══ WHY THIS IS NOT APPENDED TO `PLAN_09_PAIRS` ═══
 *
 * It would have typechecked, passed, and been shorter. It would also have recorded an RC-2 decision
 * as Plan 09's DD18 — and that constant's own comment says "the SHAPE of the ruling is visible in
 * the list". A census kept green by making the record false is worse than a census that fails: the
 * failure is loud and the false record is permanent. Same reason RC-2 does not edit
 * `PLAN_09_README_PROSE`'s "four `membership.*` strings" to read "five": that count is scoped to
 * Plan 09, not to the module, so it is still true and changing it would break a verbatim-quoted
 * constant in order to write down something untrue.
 *
 * THE SHAPE IS THE RULING: the seat that APPLIES a benefit cannot MINT one. `front_office` holds
 * `membership.instrument.recognise` and is absent from this list on purpose.
 */
const RC2_ENROL_PAIRS: readonly string[] = [
  "front_office_supervisor/membership.instrument.enrol",
  "membership_admin/membership.instrument.enrol",
];

/** The README prose line that authorises the 2026-08-26 Group C grants. Quoted, not paraphrased. */
const GROUP_C_README_PROSE =
  "Owner ruling of 2026-08-26 moves three `auth.*` strings off `admin`, which appear in no table";

/**
 * The three (role, permission) pairs the 2026-08-26 Group C ruling added, which appear in NEITHER
 * README table. The FOURTH set of non-table rows, landed exactly as the three above were.
 *
 * `auth.*` is declared by `authManifest` and has no permission column anywhere — and until this
 * ruling it had no MODEL row anywhere either, because `seed:admin` grants the whole manifest to
 * `admin` and that made every `auth.*` string look "held" to the reachability census while being
 * reachable by exactly one account. Held is not the same as held BY THE RIGHT ROLE, and the census
 * was never designed to notice the difference; this constant is where that difference is written
 * down.
 *
 * THE SHAPE IS THE RULING: two review desks to the Medical Superintendent, one lending mechanism
 * to the Duty Manager, and NOTHING that creates an account or changes what a role means. The
 * fourth Group C candidate, `auth.break_glass.use`, was absent on purpose — `seed-roles.ts` carries
 * the measurement that explains why. It joined the model on 2026-09-28, to the MS only, in its own
 * set (`BREAK_GLASS_PAIRS`), once PR #373's sealed-record merge gave it a door.
 */
const GROUP_C_PAIRS: readonly string[] = [
  "duty_manager/auth.temp_role.grant",
  "medical_superintendent/auth.break_glass.review",
  "medical_superintendent/auth.elevation.review",
];

/** The README prose line that authorises the 2026-08-26 Group A grants. Quoted, not paraphrased. */
const GROUP_A_README_PROSE =
  "Owner ruling of 2026-08-26 assigns ten pairs that appear in no table above";

/**
 * The ten (role, permission) pairs the 2026-08-26 Group A ruling added. The FIFTH non-table set.
 *
 * These are different in kind from the four sets above, and the difference is the point: every one
 * of these strings was in `NOT_YET_MODELLED` — declared, guarding a LIVE route, and held by nobody,
 * so the route answered 403 to every account on the deployment. Eight entries left that list in the
 * same commit, which is the mechanism its header promises ("the day any of them gains a holder this
 * list shrinks by one, the census fails, and the commit that grants it has to say so").
 *
 * TWO OMISSIONS ARE LOAD-BEARING and both are measurements rather than caution:
 *   - `membership.catalog.manage` guards NO route in the tree, so a holder could reach nothing;
 *   - `patients.merge` stays because `patient_merge` is registered by no seed, so `requestApproval`
 *     throws `unknown_type` and the merge lane is dead at step one for everybody.
 */
const GROUP_A_PAIRS: readonly string[] = [
  "biomedical_engineer/ops.interface.manage",
  "membership_admin/membership.import.run",
  "membership_admin/membership.reconcile.operate",
  "owner/approvals.types.manage",
  "owner/tariff.config.manage",
  "owner/tariff.read",
  "owner/tariff.versions.activate",
  "tariff_editor/tariff.read",
  "tariff_editor/tariff.services.manage",
  "tariff_editor/tariff.versions.draft",
];

/** The README prose line that authorises the merge-lane grants. Quoted, not paraphrased. */
const MERGE_LANE_README_PROSE =
  "Owner ruling of 2026-08-26 opens the patient-merge lane, which had never worked";

/**
 * The six (role, permission) pairs that opened the patient-merge lane. The SIXTH non-table set.
 *
 * It is the smallest of the six and the only one whose blocker was MACHINERY rather than a ruling:
 * `patient_merge` was named by `merge.ts` from Plan 05 and registered by no seed, so every merge
 * request threw `unknown_type` regardless of who held what. `seed:patients` and these grants land
 * together, which is why `patients.merge` left `NOT_YET_MODELLED` in the same commit that made it
 * mean something.
 *
 * `medical_superintendent/patients.read` is here rather than in a Group B commit because an
 * approver who cannot open the two records is not an approver.
 */
const MERGE_LANE_PAIRS: readonly string[] = [
  "medical_superintendent/approvals.requests.decide",
  "medical_superintendent/approvals.requests.read",
  "medical_superintendent/patients.read",
  "mrd_officer/patients.merge",
  "mrd_officer/patients.read",
  "mrd_officer/patients.update",
];

/** The README prose line that authorises the 2026-08-26 Group B grants. Quoted, not paraphrased. */
const GROUP_B_README_PROSE =
  "Owner ruling of 2026-08-26 widens three roles that could not do their own jobs";

/**
 * The six (role, permission) pairs Group B added. The SEVENTH non-table set, and the only one that
 * closed a CLINICAL SAFETY gap rather than an administrative one.
 *
 * `doctor/patients.read` is the row that matters: `opd-consult.tsx` fetches `GET /patients/:id` and
 * `GET /patients/:id/allergies` — both `patients.read` — and the `doctor` role held seven `opd.*`
 * strings and no `patients.*` at all, so a doctor in consultation was refused the allergy register.
 * Measured against production 2026-08-26: all three active doctors, `has patients.read: false`.
 *
 * The shape of owner ruling 7 is where the omission is visible: every role that touches the patient
 * BEFORE the doctor got `patients.read`, and the doctor did not.
 *
 * `owner/patients.read` is NOT here, and the absence is a ruling too — see the README sentence.
 */
const GROUP_B_PAIRS: readonly string[] = [
  "doctor/patients.read",
  "doctor/patients.update",
  "owner/billing.invoice.read",
  "owner/billing.reports.read",
  "owner/billing.session.read",
  "pharmacy/patients.read",
];

/** The README prose line that authorises Plan 16a's DD10 grants. Quoted, not paraphrased. */
const FORMULARY_README_PROSE =
  "the formulary is curated at the pharmacy and read by every prescriber";
/** The README prose line that authorises the monograph reviewer (owner 2026-10-02). Quoted, not paraphrased. */
const MONOGRAPH_README_PROSE =
  "a drug monograph is written at the pharmacy and reviewed by a physician";
/** The README prose line that authorises the Pharmacology reviewer (#618, decision 0053). Quoted, not paraphrased. */
const CRK_FORMULARY_README_PROSE =
  "the CRK formulary is drafted by a model and signed by Pharmacology";

/**
 * The four (role, permission) pairs Plan 16a / DD10 added. The EIGHTH non-table set, and the first
 * whose permissions are declared by a module with no README table of its own — `formulary.*` has
 * three strings and two holders, which is a table with more explanation than cells.
 */
const FORMULARY_PAIRS: readonly string[] = [
  "doctor/formulary.read",
  "pharmacy/formulary.manage",
  "pharmacy/formulary.read",
  "pharmacy/formulary.staging.review",
  // OWNER 2026-10-02 — the physician reviews the drug monograph the pharmacy wrote.
  "medical_superintendent/formulary.monograph.review",
  // #618 / DECISION 0053 — the Pharmacology department signs the CRK formulary; it reads what it signs.
  "pharmacology_reviewer/formulary.crk.sign",
  "pharmacology_reviewer/formulary.read",
];

/** The README prose line that authorises Plan 13's DD14 grant. Quoted, not paraphrased. */
const RESOURCES_README_PROSE =
  "the registry is read by the role that already reads the room book";

/**
 * The ONE (role, permission) pair Plan 13 / DD14 added. The NINTH non-table set, and the smallest
 * any of them will ever be.
 *
 * `resources.*` has exactly one string and one holder, which is a table with more explanation than
 * cells — the `formulary.*` reasoning one phase later, and the same conclusion. It is a non-table
 * set for the structural reason all nine are: the permission is declared by a manifest that has no
 * column in either README table, and restructuring the two shipped tables to carry a third module
 * would make a role-model ruling look like a documentation refactor in the diff.
 *
 * **NO NEW AUTHORITY IS CREATED BY IT**, and that is what makes it a DD14 decision rather than an
 * owner ruling: `opd_admin` already holds `opd.masters.read` and `opd.masters.manage` over the room
 * book, and after T6 those rooms ARE the registry rows this permission reads.
 */
const RESOURCES_PAIRS: readonly string[] = [
  "opd_admin/resources.read",
];

/** The README prose line that authorises Plan 15's two out-of-table OT grants. Quoted, not paraphrased. */
/**
 * PLAN 07c T9 — the README prose line that authorises owner ruling O-2's grants. Quoted, not
 * paraphrased, and asserted for the same reason as the nine below: the README is what an operator
 * reads to learn who may do what, and a grant that lives only in code is a grant nobody can review.
 */
/** PLAN 07d T5 — the README prose line that authorises the doctor's tariff grant. Quoted, not paraphrased. */
/** PLAN 07c T9 — the README prose line authorising the 2026-08-29 drill ruling. Quoted, not paraphrased. */
const STAFF_AUDITOR_README_PROSE =
  "`staff_auditor`, carries `staff.reports.read` AND `staff.reports.drill`, and it is assigned to **one";

/** PLAN 07b O-1 — the README prose line authorising the counter cover. Quoted, not paraphrased. */
const COUNTER_COVER_README_PROSE =
  "who covers a locked-out counter (owner ruling, 2026-08-29): the billing manager.";

const DOCTOR_TARIFF_README_PROSE =
  "gains `tariff.read`, because a doctor advising an ultrasound should be able to tell the patient what";

const STAFF_REPORT_README_PROSE =
  "`staff.reports.drill`, which reveals the patient rows behind those figures, is granted";

const OT_README_PROSE =
  "`ot.bill.compose`, because composing a discharge bill reads the ledger, applies the regulated clamp,";

/**
 * PLAN 15 / DD14 — THE THREE (role, permission) PAIRS THAT SIT OUTSIDE THE OT TABLE. The TENTH
 * non-table set, and the first one whose existence is a CORRECTION rather than a decision.
 *
 * The other twelve OT strings are a table (see `otTable` below): fourteen strings across six roles
 * is a shape, and a grid shows a shape. These three are held by roles that pre-date the module and
 * have no column in it — the same structural reason every non-table set exists.
 *
 * **`billing_manager/ot.bill.compose` is where the plan was wrong.** DD14 says
 * *"`billing_counter` (existing) gains `ot.bill.compose`"*, and there is no `billing_counter` role:
 * not in `ROLE_MODEL`, not in `OPD_ROLE_KEYS`, not in `LOCAL_ROLE_TITLES`, and — Spike Q3 —
 * not on production, where the counter is `cashier` and its supervisor is `billing_manager`.
 * Granting a declared string to a role that does not exist produces a permission nobody can ever
 * hold, which is exactly the state `NOT_YET_MODELLED` exists to make visible.
 */
const OT_PAIRS: readonly string[] = [
  "medical_superintendent/ot.definitions.read",
  "medical_superintendent/ot.definitions.manage",
  "billing_manager/ot.bill.compose",
];

/**
 * PLAN 07c T9 / DD14 — THE TWO PAIRS THAT SIT OUTSIDE EVERY TABLE. The ELEVENTH non-table set, and
 * the smallest possible one: `desk` declares two strings, one of them is granted, and it goes to
 * two roles that pre-date it and have no column anywhere.
 *
 * There is deliberately no fifth README table. A table shows a SHAPE — fourteen strings across six
 * roles is a grid worth drawing — and one granted string across two roles is a sentence. Owner
 * ruling O-2 (2026-08-28) is that sentence: *a supervisor may see a named staff member's daily
 * report*, constrained by DD14 to what they did rather than whom they did it to.
 */
/**
 * PLAN 07d T5 / DD6 — THE ONE PAIR THAT SITS OUTSIDE EVERY TABLE. The TWELFTH non-table set, and
 * the smallest there can be: a single grant of an existing string to an existing role.
 *
 * `doctor` gains `tariff.read` so the cockpit can browse the priced service catalogue and advise
 * tests WITH their prices — the question a patient actually asks at the chair. It is a TARIFF
 * string held by an OPD role, so it belongs to neither table by construction.
 *
 * **DD6 names TWO grants and this is one of them.** `materials.stock.read` is not here, because the
 * drug-availability panel it serves is gated on owner item O-1 (zero medicines seeded, `pharmacy`
 * held by nobody). A permission granted ahead of the feature reaches nothing.
 */
const DOCTOR_TARIFF_PAIRS: readonly string[] = ["doctor/tariff.read"];

/**
 * The README prose line that authorises FD-25's cashier grants. Quoted, not paraphrased.
 *
 * ═══ CLOSE PASS 2 — THIS PIN PASSED WHILE THE SENTENCE IT QUOTES WAS FALSE ═══
 *
 * It read "the four strings", and pass 1 removed two of them. The assertion is `toContain`, so a
 * substring of a paragraph that now describes the wrong grant still matched, and the README went on
 * telling a go-live trainer that a cashier can reprint a jammed receipt from `/billing` — a seat
 * with no print rail at all. Prose is the ONLY record of these pairs, because `NON_TABLE_PAIRS` are
 * deliberately excluded from the cell-for-cell V3 parity: nothing else was checking it.
 *
 * The count is in the quoted sentence on purpose. A future grant that moves it fails here.
 */
const CASHIER_SEAT_README_PROSE =
  "Owner ruling of 2026-09-04 gives the `cashier` the two strings its own screen actually calls";

/**
 * ═══ FD-25 / OWNER RULING 2026-09-04 — THE SIXTEENTH NON-TABLE SET ═══
 *
 * Four strings, one role, and not one of them is a billing-table cell — which is the whole reason
 * they are here: `cashier` HAS a column in the billing table, so a `billing.*` grant would be
 * table-derived and invisible to this list. These are a TARIFF string, a PATIENTS string and two
 * OPD strings held by a billing role, and they belong to no table by construction.
 *
 * Two of them close a live defect rather than serving new work. `cashier` held no `tariff.*` at
 * all, while `billing-counter.tsx`'s line editor calls `GET /tariff/services` — so the deployed
 * counter 403s the moment a cashier types two characters into it. And `cashier` held no `opd.*`,
 * while the counter is entered as `/billing?encounterId=…`, which has to be resolved to a person.
 *
 * `cashier/patients.read` IS THE ONE THAT NEEDED A RULING RATHER THAN A DECISION. `billing.controller.ts`
 * documents the absence deliberately; widening who may read patient identity is a DPDP question,
 * and `CLAUDE.md` reserves law to the owner. Ruled YES: the cashier already has the patient at the
 * window and reads the name off the bill. A counter that takes money without being able to say
 * whose bill it is showing is not more private, only less accountable.
 *
 * ═══ CLOSE PASS 1 REMOVED TWO STRINGS THIS DOCSTRING USED TO ARGUE FOR ═══
 *
 * `cashier/opd.visits.read` and `cashier/opd.visits.open` were granted here beyond the owner's
 * ruling, on reasoning that was wrong twice. The screen imports nothing from `opd-api` and its fee
 * quote rides `billing.invoice.read`; and the cashier's seat has NO print rail — the only caller of
 * `listPrintJobs`/`reprintJob` in the tree is Desk One, which is `front_office`. Meanwhile
 * `opd.visits.open` guards `POST /opd/visits/:id/reclassify`, which changes the consult fee band, so
 * at a money seat it would have let one actor lower a fee and then collect it.
 *
 * Recorded rather than deleted: this array is the only enumerated record of these pairs — they are
 * `NON_TABLE_PAIRS` and therefore excluded from the cell-for-cell README parity — so what was
 * granted and withdrawn has to be legible from here.
 */
const CASHIER_SEAT_PAIRS: readonly string[] = [
  "cashier/patients.read",
  "cashier/tariff.read",
];

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-27 — `opd.paper.reprint`: THE FRESH ANSWER THE CLOSE PASS ABOVE ASKED FOR
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * `CASHIER_SEAT_PAIRS`'s own docstring ends: *"the cashier's seat has NO print rail … If the print
 * rail ever reaches this seat, the grant is a fresh question with a fresh answer."* The owner
 * reached it on 2026-09-06 — *"A user with Billing permission don't have any way to print the OPD
 * prescription … can he print it again?"* — and this is that answer.
 *
 * It is NOT `opd.visits.open` given back. Every word of the close pass's reasoning still holds:
 * that string guards `POST /opd/visits/:id/reclassify`, and one actor lowering a consult fee then
 * collecting it is the same hole it was. `opd.paper.reprint` authorises re-queueing a document
 * ALREADY produced for a visit and nothing else — no open, no abandon, no re-enter, no reclassify —
 * so the SoD argument survives whole and the patient still gets their paper back.
 *
 * TWO PAIRS, AND THE SECOND ONE IS NOT A WIDENING. `front_office` already reached both print routes
 * THROUGH `opd.visits.open`; narrowing the guard onto its own string would have silently taken the
 * registration counter's reprint rail away. It is granted here to keep what that seat already had.
 *
 * Non-table by construction, like the pairs above: `opd.paper.reprint` is an OPD string, `cashier`
 * has no column in the OPD table, and `front_office`'s tick would be a new OPD-table row for a
 * permission the other OPD roles deliberately do not hold.
 */
const PAPER_REPRINT_PAIRS: readonly string[] = [
  "cashier/opd.paper.reprint",
  "front_office/opd.paper.reprint",
];

/**
 * PLAN 07c T9 / DD14 — OWNER RULING 2026-08-29. The THIRTEENTH non-table set: a role of its own,
 * carrying both staff-report strings, so the person who may open patient rows from a colleague's
 * shift is exactly ONE named human rather than everybody who happens to hold a supervisory role.
 */
const STAFF_AUDITOR_PAIRS: readonly string[] = [
  "staff_auditor/staff.reports.read",
  "staff_auditor/staff.reports.drill",
];

/**
 * PLAN 07b O-1 — OWNER RULING 2026-08-29. The FOURTEENTH non-table set, and the largest single
 * addition to this list: seven strings that let a `billing_manager` WORK A COUNTER.
 *
 * A variance lockout closes the whole front door under ruling R-4's one-staffer counter, and the
 * owner named this role as the cover. These are exactly what `counter-desk.tsx` calls to complete
 * one walk-in — not `front_office` + `cashier` wholesale, and deliberately without
 * `billing.credit.extend`: this role approves billing exceptions and a stopgap cover has no
 * business creating one it could then approve.
 */
const COUNTER_COVER_PAIRS: readonly string[] = [
  "billing_manager/opd.masters.read",
  "billing_manager/opd.queue.read",
  "billing_manager/patients.read",
  "billing_manager/patients.register",
  "billing_manager/opd.visits.open",
  "billing_manager/billing.invoice.issue",
  "billing_manager/billing.session.own",
];

/**
 * OWNER RULING 2026-08-29, taken on the deployed system the day after Plan 22c-A shipped — the
 * FIFTEENTH non-table set, and the smallest: two strings, one role, one holder.
 *
 * 22c-A split `patients.confidential.write` and `patients.deceased.write` out of `patients.update`
 * and granted them to nobody, deliberately (DD7): a phase that removes a power must not hand it
 * straight back, or the split is cosmetic. That left both fields unsettable by anyone in the
 * hospital — safe in one direction and worse in the other — so the grant was always a runbook step
 * waiting on a person.
 *
 * The owner ruled `mrd_officer`, and the argument is adjacency: merging two records for one person
 * (`patients.merge`, which this role already held alone) and deciding that a person is invisible or
 * deceased are the same kind of authority over the same object. `patients.confidential.read` was
 * deliberately NOT included — SEEING a confidential record is a different question, and it is still
 * the one entry `NOT_YET_MODELLED` is holding on this subject.
 */
const PRIVACY_WRITE_PAIRS: readonly string[] = [
  "mrd_officer/patients.confidential.write",
  "mrd_officer/patients.deceased.write",
];

/**
 * PLAN 17 T2 / DD16 — THE THIRTY-FOUR GRANTS THAT ARE NOT IN THE LAB TABLE, and they fall into
 * three groups that are three different decisions.
 *
 * **The kernel's three `orders.*` strings, granted for the first time in this repository.** Phase 0
 * declared them and granted them to nobody, and its own `NOT_YET_MODELLED` entry predicted this
 * commit in as many words: *"Each string gets its holder from the plan that gives it a surface: 17
 * grants `orders.place` and `orders.read` beside its own `lab.orders.place`."* The pair is granted
 * TOGETHER because `placeOrder` requires both, so either alone is authority over nothing.
 * `orders.read.restricted` is deliberately absent and stays the owner's Class-A decision.
 *
 * **The lab strings held by roles that already exist**: `doctor` orders and reads, `surgeon` and
 * `ot_incharge` order the pre-op panel, `billing_manager` releases a held report. None of the four
 * has a column in the lab table and none should — a table column is a lab STATION.
 *
 * **`lab_reception`'s front-office and cashier strings, and `billing.credit.extend` on three
 * roles.** The second of those is a MEASUREMENT (spike S1): `issueInvoice` refuses an invoice that
 * would leave a remainder unless the caller holds `billing.credit.extend`, and DD6 has the lab
 * issue exactly such invoices for the reflex, add-on and walk-in lines. Without it those three
 * paths throw `credit_permission_required` at the bench, at the chair and inside the verifying
 * transaction. Recorded as this phase's finding F2 because DD16 did not predict it.
 */
/**
 * PLAN 18a T2 — the thirteen grants outside the radiology table, each quoted in the README prose
 * beneath it. Two shapes: the strings the four new roles hold from OTHER modules (the kernel's
 * `orders.*` and the receptionist's counter set), and this phase's own strings held by roles that
 * are not columns in its table (`doctor`, `billing_manager`).
 */
const RADIOLOGY_PAIRS: readonly string[] = [
  "radiologist/orders.read",
  "radiographer/orders.read",
  "radiology_receptionist/orders.place",
  "radiology_receptionist/orders.read",
  "radiology_receptionist/patients.register",
  "radiology_receptionist/patients.read",
  "radiology_receptionist/billing.invoice.issue",
  "radiology_receptionist/billing.invoice.read",
  "radiology_receptionist/billing.receipt.record",
  "radiology_receptionist/billing.session.own",
  "doctor/radiology.orders.place",
  "doctor/radiology.reports.read",
  "billing_manager/radiology.bill_decisions.manage",
  // 18-S RS3 — the kiosk TV shows the imaging hall board too (README: "`display` gains `radiology.display.read`").
  "display/radiology.display.read",
  // 18-S RS5 — the radiologist answers `imaging_gate_override` (README: "`radiologist` gains
  // `approvals.requests.read` and `approvals.requests.decide`").
  "radiologist/approvals.requests.read",
  "radiologist/approvals.requests.decide",
];

const LAB_PAIRS: readonly string[] = [
  "pathologist/orders.place",
  "pathologist/orders.read",
  "pathologist/orders.cancel",
  "pathologist/billing.credit.extend",
  "lab_technician/orders.read",
  "lab_technician/billing.credit.extend",
  "phlebotomist/orders.read",
  "lab_reception/orders.place",
  "lab_reception/orders.read",
  "lab_reception/orders.cancel",
  "lab_reception/patients.register",
  "lab_reception/patients.read",
  "lab_reception/patients.update",
  "lab_reception/billing.invoice.issue",
  "lab_reception/billing.invoice.read",
  "lab_reception/billing.receipt.record",
  "lab_reception/billing.session.own",
  "lab_reception/billing.credit.extend",
  "doctor/lab.orders.place",
  "doctor/lab.results.read",
  "doctor/lab.catalogue.read",
  "doctor/orders.place",
  "doctor/orders.read",
  "doctor/orders.cancel",
  "ot_incharge/lab.orders.place",
  "ot_incharge/lab.catalogue.read",
  "ot_incharge/orders.place",
  "ot_incharge/orders.read",
  "surgeon/lab.orders.place",
  "surgeon/lab.results.read",
  "surgeon/lab.catalogue.read",
  "surgeon/orders.place",
  "surgeon/orders.read",
  "billing_manager/lab.reports.release_unpaid",
];

/**
 * PLAN 16c T1 — the TEN grants outside the pharmacy table: the kernel's `orders.*` (the claim
 * places the `medication` order), the four cashier strings (the `lab_reception` precedent), and the
 * aide's reads. NOT `billing.credit.extend` — the README says why.
 */
const PHARMACY_README_PROSE =
  "It gains\n`billing.credit.extend` only as the right to ASK: the owner ruled on 2026-09-28 that nobody but the owner\nissues credit, so an OPD dispense is paid before the drug leaves unless the owner grants that exact amount on\ncredit (gap A3b).";
/** GAP A3b — the pharmacist may ASK the owner for credit; the grant extends nothing on its own (the README line above). */
const PHARMACY_CREDIT_PAIRS: readonly string[] = ["pharmacy/billing.credit.extend"];
/**
 * PHARMACY P5 — the two refund strings the counter holds OUTSIDE the pharmacy table, and the README
 * sentence that authorises them (quoted, not paraphrased). The payout, `billing.refund.pay`, stays
 * the cashier's.
 */
const PHARMACY_REFUND_README_PROSE =
  "The payout is still the cashier's, behind billing's approval, so `pharmacy` does not gain\n`billing.refund.pay`.";
/**
 * PHARMACY P17 — the unredacted H1 register (`pharmacy.register.read_sealed`) and the register read
 * go to `owner` and `medical_superintendent`, which have no column in the pharmacy table. The
 * pharmacist in charge's own grant IS a column (`pharmacy_incharge`), so it is table-derived.
 */
const H1_SEALED_README_PROSE =
  "`pharmacy.register.read_sealed` goes to the new role `pharmacy_incharge` (the pharmacist named on\nthe drug licence, held with `pharmacy`), and to `owner` and `medical_superintendent`, who also gain\n`pharmacy.register.read`.";
const H1_SEALED_PAIRS: readonly string[] = [
  "owner/pharmacy.register.read",
  "owner/pharmacy.register.read_sealed",
  "medical_superintendent/pharmacy.register.read",
  "medical_superintendent/pharmacy.register.read_sealed",
];
/**
 * PHARMACY P19 — the walk-in counter's grants outside the pharmacy table: the licence to `owner` and
 * `medical_superintendent` (no column there), and `patients.register` to `pharmacy`.
 */
const RETAIL_README_PROSE =
  "`pharmacy.retail.sell` goes to `pharmacy`, which also gains `patients.register`, because every walk-in\nbill names a registered person. `pharmacy.retail.manage` records the Form 20/21 licence; it goes to\n`pharmacy_incharge`, and to `owner` and `medical_superintendent`.";
const RETAIL_PAIRS: readonly string[] = [
  "owner/pharmacy.retail.manage",
  "medical_superintendent/pharmacy.retail.manage",
  "pharmacy/patients.register",
];
const PHARMACY_REFUND_PAIRS: readonly string[] = [
  "pharmacy/billing.credit_note.issue",
  "pharmacy/billing.refund.request",
];
/**
 * PHARMACY PARITY P5 — the office's reports and the margin, outside the pharmacy table: `owner` has
 * no column anywhere; `materials_head` and `billing_manager` have columns only in their own module's
 * table, and these are `pharmacy.*` strings. The in-charge's two ticks ARE in the pharmacy table.
 */
const PHARMACY_REPORTS_README_PROSE =
  "`pharmacy.reports.read` goes to `pharmacy_incharge`, and to `owner`, `materials_head` and\n`billing_manager`";
const PHARMACY_MARGIN_README_PROSE =
  "`pharmacy.reports.margin` (cost, profit and margin) goes to `pharmacy_incharge`, `owner` and\n`materials_head`, and never to the counter's `pharmacy` or to `billing_manager`.";
const PHARMACY_REPORTS_PAIRS: readonly string[] = [
  "owner/pharmacy.reports.read",
  "owner/pharmacy.reports.margin",
  "materials_head/pharmacy.reports.read",
  "materials_head/pharmacy.reports.margin",
  "billing_manager/pharmacy.reports.read",
];
/** PARITY P5 — the TallyPrime export, the accountant's: `owner` and `billing_manager`, neither with a pharmacy-table column. */
const PHARMACY_TALLY_README_PROSE =
  "`pharmacy.tally.export` (the TallyPrime export of the pharmacy's vouchers, and the ledger names it\nuses) goes to `owner` and `billing_manager`";
const PHARMACY_TALLY_PAIRS: readonly string[] = ["owner/pharmacy.tally.export", "billing_manager/pharmacy.tally.export"];
/** #1065 (ruling 0097) — the pharmacy's daily exceptions and their 08:00 digest: the owner alone, who has no pharmacy-table column. */
const PHARMACY_EXCEPTIONS_README_PROSE =
  "`pharmacy.exceptions.view`\n(the office's Exceptions page of a day, and the 08:00 IST phone notification of yesterday's) goes to `owner`\nalone";
const PHARMACY_EXCEPTIONS_PAIRS: readonly string[] = ["owner/pharmacy.exceptions.view"];
/**
 * PHARMACY P6 — the controlled-drug cabinet's grants outside the pharmacy table: the licences to `owner` and
 * `medical_superintendent`, and the witness grant to `medical_superintendent` and `materials_head` (none of
 * them has a pharmacy-table column). The counter's and the in-charge's ticks ARE in the table.
 */
const CONTROLLED_README_PROSE =
  "`pharmacy.ndps.witness` (the second person at every movement into or out of it)\ngoes to both of them, and to `medical_superintendent` and `materials_head`, who witness but hold no\nkey. `pharmacy.licences.manage` (the RMI recognition, the Form 20F licence and the doctors trained\nunder NDPS Rules r.2(ib)) goes to `pharmacy_incharge`, `owner` and `medical_superintendent`.";
const CONTROLLED_PAIRS: readonly string[] = [
  "owner/pharmacy.licences.manage",
  "medical_superintendent/pharmacy.licences.manage",
  "medical_superintendent/pharmacy.ndps.witness",
  "materials_head/pharmacy.ndps.witness",
];
/**
 * PHARMACY P6 (patient messages) — the Messages side's one grant outside the pharmacy table: the owner, who
 * contracts the provider. The counter's and the in-charge's ticks ARE in the table.
 */
const PATIENT_MESSAGES_README_PROSE =
  "`pharmacy.messages.manage` (the DLT\ntemplate ids, the WhatsApp template names and the pharmacy's phone on the office's Messages side) goes to\n`pharmacy_incharge` and `owner`, who contracts the provider.";
const PATIENT_MESSAGES_PAIRS: readonly string[] = ["owner/pharmacy.messages.manage"];
/**
 * PHARMACY STAGE D1 — the ADR register's grants outside the pharmacy table: the doctor who reports a reaction and
 * the medical superintendent who manages the register (neither has a pharmacy-table column). The counter's and
 * the in-charge's ticks ARE in the table.
 */
const ADR_README_PROSE =
  "`pharmacy.adr.record` (reporting a suspected adverse drug reaction on the PvPI form) goes to `pharmacy`,\n`pharmacy_incharge` and `doctor`. `pharmacy.adr.manage` (WHO-UMC causality, sent to PvPI, closed) goes to\n`pharmacy_incharge` and `medical_superintendent`.";
const ADR_PAIRS: readonly string[] = ["doctor/pharmacy.adr.record", "medical_superintendent/pharmacy.adr.manage"];
/**
 * PHARMACY STAGE D2 — the medication incident log's grants outside the pharmacy table: the doctor who logs an
 * error or near miss and the medical superintendent who reviews it. The counter's, the aide's and the
 * in-charge's ticks ARE in the table.
 */
const INCIDENTS_README_PROSE =
  "`pharmacy.incidents.record` (logging a medication error or near miss, NCC MERP A–I) goes to `pharmacy`,\n`pharmacy_assistant`, `pharmacy_incharge` and `doctor`. `pharmacy.incidents.review` (root cause, action taken,\nclosed; the only grant told the reporter's name) goes to `pharmacy_incharge` and `medical_superintendent`.\nBoth are defaults the owner may change.";
const INCIDENTS_PAIRS: readonly string[] = ["doctor/pharmacy.incidents.record", "medical_superintendent/pharmacy.incidents.review"];
/**
 * PHARMACY STAGE D3 — the fridge log's grants outside the pharmacy table: the storekeeper who reads the main
 * store's fridge and the materials head who keeps the fridges and closes an excursion. The counter's, the
 * aide's and the in-charge's ticks ARE in the table.
 */
const COLDCHAIN_README_PROSE =
  "`pharmacy.coldchain.record` (reading a fridge: current, min and max) goes to `pharmacy`, `pharmacy_assistant`\nand `storekeeper`. `pharmacy.coldchain.manage` (adding and editing fridges, closing an excursion by releasing\nor writing off each held batch) goes to `pharmacy_incharge` and `materials_head`.\nBoth are defaults the owner may change.";
const COLDCHAIN_PAIRS: readonly string[] = ["materials_head/pharmacy.coldchain.manage", "storekeeper/pharmacy.coldchain.record"];
/**
 * #1069 (catalogue hygiene) — approving a new drug item, outside the pharmacy table: the materials head (no
 * pharmacy-table column). The in-charge's tick IS in the table.
 */
const CATALOGUE_README_PROSE =
  "`pharmacy.items.approve` (approving, correcting, rejecting or replacing a new drug item before it is sold, dispensed\nor ordered, and reading the items view's data checks) goes to `pharmacy_incharge` and `materials_head`, and never\ndecides an item the same person added.";
const CATALOGUE_PAIRS: readonly string[] = ["materials_head/pharmacy.items.approve"];
/**
 * PHARMACY STAGE D5 — the antimicrobial steward's three grants. A new role with no table of its own: the README
 * carries four permission tables and this role is a governance seat held beside a clinical one, so its grants are
 * prose, as the ADR and incident grants outside the pharmacy table are.
 */
const STEWARD_README_PROSE =
  "**Pharmacy stage D5 adds the role `antimicrobial_steward`, held with a clinical role.** It holds\n`pharmacy.antimicrobial.approve` (reading a restricted-antimicrobial request's prescription line and prescriber)\nand the approvals pair `approvals.requests.read` and `approvals.requests.decide`, because it is the approver of\n`pharmacy_restricted_antimicrobial`. A steward may not approve their own prescription.";
const STEWARD_PAIRS: readonly string[] = [
  "antimicrobial_steward/approvals.requests.decide", "antimicrobial_steward/approvals.requests.read", "antimicrobial_steward/pharmacy.antimicrobial.approve",
];
/**
 * OWNER RULINGS 2026-09-30 (money) — the pharmacist in charge approves a sale discount above 10% up to 25%
 * (`pharmacy_discount_incharge`), so it holds the approvals pair: an approver role that cannot open its queue is silence.
 */
const DISCOUNT_README_PROSE =
  "**Owner rulings 2026-09-30 (money) give `pharmacy_incharge` the approvals pair** `approvals.requests.read`\nand `approvals.requests.decide`, because it is the approver of `pharmacy_discount_incharge` (a sale discount above\n10% and up to 25% of MRP). Above 25%, or worth more than ₹25,000 on one bill, `pharmacy_discount_owner` goes to the\nowner. Nobody approves a discount they asked for.";
const DISCOUNT_PAIRS: readonly string[] = ["pharmacy_incharge/approvals.requests.decide", "pharmacy_incharge/approvals.requests.read"];
/**
 * PHARMACY STAGE D4 — the emergency trays' check grant outside the pharmacy table: the nurses and the technician who
 * keep the OT, recovery, radiology and day-care trays. The pharmacy's three roles' ticks ARE in the table.
 */
const TRAYS_README_PROSE =
  "**Pharmacy stage D4 checks the emergency trays: daily seal, monthly full, and after every use.**\n`pharmacy.trays.check` (checking a tray, restocking a deficient one from `PHARM-OPD`, receiving a restock) goes to\n`pharmacy`, `pharmacy_assistant`, `pharmacy_incharge`, `ot_nurse`, `recovery_nurse`, `radiographer` and\n`daycare_coordinator`. `pharmacy.trays.manage` (setting up a tray, naming its keepers, keeping its list) goes to\n`pharmacy_incharge`. Both are defaults the owner may change.";
const TRAYS_PAIRS: readonly string[] = [
  "daycare_coordinator/pharmacy.trays.check", "ot_nurse/pharmacy.trays.check", "radiographer/pharmacy.trays.check", "recovery_nurse/pharmacy.trays.check",
];
const PHARMACY_PAIRS: readonly string[] = [
  "pharmacy/orders.place",
  "pharmacy/orders.read",
  "pharmacy/orders.cancel",
  "pharmacy/billing.invoice.issue",
  "pharmacy/billing.invoice.read",
  "pharmacy/billing.receipt.record",
  "pharmacy/billing.session.own",
  "pharmacy_assistant/orders.read",
  "pharmacy_assistant/patients.read",
  "pharmacy_assistant/formulary.read",
];

const STAFF_REPORT_PAIRS: readonly string[] = [
  "front_office_supervisor/staff.reports.read",
  "medical_superintendent/staff.reports.read",
];

/** The README prose line authorising the 2026-09-14 horizon ruling. Quoted, not paraphrased. */
const HISTORY_HORIZON_README_PROSE =
  "How far back a person may look is decided by who\nthey are";

/**
 * PHASE STAFF-REPORTS T0 — THE FIVE PAIRS THE 2026-09-14 OWNER RULING ADDED.
 *
 * Four are the horizon itself: one tier-lifting string for the front desk's supervisor, and the
 * unbounded string for the three hospital-level roles. **The fifth is `owner/staff.reports.read`,
 * and it is a DEFECT being closed rather than a tier being granted** — the role held no
 * staff-report string at all, so the owner could not open `/staff`. It is in this set because it
 * arrived with the ruling, and the README sentence above says so in as many words.
 *
 * `owner/staff.reports.drill` IS ABSENT and stays absent: the drill returns patient rows and the
 * 2026-08-29 ruling put it with `staff_auditor` alone. A horizon widens how far back, never what.
 */
const HISTORY_HORIZON_PAIRS: readonly string[] = [
  "front_office_supervisor/staff.reports.history.year",
  "medical_superintendent/staff.reports.history.full",
  "owner/staff.reports.history.full",
  "owner/staff.reports.read",
  "staff_auditor/staff.reports.history.full",
];

/** The README prose line authorising the 2026-09-19 OPD day report. Quoted, not paraphrased. */
const OPD_DAY_REPORT_README_PROSE =
  "The OPD day report (owner request and ruling,\n2026-09-19)";

/**
 * THE OPD DAY REPORT — the three pairs the owner's 2026-09-19 ruling added: the person who runs the
 * counter, the medical superintendent and the owner may pull the day by department and each
 * department's patient list. One string across three pre-existing roles is a sentence, not a grid.
 */
const OPD_DAY_REPORT_PAIRS: readonly string[] = [
  "front_office_supervisor/opd.reports.read",
  "medical_superintendent/opd.reports.read",
  "owner/opd.reports.read",
];

/** The README prose line authorising the 2026-10-09 nickname-undo grant. Quoted, not paraphrased. */
const NICKNAME_UNDO_README_PROSE =
  "Nickname undo for the owner (owner ruling,\n2026-10-09)";

/**
 * OWNER 2026-10-09 — "nickname-Undo permission for owner role: yes". ONE pair: the owner's role gains
 * the string the two nickname routes already carried. The Medical Superintendent is deliberately not
 * here — the ruling named the owner's role and no other.
 */
const NICKNAME_UNDO_PAIRS: readonly string[] = [
  "owner/opd.masters.manage",
];

/** The README prose line authorising the 2026-10-06 paper-consultation grants. Quoted, not paraphrased. */
const PAPER_CONSULT_README_PROSE =
  "Consulted on paper (owner ruling,\n2026-10-06)";

/**
 * CONSULTED ON PAPER — owner ruling 2026-10-06 (B): "the slip desk and Desk scribe". Ten pairs:
 * `opd_slip_desk`'s whole column (a new seat with no column in the OPD table, as `opd_scribe` has
 * none), and the three strings the scribe gains now that it types medicines and tests and closes
 * the visit by doing so.
 */
const PAPER_CONSULT_PAIRS: readonly string[] = [
  "opd_scribe/formulary.read",
  "opd_scribe/opd.consult.paper",
  "opd_scribe/tariff.read",
  "opd_slip_desk/opd.consult.paper",
  "opd_slip_desk/opd.masters.read",
  "opd_slip_desk/opd.paper.reprint",
  "opd_slip_desk/opd.queue.read",
  "opd_slip_desk/opd.visits.read",
  "opd_slip_desk/patients.read",
  "opd_slip_desk/patients.update",
];

/** The README prose line authorising phase R's roster grants. Quoted, not paraphrased. */
const ROSTER_README_PROSE =
  "The roster (phase R, the owner's \"top-class backbone\" of\n2026-09-20)";

/**
 * PHASE R (R1) — the four pairs the roster adds. The medical superintendent drafts, PUBLISHES and
 * reads; the owner reads. Three strings across two pre-existing roles is a sentence, not a grid —
 * the people who draft day to day get theirs, scoped to their own department, with their roles in
 * phase R's successors. No permission is ADDED by this phase: `kernel/auth` is frozen (plan §5).
 */
const ROSTER_PAIRS: readonly string[] = [
  "medical_superintendent/roster.periods.manage",
  "medical_superintendent/roster.periods.publish",
  "medical_superintendent/roster.read",
  "owner/roster.read",
];

/** The README prose line authorising 20-U U5a's board grants. Quoted, not paraphrased. */
const ROSTER_BOARD_README_PROSE =
  "Who is on now (20-U U5a, the roster's first screen).";

/**
 * 20-U U5a — the "who is on now" board is read by the people who have to reach a doctor. DECIDED
 * (the standard Indian corporate-hospital answer; the act matrix says a roster read costs nothing):
 * five roles gain `roster.read` and nothing else. No permission is added.
 */
const ROSTER_BOARD_PAIRS: readonly string[] = [
  "doctor/roster.read",
  "front_office/roster.read",
  "front_office_supervisor/roster.read",
  "opd_admin/roster.read",
  "vitals_desk/roster.read",
];

/** The README prose line authorising 20-U U6's "this is wrong" grant. Quoted, not paraphrased. */
const ROSTER_FLAGS_README_PROSE =
  "My duties, covers and swaps (20-U U5c/U6).";

/**
 * 20-U U6 (register I22) — any reader of the who-is-on board may flag a wrong name on duty, and the
 * flag is the DUTY MANAGER's to read: `duty_manager` gains `roster.read` and nothing else. A
 * resident's own cover request needs no new string (`request_cover` rides on `roster.read`).
 */
const ROSTER_FLAGS_PAIRS: readonly string[] = [
  "duty_manager/roster.read",
];

/** The README prose line authorising the staff-attendance grants (owner 2026-10-09). Quoted, not paraphrased. */
const ATTENDANCE_README_PROSE =
  "`owner`,\n`medical_superintendent` and the new role `attendance_committee` hold it, and the committee role\nholds nothing else.";

/**
 * STAFF ATTENDANCE (owner 2026-10-09) — one permission, three holders. The committee role holds only
 * this; a team's and one's own attendance are computed from the caller and are not grants at all.
 */
const ATTENDANCE_PAIRS: readonly string[] = [
  "owner/attendance.all.read",
  "medical_superintendent/attendance.all.read",
  "attendance_committee/attendance.all.read",
];

/** The README prose line authorising the HR & payroll role (#1175, owner 2026-12-10). Quoted, not paraphrased. */
const ATTENDANCE_REGISTER_README_PROSE =
  "The new role `hr_payroll` holds\n`attendance.all.read` and nothing else";

/** ATTENDANCE REGISTER (#1175, owner 2026-12-10) — HR & payroll: everyone's attendance with times, and nothing else. */
const ATTENDANCE_REGISTER_PAIRS: readonly string[] = [
  "hr_payroll/attendance.all.read",
];

/** The README prose line authorising the HR head role and the two HR readers (#1178, owner 2026-12-10). Quoted, not paraphrased. */
const HR_STAFF_README_PROSE =
  "The new role `hr_head` holds `hr.staff.read`,\n`hr.staff.manage` and `attendance.all.read`; `owner` and `medical_superintendent` hold `hr.staff.read`";

/** HR-0 (#1178, owner 2026-12-10) — the HR head's three, and the owner's and the MS's read. */
const HR_STAFF_PAIRS: readonly string[] = [
  "hr_head/hr.staff.read",
  "hr_head/hr.staff.manage",
  "hr_head/attendance.all.read",
  "owner/hr.staff.read",
  "medical_superintendent/hr.staff.read",
];

/** The README prose line authorising the HR case-file permissions (#1184, owner 2026-12-10). Quoted, not paraphrased. */
const HR_CASES_README_PROSE =
  "`hr.grievance.manage` is held only by the new\nrole `grievance_committee`; `hr.posh.manage` only by the new role `posh_internal_committee`;\n`hr.discipline.manage` by the new role `disciplinary_authority` and `owner`. `hr_head` holds none of the three";

/** HR-6 (#1184, owner 2026-12-10) — the three case-file permissions: one per kind, POSH to the Internal Committee alone. */
const HR_CASES_PAIRS: readonly string[] = [
  "owner/hr.discipline.manage",
  "grievance_committee/hr.grievance.manage",
  "posh_internal_committee/hr.posh.manage",
  "disciplinary_authority/hr.discipline.manage",
];

/** The README prose line authorising the staff health doctor role (#1185, owner 2026-12-10). Quoted, not paraphrased. */
const HR_OCCHEALTH_README_PROSE =
  "The new role\n`staff_health_doctor` holds `hr.occhealth.manage` and nothing else, and nobody else holds it: not `hr_head`,\nnot `owner`, not the administrator.";

/** HR-7 (#1185, owner 2026-12-10) — the staff health doctor's one permission, held by nobody else. */
const HR_OCCHEALTH_PAIRS: readonly string[] = [
  "staff_health_doctor/hr.occhealth.manage",
];

/** The README prose line authorising the non-drug Stores grants (#1111, decision 0099). Quoted, not paraphrased. */
const STORES_README_PROSE =
  "`stores.masters.manage` is held by `materials_head`; the new roles\n`department_store_incharge` (`stores.shelf.read`, `stores.shelf.work`) and `department_head`\n(`stores.shelf.read`) hold nothing else.";

/**
 * STORES S1 (#1111) — the masters to the materials head; the two shelf strings to the two new
 * DEPARTMENT-SCOPED roles, which hold no `materials.*` string.
 */
const STORES_PAIRS: readonly string[] = [
  "materials_head/stores.masters.manage",
  "department_store_incharge/stores.shelf.read",
  "department_store_incharge/stores.shelf.work",
  "department_head/stores.shelf.read",
];

/** The README prose line authorising the Stores ticket grants (#1112, decision 0099). Quoted, not paraphrased. */
const STORES_TICKETS_README_PROSE =
  "`stores.indents.approve` is held\nby `department_head` and `medical_superintendent`; `stores.nightstore.issue` by `duty_manager` and the new\nrole `nursing_supervisor`; `stores.audit.read` by `materials_head`, `medical_superintendent`, `owner` and the\nnew role `stores_auditor`, and the two new roles hold nothing else.";

/**
 * STORES S2a (#1112) — approval to the HOD (department scope) and the MS (hospital scope, stand-in); the
 * night store's issue to its two keepers; the audit pack to four, one of them the new auditor's seat.
 */
const STORES_TICKETS_PAIRS: readonly string[] = [
  "department_head/stores.indents.approve",
  "medical_superintendent/stores.indents.approve",
  "duty_manager/stores.nightstore.issue",
  "nursing_supervisor/stores.nightstore.issue",
  "materials_head/stores.audit.read",
  "medical_superintendent/stores.audit.read",
  "owner/stores.audit.read",
  "stores_auditor/stores.audit.read",
];

/** The README prose line authorising the porter's grant (#1112 S2b, decision 0099). Quoted, not paraphrased. */
const STORES_CUSTODY_README_PROSE =
  "`stores.carry` is held by the new role `support_staff` (the\nporter), which holds nothing else here and is assigned by no seed.";

/** STORES S2b (#1112) — the porter's one string: take, hand on and bring back a ticket's goods. */
const STORES_CUSTODY_PAIRS: readonly string[] = [
  "support_staff/stores.carry",
];

/** The README prose line authorising the gate pass grants (#1119 S2c, decision 0099). Quoted, not paraphrased. */
const STORES_GATEPASS_README_PROSE =
  "`stores.gatepass.raise` is held by `storekeeper` and `materials_head`; `stores.gatepass.scan` by the\nnew role `security_guard`, which holds nothing else here and is assigned by no seed.";

/** The README prose line authorising the control tower grants (#1113 S3, decision 0099). Quoted, not paraphrased. */
const STORES_TOWER_README_PROSE =
  "`stores.tower.read` is held by `materials_head`, `storekeeper`,\n`medical_superintendent`, `duty_manager` and `owner`";

/** STORES S3 (#1113) — the control tower (five roles) and its spend tile (three). */
const STORES_TOWER_PAIRS: readonly string[] = [
  "duty_manager/stores.tower.read",
  "materials_head/stores.spend.read",
  "materials_head/stores.tower.read",
  "medical_superintendent/stores.spend.read",
  "medical_superintendent/stores.tower.read",
  "owner/stores.spend.read",
  "owner/stores.tower.read",
  "storekeeper/stores.tower.read",
];

/** The README prose line authorising the asset passport grants (#1114 S4a, decisions 0099 Q3, 0101). Quoted, not paraphrased. */
const STORES_ASSETS_README_PROSE =
  "`stores.assets.manage` is held by `biomedical_engineer` and `materials_head`; `stores.assets.read` by\n`materials_head`, `biomedical_engineer`, `medical_superintendent`, `stores_auditor` and `owner`;\n`stores.assets.export` by the new role `accounts_officer`, which holds nothing else here and is assigned by no seed.";

/** STORES S4a (#1114) — the passport: manage (two), read (five), the Tally export (one). */
const STORES_ASSETS_PAIRS: readonly string[] = [
  "accounts_officer/stores.assets.export",
  "biomedical_engineer/stores.assets.manage",
  "biomedical_engineer/stores.assets.read",
  "materials_head/stores.assets.manage",
  "materials_head/stores.assets.read",
  "medical_superintendent/stores.assets.read",
  "owner/stores.assets.read",
  "stores_auditor/stores.assets.read",
];

/** The README prose line authorising the condemnation committee's grant (#1114 S4b, ruling 0101 Q5). Quoted, not paraphrased. */
const STORES_CONDEMN_README_PROSE =
  "`stores.assets.condemn` is held by `department_head` (at its department), `accounts_officer`, `materials_head` and\n`biomedical_engineer`.";

/** STORES S4b (#1114) — the four committee seats. */
const STORES_CONDEMN_PAIRS: readonly string[] = [
  "accounts_officer/stores.assets.condemn",
  "biomedical_engineer/stores.assets.condemn",
  "department_head/stores.assets.condemn",
  "materials_head/stores.assets.condemn",
];

/** The README prose line authorising the buying desk's front grants (#1115 S5a, decision 0101). Quoted, not paraphrased. */
const STORES_BUYING_README_PROSE =
  "`stores.purchase.request` is held by `department_store_incharge` and `department_head` (at their department);\n`stores.buying.manage` by `materials_head` and `purchase_officer`; `stores.budget.manage` by `accounts_officer` and\n`owner`; `stores.grn.qc` by `materials_head`, `biomedical_engineer` and `department_head` (at its department).";

/** STORES S5a (#1115) — asking to buy, the buying desk, budgets and the non-drug QC. */
/** The README prose line authorising the committee seats' signature (#1115 S5b, decision 0101 Q3). Quoted, not paraphrased. */
const STORES_AWARD_README_PROSE =
  "`stores.award.sign` is held by `materials_head`, `accounts_officer`, `medical_superintendent`, `biomedical_engineer` and\n`department_head` (at its department, the user HOD's seat).";

/** STORES S5b (#1115) — the purchase committee's seats (and the materials head's band B award approval). */
const STORES_AWARD_PAIRS: readonly string[] = [
  "accounts_officer/stores.award.sign",
  "biomedical_engineer/stores.award.sign",
  "department_head/stores.award.sign",
  "materials_head/stores.award.sign",
  "medical_superintendent/stores.award.sign",
];

/** The README prose line authorising the paying desk's grants (#1116 S6a, decision 0101 Q6). Quoted, not paraphrased. */
const STORES_PAYING_README_PROSE =
  "`stores.ses.confirm` is held by `department_head` and `department_store_incharge` (at their department) and\n`biomedical_engineer`; `stores.holds.release` by `materials_head` and `owner`; `accounts_officer` also holds\n`materials.bills.manage`, `materials.payments.prepare`, `materials.payments.record`, `pharmacy.tally.export` and\n`stores.audit.read`.";

/**
 * STORES S6a (#1116) — service entry sheets, payment holds, and the accounts seat at the paying desk. The accounts
 * officer's three `materials.*` grants are TABLE cells (the materials table's `accounts_officer` column), not here.
 */
const STORES_PAYING_PAIRS: readonly string[] = [
  "accounts_officer/pharmacy.tally.export",
  "accounts_officer/stores.audit.read",
  "biomedical_engineer/stores.ses.confirm",
  "department_head/stores.ses.confirm",
  "department_store_incharge/stores.ses.confirm",
  "materials_head/stores.holds.release",
  "owner/stores.holds.release",
];

/** The README prose line authorising the tax tables' grant (#1116 S6b, decision 0101). Quoted, not paraphrased. */
const STORES_TAX_README_PROSE =
  "`stores.tax.manage` is held by `accounts_officer` alone.";

/** STORES S6b (#1116) — the CA's TDS and GST-credit tables, certificates and MSME objections: the accounts seat. */
const STORES_TAX_PAIRS: readonly string[] = ["accounts_officer/stores.tax.manage"];

/** The README prose line authorising the stock planner's grant (#1117 S7, decision 0101). Quoted, not paraphrased. */
const STORES_PLANNER_README_PROSE =
  "`stores.planner.manage` is held by `materials_head` alone.";

/** STORES S7 (#1117) — the stock planner's settings (pause, safety days, the T3 switch): the materials head. */
const STORES_PLANNER_PAIRS: readonly string[] = ["materials_head/stores.planner.manage"];

/** The README prose lines authorising the medical camps grants (#1156, decision 0103). Quoted, not paraphrased. */
const CAMPS_README_PROSE: readonly string[] = [
  "`camps.manage` is held by `front_office_supervisor` and `owner`; `camps.read` by `front_office`, `front_office_supervisor`,",
  "`doctor` and `owner`; `camps.register`, `camps.pass.issue` and `camps.calls.work` by `front_office` and",
  "`front_office_supervisor`; `camps.consult` by `doctor`. `vitals_desk` holds none: registering a patient is the desk's",
  "`camps.dispense` is held by `pharmacy` and `pharmacy_incharge`: the camp's medicines leave the pharmacy store for the",
];

/** MEDICAL CAMPS (#1156) — the camp's six strings, to the desk, the doctor and the owner; never the vitals bay. */
const CAMPS_PAIRS: readonly string[] = [
  "front_office_supervisor/camps.manage", "owner/camps.manage",
  "front_office/camps.read", "front_office_supervisor/camps.read", "doctor/camps.read", "owner/camps.read",
  "front_office/camps.register", "front_office_supervisor/camps.register",
  "doctor/camps.consult",
  "front_office/camps.pass.issue", "front_office_supervisor/camps.pass.issue",
  "front_office/camps.calls.work", "front_office_supervisor/camps.calls.work",
  "pharmacy/camps.dispense", "pharmacy_incharge/camps.dispense",
];

const STORES_BUYING_PAIRS: readonly string[] = [
  "accounts_officer/stores.budget.manage",
  "biomedical_engineer/stores.grn.qc",
  "department_head/stores.grn.qc",
  "department_head/stores.purchase.request",
  "department_store_incharge/stores.purchase.request",
  "materials_head/stores.buying.manage",
  "materials_head/stores.grn.qc",
  "owner/stores.budget.manage",
  "purchase_officer/stores.buying.manage",
];

/** STORES S2c (#1119) — the store raises a gate pass, the guard scans it. */
const STORES_GATEPASS_PAIRS: readonly string[] = [
  "materials_head/stores.gatepass.raise",
  "security_guard/stores.gatepass.scan",
  "storekeeper/stores.gatepass.raise",
];

/** The README prose line authorising the lab numbers read (owner 2026-10-13, #768). Quoted, not paraphrased. */
const LAB_METRICS_README_PROSE =
  "`lab.metrics.read` is held by `owner`, `admin` and `pathologist`, and any other role may be granted it.";

/**
 * LAB NUMBERS (owner 2026-10-13, #768) — the two holders outside the lab table; the pathologist's
 * tick is a table cell.
 */
const LAB_METRICS_PAIRS: readonly string[] = [
  "owner/lab.metrics.read",
  "admin/lab.metrics.read",
];

/** The README prose lines authorising the imaging and pharmacy numbers (owner 2026-10-13, #777). Quoted, not paraphrased. */
const HOSPITAL_NUMBERS_README_PROSE = [
  "`radiology.metrics.read` is held by `owner`, `admin` and `radiologist`, and any other role may be granted it.",
  "`pharmacy.metrics.read` is held by `owner`, `admin` and `pharmacy_incharge`, and any other role may be granted it.",
];

/**
 * HOSPITAL NUMBERS (owner 2026-10-13, #777) — the four holders outside the radiology and pharmacy
 * tables; the radiologist's and the pharmacist in charge's ticks are table cells.
 */
const HOSPITAL_NUMBERS_PAIRS: readonly string[] = [
  "owner/radiology.metrics.read",
  "owner/pharmacy.metrics.read",
  "admin/radiology.metrics.read",
  "admin/pharmacy.metrics.read",
];

/** The README prose line authorising the pharmacy pickup board (spec #1068). Quoted, not paraphrased. */
const PHARMACY_DISPLAY_README_PROSE =
  "`pharmacy.display.read` guards `GET /pharmacy/display` and is held by the kiosk `display` role alone, beside `opd.display.read`.";

/** Spec #1068 — the kiosk TV shows the pharmacy's pickup board too; `display` is not a column of the pharmacy table. */
const PHARMACY_DISPLAY_PAIRS: readonly string[] = [
  "display/pharmacy.display.read",
];

/** The README prose line authorising the task engine's grants (issue #713, decision 0072). Quoted, not paraphrased. */
const TASKS_README_PROSE =
  "`tasks.work` is held by the new role `support_staff` and nothing else; `services_supervisor` holds\n`tasks.view`, `tasks.work` and `tasks.supervise`; `duty_manager` holds `tasks.view` and `tasks.supervise`\nfor the hours no supervisor is on.";

/**
 * E0.1 TASK ENGINE (issue #713) — three permissions, three holders. The two roles are new (no housekeeping or
 * nursing-supervisor role existed); the duty manager covers the hours no services supervisor is on.
 */
const TASKS_PAIRS: readonly string[] = [
  "duty_manager/tasks.view",
  "duty_manager/tasks.supervise",
  "support_staff/tasks.work",
  "services_supervisor/tasks.view",
  "services_supervisor/tasks.work",
  "services_supervisor/tasks.supervise",
];

/** The README prose line authorising the bio-medical waste grants (issue #724, decision 0072). Quoted, not paraphrased. */
const BMW_README_PROSE =
  "`support_staff` holds `bmw.handle` (generate a bag and its label, weigh, collect,\nstore); `services_supervisor` holds `bmw.view`, `bmw.handle` and `bmw.manage`; `admin` holds `bmw.view` and\n`bmw.manage` for the annual report and never handles a bag.";

/**
 * E1.7 BIO-MEDICAL WASTE (issue #724) — three permissions, three holders: the waste handlers handle, the services
 * supervisor (the BMW supervisor) holds all three, the administration reads and files the reports.
 */
const BMW_PAIRS: readonly string[] = [
  "support_staff/bmw.handle",
  "services_supervisor/bmw.view",
  "services_supervisor/bmw.handle",
  "services_supervisor/bmw.manage",
  "admin/bmw.view",
  "admin/bmw.manage",
];

/** The README prose line authorising the linen grants (issue #728, decision 0072). Quoted, not paraphrased. */
const LINEN_README_PROSE =
  "`support_staff` holds `linen.handle` (top up, soiled and infected returns, ward counts,\nlaundry out and in, borrowing, a condemn request); `services_supervisor` holds `linen.view`, `linen.handle` and\n`linen.manage`; `admin` holds `linen.view` and `linen.manage` for par levels and condemn approvals and never\nhandles linen.";

/**
 * E2.4 LINEN (issue #728) — three permissions, three holders: the linen handlers handle, the services supervisor (the
 * linen supervisor) holds all three, the administration reads the board and approves write-offs.
 */
const LINEN_PAIRS: readonly string[] = [
  "support_staff/linen.handle",
  "services_supervisor/linen.view",
  "services_supervisor/linen.handle",
  "services_supervisor/linen.manage",
  "admin/linen.view",
  "admin/linen.manage",
];

/** The README prose line authorising LD-1's linen grants (issue #978, decision 0087). Quoted, not paraphrased. */
const LD1_README_PROSE =
  "`support_staff` holds `linen.plant` (the washermen run the machines); `services_supervisor` holds `linen.plant` and\n`linen.qc`; `ot_incharge` holds `linen.cssd_receive` (signs for theatre sets at CSSD); `ward_nurse` and\n`nursing_supervisor` hold `linen.handle` (seal bags, place holds), and `nursing_supervisor` and\n`radiation_safety_officer` hold `linen.hold.release` (an MLC hold to the police; a radioactive hold, by the appointed RSO).";

/**
 * LD-1 (#978, decision 0087) — the laundry floor's four permissions: the plant to the washermen and the linen
 * supervisor, quality check to the supervisor, CSSD's signature to the OT nurse in-charge, hold release to the nurse
 * in-charge and the RSO; the ward nurses seal bags and place holds.
 */
const LD1_LINEN_PAIRS: readonly string[] = [
  "support_staff/linen.plant",
  "services_supervisor/linen.plant",
  "services_supervisor/linen.qc",
  "ot_incharge/linen.cssd_receive",
  "ward_nurse/linen.handle",
  "nursing_supervisor/linen.handle",
  "nursing_supervisor/linen.hold.release",
  "radiation_safety_officer/linen.hold.release",
];

/** The README prose line authorising LD-2's linen grants (issue #979, decision 0092). Quoted, not paraphrased. */
const LD2_README_PROSE =
  "`services_supervisor` holds `linen.vendor` (the vendor desk: challans, dock returns, the monthly report, raising a\nrecovery, the bill check, piece tags, plant licences) and `linen.uniform`; `support_staff` holds `linen.uniform`; `owner`\nand `billing_manager` hold `linen.recovery.approve` (never their own recovery); `materials_head` holds\n`linen.bill.approve` (a bill's excess over the accepted pieces).";

/**
 * LD-2 (#979, decisions 0087 and 0092) — vendor laundry's four permissions: the desk and uniforms to the linen
 * supervisor, uniforms to the laundry counter, recovery approval to the owner and finance, the bill's excess to stores.
 */
const LD2_LINEN_PAIRS: readonly string[] = [
  "services_supervisor/linen.vendor",
  "services_supervisor/linen.uniform",
  "support_staff/linen.uniform",
  "owner/linen.recovery.approve",
  "billing_manager/linen.recovery.approve",
  "materials_head/linen.bill.approve",
];

/** The README prose line authorising housekeeping's grants (E1.4, issue #721). Quoted, not paraphrased. */
const HOUSEKEEPING_README_PROSE =
  "`housekeeping.verify_terminal` is held by `services_supervisor` and `infection_control` — a terminal clean (isolation\nbed, infection, death) is checked by the housekeeping supervisor or infection control.";

/** The README prose line authorising HK-1's grants (issue #973, decision 0086). Quoted, not paraphrased. */
const HK1_README_PROSE =
  "`services_supervisor` holds `housekeeping.setup.manage`, `housekeeping.rota.manage` and `housekeeping.confirm`;\nthe new role `infection_control` holds `housekeeping.confirm`, `housekeeping.verify_terminal`, `housekeeping.view` and\n`tasks.view`.";

/** E1.4 HOUSEKEEPING (issue #721) — the services supervisor holds both; the duty manager reads the board out of hours. */
const HOUSEKEEPING_PAIRS: readonly string[] = [
  "services_supervisor/housekeeping.view",
  "services_supervisor/housekeeping.verify_terminal",
  "duty_manager/housekeeping.view",
  // HK-1 (#973, decision 0086) — the supervisor sets up, rosters and confirms; infection control checks terminal cleans.
  "services_supervisor/housekeeping.setup.manage",
  "services_supervisor/housekeeping.rota.manage",
  "services_supervisor/housekeeping.confirm",
  "infection_control/tasks.view",
  "infection_control/housekeeping.view",
  "infection_control/housekeeping.verify_terminal",
  "infection_control/housekeeping.confirm",
];

/** The README prose line authorising maintenance's grants (E1.5, issue #722). Quoted, not paraphrased. */
const MAINTENANCE_README_PROSE =
  "`maintenance.confirm` is held by `duty_manager` and the nurses (`ot_nurse`, `recovery_nurse`, `radiology_nurse`), and a\nholder of `ipd.beds.clean` may confirm too; the new role `maintenance_staff` (engineering technicians) and\n`biomedical_engineer` take the repairs.";

/**
 * E1.5 MAINTENANCE (issue #722) — anyone on a ward raises; the nurses (and `ipd.beds.clean` holders) confirm; the two
 * technician roles work the repairs on the task engine; the duty manager and the services supervisor run the board.
 */
const MAINTENANCE_PAIRS: readonly string[] = [
  "front_office/maintenance.raise", "front_office_supervisor/maintenance.raise",
  "duty_manager/maintenance.view", "duty_manager/maintenance.raise", "duty_manager/maintenance.confirm", "duty_manager/maintenance.manage",
  "ot_nurse/maintenance.raise", "ot_nurse/maintenance.confirm",
  "recovery_nurse/maintenance.raise", "recovery_nurse/maintenance.confirm",
  "radiology_nurse/maintenance.raise", "radiology_nurse/maintenance.confirm",
  "biomedical_engineer/tasks.view", "biomedical_engineer/tasks.work", "biomedical_engineer/maintenance.view",
  "biomedical_engineer/maintenance.work", "biomedical_engineer/maintenance.raise",
  "services_supervisor/maintenance.view", "services_supervisor/maintenance.raise", "services_supervisor/maintenance.manage",
  "maintenance_staff/tasks.view", "maintenance_staff/tasks.work", "maintenance_staff/maintenance.view",
  "maintenance_staff/maintenance.work", "maintenance_staff/maintenance.raise",
];

/** The README prose line authorising transport's grants (E1.6, issue #723). Quoted, not paraphrased. */
const TRANSPORT_README_PROSE =
  "`transport.work` is held by `support_staff` (porters); `transport.manage` by `services_supervisor` and\n`duty_manager`; `transport.request` by `front_office`, `duty_manager` and the nursing roles `ot_nurse`,\n`recovery_nurse` and `radiology_nurse`.";

/** E1.6 TRANSPORT (issue #723) — eight grants: the porter, the two supervisors, and five requesters. */
const TRANSPORT_PAIRS: readonly string[] = [
  "front_office/transport.request",
  "ot_nurse/transport.request",
  "recovery_nurse/transport.request",
  "radiology_nurse/transport.request",
  "duty_manager/transport.request",
  "duty_manager/transport.manage",
  "support_staff/transport.work",
  "services_supervisor/transport.manage",
];

/** The README prose line authorising the copilot health read (decision 0064, E0.1). Quoted, not paraphrased. */
const COPILOT_HEALTH_README_PROSE =
  "`copilot.health.read` is held by `owner`, `admin`, `duty_manager`, `medical_superintendent` and the new role\n`quality_manager` (the copilot steward), and the steward role holds nothing else but the halt switch.";

/**
 * COPILOT LEDGER E0.1 (decision 0064, owner-approved spec 2026-10-10, D2) — one permission, three
 * holders: the owner, IT (`admin`) and the copilot steward. Aggregate counts only; it names nobody.
 */
const COPILOT_HEALTH_PAIRS: readonly string[] = [
  "owner/copilot.health.read",
  "admin/copilot.health.read",
  "quality_manager/copilot.health.read",
  // COPILOT HALT E0.3 — the duty manager reaches the page where the halt buttons are.
  "duty_manager/copilot.health.read",
  // #581 (owner ruling 2026-10-15) — the MS flips the halt, so reaches the page where the buttons are.
  "medical_superintendent/copilot.health.read",
];

/** The README prose line authorising the copilot halt switch (plan E0.3). Quoted, not paraphrased. */
const COPILOT_HALT_README_PROSE =
  "`copilot.halt.clear_global` is held by `owner` alone.";

/**
 * COPILOT HALT — OWNER RULING 2026-10-15 (#581): the owner, the MS and the copilot steward halt and
 * clear read/act/draft, and only the owner clears global. `admin` and `duty_manager` hold none.
 */
const COPILOT_HALT_PAIRS: readonly string[] = [
  "owner/copilot.halt.set",
  "owner/copilot.halt.clear",
  "owner/copilot.halt.clear_global",
  "medical_superintendent/copilot.halt.set",
  "medical_superintendent/copilot.halt.clear",
  "quality_manager/copilot.halt.set",
  "quality_manager/copilot.halt.clear",
];

/** The README prose line authorising the IPD bed board (E1.1, decision 0072). Quoted, not paraphrased. */
const IPD_BEDS_README_PROSE =
  "`ipd.beds.overflow` is held by `duty_manager` alone — an overflow bed needs the duty manager.";

/**
 * IPD BEDS E1.1 (#718, decision 0072; built overnight 2026-10-12, awaiting owner review) — the admission desk
 * (front office) reserves and assigns, its supervisor also marks beds clean, the duty manager holds all four
 * (overflow alone), and the board is read by the MS, the owner and IT.
 */
const IPD_BEDS_PAIRS: readonly string[] = [
  "front_office/ipd.beds.view", "front_office/ipd.beds.manage",
  "front_office_supervisor/ipd.beds.view", "front_office_supervisor/ipd.beds.manage", "front_office_supervisor/ipd.beds.clean",
  "duty_manager/ipd.beds.view", "duty_manager/ipd.beds.manage", "duty_manager/ipd.beds.clean", "duty_manager/ipd.beds.overflow",
  "medical_superintendent/ipd.beds.view", "owner/ipd.beds.view", "admin/ipd.beds.view",
];

/** The README prose line authorising the IPD admission desk (E1.2, decision 0072). Quoted, not paraphrased. */
const IPD_ADMIT_README_PROSE =
  "`ipd.band.print` (front_office, front_office_supervisor, duty_manager) prints and reprints the wristband.";

/**
 * IPD ADMISSION E1.2 (#719, decision 0072; built overnight 2026-10-12, awaiting owner review) — the admission desk
 * (front office, its supervisor, the duty manager at night) holds the four; a doctor raises requests only (no money,
 * 0058); the TPA desk in billing keeps the authorisation record.
 */
const IPD_ADMIT_PAIRS: readonly string[] = [
  "front_office/ipd.admit.request", "front_office/ipd.admit", "front_office/ipd.payer.manage", "front_office/ipd.band.print",
  "front_office_supervisor/ipd.admit.request", "front_office_supervisor/ipd.admit", "front_office_supervisor/ipd.payer.manage",
  "front_office_supervisor/ipd.band.print",
  "duty_manager/ipd.admit.request", "duty_manager/ipd.admit", "duty_manager/ipd.payer.manage", "duty_manager/ipd.band.print",
  "doctor/ipd.admit.request", "billing_manager/ipd.payer.manage",
];

/** The README prose line authorising diet and kitchen (E4.4, decision 0072). Quoted, not paraphrased. */
const DIET_README_PROSE =
  "`diet.npo` (doctor, dietician) sets or lifts NPO —\na ward nurse may do that and nothing else once the nursing lane seeds her role;";

/**
 * DIET E4.4 (#736, decision 0072; built 2026-10-13, awaiting owner review) — two new roles (dietician, kitchen_staff);
 * the doctor orders and sets NPO, the ward nurse joins with the nursing lane, the ward attendant taps trays, the kitchen dispatches.
 */
const DIET_PAIRS: readonly string[] = [
  "doctor/diet.view", "doctor/diet.order", "doctor/diet.npo", "doctor/diet.clinical.view",
  "support_staff/diet.serve",
  "dietician/diet.view", "dietician/diet.order", "dietician/diet.npo", "dietician/diet.serve", "dietician/diet.kitchen",
  "dietician/diet.manage", "dietician/diet.clinical.view", "dietician/tasks.view",
  "kitchen_staff/diet.view", "kitchen_staff/diet.kitchen",
];

/** The README prose line authorising the canteen (CN-1, issue #977, decision 0088). Quoted, not paraphrased. */
const CANTEEN_README_PROSE =
  "`canteen.sell` (canteen_cashier, canteen_manager) opens a till, sells, closes the day, confirms a bed's UPI order and asks\nfinance for a family meal;";

/**
 * CN-1 CANTEEN (#977, decision 0088; built 2026-10-26, awaiting owner review) — two new roles (canteen_cashier,
 * canteen_manager); finance's money rules sit with the billing manager.
 */
const CANTEEN_PAIRS: readonly string[] = [
  "canteen_cashier/canteen.sell", "canteen_cashier/canteen.view",
  "canteen_manager/canteen.manage", "canteen_manager/canteen.sell", "canteen_manager/canteen.view",
  "billing_manager/canteen.finance", "billing_manager/canteen.view",
];

/** The README prose line authorising the emergency department's grants (ER lane 1, issue #808). Quoted, not paraphrased. */
const ER_README_PROSE =
  "`er.arrival.register` is held by `front_office`, `front_office_supervisor`, `duty_manager` and `er_nurse`;\n`er.board.view` by the same four and `doctor` and `medical_superintendent`.";

/** ER review (2026-10-15) — the README prose line authorising the wall screen's string. Quoted, not paraphrased. */
const ER_WALL_README_PROSE =
  "`er.board.wall` (the wall screen only: initials or the alias, no UHID, no complaint, no police mark) is held by the same six and the kiosk `display` role.";

/** ER lane 9 review (#894) — the README prose line authorising the waiting-area TV's string. Quoted, not paraphrased. */
const ER_WAITING_README_PROSE =
  "`er.board.waiting` (the waiting-area TV only: a token and a stage word, no name, no clinical text) is held by the new `waiting_display` role and nothing else.";

/**
 * ER lane 1 (#808, decision 0076; built 2026-10-15, awaiting owner review) — the ER desk (front office, its supervisor,
 * the duty manager at night, and the new casualty nurse role) and the tracking board (the same four, doctors, the MS).
 */
const ER_PAIRS: readonly string[] = [
  "front_office/er.board.view", "front_office/er.arrival.register",
  "front_office_supervisor/er.board.view", "front_office_supervisor/er.arrival.register",
  "duty_manager/er.board.view", "duty_manager/er.arrival.register",
  "er_nurse/er.board.view", "er_nurse/er.arrival.register",
  "doctor/er.board.view",
  "medical_superintendent/er.board.view",
  // ER review (2026-10-15, DECIDED) — the wall screen's own string: the six board readers and the kiosk `display` role.
  "front_office/er.board.wall", "front_office_supervisor/er.board.wall", "duty_manager/er.board.wall", "er_nurse/er.board.wall",
  "doctor/er.board.wall", "medical_superintendent/er.board.wall", "display/er.board.wall",
  // ER lane 2 (#809) — triage: the casualty nurse and doctors (ER_TRIAGE_README_PROSE).
  "er_nurse/er.triage",
  "doctor/er.triage",
  // ER lane 3 (#810) — care: doctors and the casualty nurse (ER_CARE_README_PROSE).
  "er_nurse/er.care",
  "doctor/er.care",
  // ER lane 9 review (#894, DECIDED) — the waiting-area TV's own string, its own seat and nothing else (ER_WAITING_README_PROSE).
  "waiting_display/er.board.waiting",
  // ER lane 4 (#811) — the MLC: doctors, the casualty nurse, the ER desk, its supervisor, the duty manager, the MS
  // (ER_MLC_README_PROSE).
  "doctor/er.mlc", "er_nurse/er.mlc", "front_office/er.mlc", "front_office_supervisor/er.mlc", "duty_manager/er.mlc",
  "medical_superintendent/er.mlc",
  // ER lane 5 (#812) — disposition: doctors, the casualty nurse, the ER desk, the duty manager (ER_DISPO_README_PROSE).
  "doctor/er.disposition", "er_nurse/er.disposition", "front_office/er.disposition", "duty_manager/er.disposition",
  "medical_superintendent/er.disposition",
  // ER lane 6 (#813) — the ER bill desk (ER_BILL_README_PROSE). Never a doctor or nurse (0058).
  "front_office/er.bill", "front_office_supervisor/er.bill", "cashier/er.bill", "billing_manager/er.bill", "duty_manager/er.bill",
  // ER lane 7 (#814) — codes (ER_CODES_README_PROSE).
  "doctor/er.codes", "er_nurse/er.codes", "ward_nurse/er.codes", "nursing_supervisor/er.codes", "front_office/er.codes",
  "front_office_supervisor/er.codes", "duty_manager/er.codes", "security_guard/er.codes", "medical_superintendent/er.codes",
  // ER lane 8 (#815) — mass casualty, Code Yellow (ER_MCI_README_PROSE).
  "doctor/er.mci", "er_nurse/er.mci", "front_office/er.mci", "front_office_supervisor/er.mci", "duty_manager/er.mci",
  "medical_superintendent/er.mci",
];

/** The README prose line authorising the ICU core (IC-1, issue #984, decision 0090). Quoted, not paraphrased. */
const ICU_README_PROSE =
  "`icu.view` is held by `doctor`, `ward_nurse`, `nursing_supervisor` and the new roles `intensivist` and `icu_incharge`; `icu.request` by `doctor` and `intensivist`; `icu.care` by `ward_nurse`, `nursing_supervisor`, `intensivist` and `icu_incharge`; `icu.decide` by `intensivist` alone; `icu.manage` by `icu_incharge` alone.";

/**
 * ICU IC-1 (#984, decision 0090; built 2026-10-27, awaiting owner review) — doctors raise ICU requests, nurses care at
 * the bed, and the two new roles: the intensivist decides and sets limits, the ICU in-charge runs the hall's gateway.
 */
const ICU_PAIRS: readonly string[] = [
  "doctor/icu.view", "doctor/icu.request",
  "ward_nurse/icu.view", "ward_nurse/icu.care",
  "nursing_supervisor/icu.view", "nursing_supervisor/icu.care",
  ...["icu.view", "icu.request", "icu.decide", "icu.care", "ipd.nursing.view", "ipd.vitals.record", "ipd.beds.view"].map((p) => `intensivist/${p}`),
  ...["icu.view", "icu.care", "icu.manage", "ipd.nursing.view", "ipd.vitals.record", "ipd.beds.view"].map((p) => `icu_incharge/${p}`),
];

/** The README prose line authorising mass casualty (ER lane 8, issue #815). Quoted, not paraphrased. */
const ER_MCI_README_PROSE =
  "`er.mci` is held by `doctor`, `er_nurse`, `front_office`, `front_office_supervisor`, `duty_manager` and `medical_superintendent`.";

/** The README prose line authorising codes (ER lane 7, issue #814). Quoted, not paraphrased. */
const ER_CODES_README_PROSE =
  "`er.codes` is held by `doctor`, `er_nurse`, `ward_nurse`, `nursing_supervisor`, `front_office`, `front_office_supervisor`, `duty_manager`, `security_guard` and `medical_superintendent`.";

/** The README prose line authorising the ER bill desk (ER lane 6, issue #813). Quoted, not paraphrased. */
const ER_BILL_README_PROSE =
  "`er.bill` is held by `front_office`, `front_office_supervisor`, `cashier`, `billing_manager` and `duty_manager`.";

/** The README prose line authorising ER disposition (ER lane 5, issue #812). Quoted, not paraphrased. */
const ER_DISPO_README_PROSE = "`er.disposition` is held by `doctor`, `er_nurse`, `front_office`, `duty_manager` and `medical_superintendent`.";

/** The README prose line authorising the MLC (ER lane 4, issue #811). Quoted, not paraphrased. */
const ER_MLC_README_PROSE =
  "`er.mlc` is held by `doctor`, `er_nurse`, `front_office`, `front_office_supervisor`, `duty_manager` and `medical_superintendent`.";

/** The README prose line authorising ER care (ER lane 3, issue #810). Quoted, not paraphrased. */
const ER_CARE_README_PROSE = "`er.care` is held by `doctor` and `er_nurse`.";

/** The README prose line authorising ER triage (ER lane 2, issue #809). Quoted, not paraphrased. */
const ER_TRIAGE_README_PROSE = "`er.triage` is held by `er_nurse` and `doctor`.";

/** The README prose line authorising attendant and visitor passes (E1.3, decision 0072). Quoted, not paraphrased. */
const PASSES_README_PROSE =
  "`passes.scan` (security_guard, duty_manager) scans a pass at a ward door;";

/**
 * PASSES E1.3 (#720, decision 0072; built overnight 2026-10-12, awaiting owner review) — the admission desk issues,
 * the new security_guard role scans, a doctor stops visitors, and the supervisor and MS manage (custody, pause all);
 * the duty manager holds all four at night.
 */
const PASSES_PAIRS: readonly string[] = [
  "front_office/passes.issue",
  "front_office_supervisor/passes.issue", "front_office_supervisor/passes.manage",
  "doctor/passes.pause",
  "medical_superintendent/passes.pause", "medical_superintendent/passes.manage",
  "duty_manager/passes.issue", "duty_manager/passes.scan", "duty_manager/passes.pause", "duty_manager/passes.manage",
  "security_guard/passes.scan",
];

/** The README prose line authorising the IPD running bill (E2.1, decision 0072). Quoted, not paraphrased. */
const IPD_CHARGES_README_PROSE =
  "`ipd.charges.reverse` is held by `billing_manager` alone — a wrong\ncharge is answered by a reversal line, never an edit.";

/**
 * IPD CHARGES E2.1 (#725, decision 0072; built overnight 2026-10-13, awaiting owner review) — the interim bill is read
 * by the admission desk, its supervisor, the duty manager, the cashier, the billing manager and the owner; NO doctor
 * role (decision 0058). A reversal line is the billing manager's alone.
 */
const IPD_CHARGES_PAIRS: readonly string[] = [
  "front_office/ipd.bill.view", "front_office_supervisor/ipd.bill.view", "duty_manager/ipd.bill.view", "cashier/ipd.bill.view",
  "billing_manager/ipd.bill.view", "billing_manager/ipd.charges.reverse", "owner/ipd.bill.view",
];

/** The README prose line authorising the IPD payer split's terms (E2.2, decision 0072). Quoted, not paraphrased. */
const IPD_PAYER_README_PROSE =
  "`ipd.payer.terms` is held by `billing_manager` alone —\nthe letter's money terms (room-rent cap, co-pay) and the non-payables list are the TPA desk's in billing";

/**
 * IPD PAYER E2.2 (#726, decision 0072; review 11, 2026-10-13, awaiting owner review) — the room-rent cap, the co-pay and
 * the non-payables list are the billing manager's; no doctor role (decision 0058).
 */
const IPD_PAYER_PAIRS: readonly string[] = ["billing_manager/ipd.payer.terms"];

/** The README prose line authorising the IPD transfer (E3.1, decision 0072). Quoted, not paraphrased. */
const IPD_TRANSFER_README_PROSE =
  "`ipd.transfer.start` and `ipd.transfer.accept` are\nheld by `duty_manager`, `ward_nurse` and `nursing_supervisor`";

/**
 * IPD TRANSFER E3.1 (#729, decision 0072; built overnight 2026-10-13, awaiting owner review) — no ward_nurse or
 * nursing_supervisor role exists yet (the ipd-nursing lane seeds them), so the duty manager starts and accepts; the
 * sender may never accept their own handover (`sender_cannot_accept`).
 */
const IPD_TRANSFER_PAIRS: readonly string[] = ["duty_manager/ipd.transfer.start", "duty_manager/ipd.transfer.accept"];

/** The README prose line authorising the IPD bill desk (E2.3, decision 0072). Quoted, not paraphrased. */
const IPD_BILLDESK_README_PROSE =
  "`ipd.billdesk.view` is held by `cashier`,\n`billing_manager`, `front_office_supervisor`, `duty_manager` and `owner`";

/** IPD BILL DESK E2.3 (#727, decision 0072, awaiting owner review) — the exceptions-only bill desk; no doctor role (0058). */
const IPD_BILLDESK_PAIRS: readonly string[] = [
  "cashier/ipd.billdesk.view", "billing_manager/ipd.billdesk.view", "front_office_supervisor/ipd.billdesk.view",
  "duty_manager/ipd.billdesk.view", "owner/ipd.billdesk.view",
];

/** The README prose line authorising the IPD discharge strings (E3.2, decision 0072). Quoted, not paraphrased. */
const IPD_DISCHARGE_README_PROSE =
  "`ipd.discharge.bill` is held by\nthe cashier and the billing manager alone";

/**
 * IPD DISCHARGE E3.2 (#730, decision 0072; built overnight 2026-10-13, awaiting owner review) — the discharge cascade's
 * people. The doctor declares fit, signs the summary and records a death or LAMA (no money, 0058); the departments
 * confirm their own charges; billing composes and settles the final bill; the desk and the duty manager issue and scan
 * the gate pass (no security role is seeded yet); the duty manager keeps the mortuary register.
 */
const IPD_DISCHARGE_PAIRS: readonly string[] = [
  ...["doctor", "front_office", "front_office_supervisor", "cashier", "billing_manager", "duty_manager", "pharmacy", "pharmacy_incharge",
    "lab_reception", "radiology_receptionist", "ot_incharge", "medical_superintendent"].map((r) => `${r}/ipd.discharge.view`),
  "doctor/ipd.discharge.declare", "doctor/ipd.discharge.exit", "duty_manager/ipd.discharge.exit",
  ...["cashier", "billing_manager", "duty_manager", "pharmacy", "pharmacy_incharge", "lab_reception", "radiology_receptionist", "ot_incharge"]
    .map((r) => `${r}/ipd.discharge.confirm`),
  "cashier/ipd.discharge.bill", "billing_manager/ipd.discharge.bill",
  ...["front_office", "front_office_supervisor", "cashier", "billing_manager", "duty_manager"].map((r) => `${r}/ipd.gate.pass`),
  ...["front_office", "front_office_supervisor", "duty_manager"].map((r) => `${r}/ipd.gate.scan`),
  "duty_manager/ipd.mortuary.manage",
];

/** The README prose line authorising the IPD family link (E3.3, decision 0072). Quoted, not paraphrased. */
const IPD_FAMILY_README_PROSE =
  "`ipd.family.issue` is held by\n`front_office`, `front_office_supervisor` and `duty_manager`";

/** IPD FAMILY E3.3 (#731, decision 0072, awaiting owner review) — the ward desk issues the link; the doctor sets the condition. */
const IPD_FAMILY_PAIRS: readonly string[] = [
  "front_office/ipd.family.issue", "front_office_supervisor/ipd.family.issue", "duty_manager/ipd.family.issue", "doctor/ipd.condition.set",
];

/** The README prose line authorising the IPD nursing grants (E4.1, decision 0072). Quoted, not paraphrased. */
const IPD_NURSING_README_PROSE =
  "`ipd.ews.respond` (acknowledge\nan early-warning alert) by `doctor`, `nursing_supervisor` and `nursing_superintendent`";

/**
 * IPD NURSING E4.1 (#733, decision 0072; built 2026-10-13, awaiting owner review) — the three ward nursing roles and the
 * doctor's and duty manager's nursing reads. No nursing role holds `ipd.condition.set` (the doctor's word).
 */
const NURSE_COMMON = [
  "ipd.nursing.view", "ipd.vitals.record", "ipd.assessment.record", "ipd.handover.shift", "ipd.beds.view", "ipd.beds.clean",
  "ipd.transfer.start", "ipd.transfer.accept", "ipd.discharge.view", "ipd.discharge.confirm", "maintenance.raise", "maintenance.confirm",
  "transport.request",
];
const IPD_NURSING_PAIRS: readonly string[] = [
  "doctor/ipd.nursing.view", "doctor/ipd.vitals.record", "doctor/ipd.ews.respond", "duty_manager/ipd.nursing.view",
  ...NURSE_COMMON.map((p) => `ward_nurse/${p}`),
  ...NURSE_COMMON.map((p) => `nursing_supervisor/${p}`), "nursing_supervisor/ipd.ews.respond", "nursing_supervisor/ipd.family.issue",
  ...["ipd.nursing.view", "ipd.ews.respond", "ipd.beds.view", "ipd.discharge.view", "ipd.family.issue"].map((p) => `nursing_superintendent/${p}`),
];

/** The README prose line authorising the ward's nurses (WM-1 #982, decision 0089). Quoted, not paraphrased. */
const WARD_NURSES_README_PROSE =
  "`ipd.nursing.assign` (publish the shift's\nbed-to-nurse assignment, reassign a bed, the ward cockpit) is held by `ward_incharge`, `nursing_supervisor` and\n`nursing_superintendent`";

/** WM-1 (#982, decision 0089) — the ward in-charge, the student nurse, and the supervisors' assign and float. Clinical, no money. */
const WARD_NURSES_PAIRS: readonly string[] = [
  "ward_incharge/ipd.nursing.view", "ward_incharge/ipd.nursing.assign", "ward_incharge/ipd.beds.view",
  "student_nurse/ipd.nursing.view", "student_nurse/ipd.vitals.record", "student_nurse/ipd.beds.view",
  "nursing_supervisor/ipd.nursing.assign", "nursing_supervisor/ipd.nursing.float",
  "nursing_superintendent/ipd.nursing.assign", "nursing_superintendent/ipd.nursing.float",
];

/** The README prose line authorising ward safety, stock and quality (WM-2 #983, decisions 0089 / 0091). Quoted, not paraphrased. */
const WARD_SAFETY_README_PROSE =
  "`ipd.restraint.order` (order a restraint and review it; the order lapses 24 hours after the doctor's last sign) is held by\n`doctor`";

/** WM-2 (#983, decisions 0089 / 0091) — restraint orders, ward stock on the bill, the quality read, the agency nurse. */
const WARD_SAFETY_PAIRS: readonly string[] = [
  "doctor/ipd.restraint.order",
  "ward_nurse/ipd.ward_stock.use", "nursing_supervisor/ipd.ward_stock.use",
  "ward_incharge/ipd.ward.quality", "nursing_supervisor/ipd.ward.quality", "nursing_superintendent/ipd.ward.quality",
  "agency_nurse/ipd.nursing.view",
  "nursing_superintendent/ipd.nursing.registration.verify", // #1009
];

/** The README prose line authorising IPD rounds (E4.2, decision 0072). Quoted, not paraphrased. */
const IPD_ROUNDS_README_PROSE =
  "`ipd.round.sign` and `ipd.order.place` are\nheld by `doctor`";

/** IPD ROUNDS E4.2 (#734, decision 0072, awaiting owner review) — the doctor's rounds and inpatient orders. Clinical, no money. */
const IPD_ROUNDS_PAIRS: readonly string[] = ["doctor/ipd.round.sign", "doctor/ipd.order.place"];

/** The README prose line authorising the IPD eMAR (E4.3, decision 0072). Quoted, not paraphrased. */
const IPD_EMAR_README_PROSE =
  "`ipd.emar.view` is held by `doctor`,\n`ward_nurse`, `nursing_supervisor`, `nursing_superintendent`, `pharmacy` and `pharmacy_incharge`";

/**
 * IPD eMAR E4.3 (#735, decision 0072, awaiting owner review) — verify, issue and the bedside. Clinical, no money. The ward
 * nurses also reprint a wristband (`ipd.band.print`) and log a dose given in error (`pharmacy.incidents.record`, a role
 * with no pharmacy-table column, like the doctor's).
 */
const IPD_EMAR_PAIRS: readonly string[] = [
  "doctor/ipd.emar.view", "nursing_superintendent/ipd.emar.view",
  ...["ward_nurse", "nursing_supervisor"].flatMap((r) => ["ipd.emar.view", "ipd.emar.give", "ipd.band.print", "pharmacy.incidents.record"].map((p) => `${r}/${p}`)),
  ...["pharmacy", "pharmacy_incharge"].flatMap((r) => ["ipd.emar.view", "ipd.emar.verify", "ipd.emar.issue"].map((p) => `${r}/${p}`)),
];

/**
 * INTEGRATION (ipd-stage, DECIDED — owed by diet's MAP §5 once ipd-nursing seeded the nursing roles): the ward nurse and the
 * nursing supervisor see the diet, mark NPO and serve; the nursing superintendent reads it.
 */
const DIET_NURSING_PAIRS: readonly string[] = [
  ...["ward_nurse", "nursing_supervisor"].flatMap((r) => ["diet.view", "diet.npo", "diet.serve", "diet.clinical.view"].map((p) => `${r}/${p}`)),
  "nursing_superintendent/diet.view", "nursing_superintendent/diet.clinical.view",
];

/** The README prose line authorising the 2026-09-20 approvals-spine ruling R1. Quoted, not paraphrased. */
const APPROVALS_SPINE_README_PROSE =
  "The approvals spine (owner ruling R1,\n2026-09-20)";

/**
 * THE APPROVALS SPINE, R1 — the owner may now answer an approval, not only define one. The role
 * held `approvals.types.manage` and neither `approvals.requests.read` nor `.decide`, which made
 * `ot_deposit_exception` — whose `approverRole` IS `owner` (modules/ot/approval-types.ts) — a type
 * only the owner could grant and the owner could not open. A kernel string granted to an
 * administrative role belongs to neither README table by construction, exactly as
 * `approvals.types.manage` has since Group A.
 */
const APPROVALS_SPINE_PAIRS: readonly string[] = [
  "materials_head/approvals.requests.decide",
  "materials_head/approvals.requests.read",
  "owner/approvals.requests.decide",
  "owner/approvals.requests.read",
];

/** The README prose line authorising the 2026-09-28 break-glass ruling. Quoted, not paraphrased. */
const BREAK_GLASS_README_PROSE =
  "Owner ruling of 2026-09-28 gives `auth.break_glass.use` to the `medical_superintendent` role and to\nno other role in the model.";

/**
 * OWNER RULING 2026-09-28 — the Medical Superintendent holds the break-glass key, and ONLY the MS.
 * Group C left `auth.break_glass.use` out because it opened nothing; PR #373's sealed-record merge
 * step gave it one door, and the owner ruled who holds it. No clinical or ER role is added: the
 * "ER opens any record" question stays open, and the dedicated test below pins that.
 */
const BREAK_GLASS_PAIRS: readonly string[] = ["medical_superintendent/auth.break_glass.use"];

/** The README prose line authorising the 2026-09-30 front-desk dues ruling. Quoted, not paraphrased. */
const FRONT_DESK_DUES_README_PROSE =
  "Owner ruling of 2026-09-30 gives `billing.dues.patient.read` to the `front_office` and\n`front_office_supervisor` roles and to no other role in the model.";

/**
 * OWNER RULING 2026-09-30 (money) — the front desk reads ONE patient's dues on the profile, through a
 * narrow string, and never `billing.invoice.read`. Neither README table carries it: it guards no
 * route of its own (the dues route admits it beside `billing.invoice.read`).
 */
const FRONT_DESK_DUES_PAIRS: readonly string[] = [
  "front_office/billing.dues.patient.read",
  "front_office_supervisor/billing.dues.patient.read",
];

/** All TWENTY non-table sets. A model row outside this union fails V3's last leg. */
/** The README prose line that authorises the 2026-09-02 owner ruling (Plan 17c §7). Quoted, not paraphrased. */
const LAB_RELEASE_REQUEST_README_PROSE =
  "the counter may raise the release request for a held report";

/**
 * The ONE pair the owner added on 2026-09-02 (Plan 17c §7, decision 1): `lab_reception` may
 * CREATE a `lab_release_unpaid` approval request. DD6 keeps the decision with `billing_manager`
 * (approve/reject); until this grant no human role could raise the request at all, and the report
 * centre's button was a 403 for everyone (17c close review pass 1, F2a). A kernel string held by a
 * lab role belongs to neither README table by construction.
 */
const LAB_RELEASE_REQUEST_PAIRS: readonly string[] = [
  "lab_reception/approvals.requests.create",
];

/**
 * ═══ FD-30 — OWNER RULING 2026-09-12: DRAFT THEN CONFIRM, DOCTOR TAPS TO ISSUE ═══
 *
 * *"Sometimes doctors have so tight schedule that they fail to enter his observation on the
 * operating system. They just write manually by pen on the prescription slip. So we must give
 * access to a staff who could enter details on behalf of doctor."*
 *
 * The ruling that came back when the alternatives were put to the owner: the scribe composes a
 * DRAFT and the treating doctor issues it. Chosen because it needs no guard weakened —
 * `requireTreatingDoctor` still refuses every actor without an `opd_doctors` profile for THIS
 * encounter, and every safety gate (allergy, severe interaction, duplicate salt) still evaluates at
 * issue time against the prescriber who tapped.
 *
 * FIFTEEN PAIRS, AND THE LAST ONE IS THE INTERESTING ONE. Fourteen are `opd_scribe`'s whole column.
 * The fifteenth gives the DOCTOR the scribe's key, because `RequirePermission` takes exactly one
 * string: the read and discard routes are needed by both seats, they are gated on
 * `opd.prescription.draft`, and the alternative — gating them on `opd.consult` — would have shut
 * out the person who typed the slip. It widens the doctor by nothing: `opd.consult` is the entire
 * prescribing surface and drafting is strictly less than issuing.
 *
 * Non-table by construction: `opd_scribe` has no column in the OPD README table (it is a new
 * station, not a re-cut of the six the table draws), and the doctor's new cell would be a row for a
 * permission no other OPD role in that table holds.
 */
const SCRIBE_PAIRS: readonly string[] = [
  "doctor/opd.prescription.draft",
  "opd_scribe/lab.catalogue.read",
  "opd_scribe/lab.desk.operate",
  "opd_scribe/lab.orders.place",
  "opd_scribe/opd.masters.read",
  "opd_scribe/opd.paper.reprint",
  "opd_scribe/opd.prescription.draft",
  "opd_scribe/opd.prescription.transcribe",
  "opd_scribe/opd.queue.read",
  "opd_scribe/opd.visits.read",
  "opd_scribe/orders.place",
  "opd_scribe/orders.read",
  "opd_scribe/patients.read",
  "opd_scribe/patients.update",
  "opd_scribe/radiology.definitions.read",
  "opd_scribe/radiology.orders.place",
];

const NON_TABLE_PAIRS: readonly string[] = [
  ...RULING_7_PAIRS, ...WORKFLOW_RULING_PAIRS, ...PLAN_09_PAIRS, ...GROUP_C_PAIRS, ...GROUP_A_PAIRS,
  ...MERGE_LANE_PAIRS, ...GROUP_B_PAIRS, ...FORMULARY_PAIRS, ...RESOURCES_PAIRS, ...OT_PAIRS,
  ...STAFF_REPORT_PAIRS, ...DOCTOR_TARIFF_PAIRS, ...STAFF_AUDITOR_PAIRS, ...COUNTER_COVER_PAIRS,
  ...CASHIER_SEAT_PAIRS, ...PAPER_REPRINT_PAIRS,
  ...PRIVACY_WRITE_PAIRS, ...LAB_PAIRS, ...RADIOLOGY_PAIRS, ...RC2_ENROL_PAIRS, ...PHARMACY_PAIRS, ...PHARMACY_CREDIT_PAIRS, ...PHARMACY_REFUND_PAIRS, ...H1_SEALED_PAIRS, ...RETAIL_PAIRS, ...LAB_RELEASE_REQUEST_PAIRS,
  ...SCRIBE_PAIRS,
  ...PAPER_CONSULT_PAIRS,
  ...HISTORY_HORIZON_PAIRS,
  ...OPD_DAY_REPORT_PAIRS,
  ...NICKNAME_UNDO_PAIRS,
  ...ROSTER_PAIRS,
  ...ROSTER_BOARD_PAIRS,
  ...ROSTER_FLAGS_PAIRS,
  ...ATTENDANCE_PAIRS,
  ...ATTENDANCE_REGISTER_PAIRS,
  ...HR_STAFF_PAIRS,
  ...HR_CASES_PAIRS,
  ...HR_OCCHEALTH_PAIRS,
  ...STORES_PAIRS,
  ...STORES_TICKETS_PAIRS,
  ...STORES_CUSTODY_PAIRS,
  ...STORES_GATEPASS_PAIRS,
  ...STORES_TOWER_PAIRS,
  ...STORES_ASSETS_PAIRS,
  ...STORES_CONDEMN_PAIRS,
  ...STORES_BUYING_PAIRS,
  ...STORES_AWARD_PAIRS,
  ...STORES_PAYING_PAIRS,
  ...STORES_TAX_PAIRS,
  ...STORES_PLANNER_PAIRS,
  ...TASKS_PAIRS,
  ...BMW_PAIRS,
  ...LINEN_PAIRS,
  ...LD1_LINEN_PAIRS,
  ...LD2_LINEN_PAIRS,
  ...HOUSEKEEPING_PAIRS,
  ...MAINTENANCE_PAIRS,
  ...TRANSPORT_PAIRS,
  ...DIET_PAIRS,
  ...CANTEEN_PAIRS,
  ...ER_PAIRS,
  ...ICU_PAIRS,
  ...CAMPS_PAIRS,
  ...COPILOT_HEALTH_PAIRS,
  ...COPILOT_HALT_PAIRS,
  ...LAB_METRICS_PAIRS,
  ...HOSPITAL_NUMBERS_PAIRS,
  ...PHARMACY_DISPLAY_PAIRS,
  ...IPD_BEDS_PAIRS,
  ...IPD_ADMIT_PAIRS,
  ...PASSES_PAIRS,
  ...IPD_CHARGES_PAIRS,
  ...IPD_PAYER_PAIRS,
  ...IPD_TRANSFER_PAIRS,
  ...IPD_BILLDESK_PAIRS,
  ...IPD_DISCHARGE_PAIRS,
  ...IPD_FAMILY_PAIRS,
  ...IPD_NURSING_PAIRS,
  ...WARD_NURSES_PAIRS,
  ...WARD_SAFETY_PAIRS,
  ...IPD_ROUNDS_PAIRS,
  ...IPD_EMAR_PAIRS,
  ...DIET_NURSING_PAIRS,
  ...APPROVALS_SPINE_PAIRS,
  ...PHARMACY_REPORTS_PAIRS,
  ...PHARMACY_TALLY_PAIRS,
  ...PHARMACY_EXCEPTIONS_PAIRS,
  ...CONTROLLED_PAIRS,
  ...PATIENT_MESSAGES_PAIRS,
  ...ADR_PAIRS,
  ...INCIDENTS_PAIRS,
  ...COLDCHAIN_PAIRS,
  ...CATALOGUE_PAIRS,
  ...STEWARD_PAIRS,
  ...DISCOUNT_PAIRS,
  ...TRAYS_PAIRS,
  ...BREAK_GLASS_PAIRS,
  ...FRONT_DESK_DUES_PAIRS,
];

type GrantTable = {
  roles: string[];
  /** permission -> the roles ticked for it */
  cells: Map<string, string[]>;
  /** how many markdown ROWS the table had, before the shorthand cell was expanded */
  rowCount: number;
};

const PERMISSION_RE = /^`([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+)`$/;
const SHORTHAND_RE = /^`([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+)`\s*\/\s*`(\.[a-z][a-z0-9_]*)`$/;
const SEPARATOR_RE = /^\|(?:\s*:?-{2,}:?\s*\|)+$/;

/** `| a | b |` -> `["a", "b"]`. Throws on a line that is not a table row. */
function splitRow(line: string, label: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) {
    throw new Error(`${label}: "${trimmed}" is not a markdown table row — this parser is stale`);
  }
  return trimmed.slice(1, -1).split("|").map((cell) => cell.trim());
}

/**
 * The permission(s) a first cell names. Expands the `\`a.b.c\` / \`.d\`` shorthand into two
 * permissions and THROWS on anything else — never returns `[]`, which is the shape that would let
 * a row be silently dropped.
 */
function expandPermissionCell(cell: string, label: string): string[] {
  const single = PERMISSION_RE.exec(cell);
  if (single?.[1] !== undefined) return [single[1]];
  const shorthand = SHORTHAND_RE.exec(cell);
  if (shorthand?.[1] !== undefined && shorthand[2] !== undefined) {
    const full = shorthand[1];
    const base = full.slice(0, full.lastIndexOf("."));
    return [full, `${base}${shorthand[2]}`];
  }
  throw new Error(
    `${label}: permission cell ${JSON.stringify(cell)} is neither a backticked dotted permission ` +
      `nor the \`a.b.c\` / \`.d\` shorthand — this parser is stale, and skipping the row is how a ` +
      `parity test passes vacuously`,
  );
}

/**
 * Every `| Permission | <role> | … |` table in a markdown document. Throws on any shape it does
 * not recognise and on a document that carries none.
 */
function permissionTables(source: string, label: string): GrantTable[] {
  const lines = source.split("\n");
  const tables: GrantTable[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (!/^\|\s*Permission\s*\|/.test(line.trim())) continue;
    const header = splitRow(line, label);
    const roleColumns = header.slice(1);
    if (roleColumns.length === 0) {
      throw new Error(`${label}: a Permission table declares no role columns — this parser is stale`);
    }
    const separator = lines[i + 1] ?? "";
    if (!SEPARATOR_RE.test(separator.trim())) {
      throw new Error(
        `${label}: the row after a Permission header is ${JSON.stringify(separator)} rather than a ` +
          `markdown separator — this parser is stale`,
      );
    }
    if (splitRow(separator, label).length !== header.length) {
      throw new Error(`${label}: separator column count disagrees with the header — this parser is stale`);
    }
    const cells = new Map<string, string[]>();
    let rowCount = 0;
    let j = i + 2;
    for (; j < lines.length; j += 1) {
      const row = (lines[j] ?? "").trim();
      if (!row.startsWith("|")) break;
      const columns = splitRow(row, label);
      if (columns.length !== header.length) {
        throw new Error(
          `${label}: row ${JSON.stringify(row)} has ${columns.length} columns against the header's ` +
            `${header.length} — this parser is stale`,
        );
      }
      rowCount += 1;
      const permissions = expandPermissionCell(columns[0] ?? "", label);
      const ticked: string[] = [];
      for (let c = 1; c < columns.length; c += 1) {
        const value = columns[c] ?? "";
        if (value === "") continue;
        if (value !== "✓") {
          throw new Error(
            `${label}: cell ${JSON.stringify(value)} in row ${JSON.stringify(columns[0] ?? "")} is ` +
              `neither a tick nor blank — this parser is stale`,
          );
        }
        const role = roleColumns[c - 1];
        if (role === undefined) throw new Error(`${label}: no role column at index ${c}`);
        ticked.push(role);
      }
      for (const permission of permissions) {
        cells.set(permission, [...(cells.get(permission) ?? []), ...ticked]);
      }
    }
    if (rowCount === 0) {
      throw new Error(`${label}: a Permission table has no rows — this parser is stale`);
    }
    tables.push({ roles: roleColumns, cells, rowCount });
    i = j - 1;
  }
  if (tables.length === 0) {
    throw new Error(`${label}: no \`| Permission | … |\` table found at all — this parser is stale`);
  }
  return tables;
}

/** `role/permission` for every ticked cell of a table, sorted. */
function tablePairs(table: GrantTable): string[] {
  const pairs: string[] = [];
  for (const [permission, roleList] of table.cells) {
    for (const role of roleList) pairs.push(`${role}/${permission}`);
  }
  return pairs.sort();
}

/** `role/permission` for every grant in the seed's model, sorted. */
function modelPairs(): string[] {
  return ROLE_MODEL.flatMap((r) => r.permissions.map((p) => `${r.roleKey}/${p}`)).sort();
}

function installedRegistry(): ModuleRegistry {
  const registry = new ModuleRegistry();
  for (const manifest of ALL_MANIFESTS) registry.install(manifest);
  return registry;
}

const readme = readFileSync(README, "utf8");
const tables = permissionTables(readme, "README.md");
const opdTable = tables.find((t) => t.roles[0] === "front_office");
const billingTable = tables.find((t) => t.roles[0] === "cashier");
/**
 * PLAN 14 T2 / DD11 — THE THIRD TABLE, and the first new one since Plan 11d wrote this parser.
 *
 * `formulary.*` (three strings, two holders) and `resources.*` (one string, one holder) both
 * declined a table and became NON-TABLE PAIRS instead, each with a quoted README prose line — the
 * reasoning being that a table with more explanation than cells is worse than a sentence. Materials
 * is the other side of that line: **eleven strings across three roles is twenty ticks**, and the
 * SHAPE of the grants is the decision (who may sign a QC verdict, who may not register a vendor).
 * A grid shows that at a glance and a paragraph does not, which is why DD11 rules the table IN and
 * why `NON_TABLE_PAIRS` does not grow by twenty.
 */
const materialsTable = tables.find((t) => t.roles[0] === "materials_head");
/**
 * PLAN 15 T2 / DD14 — THE FOURTH TABLE, and it clears the materials bar by a wide margin: twelve
 * strings across SIX roles is thirty ticks, and the SHAPE is the whole decision — who may override a
 * gate, who may discharge, what the in-charge is deliberately denied. A paragraph cannot show a
 * shape. The three grants that fall outside it are `OT_PAIRS`.
 */
const otTable = tables.find((t) => t.roles[0] === "ot_incharge");
/**
 * PLAN 17 T2 / DD16 — THE FIFTH TABLE, and it clears the materials bar the way the OT's did:
 * **fifteen strings across FOUR roles is twenty-six ticks**, and the SHAPE is the whole decision —
 * who may verify, who may only enter, who touches no result at all, and which counter role is
 * deliberately denied every `lab.results.*` string. A paragraph cannot show a shape. The
 * thirty-four grants that fall outside it are `LAB_PAIRS`.
 */
const labTable = tables.find((t) => t.roles[0] === "pathologist");
/**
 * PLAN 18a T2 — **THE SIXTH TABLE**, and it clears the bar the lab's did: twenty strings across FOUR
 * roles is twenty-nine ticks, and the SHAPE is the whole decision. Three separations are visible as
 * EMPTY CELLS and could not be stated in a paragraph without a reader taking them on trust — the
 * `radiographer` column blank at `reports.sign`, the `radiology_receptionist` column blank at
 * `gates.satisfy`, and the `pcpndt_incharge` column blank at `form_f.write` while ticked at
 * `form_f.verify`. The thirteen grants that fall outside it are `RADIOLOGY_PAIRS`.
 */
const radiologyTable = tables.find((t) => t.roles[0] === "radiologist");
/**
 * PLAN 16c T1 — **THE SEVENTH TABLE**, and it is SMALL on purpose: four strings across two roles is
 * six ticks, and the whole decision is the two EMPTY CELLS in the `pharmacy_assistant` column —
 * `.scheduled` (the Pharmacy Act) and `.sale_items.manage` (the price). Two empty cells a paragraph
 * would have to ask the reader to take on trust. The ten grants outside it are `PHARMACY_PAIRS`.
 */
const pharmacyTable = tables.find((t) => t.roles[0] === "pharmacy");
if (
  opdTable === undefined || billingTable === undefined || materialsTable === undefined
  || otTable === undefined || labTable === undefined || radiologyTable === undefined
  || pharmacyTable === undefined
) {
  throw new Error(
    "README.md: could not identify all four permission tables by their first role column " +
      `(found: ${tables.map((t) => t.roles.join("+")).join(" | ")}) — this parser is stale`,
  );
}

describe("seed:roles — the census pins, stated before anything is compared (§2.49)", () => {
  it("ALL_MANIFESTS declares one hundred and thirty-four permissions, by module", () => {
    const byKey = new Map(ALL_MANIFESTS.map((m) => [m.key, m.permissions.length]));
    expect(Object.fromEntries(byKey)).toEqual({
      auth: 7, // 11e's six + `auth.elevation.review` (the elevation-review queue)
      workflow: 8,
      approvals: 4,
      patients: 7, // PLAN 22c-A T1 — 5 -> 7: the privacy write split (DD7), both held by nobody
      tariff: 5,
      // RC-1 T2 / D5 — 14 -> 15 with `opd.counter.flow.manage`: the supervisor's lock pill,
      // deliberately narrower than `opd.config.manage` (which stays opd_admin's alone).
      // VD-1 T4 — 15 -> 16 with `opd.vitals.history.read`: the vitals bay's one-row pre-stage
      // read. Narrower than `opd.consult` (the whole consultation surface) and narrower than
      // `patientVitalsHistory` (every reading across the merge chain) — the bay needs the LAST
      // one, to stage the file and to carry a height forward greyed and locked.
      // FD-30 / owner ruling 2026-09-12 — 17 -> 18 with `opd.prescription.draft`: the OPD-door
      // scribe transcribes the paper slip and NEVER issues. `requireTreatingDoctor` is untouched;
      // the treating doctor's own tap is still the only road from a draft to a prescription.
      opd: 23, // CONSULTED ON PAPER (owner 2026-10-06): +`opd.consult.paper`; FD-31: +`opd.prescription.transcribe` (the desk's Mode B key); OPD day report: +`opd.reports.read`
      camps: 7, // stage-all MEDICAL CAMPS part 2 (#1156) +1; MEDICAL CAMPS (#1156, decision 0103): manage, read, register, consult, pass.issue, calls.work
      billing: 15, // FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1, billing.dues.patient.read
      alerts: 0,
      ops: 3,
      // PLAN 09 T1. BOTH modules declare their whole phase's permissions HERE, ahead of the routes
      // that guard on them, because `seed-roles.ts` and this file are named in T1's Files list and
      // in no later task's (§6.0 S9): a permission declared by T5 would fail this build for a task
      // that is not allowed to fix it.
      membership: 8, // RC-2 T4 added `membership.instrument.enrol` (D5's enrol/apply split)
      partners: 7,
      // PLAN 16a T2 / DD10. Declared here ahead of the routes that guard on them, for exactly the
      // reason the paragraph above gives: `seed-roles.ts` and this file are named in T2's Files
      // list and in no later task's, so a string first declared by T7 or T8 would fail this build
      // for a task that is not allowed to fix it.
      formulary: 5, // #618 / decision 0053: +1, formulary.crk.sign; owner 2026-10-02: +1, formulary.monograph.review
      // PLAN 13 T2 / DD14. ONE string, and the only one this phase can declare: `resources.read`
      // guards T5's three read routes. There is deliberately no `resources.manage` — registry
      // master writes keep going through OPD's `opd.masters.manage` routes, which delegate into the
      // registry from T6 (DD9), and a `manage` string declared here would be a permission held by
      // somebody and reaching nothing.
      resources: 1,
      // PLAN 17 T2 / DD16. FIFTEEN strings, all declared here ahead of the routes that guard on
      // them, for the reason the `membership`/`partners` paragraph above gives: `seed-roles.ts`,
      // this file and `README.md` are named in T2's Files list and in NO later task's, so a string
      // first declared by T7 or T8 would fail this build for a task that is not allowed to fix it.
      lab: 20, // LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; 17-E T6: +1, lab.instruments.operate // 17-E T1: 15 -> 16 (lab.instruments.manage); T2: -> 17 (lab.instruments.read); T3: -> 18 (lab.results.interface)
      // PLAN 14 T2 / DD11. ELEVEN strings, all declared here ahead of the routes that guard on
      // them, for the reason the `membership`/`partners` paragraph above gives: `seed-roles.ts`,
      // this file and `README.md` are named in T2's Files list and in NO later task's, so a string
      // first declared by T6 or T8 would fail this build for a task that is not allowed to fix it.
      //
      // The split across the eleven is the phase's one RBAC decision (DD11): `materials_head` holds
      // all of them, `storekeeper` holds six, and `pharmacy` gains the three that make a QC verdict
      // informed. `grn.capture` and `grn.qc` are DELIBERATELY two strings for what is one desk
      // today — DD8's two-stage gate — so that the day a PO-approver/receiver SoD pair is ruled
      // (14b, and O1), it is a `sod_pairs` row rather than a refactor.
      materials: 22, // PHARMACY P6 item merge: +1, materials.items.merge; parity P4: +3, materials.returns.manage / .approve, materials.writeoffs.manage; parity P3: +4, materials.bills.manage / .accept_difference, materials.payments.prepare / .record; parity P2: +1, materials.po.raise; 14c first slice: +2, materials.counts.manage and .perform
      // PLAN 15 T2 / DD14 — fourteen, declared on the manifest ahead of every route that guards on
      // them (T8 mounts the routes). The count is the module's whole authority surface: four about
      // the case (`read/book/cancel` + `list.manage`), three about the gates
      // (`satisfy/override` + `definitions.read`), one about definition governance
      // (`definitions.manage`), four about the theatre floor
      // (`cockpit.operate`, `implants.scan`, `counts.record`, `recovery.operate`), one about
      // leaving (`discharge`) and one about the money (`bill.compose`).
      ot: 14,
      // PLAN 07c T9 / DD14 — TWO strings, and the split between them IS the design decision.
      // `staff.reports.read` buys a named person's FIGURES (counts, money, timings) and is granted
      // to `front_office_supervisor` and `medical_superintendent`; `staff.reports.drill` buys the
      // PATIENT ROWS behind those figures and is held by nobody, on the `patients.confidential.read`
      // argument — the mechanism is built and audited, and who holds it is an owner/DPO ruling.
      desk: 8, // COPILOT HALT E0.3 (2026-10-11), read off the failing run: +3, copilot.halt.set, .clear, .clear_global; COPILOT LEDGER E0.1: +1, copilot.health.read
      // PLAN 17 PHASE 0 T5 — FOUR strings, and every one of them is in `NOT_YET_MODELLED`.
      // `orders.place` is the kernel half of a TWO-permission gate (the kind declares the other
      // half, e.g. `lab.orders.place`), `orders.read` guards the cross-kind readers,
      // `orders.cancel` is enforced by the claiming module's route rather than by the kernel, and
      // `orders.read.restricted` is DD11's separate grant for HIV/NACO, exposure-protocol and
      // PCPNDT-class items. Declared here ahead of every route for the `membership`/`materials`
      // reason above: `seed-roles.ts` and this file are named in T5's Files list and in no later
      // task's.
      orders: 4,
      /**
       * PLAN 18a T2 — the statutory register's five and radiology's fifteen, declared at T2 ahead
       * of every route that guards on them. `pcpndt` is its own module (DD1) so that 15b and 62 can
       * install the register WITHOUT radiology: one gap-free Form F serial series per machine per
       * year, whichever department held the probe.
       */
      pcpndt: 5,
      /**
       * PLAN 18c T1 — the AERB registers' three, and `aerb` is its own module for the reason
       * `pcpndt` is (D1): the cath lab (63) and radiation oncology (64) file an equipment licence
       * and write a dose row without installing a department. One register for one inspector.
       */
      aerb: 4, // 18-S RS11: +`aerb.incidents.read`
      pharmacy: 33, // stage-all #1069 +1 pharmacy.items.approve, #1068 +1 pharmacy.display.read; SPEC #1070: +1, pharmacy.bills.correct; #1065 (ruling 0097), read off the failing run: +1, pharmacy.exceptions.view; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +1, pharmacy.metrics.read; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; STAGE D4: +2, pharmacy.trays.check and .manage; STAGE D5: +1, pharmacy.antimicrobial.approve; STAGE D3: +2, pharmacy.coldchain.record and .manage; STAGE D2: +2, pharmacy.incidents.record and .review; STAGE D1: +2, pharmacy.adr.record and .manage; PHARMACY P6 (patient messages): +2, pharmacy.messages.consent and .manage; PHARMACY P6: +3, pharmacy.ndps.custody, .witness and pharmacy.licences.manage; parity P5 (Tally): +1, pharmacy.tally.export; parity P5: +2, pharmacy.reports.read and .margin; P20: +1, pharmacy.downtime.enter; P19: +2, pharmacy.retail.*; PLAN 16c T1; P2: +1, pharmacy.pharmacists.manage; P9: +1, pharmacy.register.read; P17: +1, read_sealed
      roster: 3, // PHASE R (R1) — manage, publish, read; the seam ships inert (no menu, no route)
      tasks: 3, // E0.1 TASK ENGINE (issue #713) — tasks.view, tasks.work, tasks.supervise
      bmw: 3, // E1.7 BIO-MEDICAL WASTE (issue #724) — bmw.view, bmw.handle, bmw.manage
      linen: 11, // LD-2 (#979): +4, vendor, uniform, recovery.approve, bill.approve; E2.4 LINEN (issue #728) — linen.view, linen.handle, linen.manage; LD-1 (#978): +4, plant, qc, cssd_receive, hold.release
      maintenance: 5, // E1.5 MAINTENANCE (issue #722) — maintenance.view, .raise, .work, .confirm, .manage
      housekeeping: 5, // E1.4 HOUSEKEEPING (issue #721) — housekeeping.view, housekeeping.verify_terminal; HK-1 (#973): +3, setup.manage, rota.manage, confirm
      transport: 3, // E1.6 TRANSPORT (issue #723) — transport.request, transport.work, transport.manage
      diet: 7, // DIET E4.4 (issue #736) — diet.view, .order, .npo, .serve, .kitchen, .manage, .clinical.view
      canteen: 4, // CN-1 CANTEEN (issue #977) — canteen.sell, .manage, .finance, .view
      emergency: 11, // ER lane 1 (#808) — er.board.view, er.arrival.register; ER review (2026-10-15): er.board.wall
      attendance: 1, // STAFF ATTENDANCE (owner 2026-10-09) — attendance.all.read; a team and oneself are computed, not granted
      passes: 4, // PASSES E1.3 (2026-10-12): passes.issue, .scan, .pause, .manage
      ipd: 41, // #1009: +1, ipd.nursing.registration.verify; WM-2 (#983): +3, ipd.restraint.order, ipd.ward_stock.use, ipd.ward.quality; WM-1 (#982): +2, ipd.nursing.assign and .float; IPD ADMISSION E1.2 (2026-10-12): +4, ipd.admit.request, .admit, ipd.payer.manage, ipd.band.print; IPD BEDS E1.1 (2026-10-12), read off the failing run: ipd.beds.view, .manage, .clean, .overflow
      ordering: 0, // DECISION 0067 — no permission of its own: rides tariff.read, tariff.services.manage and orders.place
      icu: 5, // ICU IC-1 (#984) — icu.view, .request, .decide, .care, .manage
      "doctor-desk": 0, // DD-0 #626 — no permission of its own; rides opd.consult
      hr: 6, // HR-7 (#1185): +1, hr.occhealth.manage; HR-6 (#1184): +3, hr.grievance.manage, hr.posh.manage, hr.discipline.manage; HR-0 (#1178) — hr.staff.read, hr.staff.manage
      stores: 24, // STORES S7 (#1117): +1, stores.planner.manage; STORES S6b (#1116): +1, stores.tax.manage; STORES S6a (#1116): +2, stores.ses.confirm and stores.holds.release; STORES S5b (#1115): +1, stores.award.sign; STORES S5a (#1115): +4, stores.purchase.request, .buying.manage, .budget.manage, .grn.qc; STORES S4b (#1114): +1, stores.assets.condemn; STORES S4a (#1114): +3, stores.assets.manage, .read and .export; STORES S3 (#1113): +2, stores.tower.read, stores.spend.read; STORES S2c (#1119): +2, stores.gatepass.raise, stores.gatepass.scan; STORES S2b (#1112): +1, stores.carry; STORES S2a (#1112): +3, stores.indents.approve, stores.nightstore.issue, stores.audit.read; STORES S1 (#1111, decision 0099) — stores.masters.manage, stores.shelf.read, stores.shelf.work
      radiology: 22, // HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +1, radiology.metrics.read; 18-S RS12 — `radiology.pacs.interface`, `radiology.pacs.reconcile`; 18-S RS5 — `radiology.contrast.record`; 18-S RS4 — `radiology.devices.manage`; 18-S RS3 — `radiology.display.read`; PLAN 18b T1 — `radiology.mwl.read`
    });
    // VD-1 T4 — +1 with `opd.vitals.history.read` (vitals_desk + doctor).
    expect(installedRegistry().allPermissions()).toHaveLength(368); // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +6; stage-all #1070 #1069 #1068, read off the failing run: +3; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +11; stage-all CN-1 (#977) +4; stage-all ICU IC-1 (#984) +5; stage-all WM-1/WM-2 (#982 #983) +6; stage-all (main + IPD/ER train): 250 + 76 // #1065 (ruling 0097), read off the failing run: +1, pharmacy.exceptions.view; STORES S7 (#1117): +1; STORES S6b (#1116): +1; STORES S6a (#1116): +2; STORES S5b (#1115): +1; STORES S5a (#1115): +4; STORES S4b (#1114): +1, stores.assets.condemn; STORES S4a (#1114): +3; STORES S3 (#1113): +2, the tower and spend strings; STORES S2c (#1119): +2, the two gate pass strings; STORES S2b (#1112): +1, stores.carry; STORES S2a (#1112): +3, the three ticket strings; STORES S1 (#1111): +3, stores.masters.manage, stores.shelf.read, stores.shelf.work; CRK SIGN (#618, decision 0053), read off the failing run: +1, formulary.crk.sign; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, radiology.metrics.read and pharmacy.metrics.read; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +3, the three copilot.halt.*; COPILOT LEDGER E0.1 (decision 0064): +1, copilot.health.read; STAFF ATTENDANCE (owner 2026-10-09): +1, attendance.all.read; CONSULTED ON PAPER (owner 2026-10-06): +1, opd.consult.paper; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; MONOGRAPH REVIEW (owner 2026-10-02): +1; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1, billing.dues.patient.read;  MERGE D4+RS12 2026-09-29, read off the failing run: STAGE D4: +2, pharmacy.trays.check and .manage (+8 pairs); MERGE RS12+RS5 2026-09-29: 18-S RS12: +2, radiology.pacs.interface and .reconcile; MERGE RS5+RS11; 18-S RS11: +1, aerb.incidents.read; 18-S RS5: +1, radiology.contrast.record; 18-S RS4: +1, radiology.devices.manage; 18-S RS3: +1, radiology.display.read; STAGE D5: +1, pharmacy.antimicrobial.approve; STAGE D3: +2, pharmacy.coldchain.record and .manage; STAGE D2: +2, pharmacy.incidents.record and .review; STAGE D1: +2, pharmacy.adr.record and .manage; PHARMACY P6 (patient messages): +2 on top of item merge;  PHARMACY P6 item merge: +1, materials.items.merge; PHARMACY P6: +3, pharmacy.ndps.custody, .witness, pharmacy.licences.manage; pharmacy parity P5 (Tally): +1, pharmacy.tally.export; pharmacy parity P5: +2, pharmacy.reports.read and .margin; pharmacy parity P4: +3, returns.manage, returns.approve, writeoffs.manage; pharmacy parity P3: +4, the bills' two and the payments' two; pharmacy parity P2: +1, materials.po.raise; PHASE R (R1): +3, the roster's three; OPD day report: +1, opd.reports.read; P20: +1, pharmacy.downtime.enter; P19: +2, pharmacy.retail.sell and .manage; P17: +1, pharmacy.register.read_sealed; 14c: +2, materials.counts.*; P9: +1, pharmacy.register.read; P2: +1, pharmacy.pharmacists.manage; FD-31: 162 -> 163 (opd.prescription.transcribe); FD-30: 161 -> 162; RC-1 T2: 146 -> 147; VD-1 T4: 148; RC-2 T4: 149; 18b T1: 150 (radiology.mwl.read); 16c T1: 154, the four pharmacy.* strings; 18c T1: 157, the three aerb.* strings; 17-E T1: 158 (lab.instruments.manage) // MERGE 2026-09-15: main's grants + the lane's, measured from the failing run
  });

  it("the role model is thirty-eight roles, three hundred and twenty-four grants, one hundred and forty-two distinct permissions", () => {
    expect(ROLE_MODEL.map((r) => r.roleKey)).toEqual([
      "front_office",
      "front_office_supervisor",
      "vitals_desk",
      "doctor",
      "opd_scribe", // FD-30 — the OPD-door transcription seat (owner ruling 2026-09-12)
      "opd_slip_desk", // CONSULTED ON PAPER — the slip desk (owner ruling 2026-10-06, B)
      "opd_admin",
      "display",
      "pharmacy",
      "cashier",
      "billing_manager",
      // The two governance roles, added by the 2026-08-23 workflow ruling.
      "owner",
      "medical_superintendent",
      // Group C, 2026-08-26: `duty_manager` had existed since `seed:ops` with three `ops.*` and no
      // model row at all. It joins for ONE string — the temp-role mechanism built for the night
      // shift — and that row was unsafe to write before the elevation ceiling landed.
      "duty_manager",
      "security_guard", // PASSES E1.3 (#720) — the guard at the ward door; scans and nothing else
      // OWNER RULING 2026-08-29 (Plan 07c T9 / DD14) — the TWENTY-FIFTH role, registered directly
      // after the duty manager. It exists so `staff.reports.drill` reaches exactly ONE named
      // person: adding the string to `duty_manager`, which that person already holds, would have
      // handed patient rows from every shift to three people and undone DD14's whole point.
      "staff_auditor",
      // Group A, 2026-08-26: three roles for permissions that previously had NO holder, so their
      // live routes answered 403 to every account on the deployment.
      "tariff_editor",
      "membership_admin",
      // The merge lane, 2026-08-26: blocked on machinery rather than on a ruling until
      // `seed:patients` registered `patient_merge`.
      "mrd_officer",
      "biomedical_engineer",
      // PLAN 14 / DD11, 2026-08-27 — the two stores roles, APPENDED so the sixteen above keep the
      // order they were added in. Both are created with grants and no holders, the `pharmacy`
      // precedent: production held 33 users and no storekeeper at kickoff.
      "materials_head",
      "storekeeper",
      // PLAN 15 / DD14, 2026-08-28 — the six OT roles, APPENDED so the eighteen above keep the
      // order they were added in. All six are created with grants and no holders (Spike Q3: none
      // of the six keys exists on production), the `materials_head` precedent one phase later.
      "ot_incharge",
      "surgeon",
      "anaesthetist",
      "ot_nurse",
      "recovery_nurse",
      "daycare_coordinator",
      // PLAN 17 T2 / DD16, 2026-08-29 — the four LAB roles, APPENDED so the twenty-five above keep
      // the order they were added in. All four are created with grants and no holders, the
      // `pharmacy` and `storekeeper` precedent: production held no lab staff at kickoff and the
      // roster that hires them is §9.9's runbook act, not this seed's.
      "pathologist",
      "lab_technician",
      "phlebotomist",
      "lab_reception",
      // PLAN 18a T2 — the four radiology roles, appended in ROLE_MODEL order.
      "radiologist",
      "radiographer",
      "radiology_receptionist",
      // 18-S RS5 — the prep & safety bay's nurse, declared beside the desk.
      "radiology_nurse",
      "pcpndt_incharge",
      // PLAN 18c T1 — the other statutory officer, appended beside the first.
      "radiation_safety_officer",
      // PLAN 18b T1 — the machine account that pulls the modality worklist.
      "modality_bridge",
      // PLAN 17-E T2 — the analyser bridge, `modality_bridge`'s shape one department over, and it
      // sits HERE rather than at the end: it is declared beside its sibling in `seed-roles.ts`, and
      // this list is in ROLE_MODEL order.
      "lab_bridge",
      // PLAN 16c T1 — the dispensing aide, appended.
      "pharmacy_assistant",
      // PHARMACY P17 — the pharmacist in charge, appended.
      "pharmacy_incharge",
      // PHARMACY STAGE D5 — the antimicrobial steward, appended.
      "antimicrobial_steward",
      // 18-S RS8b — the radiology resident (signs for co-sign), appended.
      "radiology_resident",
      // STAFF ATTENDANCE (owner 2026-10-09) — the Attendance Committee, appended. Grants and no holders.
      "attendance_committee",
      // COPILOT LEDGER E0.1 (decision 0064) — the copilot steward, and `admin` for its one non-auth string.
      "quality_manager",
      "admin",
      // #618 / DECISION 0053 — the Pharmacology reviewer, appended. Grants and no holders.
      "pharmacology_reviewer",
      // STORES S1 (#1111, decision 0099) — the two department-scoped Stores roles, appended. Grants and no holders.
      "department_store_incharge",
      "department_head",
      // (stage-all) STORES S2a/S2b/S2c's `nursing_supervisor`, `support_staff` and `security_guard` are the IPD train's rows.
      "stores_auditor", // STORES S2a (#1112) — the audit pack's seat
      "accounts_officer", // STORES S4a (#1114) — the accounts seat (S5 and S6's key and title)
      "purchase_officer", // STORES S5a (#1115) — the Stores buyer, seeded with no holders
      // E0.1 TASK ENGINE (issue #713) — the two service roles, appended. Grants and no holders.
      "support_staff",
      "services_supervisor",
      // HK-1 (#973, decision 0086) — infection control, after the services supervisor. Grants and no holders.
      "infection_control",
      // E1.5 MAINTENANCE (issue #722) — the engineering technicians, appended. Grants and no holders.
      "maintenance_staff",
      // DIET E4.4 (#736) — the dietician and the kitchen staff, appended. Grants and no holders.
      "dietician",
      "kitchen_staff",
      // CN-1 CANTEEN (#977) — the canteen cashier and manager, appended. Grants and no holders.
      "canteen_cashier",
      "canteen_manager",
      // IPD NURSING E4.1 (#733) — the three ward nursing roles, appended. Grants and no holders.
      "ward_nurse", "nursing_supervisor", "nursing_superintendent",
      // WM-1 (#982) — the ward in-charge and the student nurse, appended. Grants and no holders.
      "ward_incharge", "student_nurse",
      // WM-2 (#983) — the agency nurse, appended. Grants and no holders.
      "agency_nurse",
      "er_nurse",
      // ER lane 9 review (#894) — the ER waiting-area TV, appended. Grants and no holders.
      "waiting_display",
      // ICU IC-1 (#984) — the intensivist and the ICU in-charge, appended. Grants and no holders.
      "intensivist", "icu_incharge",
      "hr_payroll", // ATTENDANCE REGISTER (#1175) — HR & payroll, seeded with no holders
      "hr_head", // HR-0 (#1178) — the HR head, seeded with no holders
      "grievance_committee", // HR-6 (#1184) — the Grievance Committee, seeded with no holders
      "posh_internal_committee", // HR-6 (#1184) — the POSH Internal Committee, seeded with no holders
      "disciplinary_authority", // HR-6 (#1184, amended 2026-12-11) — the disciplinary authority, seeded with no holders
      "staff_health_doctor", // HR-7 (#1185) — the staff health doctor, seeded with no holders
    ]);
    expect(Object.fromEntries(ROLE_MODEL.map((r) => [r.roleKey, r.permissions.length]))).toEqual({
      // Plan 09 / DD18 moved four of these: +3 each to the two desk roles and the cashier (read,
      // recognise, request), +1 to billing_manager (approve). No other role gained anything, and
      // `vitals_desk` deliberately gained nothing — vitals are recorded against a patient who is
      // already at the counter, and recognition happens where the invoice is.
      front_office: 41, // stage-all MEDICAL CAMPS (#1156) +4; E1.5 MAINTENANCE: +1, maintenance.raise; IPD BEDS E1.1 (2026-10-12), read off the failing run: +2, ipd.beds.view and .manage;  20-U U5a, read off the failing run: +1, roster.read; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1, billing.dues.patient.read
      // PLAN 07c T9 — 13 → 14 with `staff.reports.read`. This is the role the phrase "the
      // supervisor" in owner ruling O-2 actually means.
      // RC-1 T2 — 14 -> 15 with the counter-flow lock (D5): the pill, not the config editor.
      // RC-2 T4 — 15 -> 16 with `membership.instrument.enrol` (D5): this role may MINT a card;
      // `front_office` above may only honour one, which is the whole of the enrol/apply split.
      front_office_supervisor: 48, // stage-all MEDICAL CAMPS (#1156) +5; E1.5 MAINTENANCE: +1, maintenance.raise; IPD BEDS E1.1 (2026-10-12), read off the failing run: +3, ipd.beds.view, .manage and .clean;  20-U U5a, read off the failing run: +1, roster.read; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1, billing.dues.patient.read;  staff-reports T0: +1, staff.reports.history.year (the one-year tier); OPD day report: +1, opd.reports.read
      vitals_desk: 9, // 20-U U5a, read off the failing run: +1, roster.read; VD-1 T4 — 5 -> 6 with `opd.vitals.history.read`, the bay's pre-stage read
      // Group B, 2026-08-26: +2, the patient record and the allergy register.
      // Plan 16a / DD10: +1, the formulary read the consult autocomplete needs.
      // PLAN 07d T5 / DD6 — 10 -> 11 with `tariff.read`, so the cockpit can price advised tests.
      // PLAN 17 T2 / DD16 — 11 -> 17: `lab.orders.place`, `lab.results.read`, `lab.catalogue.read`
      // and the kernel's three `orders.*`. The doctor orders the test and reads the result, and
      // `lab.results.read` is the grant that makes DD6's safety rule true — the interlock holds a
      // printed report, never a clinician's screen.
      // PLAN 18a T2 — 17 -> 19: `radiology.orders.place` and `radiology.reports.read`. The
      // referring clinician orders the scan and reads the REPORT — not the worklist, which is a
      // departmental queue and, per DD11, a confidentiality-bearing one.
      // FD-30 — 20 -> 21 with `opd.prescription.draft`. `RequirePermission` takes one string, so the
      // draft routes BOTH seats read are gated on the scribe's key and the doctor is given it here.
      // It widens nothing: `opd.consult` is the whole prescribing surface and drafting is less.
      doctor: 53, // stage-all MEDICAL CAMPS (#1156) +2; stage-all ICU IC-1 (#984) +2; WM-2 (#983): +1, ipd.restraint.order; PASSES E1.3: +1, passes.pause; IPD ADMISSION E1.2: +1, ipd.admit.request; 20-U U5a, read off the failing run: +1, roster.read; STAGE D2: +1, pharmacy.incidents.record; STAGE D1: +1, pharmacy.adr.record; VD-1 T4 — 19 -> 20, the same string: the bay reads it and the clinician it hands to must too
      // Plan 13 / DD14: +1, the registry read — the same room book this role already administers,
      // now behind a kernel permission. No new authority (see RESOURCES_PAIRS).
      opd_scribe: 18, // CONSULTED ON PAPER (owner 2026-10-06): +3 (opd.consult.paper, formulary.read, tariff.read); FD-31 +transcribe; FD-30 — the OPD-door transcription seat (owner ruling 2026-09-12)
      opd_slip_desk: 7, // CONSULTED ON PAPER — the slip desk (owner ruling 2026-10-06, B)
      opd_admin: 9, // 20-U U5a, read off the failing run: +1, roster.read; RC-1 T2 — 7 -> 8: the admin who edits the whole config can also flip the flow

      display: 4, // stage-all PICKUP BOARD (#1068): +1, pharmacy.display.read; ER review (2026-10-15): +1, er.board.wall; // 18-S RS3 — + `radiology.display.read`
      // Group B, 2026-08-26: +1, the allergy register at the dispensing counter.
      // Plan 16a / DD10: +3, the whole formulary — read, manage, and staging review. The module is
      // curated at the pharmacy and nowhere else.
      // PLAN 14 / DD11: +3, the materials READ halves and the drug QC verdict. The pharmacist is
      // the QC signatory for drugs (doc 09 §7), and an item is the shelf side of a medicine this
      // same role already curates — a curator who cannot see that `Crocin 500mg tablet` is stocked
      // as `CROC500` in three stores is curating half a fact.
      // PLAN 16c T1: 8 -> 19, the counter (four pharmacy.*, three orders.*, four billing.*).
      // PHARMACY P2: 19 -> 20, pharmacy.pharmacists.manage (the register of pharmacists).
      // PHARMACY P5: 20 -> 22, billing.credit_note.issue and billing.refund.request (PHARMACY_REFUND_PAIRS).
      // PHARMACY P9: 22 -> 23, pharmacy.register.read (the Schedule H1 register).
      // 14c first slice: 23 -> 24, materials.counts.perform (a pharmacist counts the main store).
      pharmacy: 46, // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all SPEC #1070: +1, pharmacy.bills.correct; IPD eMAR E4.3 (2026-10-13), read off the failing run: +3, ipd.emar.view/.verify/.issue; IPD DISCHARGE E3.2 (2026-10-13), read off the failing run: +2; STAGE D4: +1, pharmacy.trays.check; GAP A3b: +1, billing.credit.extend (the right to ask the owner); STAGE D3: +1, pharmacy.coldchain.record; STAGE D2: +1, pharmacy.incidents.record; STAGE D1: +1, pharmacy.adr.record; PHARMACY P6 (patient messages): +1, pharmacy.messages.consent; PHARMACY P6: +2, pharmacy.ndps.custody and .witness; parity P4: +1, materials.returns.manage; parity P3: +1, materials.bills.manage; parity P2: +1, materials.po.raise; P19: +2, pharmacy.retail.sell and patients.register; P20: +1, pharmacy.downtime.enter; transfer screen: +1, materials.stock.receive
      // FD-25 / owner ruling 2026-09-04 — 11 -> 13: `tariff.read` (a live 403 on the deployed
      // counter) and `patients.read` (the DPDP ruling on reading patient identity). Close pass 1
      // removed the two `opd.visits.*` strings this comment used to list; see `CASHIER_SEAT_PAIRS`.
      cashier: 21, // IPD BILL DESK E2.3 (2026-10-13), read off the failing run: +1, ipd.billdesk.view; IPD CHARGES E2.1 (2026-10-13), read off the failing run: +1, ipd.bill.view
      // PLAN 07b O-1, OWNER RULING 2026-08-29 — 11 -> 18. Seven strings that let this role WORK A
      // COUNTER while a cashier's drawer is locked pending its variance approval. Under R-4's
      // one-staffer counter that lockout closes the hospital's front door, and a cover that first
      // needs a temp-role grant from somebody who may not be on site is a cover on paper.
      // PLAN 17 T2 / DD6 — 18 -> 19: `lab.reports.release_unpaid`. The interlock's override belongs
      // to the office that carries the receivable, not to the pathologist standing in front of the
      // patient who is asking.
      // PLAN 18a T2 — 19 -> 20: the imaging bill-decision queue (T7). A repeat film and a
      // contrast escalation are questions answered in money, which is this office's call.
      billing_manager: 35, // stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +1; CN-1 CANTEEN (#977): +2, canteen.finance and canteen.view; IPD BILL DESK E2.3 (2026-10-13), read off the failing run: +1, ipd.billdesk.view; IPD PAYER E2.2 (2026-10-13), read off the failing run: +1, ipd.payer.terms; IPD CHARGES E2.1 (2026-10-13), read off the failing run: +2, ipd.bill.view and ipd.charges.reverse; IPD ADMISSION E1.2: +1, ipd.payer.manage; parity P5 (Tally): +1, pharmacy.tally.export; parity P5: +1, pharmacy.reports.read (not the margin)
      // Group A, 2026-08-26: +4 — tariff.read, the activator key, tariff config, and approval-type
      // governance. `owner` is now the activator for BOTH ceremonies, workflow and price list.
      // Group B then added +3: the invoice, the daybook and the cashier sessions. NOT patients.read.
      owner: 48, // stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +2; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +1; stage-all (main + IPD/ER train): 40 + 3 // #1065 (ruling 0097), read off the failing run: +1, pharmacy.exceptions.view; STORES S6a (#1116): +1, stores.holds.release; STORES S5a (#1115): +1, stores.budget.manage; STORES S4a (#1114): +1, stores.assets.read; STORES S3 (#1113): +2, stores.tower.read and stores.spend.read; STORES S2a (#1112): +1, stores.audit.read; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, radiology.metrics.read and pharmacy.metrics.read; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +3, the three copilot.halt.*; COPILOT LEDGER E0.1: +1, copilot.health.read; STAFF ATTENDANCE (owner 2026-10-09): +1, attendance.all.read; NICKNAME UNDO (owner 2026-10-09, "nickname-Undo permission for owner role: yes"): +1, opd.masters.manage; PHARMACY P6 (patient messages): +1, pharmacy.messages.manage; PHARMACY P6: +1, pharmacy.licences.manage; parity P5 (Tally): +1, pharmacy.tally.export; parity P5: +2, pharmacy.reports.read and .margin; approvals spine R1 (MERGE 2026-09-21, read off the red run): +2, approvals.requests.read and .decide; PHASE R (R1): +1, roster.read; OPD day report: +1, opd.reports.read; P19: +1, pharmacy.retail.manage; P17: +2, pharmacy.register.read and .read_sealed; staff-reports T0: +2, staff.reports.read (a defect closed) and .history.full
      // Group C, 2026-08-26: +2, the break-glass and elevation review desks. The merge lane then
      // added +3 — the approvals pair it is the approverRole for, and the records it decides about.
      // PLAN 07c T9 — 9 → 10 with `staff.reports.read`, for the reason the two review desks moved
      // to this role in the first place: staff and medical-record governance is its job (spec §14,
      // role card #39), not the technical administrator's.
      medical_superintendent: 45, // stage-all HR (#1178/#1179): ours + the lane's delta; stage-all (main + IPD/ER train): 34 + 10 // STORES S5b (#1115): +1, stores.award.sign; STORES S4a (#1114): +1, stores.assets.read; STORES S3 (#1113): +2, stores.tower.read and stores.spend.read; STORES S2a (#1112): +2, stores.indents.approve and stores.audit.read; COPILOT HALT #581 (DECIDED 2026-10-14): +3, copilot.health.read, copilot.halt.set and .clear; STAFF ATTENDANCE (owner 2026-10-09): +1, attendance.all.read; MONOGRAPH REVIEW (owner 2026-10-02): +1, formulary.monograph.review; BREAK-GLASS (owner ruling 2026-09-28): +1, auth.break_glass.use; STAGE D2: +1, pharmacy.incidents.review; STAGE D1: +1, pharmacy.adr.manage; PHARMACY P6: +2, pharmacy.licences.manage and pharmacy.ndps.witness; PHASE R (R1): +3, roster manage/publish/read; OPD day report: +1, opd.reports.read; P19: +1, pharmacy.retail.manage; P17: +2, pharmacy.register.read and .read_sealed; staff-reports T0: +1, staff.reports.history.full
      duty_manager: 46, // stage-all (main + IPD/ER train): 5 + 41 // STORES S3 (#1113): +1, stores.tower.read; STORES S2a (#1112): +1, stores.nightstore.issue; OWNER RULING 2026-10-15 (#581), read off the failing run: -2, copilot.halt.set and .clear removed; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +3, copilot.health.read, copilot.halt.set and .clear; 20-U U6, read off the failing run: +1, roster.read (the "this is wrong" flags are theirs to read)
      // OWNER RULING 2026-08-29 — two strings, one role, one holder: the figures and the rows.
      security_guard: 3, // stage-all (main + IPD/ER train): +1, stores.gatepass.scan (STORES S2c #1119); ER lane 7 (#814): +1, er.codes; PASSES E1.3: passes.scan
      staff_auditor: 3, // staff-reports T0: +1, staff.reports.history.full
      tariff_editor: 3,
      // RC-2 T4 — 2 -> 3 with `membership.instrument.enrol`: the role that works the holder book
      // may also put somebody into it from the counter (the lane itself stays flag-OFF, O-15).
      membership_admin: 3,
      // OWNER RULING 2026-08-29 — 3 -> 5: the privacy write split gets its holder. Merging two
      // records for one person and deciding a person is invisible or deceased are the same kind
      // of authority over the same object, so they sit with the role that already holds
      // `patients.merge`.
      mrd_officer: 5,
      biomedical_engineer: 12, // stage-all (main + IPD/ER train): 7 + 5 // STORES S6a (#1116): +1, stores.ses.confirm; STORES S5b (#1115): +1, stores.award.sign; STORES S5a (#1115): +1, stores.grn.qc; STORES S4b (#1114): +1, stores.assets.condemn; STORES S4a (#1114): +2, stores.assets.manage and .read
      // PLAN 14 T2 / DD11 — the two stores roles. `pharmacy` moved 5 → 8 in the same commit (the
      // three read/QC strings), which is why the grant total moves by twenty and not by seventeen.
      // 14c first slice: the head +2 (counts.manage, counts.perform), the storekeeper +1 (counts.perform).
      materials_head: 43, // stage-all #1069: +1, pharmacy.items.approve; stage-all HK-1/LD-1/LD-2 +1 (LD-2 (#979): +1, linen.bill.approve; STAGE D3: +1, pharmacy.coldchain.manage; PHARMACY P6 ); STORES S7 (#1117): +1, stores.planner.manage; STORES S6a (#1116): +1, stores.holds.release; STORES S5b (#1115): +1, stores.award.sign; STORES S5a (#1115): +2, stores.buying.manage and stores.grn.qc; STORES S4b (#1114): +1, stores.assets.condemn; STORES S4a (#1114): +2, stores.assets.manage and .read; STORES S3 (#1113): +2, stores.tower.read and stores.spend.read; STORES S2c (#1119): +1, stores.gatepass.raise; STORES S2a (#1112): +1, stores.audit.read; STORES S1 (#1111): +1, stores.masters.manage; STAGE D3: +1, pharmacy.coldchain.manage; PHARMACY P6 item merge: +1, materials.items.merge; PHARMACY P6: +1, pharmacy.ndps.witness; parity P5: +2, pharmacy.reports.read and .margin; parity P4: +3, materials.returns.manage / .approve, materials.writeoffs.manage; parity P3: +4, materials.bills.manage / .accept_difference, materials.payments.prepare / .record; parity P2: +1, materials.po.raise; approvals spine: +2, approvals.requests.read and .decide — it is the approverRole on materials_near_expiry_acceptance and could not open it
      storekeeper: 10, // STORES S3 (#1113): +1, stores.tower.read; STORES S2c (#1119): +1, stores.gatepass.raise; STAGE D3: +1, pharmacy.coldchain.record
      stores_auditor: 2, // STORES S4a (#1114): +1, stores.assets.read; STORES S2a (#1112) — stores.audit.read
      accounts_officer: 10, // STORES S6b (#1116): +1, stores.tax.manage; STORES S6a (#1116): +5, the paying desk (bills, payments prepare and record, Tally, the audit pack); STORES S5b (#1115): +1, stores.award.sign; STORES S5a (#1115): +1, stores.budget.manage; STORES S4b (#1114): +1, stores.assets.condemn; STORES S4a (#1114) — stores.assets.export
      purchase_officer: 1, // STORES S5a (#1115) — stores.buying.manage, nothing else
      hr_payroll: 1, // ATTENDANCE REGISTER (#1175) — attendance.all.read, nothing else
      hr_head: 3, // HR-0 (#1178) — hr.staff.read, hr.staff.manage, attendance.all.read
      grievance_committee: 1, // HR-6 (#1184) — hr.grievance.manage, nothing else
      posh_internal_committee: 1, // HR-6 (#1184) — hr.posh.manage, nothing else
      disciplinary_authority: 1, // HR-6 (#1184, amended 2026-12-11) — hr.discipline.manage, nothing else
      staff_health_doctor: 1, // HR-7 (#1185) — hr.occhealth.manage, nothing else
      // PLAN 15 T2 / DD14 — the six OT roles. `medical_superintendent` moved 12 → 14 and
      // `billing_manager` 9 → 10 in the same commit (the three `OT_PAIRS`), which is why the grant
      // total moves by thirty-five and not by thirty-two.
      // PLAN 17 T2 / DD16 — 11 -> 15: the pre-op panel is ordered from the theatre, not from an
      // OPD chair, and the coordinator is who orders it.
      ot_incharge: 18, // LD-1 (#978): +1, linen.cssd_receive; IPD DISCHARGE E3.2 (2026-10-13), read off the failing run: +2, ipd.discharge.view and .confirm
      // PLAN 17 T2 / DD16 — 4 -> 9: orders the pre-op panel and reads it. NOT `orders.cancel`:
      // calling off a lab order the coordinator placed is the coordinator's act.
      surgeon: 9,
      anaesthetist: 4,
      ot_nurse: 8, // E1.5 MAINTENANCE: +2, maintenance.raise and .confirm; STAGE D4: +1, pharmacy.trays.check (the OT's emergency tray)
      recovery_nurse: 7, // E1.5 MAINTENANCE: +2, maintenance.raise and .confirm; STAGE D4: +1, pharmacy.trays.check (the recovery bay's tray)
      daycare_coordinator: 7, // STAGE D4: +1, pharmacy.trays.check (the day-care tray)
      // ── PLAN 17 T2 / DD16 — the LAB's four, and the SHAPE is the decision ──
      // `pathologist` 17 against `lab_technician` 8: the difference is `lab.results.verify`,
      // `lab.catalogue.manage`, `lab.instruments.manage`, the three `lab.reports.*` and the
      // ordering pair — the signature, the range book, the BENCH's machines, the report and the
      // add-on. 17-E T1 added the machines for the same reason the range book is there: which
      // analyser reports which test is a document NABL asks about. `phlebotomist` 4 is the narrowest role in this
      // file after `display` and `biomedical_engineer`, deliberately: the chair needs a name and a
      // tube, never a number. `lab_reception` 16 is a COUNTER — eleven of its sixteen are
      // `patients.*`, `billing.*` and `orders.*`, and not one is a `lab.results.*`.
      pathologist: 18, // LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; 17-E T1: +1, lab.instruments.manage; T2: +1, lab.instruments.read
      // PLAN 18a T2 — the four new roles. `radiologist` at 14 against `radiographer` at 8 IS the
      // separation this phase is built around: reports.write/sign/amend and gates.override on one
      // side, checkin and gates.satisfy on the other, and neither list overlaps the other's core.
      pcpndt_incharge: 4,
      // PLAN 18c T1 — the RSO's three: manage, read, and the dose read the register is built on.
      radiation_safety_officer: 5, // LD-1 (#978): +1, linen.hold.release; 18-S RS11: +`aerb.incidents.read`
      lab_technician: 9, // 17-E T6: +1, lab.instruments.operate — the interface inbox is a bench seat
      phlebotomist: 4,
      radiographer: 13, // STAGE D4: +1, pharmacy.trays.check (the CT / MRI room's tray); 18-S RS12: +`radiology.pacs.reconcile`; 18-S RS5: +`radiology.contrast.record`; 18b T1: +`radiology.mwl.read`; 18c T1: +`aerb.doses.read`
      radiologist: 22, // HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +1, radiology.metrics.read; 18-S RS12: +`radiology.pacs.reconcile`, the PACS inbox; 18-S RS11: +`aerb.incidents.read`, the incident register; 18-S RS5: +`radiology.contrast.record`, +`approvals.requests.read` and `.decide` (imaging_gate_override); 18-S RS4: +`radiology.devices.manage`, the machine register; 18c T1: +`aerb.doses.read`, the cumulative nudge at protocolling
      radiology_receptionist: 17, // 18-S RS3 — + `radiology.checkin`, `radiology.display.read`
      radiology_nurse: 6, // E1.5 MAINTENANCE: +2, maintenance.raise and .confirm; 18-S RS5 — worklist.read, gates.satisfy, contrast.record; NO override
      lab_reception: 20, // §13 walk + owner credit ruling 2026-09-28: +lab.reports.release_unpaid (the counter performs the owner-approved release); 17c owner ruling 2026-09-02: +approvals.requests.create
      // PLAN 18b T1 — one string, on purpose (see the role's docstring in seed-roles.ts).
      modality_bridge: 2, // 18-S RS12: +`radiology.pacs.interface`, the archive posts back
      lab_bridge: 2, // PLAN 17-E T2 -> T3: +lab.results.interface. PLAN 17-E T2 — the analyser bridge, one string like its radiology sibling
      pharmacy_assistant: 8, // STAGE D4: +1, pharmacy.trays.check; STAGE D3: +1, pharmacy.coldchain.record; STAGE D2: +1, pharmacy.incidents.record; PLAN 16c T1
      pharmacy_incharge: 33, // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all #1070 +1 pharmacy.bills.correct, #1069 +1 pharmacy.items.approve; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +1, pharmacy.metrics.read; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; OWNER RULINGS 2026-09-30 (money): +2, approvals.requests.read and .decide (the discount approver); STAGE D4: +2, pharmacy.trays.check and .manage; STAGE D3: +1, pharmacy.coldchain.manage; STAGE D2: +2, pharmacy.incidents.record and .review; STAGE D1: +2, pharmacy.adr.record and .manage; PHARMACY P6 (patient messages): +2, the consent chip and the Messages side; PHARMACY P6: +3, the cabinet's key, the witness and the licences; parity P5: +2, pharmacy.reports.read and .margin; parity P4: +2, materials.writeoffs.manage and materials.recall.manage; parity P3: +2, materials.payments.prepare and .record; PHARMACY P17 — the register read and its unredacted copy; P19: +1, the retail licence
      radiology_resident: 6, // 18-S RS8b — worklist.read, reports.write/.sign/.read, criticals.ack, definitions.read (all six table ticks; a resident's sign is awaiting_cosign)
      attendance_committee: 1, // STAFF ATTENDANCE (owner 2026-10-09) — attendance.all.read and nothing else
      quality_manager: 3, // OWNER RULING 2026-10-15 (#581), read off the failing run: halt.set kept, +1 copilot.halt.clear; COPILOT LEDGER E0.1 — copilot.health.read; COPILOT HALT E0.3: +1, copilot.halt.set (the halt drill); #581: +1, copilot.halt.clear
      admin: 9, // OWNER RULING 2026-10-15 (#581), read off the failing run: -1, copilot.halt.set removed; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, radiology.metrics.read and pharmacy.metrics.read; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT LEDGER E0.1 — copilot.health.read; COPILOT HALT E0.3: +1, copilot.halt.set; its auth.* set stays seed:admin's
      pharmacology_reviewer: 2, // #618 / DECISION 0053 — formulary.read and formulary.crk.sign, nothing else
      department_store_incharge: 4, // STORES S6a (#1116): +1, stores.ses.confirm; STORES S5a (#1115): +1, stores.purchase.request; STORES S1 (#1111) — stores.shelf.read and .work, asked at a department; no materials.*
      department_head: 7, // STORES S6a (#1116): +1, stores.ses.confirm; STORES S5b (#1115): +1, stores.award.sign; STORES S5a (#1115): +2, stores.purchase.request and stores.grn.qc; STORES S4b (#1114): +1, stores.assets.condemn; STORES S2a (#1112): +1, stores.indents.approve; STORES S1 (#1111) — stores.shelf.read
      support_staff: 8, // stage-all HK-1/LD-1/LD-2 +2 (LD-2 (#979): +1, linen.uniform; LD-1 (#978): +1, linen.plant; E0.1 TASK ENGINE — tasks.wor); stage-all (main + IPD/ER train): +1, stores.carry (STORES S2b #1112); E0.1 TASK ENGINE — tasks.work and nothing else
      services_supervisor: 24, // stage-all HK-2 (#974) +2 (E0.1 TASK ENGINE — tasks.view, tasks.work, tasks.supervise; HK-1 (#973): +3; HK-2 (#974): ); stage-all HK-1/LD-1/LD-2 +7 (LD-2 (#979): +2, linen.vendor and linen.uniform; LD-1 (#978): +2, linen.plant and linen.qc); E0.1 TASK ENGINE — tasks.view, tasks.work, tasks.supervise
      infection_control: 4, // HK-1 (#973) — tasks.view, housekeeping.view, .verify_terminal, .confirm
      maintenance_staff: 5, // E1.5 MAINTENANCE — tasks.view, tasks.work, maintenance.view, .work, .raise
      dietician: 8, // DIET E4.4 (#736) — the seven diet.* strings and tasks.view
      kitchen_staff: 2, // DIET E4.4 (#736) — diet.view, diet.kitchen
      canteen_cashier: 2, // CN-1 CANTEEN (#977) — canteen.sell, canteen.view
      canteen_manager: 3, // CN-1 CANTEEN (#977) — canteen.manage, .sell, .view
      ward_nurse: 26, // stage-all HK-1/LD-1/LD-2 +1 (LD-1 (#978): +1, linen.handle; IPD NURSING E4.1 (#733) — the four nursing strings, beds vi); stage-all ICU IC-1 (#984): +2, icu.view and icu.care; WM-2 (#983): +1, ipd.ward_stock.use; IPD NURSING E4.1 (#733) — the four nursing strings, beds view/clean, transfers, discharge view/confirm, repairs, porter
      nursing_supervisor: 33, // stage-all HK-1/LD-1/LD-2 +2 (LD-1 (#978): +2, linen.handle and linen.hold.release; IPD NURSING E4.1 (#733) — the ward n); stage-all ICU IC-1 (#984): +2, icu.view and icu.care; stage-all: +1, stores.nightstore.issue (STORES S2a #1112); WM-2 (#983): +2, ipd.ward_stock.use and ipd.ward.quality; WM-1 (#982): +2, ipd.nursing.assign and .float; IPD NURSING E4.1 (#733) — the ward nurse's thirteen, ipd.ews.respond and ipd.family.issue
      nursing_superintendent: 12, // #1009: +1, ipd.nursing.registration.verify; WM-2 (#983): +1, ipd.ward.quality; WM-1 (#982): +2, ipd.nursing.assign and .float; IPD NURSING E4.1 (#733) — nursing view, ews respond, beds view, discharge view, family callbacks
      ward_incharge: 5, // #1008: +1, materials.stock.receive (materials table); WM-2 (#983): +1, ipd.ward.quality; WM-1 (#982) — ipd.nursing.view, .assign, ipd.beds.view (held beside ward_nurse)
      student_nurse: 3, // WM-1 (#982) — ipd.nursing.view, ipd.vitals.record, ipd.beds.view
      agency_nurse: 1, // WM-2 (#983) — ipd.nursing.view (held beside ward_nurse; a marker the narcotic acts read)
      er_nurse: 9, // ER lane 1 (#808) — er.board.view, er.arrival.register
      waiting_display: 1, // ER lane 9 review (#894) — er.board.waiting and nothing else
      intensivist: 7, // ICU IC-1 (#984) — icu.view, .request, .decide, .care; reads the nursing chart, records vitals, the beds
      icu_incharge: 6, // ICU IC-1 (#984) — icu.view, .care, .manage; reads the nursing chart, records vitals, the beds
      antimicrobial_steward: 3, // PHARMACY STAGE D5 — approvals.requests.read and .decide (it is the approverRole) and pharmacy.antimicrobial.approve
    });
    // PLAN 07c T9 — 156 → 158: `staff.reports.read` to `front_office_supervisor` and to
    // `medical_superintendent`. Two grants, one string, no new role.
    // 159 -> 168: the 2026-08-29 rulings add `staff_auditor`'s two and the counter cover's seven.
    // 168 -> 170: the same day's LAST ruling, after 22c-A deployed — `mrd_officer` gains both
    // privacy-write strings, which is TWO pairs and TWO new distinct strings, because no other
    // role held either one.
    // 170 -> 230 with Plan 17 T2: twenty-six lab-table ticks plus thirty-four non-table grants.
    // 230 -> 272 with Plan 18a T2: the four radiology roles bring 14 + 8 + 13 + 4 = 39, and three
    // existing roles gain three more — `doctor` the two referring-clinician strings, and
    // `billing_manager` the imaging bill-decision queue.
    // 272 -> 274 with RC-1 T2: `opd.counter.flow.manage` to `front_office_supervisor` and to
    // `opd_admin` — two grants, one string, no new role.
    // VD-1 T4 — 274 -> 276: `opd.vitals.history.read` to `vitals_desk` and to `doctor`.
    // 18c T1 — 297 -> 302: the RSO's three, plus `aerb.doses.read` to `radiologist` and to
    // `radiographer` (D2 — the cumulative-dose nudge is clinical; the licence file is not).
    // FD-25 / owner ruling 2026-09-04: the cashier's TWO (`tariff.read`, `patients.read`). Close
    // pass 1 removed two more that had been granted beyond the ruling. `modelPermissions` and
    // `heldPermissions` do NOT move with it — both strings already existed and were already held by
    // somebody, so this ruling adds GRANTS and not vocabulary. A ruling that moved the census too
    // would be declaring a new power, which this one deliberately is not.
    //
    // MEASURED AT THE MERGE, NOT CARRIED ACROSS IT. This branch measured 306 against a main at 302;
    // by the time it landed, 17-E T1 and T2 had taken main to 304. Adding the deltas (306 + 2) is
    // the one thing this file's own docstring forbids, so the merge took main's number and re-ran
    // the suite for the answer below.
    expect(modelPairs()).toHaveLength(943); // stage-all MEDICAL CAMPS part 2 (#1156) +2; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all ATTENDANCE REGISTER (#1175) +1, ATTENDANCE_REGISTER_PAIRS; stage-all MEDICAL CAMPS (#1156) +13; stage-all #1070 #1069 #1068, read off the failing run: +2 +2 +1; stage-all HK-2 (#974) +2; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +21; stage-all CN-1 (#977) +7; stage-all ICU IC-1 (#984) +19; stage-all WM-1/WM-2 (#982 #983) +19; stage-all (main + IPD/ER train): 567 + 277 // #1065 (ruling 0097): +1, owner/pharmacy.exceptions.view; STORES S7 (#1117): +1, STORES_PLANNER_PAIRS; STORES S6b (#1116): +1, STORES_TAX_PAIRS; STORES S6a (#1116): +10, STORES_PAYING_PAIRS; STORES S5b (#1115): +5, STORES_AWARD_PAIRS; STORES S5a (#1115): +9, STORES_BUYING_PAIRS; STORES S4b (#1114): +4, STORES_CONDEMN_PAIRS; STORES S4a (#1114): +8, STORES_ASSETS_PAIRS; STORES S3 (#1113): +8, STORES_TOWER_PAIRS; STORES S2c (#1119): +3, STORES_GATEPASS_PAIRS; STORES S2b (#1112): +1, STORES_CUSTODY_PAIRS; STORES S2a (#1112): +8, STORES_TICKETS_PAIRS; STORES S1 (#1111): +4, STORES_PAIRS; CRK FORMULARY (#618, decision 0053): +2, the pharmacology_reviewer pairs in FORMULARY_PAIRS; OWNER RULING 2026-10-15 (#581), read off the failing run: -3, admin/copilot.halt.set, duty_manager/copilot.halt.set and .clear removed; COPILOT HALT #581 (DECIDED 2026-10-14): +4, the MS's copilot.health.read, .halt.set, .halt.clear and quality_manager/copilot.halt.clear; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +6, owner and admin each two, radiologist and pharmacy_incharge one; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +8, COPILOT_HALT_PAIRS (7) + duty_manager/copilot.health.read; COPILOT LEDGER E0.1: +3, COPILOT_HEALTH_PAIRS; STAFF ATTENDANCE (owner 2026-10-09), read off the failing run: +3, ATTENDANCE_PAIRS; NICKNAME UNDO (owner 2026-10-09), read off the failing run: +1, owner/opd.masters.manage (the owner is entry 11 of the V5 row, located by name against ROLE_MODEL); CONSULTED ON PAPER (owner 2026-10-06): +10, PAPER_CONSULT_PAIRS; 20-U U6, read off the failing run: +1, duty_manager/roster.read; 20-U U5a, read off the failing run: +5, roster.read to doctor, front_office, front_office_supervisor, opd_admin, vitals_desk; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; MONOGRAPH REVIEW (owner 2026-10-02): +1; OWNER RULINGS 2026-09-30 (money): +2, pharmacy_incharge approvals pair; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +2, front_office and front_office_supervisor / billing.dues.patient.read;  TRAIN ux-train 2026-09-30 (merge main after RS8b), read off the failing run: BREAK-GLASS +1; MERGE RS8b+D4 2026-09-29, read off the failing run: 18-S RS8b: +6, the resident's six table ticks; MERGE D4+RS12 2026-09-29, read off the failing run: STAGE D4: +2, pharmacy.trays.check and .manage (+8 pairs); MERGE RS12+RS5 2026-09-29: 18-S RS12: +3 (modality_bridge/radiology.pacs.interface; radiologist and radiographer/radiology.pacs.reconcile); §13 WALK 2026-09-28 (#382): +1 (lab_reception/lab.reports.release_unpaid); 18-S RS11: +2 (radiologist and radiation_safety_officer / aerb.incidents.read); 18-S RS5: +7 (radiology_nurse's three; radiology.contrast.record to radiologist and radiographer; approvals.requests.read and .decide to radiologist); 18-S RS4: +1 (radiologist/radiology.devices.manage); 18-S RS3: +3 (display and radiology_receptionist gain radiology.display.read; the receptionist gains radiology.checkin); STAGE D5: +3 (the steward's approvals pair and pharmacy.antimicrobial.approve); GAP A3b: +1 (pharmacy/billing.credit.extend, the right to ask the owner); STAGE D3: +5 (record to pharmacy, the aide and the storekeeper; manage to the in-charge and the materials head); STAGE D2: +6 (record to pharmacy, the aide, the in-charge and doctor; review to the in-charge and the MS); STAGE D1: +5 (record to pharmacy, the in-charge and doctor; manage to the in-charge and the MS); PHARMACY P6 (patient messages): +4 (consent to pharmacy and the in-charge; manage to the in-charge and the owner);  PHARMACY P6 item merge: +1 (materials.items.merge to materials_head); PHARMACY P6: +9 (custody to pharmacy and the in-charge; witness to pharmacy, the in-charge, the MS and the head; licences to the in-charge, the owner and the MS); parity P5 (Tally): +2 (pharmacy.tally.export to the owner and billing_manager); parity P5: +7 (reports.read to the owner, the head, the in-charge and billing_manager; reports.margin to the owner, the head and the in-charge); parity P4: +6 (returns.manage to the head and pharmacy; returns.approve and writeoffs.manage to the head; writeoffs.manage and recall.manage to the in-charge); parity P3: +7 (bills.manage to the head and pharmacy; accept_difference to the head; payments.prepare and .record to the head and the in-charge); parity P2: +2 (materials.po.raise to materials_head and pharmacy); approvals spine (MERGE 2026-09-21, read off the red run): +4 (approvals.requests.read and .decide to owner under R1 and to materials_head); PHASE R (R1): +4 (roster.read to owner; manage, publish and read to the MS); OPD day report: +3 (opd.reports.read to front_office_supervisor, owner, medical_superintendent); transfer screen: +1 (pharmacy/materials.stock.receive); P20: +1 (pharmacy/pharmacy.downtime.enter); P19: +5 (retail.sell and patients.register to pharmacy; retail.manage to the in-charge, the owner and the MS); P17: +6 (the in-charge's two; owner's and the MS's two each); 14c: +4 (counts.manage to the head; counts.perform to the head, storekeeper and pharmacy); P9: +1 (pharmacy/pharmacy.register.read); P5: +2 (PHARMACY_REFUND_PAIRS); P2: +1 (pharmacy/pharmacy.pharmacists.manage); FD-31: +1 (opd_scribe/opd.prescription.transcribe); FD-30: +15 (opd_scribe’s 14, plus opd.prescription.draft to doctor); FD-27: +2, the two `opd.paper.reprint` grants (PAPER_REPRINT_PAIRS); 17c owner ruling: +1, approvals.requests.create to lab_reception; RC-2 T4: +2, the enrol grants; 18b T1: +2 (radiology.mwl.read); 16c T1: +16 (pharmacy +11, pharmacy_assistant +5); 17-E T1: +1 (lab.instruments.manage to pathologist); T2: +1 (lab.instruments.read to lab_bridge) // MERGE 2026-09-15: main's grants + the lane's, measured from the failing run
    // PLAN 07c T9 — 83 → 84 DISTINCT: one new string (`staff.reports.read`) across two roles.
    // 84 -> 85 DISTINCT: only `staff.reports.drill` is new to the MODEL. Every other string the
    // two rulings grant was already held by another role — the counter cover moves WHO may act,
    // not WHAT the system can do.
    // 87 -> 105 DISTINCT: the lab's fifteen strings are all new to the model, and so are the
    // kernel's `orders.place`, `orders.read` and `orders.cancel`. Every other string the phase
    // grants — `patients.*`, `billing.*` — was already held by another role: `lab_reception` moves
    // WHO may act at a counter, not WHAT the system can do.
    // 105 -> 125 DISTINCT: all twenty of this phase's strings are new to the model, because no
    // role could have held a `radiology.*` or `pcpndt.*` string before the manifests declaring them
    // were installed. Every other string the four new roles hold — `orders.*`, `patients.*`,
    // `billing.*` — was already in the model: the receptionist moves WHO may act at a counter, not
    // WHAT the system can do, exactly as `lab_reception` did.
    // 125 -> 126 DISTINCT: only the flow lock is new to the model.
    // VD-1 T4 — 126 -> 127 distinct model permissions.
    // 18c T1 — 134 -> 137: all three `aerb.*` strings are new to the model, because no role could
    // have held one before the manifest declaring them was installed.
    expect(modelPermissions()).toHaveLength(349); // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +6; stage-all #1070 #1069 #1068, read off the failing run: +3; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +11; stage-all CN-1 (#977) +4; stage-all ICU IC-1 (#984) +5; stage-all WM-1/WM-2 (#982 #983) +6; stage-all (main + IPD/ER train): 231 + 76 // #1065 (ruling 0097): +1, pharmacy.exceptions.view; STORES S7 (#1117): +1, stores.planner.manage; STORES S6b (#1116): +1, stores.tax.manage; STORES S6a (#1116): +2; STORES S5b (#1115): +1; STORES S5a (#1115): +4; STORES S4b (#1114): +1; STORES S4a (#1114): +3; STORES S3 (#1113): +2, stores.tower.read and stores.spend.read; STORES S2c (#1119): +2, stores.gatepass.raise and .scan; STORES S2b (#1112): +1, stores.carry; STORES S2a (#1112): +3; STORES S1 (#1111): +3, the three stores.* strings; CRK SIGN (#618, decision 0053), read off the failing run: +1, formulary.crk.sign; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, radiology.metrics.read and pharmacy.metrics.read; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +3, the three copilot.halt.*; COPILOT LEDGER E0.1: +1, copilot.health.read; STAFF ATTENDANCE: +1, attendance.all.read; CONSULTED ON PAPER (owner 2026-10-06): +1, opd.consult.paper; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; MONOGRAPH REVIEW (owner 2026-10-02): +1; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1, billing.dues.patient.read;  TRAIN ux-train 2026-09-29: BREAK-GLASS (owner ruling 2026-09-28) +1, re-read off the failing run; STAGE D4: +2; 18-S RS12: +2, radiology.pacs.interface and .reconcile; 18-S RS11: +1, aerb.incidents.read; 18-S RS5: +1, radiology.contrast.record; 18-S RS4: +1, radiology.devices.manage; 18-S RS3: +1, radiology.display.read; STAGE D5: +1, pharmacy.antimicrobial.approve (the approvals pair was already held); STAGE D3: +2, pharmacy.coldchain.*; STAGE D2: +2, pharmacy.incidents.*; STAGE D1: +2, pharmacy.adr.*; PHARMACY P6 (patient messages): +2 on top of item merge;  PHARMACY P6 item merge: +1, materials.items.merge; PHARMACY P6: +3, pharmacy.ndps.custody, .witness, pharmacy.licences.manage; parity P5 (Tally): +1, pharmacy.tally.export; parity P5: +2, the two new pharmacy.reports.* strings; parity P4: +3, the three new materials.* strings; parity P3: +4, the four new materials.* strings; parity P2: +1, materials.po.raise; PHASE R (R1): +3, all three roster.* strings are new to the model — no role could have held one before the manifest declaring them was installed; OPD day report: +1, opd.reports.read; P20: +1; P19: +2, pharmacy.retail.*; P17: +1, pharmacy.register.read_sealed; 14c: +2, materials.counts.*; P9: +1, pharmacy.register.read; P2: +1, pharmacy.pharmacists.manage; FD-31: +1; FD-30: +1, opd.prescription.draft; FD-27: +1, opd.paper.reprint; 17c owner ruling: +1, approvals.requests.create; RC-2 T4: +1, membership.instrument.enrol; 18b T1: +1, radiology.mwl.read; 16c T1: +4, pharmacy.*; 17-E T1: +1, lab.instruments.manage // MERGE 2026-09-15: measured from the failing run
    // No role lists the same permission twice — a duplicate would inflate the counts above
    // without changing a single row of `role_permissions`.
    for (const role of ROLE_MODEL) {
      expect(new Set(role.permissions).size).toBe(role.permissions.length);
    }
  });

  it("the reachability census closes: 161 declared = 147 held + 14 not yet modelled", () => {
    // VD-1 T4 — 147 -> 148 declared and 132 -> 133 held, NOT_YET_MODELLED UNCHANGED at fifteen:
    // the permission is granted in the same commit that declares it, so it never passes through.
    expect(installedRegistry().allPermissions()).toHaveLength(368); // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +6; stage-all #1070 #1069 #1068, read off the failing run: +3; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +11; stage-all CN-1 (#977) +4; stage-all ICU IC-1 (#984) +5; stage-all WM-1/WM-2 (#982 #983) +6; stage-all (main + IPD/ER train): 250 + 76 // #1065 (ruling 0097), read off the failing run: +1, pharmacy.exceptions.view; STORES S7 (#1117): +1; STORES S6b (#1116): +1; STORES S6a (#1116): +2; STORES S5b (#1115): +1; STORES S5a (#1115): +4; STORES S4b (#1114): +1, stores.assets.condemn; STORES S4a (#1114): +3; STORES S3 (#1113): +2, the tower and spend strings; STORES S2c (#1119): +2, the two gate pass strings; STORES S2b (#1112): +1, stores.carry; STORES S2a (#1112): +3, the three ticket strings; STORES S1 (#1111): +3, stores.masters.manage, stores.shelf.read, stores.shelf.work; CRK SIGN (#618, decision 0053), read off the failing run: +1, formulary.crk.sign; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, radiology.metrics.read and pharmacy.metrics.read; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +3, the three copilot.halt.*; COPILOT LEDGER E0.1 (decision 0064): +1, copilot.health.read; STAFF ATTENDANCE (owner 2026-10-09): +1, attendance.all.read; CONSULTED ON PAPER (owner 2026-10-06): +1, opd.consult.paper; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; MONOGRAPH REVIEW (owner 2026-10-02): +1; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1, billing.dues.patient.read;  MERGE D4+RS12 2026-09-29, read off the failing run: STAGE D4: +2, pharmacy.trays.check and .manage (+8 pairs); MERGE RS12+RS5 2026-09-29: 18-S RS12: +2, radiology.pacs.interface and .reconcile; MERGE RS5+RS11; 18-S RS11: +1, aerb.incidents.read; 18-S RS5: +1, radiology.contrast.record; 18-S RS4: +1, radiology.devices.manage; 18-S RS3: +1, radiology.display.read; STAGE D5: +1, pharmacy.antimicrobial.approve; STAGE D3: +2, pharmacy.coldchain.record and .manage; STAGE D2: +2, pharmacy.incidents.record and .review; STAGE D1: +2, pharmacy.adr.record and .manage; PHARMACY P6 (patient messages): +2 on top of item merge;  PHARMACY P6 item merge: +1, materials.items.merge; PHARMACY P6: +3, pharmacy.ndps.custody, .witness, pharmacy.licences.manage; pharmacy parity P5 (Tally): +1, pharmacy.tally.export; pharmacy parity P5: +2, pharmacy.reports.read and .margin; pharmacy parity P4: +3, returns.manage, returns.approve, writeoffs.manage; pharmacy parity P3: +4, the bills' two and the payments' two; pharmacy parity P2: +1, materials.po.raise; PHASE R (R1): +3, the roster's three; OPD day report: +1, opd.reports.read; P20: +1, pharmacy.downtime.enter; P19: +2, pharmacy.retail.sell and .manage; P17: +1, pharmacy.register.read_sealed; 14c: +2, materials.counts.*; P9: +1, pharmacy.register.read; P2: +1; FD-31: +1; FD-30: +1 // MERGE 2026-09-15: main's grants + the lane's, measured from the failing run
    // 42 + 13 until the 2026-08-23 ruling moved the four `workflow.definitions.*` strings across;
    // 46 + 13 until Plan 09 declared fourteen and DD18 granted four of them.
    // 50 until `auth.elevation.review` was declared; it is held from the first deploy because
    // `seed:admin` grants every `authManifest` string to `admin` (GRANTED_BY_OTHER_SEEDS), so it
    // never passes through NOT_YET_MODELLED.
    // 51 + 23 until Group A (2026-08-26) granted eight strings that had guarded live routes with
    // no holder at all; they moved from one side of this sum to the other, which is exactly what
    // NOT_YET_MODELLED's header promises happens the day a gap is closed.
    // 60 + 14 until Plan 16a declared three `formulary.*` strings and DD10 granted ALL THREE —
    // the first phase in a while whose new permissions pass NOT_YET_MODELLED by entirely, because
    // the role that holds them (`pharmacy`) already existed and the spec already said who curates.
    // 63 + 14 until Plan 13 declared ONE `resources.*` string and DD14 granted it in the same
    // commit — so, like the formulary before it, it passes NOT_YET_MODELLED by entirely. The list
    // of fourteen is UNCHANGED by this phase, which is the number worth reading here: a phase that
    // declares a permission and cannot grant it in the same task is a phase that has to add a row
    // to that list with a reason, and this one did not have to.
    // PLAN 14 T2 — 78 → 89 declared and 64 → 75 held, and **NOT_YET_MODELLED IS UNCHANGED AT
    // FOURTEEN**, which is the number worth reading here. All eleven new strings are granted in the
    // same commit that declares them, so this phase adds nothing to the list of permissions held by
    // nobody — the property the paragraph above says a phase "has to add a row with a reason" for.
    // PLAN 15 T2 — 89 → 103 declared and 75 → 89 held, and **NOT_YET_MODELLED IS UNCHANGED AT
    // FOURTEEN** for the third phase running. All fourteen new strings are granted in the same
    // commit that declares them. One of the fourteen nearly was not: DD14 assigned
    // `ot.bill.compose` to a `billing_counter` role that does not exist, and a grant to a
    // non-existent role is not a grant — the string would have landed on the other side of this
    // sum with nothing anywhere saying so. It goes to `billing_manager` (finding T2-d).
    // PLAN 07c T9 — 103 → 105 declared, 89 → 90 held, and **NOT_YET_MODELLED MOVES FOR THE FIRST
    // TIME IN FOUR PHASES: 14 → 15.** That is the phase's decision showing up in the arithmetic
    // rather than being buried in it: `staff.reports.drill` is granted to nobody ON PURPOSE (DD14
    // splits the figures from the rows), so unlike the last three phases this one does add a
    // permission that no role holds — with a reason, which is what the list is for.
    // OWNER RULING 2026-08-29 — `staff.reports.drill` LEAVES the not-yet-modelled list (15 -> 14)
    // and joins the held set (90 -> 91). It is the only string this ruling moves: every other
    // permission the two rulings grant was already held by some other role.
    // PLAN 22c-A T1 — 105 -> 107 declared, held UNCHANGED at 91, and NOT_YET_MODELLED 14 -> 16.
    // PLAN 17 PHASE 0 T5 — 107 -> 111 declared, held UNCHANGED at 91, NOT_YET_MODELLED 16 -> 20.
    // The envelope has no consumers on the day it lands: no manifest claims an order kind, so
    // `placeOrder` refuses everything with `unknown_kind` and there is no route any of the four
    // could guard. A grant now would be authority over nothing, and would be the reason nobody
    // looks at it again when Plan 17's lab module gives it something to do (§8.11).
    // Both new strings land on the unheld side ON PURPOSE (DD7), which makes this the second
    // phase running to move that list — and unlike 07c's single row, this one adds two and grants
    // nothing. That is the whole content of the privacy write split: `patients.confidential.write`
    // and `patients.deceased.write` exist so that `patients.update` stops carrying them, and
    // granting either one here would have re-opened the door the split closes. The owner's grant
    // is a runbook step, and until it happens NOBODY can set those fields — which is strictly
    // safer than today, where seventeen users can.
    // OWNER RULING 2026-08-29, the day AFTER 22c-A shipped them unheld: 91 -> 93 held and
    // 20 -> 18 unmodelled, declared UNCHANGED at 111. Two strings crossed from one side of this
    // sum to the other without a new permission existing — which is exactly what
    // NOT_YET_MODELLED's header promises happens the day somebody rules, and the second time
    // this list has emptied in two days.
    // PLAN 17 T2 — 93 -> 111 held and **18 -> 15 unmodelled, which is the number worth reading
    // here**: the phase declares fifteen new strings AND takes three OFF the unmodelled list at the
    // same time. Every one of its own fifteen is granted in the commit that declares them, so it
    // adds nothing to the list of permissions held by nobody; and `orders.place`, `orders.read` and
    // `orders.cancel` cross from one side of this sum to the other exactly as phase 0's entries
    // predicted they would. **`orders.read.restricted` stays**, deliberately — see the note in
    // `seed-roles.ts` where those three entries were removed.
    expect(heldPermissions()).toHaveLength(354); // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +6; stage-all #1070 #1069 #1068, read off the failing run: +3; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +11; stage-all CN-1 (#977) +4; stage-all ICU IC-1 (#984) +5; stage-all WM-1/WM-2 (#982 #983) +6; stage-all (main + IPD/ER train): 236 + 76 // #1065 (ruling 0097): +1, pharmacy.exceptions.view, granted where it is declared; STORES S7 (#1117): +1; STORES S6b (#1116): +1, granted where it is declared; STORES S6a (#1116): +2, granted where they are declared; STORES S5b (#1115): +1; STORES S5a (#1115): +4; STORES S4b (#1114): +1; STORES S4a (#1114): +3; STORES S3 (#1113): +2, granted where they are declared; STORES S2c (#1119): +2, granted where they are declared; STORES S2b (#1112): +1, stores.carry; STORES S2a (#1112): +3, granted where they are declared; STORES S1 (#1111): +3, granted where they are declared; CRK SIGN (#618, decision 0053), read off the failing run: +1, formulary.crk.sign, granted where it is declared; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, granted where they are declared; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +3, granted where they are declared; COPILOT LEDGER E0.1: +1, copilot.health.read; STAFF ATTENDANCE: +1, attendance.all.read, granted where it is declared; CONSULTED ON PAPER (owner 2026-10-06): +1, opd.consult.paper, granted where it is declared; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; MONOGRAPH REVIEW (owner 2026-10-02): +1; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1, billing.dues.patient.read, granted where it is declared;  STAGE D4: +2; 18-S RS12: +2, granted where they are declared; 18-S RS11: +1, aerb.incidents.read, granted where it is declared; 18-S RS5: +1, radiology.contrast.record, granted where it is declared; 18-S RS4: +1, radiology.devices.manage, granted where it is declared; 18-S RS3: +1, radiology.display.read, granted where it is declared; STAGE D5: +1, granted where it is declared; STAGE D3: +2, granted where they are declared; STAGE D2: +2, granted where they are declared; STAGE D1: +2, granted where they are declared; PHARMACY P6 (patient messages): +2 on top of item merge;  PHARMACY P6 item merge: +1, granted where it is declared; PHARMACY P6: +3, granted where they are declared; parity P5 (Tally): +1; parity P5: +2, granted where they are declared; parity P4: +3, granted where they are declared; parity P3: +4, granted where they are declared; parity P2: +1, granted where it is declared; PHASE R (R1): +3, granted where they are declared; OPD day report: +1, granted where it is declared; P20: +1; P19: +2, granted where they are declared; P17: +1, granted where it is declared; 14c: +2, granted where they are declared; P9: +1, granted where it is declared; P2: +1, granted where it is declared; FD-31: +1; FD-30: 148, opd.prescription.draft, granted in the commit that declares it; FD-27: 147, `opd.paper.reprint`, granted in the commit that declares it; 17c owner ruling: 140 (approvals.requests.create); PLAN 18a T2: 111 -> 131; VD-1 T4: 133; RC-2 T4: 134; 18b T1: 135; 16c T1: 139, the four pharmacy.* strings, granted in the commit that declares them; 18c T1: 143; 17-E T1: 144, the three aerb.* strings, likewise granted where they are declared // MERGE 2026-09-15: measured from the failing run
    // RC-1 T2 — 146 -> 147 declared and 131 -> 132 held, NOT_YET_MODELLED UNCHANGED at fifteen:
    // the flow lock is granted in the same commit that declares it.
    expect(NOT_YET_MODELLED).toHaveLength(14); // 17c owner ruling: approvals.requests.create is held now
    expect(heldPermissions().length + NOT_YET_MODELLED.length).toBe(368); // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +6; stage-all #1070 #1069 #1068, read off the failing run: +3; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +11; stage-all CN-1 (#977) +4; stage-all ICU IC-1 (#984) +5; stage-all WM-1/WM-2 (#982 #983) +6; stage-all (main + IPD/ER train): 250 + 76 // #1065 (ruling 0097): +1; STORES S7 (#1117): +1; STORES S6b (#1116): +1; STORES S6a (#1116): +2; STORES S5b (#1115): +1; STORES S5a (#1115): +4; STORES S4b (#1114): +1; STORES S4a (#1114): +3; STORES S3 (#1113): +2; STORES S2c (#1119): +2; STORES S2b (#1112): +1; STORES S2a (#1112): +3; STORES S1 (#1111): +3; CRK SIGN (#618, decision 0053), read off the failing run: +1, formulary.crk.sign, granted where it is declared; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, granted where they are declared; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3: +3; COPILOT LEDGER E0.1: +1; STAFF ATTENDANCE: +1; CONSULTED ON PAPER (owner 2026-10-06): +1; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; MONOGRAPH REVIEW (owner 2026-10-02): +1; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1;  STAGE D4: +2; 18-S RS12: +2; 18-S RS11: +1, aerb.incidents.read; 18-S RS5: +1; 18-S RS4: +1; 18-S RS3: +1; STAGE D5: +1; STAGE D3: +2; STAGE D2: +2; STAGE D1: +2; PHARMACY P6 (patient messages): +2 on top of item merge;  PHARMACY P6 item merge: +1; PHARMACY P6: +3; pharmacy parity P5 (Tally): +1; pharmacy parity P5: +2; pharmacy parity P4: +3; pharmacy parity P3: +4; pharmacy parity P2: +1, materials.po.raise; PHASE R (R1): +3; OPD day report: +1; P20: +1; P19: +2; P17: +1; 14c: +2; P9: +1; P2: +1; FD-31: +1; FD-30: +1; FD-27: +1, `opd.paper.reprint`; 18b T1: +1; 16c T1: +4; 18c T1: +3; 17-E T1: +1 // MERGE 2026-09-15: measured from the failing run
  });

  it("the README carries exactly four permission tables, of the measured shapes", () => {
    // FOUR since Plan 15 T2 / DD14 — see the `materialsTable` and `otTable` docstrings above for
    // why materials and the OT take tables where `formulary` and `resources` took non-table pairs.
    // SIX since Plan 18a T2 — see the `radiologyTable` docstring for why radiology takes a table
    // where `formulary` and `resources` took non-table pairs: three separations that are EMPTY
    // CELLS, and a paragraph cannot show an empty cell.
    // SEVEN since Plan 16c T1 — see the `pharmacyTable` docstring: two empty cells are the decision.
    expect(tables).toHaveLength(7);
    expect(opdTable.roles).toEqual([
      "front_office",
      "front_office_supervisor",
      "vitals_desk",
      "doctor",
      "opd_admin",
      "display",
      "pharmacy",
    ]);
    // RC-1 T2 — 14 -> 15 rows and 29 -> 31 ticks: the flow lock lands in the TABLE (its module
    // already has one), ticked for the supervisor and the admin.
    // VD-1 T4 — 15 -> 16 rows and 31 -> 33 ticks: `opd.vitals.history.read` lands in the TABLE
    // (its module already has one), ticked for `vitals_desk` and `doctor`.
    expect(opdTable.rowCount).toBe(16);
    expect(opdTable.cells.size).toBe(16);
    expect(tablePairs(opdTable)).toHaveLength(33);

    expect(billingTable.roles).toEqual(["cashier", "billing_manager"]);
    // FIFTEEN rows yielding SIXTEEN permissions is the proof that the `/ .decide` shorthand was
    // EXPANDED rather than skipped. A parser that dropped it would report 15 and 15.
    expect(billingTable.rowCount).toBe(15);
    expect(billingTable.cells.size).toBe(16);
    expect(billingTable.cells.get("approvals.requests.read")).toEqual(["billing_manager"]);
    expect(billingTable.cells.get("approvals.requests.decide")).toEqual(["billing_manager"]);
    expect(tablePairs(billingTable)).toHaveLength(17);

    // PLAN 14 T2 / DD11 — the third table. ELEVEN rows, eleven permissions (no shorthand cell) and
    // TWENTY ticks: 11 for `materials_head`, 6 for `storekeeper`, 3 for `pharmacy`. The three
    // counts are pinned separately from the total because the total alone would survive a diff that
    // moved a tick from one role to another — and "who may sign the QC verdict" is exactly the cell
    // a well-meaning edit would move.
    // STORES S6a (#1116, decision 12): + the `accounts_officer` column — bills, payments prepare and record.
    // #1008 (WM-2 #983): + the `ward_incharge` column — the ward in-charge receives the par indent.
    // HK-2 (#974, decision 0086): + the `services_supervisor` column — the floor supervisor keeps the floor's
    // housekeeping store (stock.read and stock.receive: indent and receive, never issue).
    expect(materialsTable.roles).toEqual(["materials_head", "storekeeper", "pharmacy", "accounts_officer", "ward_incharge", "services_supervisor"]);
    // 14c first slice: +2 rows, +4 pairs (counts.manage to the head; counts.perform to all three).
    expect(materialsTable.rowCount).toBe(22); // PHARMACY P6 item merge: +1 row; parity P4: +3 rows; parity P3: +4 rows
    expect(materialsTable.cells.size).toBe(22);
    expect(tablePairs(materialsTable)).toHaveLength(43); // stage-all HK-2 (#974) +2; stage-all WM-1/WM-2 (#982 #983) +1; STORES S6a (#1116): +3, the accounts officer's bills.manage, payments.prepare and .record; PHARMACY P6 item merge: +1 (items.merge to the head); parity P4: +4 (returns.manage to the head and pharmacy; returns.approve and writeoffs.manage to the head); parity P3: +5 (bills.manage to the head and pharmacy; accept_difference, payments.prepare and .record to the head); parity P2: +2, materials.po.raise to the head and pharmacy; transfer screen: +1, pharmacy/materials.stock.receive
    expect(tablePairs(materialsTable).filter((p) => p.startsWith("materials_head/"))).toHaveLength(22); // PHARMACY P6 item merge: +1
    expect(tablePairs(materialsTable).filter((p) => p.startsWith("storekeeper/"))).toHaveLength(7);
    expect(tablePairs(materialsTable).filter((p) => p.startsWith("pharmacy/"))).toHaveLength(8);
    expect(tablePairs(materialsTable).filter((p) => p.startsWith("accounts_officer/"))).toHaveLength(3);
    expect(tablePairs(materialsTable).filter((p) => p.startsWith("services_supervisor/"))).toEqual(["services_supervisor/materials.stock.read", "services_supervisor/materials.stock.receive"]);
    expect(materialsTable.cells.get("materials.counts.manage")).toEqual(["materials_head"]);
    expect(materialsTable.cells.get("materials.counts.perform")).toEqual(["materials_head", "storekeeper", "pharmacy"]);
    // DD8's two-stage gate, as two cells: the storekeeper captures and does NOT sign the verdict.
    expect(materialsTable.cells.get("materials.grn.capture")).toEqual(["materials_head", "storekeeper"]);
    expect(materialsTable.cells.get("materials.grn.qc")).toEqual(["materials_head", "pharmacy"]);
    // The narrowest grant in the module: one action stops every location's stock of a batch.
    expect(materialsTable.cells.get("materials.recall.manage")).toEqual(["materials_head"]);

    // PLAN 15 T2 / DD14 — the fourth table. TWELVE rows, twelve permissions (no shorthand cell) and
    // THIRTY-TWO ticks. Per-role counts are pinned separately from the total for the materials reason,
    // which bites harder here: the total alone would survive a diff that moved `ot.gates.override`
    // from `surgeon` to `ot_incharge`, and that single tick is the difference between a two-key
    // clinical override and a list manager waving a gate through to start on time.
    expect(otTable.roles).toEqual([
      "ot_incharge", "surgeon", "anaesthetist", "ot_nurse", "recovery_nurse", "daycare_coordinator",
    ]);
    expect(otTable.rowCount).toBe(12);
    expect(otTable.cells.size).toBe(12);
    expect(tablePairs(otTable)).toHaveLength(32);
    expect(tablePairs(otTable).filter((p) => p.startsWith("ot_incharge/"))).toHaveLength(11);
    expect(tablePairs(otTable).filter((p) => p.startsWith("surgeon/"))).toHaveLength(4);
    expect(tablePairs(otTable).filter((p) => p.startsWith("anaesthetist/"))).toHaveLength(4);
    expect(tablePairs(otTable).filter((p) => p.startsWith("ot_nurse/"))).toHaveLength(4);
    expect(tablePairs(otTable).filter((p) => p.startsWith("recovery_nurse/"))).toHaveLength(3);
    expect(tablePairs(otTable).filter((p) => p.startsWith("daycare_coordinator/"))).toHaveLength(6);

    // ── The three separations DD14 exists for, as cells rather than as prose ──
    //
    // 1. The override is the two clinicians' and NOBODY else's — least of all the in-charge.
    expect(otTable.cells.get("ot.gates.override")).toEqual(["surgeon", "anaesthetist"]);
    // 2. The patient leaves from the bay: the person who scores her signs her out.
    expect(otTable.cells.get("ot.discharge")).toEqual(["ot_incharge", "recovery_nurse"]);
    // 3. `ot.definitions.manage` and `ot.bill.compose` appear in NO column of this table at all —
    //    they are `OT_PAIRS`, held by the MS and by `billing_manager`. A table cell for either
    //    would be the in-charge redefining the unit's scope or billing for its own list.
    expect(otTable.cells.get("ot.definitions.manage")).toBeUndefined();

    expect(pharmacyTable.roles).toEqual(["pharmacy", "pharmacy_assistant", "pharmacy_incharge"]); // P17: the pharmacist in charge's column
    expect(pharmacyTable.rowCount).toBe(33); // stage-all #1069 +1, pharmacy.items.approve (the in-charge's tick); SPEC #1070: +1, pharmacy.bills.correct; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +1, the in-charge's pharmacy.metrics.read; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; STAGE D4: +2, pharmacy.trays.check and .manage; STAGE D3: +2, pharmacy.coldchain.record and .manage; STAGE D2: +2, pharmacy.incidents.record and .review; STAGE D1: +2, pharmacy.adr.record and .manage; PHARMACY P6 (patient messages): +2, pharmacy.messages.consent and .manage; PHARMACY P6: +3, the cabinet's key, the witness and the licences; parity P5: +2, the in-charge's pharmacy.reports.read and .margin; parity P4: +2, the in-charge's materials.writeoffs.manage and materials.recall.manage; parity P3: +2, the in-charge's materials.payments.prepare and .record // P20: +1 // P2: +1, pharmacy.pharmacists.manage; P9: +1, pharmacy.register.read; P17: +1, read_sealed; P19: +2, retail.sell and retail.manage
    expect(pharmacyTable.cells.size).toBe(33); // stage-all #1069 +1; SPEC #1070: +1; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +1; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; STAGE D4: +2; STAGE D3: +2; STAGE D2: +2; STAGE D1: +2; PHARMACY P6 (patient messages): +2; PHARMACY P6: +3; parity P5: +2
    expect(tablePairs(pharmacyTable)).toHaveLength(46); // stage-all #1069 +1, pharmacy_incharge/pharmacy.items.approve; SPEC #1070: +2, pharmacy/ and pharmacy_incharge/pharmacy.bills.correct; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +1, pharmacy_incharge/pharmacy.metrics.read; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; STAGE D4: +4, the check ticks of pharmacy, the aide and the in-charge, the in-charge's manage tick; STAGE D3: +3, the record ticks of pharmacy and the aide, the in-charge's manage tick; STAGE D2: +4, the record ticks of pharmacy, the aide and the in-charge, the in-charge's review tick; STAGE D1: +3, pharmacy's and the in-charge's record ticks, the in-charge's manage tick; PHARMACY P6 (patient messages): +3, pharmacy's consent tick, the in-charge's consent and manage ticks; PHARMACY P6: +5, pharmacy's custody and witness ticks, the in-charge's custody, witness and licences ticks; parity P5: +2, the in-charge's reports and margin ticks; parity P4: +2, the in-charge's write-off and recall ticks; parity P3: +2, the in-charge's two payment ticks; P17: +2, the pharmacist in charge's two ticks; P19: +2; P20: +1
    expect(pharmacyTable.cells.get("pharmacy.downtime.enter")).toEqual(["pharmacy"]);
    expect(pharmacyTable.cells.get("pharmacy.retail.sell")).toEqual(["pharmacy"]);
    expect(pharmacyTable.cells.get("pharmacy.retail.manage")).toEqual(["pharmacy_incharge"]);
    expect(pharmacyTable.cells.get("pharmacy.register.read_sealed")).toEqual(["pharmacy_incharge"]);
    expect(pharmacyTable.cells.get("pharmacy.dispense.scheduled")).toEqual(["pharmacy"]);
    expect(pharmacyTable.cells.get("pharmacy.sale_items.manage")).toEqual(["pharmacy"]);
    expect(pharmacyTable.cells.get("pharmacy.sale_items.discount")).toEqual(["pharmacy_incharge"]); // owner 2026-10-02: the in-charge sets it, the counter does not
    expect(pharmacyTable.cells.get("pharmacy.pharmacists.manage")).toEqual(["pharmacy"]);
    expect(pharmacyTable.cells.get("pharmacy.register.read")).toEqual(["pharmacy", "pharmacy_incharge"]);
    expect(otTable.cells.get("ot.bill.compose")).toBeUndefined();

    // ── PLAN 17 T2 / DD16 — THE FIFTH TABLE, and the four separations it exists to show ──
    //
    // Fourteen rows rather than fifteen: `lab.reports.release_unpaid` appears in NO column,
    // because the role that holds it is `billing_manager` and a lab station column for it would be
    // the lab approving its own override.
    expect(labTable.rowCount).toBe(20); // LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; §13 walk 2026-09-28: +1, lab.reports.release_unpaid (lab_reception's tick); 17-E T6: +1, lab.instruments.operate; 17-E T1: +1, lab.instruments.manage; T2: +1, lab.instruments.read; T3: +1, lab.results.interface
    expect(labTable.roles).toEqual(["pathologist", "lab_technician", "phlebotomist", "lab_reception", "lab_bridge"]);
    expect(tablePairs(labTable)).toHaveLength(32); // LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; §13 walk 2026-09-28: +1, lab_reception/lab.reports.release_unpaid; 17-E T6: +1, lab.instruments.operate; 17-E T1: +1; T2: +1; T3: +1 (the bridge's second tick)
    expect(tablePairs(labTable).filter((p) => p.startsWith("pathologist/"))).toHaveLength(14); // LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; 17-E T1: +1
    expect(tablePairs(labTable).filter((p) => p.startsWith("lab_technician/"))).toHaveLength(7); // 17-E T6: +1, lab.instruments.operate
    expect(tablePairs(labTable).filter((p) => p.startsWith("phlebotomist/"))).toHaveLength(3);
    expect(tablePairs(labTable).filter((p) => p.startsWith("lab_reception/"))).toHaveLength(6); // §13 walk 2026-09-28: +1, lab.reports.release_unpaid

    // 1. The signature is the pathologist's alone. DD11's SoD is enforced per RESULT ROW as well,
    //    and the two controls are deliberate duplication on one risk: a technologist who could
    //    verify would make the row check the only thing between a keyed number and a signed report.
    expect(labTable.cells.get("lab.results.verify")).toEqual(["pathologist"]);
    // 2. THE COUNTER READS NO RESULT. Every `lab.results.*` string omits `lab_reception`, and this
    //    is the assertion that says so as a shape rather than as a promise in a comment.
    for (const permission of ["lab.results.enter", "lab.results.verify", "lab.results.read"]) {
      expect(labTable.cells.get(permission)).not.toContain("lab_reception");
    }
    // 3. The phlebotomist touches no result at all — the chair needs a name and a tube, never a
    //    number — and holds the ONLY `lab.collection.operate` cell.
    expect(labTable.cells.get("lab.collection.operate")).toEqual(["phlebotomist"]);
    expect(tablePairs(labTable).filter((p) => p.startsWith("phlebotomist/lab.results"))).toEqual([]);
    // 4. Releasing a held report is a decision to carry a receivable, and the DECISION is not the
    //    laboratory's. Since the owner's credit ruling (2026-09-28) it is the OWNER's approval
    //    (`lab_release_unpaid_owner`, checked in `assertReleaseApproval`). What the counter holds
    //    is the ACT on a granted approval — the §13 walk found that no role held both the release
    //    and the print it performs — so the separation is pinned where it lives: the counter holds
    //    the release cell, and never the power to decide an approval.
    expect(labTable.cells.get("lab.reports.release_unpaid")).toEqual(["lab_reception"]);
    expect(ROLE_MODEL.find((r) => r.roleKey === "lab_reception")!.permissions).not.toContain("approvals.requests.decide");
  });

  it("both README parsers THROW on a shape they do not recognise, never return []", () => {
    expect(() => permissionTables("no table here at all\n", "synthetic")).toThrow(/no .* table found/);
    expect(() =>
      permissionTables("| Permission | cashier |\n| `billing.invoice.issue` | ✓ |\n", "synthetic"),
    ).toThrow(/rather than a markdown separator/);
    expect(() =>
      permissionTables("| Permission | cashier |\n|---|---|\n| `billing.invoice.issue` | yes |\n", "synthetic"),
    ).toThrow(/neither a tick nor blank/);
    expect(() =>
      permissionTables("| Permission | cashier |\n|---|---|\n| billing.invoice.issue | ✓ |\n", "synthetic"),
    ).toThrow(/neither a backticked dotted permission/);
    expect(() =>
      permissionTables("| Permission | cashier |\n|---|---|\n| `billing.invoice.issue` | ✓ | x |\n", "synthetic"),
    ).toThrow(/columns against the header's/);
    // And the shorthand really does expand, rather than the real table merely happening to parse.
    const expanded = permissionTables(
      "| Permission | billing_manager |\n|---|---|\n| `approvals.requests.read` / `.decide` | ✓ |\n",
      "synthetic",
    );
    expect([...(expanded[0]?.cells.keys() ?? [])]).toEqual([
      "approvals.requests.read",
      "approvals.requests.decide",
    ]);
  });

  it("every model role resolves to a title, from OPD_ROLE_KEYS or from LOCAL_ROLE_TITLES", () => {
    const opdKeys = OPD_ROLE_KEYS.map((r) => r.key);
    const modelKeys = ROLE_MODEL.map((r) => r.roleKey);
    // The two sources are NOT nested sets, and this pins the measured difference in both
    // directions: six model roles come from the constant, three are declared locally, and four
    // constant entries are role keys with no permission column anywhere.
    expect(modelKeys.filter((k) => opdKeys.includes(k))).toEqual([
      "front_office",
      "front_office_supervisor",
      "vitals_desk",
      "doctor",
      "opd_admin",
      "display",
      // `OPD_ROLE_KEYS` declared these two all along — the `opd_visit` Class A policy names them.
      // Before the 2026-08-23 ruling they were the third and fourth entries of the list below:
      // role keys with a title and no permission column anywhere.
      "owner",
      "medical_superintendent",
      // Group C, 2026-08-26. `OPD_ROLE_KEYS` had declared it all along; it simply held no model row.
      "duty_manager",
    ]);
    // Group A's three are declared locally: none of them is an OPD station.
    // PLAN 14 / DD11 appends two: neither `materials_head` nor `storekeeper` is an OPD station, so
    // neither belongs in `OPD_ROLE_KEYS` — a store is not a consulting room.
    expect(modelKeys.filter((k) => !opdKeys.includes(k))).toEqual([
      // FD-30 — the OPD-door scribe is declared LOCALLY and deliberately not in `OPD_ROLE_KEYS`:
      // that constant is the set the `opd_visit` workflow definition names in its Class A policy,
      // and the scribe is a station on the road, not a signatory to the policy.
      "opd_scribe",
      "opd_slip_desk", // CONSULTED ON PAPER — the slip desk (owner ruling 2026-10-06, B)
      "pharmacy", "cashier", "billing_manager",
      // OWNER RULING 2026-08-29 — `staff_auditor` is declared locally: it is not an OPD station, it
      // is a governance seat, held by ONE person by design (DD14). This list is in ROLE_MODEL
      // order, and the role is registered directly after `duty_manager`.
      "security_guard", // PASSES E1.3 — declared locally: a ward door is not an OPD station
      "staff_auditor",
      "tariff_editor", "membership_admin", "mrd_officer",
      "biomedical_engineer", "materials_head", "storekeeper",
      // PLAN 15 / DD14 appends six: a theatre is not a consulting room either, and `surgeon` and
      // `anaesthetist` in particular are NOT `doctor` — `doctor` is an OPD station key, these two
      // are what `signIn` and `overrideGate` match on.
      "ot_incharge", "surgeon", "anaesthetist", "ot_nurse", "recovery_nurse", "daycare_coordinator",
      // PLAN 17 T2 / DD16 appends four: a bench is not a consulting room, and `pathologist` in
      // particular is NOT `doctor` — `doctor` is an OPD station key, and this one is what the
      // `lab_item` definition's `verify` transition matches on.
      "pathologist", "lab_technician", "phlebotomist", "lab_reception",
      "radiologist", "radiographer", "radiology_receptionist",
      "radiology_nurse", // 18-S RS5 — the prep & safety bay's nurse
      "pcpndt_incharge",
      "radiation_safety_officer", // PLAN 18c T1 — the RSO, a statutory seat and not a station
      "modality_bridge", // PLAN 18b T1 — the machine account
      "lab_bridge", // PLAN 17-E T2 — the analyser bridge
      // PLAN 16c T1 appends the dispensing aide.
      "pharmacy_assistant",
      // PHARMACY P17 appends the pharmacist in charge.
      "pharmacy_incharge",
      // PHARMACY STAGE D5 appends the antimicrobial steward.
      "antimicrobial_steward",
      // 18-S RS8b appends the radiology resident.
      "radiology_resident",
      // STAFF ATTENDANCE appends the Attendance Committee.
      "attendance_committee",
      // COPILOT LEDGER E0.1 appends the steward and `admin`.
      "quality_manager",
      "admin",
      // #618 / DECISION 0053 — the Pharmacology reviewer, appended. Grants and no holders.
      "pharmacology_reviewer",
      // STORES S1 (#1111, decision 0099) — the two department-scoped Stores roles, appended. Grants and no holders.
      "department_store_incharge",
      "department_head",      // STORES S2a (#1112) — the night store's nursing supervisor and the audit pack's seat, appended. Grants and no holders.
      // (stage-all) STORES S2a/S2b/S2c's `nursing_supervisor`, `support_staff` and `security_guard` are the IPD train's rows.
      "stores_auditor",
      "accounts_officer", // STORES S4a (#1114) — the accounts seat, appended. A grant and no holders.
      "purchase_officer", // STORES S5a (#1115) — the Stores buyer, appended. A grant and no holders.
      // E0.1 TASK ENGINE appends the two service roles.
      "support_staff",
      "services_supervisor",
      // HK-1 (#973) — infection control.
      "infection_control",
      // E1.5 MAINTENANCE appends the engineering technicians.
      "maintenance_staff",
      // DIET E4.4 appends the dietician and the kitchen staff.
      "dietician",
      "kitchen_staff",
      // CN-1 CANTEEN appends the canteen cashier and manager.
      "canteen_cashier",
      "canteen_manager",
      // IPD NURSING E4.1 appends the three ward nursing roles.
      "ward_nurse", "nursing_supervisor", "nursing_superintendent",
      // WM-1 (#982) — the ward in-charge and the student nurse, appended. Grants and no holders.
      "ward_incharge", "student_nurse",
      // WM-2 (#983) — the agency nurse, appended. Grants and no holders.
      "agency_nurse",
      "er_nurse",
      // ER lane 9 review (#894) appends the ER waiting-area TV.
      "waiting_display",
      // ICU IC-1 (#984) appends the intensivist and the ICU in-charge.
      "intensivist", "icu_incharge",
      "hr_payroll", // ATTENDANCE REGISTER (#1175) — HR & payroll, appended. A grant and no holders.
      "hr_head", // HR-0 (#1178) — the HR head, appended. A grant and no holders.
      "grievance_committee", // HR-6 (#1184) — the Grievance Committee, appended. A grant and no holders.
      "posh_internal_committee", // HR-6 (#1184) — the POSH Internal Committee, appended. A grant and no holders.
      "disciplinary_authority", // HR-6 (#1184, amended 2026-12-11) — the disciplinary authority, appended. A grant and no holders.
      "staff_health_doctor", // HR-7 (#1185) — the staff health doctor, appended. A grant and no holders.
    ]);
    // `nurse` is now the ONLY constant entry with no permission column anywhere — `duty_manager`
    // left this list on 2026-08-26 when Group C gave it one.
    expect(opdKeys.filter((k) => !modelKeys.includes(k))).toEqual(["nurse"]);
    // The UNION covers the model exactly, and neither source shadows the other.
    expect(Object.keys(LOCAL_ROLE_TITLES).sort()).toEqual([
      "anaesthetist", "billing_manager", "biomedical_engineer", "cashier", "daycare_coordinator",
      "materials_head", "membership_admin", "mrd_officer", "ot_incharge", "ot_nurse", "pharmacy",
      // OWNER RULING 2026-08-29 — this list is SORTED, so `staff_auditor` lands between the
      // recovery nurse and the storekeeper. It is a governance seat with one holder, not a station.
      // PLAN 17 T2 / DD16 — this list is SORTED, so the lab's four land in three separate places.
      "lab_reception", "lab_technician", "pathologist", "phlebotomist",
      // PLAN 18a T2 — the four radiology roles. `.sort()` on both sides, so the source order here
      // is irrelevant; they are grouped for a reader rather than for the comparison.
      "radiologist", "radiographer", "radiology_receptionist", "pcpndt_incharge", "modality_bridge",
      "radiology_nurse", // 18-S RS5 — the prep & safety bay's nurse
      // PLAN 18c T1 — the RSO.
      "radiation_safety_officer",
      "lab_bridge", // PLAN 17-E T2 — the analyser bridge
      "recovery_nurse", "security_guard", "staff_auditor", "storekeeper", "surgeon", "tariff_editor",
      "pharmacy_assistant",
      "pharmacy_incharge", // P17
      "antimicrobial_steward", // PHARMACY STAGE D5 — a governance seat held beside a clinical role
      "radiology_resident", // 18-S RS8b — signs for a consultant's co-sign
      "dietician", "kitchen_staff", // DIET E4.4 (#736); `.sort()` places them
      "canteen_cashier", "canteen_manager", // CN-1 CANTEEN (#977); `.sort()` places them
      "infection_control", // HK-1 (#973) — checks terminal cleans
      "er_nurse", // ER lane 1 (#808); `.sort()` places it
      "waiting_display", // ER lane 9 review (#894) — the ER waiting-area TV; `.sort()` places it
      "intensivist", "icu_incharge", // ICU IC-1 (#984); `.sort()` places them
      "attendance_committee", // STAFF ATTENDANCE (owner 2026-10-09) — reads everyone's attendance; `.sort()` places it
      "opd_scribe", // FD-30 — the OPD-door transcription seat; `.sort()` places it, not this line
      "opd_slip_desk", // CONSULTED ON PAPER — the slip desk (owner ruling 2026-10-06, B)
      "quality_manager", "admin", // COPILOT LEDGER E0.1 (decision 0064)
      "pharmacology_reviewer", // #618 / decision 0053 — signs the CRK formulary
      "department_store_incharge", "department_head", // STORES S1 (#1111) — the department-scoped Stores roles
      "stores_auditor", // STORES S2a (#1112) — the audit pack's seat (its nursing_supervisor, support_staff, security_guard are the IPD train's)
      "accounts_officer", // STORES S4a (#1114) — the accounts seat
      "purchase_officer", // STORES S5a (#1115) — the Stores buyer
      "support_staff", "services_supervisor", // E0.1 TASK ENGINE (issue #713)
      "maintenance_staff", // E1.5 MAINTENANCE (issue #722)
      "ward_nurse", "nursing_supervisor", "nursing_superintendent", // IPD NURSING E4.1 (#733)
      "ward_incharge", "student_nurse", // WM-1 (#982)
      "agency_nurse", // WM-2 (#983)
      "hr_payroll", // ATTENDANCE REGISTER (#1175) — HR & payroll
      "hr_head", // HR-0 (#1178) — the HR head
      "grievance_committee", // HR-6 (#1184) — the Grievance Committee
      "posh_internal_committee", // HR-6 (#1184) — the POSH Internal Committee
      "disciplinary_authority", // HR-6 (#1184, amended 2026-12-11) — the disciplinary authority
      "staff_health_doctor", // HR-7 (#1185) — the staff health doctor
    ].sort());
    expect(Object.keys(LOCAL_ROLE_TITLES).filter((k) => opdKeys.includes(k))).toEqual([]);
    for (const key of modelKeys) expect(roleTitle(key).length).toBeGreaterThan(0);
    expect(() => roleTitle("no_such_role")).toThrow(/resolves to no title/);
  });
});

describe("seed:roles — the reachability invariant (V1, V2)", () => {
  it("OWNER RULING 2026-09-28: the Medical Superintendent holds `auth.break_glass.use`, and no other model role does", () => {
    const holders = ROLE_MODEL.filter((r) => r.permissions.includes("auth.break_glass.use")).map((r) => r.roleKey);
    expect(holders).toEqual(["medical_superintendent"]);
  });

  it("OWNER RULING 2026-09-30: the two front-desk roles hold `billing.dues.patient.read` and NOT `billing.invoice.read`", () => {
    const holders = ROLE_MODEL.filter((r) => r.permissions.includes("billing.dues.patient.read")).map((r) => r.roleKey);
    expect(holders).toEqual(["front_office", "front_office_supervisor"]);
    for (const roleKey of holders) {
      const role = ROLE_MODEL.find((r) => r.roleKey === roleKey)!;
      expect({ roleKey, invoiceRead: role.permissions.includes("billing.invoice.read") }).toEqual({ roleKey, invoiceRead: false });
    }
  });

  it("V1: every granted string is DECLARED by an installed manifest", () => {
    const declared = new Set(installedRegistry().allPermissions());
    const undeclared: string[] = [];
    for (const role of ROLE_MODEL) {
      for (const permission of role.permissions) {
        if (!declared.has(permission)) undeclared.push(`${role.roleKey}/${permission}`);
      }
    }
    for (const grant of GRANTED_BY_OTHER_SEEDS) {
      for (const permission of grant.permissions) {
        if (!declared.has(permission)) undeclared.push(`${grant.roleKey}/${permission}`);
      }
    }
    // A string no manifest declares is a permission `grantPermissionToRole` refuses outright and
    // therefore a grant that can never exist — a typo the seed would only find at run time, on a
    // live box, halfway through.
    expect(undeclared.sort()).toEqual([]);
  });

  it("V2: every declared permission is held by a role, or named as not yet modelled", () => {
    const declared = installedRegistry().allPermissions();
    const held = new Set(heldPermissions());
    const notYetModelled = new Set(NOT_YET_MODELLED.map((n) => n.permission));
    const orphans = declared.filter((p) => !held.has(p) && !notYetModelled.has(p)).sort();
    // The invariant. It fails the build the day a module adds a permission and forgets the role
    // model, which is the failure mode that produced MAJOR 4 twice.
    expect(orphans).toEqual([]);
  });

  it("V2: the not-yet-modelled list is disjoint from the grants, and every entry carries its reason", () => {
    const held = new Set(heldPermissions());
    const declared = new Set(installedRegistry().allPermissions());
    // A permission may not be both granted and recorded as unmodelled: that list is where a gap
    // is written down, never where an orphan is hidden.
    expect(NOT_YET_MODELLED.map((n) => n.permission).filter((p) => held.has(p))).toEqual([]);
    expect(NOT_YET_MODELLED.map((n) => n.permission).filter((p) => !declared.has(p))).toEqual([]);
    expect(new Set(NOT_YET_MODELLED.map((n) => n.permission)).size).toBe(NOT_YET_MODELLED.length);
    // The REASONS are asserted present, not merely the names. A list of bare strings is an
    // exceptions list wearing a different label, and "unreachable on purpose" is a different
    // claim from "no owner ruling exists yet".
    for (const entry of NOT_YET_MODELLED) {
      expect(entry.reason.length).toBeGreaterThan(20);
    }
    expect(NOT_YET_MODELLED.map((n) => n.permission).sort()).toEqual([
      // `approvals.requests.create` LEFT on 2026-09-02: the owner ruled it onto `lab_reception`
      // (Plan 17c §7) — the counter asks, the billing manager decides.
      // `approvals.types.manage` LEFT on 2026-08-26 (Group A → `owner`), and the five `tariff.*`
      // strings left with it. That is eight departures in one commit; the census above is what
      // proves they went somewhere rather than merely stopping being counted.
      //
      // Of Plan 09 / DD18's ten, only `membership.catalog.manage` remains — and its reason CHANGED
      // rather than persisted: it is now "guards no route in the tree", a measurement, where its
      // two siblings left because they guard live routes and gained `membership_admin`. The seven
      // `partners.*` still guard lanes that ship structurally OFF pending the owner's O-8 ruling.
      "membership.catalog.manage",
      // PLAN 17 PHASE 0 T5 — the envelope's four, all unheld on purpose (§8.11). No manifest
      // claims an order kind yet, so `placeOrder` refuses everything with `unknown_kind` and there
      // is no route any of these could guard. 17 and 18a grant them beside their own kind
      // permission, which is the first moment either half means anything.
      "orders.read.restricted",
      "partners.agreement.manage",
      "partners.attribution.issue",
      "partners.counterparty.manage",
      "partners.ledger.read",
      "partners.pnl.read",
      "partners.receivable.operate",
      "partners.statement.import",
      // `patients.confidential.write` and `patients.deceased.write` were here for ONE DAY. 22c-A
      // put them here because the phase that removed the power from `patients.update` must not hand
      // it straight back; the owner ruled the next day and both went to `mrd_officer`. What stays
      // is `confidential.read`, and the distinction is worth keeping in view: this list now holds
      // the question "who may SEE a confidential record", which nobody has answered, and no longer
      // the question "who may MAKE one", which somebody has.
      "patients.confidential.read",
      // `staff.reports.drill` LEFT this list on 2026-08-29, one day after it joined it: the owner
      // named who may open patient rows from a colleague's shift, and it is `staff_auditor` — a
      // role of its own, held by one person. It is the shortest stay any entry has had, and it is
      // what this list is FOR: a permission parked here with a reason, until somebody rules.
      // `patients.merge` LEFT on 2026-08-26 — not because a ruling arrived (it had one) but
      // because `seed:patients` finally registered `patient_merge`, so the grant means something.
      // The four `workflow.definitions.*` strings left this list on 2026-08-23 — see
      // WORKFLOW_RULING_PAIRS. The four instance strings below stay, and their reason is now
      // "no live path traverses that controller" rather than "no ruling exists yet".
      "workflow.instances.read",
      "workflow.instances.remediate",
      "workflow.instances.start",
      "workflow.instances.transition",
    ]);
  });
});

describe("seed:roles — README parity, cell for cell (V3)", () => {
  it("V3: the four tables and the model agree over the table-derived subset, both directions", () => {
    const fromReadme = [
      ...tablePairs(opdTable), ...tablePairs(billingTable), ...tablePairs(materialsTable),
      ...tablePairs(otTable), ...tablePairs(labTable), ...tablePairs(radiologyTable),
      ...tablePairs(pharmacyTable),
    ].sort();
    const fromModel = modelPairs().filter((pair) => !NON_TABLE_PAIRS.includes(pair));
    // 46 until Plan 14 T2 added the twenty ticks of the materials table; 66 until Plan 15 T2 added
    // the thirty-two of the OT table.
    // 98 until Plan 17 T2 added the twenty-six ticks of the lab table.
    // 124 until Plan 18a T2 added the radiology table's ticks.
    // 126 since RC-1 T2 — the flow lock's two ticks in the OPD table.
    // 128 since VD-1 T4 — `opd.vitals.history.read`'s two ticks. NOT an RC-2 delta: this counts
    // README TABLE pairs, and `membership.instrument.enrol` is in no table. Corrected here only
    // because a50e68a moved the `opdTable` pins and not this base derived from them.
    // 129 since 17-E T1 — `lab.instruments.manage`'s single tick, the pathologist's alone.
    // 130 since 17-E T2 — `lab.instruments.read`'s single tick, the bridge's alone.
    // 131 since 17-E T3 — `lab.results.interface`, the bridge's second and last.
    expect(fromReadme).toHaveLength(157 + tablePairs(radiologyTable).length + tablePairs(pharmacyTable).length); // stage-all HK-2 (#974) +2; stage-all WM-1/WM-2 (#982 #983) +1; STORES S6a (#1116): +3, the materials table's accounts_officer column; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; §13 walk 2026-09-28: 149 -> 150, lab_reception's release_unpaid tick; PHARMACY P6 item merge: 148 -> 149, the head's materials.items.merge tick; parity P4: 144 -> 148, the four new ticks in the materials table; transfer screen: 136 -> 137, pharmacy's materials.stock.receive tick; 14c first slice: 132 -> 136, the four counts ticks in the materials table; 17-E T6: 131 -> 132, lab_technician's lab.instruments.operate tick
    // Direction 1: nothing the README ticks is missing from the model.
    expect(fromReadme.filter((p) => !fromModel.includes(p))).toEqual([]);
    // Direction 2: nothing the model grants from a table is missing from that table.
    expect(fromModel.filter((p) => !fromReadme.includes(p))).toEqual([]);
    expect(fromModel).toEqual(fromReadme);
  });

  it("V3: the rulings' seventy-four pairs are exactly the model's non-table rows, with every README prose line quoted", () => {
    const fromReadme = new Set([
      ...tablePairs(opdTable), ...tablePairs(billingTable), ...tablePairs(materialsTable),
      ...tablePairs(otTable), ...tablePairs(labTable), ...tablePairs(radiologyTable),
      ...tablePairs(pharmacyTable),
    ]);
    const nonTable = modelPairs().filter((pair) => !fromReadme.has(pair));
    // This is the leg that stops the subset scoping above becoming a hole: a model row that is
    // neither table-derived nor one of the three rulings' twenty-five pairs fails HERE.
    expect(nonTable).toEqual([...NON_TABLE_PAIRS].sort());
    // STILL 55 after Plan 14, and that is the assertion rather than an oversight: materials' twenty
    // grants are TABLE-derived (DD11 ruled the third table in), so a phase that added eleven
    // permissions and two roles added NOTHING to this list. A materials pair appearing here would
    // mean the README table and the model had drifted.
    // 55 → 58 after Plan 15: THIRTY-TWO of the OT's thirty-five grants are TABLE-derived (DD14 ruled
    // the fourth table in) and exactly three are not — `medical_superintendent`'s two definition
    // strings and `billing_manager`'s `ot.bill.compose`, held by roles that pre-date the module and
    // have no column in it. An `ot_incharge` or `surgeon` pair appearing here would mean the README
    // table and the model had drifted.
    // 58 → 60 after Plan 07c T9: the two `staff.reports.read` grants. There is no fifth table
    // (see `STAFF_REPORT_PAIRS`) — one granted string across two pre-existing roles is a sentence,
    // not a grid, and the sentence is owner ruling O-2.
    // 60 -> 61 after Plan 07d T5: `doctor/tariff.read` (DD6). A tariff string held by an OPD role
    // belongs to neither README table by construction.
    // 61 -> 70 after the 2026-08-29 owner rulings: `staff_auditor`'s two and the seven that let a
    // `billing_manager` cover a locked-out counter (07b O-1).
    // 70 -> 72 with the LAST ruling of that same day, taken on the deployed system: the two
    // privacy-write strings 22c-A shipped unheld, now `mrd_officer`'s.
    // 72 -> 106 with Plan 17 T2's thirty-four: the kernel's three `orders.*` strings granted for
    // the first time, the lab strings held by four roles that pre-date the module, and
    // `lab_reception`'s counter grants. See `LAB_PAIRS` for why each group is not a table row.
    // 106 -> 119 with Plan 18a T2's thirteen: the four new roles' kernel `orders.*` and the
    // receptionist's counter set, plus this phase's own strings held by `doctor` and
    // `billing_manager`, which are not columns in the radiology table. See `RADIOLOGY_PAIRS`.
    // 132 -> 134 with FD-25's two: the cashier's seat (owner ruling 2026-09-04), CASHIER_SEAT_PAIRS.
    // It was 136 briefly — two further pairs were granted beyond the ruling and close pass 1 removed
    // them. Measured at 134, never derived from either number.
    expect(NON_TABLE_PAIRS).toHaveLength(684); // stage-all MEDICAL CAMPS part 2 (#1156) +2; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all ATTENDANCE REGISTER (#1175) +1, ATTENDANCE_REGISTER_PAIRS; stage-all MEDICAL CAMPS (#1156) +13; stage-all CATALOGUE_PAIRS (#1069) +1, PHARMACY_DISPLAY_PAIRS (#1068) +1; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +21; stage-all CN-1 (#977) +7; stage-all ICU IC-1 (#984) +19; stage-all WM-1/WM-2 (#982 #983) +18; stage-all (main + IPD/ER train): 314 + 277 // #1065 (ruling 0097): +1, PHARMACY_EXCEPTIONS_PAIRS; STORES S7 (#1117): +1, STORES_PLANNER_PAIRS; STORES S6b (#1116): +1, STORES_TAX_PAIRS; STORES S6a (#1116): +7, STORES_PAYING_PAIRS (the three materials.* grants are table cells); STORES S5b (#1115): +5, STORES_AWARD_PAIRS; STORES S5a (#1115): +9, STORES_BUYING_PAIRS; STORES S4b (#1114): +4, STORES_CONDEMN_PAIRS; STORES S4a (#1114): +8, STORES_ASSETS_PAIRS; STORES S3 (#1113): +8, STORES_TOWER_PAIRS; STORES S2c (#1119): +3, STORES_GATEPASS_PAIRS; STORES S2b (#1112): +1, STORES_CUSTODY_PAIRS; STORES S2a (#1112): +8, STORES_TICKETS_PAIRS; STORES S1 (#1111): +4, STORES_PAIRS; CRK FORMULARY (#618, decision 0053): +2, FORMULARY_PAIRS; OWNER RULING 2026-10-15 (#581), read off the failing run: -3, the admin and duty_manager halt pairs removed; COPILOT HALT #581 (DECIDED 2026-10-14), read off the failing run: +4, three medical_superintendent pairs and quality_manager/copilot.halt.clear; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +4, HOSPITAL_NUMBERS_PAIRS; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +8, COPILOT_HALT_PAIRS + duty_manager/copilot.health.read; COPILOT LEDGER E0.1: +3, COPILOT_HEALTH_PAIRS; STAFF ATTENDANCE (owner 2026-10-09), read off the failing run: +3, ATTENDANCE_PAIRS; NICKNAME UNDO (owner 2026-10-09), read off the failing run: +1, NICKNAME_UNDO_PAIRS; CONSULTED ON PAPER (owner 2026-10-06), read off the failing run: +10, PAPER_CONSULT_PAIRS; 20-U U6, read off the failing run: +1, ROSTER_FLAGS_PAIRS; 20-U U5a, read off the failing run: +5, ROSTER_BOARD_PAIRS; MONOGRAPH REVIEW (owner 2026-10-02): +1; OWNER RULINGS 2026-09-30 (money): +2, DISCOUNT_PAIRS; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +2, FRONT_DESK_DUES_PAIRS;  TRAIN ux-train 2026-09-29: BREAK-GLASS (owner ruling 2026-09-28) +1, re-read off the failing run; STAGE D4: +4, TRAYS_PAIRS; 18-S RS5: +2, radiologist/approvals.requests.read and .decide in RADIOLOGY_PAIRS; 18-S RS3: +1, display/radiology.display.read in RADIOLOGY_PAIRS; STAGE D5: +3, STEWARD_PAIRS; GAP A3b: +1, PHARMACY_CREDIT_PAIRS; STAGE D3: +2, COLDCHAIN_PAIRS; STAGE D2: +2, INCIDENTS_PAIRS; STAGE D1: +2, ADR_PAIRS; PHARMACY P6 (patient messages): +1, PATIENT_MESSAGES_PAIRS; PHARMACY P6: +4, CONTROLLED_PAIRS; parity P5 (Tally): +2, PHARMACY_TALLY_PAIRS; parity P5: +5, PHARMACY_REPORTS_PAIRS; approvals spine (MERGE 2026-09-21, read off the red run): +4, APPROVALS_SPINE_PAIRS; PHASE R (R1): +4, ROSTER_PAIRS; OPD day report: +3, OPD_DAY_REPORT_PAIRS; P19: +3, RETAIL_PAIRS; P17: +4, H1_SEALED_PAIRS; P5: +2, PHARMACY_REFUND_PAIRS; FD-31: +1; FD-30: +15, SCRIBE_PAIRS (the scribe’s 14 + the doctor’s draft key); FD-27: +2, PAPER_REPRINT_PAIRS — the fresh answer FD-25 close pass 1 said this seat would need; FD-25 close pass 1: -2, the two `cashier/opd.visits.*` pairs granted beyond the owner's ruling and removed; 17c owner ruling: +1 (lab_reception/approvals.requests.create); 16c T1: +10, PHARMACY_PAIRS // MERGE 2026-09-15: measured from the failing run
    expect(nonTable.filter((p) => p.includes("/materials."))).toEqual([]);
    // AMENDED BY PLAN 17 T2 — the guard was written as "no pair whose ROLE is an OT role", and that
    // stopped being the right claim the moment `surgeon` and `ot_incharge` gained lab strings for
    // the pre-op panel. What it is actually for is OT-TABLE drift: an `ot.*` grant to a role with a
    // column in that table must be table-derived, or the README and the model have parted company.
    // Narrowing it to the PERMISSION keeps exactly that check and stops it failing on a grant from
    // another module — which is the difference between a guard and a tripwire nobody may cross.
    const otTableRoles = new Set(otTable.roles);
    expect(nonTable.filter((p) => {
      const [role, permission] = p.split("/");
      return permission?.startsWith("ot.") === true && otTableRoles.has(role ?? "");
    })).toEqual([]);
    // Plan 15 / DD14's own source sentence, held to exactly the standard of the nine below.
    expect(readme).toContain(OT_README_PROSE);
    expect(readme).toContain(PHARMACY_README_PROSE);
    expect(readme).toContain(PHARMACY_REFUND_README_PROSE);
    expect(readme).toContain(H1_SEALED_README_PROSE);
    expect(readme).toContain(RETAIL_README_PROSE);
    // Plan 07c / DD14's own source sentence, held to exactly the standard of the nine below.
    expect(readme).toContain(STAFF_REPORT_README_PROSE);
    // Plan 07d / DD6's own source sentence, held to exactly the standard of the ten below.
    expect(readme).toContain(DOCTOR_TARIFF_README_PROSE);
    // The two 2026-08-29 owner rulings, held to exactly the standard of the eleven below.
    expect(readme).toContain(STAFF_AUDITOR_README_PROSE);
    expect(readme).toContain(COUNTER_COVER_README_PROSE);
    // FD-25's own source sentence, held to exactly the standard of the twelve below.
    expect(readme).toContain(CASHIER_SEAT_README_PROSE);
    // Plan 13 / DD14's own source sentence, held to exactly the standard of the eight below.
    expect(readme).toContain(RESOURCES_README_PROSE);
    // Plan 16a / DD10's own source sentence, held to exactly the standard of the seven below.
    expect(readme).toContain(FORMULARY_README_PROSE);
    expect(readme).toContain(MONOGRAPH_README_PROSE);
    expect(readme).toContain(CRK_FORMULARY_README_PROSE);
    // Group B's own source sentence, held to the same standard as the six below.
    expect(readme).toContain(GROUP_B_README_PROSE);
    // The merge lane's own source sentence, held to the same standard as the five below.
    expect(readme).toContain(MERGE_LANE_README_PROSE);
    // The Group A ruling's own source sentence, held to the same standard as the four below.
    expect(readme).toContain(GROUP_A_README_PROSE);
    // The Group C ruling's own source sentence, held to the same standard as the three below.
    expect(readme).toContain(GROUP_C_README_PROSE);
    // The workflow ruling's own source sentence, held to the same standard as ruling 7's below.
    expect(readme).toContain(WORKFLOW_RULING_README_PROSE);
    // The reason those eight exist, located in the shipped README rather than paraphrased. The
    // ruling transcribes a stated intent; if the sentence goes, the transcription is unsourced.
    expect(readme).toContain(RULING_7_README_PROSE);
    // PLAN 09 / DD18, held to exactly the same standard as the two above: the grants are
    // authorised by a sentence in the shipped README, quoted here rather than paraphrased.
    expect(readme).toContain(PLAN_09_README_PROSE);
    // RC-2 T4's enrol/apply split, its OWN sentence rather than an edit to Plan 09's — that one
    // counts Plan 09's strings and is still true.
    expect(readme).toContain(RC2_ENROL_README_PROSE);
    // The 2026-09-02 owner ruling's own sentence (Plan 17c §7), held to the same standard.
    expect(readme).toContain(LAB_RELEASE_REQUEST_README_PROSE);
    // The 2026-09-14 horizon ruling's own sentence, held to the same standard as the four above.
    expect(readme).toContain(HISTORY_HORIZON_README_PROSE);
    // The 2026-09-19 OPD day report ruling's own sentence.
    expect(readme).toContain(OPD_DAY_REPORT_README_PROSE);
    // The 2026-10-09 nickname-undo ruling's own sentence.
    expect(readme).toContain(NICKNAME_UNDO_README_PROSE);
    // The 2026-10-06 paper-consultation ruling's own sentence.
    expect(readme).toContain(PAPER_CONSULT_README_PROSE);
    // Phase R's own sentence.
    expect(readme).toContain(ROSTER_README_PROSE);
    expect(readme).toContain(ROSTER_BOARD_README_PROSE);
    expect(readme).toContain(ROSTER_FLAGS_README_PROSE);
    expect(readme).toContain(ATTENDANCE_README_PROSE);
    expect(readme).toContain(ATTENDANCE_REGISTER_README_PROSE);
    expect(readme).toContain(HR_STAFF_README_PROSE);
    expect(readme).toContain(HR_CASES_README_PROSE);
    expect(readme).toContain(HR_OCCHEALTH_README_PROSE);
    expect(readme).toContain(STORES_README_PROSE);
    expect(readme).toContain(STORES_TICKETS_README_PROSE);
    expect(readme).toContain(STORES_CUSTODY_README_PROSE);
    expect(readme).toContain(STORES_GATEPASS_README_PROSE);
    expect(readme).toContain(STORES_TOWER_README_PROSE);
    expect(readme).toContain(STORES_ASSETS_README_PROSE);
    expect(readme).toContain(STORES_CONDEMN_README_PROSE);
    expect(readme).toContain(STORES_BUYING_README_PROSE);
    expect(readme).toContain(STORES_AWARD_README_PROSE);
    expect(readme).toContain(STORES_PAYING_README_PROSE);
    expect(readme).toContain(STORES_TAX_README_PROSE);
    expect(readme).toContain(STORES_PLANNER_README_PROSE);
    for (const line of CAMPS_README_PROSE) expect(readme).toContain(line);
    expect(readme).toContain(COPILOT_HEALTH_README_PROSE);
    expect(readme).toContain(LAB_METRICS_README_PROSE);
    for (const line of HOSPITAL_NUMBERS_README_PROSE) expect(readme).toContain(line);
    expect(readme).toContain(TASKS_README_PROSE);
    expect(readme).toContain(BMW_README_PROSE);
    expect(readme).toContain(LINEN_README_PROSE);
    expect(readme).toContain(LD1_README_PROSE);
    expect(readme).toContain(LD2_README_PROSE);
    expect(readme).toContain(HOUSEKEEPING_README_PROSE);
    expect(readme).toContain(HK1_README_PROSE);
    expect(readme).toContain(MAINTENANCE_README_PROSE);
    expect(readme).toContain(TRANSPORT_README_PROSE);
    expect(readme).toContain(DIET_README_PROSE);
    expect(readme).toContain(CANTEEN_README_PROSE);
    expect(readme).toContain(ER_README_PROSE);
    expect(readme).toContain(ER_WALL_README_PROSE);
    expect(readme).toContain(ER_TRIAGE_README_PROSE);
    expect(readme).toContain(ER_CARE_README_PROSE);
    expect(readme).toContain(ER_WAITING_README_PROSE);
    expect(readme).toContain(ER_MLC_README_PROSE);
    expect(readme).toContain(ER_DISPO_README_PROSE);
    expect(readme).toContain(ER_BILL_README_PROSE);
    expect(readme).toContain(ER_CODES_README_PROSE);
    expect(readme).toContain(ER_MCI_README_PROSE);
    expect(readme).toContain(ICU_README_PROSE);
    expect(readme).toContain(COPILOT_HALT_README_PROSE);
    expect(readme).toContain(IPD_BEDS_README_PROSE);
    expect(readme).toContain(IPD_ADMIT_README_PROSE);
    expect(readme).toContain(PASSES_README_PROSE);
    expect(readme).toContain(IPD_CHARGES_README_PROSE);
    expect(readme).toContain(IPD_PAYER_README_PROSE);
    expect(readme).toContain(IPD_TRANSFER_README_PROSE);
    expect(readme).toContain(IPD_BILLDESK_README_PROSE);
    expect(readme).toContain(IPD_DISCHARGE_README_PROSE);
    expect(readme).toContain(IPD_FAMILY_README_PROSE);
    expect(readme).toContain(IPD_NURSING_README_PROSE);
    expect(readme).toContain(WARD_NURSES_README_PROSE);
    expect(readme).toContain(WARD_SAFETY_README_PROSE);
    expect(readme).toContain(IPD_ROUNDS_README_PROSE);
    expect(readme).toContain(IPD_EMAR_README_PROSE);
    expect(readme).toContain(APPROVALS_SPINE_README_PROSE);
    // Parity P5's two sentences: who reads the office's reports, and who reads the margin.
    expect(readme).toContain(PHARMACY_REPORTS_README_PROSE);
    expect(readme).toContain(PHARMACY_MARGIN_README_PROSE);
    expect(readme).toContain(PHARMACY_TALLY_README_PROSE);
    expect(readme).toContain(PHARMACY_EXCEPTIONS_README_PROSE);
    // Pharmacy P6's sentence: who witnesses at the cabinet without a key, and who records its licences.
    expect(readme).toContain(CONTROLLED_README_PROSE);
    // Pharmacy P6 (patient messages): the owner keeps the Messages side, because the owner contracts the provider.
    expect(readme).toContain(PATIENT_MESSAGES_README_PROSE);
    expect(readme).toContain(ADR_README_PROSE);
    expect(readme).toContain(INCIDENTS_README_PROSE);
    expect(readme).toContain(COLDCHAIN_README_PROSE);
    expect(readme).toContain(CATALOGUE_README_PROSE);
    expect(readme).toContain(PHARMACY_DISPLAY_README_PROSE);
    expect(readme).toContain(STEWARD_README_PROSE);
    expect(readme).toContain(DISCOUNT_README_PROSE);
    expect(readme).toContain(TRAYS_README_PROSE);
    // The 2026-09-28 break-glass ruling's own sentence.
    expect(readme).toContain(BREAK_GLASS_README_PROSE);
    // The 2026-09-30 front-desk dues ruling's own sentence.
    expect(readme).toContain(FRONT_DESK_DUES_README_PROSE);
    // One person is never both keys: the witness grant goes wider than the key, never narrower.
    expect(modelPairs().filter((p) => p.endsWith("/pharmacy.ndps.custody"))).toEqual(["pharmacy/pharmacy.ndps.custody", "pharmacy_incharge/pharmacy.ndps.custody"]);
    // The margin never reaches the counter or the billing office (plan principle 3).
    expect(modelPairs().filter((p) => p.endsWith("/pharmacy.reports.margin"))).toEqual([
      "materials_head/pharmacy.reports.margin", "owner/pharmacy.reports.margin", "pharmacy_incharge/pharmacy.reports.margin",
    ]);
    // `vitals_desk` deliberately does NOT get `patients.register`: registration is the desk's
    // work and vitals record against a patient who already exists.
    expect(nonTable).not.toContain("vitals_desk/patients.register");
    // …and it does NOT get the membership three either, for the mirror-image reason: recognition
    // happens where the invoice is issued. DD18 mints as little authority as it can, and this is
    // the assertion that says so rather than leaving it to the reader to notice an absence.
    // 20-U U5a adds `roster.read` (the "who is on now" board) — a read of who to call, not a
    // membership or registration grant, so the point above still stands.
    expect(nonTable.filter((p) => p.startsWith("vitals_desk/"))).toEqual([
      "vitals_desk/opd.vitals.change_department",
      "vitals_desk/opd.vitals.change_doctor",
      "vitals_desk/patients.read",
      "vitals_desk/patients.update",
      "vitals_desk/roster.read",
    ]);
    // The ONE role that may approve a grace-honor is the one that approves every other billing
    // exception, and no role that can REQUEST one can also approve it.
    expect(nonTable.filter((p) => p.endsWith("/membership.grace_honor.approve"))).toEqual([
      "billing_manager/membership.grace_honor.approve",
    ]);
    expect(nonTable).not.toContain("billing_manager/membership.grace_honor.request");
  });
});

describe("seed:roles — executed against a database (V5)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  beforeAll(async () => {
    ({ db, teardown } = await setupTestDb());
  });
  beforeEach(async () => {
    await truncateAll(db);
  });
  afterAll(async () => {
    await teardown();
  });

  it("V5: is idempotent — the second run creates nothing, grants nothing, and still reports the census", async () => {
    const first = await seedRoles(db);
    // PLAN 17 T2 / DD16 — 25 -> 29 with the lab's four.
    // PLAN 18a T2 — 29 -> 33 with radiology's three and the PCPNDT in-charge.
    expect(first.roles.map((r) => r.created)).toEqual(Array(77).fill(true)); // stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all ATTENDANCE REGISTER (#1175) +1, hr_payroll; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +1; stage-all CN-1 (#977) +2; stage-all ICU IC-1 (#984) +2; stage-all WM-1/WM-2 (#982 #983) +3; stage-all (main + IPD/ER train): 55 + 11 - 3 shared keys // STORES S5a (#1115): 55 (purchase_officer); STORES S4a (#1114): 54 (accounts_officer); STORES S2c (#1119): 53 (security_guard); STORES S2b (#1112): 52 (support_staff); STORES S2a (#1112): 51 (nursing_supervisor, stores_auditor); STORES S1 (#1111): 49 (department_store_incharge, department_head); CRK FORMULARY (#618): 47 (pharmacology_reviewer); COPILOT LEDGER E0.1: 46 (quality_manager, admin); STAFF ATTENDANCE: 44 (attendance_committee); CONSULTED ON PAPER (owner 2026-10-06): 43 (opd_slip_desk); 18-S RS8b: 42 (radiology_resident, beside RS5's radiology_nurse); 18-S RS5: 41 (radiology_nurse); STAGE D5: 40 (antimicrobial_steward); P17: 39 (pharmacy_incharge); // FD-30: 38 (opd_scribe); 18b T1: 34; 16c T1: 35; 18c T1: 36; 17-E T2: 37 (lab_bridge)
    // The last two are the governance roles the 2026-08-23 ruling added: `owner` 3, `medical_
    // superintendent` 2. `opd_admin` went 4 -> 6 with the two definition-drafting strings. Plan
    // 09 / DD18 then moved four: front_office 9 -> 12, its supervisor 10 -> 13, cashier 8 -> 11,
    // billing_manager 9 -> 10.
    // Group C then moved two more: `medical_superintendent` 2 -> 4 (the two review desks) and a
    // new twelfth entry, `duty_manager`, holding exactly one.
    // Plan 16a / DD10 moved two: `doctor` 9 -> 10 (formulary.read) and `pharmacy` 2 -> 5 (the whole
    // formulary — the module is curated at the dispensing counter and nowhere else).
    // Plan 13 / DD14 moved ONE: `opd_admin` 6 -> 7 (resources.read). It is the fifth entry, and it
    // is the only number in this array a registry phase can move — the registry declares one
    // permission and grants it to the one role that already administers the same rooms.
    // PLAN 14 T2 — eighteen entries now. `pharmacy` (position 7) moved 5 → 8 and the two stores
    // roles append 11 and 6; the array is `ROLE_MODEL` order, so a role inserted rather than
    // appended would fail here rather than silently shifting the comparison.
    // PLAN 15 T2 / DD14 — TWENTY-FOUR entries. `billing_manager` (position 9) moved 10 → 11 with
    // `ot.bill.compose` and `medical_superintendent` (position 11) 7 → 9 with the two definition
    // strings; the six OT roles append 11, 4, 4, 4, 3, 6. The two in-place moves are the ones worth
    // reading: DD14 named a `billing_counter` role that does not exist, so position 9 moving is the
    // visible half of that correction (finding T2-d).
    // PLAN 07c T9 — the SECOND and ELEVENTH entries move (front_office_supervisor 13 → 14,
    // medical_superintendent 9 → 10), both by `staff.reports.read`.
    // OWNER RULINGS 2026-08-29 — two entries move and one is INSERTED, in ROLE_MODEL order:
    // `billing_manager` 11 -> 18 (the counter cover, 07b O-1) and a new `staff_auditor` at 2,
    // registered directly after `duty_manager`.
    // PLAN 17 T2 / DD16 — the list is in ROLE_MODEL order: `doctor` 11 -> 17 (position 4),
    // `billing_manager` 18 -> 19 (position 9), `ot_incharge` 11 -> 15 and `surgeon` 4 -> 9
    // (positions 20 and 21), and the lab's four APPENDED at 16 / 8 / 4 / 16.
    // PLAN 18a T2 — in ROLE_MODEL order: `doctor` 17 -> 19 (position 4) and `billing_manager`
    // 19 -> 20 (position 9), and radiology's four APPENDED at 14 / 8 / 13 / 4. The two in-place
    // moves are the visible half of this phase granting existing roles new authority rather than
    // inventing a role for every new string.
    // RC-1 T2 — the SECOND and FIFTH entries move (front_office_supervisor 14 -> 15, opd_admin
    // 7 -> 8), both by the flow lock. No role is inserted or appended.
    // VD-1 T4 — the THIRD and FOURTH (vitals_desk 5 -> 6, doctor 19 -> 20) by `opd.vitals.history.read`.
    // RC-2 T4 — the SECOND again (15 -> 16) and the FIFTEENTH (membership_admin 2 -> 3) by the
    // enrol split. INDEX 14, not 12: `staff_auditor` also holds two grants, and the first `2` in
    // this array is not the one that moves. A bare-integer census gives you no name to check.
    // FD-25 — `cashier` moves and nothing else does. Located BY NAME against ROLE_MODEL rather than
    // counted along the row, because this array's own comment records that a bare-integer census
    // gives you no name to check and that somebody has already moved the wrong `2` in it.
    //
    // AND THE INDEX MOVED AT THE MERGE. 17-E T2 inserted a new role, `lab_bridge`, so this array is
    // 37 entries where FD-25 measured 36 and every position after the insertion shifted. That is
    // precisely why the merge took main's array wholesale and re-ran the suite rather than editing
    // the eighth entry of a list that had changed length underneath it.
    expect(first.roles.map((r) => r.granted.length)).toEqual([41, 48, 9, 53, 18, 7, 9, 4, 46, 21, 35, 48, 45, 46, 3, 3, 3, 3, 5, 12, 43, 10, 18, 9, 4, 8, 7, 7, 18, 9, 4, 20, 22, 13, 17, 6, 4, 5, 2, 2, 8, 33, 3, 6, 1, 3, 9, 2, 4, 7, 2, 10, 1, 8, 24, 4, 5, 8, 2, 2, 3, 26, 33, 12, 5, 3, 1, 9, 1, 7, 6, 1, 3, 1, 1, 1, 1]); // stage-all HR-7 (#1185): + staff_health_doctor 1; stage-all HR-6 (#1184): ours + the lane delta (index 11 +1, three new roles 1,1,1); stage-all HR-0 (#1178): owner +1, MS +1, hr_head appended; stage-all MEDICAL CAMPS (#1156): INDEX 0 front_office +4, 1 front_office_supervisor +5, 3 doctor +2, 11 owner +2; stage-all #1070 #1069 #1068, read off the failing run: INDEX 7 display 3 -> 4, 8 pharmacy 44 -> 45, 20 materials_head 42 -> 43, 41 pharmacy_incharge 30 -> 32; stage-all (main + the October drafts): read off the failing run, 71 roles in ROLE_MODEL order; // #1065 (ruling 0097): owner (INDEX 11) +1, pharmacy.exceptions.view; STORES S6a (#1116), read off the failing run: INDEX 11 owner 38 -> 39, 18 biomedical_engineer 6 -> 7, 19 materials_head 39 -> 40, 47 department_store_incharge 3 -> 4, 48 department_head 6 -> 7, 53 accounts_officer 4 -> 9; STORES S5b (#1115): ms, biomedical, materials head, department_head, accounts_officer +1 each (stores.award.sign); STORES S5a (#1115), read off the failing run: INDEX 11 owner 37 -> 38, 18 biomedical_engineer 4 -> 5, 19 materials_head 36 -> 38, department_store_incharge 2 -> 3, department_head 3 -> 5, accounts_officer 2 -> 3, purchase_officer 1 appended; STORES S4a (#1114), computed from ROLE_MODEL and read off the failing run: INDEX 11 owner 36 -> 37, 12 medical_superintendent 32 -> 33, 18 biomedical_engineer 1 -> 3, 19 materials_head 33 -> 35, stores_auditor 1 -> 2, accounts_officer 1 appended; STORES S2c (#1119): INDEX 19 materials_head 30 -> 31, 20 storekeeper 8 -> 9 (stores.gatepass.raise), security_guard 1 appended; STORES S2b (#1112): support_staff 1 appended; STORES S2a (#1112), read off the failing run: INDEX 11 owner 33 -> 34, 12 medical_superintendent 28 -> 30, 13 duty_manager 3 -> 4, 19 materials_head 29 -> 30, department_head 1 -> 2, nursing_supervisor 1 and stores_auditor 1 appended; STORES S1 (#1111): INDEX 19 materials_head 28 -> 29 (stores.masters.manage, located by name: the entry before storekeeper's 8), department_store_incharge 2 and department_head 1 appended; CRK FORMULARY (#618, decision 0053): pharmacology_reviewer 2, appended; OWNER RULING 2026-10-15 (#581), read off the failing run: medical_superintendent (INDEX 12) 25 -> 28, duty_manager (INDEX 13) 5 -> 3, quality_manager (INDEX 44) 2 -> 3, admin (INDEX 45) 5 -> 4; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: owner (INDEX 11) 31 -> 33, radiologist (INDEX 31) 21 -> 22, pharmacy_incharge (INDEX 40) 24 -> 25, admin (INDEX 45) 3 -> 5; LAB NUMBERS (#768, 2026-10-13): owner (INDEX 11) 30 -> 31, pathologist (INDEX 27) 17 -> 18, admin (last) 2 -> 3, lab.metrics.read; COPILOT HALT E0.3: owner (INDEX 11) +3, duty_manager (INDEX 13) +3, quality_manager and admin (last two) +1 each; COPILOT LEDGER E0.1: owner (INDEX 11) +1, quality_manager 1 and admin 1 appended; STAFF ATTENDANCE: owner and medical_superintendent +1 each, attendance_committee 1 appended; NICKNAME UNDO (owner 2026-10-09): owner (INDEX 11) +1, opd.masters.manage; CONSULTED ON PAPER (owner 2026-10-06), located by name against ROLE_MODEL: INDEX 4 opd_scribe 15 -> 18, and opd_slip_desk 7 inserted at INDEX 5 (directly after the scribe); 20-U U6, read off the failing run: INDEX 12 duty_manager 1 -> 2 (roster.read), located by name against ROLE_MODEL (directly after medical_superintendent); 20-U U5a, read off the failing run: INDEX 0 front_office 14 -> 15, 1 front_office_supervisor 19 -> 20, 2 vitals_desk 6 -> 7, 3 doctor 23 -> 24, 5 opd_admin 8 -> 9 (roster.read), located by name against the per-role map; OWNER RULINGS 2026-09-30 (money): pharmacy_incharge +2; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: INDEX 0 front_office 13 -> 14, INDEX 1 front_office_supervisor 18 -> 19 (billing.dues.patient.read); TRAIN ux-train 2026-09-30 (merge main after RS8b), read off the failing run: BREAK-GLASS +1; 18-S RS8b: radiology_resident 6, appended, read off the failing run; MERGE D4+RS12 2026-09-29, read off the failing run: STAGE D4: +2, pharmacy.trays.check and .manage (+8 pairs); MERGE RS12+RS5 2026-09-29: INDEX 30 radiologist 20 -> 21, INDEX 31 radiographer 11 -> 12 (radiology.pacs.reconcile), INDEX 36 modality_bridge 1 -> 2 (radiology.pacs.interface); MERGE RS5+#382: INDEX 29 lab_reception 17 -> 18 (lab.reports.release_unpaid); // MERGE RS5+RS11: radiologist 19 -> 20 and radiation_safety_officer 3 -> 4 (18-S RS11: aerb.incidents.read; RSO sits after radiology_nurse), read off the failing run; 18-S RS5: radiologist 16 -> 19, radiographer 10 -> 11, radiology_nurse 3 inserted after radiology_receptionist; 18-S RS4: radiologist 15 -> 16 (radiology.devices.manage), read off the failing run; // 18-S RS3: INDEX 6 display 1 -> 2 (radiology.display.read), radiology_receptionist 13 -> 15 (radiology.checkin, radiology.display.read), read off the failing run and located by name against the per-role map; STAGE D5: antimicrobial_steward 3, appended; GAP A3b: INDEX 7 pharmacy +1 (billing.credit.extend). STAGE D3: INDEX 7 pharmacy +1, INDEX 18 materials_head +1, INDEX 19 storekeeper +1, the aide +1, the in-charge +1; STAGE D2: doctor, pharmacy, the MS and the aide +1, the in-charge +2; STAGE D1: doctor, pharmacy and the MS +1, the in-charge +2; PHARMACY P6 (patient messages): INDEX 7 pharmacy 33 -> 34, INDEX 10 owner 23 -> 24, the last, pharmacy_incharge, 12 -> 14.  PHARMACY P6 item merge: INDEX 18 materials_head 26 -> 27 (materials.items.merge), read off the failing run and located by name against ROLE_MODEL. PHARMACY P6: INDEX 7 pharmacy 31 -> 33, INDEX 10 owner 22 -> 23, INDEX 11 medical_superintendent 18 -> 20, INDEX 18 materials_head 25 -> 26, the last, pharmacy_incharge, 9 -> 12, read off the failing run and located by name against ROLE_MODEL. parity P5 (Tally): INDEX 9 billing_manager 21 -> 22, INDEX 10 owner 21 -> 22 (pharmacy.tally.export), read off the failing run. parity P5: INDEX 9 billing_manager 20 -> 21, INDEX 10 owner 19 -> 21, INDEX 18 materials_head 23 -> 25, the last, pharmacy_incharge, 7 -> 9 (the reports and the margin), read off the failing run and located by name against ROLE_MODEL. parity P4: INDEX 7 pharmacy 30 -> 31, INDEX 18 materials_head 20 -> 23, the last, pharmacy_incharge, 5 -> 7, read off the failing run and located by name against ROLE_MODEL. parity P3: INDEX 7 pharmacy 29 -> 30, INDEX 18 materials_head 16 -> 20, the last, pharmacy_incharge, 3 -> 5, READ OFF THE FAILING RUN and located by name against ROLE_MODEL. parity P2: INDEX 7 pharmacy 28 -> 29, INDEX 18 materials_head 15 -> 16 (materials.po.raise), located by name against ROLE_MODEL. PHASE R (R1): INDEX 10 owner 16 -> 17 (roster.read), INDEX 11 medical_superintendent 15 -> 18 (the roster's three). Located BY NAME against ROLE_MODEL and cross-checked against the per-role map above, both numbers READ OFF THE FAILING RUN, never predicted. OPD day report: INDEX 1 front_office_supervisor 17 -> 18, INDEX 10 owner 15 -> 16, INDEX 11 medical_superintendent 14 -> 15 (opd.reports.read), located by name against ROLE_MODEL. transfer screen: INDEX 7 pharmacy 27 -> 28 (materials.stock.receive). P20: INDEX 7 pharmacy 26 -> 27. P19: INDEX 7 pharmacy 24 -> 26, INDEX 10 owner 14 -> 15, INDEX 11 medical_superintendent 13 -> 14, pharmacy_incharge 2 -> 3, located by name against ROLE_MODEL. P17: INDEX 10 owner 12 -> 14, INDEX 11 medical_superintendent 11 -> 13 (the register read and its sealed copy), and pharmacy_incharge's 2 appended, located by name against ROLE_MODEL. 14c: INDEX 7 pharmacy 23 -> 24, INDEX 18 materials_head 11 -> 13, INDEX 19 storekeeper 6 -> 7 (materials.counts.*), located by name against ROLE_MODEL. P9: INDEX 7 pharmacy 22 -> 23 (pharmacy.register.read). P5: INDEX 7 pharmacy 20 -> 22 (the two refund strings). P2: INDEX 7 pharmacy 19 -> 20 (pharmacy.pharmacists.manage). FD-27: INDEX 0 front_office 12 -> 13 and INDEX 7 cashier 13 -> 14, both `opd.paper.reprint`. Located BY NAME against ROLE_MODEL (front_office is its first entry, cashier its eighth) and cross-checked against the per-role pins above, which read 12 and 13 before this phase — this array gives no name to check, which is why both legs were done. 17c owner ruling: lab_reception 16 -> 17; 18b T1: radiographer 9, modality_bridge 1; 16c T1: pharmacy 8 -> 19, pharmacy_assistant 5; 18c T1: radiologist 14 -> 15, radiographer 9 -> 10, and radiation_safety_officer's 3 inserted after pcpndt_incharge; 17-E T1: INDEX 25, pathologist 16 -> 17 (lab.instruments.manage) — located by the diff's surrounding context, since the other 16 in this array is lab_reception's and a bare-integer census gives no name to check
    expect(first.roles.every((r) => r.already.length === 0)).toBe(true);
    expect(first.declared).toBe(368); // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +6; stage-all #1070 #1069 #1068, read off the failing run: +3; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +11; stage-all CN-1 (#977) +4; stage-all ICU IC-1 (#984) +5; stage-all WM-1/WM-2 (#982 #983) +6; stage-all (main + IPD/ER train): 250 + 76 // #1065 (ruling 0097): +1, pharmacy.exceptions.view; STORES S7 (#1117): +1; STORES S6b (#1116): +1; STORES S6a (#1116): +2; STORES S5b (#1115): +1; STORES S5a (#1115): +4; STORES S4b (#1114): +1; STORES S4a (#1114): +3; STORES S3 (#1113): +2; STORES S2c (#1119): +2; STORES S2b (#1112): +1, stores.carry; STORES S2a (#1112): +3; STORES S1 (#1111): +3; CRK SIGN (#618, decision 0053), read off the failing run: +1, formulary.crk.sign; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, radiology.metrics.read and pharmacy.metrics.read; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +3; COPILOT LEDGER E0.1: +1; STAFF ATTENDANCE: +1; CONSULTED ON PAPER (owner 2026-10-06): +1; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; MONOGRAPH REVIEW (owner 2026-10-02): +1; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1;  STAGE D4: +2; 18-S RS12: +2; 18-S RS11: +1, aerb.incidents.read; 18-S RS5: +1; 18-S RS4: +1, radiology.devices.manage; 18-S RS3: +1, radiology.display.read; STAGE D5: +1; STAGE D3: +2; STAGE D2: +2; STAGE D1: +2; PHARMACY P6 (patient messages): +2 on top of item merge;  PHARMACY P6 item merge: +1, materials.items.merge; PHARMACY P6: +3, pharmacy.ndps.custody, .witness, pharmacy.licences.manage; pharmacy parity P5 (Tally): +1; pharmacy parity P5: +2; pharmacy parity P4: +3; pharmacy parity P3: +4, the bills' two and the payments' two; pharmacy parity P2: +1, materials.po.raise; PHASE R (R1): +3, roster.*; OPD day report: +1; P20: +1; P19: +2, pharmacy.retail.*; P17: +1, read_sealed; 14c: +2, materials.counts.*; P9: +1, pharmacy.register.read; P2: +1, pharmacy.pharmacists.manage; FD-31: +1; FD-30: +1, opd.prescription.draft; FD-27: +1, opd.paper.reprint; RC-1 T2's flow lock, VD-1 T4's history read, RC-2 T4's enrol, 18b T1's mwl read, 16c T1's four pharmacy.* strings, 18c T1's three aerb.* strings, 17-E T1's lab.instruments.manage, 17-E T2's lab.instruments.read // MERGE 2026-09-15: main's grants + the lane's, measured from the failing run
    // MEASURED from role_permissions, not derived from the model. On this database only seed:roles
    // has run, so what is held is exactly what the model granted — 57, not the 63 the model CLAIMS
    // once seed:admin and seed:ops have also run. That SEVEN-permission gap IS MAJOR 1 (it was ten
    // until Group C moved three `auth.*` strings into the model), and before the 2026-08-23 fix
    // this line read the model's claim against a database holding the grants.
    // 84 -> 85: `staff.reports.drill` is the one string these rulings add to the MODEL.
    // 87 -> 105: the lab's fifteen plus the kernel's three `orders.*`, all granted in the commit
    // that declares them.
    expect(first.held).toBe(349); // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +6; stage-all #1070 #1069 #1068, read off the failing run: +3; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +11; stage-all CN-1 (#977) +4; stage-all ICU IC-1 (#984) +5; stage-all WM-1/WM-2 (#982 #983) +6; stage-all (main + IPD/ER train): 231 + 76 // #1065 (ruling 0097), read off the failing run: +1, pharmacy.exceptions.view; STORES S7 (#1117): +1; STORES S6b (#1116): +1; STORES S6a (#1116): +2; STORES S5b (#1115): +1; STORES S5a (#1115): +4; STORES S4b (#1114): +1; STORES S4a (#1114): +3; STORES S3 (#1113): +2; STORES S2c (#1119): +2; STORES S2b (#1112): +1, stores.carry; STORES S2a (#1112): +3; STORES S1 (#1111): +3, the three stores.* strings; CRK SIGN (#618, decision 0053), read off the failing run: +1, formulary.crk.sign, granted where it is declared; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, radiology.metrics.read and pharmacy.metrics.read; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3, read off the failing run: +3; COPILOT LEDGER E0.1: +1; STAFF ATTENDANCE: +1; CONSULTED ON PAPER (owner 2026-10-06): +1; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; MONOGRAPH REVIEW (owner 2026-10-02): +1; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1;  TRAIN ux-train 2026-09-29: BREAK-GLASS (owner ruling 2026-09-28) +1, re-read off the failing run; STAGE D4: +2; 18-S RS12: +2; 18-S RS11: +1, aerb.incidents.read; 18-S RS5: +1, radiology.contrast.record; 18-S RS4: +1, radiology.devices.manage; 18-S RS3: +1, radiology.display.read; STAGE D5: +1; STAGE D3: +2; STAGE D2: +2; STAGE D1: +2; PHARMACY P6 (patient messages): +2 on top of item merge;  PHARMACY P6 item merge: +1; PHARMACY P6: +3; pharmacy parity P5 (Tally): +1; pharmacy parity P5: +2, pharmacy.reports.read and .margin; pharmacy parity P4: +3; pharmacy parity P3: +4; pharmacy parity P2: +1, materials.po.raise; PHASE R (R1): +3, roster.*; OPD day report: +1, opd.reports.read; P20: +1; P19: +2, pharmacy.retail.*; P17: +1, read_sealed; 14c: +2, materials.counts.*; P9: +1, pharmacy.register.read; P2: +1, pharmacy.pharmacists.manage; FD-31: +1; FD-30: 141 -> 142, opd.prescription.draft; FD-27: 140 -> 141, opd.paper.reprint; 17c owner ruling: 133 -> 134 (approvals.requests.create); RC-1 T2 — 125 -> 126, flow lock; VD-1 T4 -> 127; RC-2 T4 -> 128; 18b T1 -> 129; 16c T1 -> 133; 17-E T1 -> 138; T2 -> 139 // MERGE 2026-09-15: measured from the failing run
    expect(first.held).toBe(modelPermissions().length);
    expect(heldPermissions()).toHaveLength(354); // stage-all MEDICAL CAMPS part 2 (#1156) +1; stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +6; stage-all #1070 #1069 #1068, read off the failing run: +3; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +11; stage-all CN-1 (#977) +4; stage-all ICU IC-1 (#984) +5; stage-all WM-1/WM-2 (#982 #983) +6; stage-all (main + IPD/ER train): 236 + 76 // #1065 (ruling 0097): +1, pharmacy.exceptions.view, granted where it is declared; STORES S7 (#1117): +1; STORES S6b (#1116): +1; STORES S6a (#1116): +2; STORES S5b (#1115): +1; STORES S5a (#1115): +4; STORES S4b (#1114): +1; STORES S4a (#1114): +3; STORES S3 (#1113): +2, granted where they are declared; STORES S2c (#1119): +2, granted where they are declared; STORES S2b (#1112): +1, stores.carry; STORES S2a (#1112): +3, granted where they are declared; STORES S1 (#1111): +3, granted where they are declared; CRK SIGN (#618, decision 0053), read off the failing run: +1, formulary.crk.sign, granted where it is declared; HOSPITAL NUMBERS (#777, 2026-10-13), read off the failing run: +2, granted where they are declared; LAB NUMBERS (#768, 2026-10-13), read off the failing run: +1, lab.metrics.read; COPILOT HALT E0.3 (2026-10-11), read off the failing run: +3, granted where they are declared; COPILOT LEDGER E0.1: +1; STAFF ATTENDANCE: +1, attendance.all.read, granted where it is declared; CONSULTED ON PAPER (owner 2026-10-06): +1, opd.consult.paper, granted where it is declared; ITEM DISCOUNT (owner 2026-10-02): +1, pharmacy.sale_items.discount; MONOGRAPH REVIEW (owner 2026-10-02): +1; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: +1, billing.dues.patient.read, granted where it is declared;  STAGE D4: +2; 18-S RS12: +2, granted where they are declared; 18-S RS11: +1, aerb.incidents.read, granted where it is declared; 18-S RS5: +1, radiology.contrast.record, granted where it is declared; 18-S RS4: +1, radiology.devices.manage, granted where it is declared; 18-S RS3: +1, radiology.display.read, granted where it is declared; STAGE D5: +1, granted where it is declared; STAGE D3: +2, granted where they are declared; STAGE D2: +2, granted where they are declared; STAGE D1: +2, granted where they are declared; PHARMACY P6 (patient messages): +2 on top of item merge;  PHARMACY P6 item merge: +1; PHARMACY P6: +3, granted where they are declared; pharmacy parity P5 (Tally): +1; pharmacy parity P5: +2; pharmacy parity P4: +3, granted where they are declared; pharmacy parity P3: +4, granted where they are declared; pharmacy parity P2: +1, materials.po.raise; PHASE R (R1): +3, granted where they are declared; OPD day report: +1, granted where it is declared; P20: +1; P19: +2, granted where they are declared; P17: +1, granted where it is declared; 14c: +2, granted where they are declared; P9: +1, granted where it is declared; P2: +1; FD-31: +1; FD-30: 148, opd.prescription.draft, granted in the commit that declares it; FD-27: +1, opd.paper.reprint; 17c owner ruling; RC-1 T2, VD-1 T4, RC-2 T4's enrol, 18b T1's mwl read, 16c T1's four pharmacy.* strings, then 18c T1's three aerb.* strings // MERGE 2026-09-15: measured from the failing run
    // PLAN 17 PHASE 0 T5 — 16 -> 20. All four `orders.*` strings, unheld on purpose (§8.11).
    // PLAN 17 T2 — 18 -> 15: three of those four are granted here and `orders.read.restricted`
    // stays, which is the one that needed an owner rather than a plan.
    expect(first.notYetModelled).toBe(14); // 17c owner ruling: approvals.requests.create is held now
    expect(first.expectedElsewhereAbsent).toBe(5); // BREAK-GLASS (owner ruling 2026-09-28): 6 -> 5
    // And the census RECONCILES against the catalog, which is the property that makes it evidence:
    // 83 held + 14 unmodelled + 6 expected-elsewhere = 103 declared (Plan 15 T2 moved the first by
    // fourteen and the other two by nothing at all — every string it declares, it grants). Before
    // it: 69 + 14 + 6 = 89 (Plan 14 T2 moved the first
    // and the last by eleven and zero). Plan 13 moved the first and the
    // last of those three by one each and left the middle two alone, which is what a phase whose
    // one new permission is granted in the same commit looks like from here.
    expect(first.held + first.notYetModelled + first.expectedElsewhereAbsent).toBe(first.declared);

    // `createRole` is a BARE INSERT and is not idempotent; the guard around it is what makes this
    // run exit rather than die on a duplicate key.
    const second = await seedRoles(db);
    // PLAN 17 T2 / DD16 — 25 -> 29 with the lab's four.
    expect(second.roles.map((r) => r.created)).toEqual(Array(77).fill(false)); // stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all ATTENDANCE REGISTER (#1175) +1; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +1; stage-all CN-1 (#977) +2; stage-all ICU IC-1 (#984) +2; stage-all WM-1/WM-2 (#982 #983) +3; stage-all (main + IPD/ER train): 55 + 11 - 3 // STORES S5a (#1115): 55; STORES S4a (#1114): 54; STORES S2c (#1119): 53; STORES S2b (#1112): 52; STORES S2a (#1112): 51; STORES S1 (#1111): 49; CRK FORMULARY (#618): 47; COPILOT LEDGER E0.1: 46; STAFF ATTENDANCE: 44; CONSULTED ON PAPER: 43; 18-S RS8b: 42; 18-S RS5: 41; STAGE D5: 40; P17: 39; // FD-30: 38 (opd_scribe)
    expect(second.roles.every((r) => r.granted.length === 0)).toBe(true);
    // PLAN 07c T9 — the same two entries as the first run's `granted` census above.
    // The FIRST run's `granted` census, read back — see the note there for Plan 17 T2's changes.
    // RC-1 T2 — the second run's `already` mirrors the first run's `granted`: 15 and 8.
    // FD-25 — `cashier` again. This is the SECOND of the two places, and the comment below is why it
    // is called out rather than quietly edited: nothing names this array and no grep finds it from
    // the grant that moved it. Taken from main at the merge for the same reason as its twin above.
    expect(second.roles.map((r) => r.already.length)).toEqual([41, 48, 9, 53, 18, 7, 9, 4, 46, 21, 35, 48, 45, 46, 3, 3, 3, 3, 5, 12, 43, 10, 18, 9, 4, 8, 7, 7, 18, 9, 4, 20, 22, 13, 17, 6, 4, 5, 2, 2, 8, 33, 3, 6, 1, 3, 9, 2, 4, 7, 2, 10, 1, 8, 24, 4, 5, 8, 2, 2, 3, 26, 33, 12, 5, 3, 1, 9, 1, 7, 6, 1, 3, 1, 1, 1, 1]); // stage-all HR-7 (#1185): + staff_health_doctor 1; stage-all HR-6 (#1184): ours + the lane delta (index 11 +1, three new roles 1,1,1); stage-all HR-0 (#1178): owner +1, MS +1, hr_head appended; stage-all MEDICAL CAMPS (#1156): INDEX 0 front_office +4, 1 front_office_supervisor +5, 3 doctor +2, 11 owner +2; stage-all #1070 #1069 #1068, read off the failing run: INDEX 7 display 3 -> 4, 8 pharmacy 44 -> 45, 20 materials_head 42 -> 43, 41 pharmacy_incharge 30 -> 32; stage-all (main + the October drafts): read off the failing run, 71 roles in ROLE_MODEL order; // #1065 (ruling 0097): owner (INDEX 11) +1, pharmacy.exceptions.view; STORES S5b (#1115): ms, biomedical, materials head, department_head, accounts_officer +1 each (stores.award.sign); STORES S5a (#1115), read off the failing run: INDEX 11 owner 37 -> 38, 18 biomedical_engineer 4 -> 5, 19 materials_head 36 -> 38, department_store_incharge 2 -> 3, department_head 3 -> 5, accounts_officer 2 -> 3, purchase_officer 1 appended; STORES S4a (#1114), computed from ROLE_MODEL and read off the failing run: INDEX 11 owner 36 -> 37, 12 medical_superintendent 32 -> 33, 18 biomedical_engineer 1 -> 3, 19 materials_head 33 -> 35, stores_auditor 1 -> 2, accounts_officer 1 appended; STORES S2c (#1119): INDEX 19 materials_head 30 -> 31, 20 storekeeper 8 -> 9 (stores.gatepass.raise), security_guard 1 appended; STORES S2b (#1112): support_staff 1 appended; STORES S2a (#1112), read off the failing run: INDEX 11 owner 33 -> 34, 12 medical_superintendent 28 -> 30, 13 duty_manager 3 -> 4, 19 materials_head 29 -> 30, department_head 1 -> 2, nursing_supervisor 1 and stores_auditor 1 appended; STORES S1 (#1111): the twin of the granted-length pin, moved the same way // CRK FORMULARY (#618): the twin, pharmacology_reviewer 2; OWNER RULING 2026-10-15 (#581), read off the failing run: medical_superintendent (INDEX 12) 25 -> 28, duty_manager (INDEX 13) 5 -> 3, quality_manager (INDEX 44) 2 -> 3, admin (INDEX 45) 5 -> 4; LAB NUMBERS (#768, 2026-10-13): owner, pathologist and admin +1 each, as the granted pin above; COPILOT HALT E0.3: owner (INDEX 11) +3, duty_manager (INDEX 13) +3, quality_manager and admin (last two) +1 each; COPILOT LEDGER E0.1: owner (INDEX 11) +1, quality_manager 1 and admin 1 appended; STAFF ATTENDANCE: owner and medical_superintendent +1 each, attendance_committee 1 appended; NICKNAME UNDO (owner 2026-10-09): owner (INDEX 11) +1, opd.masters.manage; CONSULTED ON PAPER (owner 2026-10-06), located by name against ROLE_MODEL: INDEX 4 opd_scribe 15 -> 18, and opd_slip_desk 7 inserted at INDEX 5 (directly after the scribe); 20-U U6, read off the failing run: INDEX 12 duty_manager 1 -> 2 (roster.read), located by name against ROLE_MODEL (directly after medical_superintendent); 20-U U5a, read off the failing run: INDEX 0 front_office 14 -> 15, 1 front_office_supervisor 19 -> 20, 2 vitals_desk 6 -> 7, 3 doctor 23 -> 24, 5 opd_admin 8 -> 9 (roster.read), located by name against the per-role map; OWNER RULINGS 2026-09-30 (money): pharmacy_incharge +2; FRONT-DESK DUES (owner ruling 2026-09-30), read off the failing run: INDEX 0 front_office 13 -> 14, INDEX 1 front_office_supervisor 18 -> 19 (billing.dues.patient.read); TRAIN ux-train 2026-09-30 (merge main after RS8b), read off the failing run: BREAK-GLASS +1; 18-S RS8b: radiology_resident 6, appended, read off the failing run; MERGE D4+RS12 2026-09-29, read off the failing run: STAGE D4: +2, pharmacy.trays.check and .manage (+8 pairs); MERGE RS12+RS5 2026-09-29: INDEX 30 radiologist 20 -> 21, INDEX 31 radiographer 11 -> 12 (radiology.pacs.reconcile), INDEX 36 modality_bridge 1 -> 2 (radiology.pacs.interface); MERGE RS5+#382: INDEX 29 lab_reception 17 -> 18 (lab.reports.release_unpaid); // MERGE RS5+RS11: radiologist 19 -> 20 and radiation_safety_officer 3 -> 4 (18-S RS11: aerb.incidents.read; RSO sits after radiology_nurse), read off the failing run; 18-S RS5: radiologist 16 -> 19, radiographer 10 -> 11, radiology_nurse 3 inserted after radiology_receptionist; 18-S RS4: radiologist 15 -> 16 (radiology.devices.manage), read off the failing run; // 18-S RS3: display 2, radiology_receptionist 15, as the first run above; // STAGE D5: the twin — antimicrobial_steward 3; GAP A3b: INDEX 7 pharmacy +1 (billing.credit.extend). STAGE D3: the twin — pharmacy 37, materials_head 28, storekeeper 8, the aide 7, the in-charge 19; STAGE D2: doctor, pharmacy, the MS and the aide +1, the in-charge +2; STAGE D1: doctor, pharmacy and the MS +1, the in-charge +2; PHARMACY P6 (patient messages): INDEX 7 pharmacy 33 -> 34, INDEX 10 owner 23 -> 24, the last, pharmacy_incharge, 12 -> 14.  PHARMACY P6: the twin — pharmacy 33, owner 23, medical_superintendent 20, materials_head 26, pharmacy_incharge 12, read off the failing run. parity P5 (Tally): the twin — billing_manager 22, owner 22. parity P5: the twin — billing_manager 21, owner 21, materials_head 25, pharmacy_incharge 9. parity P4: the twin — pharmacy 31, materials_head 23, pharmacy_incharge 7. parity P3: the twin of the array above — pharmacy 30, materials_head 20, pharmacy_incharge 5. PHASE R (R1): INDEX 10 owner 16 -> 17 (roster.read), INDEX 11 medical_superintendent 15 -> 18 (the roster's three). Located BY NAME against ROLE_MODEL and cross-checked against the per-role map above, both numbers READ OFF THE FAILING RUN, never predicted. OPD day report: INDEX 1 front_office_supervisor 17 -> 18, INDEX 10 owner 15 -> 16, INDEX 11 medical_superintendent 14 -> 15 (opd.reports.read), located by name against ROLE_MODEL. transfer screen: INDEX 7 pharmacy 27 -> 28. P19: the first run's four changes, again. P5: INDEX 7 pharmacy 22. P2: INDEX 7 pharmacy 20. FD-27: the twin of the array above — INDEX 0 front_office and INDEX 7 cashier, both +1 for `opd.paper.reprint`. 17c owner ruling: lab_reception 16 -> 17; 18b T1: radiographer 9, modality_bridge 1; 16c T1: pharmacy 19, pharmacy_assistant 5; 17-E T1: INDEX 25, pathologist 16 -> 17
    // The SAME bare-integer array as the granted-length pin above, duplicated for the idempotence
    // leg — so every permission moves it TWICE. Nothing names it and no grep finds it.

    // And the database holds the model exactly once.
    const written = await db
      .select({ roleKey: rolePermissions.roleKey, permission: rolePermissions.permission })
      .from(rolePermissions);
    expect(written.map((r) => `${r.roleKey}/${r.permission}`).sort()).toEqual(modelPairs());
  });

  it("MAJOR 1: the census is READ BACK OUT OF THE DATABASE, so granting a permission moves it", async () => {
    const first = await seedRoles(db);

    // The model CLAIMS seven permissions it does not itself grant — FOUR of seed:admin's seven
    // `auth.*` and seed:ops's three `ops.*`. It was ten until Group C (2026-08-26) put
    // `auth.break_glass.review`, `auth.elevation.review` and `auth.temp_role.grant` into the model
    // itself; the three that remain are the account-and-authority strings no model role may hold.
    // `auth.break_glass.use` was the fourth until the owner ruling of 2026-09-28 put it on
    // `medical_superintendent`. Neither script has run here, so none of the five is held.
    const claimedElsewhere = heldPermissions().filter((p) => !modelPermissions().includes(p));
    expect(claimedElsewhere).toHaveLength(5); // BREAK-GLASS (owner ruling 2026-09-28): 6 -> 5, auth.break_glass.use is in the model now
    const measured = await heldInDatabase(db);
    expect(claimedElsewhere.filter((p) => measured.includes(p))).toEqual([]);
    expect(first.expectedElsewhereAbsent).toBe(5); // BREAK-GLASS (owner ruling 2026-09-28): 6 -> 5

    // NOT READY, and the problem NAMES THE REPAIR rather than merely counting.
    //
    // PLAN 11e CLOSE (M4) — THIS ASSERTION MOVED, AND WHY IT HAD TO. It used to pin the substring
    // "RETURNS EARLY", because the guidance told the operator that re-running `seed:admin` could
    // NOT help. 11e T5 deleted that early return and made re-running it the repair, so the old
    // wording became emitted text steering a person away from the fix — caught by the phase's
    // independent reviewer. What is pinned now is the same property one layer up: the message must
    // name the script AND tell the operator what to do about it, because a census that reports a
    // gap without naming its repair is the defect this whole check exists to close.
    expect(first.ready).toBe(false);
    const problem = first.problems.find((t) => t.includes("EXPECTS another seed"));
    expect(problem).toBeDefined();
    expect(problem).toContain("seed:admin");
    expect(problem).toContain("RE-RUNNING seed:admin IS the repair");
    // …and it must NOT resurrect the claim T5 falsified.
    expect(problem).not.toContain("RETURNS EARLY");
    for (const permission of claimedElsewhere) expect(problem).toContain(permission);

    // NOW GRANT ONE OF THEM, the way the missing seed would have. Nothing about the constants at
    // the top of seed-roles.ts changes — only the database does.
    const registry = new ModuleRegistry();
    for (const manifest of ALL_MANIFESTS) registry.install(manifest);
    const [moved] = claimedElsewhere;
    // `admin` is seed:admin's role. Since COPILOT LEDGER E0.1 `seed:roles` also mints it (for its one
    // non-auth string, `copilot.health.read`), so it already exists here and the grant goes straight on.
    await grantPermissionToRole(db, registry, "admin", moved!);

    const second = await seedRoles(db);
    // The census MOVED. Under the old model-derived computation both runs returned 46 and this
    // assertion could not have distinguished them — which is precisely why the defect survived.
    expect(second.held).toBe(first.held + 1);
    expect(second.expectedElsewhereAbsent).toBe(4); // BREAK-GLASS (owner ruling 2026-09-28): 5 -> 4, one fewer claimed elsewhere
    expect(await heldInDatabase(db)).toContain(moved);
    expect(second.held + second.notYetModelled + second.expectedElsewhereAbsent).toBe(second.declared);
  });

  it("reports zero holders per role, because seed:roles mints authority and assigns nobody", async () => {
    const report = await seedRoles(db);
    expect(report.roles.every((r) => r.holders === 0)).toBe(true);
    // A role with no holder is REPORTED rather than silently absent — grants without holders are
    // still 403 for every user on the deployment, and the verdict line has to say so.
    expect(report.ready).toBe(false);
    expect(report.problems.join(" ")).toContain("NO USER HOLDS ANY OF THE 77 ROLES"); // stage-all HR-7 (#1185): ours + the lane delta; stage-all HR-6 (#1184): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all ATTENDANCE REGISTER (#1175) +1; stage-all HK-1/LD-1/LD-2 (#973 #978 #979) +1; stage-all CN-1 (#977) +2; stage-all ICU IC-1 (#984) +2; stage-all WM-1/WM-2 (#982 #983) +3; stage-all (main + IPD/ER train): 55 + 11 - 3 // STORES S5a (#1115): purchase_officer; STORES S4a (#1114): accounts_officer; STORES S2c (#1119): security_guard; STORES S2b (#1112): support_staff; STORES S2a (#1112): nursing_supervisor, stores_auditor; STORES S1 (#1111): department_store_incharge, department_head; CRK FORMULARY (#618): pharmacology_reviewer; COPILOT LEDGER E0.1: quality_manager, admin; STAFF ATTENDANCE: attendance_committee; CONSULTED ON PAPER (owner 2026-10-06): opd_slip_desk; 18-S RS8b: radiology_resident; 18-S RS5: radiology_nurse; STAGE D5: antimicrobial_steward; 17-E T2: lab_bridge
  });

  /**
   * PLAN 11f T2 / D2 — THE CENSUS SEES THE TAKEOVER RULE'S MITIGATION UNMET.
   *
   * ROUTINE tier: tests required, mutants NOT required and fail-first NOT owed. The count is
   * `fullAdministrators`' — the takeover rule's own helper — and these legs assert the two
   * transitions an operator lives through: nobody, then the bootstrap admin alone, then two.
   */
  it("11f D2 — the census names the full-administrator shortfall and goes quiet at two", async () => {
    const registry = new ModuleRegistry();
    for (const manifest of ALL_MANIFESTS) registry.install(manifest);

    const none = await seedRoles(db);
    expect(none.fullAdministrators).toEqual([]);
    expect(none.warnings.join(" ")).toContain("0 user(s) hold the FULL auth.* set");
    expect(none.warnings.join(" ")).toContain("takeover rule");
    expect(formatReport(none).join("\n")).toContain("full administrators");
    // IT IS A WARNING AND NOT A PROBLEM (reviewer M1). The shortfall must never reach `problems`,
    // because `problems` feeds `ready` and `ready` feeds the exit code — and D2 marked CODE
    // ENFORCEMENT of the two-admin rule dead. The warning still prints, as loudly.
    expect(none.problems.join(" ")).not.toContain("auth.* set");
    expect(formatReport(none).join("\n")).toContain("ACT ON THIS");

    // One — the bootstrap state, and the state production is in. Named, so the operator knows
    // WHICH account has no repair.
    await createRole(db, "full_admin", "Full administrator");
    for (const permission of authManifest.permissions) {
      await grantPermissionToRole(db, registry, "full_admin", permission);
    }
    const { id: firstId } = await createUser(db, {
      username: "admin", fullName: "The Administrator", password: "bootstrap-secret",
    });
    await assignRole(db, { userId: firstId, roleKey: "full_admin", scopeType: "hospital" });

    const one = await seedRoles(db);
    expect(one.fullAdministrators).toEqual(["admin"]);
    expect(one.warnings.join(" ")).toContain("1 user(s) hold the FULL auth.* set at hospital scope: admin");

    // Two — runbook O1 performed. The line goes quiet, which is what "the detector goes quiet"
    // means and is the half that stops this row passing by warning about everything.
    const { id: secondId } = await createUser(db, {
      username: "second_admin", fullName: "The Second", password: "bootstrap-secret",
    });
    await assignRole(db, { userId: secondId, roleKey: "full_admin", scopeType: "hospital" });

    const two = await seedRoles(db);
    expect(two.fullAdministrators).toEqual(["admin", "second_admin"]);
    expect(two.warnings).toEqual([]);
    expect(formatReport(two).join("\n")).toContain("full administrators (whole auth.* set, hospital scope, active): 2");
    expect(formatReport(two).join("\n")).not.toContain("ACT ON THIS");
  });

  it("11f M1 — the two-admin shortfall never moves the READY verdict, at one admin or none", async () => {
    // The property the reviewer's M1 is about, asserted directly rather than inferred from where
    // the string lands: `seed:roles` exits on `ready`, and a deployment with one administrator is
    // a state D2 calls expected. Whatever `ready` is, it must be the SAME with and without the
    // shortfall — so it is compared against a verdict computed from `problems` alone.
    const none = await seedRoles(db);
    expect(none.warnings).toHaveLength(1);
    expect(none.ready).toBe(none.problems.length === 0);

    const registry = new ModuleRegistry();
    for (const manifest of ALL_MANIFESTS) registry.install(manifest);
    await createRole(db, "full_admin", "Full administrator");
    for (const permission of authManifest.permissions) {
      await grantPermissionToRole(db, registry, "full_admin", permission);
    }
    const { id } = await createUser(db, { username: "admin", fullName: "A", password: "bootstrap-secret" });
    await assignRole(db, { userId: id, roleKey: "full_admin", scopeType: "hospital" });

    const one = await seedRoles(db);
    expect(one.warnings).toHaveLength(1);
    expect(one.ready).toBe(one.problems.length === 0);
  });
});

/**
 * ═══ THE APPROVER-REACHABILITY INVARIANT — approvals spine, 2026-09-20 ═══
 *
 * WHY THIS EXISTS. The owner opened `/approvals` and reported that it had no action button. It had:
 * the `owner` role held `approvals.types.manage` and neither `approvals.requests.read` nor
 * `.decide`, so the card rendered "you cannot decide this" where the two buttons go. Measuring it
 * turned up a SECOND instance nobody had reported, because its symptom is silence rather than a
 * refusal: `materials_head` is the `approverRole` on all three materials types and held neither
 * string either, which made a stock adjustment, a near-expiry acceptance and a VENDOR BANK CHANGE
 * unanswerable by anybody at all.
 *
 * Two of the four approver roles in the tree were broken, covering four of the sixteen types, and
 * the reachability census already in this file could not see it: `approvals.requests.decide` WAS
 * held — by `billing_manager` and `medical_superintendent` — so V2 was satisfied while the types
 * routed to the other two roles sat in a queue no holder could open. A permission being held by
 * SOMEBODY is a weaker claim than every approver being able to answer what is routed to them, and
 * this is the assertion that says the stronger thing.
 *
 * Naming a role as a type's `approverRole` IS the grant of that decision. This invariant only
 * insists the model makes that grant reachable, so the next type that names a role which cannot
 * answer it fails here rather than shipping a queue nobody can see.
 */
describe("approvals — every approver role can answer what is routed to it", () => {
  const ALL_APPROVAL_TYPES = [
    ...BILLING_APPROVAL_TYPES, ...LAB_APPROVAL_TYPES, ...MATERIALS_APPROVAL_TYPES,
    ...MEMBERSHIP_APPROVAL_TYPES, ...OT_APPROVAL_TYPES, ...PATIENT_APPROVAL_TYPES,
    ...RADIOLOGY_APPROVAL_TYPES, ...TARIFF_APPROVAL_TYPES, ...PHARMACY_APPROVAL_TYPES,
  ];

  /** The pin that makes an empty sweep visible: a zero-length list would pass every loop below. */
  it("the tree registers thirty approval types across eight modules", () => {
    // GAP A3 (owner ruling 2026-09-28: credit is the owner's): +2, `billing_credit_owner` and `lab_release_unpaid_owner`, both approver owner.
    // OWNER RULINGS 2026-09-28 (money): +2, `billing_refund_owner` (a refund above ₹25,000.00) and
    // `billing_recon_charge_owner` (a short-settlement above ₹50.00 written off), both approver owner.
    // Measured from the failing run after merging main: `Received length: 26`.
    // OWNER RULINGS 2026-09-30 (money): +2, `pharmacy_discount_incharge` (approver pharmacy_incharge, a sale discount above
    // 10% up to 25%) and `pharmacy_discount_owner` (approver owner, above 25% or over ₹25,000). Measured: `Received length: 28`.
    // #1047 (pharmacy stock-in go-live): +1, `materials_mrp_revision` (approver materials_head — a batch's new MRP at a GRN).
    // STORES S4b (#1114, ruling 0101 Q5): +1, `stores_condemnation_owner` (approver owner — a condemnation above ₹50,000 or cost unknown).
    expect(ALL_APPROVAL_TYPES).toHaveLength(30); // 18-S RS9b: +1, imaging_release_unpaid_owner (approver owner — a held imaging report released unpaid is credit); 18-S RS5: +1, imaging_gate_override (approver radiologist); pharmacy stage D5: +1, the restricted antimicrobial; pharmacy parity P3: +1, the supplier payment run; P2: +2, the purchase order's two tiers
    expect(new Set(ALL_APPROVAL_TYPES.map((t) => t.typeKey)).size).toBe(30);
  });

  it("every approverRole is a role the model defines", () => {
    const modelled = new Set(ROLE_MODEL.map((r) => r.roleKey));
    for (const t of ALL_APPROVAL_TYPES) {
      expect(`${t.typeKey} -> ${t.approverRole}`).toBe(
        modelled.has(t.approverRole) ? `${t.typeKey} -> ${t.approverRole}` : `${t.typeKey} -> <no such role in ROLE_MODEL>`,
      );
    }
  });

  it("every approverRole holds BOTH approvals.requests.read and .decide", () => {
    const grants = new Map(ROLE_MODEL.map((r) => [r.roleKey, new Set<string>(r.permissions)]));
    const unanswerable = ALL_APPROVAL_TYPES.filter((t) => {
      const held = grants.get(t.approverRole);
      return held === undefined
        || !held.has("approvals.requests.read")
        || !held.has("approvals.requests.decide");
    }).map((t) => `${t.typeKey} (${t.approverRole})`);
    // Named rather than counted: a failure has to say WHICH type nobody can answer.
    expect(unanswerable).toEqual([]);
  });

  /** The four roles the tree actually routes to, pinned so a fifth arrives with a decision. */
  it("routes to exactly five approver roles", () => {
    expect([...new Set(ALL_APPROVAL_TYPES.map((t) => t.approverRole))].sort()).toEqual([
      "antimicrobial_steward", // PHARMACY STAGE D5 — pharmacy_restricted_antimicrobial (DECIDED 2026-09-28)
      "billing_manager", "materials_head", "medical_superintendent", "owner",
      "pharmacy_incharge", // OWNER RULINGS 2026-09-30 — pharmacy_discount_incharge, a sale discount above 10% up to 25%
      "radiologist", // 18-S RS5 — imaging_gate_override, the prep bay's "please override"
    ]);
  });
});
