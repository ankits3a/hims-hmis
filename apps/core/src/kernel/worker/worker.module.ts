import { Module, Global, Inject, OnModuleDestroy } from "@nestjs/common";
import type { INestApplicationContext } from "@nestjs/common";
import type { Pool } from "pg";
import { createDb, DEFAULT_WORKER_POOL_MAX, Db } from "../db/client";
import { loadConfig, AppConfig } from "../config";
import { DB, DB_POOL, CONFIG, MODULE_REGISTRY } from "../tokens";
import { ModuleRegistry } from "../modules/loader";
import { ALERTS_CONSUMER, alertsConsumer } from "../alerts/consumer";
import { alertsManifest } from "../alerts/manifest";
import { PHONE_PUSH_CONSUMER, phonePushConsumer } from "../push/consumer";
import { phonePushSource } from "../push/sender";
import { phonePushManifest } from "../push/manifest";
import { NOTIFY_CONSUMER, notifyConsumer } from "../notify/consumer";
import { notifyManifest } from "../notify/manifest";
import { OBLIGATIONS_CONSUMER, obligationsConsumer } from "../obligations/consumer";
import { obligationsManifest } from "../obligations/manifest";
import { authManifest } from "../auth/manifest";
import { workflowManifest } from "../workflow/manifest";
import { approvalsManifest } from "../approvals/manifest";
import { PATIENTS_APPROVAL_REJECTED_CONSUMER, approvalRejectedConsumer, patientsManifest } from "../../modules/patients";
import { tariffManifest } from "../../modules/tariff";
import { opdManifest } from "../../modules/opd";
import { billingManifest } from "../../modules/billing";
import { PARTNERS_ACCRUAL_CONSUMER, accrualConsumer, partnersManifest } from "../../modules/partners";
import {
  MATERIALS_CONSUMPTION_CONSUMER, consumptionConsumer, materialsManifest,
} from "../../modules/materials";
import {
  OT_IMPLANT_CONFIRMED_CONSUMER, OT_PATIENT_MERGED_CONSUMER, implantConfirmedConsumer, otManifest,
  patientMergedConsumer,
} from "../../modules/ot";
import { LAB_INTERFACE_CONSUMER, labInterfaceConsumer, labManifest } from "../../modules/lab";
import { pcpndtManifest } from "../../modules/pcpndt";
import {
  RADIOLOGY_APPROVAL_GRANTED_CONSUMER, RADIOLOGY_ORDER_PLACED_CONSUMER, approvalGrantedConsumer, orderPlacedConsumer,
  radiologyManifest,
  RADIOLOGY_READY_ON_PAYMENT_CONSUMER, readyOnPaymentConsumer,
} from "../../modules/radiology";
import {
  PHARMACY_MESSAGES_CONSUMER, PHARMACY_RX_ISSUED_CONSUMER, PHARMACY_SHORT_BOOK_CONSUMER, pharmacyManifest, pharmacyMessagesConsumer, rxIssuedConsumer,
  shortBookConsumer,
} from "../../modules/pharmacy";
import { ABDM_CARE_CONTEXT_CONSUMER, abdmManifest, careContextConsumer } from "../../modules/abdm";
import { ORDERING_FREE_TESTS_CONSUMER, freeTestsConsumer, orderingManifest } from "../../modules/ordering";
import { LINEN_CHANGE_TASK } from "../../modules/linen";
import { HOUSEKEEPING_BED_CONSUMER, backfillBedCleans, bedTurnoverConsumer, housekeepingManifest } from "../../modules/housekeeping";
// E1.5 MAINTENANCE (issue #722) — no subscription and no job, so nothing to install; importing the module DEFINES its
// two repair kinds in this process, so the task clock knows their windows and their escalation role (tasks MAP §4).
import "../../modules/maintenance";
import { PASSES_ADMISSION_CONSUMER, passesAdmissionConsumer, passesManifest } from "../../modules/passes";
// E1.6 TRANSPORT (issue #723) — imported for its side effect only: it DEFINES the transport task kinds (patient move,
// sample run, document run) so the task clock knows their windows and escalation role. Nothing is installed.
import "../../modules/transport";
// E4.4 DIET (issue #736) — the consumer for IPD's admission events and OT's booking events; importing the module also
// DEFINES the two diet task kinds (meal delivery, ward notice) for the task clock.
import { DIET_CONSUMER, DIET_DELIVERY_TASK, DIET_WARD_NOTICE_TASK, backfillOtNpo, dietConsumer, dietManifest } from "../../modules/diet";
import { IPD_EMAR_ALLERGY_CONSUMER, IPD_FAMILY_STOP_CONSUMER, backfillEmarAllergyFlags, emarAllergyConsumer, familyStopConsumer, ipdManifest } from "../../modules/ipd";
import { HR_LEAVE_CONSUMER, hrLeaveConsumer, hrManifest } from "../../modules/hr";
import { collectResourceKinds } from "../resources/kinds";
import { collectOrderKinds } from "../orders/kinds";
import type { Handler } from "../events/subscriptions";
import type { Scheduler } from "./scheduler";

