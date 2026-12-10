import { Controller, Get, Header, Inject, Param, Query } from "@nestjs/common";
import { DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { toHttp } from "./stores-http";
import { STOCK_READ, stockItem, stockList } from "./stock";
import { storesToday } from "./today";
import { STORES_TOWER_READ } from "./tower";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1154 (spec items 3 and 4, slice R2) — `/stores/today` and `/stores/stock`: the store manager's and the storekeeper's
 * work list, and every Stores item with where it is. Reads only; each acts through the routes that already exist
 * (pick, approve, par, ask to buy). Its paths overlap no other Stores controller's.
 */
@Controller("stores")
export class StoresTodayController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** One work list: requests to approve, to pick, on the way, stuck; running low; goods arriving; counts due; bills on hold. */
  @Get("today")
  @RequirePermission(STORES_TOWER_READ, "hospital")
  @Header("Cache-Control", "no-store")
  async today(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await storesToday(this.db, actor, new Date()); } catch (e) { toHttp(e); }
  }

  /** Every Stores item: in the store (`?store=`, the central store by default), at the departments, on the way. */
  @Get("stock")
  @RequirePermission(STOCK_READ, "hospital")
  @Header("Cache-Control", "no-store")
  async stock(@CurrentActor() actor: Actor, @Query("store") store?: string): Promise<unknown> {
    try { return await stockList(this.db, actor, store === undefined || store === "" ? {} : { storeId: store }, new Date()); } catch (e) { toHttp(e); }
  }

  /** One item's drawer: where it is, what is on its way, the last moves (who gave, who got), the use per day. */
  @Get("stock/:itemId")
  @RequirePermission(STOCK_READ, "hospital")
  @Header("Cache-Control", "no-store")
  async stockItem(@CurrentActor() actor: Actor, @Param("itemId") itemId: string, @Query("store") store?: string): Promise<unknown> {
    try { return await stockItem(this.db, actor, itemId, store === undefined || store === "" ? {} : { storeId: store }, new Date()); } catch (e) { toHttp(e); }
  }
}
