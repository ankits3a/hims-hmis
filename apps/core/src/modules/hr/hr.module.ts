import { Inject, Logger, Module } from "@nestjs/common";
import type { OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { registerUserCreateHook } from "../../kernel/auth/user-create-hooks";
import { DB } from "../../kernel/tokens";
import { HrCasesController } from "./cases.controller";
import { HrStaffController } from "./hr.controller";
import { seedLeaveRules } from "./leave";
import { HrLeaveController } from "./leave.controller";
import { HrLettersController } from "./letters.controller";
import { HrMeController } from "./me.controller";
import { HrOccHealthController } from "./occhealth.controller";
import { HrOvertimeController } from "./overtime.controller";
import { hrUserCreateHook } from "./login";
import { seedTrainingCourses } from "./training";
import { HrTrainingController } from "./training.controller";
import { WaitingForLoginController } from "./waiting.controller";
import type { Db } from "../../kernel/db/client";

/**
 * HR-0 (#1178). Controllers only — AuthGuard/PermissionGuard are the global APP_GUARDs. On start it
 * registers the login hook, so `POST /admin/users` with `hrStaffId` makes a login FOR a staff record
 * without the kernel importing this module, and writes the HR-2 leave rules (#1180) and the HR-3 training courses (#1181). The exit job is the
 * worker's (`closeAccessDue`), as are the two leave jobs and the roster consumer (`leave-jobs.ts`).
 */
@Module({ controllers: [HrStaffController, HrLeaveController, HrTrainingController, HrMeController, HrLettersController, HrCasesController, HrOccHealthController, HrOvertimeController, WaitingForLoginController] })
export class HrModule implements OnModuleInit, OnModuleDestroy {
  private undo: (() => void) | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  async onModuleInit(): Promise<void> {
    this.undo = registerUserCreateHook(hrUserCreateHook);
    // HR-2 (#1180) — the policy's leave rules, written once (idempotent). A failure is logged, never fatal:
    // each leave job seeds again before it works.
    await seedLeaveRules(this.db).catch((e: unknown) => { new Logger("HrModule").warn(`leave rules not seeded: ${String(e)}`); });
    // HR-3 (#1181) — the policy's four training courses, written once (idempotent on the key). Logged, never fatal.
    await seedTrainingCourses(this.db).catch((e: unknown) => { new Logger("HrModule").warn(`training courses not seeded: ${String(e)}`); });
  }

  onModuleDestroy(): void {
    this.undo?.();
    this.undo = null;
  }
}
