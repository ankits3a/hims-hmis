import { and, eq, inArray } from "drizzle-orm";
import { createDb, withTx } from "../src/kernel/db/client";
import { requireEnv } from "../src/kernel/config";
import { getApprovalType } from "../src/kernel/approvals/types";
import { getActiveDefinition } from "../src/kernel/workflow/definitions";
import { usersHoldingRoleAtScope } from "../src/kernel/workflow/roles";
import { users } from "../src/kernel/db/schema";
import { loadBillingConfig } from "../src/modules/billing/config";
import { getGstSettings, listGstCategories } from "../src/modules/tariff/gst-config";
import { listPriceList, listServices } from "../src/modules/tariff/services";
import { LAB_DEPARTMENT_CODE, OPD_VISIT_DEF_KEY, loadOpdConfig } from "../src/modules/opd";
import { listDepartments, listDoctors } from "../src/modules/opd/masters";
import { listResourcesOfKind } from "../src/kernel/resources/read";
import { registrationConfigured } from "../src/modules/patients";
import {
  LAB_DEF_KEYS, RELEASE_UNPAID_APPROVAL_TYPE, analytesFor, listOrderables, rangesFor,
} from "../src/modules/lab";
import {
  OPD_PHARMACY_STORE_CODE, PHARMACIST_ROLE, PHARMACY_DEF_KEYS, RETAIL_PHARMACY_STORE_CODE, anyEndPrescriber, controlledLicenceStates, controlledStore,
  currentRegistration, custodianPairHeld, gstSlabPlan, isTrialRegistration, listSaleItems, renewalDaysLeft, retailLicenceState, tallyLedgersConfirmed,
  pharmacyDltTemplateIdsRecorded, pharmacyMessagingProviderLive,
} from "../src/modules/pharmacy";
import {
  DAYCARE_CASE_DEF_KEY, DEFINITION_PUBLISH_APPROVAL_TYPE, DEPOSIT_EXCEPTION_APPROVAL_TYPE,
  OT_DEFINITION_KIND_VALUES, OT_GATE_DEF_KEY, activeDefinitionRow,
} from "../src/modules/ot";
import {
  PAYMENT_RUN_APPROVAL_TYPE, PO_APPROVAL_TYPE, PO_OWNER_APPROVAL_TYPE, STOCK_ADJUSTMENT_APPROVAL_TYPE, availableQty, findStoreByCode, listItems,
} from "../src/modules/materials";
import {
  IMAGING_GATE_DEF_KEY, IMAGING_STUDY_DEF_KEY, activeDefinitionRow as activeImagingDefinitionRow, activeStudyTypes,
  pacsArchiveConfigured, parseDefinitionBody as parseImagingDefinitionBody,
} from "../src/modules/radiology";
import {
  HORIZON_DAYS, ROSTER_POSITIONS, UNIT_COUNT, departmentsWithTakeGaps, listTeams,
  ROSTER_RESOLVER_FLAG, departmentsWithoutPublishedCycle, livePeriodCount, publishedCycleCount,
  rosterMasterCounts, unconfirmedTeams, aebasCensus,
} from "../src/modules/roster";
import { appointments, unlicensedDevices } from "../src/modules/aerb";
import {
  activeRegistrations, registeredMachines, registeredPersons,
} from "../src/modules/pcpndt";
import { istDayString } from "../src/kernel/approvals/cumulative";
import { catalogueCensus } from "../src/modules/formulary";
import { SEED_CENSUS } from "./seed-formulary-interactions";
import { IPD_GOLIVE_ITEMS, runIpdGoLiveCheck } from "./ipd-golive-check";
import { envModuleSwitch } from "../src/kernel/modules/switch";
import type { ModuleSwitch } from "../src/kernel/modules/switch";
import type { Db } from "../src/kernel/db/client";

/**
 * `pnpm --filter @hmis/core standup:check <module|all>` — PHASE 11i T2, THE READINESS CENSUS.
 *
 * ═══ WHAT IT IS, AND WHAT IT IS NOT ═══
 *
 * `check:config-present` asks whether the rows the MODULES THROW WITHOUT are present, and its exit
 * code aborts the deploy. `validate:config` asks whether the hospital may LEAVE COMMISSIONING, and
 * demands a CA signature. Neither answers the question a department head actually asks: **can we
 * open the laboratory on Monday?** That question is about staffing, master data and physical
 * benches — none of which a deploy can repair, and all of which somebody has to be told about in
 * the words of the runbook they will perform.
 *
 * So this is a CENSUS: a declared table of rows, one line of output each, three verdicts.
 *
 *   ok            the row is satisfied, read through the module's own loader
 *   RED           it is not, and `fix` is the runbook's own sentence for making it green
 *   NOT MODELLED  the schema does not hold this fact at all, and a human performs it — the row
 *                 names the runbook section they perform. It is NEVER printed green.
 *
 * ═══ WHY THE THIRD VERDICT EXISTS (§2b) ═══
 *
 * A census with two verdicts has to lie about the potassium of 6.8 at 02:00. `lab_critical_calls`
 * records the call; `opd_doctors` has no phone column, so the NUMBER THE BENCH RINGS IS NOT IN THE
 * SYSTEM. Reporting that green would be a readiness report that certifies a control nobody can
 * exercise; reporting it RED would be a permanent red row that trains its reader to ignore reds.
 * NOT MODELLED says the true thing: the artefact is a printed call list at the bench, refreshed
 * weekly, and here is the runbook section that describes it.
 *
 * ═══ IT READS THROUGH THE MODULES' OWN LOADERS — D3 ═══
 *
 * Every `check` below calls a module `index.ts` export, the module's own loader file where the
 * seam does not carry it (`opd/masters`, the shape `check-config-present.ts` already uses), or a
 * kernel loader. Not one selects from a table. `kernel/ops/validate.ts:20`'s recorded lesson is why: *a gate that builds its own view of
 * the configuration eventually validates something the engine will never see.* The side effect is
 * that a missing row produces THE ENGINE'S OWN error text, seed command included, and a loader
 * that throws is a RED row whose detail is the throw.
 *
 * ═══ IT REPORTS; IT ABORTS ONLY ON UAT — D3 ═══
 *
 * `deploy.sh` runs `standup:check all` after the configuration gate and prints it without obeying
 * it, exactly as it treats `seed-roles`' verdict: a statement about who has been hired is not a
 * reason to abort a deploy that has already migrated. As the UAT stand-up gate (T6) the exit code
 * IS the verdict, and it is read by a human standing at the bench.
 *
 * ═══ THE GATES ═══
 *
 * G1 the environment — facts about the box and the clock; no seed moves them.
 * G2 what the DEPLOY establishes — definitions, approval types, configuration rows, the stores.
 * G3 the hospital's master data — departments, the doctor of record, the catalogue, prices,
 *    licences. The owner's and the department head's acts.
 * G4 the people — who holds which role, at hospital scope.
 */
export type Gate = "G1" | "G2" | "G3" | "G4";
export type Verdict = "ok" | "RED" | "NOT MODELLED";

export type CheckRow = {
  gate: Gate;
  code: string;
  /** Answers the row through a module seam or a kernel loader. A throw is a RED whose detail is the throw. */
  check: (db: Db) => Promise<boolean>;
  /** The runbook's own sentence — the screen or command that turns this row green (D9). */
  fix: string;
};

export type NotModelledRow = {
  gate: Gate;
  code: string;
  /**
   * The runbook section a human performs instead. `section` is matched as TEXT and not as a
   * number: `lab-go-live.md` carries two sections numbered 11 and T6 renumbers one of them, so a
   * citation by number would go stale in the same phase that wrote it (D15).
   */
  runbook: { file: string; section: string };
  fix: string;
};

export type Row = CheckRow | NotModelledRow;
export const isNotModelled = (r: Row): r is NotModelledRow => "runbook" in r;

const LAB_ROLE_KEYS = ["lab_reception", "phlebotomist", "lab_technician", "pathologist"] as const;
const LAB_RUNBOOK = "docs/runbooks/lab-go-live.md";

/** Today in IST, as the AERB register's date functions want it. */
function istToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

async function labDepartmentId(db: Db): Promise<string | undefined> {
  const depts = await listDepartments(db, { activeOnly: true });
  return depts.find((d) => d.code.toUpperCase() === LAB_DEPARTMENT_CODE)?.id;
}

async function labDoctorsOfRecord(db: Db): Promise<{ registrationNo: string | null }[]> {
  const departmentId = await labDepartmentId(db);
  if (departmentId === undefined) return [];
  return listDoctors(db, { departmentId, activeOnly: true });
}

/**
 * ═══ A HOLDER WHO CANNOT SIGN IN IS NOT A HOLDER — MEASURED ON PRODUCTION 2026-09-21 ═══
 *
 * `usersHoldingRoleAtScope` (`kernel/workflow/roles.ts:53`) selects from `role_assignments` and
 * `temp_role_grants` and **never joins `users`**, so a DEACTIVATED account goes on satisfying every
 * row that counts holders. Production carries exactly two `admin` assignments at hospital scope and
 * one of them is `active = f`. The same deploy log therefore asserted both sides of one fact thirty
 * lines apart: *"full administrators (whole auth.* set, hospital scope, active): 1 — admin"* under
 * an ACT ON THIS banner, and `ok G4 hospital.second_administrator`. Of two answers on one page the
 * green one is the one a reader believes, which is what makes this worse than a red.
 *
 * ═══ FIXED HERE AND NOT IN `roles.ts`, AND THAT IS THE SMALLER CHANGE ═══
 *
 * That function is the workflow engine's role resolver — escalation targets, and the declared-ROLES
 * check `kernel/workflow/instances.ts` runs on every transition. Narrowing it would change who an
 * escalation reaches in every module at once and owes its own review. The census's question is the
 * census's to answer, in the shape `kernel/desk/staff.controller.ts:226` already uses for the team
 * roll-up: borrow the kernel resolver for WHO HOLDS IT, then drop the accounts that cannot act.
 * `kernel/auth/sessions.ts:78` refuses a session to an inactive user, so a deactivated holder can
 * perform no act any row below certifies — including a temp grant's, which is why the filter is
 * applied to the resolver's whole answer rather than to its permanent half.
 *
 * **THIS IS THE ONE PLACE IN THIS FILE THAT READS A TABLE RATHER THAN A LOADER** (D3, header), and
 * it is disclosed rather than hidden: `users.active` has no loader. `hospitalScopeHolders`
 * (`users-admin.controller.ts:139`) is active-aware and hospital-scoped but keyed on a PERMISSION,
 * and every row here is keyed on a ROLE KEY on purpose — a workflow transition consults roles and
 * not permissions (see `lab_role_held_*` below), so a permission-keyed census would answer a
 * different question from the engine's.
 */
