import { Body, Controller, Get, Header, Inject, Param, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { DB } from "../../kernel/tokens";
import { PRICE_REASON_CODES } from "../materials";
import { goodsInView, goodsItems, receiveGoods, startStoresCount, storesCounts } from "./goods-in";
import { issueSlip, requestBoard } from "./request-board";
import { parsed, toHttp } from "./stores-http";
import { STORES_TOWER_READ } from "./tower";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

const receiveBody = z.object({
  storeId: id, vendorId: id, purchaseOrderId: id.nullish(),
  challanNo: z.string().trim().min(1).max(64), challanDate: day, invoiceNo: z.string().trim().max(64).nullish(),
  billReadId: id.nullish(),
  lines: z.array(z.object({
    itemId: id, uom: z.string().min(1).max(32), qtyInUom: z.number().int().positive(), unitCostPaise: z.number().int().nonnegative(),
    batchNo: z.string().trim().max(64).nullish(), expiryDate: day.nullish(),
    priceReason: z.object({ code: z.enum(PRICE_REASON_CODES), text: z.string().max(200).nullish() }).nullish(),
    billLineId: id.nullish(),
  })).min(1).max(200),
});

/**
 * #1154 (slice R3) — the Requests list, Receive goods and Counts inside Stores. A controller of its own so the slices
 * of the redesign can land side by side. Each intent asks its own grant (the shelf routes' posture); the request
 * board carries the tower's guard, the delivery the storekeeper's capture grant, the start of a count the head's.
 * `request-board` and `tickets/:indentId/slip` are paths no `StoresController` route can swallow.
 */
@Controller("stores")
export class StoresGoodsInController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Requests: every open request and the ones delivered today, each with its board lane, minutes and holder. */
  @Get("request-board")
  @RequirePermission(STORES_TOWER_READ, "hospital")
  @Header("Cache-Control", "no-store")
  async board(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await requestBoard(this.db, actor, new Date()); } catch (e) { toHttp(e); }
  }

  /** "Print issue slip": the issued request's slip, for whoever may read the request (null before it is issued). */
  @Get("tickets/:indentId/slip")
  @Header("Cache-Control", "no-store")
  async slip(@CurrentActor() actor: Actor, @Param("indentId") indentId: string): Promise<unknown> {
    try { return await issueSlip(this.db, actor, parsed(id, indentId)); } catch (e) { toHttp(e); }
  }

  /** Receive goods: places, suppliers, open orders into Stores places, the week's deliveries. */
  @Get("goods-in")
  @Header("Cache-Control", "no-store")
  async goodsIn(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await goodsInView(this.db, actor, new Date()); } catch (e) { toHttp(e); }
  }

  /** The delivery form's item search: Stores items only. Declared before nothing it could shadow. */
  @Get("goods-in/items")
  async goodsInItems(@CurrentActor() actor: Actor, @Query("q") q?: string): Promise<unknown> {
    try { return { items: await goodsItems(this.db, actor, parsed(z.string().max(80), q ?? "")) }; } catch (e) { toHttp(e); }
  }

  /** "Receive into Central store": the counted delivery, captured into a Stores place; the second person posts it. */
  @Post("goods-in")
  @RequirePermission("materials.grn.capture", "hospital")
  async receive(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<unknown> {
    const input = parsed(receiveBody, body);
    try { return await receiveGoods(this.db, actor, input, new Date()); } catch (e) { toHttp(e); }
  }

  /** Counts: the Stores places, the counts taken there, the reader's own sheets. */
  @Get("counts")
  @Header("Cache-Control", "no-store")
  async counts(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await storesCounts(this.db, actor); } catch (e) { toHttp(e); }
  }

  /** "Start a count" at a Stores place; the sheet, the submission and the review are materials' own routes. */
  @Post("counts")
  @RequirePermission("materials.counts.manage", "hospital")
  async startCount(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<unknown> {
    const input = parsed(z.object({ storeId: id }), body);
    try { return await startStoresCount(this.db, actor, input.storeId, new Date()); } catch (e) { toHttp(e); }
  }
}
