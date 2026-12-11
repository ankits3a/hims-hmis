import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { hrExposureReportBody, hrExposureUpdateBody, hrHealthCheckBody, hrHepbDoseBody, hrTitreBody } from "@hmis/contracts";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { withTx } from "../../kernel/db/client";
import { istDate, isIsoDate } from "./dates";
import { hrHttp } from "./errors";
import { HR_OCCHEALTH_MANAGE } from "./manifest";
import {
  alertExposure, occHealthDue, occHealthRegister, recordCheck, recordDose, recordTitre, reportExposure, updateExposure,
} from "./occhealth";
import type { Actor, HrExposureReportReply, HrOccHealthDue, HrOccHealthRegister } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException({ code: "bad_body", issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return r.data;
}
const asOfQuery = z.object({ asOf: z.string().optional() });

/**
 * HR-7 (#1185) — THE OCCUPATIONAL HEALTH REGISTER. Everything under `/hr/occhealth` needs
 * `hr.occhealth.manage` at hospital scope (the staff health doctor alone). `POST /hr/exposures/report`
 * needs only a signed-in login linked to a staff record; it answers `{ id, reportedAt }` and nothing more,
 * and the Emergency alert is raised after the report commits. Each doctor's write answers the person's
 * register as of today (IST).
 */
@Controller("hr")
export class HrOccHealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private asOf(query: unknown): string {
    const { asOf } = parse(asOfQuery, query);
    if (asOf === undefined) return istDate(new Date());
    if (!isIsoDate(asOf)) throw new BadRequestException({ code: "bad_query" });
    return asOf;
  }

  @RequirePermission(HR_OCCHEALTH_MANAGE, "hospital")
  @Get("occhealth/due")
  async due(@Query() query: unknown): Promise<HrOccHealthDue> {
    return occHealthDue(this.db, this.asOf(query));
  }

  @RequirePermission(HR_OCCHEALTH_MANAGE, "hospital")
  @Get("occhealth/staff/:id")
  async staff(@Param("id") id: string, @Query() query: unknown): Promise<HrOccHealthRegister> {
    return occHealthRegister(this.db, id, this.asOf(query)).catch(hrHttp);
  }

  @RequirePermission(HR_OCCHEALTH_MANAGE, "hospital")
  @Post("occhealth/staff/:id/hepb-doses")
  async dose(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrOccHealthRegister> {
    const b = parse(hrHepbDoseBody, body);
    const today = istDate(new Date());
    await withTx(this.db, (tx) => recordDose(tx, actor, id, b, today)).catch(hrHttp);
    return occHealthRegister(this.db, id, today);
  }

  @RequirePermission(HR_OCCHEALTH_MANAGE, "hospital")
  @Post("occhealth/staff/:id/titres")
  async titre(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrOccHealthRegister> {
    const b = parse(hrTitreBody, body);
    const today = istDate(new Date());
    await withTx(this.db, (tx) => recordTitre(tx, actor, id, b, today)).catch(hrHttp);
    return occHealthRegister(this.db, id, today);
  }

  @RequirePermission(HR_OCCHEALTH_MANAGE, "hospital")
  @Post("occhealth/staff/:id/checks")
  async check(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrOccHealthRegister> {
    const b = parse(hrHealthCheckBody, body);
    const today = istDate(new Date());
    await withTx(this.db, (tx) => recordCheck(tx, actor, id, b, today)).catch(hrHttp);
    return occHealthRegister(this.db, id, today);
  }

  @RequirePermission(HR_OCCHEALTH_MANAGE, "hospital")
  @Post("occhealth/exposures/:id")
  @HttpCode(200)
  async exposure(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrOccHealthRegister> {
    const b = parse(hrExposureUpdateBody, body);
    const now = new Date();
    const staffId = await withTx(this.db, (tx) => updateExposure(tx, actor, id, b, now)).catch(hrHttp);
    return occHealthRegister(this.db, staffId, istDate(now));
  }

  @Post("exposures/report")
  async report(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrExposureReportReply> {
    const b = parse(hrExposureReportBody, body);
    const now = new Date();
    const r = await withTx(this.db, (tx) => reportExposure(tx, actor, b, now)).catch(hrHttp);
    await alertExposure(this.db, actor, r, now);
    return { id: r.id, reportedAt: r.reportedAt };
  }
}