async function activeHoldersAtHospitalScope(db: Db, roleKey: string): Promise<string[]> {
  const holders = await withTx(db, (tx) => usersHoldingRoleAtScope(tx, roleKey, "hospital"));
  if (holders.length === 0) return [];
  const active = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, holders), eq(users.active, true)));
  return active.map((r) => r.id);
}

/**
 * EVERY `*_held` ROW IS THIS PREDICATE, so the `active` filter reaches all eleven of them at once —
 * deliberate, and **it is a behaviour change, stated rather than slipped in**: a hospital whose only
 * `cashier`, `pathologist`, `ot_incharge` or `pcpndt_incharge` has been deactivated now reads RED
 * where it read `ok`. That is the same false green `second_administrator` was printing, one row at a
 * time — a role held only by an account that cannot log in is a seat nobody is sitting in, and §0's
 * warning ("a login holding all fifteen permissions and none of the four role keys … cannot draw
 * blood") is about the same gap from the other side.
 */
const heldAtHospitalScope = (roleKey: string) => async (db: Db): Promise<boolean> =>
  (await activeHoldersAtHospitalScope(db, roleKey)).length > 0;

/**
 * E3.4 (#732) — IPD's rows ask `ipd-golive-check`'s own items, so the census and the go-live check cannot disagree:
 * a row is ok exactly when that item PASSes (read-only, one transaction). The fix is the item's own sentence.
 */
function ipdRow(gate: Gate, code: string, item: string): CheckRow {
  const found = IPD_GOLIVE_ITEMS.find((i) => i.code === item);
  if (found === undefined) throw new Error(`standup-check: ipd-golive-check has no item "${item}"`);
  return {
    gate, code, fix: `ipd-go-live.md — ${found.fix}`,
    check: async (db) => (await runIpdGoLiveCheck(db, process.env, [found]))[0]?.verdict === "PASS",
  };
}

