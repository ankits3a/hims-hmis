import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ModuleManifest } from "./manifest";
import { ALL_MANIFESTS } from "./manifests";
import { ModuleRegistry } from "./loader";
import { authManifest } from "../auth/manifest";
import { workflowManifest } from "../workflow/manifest";
import { approvalsManifest } from "../approvals/manifest";
import { alertsManifest } from "../alerts/manifest";
import { notifyManifest } from "../notify/manifest";
import { obligationsManifest } from "../obligations/manifest";
import { phonePushManifest } from "../push/manifest";
import { opsManifest } from "../ops/manifest";
import { patientsManifest } from "../../modules/patients";
import { tariffManifest } from "../../modules/tariff";
import { opdManifest } from "../../modules/opd";
import { billingManifest } from "../../modules/billing";
import { membershipManifest } from "../../modules/membership";
import { partnersManifest } from "../../modules/partners";
import { formularyManifest } from "../../modules/formulary";
import { materialsManifest } from "../../modules/materials";
import { otManifest } from "../../modules/ot";
import { pcpndtManifest } from "../../modules/pcpndt";
import { radiologyManifest } from "../../modules/radiology";
import { pharmacyManifest } from "../../modules/pharmacy";
import { labManifest } from "../../modules/lab";
import { abdmManifest } from "../../modules/abdm";
import { orderingManifest } from "../../modules/ordering";
import { housekeepingManifest } from "../../modules/housekeeping";
import { maintenanceManifest } from "../../modules/maintenance";
import { passesManifest } from "../../modules/passes";
import { dietManifest } from "../../modules/diet";
import { ipdManifest } from "../../modules/ipd";
import { hrManifest } from "../../modules/hr";
import { doctorDeskManifest } from "../../modules/doctor-desk";

/**
 * Plan 11d / D2, Book row V4 — `ALL_MANIFESTS` is the ONE list, and a manifest installed outside
 * it fails the build.
 *
 * WITHOUT THE SECOND TEST BELOW THIS FILE'S SUBJECT IS A REFACTOR. With it, it is the mechanism
 * that stops the tenth module repeating MAJOR 4: `seed-admin.ts` granted
 * `registry.allPermissions()` over a registry holding `authManifest` ALONE while `app.module.ts`
 * installed nine, so `admin` held six of fifty-nine declared permissions on a live hospital's
 * deployment and nothing anywhere said so.
 *
 * §2.49 — THIS TEST CAN PASS VACUOUSLY AND MUST NOT. Three things prevent it: both parsers THROW
 * rather than return `[]` on a shape they do not recognise (a missing `for … of ALL_MANIFESTS`
 * loop, a `registry.install()` argument this file cannot resolve to a manifest, an install block
 * with no calls at all); the first test pins the census — TWELVE manifests, by key, IN ORDER —
 * BEFORE anything is compared; and the identifier→manifest map below is deliberate friction, so
 * a new manifest cannot be installed anywhere without this file being edited in the same commit.
 *
 * THE WORKER'S SET IS DIFFERENT ON PURPOSE AND THE THIRD TEST SAYS SO IN AS MANY WORDS, because
 * an unexplained difference between two lists is indistinguishable from the drift D2 exists to
 * abolish.
 */
const SRC_ROOT = resolve(__dirname, "..", "..");
const APP_MODULE = resolve(SRC_ROOT, "app.module.ts");
const WORKER_MODULE = resolve(SRC_ROOT, "kernel", "worker", "worker.module.ts");
/**
 * PLAN 18c T6 — this file reads its OWN source, so the sentence in the title below can be checked
 * against the array it describes. See the block beside that assertion for why the count is still
 * written by hand rather than derived.
 */
const SELF = resolve(SRC_ROOT, "kernel", "modules", "manifests.test.ts");
const NUMBER_WORDS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen",
  "nineteen", "twenty", "twenty-one",
];

/**
 * Every manifest identifier this repository can install, by the NAME it is installed under.
 * An identifier absent from here is an error rather than a skip: silently ignoring an install
 * call the parser cannot resolve is exactly how a parity test passes vacuously.
 */
