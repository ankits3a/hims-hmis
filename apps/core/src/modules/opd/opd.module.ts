import { Inject, Injectable, Module, OnModuleInit } from "@nestjs/common";
import { CONFIG } from "../../kernel/tokens";
import type { AppConfig } from "../../kernel/config";
import { registerLookAlikeCheck, registerNicknameLookup } from "../formulary";
import { lasaPairs, lasaPartner } from "./consult-guards";
import { nicknameLookupFor } from "./alias-store";
import { setLearnedComplaintsOn } from "./complaints";
// PLAN 17 PHASE 0 T3 — the registry moved to the kernel; billing re-exports the same names.
import { registerEncounterResolver } from "../../kernel/episodes/encounter-resolvers";
import { registerFeeStatusHook } from "../billing";
import { queueFeeStatusHook } from "./queue";
import { registerCareContextProvider } from "../../kernel/phi/audit";
import { careContextFor } from "./care-context";
import { EPISODE_SERIES } from "../../kernel/episodes/series";
import { getEncounter } from "./encounters";
import { RealtimeGateway } from "../../kernel/realtime/gateway";
import { RealtimeModule } from "../../kernel/realtime/realtime.module";
import { OpdMastersController } from "./opd-masters.controller";
import { OpdVocabularyController } from "./opd-vocabulary.controller";
import { OpdReportsController } from "./opd-reports.controller";
import { OpdAdviceController } from "./opd-advice.controller";
import { OpdPhoneConsultController } from "./opd-phone-consult.controller";
import { OpdCdsController } from "./opd-cds.controller";
import { OpdQueueController } from "./opd-queue.controller";
import { OpdVisitsController } from "./opd-visits.controller";
import { OpdPaperController } from "./opd-paper.controller";
import { OpdPaceController } from "./opd-pace.controller";
import { paperHookForDocument } from "./paper-consult";
import { registerDocumentCapturedHook } from "../patients";
import { OPD_TOPIC_SPACES, opdTopicRouter } from "./realtime";
import { registerOpdGlassesPrinting } from "./glasses-print";

/**
 * The module tells the kernel gateway which topic prefixes exist (each with the permission a subscriber must
 * hold) and how an OPD event maps to topics. The kernel knows no module; registration happens at module init,
 * before the gateway's onApplicationBootstrap starts the tail.
 */
@Injectable()
class OpdRealtimeRegistrar implements OnModuleInit {
  constructor(private readonly gateway: RealtimeGateway) {}

  onModuleInit(): void {
    for (const s of OPD_TOPIC_SPACES) this.gateway.registerTopicSpace(s);
    this.gateway.registerRouter(opdTopicRouter);
  }
}

/**
 * PLAN 15 T7 / DD11-F2 — **OPD CLAIMS THE `V` PREFIX with billing's encounter resolver.**
 *
 * Billing used to reach into `getEncounter` directly, which made `opd_encounters` the ONLY thing an
 * invoice could name. The registry inverts it: OPD hands billing a reader for its own letter, the
 * mini-OT does the same for `D`, and billing knows neither module.
 *
 * `registerEncounterResolver` is keyed, so a second module init — a second jest testing module in
 * one worker — REPLACES rather than double-registers. `registerConsultStartGuard`'s reasoning,
 * pointed the other way.
 */
/**
 * #1213 — the catalogue search's spelling rule asks OPD for the look-alike partners (`opd_lasa_pairs`, `lasaPartner`)
 * of the salts it would correct a misspelt word towards; with no check registered it corrects nothing.
 * Exported so a suite can register it without booting Nest; `onModuleInit` is the production path. Returns the unregister.
 */
export function registerOpdLookAlikeCheck(): () => void {
  return registerLookAlikeCheck(async (db, saltNames) => {
    const pairs = await lasaPairs(db);
    return saltNames.map((name) => lasaPartner(pairs, [name])).filter((p): p is string => p !== null);
  });
}

@Module({
  imports: [RealtimeModule],
  controllers: [OpdMastersController, OpdVisitsController, OpdQueueController, OpdCdsController, OpdAdviceController, OpdVocabularyController, OpdReportsController, OpdPaperController, OpdPhoneConsultController, OpdPaceController],
  providers: [OpdRealtimeRegistrar],
})
export class OpdModule implements OnModuleInit {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  onModuleInit(): void {
    // Decisions 0051/0055 — the prescriber's medicine search asks OPD for a learned nickname. The
    // lookup answers null, and reads nothing, while ALIAS_PIPELINE_ENABLED is off.
    registerNicknameLookup(nicknameLookupFor(this.config));
    // #1213 — the catalogue search corrects a misspelt salt only when this check says it is not a listed look-alike.
    registerOpdLookAlikeCheck();
    // #613 — learned complaint phrases are read only with the alias pipeline on (its switch, `ALIAS_PIPELINE_ENABLED`).
    setLearnedComplaintsOn(this.config.aliases.enabled);
    registerOpdEncounterResolver();
    registerOpdCareContextProvider();
    // RC-1 T3 / D2 — the board flip: billing settles, OPD narrates. The registry is keyed, so a
    // second testing-module init replaces rather than double-registers (the guard's reasoning,
    // pointed the other way).
    registerFeeStatusHook("opd_queue_flip", queueFeeStatusHook);
    // Board "Ophthal" — the glasses prescription is OPD's paper, drawn here and printed by the
    // kernel's relay (the pharmacy module's shape), so the kernel never reads a section record.
    registerOpdGlassesPrinting();
    // Owner ruling 2026-10-06 — a photographed prescription slip closes the visit it is filed on.
    registerPaperConsultHook();
  }
}

/**
 * The slip desk files through the patients module (`POST /patients/:id/documents`), which knows
 * nothing of visits; this hands it the OPD's answer to "and what does that page mean". Exported so
 * a suite can register it without booting Nest, like the resolver below.
 */
export const PAPER_CONSULT_HOOK = "opd.paper";
export function registerPaperConsultHook(): () => void {
  return registerDocumentCapturedHook(PAPER_CONSULT_HOOK, (tx, actor, doc, now) => paperHookForDocument(tx, actor, doc, now));
}

/**
 * Exported so a SUITE can register it without booting Nest. `onModuleInit` is the production path
 * and `opd.e2e` proves that wiring; a unit suite that needs billing to resolve a `V` number should
 * not have to stand up a module graph to get one, and a private copy of the resolver in a fixture
 * would be a second answer to "how does billing find an OPD encounter".
 */
export function registerOpdEncounterResolver(): () => void {
  return registerEncounterResolver(EPISODE_SERIES.visit, async (db, encounterId) => {
    const encounter = await getEncounter(db, encounterId);
    if (!encounter) return null;
    return { patientId: encounter.patientId, intendedPayer: encounter.intendedPayer };
  });
}

/**
 * PLAN 07a T2 — OPD answers "was this reader looking after this patient?" for the PHI access log.
 *
 * Exported for the same reason the encounter resolver above is: a suite should not have to boot a
 * module graph to get a truthful care context, and a private copy in a fixture would be a second
 * answer to a question that must have one.
 */
export function registerOpdCareContextProvider(): () => void {
  return registerCareContextProvider("opd", (db, actor, patientId, now) =>
    careContextFor(db, actor, patientId, now));
}
