import { Body, Controller, Get, Inject, Param, Post, Query } from "@nestjs/common";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { BILLS_CORRECT, billForCorrection, correctBill } from "./bill-correction";
import { idSchema, parsed, toHttp } from "./pharmacy-http";
import type { BillCorrectionResult, BillForCorrection } from "./bill-correction";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * SPEC #1070 — a posted pharmacy bill's non-money details, corrected without cancelling it (`bill-correction.ts`).
 *
 *   GET  /pharmacy/bills/correction?no=<invoice no>   the bill as the correction sheet shows it, either counter's
 *   POST /pharmacy/bills/:invoiceId/corrections        { reason, prescriber?, collector?, remark?, phone? }
 *
 * The body is handed over as sent: the service refuses a key it does not correct (an amount, a line, the patient,
 * the tender) as `correction_not_allowed`, rather than a validator silently dropping it.
 */
@Controller("pharmacy/bills")
export class PharmacyBillsController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @RequirePermission(BILLS_CORRECT, "hospital")
  @Get("correction")
  async bill(@CurrentActor() actor: Actor, @Query("no") no?: string): Promise<BillForCorrection> {
    try {
      return await billForCorrection(this.db, actor, (no ?? "").slice(0, 60), new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission(BILLS_CORRECT, "hospital")
  @Post(":invoiceId/corrections")
  async correct(@CurrentActor() actor: Actor, @Param("invoiceId") invoiceId: string, @Body() body: unknown): Promise<BillCorrectionResult> {
    try {
      return await correctBill(this.db, actor, parsed(idSchema, invoiceId), body, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }
}
