import { Body, Controller, Get, Header, Inject, Param, Post } from "@nestjs/common";
import { z } from "zod";
import { storesBillPageBody, storesBillReadBody, storesBulkSheetBody } from "@hmis/contracts";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { visionReaderFromConfig } from "../../kernel/inference/vision";
import { CONFIG, DB, DOCUMENT_STORE } from "../../kernel/tokens";
import { addBillPage, addBillSheet, billPageImage, billReadSetup, getBillRead, readBillPages, startBillRead } from "./bill-read";
import { parsed, toHttp } from "./stores-http";
import type { BillReadDeps } from "./bill-read";
import type { AppConfig } from "../../kernel/config";
import type { DocumentStore } from "../../kernel/documents/store";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

const id = z.string().min(1).max(64);
const GRN_CAPTURE = "materials.grn.capture";

/**
 * #1166 (decision 0110) — `/stores/bill-reads/*`, Receive goods' "Fill from the bill". Starting a reading, adding pages
 * or a sheet and reading them carry the Receive goods route's own grant (`materials.grn.capture`); reading one back and
 * its page images carry none at the route and are asked inside (`bill-read.ts` `mayRead`: its maker, or whoever may
 * check and post the receipt), the bulk-add posture. The vision provider is the lab slip's (decision 0106), chosen once.
 */
@Controller("stores")
export class StoresBillReadController {
  private readonly deps: BillReadDeps;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(DOCUMENT_STORE) documents: DocumentStore,
    @Inject(CONFIG) cfg: AppConfig,
  ) {
    this.deps = { store: documents, reader: visionReaderFromConfig(cfg.labSlip), dailyCapInr: cfg.copilotSpend.dailyCapInr };
  }

  @Get("bill-reads/setup")
  @Header("Cache-Control", "no-store")
  @RequirePermission(GRN_CAPTURE, "hospital")
  async setup(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await billReadSetup(this.db, this.deps, actor); } catch (e) { toHttp(e); }
  }

  @Post("bill-reads")
  @RequirePermission(GRN_CAPTURE, "hospital")
  async start(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<unknown> {
    const b = parsed(storesBillReadBody, body);
    try { return await startBillRead(this.db, actor, b); } catch (e) { toHttp(e); }
  }

  @Get("bill-reads/:readId")
  @Header("Cache-Control", "no-store")
  async read(@CurrentActor() actor: Actor, @Param("readId") readId: string): Promise<unknown> {
    try { return await getBillRead(this.db, actor, parsed(id, readId)); } catch (e) { toHttp(e); }
  }

  @Post("bill-reads/:readId/pages")
  @RequirePermission(GRN_CAPTURE, "hospital")
  async page(@CurrentActor() actor: Actor, @Param("readId") readId: string, @Body() body: unknown): Promise<unknown> {
    const b = parsed(storesBillPageBody, body);
    try {
      return await addBillPage(this.db, this.deps, actor, parsed(id, readId), { name: b.name, mimeType: b.mimeType, image: Buffer.from(b.imageBase64, "base64") });
    } catch (e) { toHttp(e); }
  }

  @Get("bill-reads/:readId/pages/:sourceId/image")
  @Header("Cache-Control", "no-store")
  async image(@CurrentActor() actor: Actor, @Param("readId") readId: string, @Param("sourceId") sourceId: string): Promise<unknown> {
    try {
      const img = await billPageImage(this.db, this.deps.store, actor, parsed(id, readId), parsed(id, sourceId));
      return { mimeType: img.mimeType, imageBase64: img.image.toString("base64") };
    } catch (e) { toHttp(e); }
  }

  @Post("bill-reads/:readId/read")
  @RequirePermission(GRN_CAPTURE, "hospital")
  async readPages(@CurrentActor() actor: Actor, @Param("readId") readId: string): Promise<unknown> {
    try { return await readBillPages(this.db, this.deps, actor, parsed(id, readId)); } catch (e) { toHttp(e); }
  }

  @Post("bill-reads/:readId/sheet")
  @RequirePermission(GRN_CAPTURE, "hospital")
  async sheet(@CurrentActor() actor: Actor, @Param("readId") readId: string, @Body() body: unknown): Promise<unknown> {
    const b = parsed(storesBulkSheetBody, body);
    try { return await addBillSheet(this.db, actor, parsed(id, readId), b); } catch (e) { toHttp(e); }
  }
}
