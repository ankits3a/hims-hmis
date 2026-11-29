import { Body, Controller, Get, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { z } from "zod";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { withTx } from "../../kernel/db/client";
import { DB } from "../../kernel/tokens";
import {
  CYCLE_COUNT_MAX_ITEMS, cycleCountSheet, cycleCountToday, cycleCountTracker, setCycleCountItems, submitCycleCount,
} from "./cycle-count";
import { parsed, toHttp } from "./pharmacy-http";
import type { CycleCountDay, CycleCountResult, CycleCountSheet, CycleCountTracker } from "./cycle-count";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1066 — THE PHARMACY'S DAILY CYCLE COUNT. `/pharmacy/cycle-counts`:
 *   GET  today          the person's items for the IST day (handed out on the first read), never a book figure
 *   GET  :id/sheet      one item's blind sheet: shelf place, batches with expiry, the strip helper's pack
 *   POST :id/submit     the counts in base units → match / recount / miscount / adjustment / check / variance
 *   GET  tracker        the month's tracker (the owner all, the in-charge the team, anybody else their own row)
 *   PUT  settings       items a person a day (0–30, 0 is off), `pharmacy.licences.manage`, audited
 * The counter's acts are gated by the desk's read grant; the functions check the role and the assignment.
 */
const id = z.string().min(1).max(64);

@Controller("pharmacy/cycle-counts")
export class PharmacyCycleCountController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("today")
  async today(@CurrentActor() actor: Actor): Promise<CycleCountDay> {
    try { return await cycleCountToday(this.db, actor, new Date()); } catch (e) { return toHttp(e); }
  }

  @RequirePermission("pharmacy.dispense.read", "hospital", { alsoAdmits: ["pharmacy.reports.read"] })
  @Get("tracker")
  async tracker(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<CycleCountTracker> {
    const q = parsed(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }), query);
    try { return await cycleCountTracker(this.db, actor, { month: q.month ?? null }, new Date()); } catch (e) { return toHttp(e); }
  }

  @RequirePermission("pharmacy.licences.manage", "hospital")
  @Put("settings")
  async settings(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ perDay: number }> {
    const b = parsed(z.object({ perDay: z.number().int().min(0).max(CYCLE_COUNT_MAX_ITEMS) }).strict(), body);
    try { return { perDay: await withTx(this.db, (tx) => setCycleCountItems(tx, actor, b.perDay, new Date())) }; } catch (e) { return toHttp(e); }
  }

  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get(":id/sheet")
  async sheet(@CurrentActor() actor: Actor, @Param("id") countId: string): Promise<CycleCountSheet> {
    try { return await cycleCountSheet(this.db, actor, parsed(id, countId)); } catch (e) { return toHttp(e); }
  }

  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Post(":id/submit")
  async submit(@CurrentActor() actor: Actor, @Param("id") countId: string, @Body() body: unknown): Promise<CycleCountResult> {
    const b = parsed(z.object({ lines: z.array(z.object({ lineId: id, countedQty: z.number().int().min(0) })).min(1).max(500) }).strict(), body);
    try { return await submitCycleCount(this.db, actor, parsed(id, countId), b, new Date()); } catch (e) { return toHttp(e); }
  }
}
