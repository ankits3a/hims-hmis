import { Body, Controller, Get, Header, Inject, Param, Post } from "@nestjs/common";
import { z } from "zod";
import { storesBulkDeclineBody, storesBulkMatchBody, storesBulkPageBody, storesBulkSaveBody, storesBulkSheetBody } from "@hmis/contracts";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { visionReaderFromConfig } from "../../kernel/inference/vision";
import { CONFIG, DB, DOCUMENT_STORE } from "../../kernel/tokens";
import { STORES_MASTERS } from "./access";
import {
  addBulkPage, addBulkSheet, bulkPageImage, bulkSetup, declineBulkOpening, discardBulkBatch, getBulkBatch, listBulkBatches, matchBulkNames,
  readBulkPages, saveBulkBatch, signBulkOpening, startBulkBatch,
} from "./bulk";
import { parsed, toHttp } from "./stores-http";
import type { BulkDeps } from "./bulk";
import type { AppConfig } from "../../kernel/config";
import type { DocumentStore } from "../../kernel/documents/store";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

const id = z.string().min(1).max(64);

/**
 * #1164 (decision 0106) — `/stores/bulk/*`, "Add items in bulk". Building a batch (start, pages, read, sheet, match,
 * save, discard) is the materials head's (`stores.masters.manage`). Reading a batch, its page images, the list and
 * signing or declining its opening count carry NO route guard: a keeper of the batch's store signs without holding the
 * masters, so who may is a fact of the batch and its store, asked inside (`bulk.ts` `mayRead`, `requireSigner`).
 *
 * The vision provider is chosen ONCE, at boot, from the lab slip's configuration (decision 0106 Q3: the same provider
 * and terms); with no readable key file photo reading is off and `read` answers `vision_off`.
 */
@Controller("stores")
export class StoresBulkController {
  private readonly deps: BulkDeps;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(DOCUMENT_STORE) documents: DocumentStore,
    @Inject(CONFIG) cfg: AppConfig,
  ) {
    this.deps = { store: documents, reader: visionReaderFromConfig(cfg.labSlip), dailyCapInr: cfg.copilotSpend.dailyCapInr };
  }

  @Get("bulk/setup")
  @Header("Cache-Control", "no-store")
  @RequirePermission(STORES_MASTERS, "hospital")
  async setup(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await bulkSetup(this.db, this.deps, actor); } catch (e) { toHttp(e); }
  }

  @Get("bulk")
  @Header("Cache-Control", "no-store")
  async list(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await listBulkBatches(this.db, actor); } catch (e) { toHttp(e); }
  }

  @Post("bulk")
  @RequirePermission(STORES_MASTERS, "hospital")
  async start(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await startBulkBatch(this.db, actor); } catch (e) { toHttp(e); }
  }

  /** The matcher alone, for a line retyped on the screen. */
  @Post("bulk/match")
  @RequirePermission(STORES_MASTERS, "hospital")
  async match(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<unknown> {
    const b = parsed(storesBulkMatchBody, body);
    try { return await matchBulkNames(this.db, actor, b.lines); } catch (e) { toHttp(e); }
  }

  @Get("bulk/:batchId")
  @Header("Cache-Control", "no-store")
  async batch(@CurrentActor() actor: Actor, @Param("batchId") batchId: string): Promise<unknown> {
    try { return await getBulkBatch(this.db, actor, parsed(id, batchId)); } catch (e) { toHttp(e); }
  }

  @Post("bulk/:batchId/pages")
  @RequirePermission(STORES_MASTERS, "hospital")
  async page(@CurrentActor() actor: Actor, @Param("batchId") batchId: string, @Body() body: unknown): Promise<unknown> {
    const b = parsed(storesBulkPageBody, body);
    try {
      return await addBulkPage(this.db, this.deps, actor, parsed(id, batchId), { name: b.name, mimeType: b.mimeType, image: Buffer.from(b.imageBase64, "base64") });
    } catch (e) { toHttp(e); }
  }

  @Get("bulk/:batchId/pages/:sourceId/image")
  @Header("Cache-Control", "no-store")
  async image(@CurrentActor() actor: Actor, @Param("batchId") batchId: string, @Param("sourceId") sourceId: string): Promise<unknown> {
    try {
      const img = await bulkPageImage(this.db, this.deps.store, actor, parsed(id, batchId), parsed(id, sourceId));
      return { mimeType: img.mimeType, imageBase64: img.image.toString("base64") };
    } catch (e) { toHttp(e); }
  }

  @Post("bulk/:batchId/read")
  @RequirePermission(STORES_MASTERS, "hospital")
  async read(@CurrentActor() actor: Actor, @Param("batchId") batchId: string): Promise<unknown> {
    try { return await readBulkPages(this.db, this.deps, actor, parsed(id, batchId)); } catch (e) { toHttp(e); }
  }

  @Post("bulk/:batchId/sheet")
  @RequirePermission(STORES_MASTERS, "hospital")
  async sheet(@CurrentActor() actor: Actor, @Param("batchId") batchId: string, @Body() body: unknown): Promise<unknown> {
    const b = parsed(storesBulkSheetBody, body);
    try { return await addBulkSheet(this.db, actor, parsed(id, batchId), b); } catch (e) { toHttp(e); }
  }

  @Post("bulk/:batchId/save")
  @RequirePermission(STORES_MASTERS, "hospital")
  async save(@CurrentActor() actor: Actor, @Param("batchId") batchId: string, @Body() body: unknown): Promise<unknown> {
    const b = parsed(storesBulkSaveBody, body);
    try { return await saveBulkBatch(this.db, actor, parsed(id, batchId), b); } catch (e) { toHttp(e); }
  }

  @Post("bulk/:batchId/discard")
  @RequirePermission(STORES_MASTERS, "hospital")
  async discard(@CurrentActor() actor: Actor, @Param("batchId") batchId: string): Promise<unknown> {
    try { return await discardBulkBatch(this.db, actor, parsed(id, batchId)); } catch (e) { toHttp(e); }
  }

  /** The second person: a keeper of the store or the materials head, never the uploader or confirmer (asked inside). */
  @Post("bulk/:batchId/sign")
  async sign(@CurrentActor() actor: Actor, @Param("batchId") batchId: string): Promise<unknown> {
    try { return await signBulkOpening(this.db, actor, parsed(id, batchId)); } catch (e) { toHttp(e); }
  }

  @Post("bulk/:batchId/decline")
  async decline(@CurrentActor() actor: Actor, @Param("batchId") batchId: string, @Body() body: unknown): Promise<unknown> {
    const b = parsed(storesBulkDeclineBody, body);
    try { return await declineBulkOpening(this.db, actor, parsed(id, batchId), b.reason); } catch (e) { toHttp(e); }
  }
}
