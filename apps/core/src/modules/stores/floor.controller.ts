import { Controller, Get, Header, Inject, Param } from "@nestjs/common";
import { z } from "zod";
import { CurrentActor } from "../../kernel/auth/decorators";
import { DB } from "../../kernel/tokens";
import { pickList, porterDoneToday } from "./floor";
import { parsed, toHttp } from "./stores-http";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

const id = z.string().min(1).max(64);

/**
 * #1154 (phase 2, slice R7) — the store floor's reads, in a controller of their own so the phase-2 slices land side by
 * side (`goods-in.controller.ts` precedent). Each read asks its own rule in `floor.ts` (the pick list: a keeper of the
 * supplying store; Done today: the reader's own legs). `tickets/:indentId/pick` and `custody/done-today` are paths no
 * `StoresController` route can swallow (`tickets/:indentId` is one segment; `custody/*` names its own words).
 */
@Controller("stores")
export class StoresFloorController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The pick drawer: per line what the supplying store can issue now, and its batches oldest expiry first. */
  @Get("tickets/:indentId/pick")
  @Header("Cache-Control", "no-store")
  async pick(@CurrentActor() actor: Actor, @Param("indentId") indentId: string): Promise<unknown> {
    try { return await pickList(this.db, actor, parsed(id, indentId), new Date()); } catch (e) { toHttp(e); }
  }

  /** The porter's Done today: what left the reader's hands since midnight IST, and how. */
  @Get("custody/done-today")
  @Header("Cache-Control", "no-store")
  async doneToday(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return { rows: await porterDoneToday(this.db, actor, new Date()) }; } catch (e) { toHttp(e); }
  }
}
