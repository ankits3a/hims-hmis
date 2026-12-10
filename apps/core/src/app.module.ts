import { Module, Global, Inject, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import type { Type } from "@nestjs/common";
import type { Pool } from "pg";
import { createDb, Db } from "./kernel/db/client";
import { loadConfig, AppConfig } from "./kernel/config";
import { DiskDocumentStore } from "./kernel/documents/disk";
import { warnIfDocumentRootUnwritable } from "./kernel/documents/boot-check";
import type { DocumentStore } from "./kernel/documents/store";
import { DB, DB_POOL, CONFIG, DOCUMENT_STORE, MODULE_REGISTRY } from "./kernel/tokens";
import { ModuleRegistry } from "./kernel/modules/loader";
import { ALL_MANIFESTS } from "./kernel/modules/manifests"; // ← PLAN 11d D2: the ONE manifest list
import { PatientsModule } from "./modules/patients"; // ← imports the module's index — spec §4
import { TariffModule } from "./modules/tariff";
import { OpdModule } from "./modules/opd";
import { BillingModule } from "./modules/billing";
import { MembershipModule } from "./modules/membership";
import { PartnersModule } from "./modules/partners";
import { FormularyModule } from "./modules/formulary/formulary.module";
import { HealthController } from "./health/health.controller";
import { AuthModule } from "./kernel/auth/auth.module";
import { WorkflowModule } from "./kernel/workflow/workflow.module";
import { ApprovalsModule } from "./kernel/approvals/approvals.module";
import { RealtimeModule } from "./kernel/realtime/realtime.module";
import { AlertsModule } from "./kernel/alerts/alerts.module";
import { ReachModule } from "./kernel/notify/reach.module";
import { OpsModule } from "./kernel/ops/ops.module";
import { SearchModule } from "./kernel/search/search.module";
import { DeskModule } from "./kernel/desk/desk.module";
import { InferenceModule } from "./kernel/inference/inference.module";
import { CopilotModule } from "./kernel/copilot/copilot.module";
import { ResourcesModule } from "./kernel/resources/resources.module";
import { MaterialsModule } from "./modules/materials/materials.module";
import { OtModule } from "./modules/ot/ot.module";
import { LabModule } from "./modules/lab/lab.module";
import { RadiologyModule } from "./modules/radiology/radiology.module";
import { PcpndtModule } from "./modules/pcpndt/pcpndt.module";
import { CampsModule } from "./modules/camps/camps.module";
import { AttendanceModule } from "./modules/attendance";
import { OrderingModule } from "./modules/ordering";
import { IpdModule } from "./modules/ipd";
import { DoctorDeskModule } from "./modules/doctor-desk";
import { TasksModule } from "./modules/tasks";
import { BmwModule } from "./modules/bmw";
import { LinenModule } from "./modules/linen";
import { HousekeepingModule } from "./modules/housekeeping";
import { CanteenModule } from "./modules/canteen";
import { MaintenanceModule } from "./modules/maintenance";
import { PassesModule } from "./modules/passes";
import { TransportModule } from "./modules/transport";
import { DietModule } from "./modules/diet";
import { IcuModule } from "./modules/icu"; // ICU IC-1 (#984)
import { EmergencyModule } from "./modules/emergency"; // ER lane 1 (#808) — the ER desk, the tracking board and the arrival intents
import { AerbModule } from "./modules/aerb/aerb.module";
import { StoresModule } from "./modules/stores/stores.module";
import { HrModule } from "./modules/hr";
import { PrintingModule } from "./kernel/printing/printing.module";
import { RosterModule } from "./modules/roster/roster.module";
import { PharmacyModule } from "./modules/pharmacy/pharmacy.module";
import { AbdmModule } from "./modules/abdm"; // ABDM S0 — the connector's callback routes (a leaf module, off until configured)
import { collectResourceKinds } from "./kernel/resources/kinds";
import { collectOrderKinds } from "./kernel/orders/kinds";
import { liveModules } from "./kernel/modules/switch";
import type { DarkModuleKey } from "./kernel/modules/switch";

export { DB, DB_POOL, CONFIG, MODULE_REGISTRY } from "./kernel/tokens";

type DbBundle = { db: Db; pool: Pool };
const DB_BUNDLE = Symbol("DB_BUNDLE");

/**
 * Decision 0085 — the Nest modules of the twelve dark modules (`kernel/modules/switch.ts`), each beside its switch key. One
 * that `HMIS_MODULES_ON` does not name is left out of `imports` below: none of its routes is mounted. Their manifests
 * stay in `ALL_MANIFESTS` (permissions exist either way); every collector reads `registry.live()`.
 */
const DARK_MODULES: readonly (readonly [DarkModuleKey, Type<unknown>])[] = [
  ["tasks", TasksModule], // E0.1 task engine (#713) — the task doors: raise, accept, start, done, verify, cancel, my list, the board
  ["ipd", IpdModule], // E1.1 (#718) — the bed routes and the bed board's live topic
  ["bmw", BmwModule], // E1.7 bio-medical waste (#724) — the bag doors, the board and the two legal reports
  ["linen", LinenModule], // E2.4 linen (#728) — top up, returns, counts, laundry, borrow, condemn, par, the board, the handler phone
  ["housekeeping", HousekeepingModule], // E1.4 (#721) — the Beds board's cleaning clocks, the housekeeping board, verify and nudge
  ["maintenance", MaintenanceModule], // E1.5 (#722) — repair tickets: raise, confirm, cancel, dispatch, the board, the Beds board's repair line
  ["passes", PassesModule], // E1.3 (#720) — attendant and visitor passes, the scan at a ward door
  ["transport", TransportModule], // E1.6 (#723) — the transport request, the porter's details, escort and oxygen check, the supervisor board
  ["diet", DietModule], // E4.4 (#736) — diet orders, NPO, the kitchen board and meal lists, the ward diet sheet, dietician consults
  ["emergency", EmergencyModule], // ER lane 1 (#808) — the ER desk, the tracking board and the arrival intents
  ["icu", IcuModule], // ICU IC-1 (#984) — requests, device links, the gateway feed, the station, the hourly chart, alarms, bundles
  ["canteen", CanteenModule], // CN-1 (#977) — the till, the menu and price lists, staff meal cards, the bed QR page, family meals, caterer rent
];

@Global()
@Module({
  imports: [AuthModule, WorkflowModule, ApprovalsModule, PatientsModule, TariffModule, RealtimeModule, OpdModule, BillingModule, AlertsModule, ReachModule, OpsModule, SearchModule, DeskModule, InferenceModule, CopilotModule, MembershipModule, PartnersModule, FormularyModule, ResourcesModule, MaterialsModule, OtModule, LabModule, RadiologyModule, PcpndtModule, AerbModule, PharmacyModule, PrintingModule, RosterModule, AbdmModule, AttendanceModule, OrderingModule, ...liveModules(DARK_MODULES), DoctorDeskModule, StoresModule, HrModule, CampsModule], // ← StoresModule (STORES S1 #1111 — the non-drug Stores masters and department shelves; a leaf over materials, app-only) // ← DoctorDeskModule (DD-0 #626 — the Tower, nudges and AI briefs; a leaf) // ← OrderingModule (decision 0067 — the ordering door, the outside-test catalogue) // ← AttendanceModule (STAFF ATTENDANCE, owner 2026-10-09 — the read routes, the Users screen's mobile/Aadhaar routes and bioattend's signed webhook) // ← AbdmModule (ABDM S0 — ABDM's callback routes, `@Public()` to user auth and guarded by ABDM's RS256 JWT; no manifest until S1's first permissioned route) // ← RosterModule (PHASE R R1 — no controller yet: the screens are the S-series, gated on the owner's sign-off of the four design boards (plan §8); the MaterialsModule/PharmacyModule precedent) // ← CopilotModule (FD-COPILOT — the desk copilot's one door, `POST /copilot/ask`. A KERNEL module like `search` and `desk`: every seat's F2 bar asks through it, and no module owns the desk agent) // ← PrintingModule (FD-24 T2 — the print relay's claim/report routes. A KERNEL module like `notify`: the counter, the cashier and the vitals bay all print, and none of them owns printing) // ← AerbModule (Plan 18c T1 — the AERB registers' routes. Its OWN module rather than part of radiology (D1) so the cath lab (63) and radiation oncology (64) file a licence and write a dose row without installing a department; the `pcpndt` precedent, one statute over); ← PharmacyModule (Plan 16c T1 — no controller yet: T2 mounts the first, the MaterialsModule/LabModule precedent); ← PcpndtModule (Plan 18a T6 — the statutory register's routes; its manifest shipped inert at T2 and this is the commit that mounts its controller. It is its OWN module rather than part of radiology (DD1) so 15b and 62 can install the register without installing a department); ← RadiologyModule (Plan 18a T3 — the placement route; the module seam shipped inert at T2 and this is the commit that mounts its first controller, the LabModule precedent); ← LabModule (Plan 17b T8 — the five lab controllers; the module seam shipped inert at Plan 17 T2 and this is the commit that mounts them); ← OtModule (Plan 15 T2 — no controller yet: T8 mounts the four, the MaterialsModule precedent); ← MaterialsModule (Plan 14 T2 — no controller yet: T8 mounts it, the ResourcesModule/MembershipModule precedent); ← ResourcesModule (Plan 13 T2 — no controller yet: T5 mounts it, the MembershipModule/PartnersModule precedent); ← MembershipModule/PartnersModule (Plan 09 T1 — no controllers yet: T3/T5 and T7/T8 mount them); InferenceModule (Plan 11h T9, inert); SearchModule (Plan 11h T1); PatientsModule added; AlertsModule (Plan 08.5 D6); OpsModule (Plan 11c T2)
  controllers: [HealthController],
  providers: [
    { provide: CONFIG, useFactory: (): AppConfig => loadConfig() },
    {
      provide: DB_BUNDLE,
      useFactory: (cfg: AppConfig): DbBundle => createDb(cfg.databaseUrl),
      inject: [CONFIG],
    },
    { provide: DB, useFactory: (b: DbBundle): Db => b.db, inject: [DB_BUNDLE] },
    { provide: DB_POOL, useFactory: (b: DbBundle): Pool => b.pool, inject: [DB_BUNDLE] },
    /*
      THE DOCUMENT STORE — one provider, so the owner's "R2 or S3 later" is a change to this line
      and to nothing that injects it. Constructed from config rather than reading the env directly,
      on the same reasoning as every other provider here: one place parses the environment.
    */
    {
      provide: DOCUMENT_STORE,
      useFactory: (cfg: AppConfig): DocumentStore => new DiskDocumentStore(cfg.documentStorePath),
      inject: [CONFIG],
    },
    {
      provide: MODULE_REGISTRY,
      useFactory: (): ModuleRegistry => {
        const registry = new ModuleRegistry();
        // PLAN 11d D2 — THE NINE `registry.install(...)` CALLS THAT STOOD HERE ARE NOW
        // `ALL_MANIFESTS` (kernel/modules/manifests.ts). They were one of FOUR hand-maintained
        // copies of 'which manifests exist' — this file, worker.module.ts, seed-admin.ts and
        // seed-ops.ts — and §2.54 is the ledger entry that says two copies of one fact drift by
        // construction. The drift between THIS list (nine) and `scripts/seed-admin.ts`'s
        // ONE-manifest registry IS the mechanism of MAJOR 4: that script grants
        // `registry.allPermissions()` to `admin`, which meant six strings, so on the live box
        // `admin` held 9 of the 59 declared permissions and fifty were held by nobody at all.
        //
        // A LATER PLAN ADDS ITS MANIFEST TO THAT LIST, NEVER TO THIS FILE.
        // `kernel/modules/manifests.test.ts` (V4) fails the build on a manifest installed here
        // and absent there, and it states the worker's deliberately different set in as many
        // words so that difference can never be read as drift.
        for (const manifest of ALL_MANIFESTS) registry.install(manifest);
        // PLAN 13 CLOSE / M2 — THE KIND SEAM'S BOOT REFUSALS, ACTUALLY AT BOOT.
        // `kinds.ts` promises in capitals that a kind two manifests claim, or a declaration naming
        // a status outside its own vocabulary, is a BOOT error rather than a write-time one —
        // "finding out at the first admission is worse than finding out at startup". The collector
        // shipped with no caller outside its own test, so neither refusal existed in the running
        // system and a duplicate-`bed` deployment would have booted fine. `collectProviders`, the
        // precedent `kinds.ts` cites, IS called from a live path (kernel/search/registry.ts); this
        // line is what makes the citation true. The return value is deliberately discarded — the
        // THROW is the whole point, and the write surface takes its declarations as a parameter
        // (see registry.ts's header on why that is a parameter and not a global).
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
  /* DOCUMENT_STORE is EXPORTED, not merely provided. AppModule is @Global(), and a token that is
     provided without being exported resolves in this module and nowhere else — PatientsController
     lives in PatientsModule, so it failed to construct the moment anything booted the real graph.
     Every narrow suite passed: they call the service functions directly and never build it. */
  exports: [DB, DB_POOL, CONFIG, DOCUMENT_STORE, MODULE_REGISTRY],
})
export class AppModule implements OnModuleDestroy, OnModuleInit {
  private poolClosed = false;

  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  /*
    DOCUMENT_STORE_PATH is set on no deployment and defaults to a path that exists nowhere, so
    every slip photographed at /opd/slips is refused `unwritable` until an operator creates it —
    and today the only place that shows is the desk, mid-patient. This says it at boot instead.

    It WARNS and never refuses: an uncreated directory is a data state an operator can be halfway
    through, and there is no safety edge — see kernel/documents/boot-check.ts. The try/catch is the
    same rule the membership check follows: an advisory must not be able to stop the API for the
    thing it is advising about.
  */
  async onModuleInit(): Promise<void> {
    try {
      await warnIfDocumentRootUnwritable(this.cfg.documentStorePath, {
        warn: (m) => { console.warn(`documents: ${m}`); },
      });
    } catch {
      // An advisory that cannot probe says nothing; it does not stop the hospital.
    }
  }

  async onModuleDestroy(): Promise<void> {
    // Own flag, not pg's pool.ended: that runtime property is missing from @types/pg
    // (typecheck failure), and a double app.close() must stay safe.
    if (this.poolClosed) return;
    this.poolClosed = true;
    await this.pool.end();
  }
}