type DbBundle = { db: Db; pool: Pool };
const DB_BUNDLE = Symbol("DB_BUNDLE");

/**
 * TASK KINDS THE WORKER MUST KNOW (tasks MAP §4: the kind registry is in-process). `sweepTasks` runs here, and a kind
 * this process never defined is swept with the default ladder and escalates to no one. Importing an owning module's
 * index defines its kinds; naming them here keeps the import a value import and makes the list testable
 * (`task-kinds.test.ts`). E2.4 LINEN (issue #728) — `linen_change`, raised by IPD admission and discharge. The linen
 * MANIFEST stays API-only (no subscription, no job), so only the kind is loaded, not installed.
 */
export const WORKER_TASK_KINDS: readonly string[] = [LINEN_CHANGE_TASK.kind, DIET_DELIVERY_TASK.kind, DIET_WARD_NOTICE_TASK.kind];

/**
 * D1 (FORK-A, RESOLVED by spike question A — see the plan's Spike verdicts block):
 * `createApplicationContext(WorkerModule)` boots, resolves `DB`, runs a sweep, and closes
 * cleanly; `AppModule` as a headless context dies at boot
 * (`RealtimeGateway.onApplicationBootstrap` reads a null HTTP adapter — gateway.ts:71). So the
 * worker gets its OWN providers-only module rather than reusing `AppModule`'s: NO `imports`
 * array at all, NO controllers, NO `RealtimeModule` — the worker structurally cannot start the
 * HTTP tail or the WS server (roadmap trap 2). `DB_BUNDLE` is a module-local `Symbol`;
 * `app.module.ts`'s copy is not exported, so this module declares its own (measured, spike A).
 *
 * EVERY PROVIDER HERE INJECTS BY TOKEN (`@Inject(...)`), with no exceptions. `start:worker` is
 * `tsx src/worker.ts`, and esbuild (tsx's transformer) does not emit `design:paramtypes` — a
 * class-typed constructor injection would silently receive `undefined` and fail later and
 * elsewhere (spike A measured exactly that booting `AppModule` under `tsx`: it died inside
 * `OpdRealtimeRegistrar.onModuleInit`, not at the point of injection, because the same class
 * resolves fine under ts-jest). This module has no class-typed providers to get wrong, and it
 * must stay that way.
 */

