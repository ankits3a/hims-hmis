import { Module } from "@nestjs/common";
import type { OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { registerUserCreateHook } from "../../kernel/auth/user-create-hooks";
import { HrStaffController } from "./hr.controller";
import { hrUserCreateHook } from "./login";
import { WaitingForLoginController } from "./waiting.controller";

/**
 * HR-0 (#1178). Controllers only — AuthGuard/PermissionGuard are the global APP_GUARDs. On start it
 * registers the login hook, so `POST /admin/users` with `hrStaffId` makes a login FOR a staff record
 * without the kernel importing this module. The exit job is the worker's (`closeAccessDue`).
 */
@Module({ controllers: [HrStaffController, WaitingForLoginController] })
export class HrModule implements OnModuleInit, OnModuleDestroy {
  private undo: (() => void) | null = null;

  onModuleInit(): void {
    this.undo = registerUserCreateHook(hrUserCreateHook);
  }

  onModuleDestroy(): void {
    this.undo?.();
    this.undo = null;
  }
}
