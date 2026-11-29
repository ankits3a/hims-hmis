import { Controller, Get, Inject } from "@nestjs/common";
import { pickupBoardSchema } from "@hmis/contracts";
import { DB } from "../../kernel/tokens";
import { RequirePermission } from "../../kernel/auth/decorators";
import { pickupBoard } from "./display";
import type { PickupBoard } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * SPEC #1068 — `GET /pharmacy/display`, the waiting-area pickup board, behind `pharmacy.display.read`: the OPD and
 * imaging boards' pattern (`opd.display.read`, `radiology.display.read`), held by the kiosk `display` role. Read-only.
 * The answer is parsed through the strict wire on its way out, so a field added to the read is refused, not shown.
 */
@Controller("pharmacy/display")
export class PharmacyDisplayController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  @RequirePermission("pharmacy.display.read", "hospital")
  async board(): Promise<PickupBoard> {
    return pickupBoardSchema.parse(await pickupBoard(this.db, new Date()));
  }
}
