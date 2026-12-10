import type { ModuleManifest } from "./manifest";
import { deskManifest } from "../desk/manifest";
import { ordersManifest } from "../orders/manifest";
import { authManifest } from "../auth/manifest";
import { workflowManifest } from "../workflow/manifest";
import { approvalsManifest } from "../approvals/manifest";
import { patientsManifest } from "../../modules/patients";
import { tariffManifest } from "../../modules/tariff";
import { opdManifest } from "../../modules/opd";
import { billingManifest } from "../../modules/billing";
import { alertsManifest } from "../alerts/manifest";
import { opsManifest } from "../ops/manifest";
import { membershipManifest } from "../../modules/membership";
import { partnersManifest } from "../../modules/partners";
import { formularyManifest } from "../../modules/formulary";
import { resourcesManifest } from "../resources/manifest";
import { materialsManifest } from "../../modules/materials";
import { otManifest } from "../../modules/ot";
import { labManifest } from "../../modules/lab";
import { pcpndtManifest } from "../../modules/pcpndt";
import { campsManifest } from "../../modules/camps";
import { aerbManifest } from "../../modules/aerb";
import { storesManifest } from "../../modules/stores";
import { hrManifest } from "../../modules/hr";
import { radiologyManifest } from "../../modules/radiology";
import { pharmacyManifest } from "../../modules/pharmacy";
import { rosterManifest } from "../../modules/roster";
import { attendanceManifest } from "../../modules/attendance";
import { orderingManifest } from "../../modules/ordering";
import { tasksManifest } from "../../modules/tasks";
import { ipdManifest } from "../../modules/ipd";
import { bmwManifest } from "../../modules/bmw";
import { linenManifest } from "../../modules/linen";
import { housekeepingManifest } from "../../modules/housekeeping";
import { canteenManifest } from "../../modules/canteen";
import { maintenanceManifest } from "../../modules/maintenance";
import { passesManifest } from "../../modules/passes";
import { transportManifest } from "../../modules/transport";
import { dietManifest } from "../../modules/diet";
import { emergencyManifest } from "../../modules/emergency";
import { icuManifest } from "../../modules/icu";
import { doctorDeskManifest } from "../../modules/doctor-desk";

/**
 * `ALL_MANIFESTS` — ONE list of the manifests the API installs, consumed by everything that
 * needs to know "which modules exist" (Plan 11d D2).
 *
 * WHY THIS FILE EXISTS, because a list of imports looks like tidying and this one is not.
 * Before it, "which manifests exist" lived in FOUR hand-maintained copies: `app.module.ts`
 * (nine), `kernel/worker/worker.module.ts` (its own set), `scripts/seed-admin.ts` (ONE), and
 * `scripts/seed-ops.ts` (ONE). Ledger §2.54 is the entry that says two copies of one fact drift
 * by construction — and the drift between `seed-admin.ts`'s one-manifest registry and
 * `app.module.ts`'s nine IS THE MECHANISM OF MAJOR 4. `seed-admin.ts` grants
 * `registry.allPermissions()` to `admin`; with `authManifest` alone installed, that phrase means
 * six strings, so on a live deployment `admin` held six of the fifty-nine declared permissions
 * and every `opd.*`, `billing.*`, `patients.*`, `tariff.*` and `workflow.*` route answered 403 to
 * the only user who existed. Measured against production 2026-08-24 (plan §B-MEASURED): the
 * catalog held 59, `admin` held 9, and FIFTY declared permissions were held by nobody.
 *
 * `manifests.test.ts` is the half that makes this load-bearing rather than cosmetic: a manifest
 * installed by `app.module.ts` and absent from this list FAILS the build. Without that assertion
 * the tenth module repeats MAJOR 4 exactly.
 *
 * THE ORDER IS THE ORDER `app.module.ts` INSTALLED THEM IN, and it is preserved deliberately.
 * `ModuleRegistry.install` throws on a duplicate key and `allPermissions()` dedupes, so order
 * changes no behaviour today — but `registry.all()` is what `syncPermissions` walks, and a
 * diff that reorders this list would look like a functional change to every future reviewer.
 *
 * WHAT IS NOT HERE, and why each absence is a decision:
 *   - `notifyManifest` — installed by the WORKER only. It declares five `kernel.notify`
 *     subscriptions, and `buildSubscriptionBus` (kernel/worker/jobs.ts) turns a declared
 *     subscription with no matching handler into a BOOT ERROR. The api process supplies no such
 *     handler, so installing it here would stop the api at startup. The worker's set is an
 *     intentional DIFFERENCE, not drift, and `manifests.test.ts` states it in as many words.
 *   - `opsManifest` is here and is NOT installed by the worker, for the mirror-image reason: it
 *     declares no subscription and the worker runs no ops route.
 * A manifest with an EMPTY `permissions` array (`alerts`) still belongs here: it is installed,
 * so `registry.all()` must see it, and its menu and subscriptions are read from the same
 * registry.
 */