@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: (): AppConfig => loadConfig() },
    {
      provide: DB_BUNDLE,
      // 11i T0: the worker's pool is HALF the API's (ROADMAP-v2 Q6). `DB_POOL_MAX` still wins
      // over both when a deployment sets it.
      useFactory: (cfg: AppConfig): DbBundle => createDb(cfg.databaseUrl, { defaultMax: DEFAULT_WORKER_POOL_MAX }),
      inject: [CONFIG],
    },
    { provide: DB, useFactory: (b: DbBundle): Db => b.db, inject: [DB_BUNDLE] },
    { provide: DB_POOL, useFactory: (b: DbBundle): Pool => b.pool, inject: [DB_BUNDLE] },
    {
      provide: MODULE_REGISTRY,
      useFactory: (): ModuleRegistry => {
        const registry = new ModuleRegistry();
        registry.install(authManifest);
        registry.install(workflowManifest);
        registry.install(approvalsManifest);
        registry.install(patientsManifest);
        registry.install(tariffManifest);
        registry.install(opdManifest);
        registry.install(billingManifest);
        // AMENDMENT 6, THE OTHER HALF OF WHICH IS IN `worker.ts`. This line and
        // `worker.ts`'s `{ [ALERTS_CONSUMER]: alertsConsumer(db) }` are ONE edit: this
        // manifest is the only one in the build that declares a subscription, and
        // `buildSubscriptionBus` turns a declaration with no matching handler into a BOOT
        // ERROR by design (jobs.ts). Install it here without passing the handler there and
        // the worker throws at startup — behind a fully green suite, because every seam test
        // that came before built its own private registry rather than reading THIS one.
        registry.install(alertsManifest);
        // PLAN 10 D13, THE SAME ONE EDIT ONE WAVE LATER: `notifyManifest` declares FIVE
        // subscriptions to `kernel.notify`, and `workerConsumers` below is the only place the
        // handler for that key is produced. Install without that entry and the worker throws at
        // startup (`buildSubscriptionBus`); pass the entry without installing and the gateway
        // hears nothing at all. Both halves live in this file now, which is the point.
        registry.install(notifyManifest);
        // PHASE O T1 — THE ONE-EDIT RULE FOR THE OBLIGATION SPINE, and it is the `notify` shape:
        // worker-only, because its single subscription's handler exists only in
        // `workerConsumers` below and nothing it declares is served by an api route. An
        // acknowledgement stops the respond clock; install this without the handler and the
        // worker throws at boot, pass the handler without installing and every ack leaves the
        // clock running while the suite stays green.
        registry.install(obligationsManifest);
        // MOBILE M6b (owner 2026-10-06) — THE ONE-EDIT RULE AGAIN, the `notify` shape: worker-only,
        // one subscription (`alert.raised -> kernel.phone_push`), its handler solely in
        // `workerConsumers` below. It relays a bell row to the person's signed-in phones; with no
        // Firebase key the handler returns at once and the cursor still advances.
        registry.install(phonePushManifest);
        // PLAN 09 T6 / DD7, AND IT IS THE SAME ONE EDIT A THIRD TIME. `partnersManifest` declares
        // FOUR billing subscriptions to `partners.accrual`, and `workerConsumers` below is the only
        // place that key's handler is produced. T1 shipped this manifest APP-SIDE ONLY, with
        // `subscriptions: []`, precisely so that no commit ever existed in which a declared
        // subscription had no handler — `buildSubscriptionBus` makes that a BOOT ERROR by design.
        // The four names, this install, the `workerConsumers` entry and
        // `kernel/modules/manifests.test.ts`'s census are ONE commit (§6.0 S2, Plan 10 D13).
        //
        // IT IS INSTALLED UNCONDITIONALLY, AND THAT IS DD7's INVERSION. The obvious reading of
        // "the commission lane ships OFF" is to install this only when COMMISSION_ACCRUAL_ENABLED
        // is set — which is check-on-execute wearing a manifest's clothes and is silently LOSSY: a
        // subscription that never registered has no `event_cursors` row, so flipping the flag
        // later starts from `now` and every earlier payment is gone. The flag decides only whether
        // the handler WRITES; the cursor advances either way.
        registry.install(partnersManifest);
        // PLAN 14 T2 — MATERIALS, AND IT IS THE ONE-EDIT RULE A FOURTH TIME. This manifest ships
        // `subscriptions: []` in THIS commit; T7 lands `consignment.deployed` →
        // `materials.consumption`, the handler in `workerConsumers` below, and the census as ONE
        // commit. It is installed here AND in `ALL_MANIFESTS` — unlike `ops`, `membership`,
        // `formulary` and `resources`, which the worker omits because each is check-on-execute with
        // nothing to consume — because materials carries a subscription (T7) and a daily job
        // (`sweepBatchExpiry`, T8). So `manifests.test.ts` leg 3 stays at FOUR: materials appears
        // on neither side of the difference, which is what "installed in both" looks like there.
        registry.install(materialsManifest);
        // PLAN 15 T2 — THE MINI-OT, AND IT IS THE ONE-EDIT RULE A FIFTH TIME. Unlike the four
        // before it, this manifest ships its subscription IN THIS COMMIT rather than an empty array:
        // `patient.merged` -> `ot.patient_merged`, with `patientMergedConsumer` in `workerConsumers`
        // below and the census in the same commit. The plan says so in as many words — a stub that
        // throws `not_implemented` is NOT acceptable — and the reason is `patient_merge`'s own
        // history: an unregistered approval type threw on every merge on the live box for months
        // because nothing failed loudly at boot. A consumer that boots and refuses is the same lie.
        //
        // It also carries `resourceKinds` (`theatre`), so `collectResourceKinds` below now has two
        // kind-declaring manifests to reconcile rather than one — which is what makes that call a
        // live check in this process rather than a formality.
        registry.install(otManifest);
        /**
         * PLAN 17 T2 — THE LAB, INSTALLED IN THE WORKER because it carries two scheduler jobs
         * (T5's `sweepLabNonReturn` and `sweepLabSla`) and no subscription at all. It is the
         * `formulary` shape rather than the `ot` one: something to RUN, nothing to consume.
         *
         * It is also the FIRST manifest to declare `orderKinds`, so `collectOrderKinds` below is a
         * live check in this process from this commit rather than a call over an empty set — a
         * `seriesKey` outside `EPISODE_SERIES` or a `placePermission` no manifest declares now
         * stops the WORKER's boot as well as the API's, which is the half phase 0 could not
         * exercise because nothing claimed a kind.
         *
         * **Nothing in Plan 17 places an order from this process** (DD8): the reflex runs
         * synchronously in the verifying transaction, in the API, because the worker registers no
         * encounter resolver (phase 0 §6A.1). Both sweeps call `advanceOrderItem` and emit; neither
         * resolves an encounter. A worker job that nonetheless called `placeOrder` would fail
         * loudly with `unknown_encounter`, which is the right failure.
         */
        registry.install(labManifest);
        /**
         * PLAN 18a T2 — RADIOLOGY AND THE PCPNDT REGISTER, BOTH INSTALLED IN THE WORKER, and
         * neither for a job or a subscription: at this commit both declare `subscriptions: []` and
         * add NO scheduler job (the census stays where it is).
         *
         * They are here for `hasPermission`. T3's `order.placed` consumer runs in THIS process and
         * evaluates DD14's applicability rule — an applicable scan on an unregistered machine is
         * refused there — so the worker's registry must carry the twenty `radiology.*`/`pcpndt.*`
         * permissions for that question to have an answer at all. A registry that does not know a
         * permission does not deny it loudly; it denies it as though the permission were a typo.
         *
         * `radiologyManifest` also declares `resourceKinds` (`device`) and `orderKinds`
         * (`imaging`), so both collector calls below now reconcile THREE kind-declaring manifests
         * and TWO order kinds in this process. A duplicate `device` declaration or an `imaging`
         * `seriesKey` outside `EPISODE_SERIES` stops the worker's boot from here, not just the
         * API's.
         *
         * `pcpndt` before `radiology`, the same order as `ALL_MANIFESTS` and for the same reason.
         */
        registry.install(pcpndtManifest);
        registry.install(radiologyManifest);
        // PLAN 16c T3 — the `prescription.issued` consumer that queues a dispense (D10). Installed in
        // BOTH processes: the API mounts the counter, the worker runs the subscription.
        registry.install(pharmacyManifest);
        // ABDM S2 — the connector's care-context consumer (`consultation.completed`,
        // `lab.report_published`, `imaging.report_published` → `abdm.care_contexts`). WORKER-ONLY,
        // the `notify` / `obligations` shape: its only declarations are those subscriptions, whose
        // handler exists solely in `workerConsumers` below, so the api must not install it. The
        // install and the `workerConsumers` entry are ONE edit (`buildSubscriptionBus`).
        registry.install(abdmManifest);
        registry.install(orderingManifest);
        // E1.4 HOUSEKEEPING (issue #721) — the bed's kernel events -> `housekeeping.bed_turnover`: a bed released
        // into cleaning raises its one cleaning task; a bed leaving cleaning cancels it. Installed in BOTH processes
        // (the pharmacy shape); this install and the `workerConsumers` entry are ONE edit. Importing the module also
        // defines its task kinds in the worker, so the task clock knows their windows and ladders.
        registry.install(housekeepingManifest);
        // E1.3 (#720) — passes: the stay-ending and transfer events -> `passes.admission`. Installed in BOTH processes (the
        // API mounts the desk and the scan); the install and the `workerConsumers` entry below are ONE edit.
        registry.install(passesManifest);
        // E4.4 DIET (#736) — admitted / transfer accepted / bed swapped / the four stay endings / OT booked and cancelled
        // -> `diet.reconcile`. Installed in BOTH processes; the install and the `workerConsumers` entry are ONE edit.
        registry.install(dietManifest);
        // E3.3 (#731) — `ipdManifest`'s one subscription: `ipd.admission.deceased` / `.absconded` -> `ipd.family_stop`
        // (death and absconding revoke the family link). The install and the `workerConsumers` entry are ONE edit.
        registry.install(ipdManifest);
        // HR-2 (#1180) — `hrManifest` declares roster.absence_approved / absence_cancelled -> `hr.leave`;
        // its handler is `hrLeaveConsumer` in `workerConsumers` below. ONE edit (`buildSubscriptionBus`).
        registry.install(hrManifest);
        // ══ PLAN 13 CLOSE / M2's CARRY-FORWARD, CLOSED HERE (Plan 14 DD2, Spike Q6) ══
        //
        // This is `app.module.ts:73`'s line, in the process that did not have it. Plan 13's close
        // added the collector call to the API and named the worker as a known gap: the worker
        // installs its manifests by hand and called `collectResourceKinds` nowhere, so a manifest
        // declaring `resourceKinds` booted the worker with NEITHER of the seam's two refusals
        // active — a duplicate-kind deployment, or a declaration naming a status outside its own
        // vocabulary, would have started fine and been discovered at the first write.
        //
        // The gap was invisible until now for a precise reason: the only manifest carrying
        // `resourceKinds` was `resourcesManifest`, which the worker deliberately does NOT install.
        // **`materialsManifest` is the first kind-declaring manifest the worker holds**, so this
        // line and the install above are one edit, and Spike Q6 is the evidence that the refusal
        // now exists in the running worker rather than only in a test.
        //
        // The return value is deliberately discarded — the THROW is the whole point, and the write
        // surface takes its declarations as a parameter (kernel/resources/registry.ts's header).
        collectResourceKinds(registry);
        /**
         * PLAN 17 PHASE 0 T2 — THE ORDER-KIND SEAM'S BOOT REFUSALS, IN BOTH PROCESSES FROM THE
         * FIRST COMMIT.
         *
         * Plan 13 shipped `collectResourceKinds` with no caller at all, so neither of ITS refusals
         * existed in the running system and a duplicate-`bed` deployment would have booted fine;
         * the line above is that gap closed, and Plan 14 had to close it a second time in the
         * worker. This collector is wired into both processes in the commit that creates it, which
         * is the whole lesson applied rather than re-learned. The return value is deliberately
         * discarded — the THROW is the point, and `placeOrder` takes its declarations as a
         * parameter (kinds.ts's header on why that is a parameter and not a global).
         */
        collectOrderKinds(registry);
        return registry;
      },
    },
  ],
  exports: [DB, DB_POOL, CONFIG, MODULE_REGISTRY],
})
export class WorkerModule implements OnModuleDestroy {
  private poolClosed = false;

  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  async onModuleDestroy(): Promise<void> {
    // Own flag, not pg's pool.ended (missing from @types/pg): a double app.close() must stay
    // safe. Copied from AppModule's guard — the tail-vs-pool shutdown race gateway.ts:78-88
    // documents has no analogue here: no child module, no interval (spike A, measured).
    if (this.poolClosed) return;
    this.poolClosed = true;
    await this.pool.end();
  }
}

