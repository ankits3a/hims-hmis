import { RadiologyPcpndtController } from "./radiology-pcpndt.controller";
import { Injectable, Module } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { RealtimeGateway } from "../../kernel/realtime/gateway";
import { RealtimeModule } from "../../kernel/realtime/realtime.module";
import { imagingStudies } from "../../kernel/db/schema/radiology";
import { registerFormFSubjectResolver } from "../pcpndt";
import type { OnModuleInit } from "@nestjs/common";
import type { Db } from "../../kernel/db/client";
import { RadiologyDefinitionsController } from "./radiology-definitions.controller";
import { RadiologyOrdersController } from "./radiology-orders.controller";
import { RadiologyScheduleController } from "./radiology-schedule.controller";
import { RadiologyStudyController } from "./radiology-study.controller";
import { RadiologyAcquisitionController } from "./radiology-acquisition.controller";
import { RadiologyBillDecisionsController } from "./radiology-bill-decisions.controller";
import { RadiologyReportsController } from "./radiology-reports.controller";
import { RadiologyMwlController } from "./radiology-mwl.controller";
import { RadiologyImagesController } from "./radiology-images.controller";
import { RadiologyFloorController } from "./radiology-floor.controller";
import { RadiologySetupController } from "./radiology-setup.controller";
import { RadiologyPrepController } from "./radiology-prep.controller";
import { RadiologyRoomController } from "./radiology-room.controller";
import { RadiologyPacsController } from "./radiology-pacs.controller";
import { RadiologyIrController } from "./radiology-ir.controller";
import { RadiologyReadingController } from "./radiology-reading.controller";
import { RadiologyReleaseController } from "./radiology-release.controller";
import { RadiologySupervisorController } from "./radiology-supervisor.controller";
import { RadiologyReadingRoomController } from "./radiology-reading-room.controller";
import { RadiologyMeController } from "./radiology-me.controller";
import { RadiologyMetricsController } from "./radiology-metrics.controller";
import { RadiologyDeskController } from "./radiology-desk.controller";
import { RADIOLOGY_TOPIC_SPACES, radiologyTopicRouter } from "./realtime";

/**
 * #1083 — the imaging lists' live topics (`realtime.ts`). The gateway knows no module, so the module
 * registers its space and its router at its own init: `LabRealtimeRegistrar`, one department over.
 */
@Injectable()
export class RadiologyRealtimeRegistrar implements OnModuleInit {
  constructor(private readonly gateway: RealtimeGateway) {}

  onModuleInit(): void {
    for (const space of RADIOLOGY_TOPIC_SPACES) this.gateway.registerTopicSpace(space);
    this.gateway.registerRouter(radiologyTopicRouter);
  }
}

/**
 * PLAN 18a T3 — the radiology module's Nest wiring.
 *
 * AuthGuard/PermissionGuard are global `APP_GUARD`s from `AuthModule` (the order is load-bearing,
 * Plan 02), so mounting a controller here mounts its permission checks with it — which is why every
 * route carries `@RequirePermission` and none carries a check of its own. The `LabModule` shape.
 *
 * ═══ IT REGISTERS NO ENCOUNTER RESOLVER, AND THAT IS NOT AN OMISSION ═══
 *
 * Radiology owns no episode LETTER of the kind `resolveEncounterByPrefix` dispatches on. An imaging
 * order hangs off an OPD `V` visit or a day-care `D` encounter, and the modules that MINT those
 * numbers are the modules that answer for them — `opd.module.ts` registers `V`, `ot.module.ts`
 * registers `D`. The `X` series this phase does own is an ACCESSION, not an encounter: it names a
 * study, never an episode a bill can hang off, so nothing should ever resolve it as one.
 *
 * The same reasoning `lab.module.ts` gives for owning no letter, one module over.
 *
 * ═══ WHAT IS NOT MOUNTED YET ═══
 *
 * NOTHING, at T8 — placement, the governed book, the diary, the study console, acquisition, the
 * counter's bill-decision queue and the whole reporting path are all mounted. T9 adds the screens
 * that call them and the end-to-end proof through the REAL manifest.
 */
