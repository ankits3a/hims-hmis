import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from "@nestjs/common";
import {
  HR_CHECKLISTS, hrChangeBody, hrCredentialBody, hrPrivilegeBody, hrPrivilegeWithdrawBody, hrChecklistBody, hrConfirmBody, hrDetailsBody, hrExitNowBody, hrImportBody, hrJoinBody, hrListQuery,
  hrNoticeBody, hrPinBody,
} from "@hmis/contracts";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { withTx } from "../../kernel/db/client";
import { istDate, isIsoDate } from "./dates";
import { hrHttp } from "./errors";
import { addCredential, credentialsReply, grantPrivilege, privilegesReply, verifyCredentialOf, withdrawPrivilege } from "./credentials";
import { exitNow, recordNotice } from "./exit";
import { importStaff } from "./import";
import { HR_STAFF_MANAGE, HR_STAFF_READ } from "./manifest";
import {
  changeDetails, changeJob, confirmStaff, historyOf, joinStaff, jobsForReading, linkPin, listStaff, recordOf, updateChecklistItem,
} from "./staff";
import type {
  Actor, HrChecklist, HrCredentialsReply, HrHistoryItem, HrImportReply, HrPrivilegesReply, HrStaffList, HrStaffRecord,
} from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException({ code: "bad_body", issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return r.data;
}
const asOfQuery = z.object({ asOf: z.string().optional() });

/**
 * HR-0 (#1178) — THE STAFF RECORDS. Reads need `hr.staff.read`, acts `hr.staff.manage`, both at
 * hospital scope. Every act answers the record as it now reads (today, IST), so the screen redraws
 * from one reply. The administrator's "Waiting for a login" is `waiting.controller.ts`.
 */
@Controller("hr/staff")
export class HrStaffController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private today(): string { return istDate(new Date()); }

  private asOf(query: unknown): string {
    const { asOf } = parse(asOfQuery, query);
    if (asOf === undefined) return this.today();
    if (!isIsoDate(asOf)) throw new BadRequestException({ code: "bad_query" });
    return asOf;
  }

  private async record(id: string): Promise<HrStaffRecord> {
    return recordOf(this.db, id, this.today()).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get()
  async list(@Query() query: unknown): Promise<HrStaffList> {
    const q = parse(hrListQuery, query);
    if (q.asOf !== undefined && !isIsoDate(q.asOf)) throw new BadRequestException({ code: "bad_query" });
    return listStaff(this.db, q, this.today());
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post()
  async join(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrStaffRecord> {
    const b = parse(hrJoinBody, body);
    const id = await withTx(this.db, (tx) => joinStaff(tx, actor, b)).catch(hrHttp);
    return this.record(id);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post("import")
  @HttpCode(200)
  async import(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<HrImportReply> {
    const { dryRun } = parse(hrImportBody, body);
    return importStaff(this.db, actor, dryRun);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get(":id")
  async one(@Param("id") id: string, @Query() query: unknown): Promise<HrStaffRecord> {
    return recordOf(this.db, id, this.asOf(query)).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get(":id/history")
  async history(@Param("id") id: string): Promise<{ items: HrHistoryItem[] }> {
    return { items: await historyOf(this.db, id).catch(hrHttp) };
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Patch(":id")
  async details(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrStaffRecord> {
    const b = parse(hrDetailsBody, body);
    await withTx(this.db, (tx) => changeDetails(tx, actor, id, b)).catch(hrHttp);
    return this.record(id);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post(":id/changes")
  async change(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrStaffRecord> {
    const b = parse(hrChangeBody, body);
    await withTx(this.db, (tx) => changeJob(tx, actor, id, b)).catch(hrHttp);
    return this.record(id);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post(":id/confirm")
  @HttpCode(200)
  async confirm(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrStaffRecord> {
    const { confirmedOn } = parse(hrConfirmBody, body);
    await withTx(this.db, (tx) => confirmStaff(tx, actor, id, confirmedOn)).catch(hrHttp);
    return this.record(id);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Put(":id/attendance-pin")
  async pin(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrStaffRecord> {
    const { pin } = parse(hrPinBody, body);
    await withTx(this.db, (tx) => linkPin(tx, actor, id, pin)).catch(hrHttp);
    return this.record(id);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post(":id/notice")
  @HttpCode(200)
  async notice(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrStaffRecord> {
    const b = parse(hrNoticeBody, body);
    await recordNotice(this.db, actor, id, b.lastWorkingDay, b.exitReason, new Date()).catch(hrHttp);
    return this.record(id);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post(":id/exit-now")
  @HttpCode(200)
  async exitNow(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrStaffRecord> {
    const b = parse(hrExitNowBody, body);
    await exitNow(this.db, actor, id, b.lastWorkingDay, b.exitReason === "dismissal" ? "dismissed" : b.exitReason, new Date()).catch(hrHttp);
    return this.record(id);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Patch(":id/checklist/:list/:itemKey")
  async checklist(
    @CurrentActor() actor: Actor, @Param("id") id: string, @Param("list") list: string, @Param("itemKey") itemKey: string, @Body() body: unknown,
  ): Promise<HrStaffRecord> {
    if (!(HR_CHECKLISTS as readonly string[]).includes(list)) throw new BadRequestException({ code: "bad_list" });
    const b = parse(hrChecklistBody, body);
    await withTx(this.db, (tx) => updateChecklistItem(tx, actor, id, list as HrChecklist, itemKey, b.status, b.note)).catch(hrHttp);
    return this.record(id);
  }

  // ─────────────── #1179 HR-1 — credentials (roster's `staff_credentials`, on the login) and privileges ───────────────

  private credentials(id: string, asOf: string): Promise<HrCredentialsReply> {
    return credentialsReply(this.db, id, asOf, async (s) => (await jobsForReading(this.db, [s.id], asOf)).get(s.id)).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get(":id/credentials")
  async credentialList(@Param("id") id: string, @Query() query: unknown): Promise<HrCredentialsReply> {
    return this.credentials(id, this.asOf(query));
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post(":id/credentials")
  async credentialAdd(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrCredentialsReply> {
    const b = parse(hrCredentialBody, body);
    await withTx(this.db, (tx) => addCredential(tx, actor, id, b)).catch(hrHttp);
    return this.credentials(id, this.today());
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post(":id/credentials/:credId/verify")
  @HttpCode(200)
  async credentialVerify(@CurrentActor() actor: Actor, @Param("id") id: string, @Param("credId") credId: string): Promise<HrCredentialsReply> {
    await withTx(this.db, (tx) => verifyCredentialOf(tx, actor, id, credId)).catch(hrHttp);
    return this.credentials(id, this.today());
  }

  @RequirePermission(HR_STAFF_READ, "hospital")
  @Get(":id/privileges")
  async privilegeList(@Param("id") id: string, @Query() query: unknown): Promise<HrPrivilegesReply> {
    return privilegesReply(this.db, id, this.asOf(query)).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post(":id/privileges")
  async privilegeGrant(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<HrPrivilegesReply> {
    const b = parse(hrPrivilegeBody, body);
    const today = this.today();
    await withTx(this.db, (tx) => grantPrivilege(tx, actor, id, b, today)).catch(hrHttp);
    return privilegesReply(this.db, id, today).catch(hrHttp);
  }

  @RequirePermission(HR_STAFF_MANAGE, "hospital")
  @Post(":id/privileges/:pid/withdraw")
  @HttpCode(200)
  async privilegeWithdraw(@CurrentActor() actor: Actor, @Param("id") id: string, @Param("pid") pid: string, @Body() body: unknown): Promise<HrPrivilegesReply> {
    const { reason } = parse(hrPrivilegeWithdrawBody, body);
    const today = this.today();
    await withTx(this.db, (tx) => withdrawPrivilege(tx, actor, id, pid, reason, today)).catch(hrHttp);
    return privilegesReply(this.db, id, today).catch(hrHttp);
  }
}