/**
 * THE PRODUCTION CONSUMERS MAP, AND THE ONE IMPORTABLE PLACE IT EXISTS.
 *
 * `worker.ts` calls `bootstrap()` at import time, so nothing may import the entry point — which
 * meant that for six commits its `{ [ALERTS_CONSUMER]: alertsConsumer(db) }` literal was
 * unobservable from any test, and a worker that dispatched to nobody survived two opus gates
 * behind a fully green suite (gate report, booked item 1). Every seam test built its OWN
 * registry and its OWN handler map, so none of them could see the map production actually
 * passes. This function is that map, importable, and `worker-runtime.e2e.test.ts` asserts the
 * pairs it produces against the registry a BOOTED `WorkerModule` hands over — so deleting either
 * entry below now fails a test instead of a hospital.
 *
 * It is a plain function, not a provider: `registerAllJobs` is called by the daemon and by the
 * assertions with a `Db` they already hold, and threading a Nest token through would buy a
 * second way to be wrong.
 */
export function workerConsumers(db: Db, cfg: AppConfig | null = null): Record<string, Handler> {
  return {
    [ALERTS_CONSUMER]: alertsConsumer(db),
    // MOBILE M6b — the other half of `phonePushManifest`'s `alert.raised -> kernel.phone_push`. With
    // no Firebase key (every hospital until the owner makes one) the handler returns at once.
    [PHONE_PUSH_CONSUMER]: phonePushConsumer(db, phonePushSource(cfg?.fcmServiceAccountFile ?? null)),
    [NOTIFY_CONSUMER]: notifyConsumer(db),
    [OBLIGATIONS_CONSUMER]: obligationsConsumer(db),
    // PLAN 09 T6 — the other half of the install above. Deleting either fails
    // `worker-runtime.e2e.test.ts`'s whole-equality assertion instead of a hospital's ledger.
    [PARTNERS_ACCRUAL_CONSUMER]: accrualConsumer(db),
    // PLAN 14 T7 / DD13 — the consignment consumer, and it is the SAME ONE EDIT a fourth time.
    // `materialsManifest` declares `consignment.deployed -> materials.consumption` in the commit
    // that adds this line; `buildSubscriptionBus` turns a declaration with no matching handler into
    // a BOOT ERROR, so installing one without the other stops the worker at startup.
    //
    // The event is defined by THIS module and emitted by PLAN 15's mini-OT. Subscribing before a
    // publisher exists is deliberate: the consumer is the half of the interface Plan 14 owes, and
    // the cursor advances from the first boot so nothing is lost between the two phases.
    [MATERIALS_CONSUMPTION_CONSUMER]: consumptionConsumer(db),
    // PLAN 15 T2 / A5 — the other half of the install above. `otManifest` declares
    // `patient.merged` -> `ot.patient_merged` in the commit that adds this line; deleting either
    // fails `worker-runtime.e2e.test.ts`'s whole-equality assertion instead of leaving a merged
    // patient's theatre list pointing at a patient id the registry says does not exist.
    [OT_PATIENT_MERGED_CONSUMER]: patientMergedConsumer(db),
    // PLAN 18a T3 — the other half of T2's install, and the SAME ONE EDIT a sixth time.
    // `radiologyManifest` declares `order.placed` -> `radiology.order_placed` in the commit that
    // adds this line; `buildSubscriptionBus` turns a declaration with no matching handler into a
    // BOOT ERROR, so shipping one without the other stops the worker at startup.
    //
    // The event is the KERNEL's and every claiming module raises it, so this handler sees the lab's
    // orders too and returns on `kind !== "imaging"` before touching anything. That is why a second
    // ordering module can be added without this line changing.
    [RADIOLOGY_ORDER_PLACED_CONSUMER]: orderPlacedConsumer(db),
    // 18-S RS10 T3 — the other half of `radiologyManifest`'s `approval.granted` declaration: a
    // gate-override grant from the kernel inbox runs the existing override (idempotent; a refusal is
    // final and swallowed). One without the other is a boot error.
    [RADIOLOGY_APPROVAL_GRANTED_CONSUMER]: approvalGrantedConsumer(db),
    // #653 — the other half of `patientsManifest`'s `approval.rejected` declaration: a refused merge
    // closes its request at refusal time (the lazy close on read stays as the backstop). One without
    // the other is a boot error.
    [PATIENTS_APPROVAL_REJECTED_CONSUMER]: approvalRejectedConsumer(db),
    // 18-S RS9b T2 — the other half of `radiologyManifest`'s `payment.received` /
    // `credit_note.issued` -> `radiology.report_ready_on_payment`: the "report ready" message for a
    // bill paid after release, once per report version. One without the other is a boot error.
    [RADIOLOGY_READY_ON_PAYMENT_CONSUMER]: readyOnPaymentConsumer(db),
    // Decision 0067 — the other half of `orderingManifest`'s `consultation.completed` /
    // `prescription.paper_transcribed` declaration: free tests order themselves. One without the other is a boot error.
    [ORDERING_FREE_TESTS_CONSUMER]: freeTestsConsumer(db),
    // E1.4 HOUSEKEEPING — the other half of `housekeepingManifest`'s three bed subscriptions. One without the other
    // is a boot error.
    [HOUSEKEEPING_BED_CONSUMER]: bedTurnoverConsumer(db),
    // HR-2 (#1180) — the other half of `hrManifest`'s roster absence declarations: the leave ledger's taken / returned rows.
    [HR_LEAVE_CONSUMER]: hrLeaveConsumer(db),
    [PHARMACY_RX_ISSUED_CONSUMER]: rxIssuedConsumer(db),
    // PHARMACY P6 (patient messages) — the bill's message, once per invoice. `pharmacyManifest` declares
    // `dispense.handed_over` and `retail.sold` -> `pharmacy.patient_messages` in the commit that adds this
    // line; one without the other is a boot error (amendment 6).
    [PHARMACY_MESSAGES_CONSUMER]: pharmacyMessagesConsumer(db),
    // Spec #1067 — the short book closed by the purchase itself: `pharmacyManifest` declares `purchase_order.sent`,
    // `purchase_order.cancelled`, `grn.received` and `supplier_return.dispatched` -> `pharmacy.short_book` in the commit
    // that adds this line; one without the other is a boot error (amendment 6).
    [PHARMACY_SHORT_BOOK_CONSUMER]: shortBookConsumer(db),
    // PLAN 15 T5 / DD9 — the scan's asynchronous half. `otManifest` declares
    // `material.consumed` -> `ot.implant_confirmed` in the commit that adds this line.
    [OT_IMPLANT_CONFIRMED_CONSUMER]: implantConfirmedConsumer(db),
    // E3.3 (#731) — the other half of `ipdManifest`'s subscription: death and absconding revoke the family link.
    [IPD_FAMILY_STOP_CONSUMER]: familyStopConsumer(db),
    // E4.3 (#735) — the other half of `ipdManifest`'s `allergy.recorded` subscription: an allergy recorded later re-checks
    // every active drug order of the patient's open admission (flags, the doctor and the pharmacist told once).
    [IPD_EMAR_ALLERGY_CONSUMER]: emarAllergyConsumer(db),
    /**
     * PLAN 17-E T7b — the EIGHTH, and the other half of the lab's first subscription. `labManifest`
     * declares `interface.down` and `interface.restored` -> `lab.interface_status` in the commit that
     * adds this line; `buildSubscriptionBus` turns a declaration with no matching handler into a BOOT
     * ERROR, so shipping one without the other stops the worker at startup.
     *
     * Both names are the KERNEL's and every registered printer and scanner in the hospital raises
     * them, so this handler resolves `lab_instruments.interface_id` first and returns on a device that
     * is not an analyser's bridge — the `kind !== "imaging"` shape, asked of a join.
     *
     * **The install above did not change.** `labManifest` has been registered in this process since
     * Plan 17 T2 for its two scheduler sweeps, so this task adds a subscription to a manifest the
     * worker already carried rather than a manifest to the worker; `manifests.test.ts` leg 3 stays at
     * six for the same reason.
     */
    [LAB_INTERFACE_CONSUMER]: labInterfaceConsumer(db),
    /**
     * ABDM S2 — the other half of `abdmManifest`'s install above. It is the first consumer that talks
     * to an EXTERNAL service, so it is the first that needs the config: `worker.ts` passes the
     * worker's own `AppConfig`, and without one (every assertion that calls `workerConsumers(db)`)
     * the handler is present — so the bus builds — and does nothing, exactly as a deployment with
     * ABDM unconfigured does.
     */
    [ABDM_CARE_CONTEXT_CONSUMER]: careContextConsumer(db, cfg),
    // E1.3 (#720) — the other half of `passesManifest`: discharge, LAMA, absconding and death expire every live pass of
    // the admission at once; a ward transfer moves them. One without the other is a boot error.
    [PASSES_ADMISSION_CONSUMER]: passesAdmissionConsumer(db),
    // E4.4 DIET (#736) — the other half of `dietManifest`: the meal lists still ahead follow every admission, transfer,
    // swap, stay ending and OT booking (NPO). One without the other is a boot error.
    [DIET_CONSUMER]: dietConsumer(db),
  };
}

