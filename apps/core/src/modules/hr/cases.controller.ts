import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, Inject, Param, Post, Query } from "@nestjs/common";
import { hrCaseListQuery, hrCaseOpenBody, hrCaseStepBody } from "@hmis/contracts";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { hasPermission } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import { addCaseStep, caseAfterAct, caseKindOf, casePeople, kindPermission, listCases, openCase, readCase, tellOfNewCase } from "./cases";
import { istDate } from "./dates";
import { hrHttp } from "./errors";
import { HR_DISCIPLINE_MANAGE, HR_GRIEVANCE_MANAGE, HR_POSH_MANAGE } from "./manifest";
import type { Actor, HrCaseKind, HrCaseListReply, HrCasePeopleReply, HrCaseView } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException({ code: "bad_body", issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return r.data;
}

/**
 * HR-6 (#1184) — `/hr/cases…`. The route guard admits a holder of ANY of the three case permissions (that
 * is all it can know before the kind is read); every handler then asks the ONE permission of the kind it
 * touches — the query's or body's kind, or the stored case's — and refuses 403 before reading or writing
 * anything else. So the HR head (grievance, discipline) is refused every POSH route, as D1 requires.
 */
const ANY_CASE = { alsoAdmits: [HR_POSH_MANAGE, HR_DISCIPLINE_MANAGE] } as const;

@Controller("hr/cases")
export class HrCasesController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async mustHold(actor: Actor, kind: HrCaseKind): Promise<void> {
    const permission = kindPermission(kind);
    if (actor.type !== "user" || !(await hasPermission(this.db, actor.id, permission, "hospital"))) {
      throw new ForbiddenException(`missing permission ${permission}`);
    }
  }

  @RequirePermission(HR_GRIEVANCE_MANAGE, "hospital", ANY_CASE)
  @Get()
  @Header("Cache-Control", "no-store")
  async list(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<HrCaseListReply> {
    const q = parse(hrCaseListQuery, query);
    await this.mustHold(actor, q.kind);
    return listCases(this.db, q, q.asOf ?? istDate(new Date()));
  }

  /** The names to pick from on the New case form: a committee member need not hold `hr.staff.read`. */
  @RequirePermission(HR_GRIEVANCE_MANAGE, "hospital", ANY_CASE)
  @Get("people")
  @Header("Cache-Control", "no-store")
  async people(): Promise<HrCasePeopleReply> {
    return casePeople(this.db);
  }

  @RequirePermission(HR_GRIEVANCE_MANAGE, "hospital", ANY_CASE)
  @Post()
  async open(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrCaseView> {
    const b = parse(hrCaseOpenBody, body);
    await this.mustHold(actor, b.kind);
    const now = new Date();
    const today = istDate(now);
    const id = await withTx(this.db, (tx) => openCase(tx, actor, b, today)).catch(hrHttp);
    await tellOfNewCase(this.db, actor, id, b.kind, now);
    return caseAfterAct(this.db, id, today);
  }

  @RequirePermission(HR_GRIEVANCE_MANAGE, "hospital", ANY_CASE)
  @Get(":id")
  @Header("Cache-Control", "no-store")
  async read(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<HrCaseView> {
    await this.mustHold(actor, await caseKindOf(this.db, id).catch(hrHttp));
    const now = new Date();
    return readCase(this.db, actor, id, istDate(now), now).catch(hrHttp);
  }

  @RequirePermission(HR_GRIEVANCE_MANAGE, "hospital", ANY_CASE)
  @Post(":id/steps")
  async step(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrCaseView> {
    const b = parse(hrCaseStepBody, body);
    await this.mustHold(actor, await caseKindOf(this.db, id).catch(hrHttp));
    const today = istDate(new Date());
    await withTx(this.db, (tx) => addCaseStep(tx, actor, id, b, today)).catch(hrHttp);
    return caseAfterAct(this.db, id, today);
  }
}
