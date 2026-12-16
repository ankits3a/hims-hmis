import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { hrCorrectionBody, hrCorrectionDeclineBody, hrCorrectionsQuery } from "@hmis/contracts";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { withTx } from "../../kernel/db/client";
import { istDate, isIsoDate } from "./dates";
import { hrHttp } from "./errors";
import { HR_STAFF_MANAGE } from "./manifest";
import { myHealthDue } from "./occhealth";
import {
  applyCorrection, correctionsList, declineCorrection, fileCorrection, meReply, myCorrections, tellHrOfRequest, tellPersonOfDecision,
} from "./my-hr";
import type { Actor, HrCorrectionsReply, HrMeHealthReply, HrMeReply, HrMyCorrection, HrMyCorrectionsReply } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException({ code: "bad_body", issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return r.data;
}
const asOfQuery = z.object({ asOf: z.string().optional() });

/**
 * HR-4 (#1182) — MY HR. `/hr/me…` is the signed-in person's own (no permission: everybody who works
 * here has a record; a login without one reads `{ linked: false }`). `/hr/corrections…` is HR's Requests
 * list and its two acts, under `hr.staff.manage` at hospital scope. Notices go after the act commits.
 */
@Controller("hr")
export class HrMeController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get("me")
  async me(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<HrMeReply> {
    const { asOf } = parse(asOfQuery, query);
    if (asOf !== undefined && !isIsoDate(asOf)) throw new BadRequestException({ code: "bad_query" });
    return meReply(this.db, actor, asOf ?? istDate(new Date())).catch(hrHttp);
  }

  /**
   * #1205 — the caller's own health due dates (dates only), apart from `GET /hr/me` so nothing from the
   * occupational health register reaches that reply (spec #1185 D5). No permission: own record only.
   */
  @Get("me/health")
  async health(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<HrMeHealthReply> {
    const { asOf } = parse(asOfQuery, query);
    if (asOf !== undefined && !isIsoDate(asOf)) throw new BadRequestException({ code: "bad_query" });
    return myHealthDue(this.db, actor, asOf ?? istDate(new Date()));
  }

  @Get("me/corrections")
  async mine(@CurrentActor() actor: Actor): Promise<HrMyCorrectionsReply> {
    return { items: await myCorrections(this.db, actor) };
  }

  @Post("me/corrections")
  async file(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrMyCorrection> {
    const b = parse(hrCorrectionBody, body);
    const row = await withTx(this.db, (tx) => fileCorrection(tx, actor, b)).catch(hrHttp);
    await tellHrOfRequest(this.db, actor, row.id, new Date());
    return row;
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Get("corrections")
  async list(@Query() query: unknown): Promise<HrCorrectionsReply> {
    const { status } = parse(hrCorrectionsQuery, query);
    return { items: await correctionsList(this.db, status) };
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("corrections/:id/apply")
  @HttpCode(200)
  async apply(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<HrCorrectionsReply> {
    const now = new Date();
    const row = await withTx(this.db, (tx) => applyCorrection(tx, actor, id, now)).catch(hrHttp);
    await tellPersonOfDecision(this.db, row, true, now);
    return { items: await correctionsList(this.db, "open") };
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("corrections/:id/decline")
  @HttpCode(200)
  async decline(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrCorrectionsReply> {
    const { note } = parse(hrCorrectionDeclineBody, body);
    const now = new Date();
    const row = await withTx(this.db, (tx) => declineCorrection(tx, actor, id, note, now)).catch(hrHttp);
    await tellPersonOfDecision(this.db, row, false, now);
    return { items: await correctionsList(this.db, "open") };
  }
}