/** Where a shutdown says what it did. `console` in the daemon; a recorder in the assertions. */
export type ShutdownLog = {
  log(message: string): void;
  error(message: string, err: unknown): void;
};

/**
 * THE DAEMON'S SIGTERM SEQUENCE — stop the scheduler (which awaits any in-flight run), then
 * close the context (whose `onModuleDestroy` above ends the pool exactly once).
 *
 * IT LIVES HERE, NOT INLINE IN `worker.ts`, FOR ONE REASON: `worker.ts` calls `bootstrap()` at
 * import time, so a test cannot import the entry point without starting a real worker. That is
 * precisely why the shape below shipped unasserted — and unasserted it was
 * EXECUTION-LESSONS §3.48 verbatim: `void (async () => { … })()` with NO `catch`, in the one
 * path that runs while the process is already on its way out. A rejection from
 * `scheduler.stop()` or `ctx.close()` had nobody holding it; node would report it against
 * whatever happened to be running, or lose it in the exit.
 *
 * THE RETURNED PROMISE NEVER REJECTS. Every failure is caught and REPORTED through `logger`,
 * so the caller may `void` it and a shutdown that goes wrong says so instead of vanishing.
 */
export function shutdownWorker(
  scheduler: Pick<Scheduler, "stop">,
  ctx: Pick<INestApplicationContext, "close">,
  logger: ShutdownLog,
): Promise<void> {
  return (async (): Promise<void> => {
    await scheduler.stop();
    logger.log("worker: scheduler stopped, closing context");
    await ctx.close();
    logger.log("worker: context closed, exiting");
  })().catch((err: unknown) => {
    logger.error("worker: shutdown failed", err);
  });
}

/**
 * E1.4 (PR #750 review) — WHAT A CONSUMER OWES FOR THE EVENTS ITS SEEDED CURSOR SKIPS. `seedCursors` (deploy step
 * "cursor seeding", before the worker starts) puts a new consumer at `max(seq)`; a consumer whose job is a projection
 * of current state names a backfill here, and `seedCursors` runs every one after seeding. Each must be idempotent: the
 * step runs on every deploy.
 */
export function workerBackfills(db: Db): Record<string, () => Promise<number>> {
  return {
    // Every IPD bed already in cleaning with no clean owed gets its one clean (keyed on the event that put it there).
    [HOUSEKEEPING_BED_CONSUMER]: () => backfillBedCleans(db),
    // E4.4 DIET (review item 7) — every live OT case from today on gets its NPO (idempotent on the case's source_ref).
    [DIET_CONSUMER]: () => backfillOtNpo(db),
    // E4.3 review — the eMAR's allergy re-check: every active drug order is checked once against the allergies recorded
    // after it (idempotent on the flag's unique index).
    [IPD_EMAR_ALLERGY_CONSUMER]: () => backfillEmarAllergyFlags(db),
  };
}
