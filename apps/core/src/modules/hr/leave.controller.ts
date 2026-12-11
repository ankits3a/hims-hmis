import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { hrLeaveAdjustBody, hrLeaveOpeningBody, hrLeavePreviewBody, hrLeaveRuleBody } from "@hmis/contracts";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { withTx } from "../../kernel/db/client";
import { istDate, isIsoDate } from "./dates";
import { hrHttp } from "./errors";
import { addLeaveRule, allRules } from "./leave";
import {
  adjustLeave, beyondBalance, encashListFor, myLeaveReply, openingBalances, previewLeave, staffLeaveReply, unpaidFor,
} from "./leave-desk";
import { HR_STAFF_MANAGE, HR_STAFF_READ } from "./manifest";
import type {
  Actor, HrBeyondBalanceReply, HrEncashListReply, HrLeaveOpeningReply, HrLeavePreviewReply, HrLeaveRuleView, HrMyLeaveReply, HrStaffLeaveReply,
  HrUnpaidReply,
} from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException({ code: "bad_body", issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return r.data;
}
const asOfQuery = z.object({ asOf: z.string().optional() });
const monthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) });
const idsQuery = z.object({ absenceIds: z.string().max(4000).default("") });

/**
 * HR-2 (#1180) — LEAVE BALANCES. HR's reads need `hr.staff.read` and its acts `hr.staff.manage`, at
 * hospital scope. `/hr/me/leave…` is the signed-in person's own (no permission: everybody has leave), and
 * `/hr/leave/beyond-balance` answers only for absences roster lets the caller decide (`leave-desk.ts`).
 * Every IST date here is "today" or the caller's `asOf`.
 */
@Controller("hr")
export class HrLeaveController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private today(): string { return istDate(new Date()); }

  private asOf(query: unknown): string {
    const { asOf } = parse(asOfQuery, query);
    if (asOf === undefined) return this.today();
    if (!isIsoDate(asOf)) throw new BadRequestException({ code: "bad_query" });
    return asOf;
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get("staff/:id/leave")
  async staffLeave(@Param("id") id: string, @Query() query: unknown): Promise<HrStaffLeaveReply> {
    return staffLeaveReply(this.db, id, this.asOf(query)).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("staff/:id/leave/adjust")
  async adjust(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrStaffLeaveReply> {
    const b = parse(hrLeaveAdjustBody, body);
    const today = this.today();
    await withTx(this.db, (tx) => adjustLeave(tx, actor, id, b, today)).catch(hrHttp);
    return staffLeaveReply(this.db, id, today).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get("leave/rules")
  async rules(): Promise<{ rules: HrLeaveRuleView[] }> {
    return { rules: await allRules(this.db) };
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("leave/rules")
  async addRule(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ rules: HrLeaveRuleView[] }> {
    const b = parse(hrLeaveRuleBody, body);
    if (!isIsoDate(b.effectiveFrom)) throw new BadRequestException({ code: "bad_dates" });
    await withTx(this.db, (tx) => addLeaveRule(tx, actor, b)).catch(hrHttp);
    return { rules: await allRules(this.db) };
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("leave/opening-balances")
  @HttpCode(200)
  async opening(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrLeaveOpeningReply> {
    const b = parse(hrLeaveOpeningBody, body);
    const today = this.today();
    return withTx(this.db, (tx) => openingBalances(tx, actor, b, today)).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get("leave/encash-list")
  async encash(@Query() query: unknown): Promise<HrEncashListReply> {
    const { year } = parse(yearQuery, query);
    return encashListFor(this.db, year);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get("leave/unpaid")
  async unpaid(@Query() query: unknown): Promise<HrUnpaidReply> {
    const { month } = parse(monthQuery, query);
    return unpaidFor(this.db, month);
  }

  @Get("leave/beyond-balance")
  async beyond(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<HrBeyondBalanceReply> {
    const { absenceIds } = parse(idsQuery, query);
    const ids = absenceIds.split(",").map((s) => s.trim()).filter((s) => s !== "").slice(0, 100);
    return beyondBalance(this.db, actor, ids);
  }

  @Get("me/leave")
  async mine(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<HrMyLeaveReply> {
    return myLeaveReply(this.db, actor, this.asOf(query));
  }

  @Post("me/leave/preview")
  @HttpCode(200)
  async preview(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrLeavePreviewReply> {
    const b = parse(hrLeavePreviewBody, body);
    if (!isIsoDate(b.from) || !isIsoDate(b.to)) throw new BadRequestException({ code: "bad_dates" });
    return previewLeave(this.db, actor, b).catch(hrHttp);
  }
}
