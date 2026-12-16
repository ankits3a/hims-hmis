import { createHmac, timingSafeEqual } from "node:crypto";
import { inArray } from "drizzle-orm";
import { withTx } from "../db/client";
import { patients } from "../db/schema";
import type { Db, Tx } from "../db/client";

/**
 * ═══ MEDICAL CAMPS #1156 (spec D3) — A PATIENT'S "STOP" ON WHATSAPP ═══
 *
 * Meta's WhatsApp Cloud API posts every message a patient sends to the hospital's number to one webhook
 * (`whatsapp-webhook.controller.ts`). This file reads that body and acts on exactly one thing: a message whose
 * whole text is a stop word, and hands EVERY patient registered on that number to the registered stop hooks — a
 * household shares one phone, and the person who owns the phone said stop.
 *
 * ═══ WHY A HOOK, AND NOT THE KERNEL'S OWN STOP ═══
 *
 * `patient_message_preferences` records a STOP with the person who heard it (`opted_out_by` is a user), and
 * `recordMessagePreference` refuses a system actor: "a consent is a person's record of what a person said". A
 * webhook is not a person at a desk, so it does not write there. What a STOP reply ends is what the module that
 * sent the message says it ends: the camps module ends every camp message (spec D3). Stopping the hospital's
 * other messages stays a desk act.
 *
 * Nothing else in a message is read, stored or logged: the body can carry anything a patient types.
 *
 * The signature check (`verifyMetaSignature`) is the door: the controller refuses an unsigned or wrongly
 * signed body before this file sees it. SMS STOP needs an inbound number from the SMS vendor and is not here.
 */
export const STOP_WORDS: readonly string[] = ["stop", "stop all", "unsubscribe", "band", "band karo", "बंद", "बंद करो", "रोकें"];

export function isStopWord(text: string): boolean {
  return STOP_WORDS.includes(text.trim().toLowerCase().replace(/[.!।]+$/u, "").replace(/\s+/g, " "));
}

type WaBody = {
  entry?: { changes?: { value?: { messages?: { from?: string; type?: string; text?: { body?: string } }[] } }[] }[];
};

/** The 10-digit Indian mobile a WhatsApp id (`919876511111`) belongs to, or null. */
export function mobileOfWaId(waId: string): string | null {
  const d = waId.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) return d.slice(2);
  if (d.length === 10) return d;
  return null;
}

export type StopReplyHook = (tx: Tx, patientIds: string[], now: Date) => Promise<void>;
const STOP_HOOKS = new Map<string, StopReplyHook>();

/** A module whose messages a STOP reply should end registers here (idempotent per key). */
export function registerStopReplyHook(key: string, hook: StopReplyHook): () => void {
  STOP_HOOKS.set(key, hook);
  return () => { if (STOP_HOOKS.get(key) === hook) STOP_HOOKS.delete(key); };
}

export async function handleWhatsappInbound(db: Db, body: unknown, now: Date): Promise<{ stopped: string[] }> {
  const phones = new Set<string>();
  for (const entry of (body as WaBody)?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      for (const m of change?.value?.messages ?? []) {
        if (m?.type !== "text" || typeof m.text?.body !== "string" || typeof m.from !== "string") continue;
        if (!isStopWord(m.text.body)) continue;
        const mobile = mobileOfWaId(m.from);
        if (mobile !== null) phones.add(mobile);
      }
    }
  }
  if (phones.size === 0) return { stopped: [] };
  return withTx(db, async (tx) => {
    const people = (await tx.select({ id: patients.id }).from(patients).where(inArray(patients.phone, [...phones]))).map((p) => p.id).sort();
    if (people.length > 0) for (const hook of STOP_HOOKS.values()) await hook(tx, people, now);
    return { stopped: people };
  });
}

/** `X-Hub-Signature-256: sha256=<hex>` over the RAW body, keyed with the Meta app secret. */
export function verifyMetaSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (appSecret === "" || header === undefined || !header.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", appSecret).update(rawBody).digest("hex"), "utf8");
  const got = Buffer.from(header.slice("sha256=".length), "utf8");
  return got.length === expected.length && timingSafeEqual(got, expected);
}