export const STANDUP_ROWS: Record<string, Row[]> = {
  /** Not a department: the rows every department's opening rests on. */
  hospital: [
    {
      gate: "G1", code: "ist_offset_is_0530",
      // §2b row 17. Six kernel and module files format in Asia/Kolkata; a container whose tz
      // database cannot resolve it does not fail — it silently formats in UTC, and the day
      // boundary of every report, every FY series and every night-mode window moves by 5h30.
      check: () => Promise.resolve(
        new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", timeZoneName: "longOffset" })
          .formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value === "GMT+05:30",
      ),
      fix: "the container has no Asia/Kolkata tz data — set TZ=Asia/Kolkata and rebuild the image",
    },
    {
      gate: "G2", code: "billing_config_present",
      check: async (db) => { await loadBillingConfig(db); return true; },
      fix: "run: pnpm --filter @hmis/core seed:billing",
    },
    {
      gate: "G2", code: "cash_law_thresholds_present",
      // §2b row 11 — a relative pays ₹2,10,000 in cash for a package. §269ST is enforced from
      // billing_config's thresholds; zeros are a counter that accepts any amount silently.
      check: async (db) => {
        const cfg = await loadBillingConfig(db);
        return cfg.cashBlockPaise > 0 && cfg.cashWarnPaise > 0 && cfg.panThresholdPaise > 0;
      },
      fix: "the §269ST thresholds are zero in billing_config — run: pnpm --filter @hmis/core seed:billing",
    },
    {
      gate: "G2", code: "gst_settings_present",
      check: async (db) => { await getGstSettings(db); return true; },
      fix: "run: pnpm --filter @hmis/core seed:tariff",
    },
    {
      gate: "G3", code: "supplier_gstin_on_invoice",
      /**
       * 2026-09-17 — RED until the letterhead carries the registered person's legal name and a valid
       * GSTIN. A tax invoice without them does not meet CGST Rules r.46(a), and the pharmacy bills
       * GST on every strip it sells. The owner gave both; the act is one command.
       */
      check: async (db) => {
        const { letterhead } = await loadOpdConfig(db);
        return letterhead.gstin !== undefined && letterhead.legalName !== undefined;
      },
      fix: 'put the trust\'s legal name and GSTIN on the letterhead: node dist/scripts/set-establishment-gst.js --gstin <GSTIN> --legal-name "<legal name>" --as <an opd_admin login> (dry run, then --apply)',
    },
    {
      gate: "G2", code: "patient_merge_registered",
      // §2b row 4 — duplicates minted during the paper-parallel pilot. Unregistered from Plan 05
      // until 2026-08-26, and every merge request threw `unknown_type` the whole time.
      check: async (db) => (await withTx(db, (tx) => getApprovalType(tx, "patient_merge"))) !== null,
      fix: "run: pnpm --filter @hmis/core seed:patients",
    },
    {
      gate: "G2", code: "registration_config_present",
      check: (db) => registrationConfigured(db),
      fix: "run: UHID_PREFIX=<PREFIX> pnpm --filter @hmis/core seed:registration",
    },
    {
      gate: "G2", code: "formulary_interactions_loaded",
      /**
       * ═══ AN INTERACTION CHECKER WITH AN EMPTY BOOK ANSWERS "NO INTERACTIONS" TO EVERYTHING ═══
       *
       * 16a is deployed and `opd/rx-checks.ts` runs on every prescription. With no pairs,
       * `listInteractionsAmong` returns an empty array and the prescriber is told nothing —
       * **indistinguishable, on screen, from a checker that ran and found the combination safe.**
       * That is the whole reason this row exists: the failure is silent and reassuring.
       *
       * IT IS A `hospital` ROW BECAUSE IT IS A UNIVERSAL FACT, and the consumer decides that. The
       * book is read by `opd/rx-checks.ts` and `opd/prescriptions.ts` — **prescribing, not
       * dispensing** — so it is not the pharmacy's, and every hospital that writes a prescription
       * needs it. It joins `billing_config_present` and `gst_settings_present` rather than a
       * department's set, and `formulary` stays a non-department in the classification map.
       *
       * IT IS G2: `deploy.sh:588` runs `seed-formulary-interactions.js`, so this is established by
       * the deploy. Class C reference data — no human act is owed, which is what separates it from
       * the five modules whose Class A ceremonies stranded them earlier.
       *
       * ═══ THE PREDICATE IS THE SEED'S OWN CENSUS, NOT `> 0` ═══
       *
       * `SEED_CENSUS` is exported by the seed and its comment says what it is: *"the census this
       * seed is expected to produce on an empty formulary."* A `> 0` row would go green on ONE pair
       * and certify "somebody ran the seed" while claiming to certify "the interaction book is
       * loaded" — a row that measures something other than what it reports (#175). Reading the
       * seed's own constant also means adding a pair moves this expectation with it: no number is
       * written here to go stale.
       *
       * `>=` and not `===`: a hospital may add pairs of its own, and equality would go RED on
       * correct curation. It still catches the cases that matter — never run, partially failed, or
       * seeded rows deleted.
       *
       * **WHAT THIS ROW DOES NOT CERTIFY, disclosed rather than implied.** The chain is
       * medicine -> `formulary_medicine_salts` -> salt -> pair. This seed creates SALTS and PAIRS
       * only; it creates no medicines and no medicine-to-salt mapping. So a hospital can be green
       * here and still fire no interaction, because its own item master is not mapped to moieties.
       * That is the pharmacy item master's path and its own gap; this row is honest about covering
       * the book and not the mapping.
       */
      /**
       * ═══ IT COUNTS; IT DOES NOT MEASURE A PAGE ═══
       *
       * The predicate used to be `(await listSalts(...)).length` and `(await listInteractions(db)).length`
       * — two unbounded reads whose LENGTH was the only thing wanted, which is the defect this row's
       * own comment warns about (#175) wearing the clothes of a harmless statistic. Their bounded
       * replacements are PAGES, and `(await pageSalts(db)).items.length` would report 50 for a
       * catalogue of 3,283: this row would go RED on a correctly seeded hospital, or — worse, once
       * somebody "fixed" it by raising the limit — go green on a number that is not the one it names.
       *
       * `catalogueCensus` asks the database to count, in one statement of scalar subqueries with no
       * row crossing the wire. `interactions` and not `activeInteractions`, matching the deleted
       * `listInteractions(db)`, which took no `activeOnly`: this row certifies the book was LOADED,
       * and a pair a hospital has deliberately retired is still a pair the seed put there.
       */
      check: async (db) => {
        const census = await catalogueCensus(db);
        return census.activeSalts >= SEED_CENSUS.salts && census.interactions >= SEED_CENSUS.pairs;
      },
      fix: "run: pnpm --filter @hmis/core seed:formulary — an empty interaction book answers \"no interactions\" to every prescription",
    },
    {
      gate: "G4", code: "second_administrator",
      // lab-go-live.md §1.3, and it is a blocker there rather than a nicety: DD11's separation of
      // duties is the lab's central control, and one pair of hands holding every role satisfies none.
      //
      // ACTIVE holders, and that predicate IS the 2026-09-21 fix: two `admin` assignments of which
      // one is deactivated is ONE pair of hands, and this row printed `ok` on exactly that state in
      // production while `seed:roles`' own census printed the shortfall on the same deploy. The
      // separation of duties this row exists for cannot be performed by an account that is refused
      // a session, so the count that matters is the count of people who can log in and act.
      check: async (db) => (await activeHoldersAtHospitalScope(db, "admin")).length >= 2,
      fix: "§1.3: create a SECOND administrator at /admin/users — one pair of hands cannot hold DD11. If the screen already lists two, read the ACTIVE column: a deactivated admin is still a `role_assignments` row and is still nobody at the door — reactivate them or appoint somebody else.",
    },
    {
      gate: "G1", code: "roster_masters_seeded",
      /**
       * PHASE R (R1) — **under `hospital`, and that placement is the finding, not an accident.**
       *
       * The roster is not a department (`standup-check.test.ts`'s classification map says so): it is
       * a layer over every one of them. And this census has an invariant — *every census module that
       * is not `hospital` has a go-live runbook* — whose exemption is `hospital` precisely because it
       * holds *"the rows every department's opening rests on"*. `org_departments` and
       * `roster_positions` are exactly that: no department's rota can be drafted, and no permission
       * can be checked at a department's scope, until both lists exist. A `roster` module key here
       * would have owed a runbook for a department that does not exist, or a second exemption.
       *
       * ONE row asking about BOTH lists, because a hospital with twenty-four departments and no
       * positions and one with seventeen positions and no departments are equally unable to open,
       * and two rows would have implied the census could be half green.
       */
      check: async (db) => {
        const { departments, positions } = await rosterMasterCounts(db);
        return departments > 0 && positions >= ROSTER_POSITIONS.length;
      },
      fix: "run `pnpm --filter @hmis/core seed:roster` (after `seed:roles` and `seed:opd`) — it seeds org_departments and the seventeen roster_positions, and is safe to re-run",
    },
    {
      gate: "G4", code: "roster_units_confirmed",
      /**
       * PHASE R (R3) — **the row that stops our arithmetic being presented as the regulator's.**
       *
       * UG-MSR 2023 dropped the units table altogether. The 22 units `seed:units` writes (the owner's table, 2026-10-04) are
       * unit per sanctioned senior resident — a good default, and NOT a number from the gazette
       * (20-U §2, owner §10.2). So every seeded team lands inactive, and this row stays RED until a
       * head of department has confirmed each one. It is under `hospital` for the reason the masters
       * row is: a census MODULE owes a go-live runbook, and the roster is not a department.
       */
      /**
       * **MEASURED, AND IT CHANGED THIS ROW — the same way it changed `radiology_devices_licensed`
       * one module over.** Written the obvious way as *"nothing is unconfirmed"*, this read GREEN on
       * a database with no teams at all: `unconfirmedTeams` returns `[]` when nothing has been
       * seeded, and an empty list satisfies "none outstanding". A row that certifies a control
       * nobody can exercise is worse than no row, and the fresh-database leg of
       * `standup-check.test.ts` is what caught it — the guard written for exactly this, doing
       * exactly its job.
       *
       * So the units must EXIST before their confirmation can be evidence of anything.
       */
      check: async (db) => {
        const teams = await listTeams(db);
        return teams.length > 0 && (await unconfirmedTeams(db)).length === 0;
      },
      fix: `each HOD confirms their department's units (seeded inactive by \`seed:roster\`; ${UNIT_COUNT} clinical units plus one night pool per unit-bearing department) — the establishment is this hospital's, not the NMC's, so a human ratifies it`,
    },
    {
      gate: "G3", code: "take_is_continuous",
      /**
       * PHASE R (R7) — **V11's half that no constraint can hold.** A department's take windows may
       * not OVERLAP, and an EXCLUDE says so; they may also not GAP, and absence is not a row, so
       * nothing in the database can refuse one. A gap is an hour in which a department has nobody
       * admitting, and the hospital finds out when an ambulance arrives.
       *
       * Green only when a published cycle EXISTS and has no hole — the emptiness lesson this file
       * learned twice (`radiology_devices_licensed`, then `roster_units_confirmed`): a department
       * with no cycle at all has no gaps, and that is not the same as being covered.
       */
      check: async (db) => {
        const now = new Date();
        const horizon = new Date(now.getTime() + HORIZON_DAYS * 86_400_000);
        /**
         * PHASE R (R10) — **THIS ROW USED TO READ GREEN ON THE EMPTINESS IT SAYS IT REFUSES.**
         *
         * It asked `listTeams(...)`, bound the answer to a variable called `cycles`, and refused
         * only when the hospital had no TEAMS. `seed:roster` seeds the units (inactive), so that
         * guard was satisfied from the first deploy — and `departmentsWithTakeGaps` iterates
         * `roster_cycles WHERE status = 'published'`, which with nothing published returns `[]`.
         * Empty gaps, row green, and every department admitting nobody.
         *
         * The comment above was already right and the code did not do it. That is the third time
         * this file has learned the same lesson (`radiology_devices_licensed`, then
         * `roster_units_confirmed`), so the population is now asked for BY NAME: a PUBLISHED CYCLE
         * must exist before "no gaps" is evidence of anything.
         */
        /**
         * R10, second pass: asking "is ANY cycle published?" was the same hole one level up.
         * `departmentsWithTakeGaps` iterates published CYCLES, so a department with none
         * contributes no gaps — publish Medicine's and Casualty still reads covered. The
         * population is every department that runs units, and each must have a cycle.
         */
        // The hospital has published SOMETHING. On a fresh database there are no unit-bearing
        // departments at all, and "every one of nothing has a cycle" is vacuously true — the same
        // emptiness this row keeps producing, met here for the third time while fixing it.
        if ((await publishedCycleCount(db)) === 0) return false;
        // …and every department that runs units has one of its own.
        if ((await departmentsWithoutPublishedCycle(db)).length > 0) return false;
        return (await departmentsWithTakeGaps(db, now, horizon)).length === 0;
      },
      fix: "publish each unit-bearing department's take cycle (`publishCycle`) so every hour inside the ninety-day horizon has an admitting unit — `departmentsWithTakeGaps` names the holes",
    },
    {
      gate: "G3", code: "resolver_has_a_roster",
      /**
       * PLAN 20 T7, and PHASE R (R10) — **the row for the state where the flag is on and every
       * escalation has quietly fallen back.**
       *
       * `ROSTER_RESOLVER_ENABLED` switches the kernel's consumers from `usersHoldingRole` to the
       * roster's own answer. V14 makes that safe when the flag is OFF: the answer is byte-identical
       * to the static one. It also makes it safe when the flag is ON and a position is UNDECLARED —
       * the resolver says `source: "static"` and falls back.
       *
       * What nothing covers is the middle: **flag ON, and not one roster published anywhere.** Every
       * question then falls back, correctly and silently, and the hospital believes it has switched
       * to a roster it has never published. Nobody is paged, because the fallback works.
       *
       * **RED UNTIL A ROSTER IS PUBLISHED, WHATEVER THE FLAG SAYS** — and the first draft of this
       * row got that wrong. It was written asymmetric (green while the flag is off, red only for
       * the lying combination), which reads well and breaks this census's own grammar: every G3 and
       * G4 row is RED until an ACT, and two existing tests say so. A row that is green because a
       * feature is switched OFF is a row that cannot tell "ready" from "not started".
       *
       * So the act is publishing a roster, the row is red until somebody performs it, and the flag
       * appears in the FIX rather than in the verdict — where it tells a reader which of the two
       * repairs they want.
       */
      check: async (db) => (await livePeriodCount(db, new Date())) > 0,
      fix: `either publish a roster (a department's rota, via \`publishPeriods\`) or unset ${ROSTER_RESOLVER_FLAG} — with the flag on and nothing published, every on-call question falls back to role holders and nothing says so`,
    },
    {
      gate: "G3", code: "aebas_entered_before_due",
      /**
       * 20-U U8b (plan §2.2) — **AEBAS takes leave, tours and holidays IN ADVANCE ONLY** (notice
       * 18.06.2024: "no retrospective incorporation/updation is allowed"). The roster knows every
       * approved one before it happens; the nodal officer enters it there by hand and marks it here
       * (`/roster/aebas`). RED when anything is due today — its first day is tomorrow or today — and
       * has not been marked.
       *
       * **AND RED ON AN EMPTY POPULATION.** A hospital that has never approved a leave or declared a
       * holiday through the roster has nothing overdue, and that is not evidence that anything
       * reaches AEBAS on time — it is evidence of nothing. The census's grammar: every G3 row is RED
       * until an act. The act here is the roster holding its first leave or holiday.
       *
       * HMIS never talks to AEBAS. This row reads the roster's own marks.
       */
      check: async (db) => {
        const c = await aebasCensus(db, new Date());
        return c.population > 0 && c.overdue === 0;
      },
      fix: "the AEBAS nodal officer enters today's items in AEBAS and marks each one entered at /roster/aebas (the medical superintendent's login, or a hospital-scope delegate of publish). If the screen is empty, the roster holds no approved leave or holiday yet — approve leave and declare holidays through the roster first; until then nothing shows that AEBAS is being kept in advance",
    },
  ],

  "front-desk": [
    {
      gate: "G2", code: "opd_config_present",
      check: async (db) => { await loadOpdConfig(db); return true; },
      fix: "run: pnpm --filter @hmis/core seed:opd",
    },
    {
      gate: "G3", code: "opd_visit_definition_active",
      /**
       * ═══ THE ROW WITHOUT WHICH NOT ONE PATIENT CAN BE REGISTERED ═══
       *
       * `encounters.ts` calls `startInstance(tx, OPD_VISIT_DEF_KEY, …)` on EVERY encounter open, and
       * `startInstance` throws `no_active_definition` for a key with no active row. **A deployment
       * whose `opd_visit` was never activated cannot open a visit at all** — the front desk stops on
       * the first walk-in of the first morning, and the refusal names a workflow key rather than
       * anything a receptionist can act on.
       *
       * IT WAS MISSING FOR THE WHOLE LIFE OF THIS CENSUS. `lab_definitions_active`,
       * `pharmacy_definition_active` and `radiology_definitions_active` were all here; **the one
       * definition all three of them depend on was not**, because `front-desk` had no go-live
       * runbook and the completeness test's population is the runbook files on disk. The census
       * could not be short a department it could not see.
       *
       * G3, NOT G2, AND THE GATE FOLLOWS THE CHANGE CLASS. `opd_visit` is **Class A** —
       * `CHANGE_CLASS_POLICY.A` requires `owner` + `medical_superintendent` approvals and a drafter
       * who is not the activator, so the ceremony takes FOUR humans. The lab's and the pharmacy's
       * definitions are Class C, which is why their seeds may activate them and why their rows are
       * G2; radiology's are Class A and its row is G3, and this one joins radiology's side.
       * **No seed may close this row.** A seed that activated a Class A definition would collapse a
       * two-key clinical-safety approval into an automated call, which is why §OPD-UNSEEDED is
       * answered with a runbook and this check rather than with a line in `seed-opd.ts`.
       */
      check: async (db) => (await withTx(db, (tx) => getActiveDefinition(tx, OPD_VISIT_DEF_KEY))) !== null,
      fix: "opd-go-live.md §2: activate `opd_visit` — `opd_admin` POSTs GET /opd/definition's JSON to /workflow/definitions, medical_superintendent and owner each POST .../approve, then owner POSTs .../activate. No seed can do this: it is Class A, and `owner` is the ONLY role holding workflow.definitions.activate",
    },
    {
      gate: "G3", code: "active_doctor_in_a_department",
      // `openVisitInTx` requires a department AND an active doctor in it; without the pair the
      // FIRST walk-in fails, not the seed.
      check: async (db) => {
        const depts = await listDepartments(db, { activeOnly: true });
        for (const d of depts) {
          if ((await listDoctors(db, { departmentId: d.id, activeOnly: true })).length > 0) return true;
        }
        return false;
      },
      fix: "create a department and an ACTIVE doctor in it at /opd/admin — openVisitInTx validates the pair",
    },
    {
      gate: "G4", code: "cashier_held",
      // §2b row 13 — the counter takes money and a drawer session must be open before it can.
      check: heldAtHospitalScope("cashier"),
      fix: "assign `cashier` at hospital scope at /admin/users — the drawer session cannot be opened without it",
    },
    { gate: "G4", code: "front_office_held", check: heldAtHospitalScope("front_office"),
      fix: "assign `front_office` at hospital scope at /admin/users" },
  ],

  lab: [
    {
      gate: "G3", code: "lab_department_active",
      check: async (db) => (await labDepartmentId(db)) !== undefined,
      fix: `§2: create the department code ${LAB_DEPARTMENT_CODE}, name Laboratory, active = true`,
    },
    {
      gate: "G3", code: "lab_doctor_of_record",
      check: async (db) => (await labDoctorsOfRecord(db)).length > 0,
      fix: "§2: create the pathologist of record as an opd_doctors row IN the LAB department",
    },
    {
      gate: "G3", code: "lab_doctor_registration_no",
      // §2b rows 5 and 20 — the NMC/state council number prints on every report's signatory block.
      // "It is what makes a laboratory report a document a court will read" (runbook §2).
      check: async (db) => (await labDoctorsOfRecord(db)).some((d) => (d.registrationNo ?? "").trim() !== ""),
      fix: "§2: set the pathologist's real registration_no — it prints on every report and a court reads it",
    },
    {
      gate: "G2", code: "lab_definitions_active",
      check: async (db) => {
        for (const key of LAB_DEF_KEYS) {
          if ((await withTx(db, (tx) => getActiveDefinition(tx, key))) === null) return false;
        }
        return true;
      },
      fix: "§5: done by seed:lab on every deploy — run: pnpm --filter @hmis/core seed:lab",
    },
    {
      gate: "G2", code: "lab_approval_type_registered",
      check: async (db) => (await withTx(db, (tx) => getApprovalType(tx, RELEASE_UNPAID_APPROVAL_TYPE))) !== null,
      fix: "§5: done by seed:lab on every deploy — run: pnpm --filter @hmis/core seed:lab",
    },
    {
      gate: "G3", code: "lab_orderable_present",
      check: async (db) => (await listOrderables(db)).length > 0,
      fix: "§4: load the owner's catalogue through POST /lab/catalogue/analytes then /orderables",
    },
    {
      gate: "G3", code: "lab_orderables_priced",
      // §4.5 — "an unpriced orderable fails at the DESK with `tariff_item_missing` in front of a
      // patient, not at seed time". The runbook's warning, made a check.
      check: async (db) => {
        const orderables = await listOrderables(db);
        if (orderables.length === 0) return false;
        const priced = new Set((await listPriceList(db)).map((r) => r.serviceId));
        return orderables.every((o) => priced.has(o.serviceId));
      },
      fix: "§4.5: every orderable needs a price in the ACTIVE tariff version, else the desk refuses tariff_item_missing",
    },
    {
      gate: "G3", code: "lab_range_sources_present",
      // §2b row 8 / §4.3 — NABL asks where every reference range came from.
      check: async (db) => {
        const orderables = await listOrderables(db);
        if (orderables.length === 0) return false;
        for (const o of orderables) {
          for (const a of await analytesFor(db, o.serviceId)) {
            const ranges = await rangesFor(db, a.id);
            if (ranges.length === 0 || ranges.some((r) => r.source.trim() === "")) return false;
          }
        }
        return true;
      },
      fix: "§4.3: every reference band needs a `source` naming where the range came from — NABL asks",
    },
    {
      gate: "G3", code: "lab_tariff_category_exempt",
      // §2b row 9 — lab services are GST-exempt. Whether the RATES are right is the CA's (O6) and
      // `validate:config`'s; whether the category is an exempt one is answerable here and now.
      check: async (db) => {
        const orderables = await listOrderables(db);
        if (orderables.length === 0) return false;
        const exempt = new Set((await listGstCategories(db)).filter((c) => c.exempt).map((c) => c.category));
        const byId = new Map((await listServices(db)).map((s) => [s.id, s]));
        return orderables.every((o) => {
          const category = byId.get(o.serviceId)?.category;
          return category !== undefined && exempt.has(category);
        });
      },
      fix: "§4: every lab orderable's tariff service must sit in a GST-EXEMPT category (healthcare services)",
    },
    {
      gate: "G3", code: "lab_bench_resource_present",
      check: async (db) => (await listResourcesOfKind(db, "bench")).length > 0,
      fix: "§6: create one `resources` row of kind `bench` per real bench and set each orderable's bench_key to match",
    },
    ...LAB_ROLE_KEYS.map((roleKey): CheckRow => ({
      gate: "G4", code: `lab_role_held_${roleKey}`,
      // §0 — THE ONE THING THAT WILL BITE YOU IF YOU SKIP IT. A login holding all fifteen lab.*
      // permissions and none of the four ROLE KEYS reaches every route and then cannot draw blood:
      // `kernel/workflow/instances.ts` checks the definition's declared ROLES against user_roles.
      check: heldAtHospitalScope(roleKey),
      fix: `§0/§3.5: assign the ROLE KEY \`${roleKey}\` at HOSPITAL scope at /admin/users — permissions are not consulted by a workflow transition`,
    })),
    {
      gate: "G3", code: "lab_critical_call_list",
      runbook: { file: LAB_RUNBOOK, section: "Drill A — a critical value at 02:00" },
      fix: "§10 drill A: `opd_doctors` has NO phone column — the number the bench rings at 02:00 is not in the system. The artefact is a printed call list at the bench, refreshed weekly.",
    } as NotModelledRow,
    {
      gate: "G3", code: "lab_report_ready_notice",
      runbook: { file: LAB_RUNBOOK, section: "## 11. What this build does NOT do" },
      fix: "kernel/notify has console adapters only: no provider, no TRAI DLT sender-id or template, no WABA template. NO PATIENT MESSAGE LEAVES THE BUILDING; the notice row is queued and not sent.",
    } as NotModelledRow,
    {
      gate: "G3", code: "lab_printer_destinations",
      runbook: { file: LAB_RUNBOOK, section: "## 6. Benches, resources and the physical laboratory" },
      fix: "§6: there is no printer destination registry — label, A4 and receipt printers are three devices at three seats. Record one test print per device per seat.",
    } as NotModelledRow,
    /**
     * ═══ Q5 — THE ANALYSER BRIDGE: ITS GUARD HAS SHIPPED, ITS BENCH HAS NOT ═══
     *
     * **THE PROHIBITION THIS ROW CARRIED IS LIFTED (2026-09-21), AND THE WAY IT WENT STALE IS THE
     * FIRST HALF OF THE LESSON.** It read *"17-E T7a's guard is NOT in the deployed base — do not
     * register a `lab_instruments` row and do not grant `lab_bridge` until the pending migrations
     * are deployed"*, and it went on printing that after the catch-up deploy that landed them.
     * A NOT MODELLED row re-measures nothing: **a sentence about a STATE is a sentence that will one
     * day be false and print anyway**, which is the same trap §D15 avoided by citing runbook
     * sections as text rather than by number. So the `fix` below names the ACT and its order, which
     * stays true whether or not an analyser is ever connected.
     *
     * VERIFIED IN THIS TREE BEFORE REWRITING, rather than taken on report: migration `0079`
     * (`drizzle/0079_lab_rerun_choice.sql`, journal idx 79) adds `reported_choice_at/_by/_reason`
     * and the partial unique `lab_results_one_choice_idx`; `currentValue` (`lab/results.ts:1144`)
     * reads `reportedChoiceAt` and returns `undefined` for two live values nobody has chosen
     * between; and `assertReportable` (`lab/verify.ts`) refuses `result_superseded` and
     * `rerun_unchosen` at VERIFY — D18's door, the one T7a was missing. `lab-go-live.md §11` now
     * says it in its own words: the interface EXISTS, no hospital has connected one, and the two
     * acts that make it reachable are deliberate human ones.
     *
     * ═══ WHY IT IS STILL `NOT MODELLED` — A DIFFERENT REASON NOW, WHICH IS THE INTERESTING PART ═══
     *
     * It was written first as a check — green while no instrument exists and nobody holds the role.
     * **The census rejected it on BOTH of its structural invariants** ("on a FRESH database every
     * checkable row is RED" and "after the deploy's seeds, exactly the G2 rows are green"), because
     * this census's grammar is **every row is RED until an act makes it green**: an inverted row —
     * green until somebody does something dangerous — makes green mean two things on one page, and
     * the dangerous meaning is the one that looks like "done".
     *
     * That argument was about the prohibition, and the prohibition is gone. What keeps the verdict
     * is the judgement underneath it: **whether an analyser is COMMISSIONED is not a fact any table
     * holds.** `lab_instruments` was 0 rows on production at the 2026-09-21 deploy, but `> 0` on it
     * would only certify that somebody typed a machine in — not that the machine on the bench is the
     * one whose codes were mapped, and not that the bench has ever seen what a rerun does to a
     * report. There is no seam to read it through either: `listInstruments` lives in
     * `lab/instruments.ts` and is not exported from `lab/index.ts`, and this file reads modules
     * through their own loaders (D3). A human adjudicates, and the row hands them the two sections
     * they perform.
     *
     * GATE LEFT AT G3 DELIBERATELY — it is half a G4 row and the classification had to be chosen
     * rather than inherited. The act that gates everything else is registering a MACHINE, which is
     * this hospital's master data (G3); the `lab_bridge` grant is a G4 fact that is not worth making
     * until the machine exists. `pharmacist_council_number` is the other row here whose subject is
     * half people and half register, and it sits the same way round.
     */
    {
      gate: "G3", code: "lab_bridge_not_open_before_its_guard",
      runbook: { file: LAB_RUNBOOK, section: "## 11. What this build does NOT do" },
      fix: "§11 and §13 step 3b: 17-E's PROHIBITION IS LIFTED — the guard shipped (migration 0079, and `assertReportable` in `lab/verify.ts` refuses `result_superseded` and `rerun_unchosen` at verify), so an analyser MAY now be connected. What is owed is a commissioning, in this order, and each step below says how to see for yourself whether it has been done. (1) the pathologist registers the analyser (`lab.instruments.manage`) and maps its codes per machine — a value that cannot be named PARKS rather than attaching by guess. (2) a `lab_bridge` SERVICE account is created for the machine: two permissions and nothing else, never a technologist's login, because an account that can both report and re-map codes can rename any test it reports. (3) the bench rehearses §13 step 3b before a patient does — post the same analyte twice as the bridge account, watch BOTH values stay live, and have the bench choose one with a reason; that state is reachable only through an analyser's own route, so no seed and no re-key will ever rehearse it for you. (4) write the rehearsal into `## 14. Executed on UAT` with the date and who watched it. Until (1) and (2) are done this row names work nobody has started; a human reads it and says which.",
    } as NotModelledRow,
  ],

  pharmacy: [
    {
      gate: "G2", code: "pharmacy_store_present",
      check: async (db) => (await findStoreByCode(db, OPD_PHARMACY_STORE_CODE)) !== undefined,
      fix: "§1.2: done by seed:pharmacy on every deploy — without it every claim refuses store_missing",
    },
    {
      gate: "G2", code: "pharmacy_retail_store_present",
      check: async (db) => (await findStoreByCode(db, RETAIL_PHARMACY_STORE_CODE)) !== undefined,
      fix: "§9: done by seed:pharmacy on every deploy — without it the walk-in counter refuses retail_store_missing",
    },
    {
      gate: "G2", code: "pharmacy_definition_active",
      check: async (db) => {
        for (const key of PHARMACY_DEF_KEYS) {
          if ((await withTx(db, (tx) => getActiveDefinition(tx, key))) === null) return false;
        }
        return true;
      },
      fix: "§1.2: done by seed:pharmacy on every deploy — run: pnpm --filter @hmis/core seed:pharmacy",
    },
    { gate: "G4", code: "pharmacy_role_held", check: heldAtHospitalScope("pharmacy"),
      fix: "§1.4: assign `pharmacy` to the registered pharmacist(s) at /admin/users" },
    {
      gate: "G3", code: "pharmacy_item_present",
      check: async (db) => (await listItems(db, { class: "drug", active: true })).length > 0,
      /**
       * ITS FIX TEXT USED TO NAME TWO ACTS AND ITS CHECK TESTED ONE. "register each medicine as a
       * drug ITEM at /materials/items, THEN FOR SALE at /pharmacy/items" — the second half was
       * never asked. A drug item that exists and was never registered for sale has no
       * `pharmacy_sale_items` row and no `RX-<code>` tariff service, so the counter refuses every
       * line with `unknown_sale_item` while this row reads green.
       *
       * They are also two different people: §2.2 is `materials_head` at /materials/items, §2.3 is
       * `pharmacy` at /pharmacy/items. **One row cannot certify two roles' work, and a row that
       * tries will be green for whichever half is easier.**
       */
      fix: "§2.2: create a drug ITEM for each medicine at /materials/items (materials_head). Registering it FOR SALE is §2.3 and is the next row.",
    },
    {
      gate: "G3", code: "pharmacy_sale_item_registered",
      check: async (db) => (await listSaleItems(db)).some((i) => i.active && i.itemActive),
      fix: "§2.3: register each drug item FOR SALE at /pharmacy/items (pharmacy) — it mints the RX-<code> tariff service the bill prices from",
    },
    {
      gate: "G3", code: "pharmacy_batch_in_stock",
      /**
       * `availableQty`, NOT a raw balance, and scoped to REGISTERED sale items.
       *
       * It asked `qtyOnHand > 0` over every balance at the store: no expiry filter, no recall
       * filter, no reserved/frozen deduction, and no check that the item can be sold at all. **An
       * expired batch has `qtyOnHand > 0`, so this read GREEN on a shelf the counter refuses every
       * line from** — and it is precisely the number `pharmacy-go-live.md` §2 spends six lines
       * explaining is not "N available".
       *
       * The row's claim is "there is stock". A human reads "the counter will dispense." Those came
       * apart the moment expiry was enforced at the pick, and this closes the gap by asking the
       * same predicate `fefoPick` picks from.
       */
      check: async (db) => {
        const store = await findStoreByCode(db, OPD_PHARMACY_STORE_CODE);
        if (store === undefined) return false;
        for (const item of (await listSaleItems(db)).filter((i) => i.active && i.itemActive)) {
          if ((await availableQty(db, store.id, item.itemId)) > 0) return true;
        }
        return false;
      },
      fix: "§2.5: GRN stock into PHARM-OPD with batch, expiry and the printed MRP per pack",
    },
    {
      gate: "G3", code: "pharmacy_gst_slab_set",
      /**
       * PHARMACY P16 — RED until every active drug item has a GST slab and every sale item's tariff
       * category matches it. A blank slab bills as exempt and reports no output tax; a stale
       * category bills at the rate the item had when it was registered for sale. Red on an empty
       * item master too (red until an act).
       */
      check: async (db) => {
        const plan = await gstSlabPlan(db);
        return plan.length > 0 && plan.every((p) => p.current !== null && !p.categoryStale);
      },
      fix: "§2.2: set each drug's GST slab — `set-drug-gst-slabs --as <pharmacist> --apply` fills blanks from the notification (5%; nil for the 36 listed drugs) and brings sale categories to their slab; /pharmacy/items shows the same list",
    },
    {
      gate: "G3", code: "pharmacy_retail_licence",
      /**
       * PHARMACY P19 — RED until a Form 20/21 retail licence covering today is recorded for
       * `PHARM-RETAIL`, and again from the day after it ends. Until then every walk-in sale refuses
       * (`retail_licence_missing` / `retail_licence_lapsed`); the OPD counter is unaffected.
       */
      check: async (db) => (await retailLicenceState(db, new Date())).state === "current",
      fix: "§9: the pharmacist in charge (or the owner, or the MS) records the retail store's Form 20 and Form 21 licence at /pharmacy/retail-licence — walk-in sales stay shut until it is recorded and current",
    },
    {
      gate: "G4", code: "pharmacist_council_number",
      /**
       * PHARMACY P2 — NOT MODELLED UNTIL THE REGISTER EXISTED; A CHECK NOW. Green when at least one
       * person who holds `pharmacy` has a current state council registration on file, because
       * verify and a scheduled hand-over refuse everyone else (`pharmacist_not_registered`): a
       * counter with role holders and no registrations cannot dispense a single Schedule H line.
       */
      // ACTIVE holders (2026-09-21), for the reason `activeHoldersAtHospitalScope` gives and for one
      // more that is local: `pharmacy_role_held` above now refuses a deactivated-only holder, and two
      // rows in one module disagreeing about who holds `pharmacy` is the C2 shape
      // (`users-admin.controller.ts`) — two pieces of code answering one question, each defensible
      // alone. A leaver's council registration stays on file for ever and vouches for nobody.
      //
      // AND NOT THE TRIAL ONE (decision 0008). The counter first ran on a clearly marked TRIAL registration filed so it
      // could work before the owner gave the real certificate. It is current, so it passes verify — and it kept this
      // row green on a counter whose bill and H1 register still say TRIAL. Only a real number counts here; TRIAL is
      // recognised by `isTrialRegistration`, the predicate the back office's needs list uses.
      check: async (db) => {
        const holders = await activeHoldersAtHospitalScope(db, PHARMACIST_ROLE);
        const today = istDayString(new Date());
        for (const userId of holders) {
          const reg = await currentRegistration(db, userId, today);
          if (reg !== null && !isTrialRegistration(reg.registrationNo)) return true;
        }
        return false;
      },
      fix: "§1.10: the pharmacist in charge files each pharmacist's state council registration at /pharmacy/pharmacists (never their own) — verify and a Schedule H/H1 hand-over refuse anyone without one. A TRIAL-* registration (decision 0008) does not count: file the real pharmacist's council, registration number and valid-until at /pharmacy/pharmacists, which replaces it",
    },
    {
      gate: "G4", code: "pharmacist_registration_not_lapsing",
      /**
       * PHARMACY P15 — RED while any `pharmacy` holder's current registration ends within
       * REGISTRATION_RENEWAL_NOTICE_DAYS, and while nobody has one at all (red until an act). The act that turns it green is filing the renewed
       * certificate; the day it lapses, verify refuses that pharmacist at the counter.
       */
      // ACTIVE holders, the same correction as the row above — a deactivated pharmacist's expiry
      // date is not a renewal anybody owes, and counting one would keep this row green on a counter
      // that has nobody left to refuse.
      check: async (db) => {
        const holders = await activeHoldersAtHospitalScope(db, PHARMACIST_ROLE);
        const today = istDayString(new Date());
        // Red until an act (the census grammar): with nothing on file there is nothing to vouch for.
        let anyCurrent = false;
        for (const userId of holders) {
          const reg = await currentRegistration(db, userId, today);
          if (reg === null) continue;
          anyCurrent = true;
          if (reg.validUntil != null && renewalDaysLeft(today, reg.validUntil) !== null) return false;
        }
        return anyCurrent;
      },
      fix: "§1.10: file each pharmacist's council registration, and renew any that ends within 60 days, at /pharmacy/pharmacists (the register screen names who) — the day one lapses, verify refuses that pharmacist",
    },
    {
      /**
       * PARITY P2 — green when `seed:materials` has registered BOTH purchase-order approval types
       * (the deploy's act). Without them `submitPurchaseOrder` refuses `unknown_type` and no order
       * the agent drafts can ever be approved.
       */
      gate: "G2", code: "pharmacy_po_approval_registered",
      check: async (db) => {
        for (const key of [PO_APPROVAL_TYPE, PO_OWNER_APPROVAL_TYPE]) {
          if ((await withTx(db, (tx) => getApprovalType(tx, key))) === null) return false;
        }
        return true;
      },
      fix: "§11: done by seed:materials on every deploy — run: pnpm --filter @hmis/core seed:materials",
    },
    {
      /**
       * PARITY P2 — green when an ACTIVE person holds `materials_head`, the approver of every purchase
       * order up to the limit (the owner decides above it). Red until somebody is assigned: with no
       * holder, a submitted order waits in a queue nobody can open.
       */
      gate: "G4", code: "pharmacy_po_approver_held",
      check: heldAtHospitalScope("materials_head"),
      fix: "§11: assign `materials_head` at /admin/users — the approver of purchase orders up to ₹50,000 (the owner approves above it; nobody approves an order they raised)",
    },
    {
      /**
       * PARITY P3 — green when `seed:materials` has registered `materials_payment_run_approval` (the
       * deploy's act). Without it `submitPaymentRun` refuses `unknown_type` and no supplier is paid.
       */
      gate: "G2", code: "pharmacy_payment_run_approval_registered",
      check: async (db) => (await withTx(db, (tx) => getApprovalType(tx, PAYMENT_RUN_APPROVAL_TYPE))) !== null,
      fix: "§12: done by seed:materials on every deploy — run: pnpm --filter @hmis/core seed:materials",
    },
    {
      /**
       * PARITY P3 — green when an ACTIVE person holds `owner`, the authoriser of every supplier payment
       * run. Red until somebody is assigned: a submitted run waits in a queue nobody can open.
       */
      gate: "G4", code: "pharmacy_payment_authoriser_held",
      check: heldAtHospitalScope("owner"),
      fix: "§12: assign `owner` at /admin/users — the owner authorises every supplier payment run in /approvals",
    },
    {
      /**
       * PARITY P3 — green when an ACTIVE person holds `materials_head` or `pharmacy_incharge`, who
       * record an authorised run as paid. The owner authorises and may never record, so a hospital
       * with only an owner cannot pay a supplier through the book.
       */
      gate: "G4", code: "pharmacy_payment_recorder_held",
      check: async (db) => (await activeHoldersAtHospitalScope(db, "materials_head")).length > 0
        || (await activeHoldersAtHospitalScope(db, "pharmacy_incharge")).length > 0,
      fix: "§12: assign `materials_head` or `pharmacy_incharge` at /admin/users — they record a payment run paid (never the owner who authorised it)",
    },
    {
      /**
       * PARITY P4 — green when an ACTIVE person holds `materials_head`, who approves a return to a
       * supplier (`materials.returns.approve`). Red until somebody is assigned: the agent's drafts wait
       * for an approver who does not exist, and expired stock sits past its return window.
       */
      gate: "G4", code: "pharmacy_return_approver_held",
      check: heldAtHospitalScope("materials_head"),
      fix: "§13: assign `materials_head` at /admin/users — the head approves every return to a supplier (never one they drafted; the approver never dispatches it)",
    },
    {
      /**
       * PARITY P4 — green when `seed:materials` has registered `materials_stock_adjustment` (the
       * deploy's act), the approval a destruction write-off files. Without it `raiseWriteOff` refuses
       * `unknown_type` and expired stock cannot be destroyed through the book.
       */
      gate: "G2", code: "pharmacy_writeoff_approval_registered",
      check: async (db) => (await withTx(db, (tx) => getApprovalType(tx, STOCK_ADJUSTMENT_APPROVAL_TYPE))) !== null,
      fix: "§13: done by seed:materials on every deploy — run: pnpm --filter @hmis/core seed:materials",
    },
    {
      /**
       * PARITY P4 — green when an ACTIVE person holds `medical_superintendent`, who approves a
       * destruction write-off (`materials_stock_adjustment`). Red until somebody is assigned: a
       * raised write-off waits in a queue nobody can open and the expired stock stays on the shelf.
       */
      gate: "G4", code: "pharmacy_writeoff_approver_held",
      check: heldAtHospitalScope("medical_superintendent"),
      fix: "§13: assign `medical_superintendent` at /admin/users — the MS approves every destruction write-off in /approvals",
    },
    {
      /**
       * PARITY P5 — green when the accountant has confirmed the TallyPrime ledger names once (a row in
       * `pharmacy_tally_config`). Red until then: the Tally export refuses, because the defaults are
       * names, not the hospital's Tally company's ledgers.
       */
      gate: "G3", code: "pharmacy_tally_ledgers_confirmed",
      check: tallyLedgersConfirmed,
      fix: "§15: the accountant opens /pharmacy/office/reports → 9 Tally export → L, types each ledger as TallyPrime names it, and saves",
    },
    {
      /**
       * PHARMACY P6 — green when `seed:pharmacy` has created the controlled-drug cabinet `PHARM-NDPS` and
       * marked it controlled (the deploy's act). Without it no narcotic or Schedule X drug can be received,
       * picked or handed over: the ledger holds them nowhere else.
       */
      gate: "G2", code: "pharmacy_controlled_store_present",
      check: async (db) => (await controlledStore(db)) !== undefined,
      fix: "§16: done by seed:pharmacy on every deploy — run: pnpm --filter @hmis/core seed:pharmacy",
    },
    {
      /**
       * PHARMACY P6 — RED until the hospital's recognition as a Recognised Medical Institution (NDPS Rules
       * r.52-O, Form 3G) is recorded and covers today, and again from the day after it ends. Until then every
       * narcotic line is refused (`ndps_not_dispensed_here`).
       */
      gate: "G3", code: "pharmacy_ndps_rmi_licence",
      check: async (db) => (await controlledLicenceStates(db, new Date())).ndps_rmi.state === "current",
      fix: "§16: the pharmacist in charge (or the owner, or the MS) records the Form 3G recognition at /pharmacy/office → Controlled → L — narcotic drugs stay refused until it is current",
    },
    {
      /**
       * PHARMACY P6 — RED until the Schedule X retail licence (D&C Rules r.61(3), Form 20F) is recorded and
       * covers today (to the retention-fee date). Until then every Schedule X line is refused, as it always was.
       */
      gate: "G3", code: "pharmacy_schedule_x_licence",
      check: async (db) => (await controlledLicenceStates(db, new Date())).schedule_x.state === "current",
      fix: "§16: record the Form 20F licence at /pharmacy/office → Controlled → L — Schedule X stays refused until it is current",
    },
    {
      /**
       * PHARMACY P6 — green once at least one doctor's training in pain relief and palliative care or opioid
       * substitution therapy is on file (NDPS Rules r.2(ib)). Red until then: no narcotic line can be handed
       * over, because no prescriber here is one the rules recognise.
       */
      gate: "G3", code: "pharmacy_end_prescriber_recorded",
      check: anyEndPrescriber,
      fix: "§16: the pharmacist in charge records each trained doctor at /pharmacy/office → Controlled → L (the course and year from the certificate)",
    },
    {
      /**
       * PHARMACY P6 — green when an ACTIVE person holds `pharmacy.ndps.custody` and a DIFFERENT active person
       * holds `pharmacy.ndps.witness`: every movement at the cabinet is two people. Red until both seats are
       * filled — with one, nothing leaves the cabinet.
       */
      gate: "G4", code: "pharmacy_custodian_pair_held",
      check: custodianPairHeld,
      fix: "§16: assign `pharmacy_incharge` or `pharmacy` (the key) and a second person with `pharmacy.ndps.witness` (a pharmacist, the MS or the materials head) at /admin/users",
    },
    {
      /**
       * PHARMACY P6 (patient messages) — RED until a real gateway carries patient messages: the owner has
       * contracted a DLT-registered SMS aggregator or a WhatsApp Business provider (procurement), and the
       * operator has set `NOTIFY_PROVIDER=live` with that channel's keys. Until then every bill and reminder
       * is a masked log line. G1: it is a fact about the box's environment, and no seed moves it.
       */
      gate: "G1", code: "pharmacy_messaging_provider_live",
      check: async () => pharmacyMessagingProviderLive(),
      fix: "§18: the owner contracts an SMS gateway (DLT-registered) and/or WhatsApp Business; the operator sets NOTIFY_PROVIDER=live and that channel's keys for the API and the worker, and restarts both",
    },
    {
      /**
       * PHARMACY P6 (patient messages) — RED until the DLT content-template id of BOTH the bill and the
       * reminder is recorded. A live SMS gateway refuses a template without one (TRAI would drop it anyway),
       * so the bill would never reach a phone.
       */
      gate: "G3", code: "pharmacy_dlt_template_ids_recorded",
      check: pharmacyDltTemplateIdsRecorded,
      fix: "§18: register both messages on the DLT portal (the office's Messages side shows their exact text), then the pharmacist in charge records each content-template id at /pharmacy/office?view=messages",
    },
    {
      /**
       * PHARMACY STAGE D5 — RED until an ACTIVE user holds `antimicrobial_steward` at hospital scope. Until then every
       * restricted antimicrobial line (WHO AWaRe Reserve, the carbapenems, and whatever the hospital adds) is refused
       * at verify and hand-over with `antimicrobial_steward_not_appointed`. Role-keyed, like every `*_held` row: the
       * approval type routes to the role, not to a permission.
       */
      gate: "G4", code: "antimicrobial_steward_appointed", check: heldAtHospitalScope("antimicrobial_steward"),
      fix: "§1.11: assign `antimicrobial_steward` at /admin/users — the infectious-disease physician; else the clinical microbiologist; else the AMSP lead the medical superintendent names. Without one, no restricted antimicrobial leaves the counter",
    },
  ],

  /**
   * ═══ THE OT, ADDED 2026-09-07 — the module `seed-ot.ts` already named a runbook for ═══
   *
   * The census had no `ot` row set at all, so `standup:check` could not report the department in any
   * state. That is the same blind spot §OPD-UNSEEDED had, one module over, and it is why the
   * completeness guard's population had to become the census's own modules rather than the runbook
   * files on disk — a module absent from BOTH is invisible to a check that walks either one.
   *
   * `seed-ot.ts` is the most honest seed in the tree: it drafts the three definitions, refuses to
   * activate anything, and says so on stdout. What it could not do is tell anyone LATER, which is
   * what these rows are for.
   */
  ot: [
    /**
     * ═══ A MUST-NOT-OPEN-WITHOUT ROW, AND THE CONDITION IS NOT THE DEFECT ═══
     *
     * `ot/bill.ts` bucketed day-care discharges by UTC date in an IST hospital, so an orphan scan
     * for "today" missed a 02:00 IST discharge — and that function's own header says such an
     * encounter "is reported HERE or by nobody". The arithmetic is the LIMS lane's to fix and is
     * not what this row is about.
     *
     * **The condition this row states is the one that outlives the fix: the orphan report is the
     * only path a day-care discharge has, and a report nobody holds the role to read is a report
     * that does not exist.** So the OT must not open for day-care work until somebody holds
     * `ot_incharge` at hospital scope. G4, because it is a fact about the hospital's people and no
     * deploy can write it.
     */
    {
      gate: "G4", code: "ot_incharge_held",
      check: heldAtHospitalScope("ot_incharge"),
      fix: "assign `ot_incharge` to a named human at /admin/users — the day-care orphan report is read by that role or by nobody",
    },
    {
      gate: "G2", code: "ot_approval_types_registered",
      // `seed:ot` registers both, and `deploy.sh` runs `seed-ot.js` — so this IS a deploy fact.
      check: async (db) => {
        for (const t of [DEFINITION_PUBLISH_APPROVAL_TYPE, DEPOSIT_EXCEPTION_APPROVAL_TYPE]) {
          /**
           * `!== null`, and the first draft of this line said `=== undefined`. `getApprovalType`
           * returns `ApprovalTypeRow | null`, so that comparison was NEVER true and the row read
           * **green over an empty table** — a check that verifies nothing, which is worse than no
           * check. The fresh-database assertion caught it; the two rows above already had it right.
           */
          if ((await withTx(db, (tx) => getApprovalType(tx, t))) === null) return false;
        }
        return true;
      },
      fix: "run: pnpm --filter @hmis/core seed:ot — registers ot_definition_publish and ot_deposit_exception",
    },
    {
      gate: "G2", code: "ot_theatre_present",
      // `ensureOtUnit` creates the theatre and its recovery bays; without a theatre nothing can be
      // scheduled, and `assignResource` has nothing to hold.
      check: async (db) => (await listResourcesOfKind(db, "theatre")).length > 0,
      fix: "run: pnpm --filter @hmis/core seed:ot — creates the day-care theatre and its recovery bays",
    },
    {
      /**
       * ═══ THE TWO CLASS A DEFINITIONS, AND NO SEED MAY CLOSE THIS ROW ═══
       *
       * `daycare_case` and `ot_gate` are `changeClass: "A"` — owner + medical_superintendent, and a
       * drafter who is not the activator. **Nothing in the tree drafts them**: unlike the three
       * `ot_definitions` below, which `seed:ot` drafts and leaves inactive, these two have no seed
       * at all and the whole ceremony belongs to the runbook. Radiology's identical pair is G3 for
       * the same reason and this row is modelled on it.
       */
      gate: "G3", code: "ot_workflow_definitions_active",
      check: async (db) => {
        for (const key of [DAYCARE_CASE_DEF_KEY, OT_GATE_DEF_KEY]) {
          if ((await withTx(db, (tx) => getActiveDefinition(tx, key))) === null) return false;
        }
        return true;
      },
      fix: "ot-go-live.md §2: draft, two-key approve and activate `daycare_case` and `ot_gate`. Class A — no seed can do this, and `owner` is the ONLY role holding workflow.definitions.activate",
    },
    {
      /**
       * The module's OWN definitions — a different table and a different governance from the two
       * above. `seed:ot` drafts three of the four and publishes none; **`privileges` it does not
       * even draft**, because which surgeon may perform which procedure is this hospital's fact and
       * no seed can guess it. A published `privileges` is what `ot_gate` checks a surgeon against.
       */
      gate: "G3", code: "ot_definitions_published",
      check: async (db) => {
        for (const kind of OT_DEFINITION_KIND_VALUES) {
          // `undefined` IS this loader's empty (it returns `rows[0]`), unlike `getApprovalType`
          // above, which returns `null`. Checked, not assumed — the two differ in the same file.
          if ((await activeDefinitionRow(db, kind)) === undefined) return false;
        }
        return true;
      },
      fix: "ot-go-live.md §3-§4: the medical superintendent publishes criteria, deposit_policy and pacu_thresholds (seeded as DRAFTS), and drafts AND publishes `privileges`, which no seed writes",
    },
    { gate: "G4", code: "ot_surgeon_held", check: heldAtHospitalScope("surgeon"),
      fix: "assign `surgeon` at hospital scope at /admin/users — no case can be booked without one" },
    { gate: "G4", code: "ot_anaesthetist_held", check: heldAtHospitalScope("anaesthetist"),
      fix: "assign `anaesthetist` at hospital scope at /admin/users — the anaesthesia gate has no holder without it" },
  ],

  /**
   * E3.4 (#732) — RULED A DEPARTMENT at the IPD cutover lane: beds, wards and admissions are commissioned on a go-live
   * day (`ipd-go-live.md`). Nothing here is a deploy fact — no seed in `deploy.sh` touches IPD — so every row is G3 or
   * G4 and every one is RED until the owner's and the wards' acts. The full list, with the approvers and the
   * warnings, is `scripts/ipd-golive-check.ts`; these rows are the subset the hospital-wide census carries.
   */
  ipd: [
    ipdRow("G3", "ipd_admission_workflow_active", "admission_workflow_active"),
    ipdRow("G3", "ipd_approval_types_registered", "approval_types_registered"),
    ipdRow("G3", "ipd_rate_card_complete", "rate_card_complete"),
    ipdRow("G3", "ipd_services_on", "ipd_services_on"),
    ipdRow("G3", "ipd_beds_loaded", "beds_loaded"),
    ipdRow("G3", "ipd_beds_consistent", "beds_consistent"),
    {
      gate: "G3", code: "ipd_incumbent_beds_marked",
      runbook: { file: "docs/runbooks/ipd-go-live.md", section: "Mark the incumbent beds" },
      fix: "on cutover night the ward in-charges list every bed still holding an old-system patient and IT marks them with scripts/mark-incumbent-beds.ts; zero incumbents is a valid answer, so no row can tell a skipped step from an empty hospital",
    },
    ipdRow("G4", "ipd_approvers_held", "approvers_held"),
    ipdRow("G4", "ipd_role_held_ward_nurse", "role_held:ward_nurse"),
    ipdRow("G4", "ipd_role_held_nursing_supervisor", "role_held:nursing_supervisor"),
    ipdRow("G4", "ipd_role_held_dietician", "role_held:dietician"),
    ipdRow("G4", "ipd_role_held_kitchen_staff", "role_held:kitchen_staff"),
  ],

  /**
   * ═══ THE PCPNDT REGISTER — a department by every test that made the other five (2026-09-07) ═══
   *
   * Master data no deploy can supply (`pcpndt_registrations` and its machines and persons), human
   * acts no seed may perform (`form-f.ts`: *"a Form F is signed by a person — a system actor cannot
   * write or verify one"*), **and until this row set nothing anywhere checked that any of it
   * existed.** A hospital could stand this system up, scan patients, and hold no register at all
   * with no row going red.
   *
   * THERE IS NO `seed-pcpndt.ts`, SO NOTHING HERE IS G2. Every row below is an act by a person with
   * a legal obligation — the registration certificate, the Form B machine list, the list of doctors
   * who may scan. That is the whole shape of this module and `registrations.ts`'s own header calls
   * it *"the posture": this file seeds nothing.*
   *
   * THE STATUTE DOES NOT CHANGE THE ENGINEERING, BUT IT CHANGES WHAT SILENCE COSTS. The PCPNDT Act
   * governs sex determination and the register is the legal artefact; a missing row here is not an
   * inconvenience at the counter.
   */
  pcpndt: [
    {
      gate: "G3", code: "pcpndt_registration_active",
      /**
       * The premises certificate, valid TODAY. `validTo` is checked because a lapsed registration is
       * exactly the state O-7's hard block exists for, and a census that reported "a registration
       * exists" while it expired last month would be the report that let the scan happen.
       */
      check: async (db) => (await activeRegistrations(db, istDayString(new Date()))).length > 0,
      fix: "pcpndt-go-live.md §2: POST /pcpndt/registrations with the premises registration number and its validity window — the certificate's own dates, never today's",
    },
    {
      gate: "G3", code: "pcpndt_machine_registered",
      /** Form B's list. `assertMachineRegistered` refuses acquisition without it, per machine. */
      check: async (db) => {
        for (const r of await activeRegistrations(db, istDayString(new Date()))) {
          if ((await registeredMachines(db, r.id)).length > 0) return true;
        }
        return false;
      },
      fix: "pcpndt-go-live.md §3: POST /pcpndt/registrations/:id/machines for EVERY ultrasound machine on the Form B declaration — an unregistered machine refuses at acquisition",
    },
    {
      gate: "G4", code: "pcpndt_person_registered",
      /**
       * E1's decisive edge case as a row: the 02:00 suspected ectopic with the sonologist at home.
       * **The doctor who scans is a registered person or the scan does not happen**, so the answer
       * is to register every doctor who may ever scan rather than to build a bypass.
       */
      check: async (db) => {
        for (const r of await activeRegistrations(db, istDayString(new Date()))) {
          if ((await registeredPersons(db, r.id)).length > 0) return true;
        }
        return false;
      },
      fix: "pcpndt-go-live.md §4: POST /pcpndt/registrations/:id/persons for every doctor who may ever acquire a covered scan, including the ones who only cover nights",
    },
    { gate: "G4", code: "pcpndt_incharge_held", check: heldAtHospitalScope("pcpndt_incharge"),
      fix: "assign `pcpndt_incharge` at hospital scope at /admin/users — nobody can verify a Form F without it" },
    {
      gate: "G3", code: "pcpndt_certificate_displayed",
      /**
       * THE THIRD VERDICT, and this is what it is for. The Act requires the registration certificate
       * to be DISPLAYED at the premises; no column holds that fact and no query can answer it.
       * Reporting it green would certify a legal display nobody made; reporting it RED would be a
       * permanent red that trains its reader to ignore reds.
       */
      runbook: { file: "docs/runbooks/pcpndt-go-live.md", section: "## 6. The wall" },
      fix: "hang the registration certificate where patients can see it, and keep the Form F register available for inspection",
    } as NotModelledRow,
  ],
  radiology: [
    {
      /**
       * **G3 and not G2, and the classification IS the finding.** G2 is what a deploy establishes;
       * the lab's and the pharmacy's equivalents sit there because a seed activates them. These
       * are change-class **A**, so activating one takes three distinct humans — no deploy can write
       * them, which is the definition of G3.
       */
      gate: "G3", code: "radiology_definitions_active",
      /**
       * MEASURED 2026-09-06 by standing the department up on an empty database: `imaging_study` and
       * `imaging_gate` are activated by **no seed and no script** — `RADIOLOGY_WORKFLOW_DEFINITIONS`
       * is referenced by the e2e test and the test helper and by nothing else. Without them a placed
       * order produces no study, and **there is no refusal to read**, because the failure is in
       * `handleOrderPlaced` inside the worker: the route returns 201 and the reception screen stays
       * empty. That silence is why this row is worth more than the others in the set.
       *
       * The `fix` is a runbook section rather than a command, and that is deliberate — these are
       * change-class **A**, so activating them needs three distinct humans (a drafter, two approvers,
       * and an activator who is not the drafter). A census can say the definitions are missing; it
       * must not pretend a script can supply them.
       */
      check: async (db) => {
        for (const key of [IMAGING_STUDY_DEF_KEY, IMAGING_GATE_DEF_KEY]) {
          if ((await withTx(db, (tx) => getActiveDefinition(tx, key))) === null) return false;
        }
        return true;
      },
      fix: "radiology-go-live.md §3: three named humans — a drafter, owner + medical superintendent approving, and an activator who is not the drafter",
    },
    {
      gate: "G2", code: "radiology_study_types_active",
      // MEASURED 2026-09-06 and REPORTED rather than fixed here: `seed-radiology.js` exists, is in
      // package.json, and `deploy.sh` DOES NOT RUN IT — so this Class-C definition is established
      // by no deploy, which is the same defect 11i T1 closed for the lab. Fixing it belongs to the
      // radiology lane's own stand-up, not inside the lab's phase; the census's job is to say so.
      check: async (db) => (await activeStudyTypes(db)).length > 0,
      fix: "run: pnpm --filter @hmis/core seed:radiology — NOTE deploy.sh does not run it (11i finding)",
    },
    {
      /**
       * 18-S RS4 — stand-up precondition 6, as a row. Every `RAD-` (and `LAB-`) service is category
       * `investigation`, and with no `gst_config` row for it pricing any imaging line refuses. G2
       * because `seed:tariff` — which `deploy.sh` runs — writes it (ruling 2: exempt, 0%, SAC 9993).
       */
      gate: "G2", code: "radiology_investigation_gst",
      check: async (db) => (await listGstCategories(db)).some((c) => c.category === "investigation"),
      fix: "run: pnpm --filter @hmis/core seed:tariff — it writes the `investigation` category (exempt, SAC 9993) when absent",
    },
    {
      gate: "G3", code: "radiology_device_present",
      check: async (db) => (await listResourcesOfKind(db, "device")).length > 0,
      // CORRECTED 2026-09-06: this named an act with no door. 18-S RS4 built the door: the Setup
      // station registers a machine (POST /radiology/setup/devices); `seed:radiology` still seeds five.
      fix: "radiology-go-live.md §5: register each machine at Radiology → Setup → Machines (code, room, AE title), or run seed:radiology for the standard five",
    },
    {
      gate: "G3", code: "radiology_devices_licensed",
      // 18c §0: ionising acquisition refuses `device_not_licensed` from the moment 0060-0065 land.
      //
      // MEASURED, AND IT CHANGED THIS ROW: `unlicensedDevices` returns [] on a database with no
      // devices at all, so "none unlicensed" read GREEN on an empty box — a row that certified a
      // control nobody could exercise, which is the exact failure the third verdict exists to
      // avoid one column over. The register holding no machine cannot be evidence that every
      // machine has its paper, so the row now requires a device to exist before it can be green.
      check: async (db) => {
        const devices = await listResourcesOfKind(db, "device");
        return devices.length > 0 && (await unlicensedDevices(db, istToday())).length === 0;
      },
      fix: "18c §2: file each ionising machine's AERB licence at /radiology/radiation-safety until GET /aerb/licences/gaps is empty",
    },
    {
      /**
       * 18-S RS12 — PACS NOT CONFIGURED until a `pacs_settings` book names the archive (ruling 6:
       * on-premise Orthanc + OHIF). G3: the archive is the hospital's equipment and its address is the
       * owner's infrastructure act; no deploy writes it. Red on every box until then, and that is true:
       * the department runs on films and typed doses, and the seams wait.
       */
      gate: "G3", code: "radiology_pacs_configured",
      check: async (db) => pacsArchiveConfigured(db),
      fix: "radiology-pacs-go-live.md §4: publish pacs_settings with viewer 'ohif', enabled, and the archive block (Orthanc AE title + address) once the owner's infra person has installed it",
    },
    {
      /**
       * 18-S RS8a / ruling 4 — a report is signed only by someone on the published list of
       * authorised signatories (the print carries their qualification and council number). G3: a
       * governed book, drafted by the HOD and approved by the MS — no deploy writes it. Until it is
       * green, `signReport` refuses every signature with `signer_credentials_missing`.
       */
      gate: "G3", code: "radiology_report_signatories",
      check: async (db) => {
        const row = await activeImagingDefinitionRow(db, "report_signatories");
        return row !== undefined && parseImagingDefinitionBody("report_signatories", row.body).signatories.length > 0;
      },
      fix: "radiology-go-live.md §13: the head of radiology drafts the list of authorised signatories (qualification, council number) at Radiology → Setup → Books; the medical superintendent approves it",
    },
    {
      gate: "G4", code: "radiology_rso_appointed",
      // §2b row 20 — the RSO's AERB approval. A named human with a live appointment row.
      check: async (db) => (await appointments(db, { onDate: istToday() })).some((a) => a.personRole === "rso"),
      fix: "18c §3: record the Radiological Safety Officer's appointment at /radiology/radiation-safety",
    },
  ],

};

