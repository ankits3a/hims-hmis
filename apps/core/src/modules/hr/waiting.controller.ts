import { Controller, Get, Inject } from "@nestjs/common";
import { DB } from "../../kernel/tokens";
import { RequirePermission } from "../../kernel/auth/decorators";
import { USERS_MANAGE } from "../../kernel/auth/users-admin.controller";
import { waitingForLogin } from "./login";
import type { HrWaitingForLogin } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * HR-0 (#1178) — ADMIN → USERS, "WAITING FOR A LOGIN". The administrator's own permission
 * (`auth.users.manage`), not HR's: five fields per record and nothing else (`waitingForLogin`).
 * A two-segment static path beside `UsersAdminController`'s `/admin/users`, which has no `GET /:id`.
 */
@Controller("admin/users")
export class WaitingForLoginController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @RequirePermission(USERS_MANAGE, "hospital")
  @Get("waiting-for-login")
  async waiting(): Promise<{ rows: HrWaitingForLogin[] }> {
    return { rows: await waitingForLogin(this.db) };
  }
}