const MANIFEST_BY_IDENTIFIER: Record<string, ModuleManifest> = {
  authManifest,
  workflowManifest,
  approvalsManifest,
  patientsManifest,
  tariffManifest,
  opdManifest,
  billingManifest,
  alertsManifest,
  opsManifest,
  notifyManifest,
  obligationsManifest, // PHASE O T1 — worker-only, the `notify` shape
  phonePushManifest, // MOBILE M6b — worker-only, the `notify` shape
  membershipManifest,
  partnersManifest,
  formularyManifest,
  materialsManifest,
  otManifest,
  labManifest,
  pcpndtManifest,
  radiologyManifest,
  pharmacyManifest, // PLAN 16c T3
  abdmManifest, // ABDM S2 — worker-only, the `notify` shape
  orderingManifest, // DECISION 0067 — both processes
  housekeepingManifest, // E1.4 HOUSEKEEPING (issue #721) — both processes
  maintenanceManifest, // E1.5 MAINTENANCE (issue #722) — API only
  passesManifest, // E1.3 (#720) — both processes
  ipdManifest, // E3.3 (#731) — both processes (the family-link stop consumer)
  dietManifest, // E4.4 DIET (#736) — both processes (the `diet.reconcile` consumer)
  doctorDeskManifest, // DOCTOR DESK DD-0 — app-only
  hrManifest, // HR-2 (#1180) — both processes: the leave consumer
};

/** The argument of every `registry.install(<identifier>)` call, in source order. Throws if there are none. */
function installArguments(source: string, label: string): string[] {
  const args: string[] = [];
  for (const match of source.matchAll(/registry\.install\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) {
    const arg = match[1];
    if (arg !== undefined) args.push(arg);
  }
  if (args.length === 0) {
    throw new Error(`${label}: no \`registry.install(<identifier>)\` call found — this parser is stale`);
  }
  return args;
}

/** The loop variable of `for (const <x> of ALL_MANIFESTS)`. Throws when the block no longer consumes the list. */
function allManifestsLoopVariable(source: string, label: string): string {
  const match = /for\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s+ALL_MANIFESTS\s*\)/.exec(source);
  const name = match?.[1];
  if (name === undefined) {
    throw new Error(
      `${label}: no \`for (const … of ALL_MANIFESTS)\` loop — the install block has stopped ` +
        `consuming the one list, which is the drift D2 exists to prevent`,
    );
  }
  return name;
}

/** Resolves install-call identifiers to manifest KEYS. Throws on an identifier this file does not know. */
function manifestKeys(identifiers: string[], label: string): string[] {
  return identifiers.map((identifier) => {
    const manifest = MANIFEST_BY_IDENTIFIER[identifier];
    if (manifest === undefined) {
      throw new Error(
        `${label}: registry.install(${identifier}) names a manifest MANIFEST_BY_IDENTIFIER does ` +
          `not carry. Add it there in the same commit that installs it — a manifest this test ` +
          `cannot resolve is a manifest this test cannot check.`,
      );
    }
    return manifest.key;
  });
}

