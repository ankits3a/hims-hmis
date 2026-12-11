import { BadRequestException, Body, Controller, Get, Header, Inject, Param, Post, Query } from "@nestjs/common";
import { hrLetterIssueBody, hrLetterPrintQuery } from "@hmis/contracts";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { hasPermission } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import { istDate } from "./dates";
import { hrHttp } from "./errors";
import { issueLetter, lettersOf, renderLetter } from "./letters";
import { HR_STAFF_MANAGE, HR_STAFF_READ } from "./manifest";
import type { Actor, HrLetterDocument, HrLetterIssueReply, HrLettersReply } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException({ code: "bad_body", issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return r.data;
}

/**
 * HR-5 (#1183) — HR LETTERS. Issuing and printing need `hr.staff.manage`; the register needs
 * `hr.staff.read`, and carries each letter's snapshot (`fields`, where an appointment letter's pay figure
 * lives) only for a caller who also holds `hr.staff.manage`. No new permission.
 *
 * The print route answers the house shape (`html`, `title`, `page`) for the browser to print, or to save
 * as PDF when `format=pdf`: the core has no PDF engine, and the document is the same either way.
 */
@Controller("hr")
export class HrLettersController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("staff/:id/letters")
  async issue(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrLetterIssueReply> {
    const b = parse(hrLetterIssueBody, body);
    const today = istDate(new Date());
    return withTx(this.db, (tx) => issueLetter(tx, actor, id, b, today)).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get("staff/:id/letters")
  @Header("Cache-Control", "no-store")
  async list(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<HrLettersReply> {
    const manage = actor.type === "user" && (await hasPermission(this.db, actor.id, HR_STAFF_MANAGE, "hospital"));
    return { letters: await lettersOf(this.db, id, manage).catch(hrHttp) };
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Get("letters/:id/print")
  @Header("Cache-Control", "no-store")
  async print(@Param("id") id: string, @Query() query: unknown): Promise<HrLetterDocument> {
    const { format } = parse(hrLetterPrintQuery, query);
    return renderLetter(this.db, id, format).catch(hrHttp);
  }
}