export const ALL_MANIFESTS: readonly ModuleManifest[] = [
  authManifest,
  workflowManifest,
  approvalsManifest,
  patientsManifest,
  tariffManifest,
  opdManifest,
  billingManifest,
  alertsManifest,
  opsManifest,
  // PLAN 09 T1 — the two new modules, appended so the order above is untouched (see the paragraph
  // on ORDER). `partnersManifest` ships with `subscriptions: []` and is installed HERE AND NOT IN
  // THE WORKER until T6 lands its handler in the same commit as its four subscriptions: a declared
  // subscription with no matching handler is a BOOT ERROR by design (§6.0 S2, DD7).
  // `membershipManifest` declares no subscription at all — the module is check-on-execute.
  membershipManifest,
  partnersManifest,
  // PLAN 16a T2 — the formulary, appended for the same reason: the eleven above keep the order
  // they were installed in. It declares no subscription (check-on-execute, like `membership`) and
  // an empty `search` array, so it is installed in the API and NOT in the worker.
  formularyManifest,
  // PLAN 13 T2 — the resource registry, appended so the twelve above keep the order they were
  // installed in. It is KERNEL code carrying a manifest, like `auth`, `workflow`, `approvals`,
  // `alerts` and `ops` — the §4 seam is where permissions are DECLARED, and `resources.read`
  // guards T5's three read routes. It declares `subscriptions: []` and is installed in the API and
  // NOT in the worker: the worker serves no resources route and there is no consumer to feed, so
  // installing it there would catalog nothing new and subscribe to nothing. That makes the
  // worker's difference from this list FOUR rather than three — see manifests.test.ts (1d).
  //
  // It is also the first manifest to carry `resourceKinds`, and it declares the five STRUCTURAL
  // kinds (floor, ward, hall, room, bed) because no module owns a floor. Plan 15 declares
  // `theatre` and `device` on the mini-OT's own manifest without editing kernel code.
  resourcesManifest,
  // PLAN 14 T2 — materials, appended so the thirteen above keep the order they were installed in.
  //
  // **IT IS THE FIRST MANIFEST ON THIS LIST THAT THE WORKER ALSO INSTALLS SINCE `partners`**, and
  // the reason is the one leg 3 of `manifests.test.ts` enumerates: it carries a SUBSCRIPTION (T7's
  // `consignment.deployed` → `materials.consumption`) and a daily JOB (`sweepBatchExpiry`, T8), so
  // the worker has something to consume and something to run. `ops`, `membership`, `formulary` and
  // `resources` are omitted there precisely because they have neither. So the worker's difference
  // from this list stays FOUR — materials appears on neither side of it.
  //
  // It ships `subscriptions: []` in THIS commit and T7 lands the one subscription, its handler in
  // `workerConsumers` and the census as ONE commit — the `partnersManifest` rule (§6.0 S2, Plan 10
  // D13): a declared subscription with no matching handler is a BOOT ERROR by design.
  materialsManifest,
  // PLAN 15 T2 — the mini-OT, appended so the fourteen above keep the order they were installed in.
  //
  // Installed in BOTH processes, the `materials` case exactly: it carries a SUBSCRIPTION
  // (`patient.merged` → `ot.patient_merged`, shipped WITH its handler in this same commit) and,
  // from T4, a scheduler job (`surgeon.late_flagged`). So the worker has something to consume and
  // something to run, and the worker's difference from this list stays FOUR — `ot` appears on
  // neither side of it (manifests.test.ts leg 3).
  //
  // It is also the second manifest to carry `resourceKinds`, and it claims exactly ONE: `theatre`.
  // NOT `bed` — `KERNEL_RESOURCE_KINDS` already claims that and a second declaration is
  // `duplicate_kind` at boot (adversarial finding F1). The two recovery bays are kernel `bed` rows.
  otManifest,
  // PLAN 07c T9 — the desk's own seam, appended so every manifest above keeps the order it was
  // installed in. It is KERNEL code carrying a manifest for the `resources` reason: §4 is where
  // permissions are DECLARED. It declares `subscriptions: []` and no search or desk provider of its
  // own — what it exists for is `staff.reports.read` / `staff.reports.drill`, which nothing else
  // could legitimately declare.
  deskManifest,
  // PLAN 17 PHASE 0 T5 — the order envelope, appended so every manifest above keeps the order it
  // was installed in. It is KERNEL code carrying a manifest for the `resources` and `desk` reason:
  // §4 is where permissions are DECLARED, and `orders.place` / `orders.read` / `orders.cancel` /
  // `orders.read.restricted` are strings nothing else could legitimately declare.
  //
  // It declares `subscriptions: []` and is installed in the API and NOT in the worker — the
  // (1)/(1a)/(1c)/(1d)/(1g) reason a sixth time: the worker serves no orders route and there is no
  // consumer to feed, so installing it there would catalog nothing new and subscribe to nothing.
  //
  // It is the first manifest whose PURPOSE is a seam other manifests declare INTO: `orderKinds` is
  // claimed by Plan 17's lab module, 18a's radiology, 26's packages — none of which edits this
  // file, because a kind is a manifest field and not a list entry.
  ordersManifest,
  /**
   * PLAN 17 T2 — the central lab, appended so the seventeen above keep the order they were
   * installed in. **It is the first manifest to CLAIM an order kind** (`lab`), which is phase 0's
   * whole contract taken up: one field, no kernel edit, `collectOrderKinds` returns one declaration
   * in both processes from this commit onward.
   *
   * Installed in BOTH processes, the `materials` and `ot` case exactly: it carries two scheduler
   * jobs (T5's non-return and SLA sweeps), so the worker has something to run and the worker's
   * difference from this list stays SIX — `lab` appears on neither side of it (manifests.test.ts
   * leg 3). It declares `subscriptions: []`; see `modules/lab/events.ts` for why the lab consumes
   * nothing, `patient.merged` included.
   *
   * It is the THIRD manifest to carry `resourceKinds` and it claims TWO — `bench` and `analyzer`,
   * both already among the ten in `kernel/resources/kinds.ts` (Plan 13 DD4 reserved them for this
   * plan), so this adds a VOCABULARY and no kind. `analyzer` is written by nobody until 17-E, and
   * `modules/lab/kinds.ts` says why it is nonetheless declared here.
   */
  labManifest,
  /**
   * PLAN 18a T2 — **`pcpndt` BEFORE `radiology`, and the order is load-bearing.**
   *
   * The statutory register is its own module precisely so 15b (gynae day-care ultrasound) and 62
   * (maternity) can install it WITHOUT installing radiology — one gap-free Form F serial series per
   * machine per year, for one inspector reading one register, whichever department held the probe.
   * Radiology's `order.placed` consumer (T3) evaluates DD14's applicability rule and reaches into
   * pcpndt; pcpndt reaches into nothing. The dependency runs one way, and this list is written in
   * that direction so a reader sees which module may import which.
   */
  pcpndtManifest,
  /**
   * PLAN 18c T1 — **`aerb` BEFORE `radiology`, for the reason the paragraph above gives about
   * `pcpndt`.** Radiology's acquisition calls `assertDeviceLicensed` and its MWL withholds an
   * unlicensed machine, so radiology reaches into aerb; aerb reaches into nothing. The dependency
   * runs one way and this list is written in that direction.
   */
  aerbManifest,
  radiologyManifest,
  // PLAN 16c T1 — appended, so the twenty above keep the order they were installed in. It claims
  // the `medication` order kind (`parity.test.ts` grew by one) and, this task, no menu and no subscription.
  pharmacyManifest,
  // PHASE R (R1) — appended. The roster is its own manifest for the reason `aerb` is (D1): every
  // department owes it rows and it reaches into none of them. This task: three permissions, no
  // menu, no subscription, no job — the seam ships inert and R5's resolver is its first reader.
  rosterManifest,
  // STAFF ATTENDANCE (owner 2026-10-09) — appended. One permission (`attendance.all.read`), no menu,
  // no subscription. API only, the `roster` shape: the worker runs its job and needs no permission to.
  attendanceManifest,
  // TEST ORDERING (owner 2026-10-10, decision 0067) — appended. No permission of its own; the outside-test
  // menu entry and the free-test consumer.
  orderingManifest,
  // E0.1 TASK ENGINE (issue #713) — appended. Three permissions, two menu entries, no subscription. API only, the
  // `roster` shape: the worker runs `sweepTasks` and needs no permission to.
  tasksManifest,
  ipdManifest,
  // E1.7 BIO-MEDICAL WASTE (issue #724) — appended. Three permissions, two menu entries, no subscription. API only, the
  // `tasks` shape: the storage clock rides the task clock's job and needs no permission to.
  bmwManifest,
  // E2.4 LINEN (issue #728) — appended. Three permissions, two menu entries, no subscription, no worker job. API only, the
  // `tasks` shape: the weekly variance is computed on read.
  linenManifest,
  // E1.4 HOUSEKEEPING (issue #721) — appended. Two permissions, one menu entry, and the bed's kernel events
  // (released, status changed, assigned) -> `housekeeping.bed_turnover`. Installed in BOTH processes.
  housekeepingManifest,
  // E1.5 MAINTENANCE (issue #722) — appended. Five permissions and one menu entry; no subscription, no job. The API
  // mounts its routes; the worker imports the module only to define the two repair kinds for the task clock.
  maintenanceManifest,
  // E1.3 (#720) — attendant and visitor passes; its one consumer runs in the worker too.
  passesManifest,
  // E1.6 TRANSPORT (issue #723) — appended. Three permissions, two menu entries, no subscription: API only (the worker
  // imports the module for its task kinds and installs nothing).
  transportManifest,
  // E4.4 DIET (issue #736) — appended. Six permissions, three menu entries, one desk card, and the consumer
  // `diet.reconcile` (IPD admission events, OT booking events). Installed in BOTH processes (the passes shape).
  dietManifest,
  // ER lane 1 (issue #808, decision 0076) — appended. Two permissions, two menu entries, no subscription: API only (the
  // worker runs the pre-alert lapse inside the bed-reservation minute job and installs nothing).
  emergencyManifest,
  // DOCTOR DESK DD-0 (#626) — appended. A leaf: no permission of its own (its routes open on opd's
  // `opd.consult`), one menu entry, no subscription, no job — app-only, the `attendance` shape.
  doctorDeskManifest,
  // STORES S1 (#1111, decision 0099) — appended. A leaf over materials: three permissions (`stores.masters.manage`
  // at hospital scope; `stores.shelf.read` and `.work` asked at a shelf's department), one menu entry (`/stores`),
  // no subscription, no job — app-only, the `aerb` shape.
  storesManifest,
  // ICU IC-1 (#984, decision 0090) — appended. Five permissions, five menu entries, no subscription: API only (the ICU
  // clock `sweepIcuAlarms` is registered in `kernel/worker/jobs.ts` and needs no manifest in the worker; the bmw shape).
  icuManifest,
  // CN-1 CANTEEN (issue #977, decision 0088) — appended. Four permissions, three menu entries, no subscription: API only
  // (the worker's minute job cancels unconfirmed bed orders and installs nothing).
  canteenManifest,
  // MEDICAL CAMPS (#1156, decision 0103) — appended. A leaf over patients and opd: six permissions, one menu
  // entry (`/camps`), no subscription, no job — app-only, the `stores` shape.
  campsManifest,
  // HR-0 (#1178) — appended. A leaf: two permissions (`hr.staff.read`, `hr.staff.manage`), no menu yet
  // (the `/hr/staff` screen is the web step), no subscription. App-only; the worker runs `closeAccessDue`.
  hrManifest,
];
