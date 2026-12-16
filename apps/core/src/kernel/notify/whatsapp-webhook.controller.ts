import {
  BadRequestException, Controller, ForbiddenException, Get, Headers, HttpCode, Inject, Post, Query, Req,
  ServiceUnavailableException, UnauthorizedException,
} from "@nestjs/common";
import { CONFIG, DB } from "../tokens";
import { Public } from "../auth/decorators";
import { handleWhatsappInbound, verifyMetaSignature } from "./inbound";
import type { AppConfig } from "../config";
import type { Db } from "../db/client";

/**
 * MEDICAL CAMPS #1156 (spec D3) — the WhatsApp Cloud API webhook. `@Public()` to staff sign-in, because Meta
 * calls it; locked instead by Meta's own proof:
 *   GET  — the subscription handshake: `hub.verify_token` must equal WHATSAPP_WEBHOOK_VERIFY_TOKEN.
 *   POST — every delivery: `X-Hub-Signature-256` over the RAW body with WHATSAPP_APP_SECRET, or 401.
 * Off (503) until both keys are set. The only thing it acts on is a STOP (`inbound.ts`).
 */
@Controller("webhooks")
export class WhatsappWebhookController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) {}

  @Public()
  @Get("whatsapp")
  verify(
    @Query("hub.mode") mode: string | undefined,
    @Query("hub.verify_token") token: string | undefined,
    @Query("hub.challenge") challenge: string | undefined,
  ): string {
    const hook = this.cfg.whatsappWebhook;
    if (hook === null) throw new ServiceUnavailableException();
    if (mode !== "subscribe" || token !== hook.verifyToken || challenge === undefined) throw new ForbiddenException();
    return challenge;
  }

  @Public()
  @Post("whatsapp")
  @HttpCode(200)
  async receive(@Req() req: { rawBody?: unknown }, @Headers("x-hub-signature-256") signature: string | undefined): Promise<{ ok: true }> {
    const hook = this.cfg.whatsappWebhook;
    if (hook === null) throw new ServiceUnavailableException();
    const raw = Buffer.isBuffer(req.rawBody) ? req.rawBody : null;
    if (raw === null || !verifyMetaSignature(raw, signature, hook.appSecret)) throw new UnauthorizedException();
    let json: unknown;
    try { json = JSON.parse(raw.toString("utf8")); } catch { throw new BadRequestException(); }
    await handleWhatsappInbound(this.db, json, new Date());
    return { ok: true };
  }
}