export type RowResult = { module: string; gate: Gate; code: string; verdict: Verdict; fix: string; detail?: string };

/**
 * Decision 0085 invariant 1 — the census modules `moduleName` names. `all` leaves out a department whose module is
 * switched off (`ipd` while `HMIS_MODULES_ON` does not name it), so production's deploy census prints none of its rows;
 * a department asked for by name answers whatever the switch says (the go-live rehearsal on staging).
 */
export function censusModuleNames(moduleName: string, isOn: ModuleSwitch = envModuleSwitch): string[] {
  return moduleName === "all" ? Object.keys(STANDUP_ROWS).filter((name) => isOn(name)) : [moduleName];
}

export async function runCensus(db: Db, moduleName: string, isOn: ModuleSwitch = envModuleSwitch): Promise<RowResult[]> {
  const names = censusModuleNames(moduleName, isOn);
  const out: RowResult[] = [];
  for (const name of names) {
    const rows = STANDUP_ROWS[name];
    if (rows === undefined) throw new Error(`standup:check: unknown module "${name}" — declared: ${Object.keys(STANDUP_ROWS).join(", ")}, all`);
    for (const row of rows) {
      if (isNotModelled(row)) {
        out.push({ module: name, gate: row.gate, code: row.code, verdict: "NOT MODELLED", fix: `${row.runbook.file} — ${row.runbook.section}: ${row.fix}` });
        continue;
      }
      try {
        const ok = await row.check(db);
        out.push({ module: name, gate: row.gate, code: row.code, verdict: ok ? "ok" : "RED", fix: row.fix });
      } catch (e) {
        // A loader that THROWS is the engine's own refusal, seed command and all. That text is
        // more useful than any sentence this file could write about it.
        out.push({
          module: name, gate: row.gate, code: row.code, verdict: "RED", fix: row.fix,
          detail: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }
  return out;
}

export function censusLines(results: RowResult[]): string[] {
  return results.map((r) =>
    `${r.verdict.padEnd(12)} ${r.gate} ${r.module}.${r.code} — ${r.fix}${r.detail === undefined ? "" : ` [${r.detail}]`}`,
  );
}

/** RED is the only verdict that fails. NOT MODELLED is a fact about the schema, not a failure. */
export const anyRed = (results: RowResult[]): boolean => results.some((r) => r.verdict === "RED");

async function main(): Promise<void> {
  const moduleName = process.argv[2] ?? "all";
  const { db, pool } = createDb(requireEnv("DATABASE_URL"));
  try {
    const results = await runCensus(db, moduleName);
    for (const line of censusLines(results)) console.log(line);
    const red = results.filter((r) => r.verdict === "RED").length;
    const notModelled = results.filter((r) => r.verdict === "NOT MODELLED").length;
    console.log(`standup:check ${moduleName}: rows=${results.length} red=${red} not_modelled=${notModelled}`);
    if (anyRed(results)) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((e: unknown) => { console.error(e); process.exit(1); });
}