@Module({
  imports: [RealtimeModule],
  controllers: [
    RadiologyOrdersController,
    RadiologyDefinitionsController,
    RadiologyScheduleController,
    RadiologyStudyController,
    RadiologyAcquisitionController,
    RadiologyBillDecisionsController,
    RadiologyReportsController,
    RadiologyMwlController,
    RadiologyImagesController,
    RadiologyFloorController,
    // 18-S RS4 — the Setup station: machines, books, prices.
    RadiologySetupController,
    // 18-S RS5 — the prep & safety bay and the radiologist's override queue.
    RadiologyPrepController,
    // 18-S RS6 — the modality rooms: the console read, the in-room repeat, the reject analysis.
    RadiologyRoomController,
    // 18-S RS8a — the reading room: its worklist, the study in hand, the print.
    RadiologyReadingController,
    // 18-S RS7 — the Form F register by serial and the monthly return.
    RadiologyPcpndtController,
    // 18-S RS12 — the archive's doors in (arrivals, dose reports) and the PACS inbox.
    RadiologyPacsController,
    // 18-S RS9 — release and the closed loop: the doctor's inbox and acted-upon, the north star, the hand-over desk.
    RadiologyReleaseController,
    // 18-S RS12b — the IR suite: the WHO phases, coagulation, sedation chart, skin dose, note, hand-off.
    RadiologyIrController,
    // 18-S RS10 — the Supervisor & HOD station's reads: floor, escalations, approvals, quality, equipment, roster, money, access log.
    RadiologySupervisorController,
    // 18-S RS8c — the reading room, part 3: follow-ups, peer review, night & outside reads.
    RadiologyReadingRoomController,
    // #1108 — what one person has hidden for themselves (signed-in, no permission).
    RadiologyMeController,
    // #1078 (IM2) — the imaging desk's acts: arrival, collect, walk-in now, the slot proposal, today's visits.
    RadiologyDeskController,
    // #777 — imaging numbers: counts and turnaround times, read-only.
    RadiologyMetricsController,
  ],
  providers: [RadiologyRealtimeRegistrar],
})
export class RadiologyModule implements OnModuleInit {
  onModuleInit(): void {
    registerRadiologyFormFSubjectResolver();
  }
}

/**
 * ═══ F58 (CLOSE REVIEW) — RADIOLOGY ANSWERS FOR ITS OWN STUDIES WHEN A FORM F IS OPENED ═══
 *
 * `openFormF` writes the patient and the machine into the statutory register from caller-supplied
 * fields and cross-checked neither against the scan. `pcpndt` cannot do the check itself — DD1
 * makes it a manifest of its own so 15b and 62 can install the register without radiology, and
 * `study_id` is `text` for that reason — so the module that OWNS the id space answers for it, the
 * same shape as `opd.module.ts` registering the `V` resolver for the kernel's encounter lookup.
 *
 * Returning `null` for an unknown id is what keeps 15b and 62 working: a study this module does not
 * own is not this module's to contradict.
 *
 * Exported so a SUITE can register it without booting Nest, for the reason `opd.module.ts` gives
 * for its own: a unit suite that needs the cross-check should not have to stand up a module graph,
 * and a private copy in a fixture would be a second answer to "who owns an `X` study".
 */
export function registerRadiologyFormFSubjectResolver(): () => void {
  return registerFormFSubjectResolver("radiology.imaging_study", async (tx, studyId) => {
    const rows = await (tx as unknown as Db)
      .select({
        patientId: imagingStudies.patientId, deviceResourceId: imagingStudies.deviceResourceId,
      })
      .from(imagingStudies)
      .where(eq(imagingStudies.id, studyId));
    const row = rows[0];
    /**
     * ═══ F58, SECOND PASS — `null` MEANS "NOT MINE", NEVER "MINE BUT UNCHECKABLE" ═══
     *
     * The first version returned `null` when the study had no device yet, and
     * `assertSubjectMatches` treats `null` as *"no module claims this id"* and passes. So a Form F
     * opened for a study that had not been booked onto a machine got NEITHER the patient check nor
     * the device check — F58's original harm, unchanged, on any unscheduled study. The web screen
     * guards it; the server did not, and the server is where the register is written.
     *
     * A study this module owns is now always answered for. `deviceResourceId: null` says *"this
     * study is mine and has no machine yet"*, and the caller refuses rather than guessing.
     */
    if (!row) return null;
    return { patientId: row.patientId, deviceResourceId: row.deviceResourceId };
  });
}
