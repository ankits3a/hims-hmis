import { Body, Controller, Get, Inject, Param, Put } from "@nestjs/common";
import { z } from "zod";
import { DB } from "../../kernel/tokens";
import { CurrentActor } from "../../kernel/auth/decorators";
import { withTx } from "../../kernel/db/client";
import { personalAids, setPersonalAid } from "./aids";
import { parsed, toHttp } from "./radiology-http";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1108 — **WHAT I HAVE HIDDEN FOR MYSELF, OVER HTTP.** Any signed-in person, NO permission — DECIDED: a
 * hide is about one's own screen and changes nothing for anyone else, the way `/attendance/me` and
 * `/me/waiting` are one's own (the AuthGuard still requires a live session; there is no `@Public`).
 *
 *   · `GET /radiology/me/aids` — each personal aid: the department's switch, my hide, whether I see it;
 *   · `PUT /radiology/me/aids/:aid` `{hidden}` — hide it for me, or show it again. The readiness forecast
 *     and anything outside the list are refused (`aids.ts` `setPersonalAid`). A personal "show" never turns
 *     on an aid the department switched off.
 */
const aidBody = z.object({ hidden: z.boolean() }).strict();

@Controller("radiology/me")
export class RadiologyMeController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get("aids")
  async aids(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await personalAids(this.db, actor); } catch (e) { toHttp(e); }
  }

  @Put("aids/:aid")
  async setAid(@CurrentActor() actor: Actor, @Param("aid") aid: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(aidBody, body);
    try {
      return await withTx(this.db, (tx) => setPersonalAid(tx, actor, { aid, hidden: input.hidden }));
    } catch (e) { toHttp(e); }
  }
}