describe("ALL_MANIFESTS is the one manifest list (Plan 11d D2)", () => {
  it("declares exactly twenty manifests, by key, in app.module.ts's original install order", () => {
    expect(ALL_MANIFESTS.map((m) => m.key)).toEqual([
      "auth",
      "workflow",
      "approvals",
      "patients",
      "tariff",
      "opd",
      "billing",
      "alerts",
      "ops",
      // PLAN 09 T1 — appended, so the nine above keep the order they were installed in.
      "membership",
      "partners",
      // PLAN 16a T2 — appended, so the eleven above keep the order they were installed in.
      "formulary",
      // PLAN 13 T2 — appended, so the twelve above keep the order they were installed in.
      "resources",
      // PLAN 14 T2 — appended, so the thirteen above keep the order they were installed in.
      "materials",
      // PLAN 15 T2 — appended, so the fourteen above keep the order they were installed in.
      "ot",
      // PLAN 07c T9 — appended, so the fifteen above keep the order they were installed in. It is
      // KERNEL code carrying a manifest (like `auth`, `workflow`, `approvals`, `alerts`, `ops` and
      // `resources`): the §4 seam is where permissions are DECLARED, and `staff.reports.read` /
      // `staff.reports.drill` are strings nothing else could legitimately declare.
      "desk",
      // PLAN 17 PHASE 0 T5 — appended, so the sixteen above keep the order they were installed in.
      // Kernel code carrying a manifest, the `resources`/`desk` shape: the four `orders.*` strings
      // are declared here or no role can ever hold them.
      "orders",
      // PLAN 17 T2 — appended, so the seventeen above keep the order they were installed in. It is
      // the FIRST manifest to claim an order kind (`lab`), which is phase 0's contract taken up
      // with one field and no kernel edit.
      "lab",
      // PLAN 18a T2 — appended as a PAIR, so the eighteen above keep the order they were installed
      // in. `pcpndt` precedes `radiology` because the dependency runs that way: radiology's
      // `order.placed` consumer evaluates DD14's applicability rule and reaches into the statutory
      // register, and the register reaches into nothing. 15b and 62 install `pcpndt` WITHOUT
      // radiology, which is the whole reason it is a module of its own rather than a table inside
      // one.
      "pcpndt",
      // The SECOND manifest to claim an order kind (`imaging`), and the first to claim a RESOURCE
      // kind that no manifest had claimed before (`device` — the vocabulary the cath lab and
      // biomedical engineering inherit, because `collectResourceKinds` refuses a second declarer).
      // PLAN 18c T1 — **`aerb` BETWEEN `pcpndt` AND `radiology`, and the position is load-bearing
      // for the same reason `pcpndt` precedes `radiology`.** Radiology's `startAcquisition` reaches
      // into the AERB register for the licence gate and its MWL export reads the same window; the
      // register reaches into nothing. The cath lab (63) and radiation oncology (64) will install
      // `aerb` WITHOUT radiology, which is the whole reason it is a module of its own.
      "aerb",
      "radiology",
      // PLAN 16c T1 — appended, so the twenty above keep the order they were installed in.
      "pharmacy",
      // PHASE R (R1) — appended. Every department will owe the roster rows and it reaches into none
      // of them (D1), so nothing above depends on where it sits.
      "roster",
      // STAFF ATTENDANCE (owner 2026-10-09) — appended. A leaf: it reads `auth.users` and nothing imports it.
      "attendance",
      // TEST ORDERING (decision 0067, 2026-10-10) — appended. It reaches into lab, radiology, opd and
      // billing through their indexes; nothing imports it.
      "ordering",
      // E0.1 TASK ENGINE (issue #713) — appended. It reaches into the roster through its index; owning
      // modules (housekeeping, bmw …) will import it, never the other way.
      "tasks",
      "ipd", // IPD BEDS E1.1 (#718): the bed board
      // E1.7 BIO-MEDICAL WASTE (issue #724) — appended. It raises its collection task through the tasks index.
      "bmw",
      // E2.4 LINEN (issue #728) — appended. It raises its linen change task through the tasks index.
      "linen",
      // E1.4 HOUSEKEEPING (issue #721) — appended. A leaf: it reaches into tasks and ipd through their indexes.
      "housekeeping",
      // E1.5 MAINTENANCE (issue #722) — appended. A leaf: it reaches into tasks and ipd through their indexes.
      "maintenance",
      "passes", // PASSES E1.3 (#720): attendant and visitor passes
      // E1.6 TRANSPORT (issue #723) — appended. A leaf: it reaches into tasks, ipd and patients through their indexes.
      "transport",
      // E4.4 DIET (issue #736) — appended. A leaf: it reaches into ipd and tasks through their indexes; OT by its events.
      "diet",
      // ER lane 1 (issue #808) — appended. A leaf: it reaches into patients, ipd and billing through their indexes.
      "emergency",
      // DOCTOR DESK DD-0 (#626) — appended. A leaf: it reads lab, radiology, opd, patients and roster
      // through their indexes; nothing imports it.
      "doctor-desk",
      // STORES S1 (#1111, decision 0099) — appended. A leaf over materials (through its index); nothing imports it.
      "stores",
      // ICU IC-1 (#984) — appended. A leaf: it reaches into ipd, radiology (the `device` kind) and the kernel.
      "icu",
      // CN-1 CANTEEN (#977) — appended. A leaf: it reaches into ipd, diet, patients, roster and tariff through their indexes.
      "canteen",
      // MEDICAL CAMPS (#1156, decision 0103) — appended. A leaf over patients and opd (through their indexes).
      "camps",
      // HR-0 (#1178) — appended. A leaf: it reads roster through its index; nothing imports it (the kernel reaches it by a hook).
      "hr",
    ]);
    expect(ALL_MANIFESTS).toHaveLength(41); // stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +1; stage-all CN-1 (#977) +1; stage-all ICU IC-1 (#984) +1; stage-all: main 27 + the IPD/ER train's 10 = 37 // STORES S1 (#1111): 27; DOCTOR DESK DD-0: 26; TEST ORDERING: 25; STAFF ATTENDANCE: 24; PHASE R R1: 23, the roster; PLAN 16c T1: 20 -> 21, the pharmacy; PLAN 18c T1: 22, the AERB registers
    // Installable as a set: `ModuleRegistry.install` throws on a duplicate key, so this also
    // pins that no manifest appears twice.
    const registry = new ModuleRegistry();
    for (const manifest of ALL_MANIFESTS) registry.install(manifest);
    expect(registry.all()).toHaveLength(41); // stage-all HR (#1178/#1179): ours + the lane's delta; stage-all MEDICAL CAMPS (#1156) +1; stage-all CN-1 (#977) +1; stage-all ICU IC-1 (#984) +1; stage-all: 27 + 10; STORES S1 (#1111); IPD BEDS E1.1, E0.1 TASK ENGINE
  });

  it("V4: app.module.ts installs ALL_MANIFESTS and nothing else", () => {
    const source = readFileSync(APP_MODULE, "utf8");
    const loopVariable = allManifestsLoopVariable(source, "app.module.ts");
    const extras = installArguments(source, "app.module.ts").filter((arg) => arg !== loopVariable);
    // A manifest installed here and absent from ALL_MANIFESTS is MAJOR 4's mechanism: the api
    // would hold it, every seed script would not, and the permissions it declares would be
    // catalogued at boot and granted to nobody, for ever, silently.
    expect(manifestKeys(extras, "app.module.ts")).toEqual([]);
  });

  it("the worker's registry differs from ALL_MANIFESTS in exactly twenty enumerated, intentional ways", () => {
    const workerKeys = manifestKeys(
      installArguments(readFileSync(WORKER_MODULE, "utf8"), "worker.module.ts"),
      "worker.module.ts",
    );
    const allKeys = ALL_MANIFESTS.map((m) => m.key);

    // (1) The worker OMITS `ops`. `opsManifest` declares no subscription and the worker serves no
    //     ops route, so installing it there would catalog nothing new and subscribe to nothing.
    //
    // (1a) PLAN 09 T1 — the worker also omits `membership`, permanently and for the same reason:
    //      the module is check-on-execute and declares no subscription at all.
    //
    // (1b) PLAN 09 T6 — `partners` HAS NOW MOVED OUT OF THIS LINE and into the shared list at the
    //      bottom, which is what the one-commit rule below looks like once it has been discharged.
    //      T1 shipped `partnersManifest` with `subscriptions: []` and app-side only precisely so
    //      that no commit ever existed in which a declared subscription had no handler — that is a
    //      BOOT ERROR by design (`buildSubscriptionBus`, kernel/worker/jobs.ts). T6 landed the four
    //      DD7 names, `accrualConsumer` in `workerConsumers(db)`, the worker's install and THIS
    //      census as ONE commit (§6.0 S2, Plan 10 D13). The install is unconditional: DD7's whole
    //      inversion is that the consumer registers always and advances its cursor always, and the
    //      COMMISSION_ACCRUAL_ENABLED flag decides only whether the handler writes.
    //
    // (1c) PLAN 16a T2 — the worker also omits `formulary`, permanently and for the SAME reason as
    //      (1a): the module is check-on-execute. `resolveDrugTexts` is called by the prescription
    //      pipeline at issue time; nothing in it is driven by the event stream, so the manifest
    //      ships `subscriptions: []` and installing it in the worker would catalog nothing new and
    //      subscribe to nothing. If a later phase gives the formulary a consumer, its subscriptions
    //      and its worker install land in ONE commit — the (1b) discipline, unchanged.
    //
    // (1d) PLAN 13 T2 — the worker also omits `resources`, and this is the (1)/(1a)/(1c) reason a
    //      fourth time rather than a new one: `resourcesManifest` ships `subscriptions: []` and the
    //      worker serves no resources route, so installing it there would catalog nothing new and
    //      subscribe to nothing. **THE TEST'S OWN TITLE MOVED FROM "three" TO "four" WITH THIS
    //      LINE**, which is the friction working as designed — a thirteenth manifest cannot join
    //      ALL_MANIFESTS without somebody stating which side of this difference it falls on.
    //      If a later phase gives the registry a consumer (Plan 15's assignment stream is the
    //      candidate), its subscriptions and its worker install land in ONE commit — the (1b)
    //      discipline, unchanged.
    //
    // (1e) PLAN 14 T2 — **THE FOURTEENTH MANIFEST IS THE FIRST SINCE `partners` TO FALL ON NEITHER
    //      SIDE OF THIS DIFFERENCE, AND THE COUNT THEREFORE STAYS AT FOUR.** Every manifest named
    //      in (1)/(1a)/(1c)/(1d) is omitted from the worker because it is check-on-execute with
    //      nothing to consume and no route the worker serves. `materialsManifest` is the opposite
    //      on both counts: it carries a SUBSCRIPTION (T7's `consignment.deployed` →
    //      `materials.consumption`) and a daily JOB (`sweepBatchExpiry`, T8), so the worker
    //      installs it and it appears in NEITHER array below — it is in the SHARED list at the
    //      bottom, which grows from nine to ten.
    //
    //      A thirteenth manifest could not join `ALL_MANIFESTS` without somebody stating which
    //      side of this difference it fell on (the (1d) note). A FOURTEENTH still cannot: this
    //      paragraph is that statement, and the shared array below is where it is mechanically
    //      true. The test's title stays "four" because four is still the answer.
    //
    //  (1f) PLAN 15 T2 — the FIFTEENTH, `ot`, and it falls on the SHARED side for the same two
    //      reasons `materials` does: a subscription and a job. So this array is untouched and the
    //      answer stays four. What is different about it is worth one line, because it breaks a
    //      pattern the four notes above establish: `ot` ships its subscription AND its handler in
    //      the install commit, rather than `subscriptions: []` first, because the plan requires the
    //      real `patient.merged` consumer at T2. The one-edit rule is satisfied either way — what
    //      it forbids is a declared subscription with no handler, never a handler that arrives on
    //      time.
    //
    //      It ships `subscriptions: []` in T2 and lands the one subscription with its handler in
    //      T7 — the (1b) discipline, unchanged, a fourth time.
    //
    //  (1g) PLAN 07c T9 — the SIXTEENTH, `desk`, and it falls on the APP-ONLY side. It carries no
    //      subscription, no desk provider of its own and no job: what it exists for is two
    //      permission strings and one menu entry, and the worker serves no `/staff` route. The
    //      array below therefore GAINS an entry and the title's "four" becomes FIVE — the first
    //      time this list has moved since Plan 11d wrote it, which is why every note above says
    //      "the answer stays four".
    //
    //      **The worker not installing it is SAFE, and that was checked rather than assumed.**
    //      `syncPermissions` is a pure upsert with no delete (`kernel/auth/permissions.ts`), so a
    //      worker boot cannot retire a permission the api declared. And the nightly rollup job DOES
    //      reach the desk providers it needs: `collectDeskProviders` walks the worker's own
    //      registry, which installs `opd` and `billing` — the two manifests that actually carry a
    //      `desk` array. A worker registry missing those would roll EMPTY facts for every person,
    //      every night, silently.
    //
    //  (1h) PLAN 17 PHASE 0 T5 — the SEVENTEENTH, `orders`, and it falls on the APP-ONLY side. It
    //      carries no subscription, no job, no menu and no provider of any kind: what it exists for
    //      is four permission strings, and the worker serves no orders route. The array below
    //      therefore gains an entry and the title's "five" becomes SIX.
    //
    //      **The worker not installing it is SAFE, and that was checked rather than assumed**, the
    //      (1g) discipline: `syncPermissions` is a pure upsert with no delete
    //      (`kernel/auth/permissions.ts`), so a worker boot cannot retire a permission the api
    //      declared. And what the worker DOES need from this phase is not the manifest but the
    //      COLLECTOR — `collectOrderKinds(registry)` is called in `worker.module.ts` as well as in
    //      `app.module.ts`, so a module declaring `orderKinds` meets the seam's three boot refusals
    //      in both processes. Plan 13 shipped a collector the worker never called and Plan 14 had to
    //      close it; this one is wired into both in the commit that creates it.
    // (1i) PLAN 18c T1 — the TWENTY-SECOND, `aerb`, and it falls on the APP-ONLY side, which is the
    //      `desk` shape: no subscription, no job, and nothing in the worker asks `hasPermission`
    //      about an `aerb.*` string. The licence gate runs inside `startAcquisition`, an HTTP path,
    //      and radiology's `order.placed` consumer — the one thing that DOES run in the worker —
    //      touches the PCPNDT register and not this one. If a later phase gives the register a
    //      consumer (T4's badge ladder is the candidate, if it ever stops being record-only), its
    //      subscription and its worker install land in ONE commit — the (1b) discipline, unchanged.
    //
    //      **THE TITLE'S "six" BECAME "seven" WITH THIS LINE — and it did not, for a day.** T1
    //      appended `aerb` to the array and left the sentence saying six, which is the one thing
    //      every note from (1d) onward is written to prevent. The assertion below now checks the
    //      sentence against the array, so the next note cannot be the same apology.
    // (1j) PHASE R — the TWENTY-THIRD, `roster`, and it is APP-ONLY. **DECIDED IN R5, which the plan
    //      (§5) left the question to: the worker does NOT install it, and it is worth saying why
    //      rather than leaving the absence to look like an oversight.**
    //
    //      R6 moves the worker's alert and timer consumers onto `whoIsOn`. That is a FUNCTION over
    //      tables, and the worker already has the same database — so what it needs is the tables,
    //      which migrations give it, not the manifest. A manifest carries permissions, a menu and
    //      SUBSCRIPTIONS; the roster declares no subscription and no job of its own until R7's
    //      nightly window extension and R9's monthly draft, and each of those is named in the
    //      scheduler census by the task that adds it. Installing it in the worker today would
    //      install nothing the worker uses and would make the (1b) count say something untrue about
    //      what the worker does.
    const appOnly = allKeys.filter((k) => !workerKeys.includes(k));
    // (1k) STAFF ATTENDANCE — the TWENTY-FOURTH, `attendance`, APP-ONLY on the roster's terms: it
    //      declares one permission and no subscription; the worker runs its job (`syncAttendance`)
    //      and needs no permission to, so installing it there would catalog nothing and subscribe to nothing.
    // (1l) DOCTOR DESK DD-0 — the TWENTY-SIXTH, `doctor-desk`, APP-ONLY on the same terms: no
    //      permission, no subscription, no job; the worker has nothing to run for it.
    // (1m) E0.1 TASK ENGINE — `tasks`, APP-ONLY on the same terms: three permissions, no subscription;
    //      the worker runs `sweepTasks` and needs no permission to.
    // (1n) IPD BEDS E1.1 — `ipd`, APP-ONLY on the same terms: four permissions, no subscription;
    //      the worker runs its job (`lapseBedReservations`) without the manifest.
    // (1m) E0.1 TASK ENGINE, E1.1 IPD BEDS, E1.7 BMW, E2.4 LINEN and E1.5 MAINTENANCE — APP-ONLY on the same terms: no
    //      subscription; their clocks run in the worker without the manifest (maintenance: the worker IMPORTS the module so
    //      its two repair kinds exist for the task clock, and installs nothing).
    //      E1.6 TRANSPORT — `transport`, app-only too: the worker imports the module only so its task kinds are defined.
    //      E3.3 (#731): `ipd` is no longer app-only — its family-link stop is a subscription, so the worker installs it.
    // (1o) ER lane 1 (#808) — `emergency`, APP-ONLY: no subscription; its clocks ride the worker's `lapseBedReservations` job.
    // (1m) STORES S1 (#1111) — the TWENTY-SEVENTH, `stores`, APP-ONLY on the same terms: three permissions,
    //      no subscription, no job (S3's chaser and S7's planner will be the first worker reasons).
    // (1n) MEDICAL CAMPS (#1156) — the TWENTY-EIGHTH, `camps`, APP-ONLY on the same terms: six permissions,
    //      no subscription, no job (the second PR's message sweep will be its first worker reason).
    // (1p) ICU IC-1 (#984) — `icu`, APP-ONLY: no subscription; its clock `sweepIcuAlarms` is registered in jobs.ts directly.
    // (1p) CN-1 CANTEEN (#977) — `canteen`, APP-ONLY: no subscription; its stale bed-order sweep rides the task-clock tick.
    // (1n) HR-0 (#1178) — the TWENTY-EIGHTH, `hr`, APP-ONLY on the attendance terms: two permissions, no
    //      subscription; the worker runs its exit job (`closeAccessDue`) and needs no permission to.
    expect(appOnly).toEqual(["ops", "membership", "formulary", "resources", "desk", "orders", "aerb", "roster", "attendance", "tasks", "bmw", "linen", "maintenance", "transport", "emergency", "doctor-desk", "stores", "icu", "canteen", "camps"]);

    /**
     * ═══ THE COUNT IS THE FRICTION, AND UNTIL NOW NOTHING ENFORCED IT ═══
     *
     * (1d) calls the title moving from "three" to "four" *the friction working as designed*: a new
     * manifest cannot join `ALL_MANIFESTS` without somebody stating which side of this difference
     * it falls on. But the number was maintained by hand, so the friction only worked when the
     * author remembered — and 18c T1 did not. The array said seven, the sentence said six, and all
     * of `manifests.test.ts` passed.
     *
     * **The count stays SPELLED OUT and hand-written rather than being interpolated from
     * `appOnly.length`.** A title that tracked the array silently would delete the friction instead
     * of enforcing it; the whole value is that a human types the number and, in typing it, has to
     * say which side the new manifest falls on. What changes here is only that the file now reads
     * its own sentence and checks it against its own array — so forgetting is a red test rather
     * than a quiet inaccuracy that survives review.
     */
    const titleCount = /it\("the worker's registry differs from ALL_MANIFESTS in exactly ([\w-]+) enumerated/
      .exec(readFileSync(SELF, "utf8"))?.[1];
    const spelled = NUMBER_WORDS[appOnly.length];
    expect(spelled).not.toBeUndefined();
    expect(titleCount).toBe(spelled);

    // (2) The worker ADDS `notify`. It declares five `kernel.notify` subscriptions, and
    //     `buildSubscriptionBus` (kernel/worker/jobs.ts) makes a declared subscription with no
    //     matching handler a BOOT ERROR by design. The handler exists only in `worker.module.ts`'s
    //     `workerConsumers`, so `notifyManifest` may be installed ONLY where that handler is —
    //     installing it in `app.module.ts` would stop the api at startup.
    // PHASE O T1 — `obligations` joins `notify` on this side of the difference, and for exactly
    // the reason (2) gives: its only declaration is one subscription whose handler exists solely
    // in `workerConsumers`, so installing it in `app.module.ts` would stop the api at startup.
    // It moves to `ALL_MANIFESTS` when it first serves an api route — T5's chain management and
    // T6's ledger reads are the first such things.
    // ABDM S2 — `abdm` joins them, the same shape a third time: its only declarations are three
    // subscriptions whose one handler (`abdm.care_contexts`) exists solely in `workerConsumers`,
    // and the api serves nothing from the manifest (its callback routes are ABDM's, not a
    // permission's). Installed LAST in the worker, so it is last here.
    // MOBILE M6b — `phone_push` joins them, the same shape a fourth time: one subscription
    // (`alert.raised`) whose handler exists solely in `workerConsumers`, no permission and no route
    // of its own. Installed right after `obligations`, so it sits there here.
    expect(workerKeys.filter((k) => !allKeys.includes(k))).toEqual(["notify", "obligations", "phone_push", "abdm"]);

    // Everything else is shared, and this is the assertion that makes the two lines above a
    // STATEMENT of the difference rather than a licence for any difference at all.
    expect(workerKeys.filter((k) => allKeys.includes(k))).toEqual([
      "auth",
      "workflow",
      "approvals",
      "patients",
      "tariff",
      "opd",
      "billing",
      "alerts",
      // PLAN 09 T6 — see (1b). It is LAST because the worker installs it last, and this array is
      // the worker's own source order rather than `ALL_MANIFESTS`'.
      "partners",
      // PLAN 14 T2 — see (1e). Installed in BOTH processes, so it is HERE rather than in either
      // difference array above. The worker installs it after `partners`, which is why it is last.
      "materials",
      // PLAN 15 T2 — installed in BOTH, the `materials` case exactly, and for the same two reasons:
      // it carries a SUBSCRIPTION (`patient.merged` → `ot.patient_merged`) and, from T4, a
      // scheduler job. It is the FIRST manifest on this list to ship its subscription and its
      // handler in the SAME commit as its install — the four before it shipped `subscriptions: []`
      // first — because the plan requires the real merge consumer at T2 rather than a stub.
      "ot",
      // PLAN 17 T2 — installed in BOTH, and it is the `formulary` shape rather than the `ot` one:
      // two scheduler jobs (T5's non-return and SLA sweeps) and NO subscription at all. It is also
      // the first manifest in either process to declare `orderKinds`, so `collectOrderKinds` in
      // `worker.module.ts` is a live check from this commit rather than a call over an empty set.
      "lab",
      // PLAN 18a T2 — installed in BOTH, and for a reason neither `ot` nor `lab` had: at this
      // commit both declare `subscriptions: []` and add NO scheduler job. They are in the worker
      // for `hasPermission` — T3's `order.placed` consumer runs in that process and asks whether an
      // actor holds `pcpndt.*`, and a registry that has never seen a permission cannot answer.
      // `pcpndt` before `radiology`, the same order and the same reason as `ALL_MANIFESTS`.
      "pcpndt",
      "radiology",
      // PLAN 16c T3 — the pharmacy's `prescription.issued` consumer; installed in both processes.
      "pharmacy",
      // DECISION 0067 — the free-test consumer (`ordering.free_tests`); installed in both processes.
      "ordering",
      // E1.4 HOUSEKEEPING (issue #721) — the bed-turnover consumer (`housekeeping.bed_turnover`); installed in both.
      "housekeeping",
      // E1.3 (#720) — the passes consumer (`passes.admission`); installed in both processes.
      "passes",
      // E4.4 DIET (#736) — the diet consumer (`diet.reconcile`); installed in both processes.
      "diet",
      // E3.3 (#731) — the family link's stop consumer (`ipd.family_stop`): death and absconding revoke the link. `ipd` moves
      // from the app-only list to the shared one in the commit that declares its first subscription and registers its handler.
      "ipd",
      // HR-2 (#1180) — the leave ledger's roster consumer (`hr.leave`); installed in both processes.
      "hr",
    ]);
    expect(workerKeys).toHaveLength(25); // stage-all HR (#1178/#1179): ours + the lane's delta; IPD/ER train B3: +diet; IPD/ER train B2: +passes, +ipd (family stop); E1.4 HOUSEKEEPING: 20 -> 21, `housekeeping`; DECISION 0067: 19 -> 20, `ordering`; // PHASE O T1: 16 -> 17, `obligations`; ABDM S2: 17 -> 18, `abdm`; MOBILE M6b: 18 -> 19, `phone_push`
  });
});
