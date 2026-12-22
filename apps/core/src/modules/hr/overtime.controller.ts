import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Inject, Param, Post, Query, Res } from "@nestjs/common";
import { hrOvertimeAskBody, hrOvertimeDecideBody, hrOvertimeEnterBody, hrOvertimeQuery } from "@hmis/contracts";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { withTx } from "../../kernel/db/client";
import { contentDisposition, toCsv } from "../../kernel/report/csv";
import { ATTENDANCE_ALL_READ } from "../attendance";
import { istDate } from "./dates";
import { hrHttp } from "./errors";
import {
  askOvertime, cancelOvertime, decideOvertime, enterOvertime, myOvertime, overtimeCsvRows, overtimeMonth, overtimePeople, overtimeToDecide, readsOvertimeMonth,
} from "./overtime";
import type { z } from "zod";
import type { Response } from "express";
import type { Actor, HrMyOvertimeReply, HrOvertimeActReply, HrOvertimeMonthReply, HrOvertimePeopleReply, HrOvertimeToDecideReply } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException({ code: "bad_body", issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return r.data;
}

/**
 * HR-9 (#1236) — `/hr/me/overtime…` is the signed-in person's own; `/hr/overtime/to-decide`, `/people`, the
 * entry and the decision answer to whoever decides the person's leave (roster's rule, asked in `overtime.ts`).
 * None of these is a grant, so none carries a permission. The month list and its CSV need `attendance.all.read`
 * AND the role `hr_head` or `hr_payroll`: two approved checks pin those roles' permissions, so the role is asked.
 */
@Controller("hr")
export class HrOvertimeController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private today(): string { return istDate(new Date()); }

  @Get("me/overtime")
  async mine(@CurrentActor() actor: Actor): Promise<HrMyOvertimeReply> {
    return myOvertime(this.db, actor, this.today());
  }

  @Post("me/overtime")
  async ask(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrOvertimeActReply> {
    const b = parse(hrOvertimeAskBody, body);
    return withTx(this.db, (tx) => askOvertime(tx, actor, b, this.today())).catch(hrHttp);
  }

  @Post("me/overtime/:id/cancel")
  @HttpCode(200)
  async cancel(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<HrOvertimeActReply> {
    return withTx(this.db, (tx) => cancelOvertime(tx, actor, id)).catch(hrHttp);
  }

  @Get("overtime/to-decide")
  async toDecide(@CurrentActor() actor: Actor): Promise<HrOvertimeToDecideReply> {
    return overtimeToDecide(this.db, actor, this.today());
  }

  @Get("overtime/people")
  async people(@CurrentActor() actor: Actor): Promise<HrOvertimePeopleReply> {
    return overtimePeople(this.db, actor, this.today());
  }

  @Post("overtime")
  async enter(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrOvertimeActReply> {
    const b = parse(hrOvertimeEnterBody, body);
    return withTx(this.db, (tx) => enterOvertime(tx, actor, b, this.today())).catch(hrHttp);
  }

  @Post("overtime/:id/decide")
  @HttpCode(200)
  async decide(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrOvertimeActReply> {
    const b = parse(hrOvertimeDecideBody, body);
    return withTx(this.db, (tx) => decideOvertime(tx, actor, id, b, this.today())).catch(hrHttp);
  }

  private async monthFor(actor: Actor, query: unknown, format?: "csv"): Promise<HrOvertimeMonthReply> {
    const now = new Date();
    if (!(await readsOvertimeMonth(this.db, actor, now))) throw new ForbiddenException({ code: "overtime_readers_only" });
    const q = parse(hrOvertimeQuery, query);
    return withTx(this.db, (tx) => overtimeMonth(tx, actor, q, istDate(now), format));
  }

  @RequirePermission(ATTENDANCE_ALL_READ, "hospital")
  @Get("overtime")
  @Header("Cache-Control", "no-store")
  async month(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<HrOvertimeMonthReply> {
    return this.monthFor(actor, query);
  }

  @RequirePermission(ATTENDANCE_ALL_READ, "hospital")
  @Get("overtime/csv")
  @Header("Cache-Control", "no-store")
  async csv(@CurrentActor() actor: Actor, @Query() query: unknown, @Res({ passthrough: true }) res: Response): Promise<string> {
    const list = await this.monthFor(actor, query, "csv");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", contentDisposition(`overtime-${list.month}.csv`));
    return toCsv(overtimeCsvRows(list.rows));
  }
}
