import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from "@nestjs/common";
import { hrTrainingCourseBody, hrTrainingCoursePatch, hrTrainingDueQuery, hrTrainingSessionBody, hrTrainingVoidBody } from "@hmis/contracts";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { withTx } from "../../kernel/db/client";
import { istDate, isIsoDate } from "./dates";
import { hrHttp } from "./errors";
import { HR_STAFF_MANAGE, HR_STAFF_READ } from "./manifest";
import { addCourse, changeCourse, dueList, listCourses, recordSession, staffTraining, voidRecord } from "./training";
import type { Actor, HrStaffTrainingReply, HrTrainingCoursesReply, HrTrainingDueReply, HrTrainingSessionReply } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException({ code: "bad_body", issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return r.data;
}
const asOfQuery = z.object({ asOf: z.string().optional() });

/**
 * HR-3 (#1181) — THE TRAINING REGISTER. Reads need `hr.staff.read`, acts `hr.staff.manage`, both at
 * hospital scope (no new permission). Statuses are computed at the caller's `asOf` (default: today, IST).
 */
@Controller("hr")
export class HrTrainingController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private today(): string { return istDate(new Date()); }

  private asOf(raw: string | undefined): string {
    if (raw === undefined) return this.today();
    if (!isIsoDate(raw)) throw new BadRequestException({ code: "bad_query" });
    return raw;
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get("training/courses")
  async courses(): Promise<HrTrainingCoursesReply> {
    return { courses: await listCourses(this.db) };
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("training/courses")
  async addCourse(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrTrainingCoursesReply> {
    const b = parse(hrTrainingCourseBody, body);
    await withTx(this.db, (tx) => addCourse(tx, actor, b)).catch(hrHttp);
    return { courses: await listCourses(this.db) };
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Patch("training/courses/:key")
  async changeCourse(@CurrentActor() actor: Actor, @Param("key") key: string, @Body() body: unknown): Promise<HrTrainingCoursesReply> {
    const b = parse(hrTrainingCoursePatch, body);
    await withTx(this.db, (tx) => changeCourse(tx, actor, key, b)).catch(hrHttp);
    return { courses: await listCourses(this.db) };
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("training/sessions")
  async session(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrTrainingSessionReply> {
    const b = parse(hrTrainingSessionBody, body);
    const today = this.today();
    return withTx(this.db, (tx) => recordSession(tx, actor, b, today)).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get("training/due")
  async due(@Query() query: unknown): Promise<HrTrainingDueReply> {
    const q = parse(hrTrainingDueQuery, query);
    return dueList(this.db, q, this.asOf(q.asOf));
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("training/records/:id/void")
  @HttpCode(200)
  async void(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrStaffTrainingReply> {
    const { reason } = parse(hrTrainingVoidBody, body);
    const staffId = await withTx(this.db, (tx) => voidRecord(tx, actor, id, reason)).catch(hrHttp);
    return staffTraining(this.db, staffId, this.today()).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get("staff/:id/training")
  async staff(@Param("id") id: string, @Query() query: unknown): Promise<HrStaffTrainingReply> {
    const { asOf } = parse(asOfQuery, query);
    return staffTraining(this.db, id, this.asOf(asOf)).catch(hrHttp);
  }
}
