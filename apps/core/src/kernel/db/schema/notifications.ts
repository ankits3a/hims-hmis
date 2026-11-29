import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { patients } from "./patients";
import { users } from "./auth";

// The notification OUTBOX (Plan 10, D2/D4/D5). Every would-be message becomes a row here FIRST
// and no human flow ever blocks on it (Global Constraint 1): modules and consumers only INSERT;
// sending happens on the worker's clock, in the pump.
//
// WHAT THIS TABLE DELIBERATELY DOES NOT STORE (D4): phone, language, deceased state and merge
// state are contact TRUTH, resolved by the pump at SEND time, never snapshotted at enqueue. A
// number corrected at the desk after enqueue is the one that gets used; a phone added while a
// message waits un-strands the patient; a patient marked deceased after enqueue is still
// suppressed. So this table stores WHO (patient_id or user_id), WHICH template + params, WHEN
// the message dies (expires_at), and the claim/ladder state. Nothing else.
//
// THE CLAIM PRECEDES THE ADAPTER CALL (D2) — deliberately the OPPOSITE of the dispatcher's
// placement in schema/worker.ts. A WhatsApp message cannot be un-sent, so this surface's
// nightmare is sending TWICE, not losing a row; the dispatcher's is the mirror image and both
// reasonings stay written down. `status` + `next_attempt_at` is what the pump's
// `FOR UPDATE SKIP LOCKED` claim reads, hence the composite index below.
//
// AUDIENCE / RECIPIENT COHERENCE IS APP-ENFORCED, NOT A CHECK CONSTRAINT. An
// `audience='patient'` row is expected to carry `patient_id` and no `user_id`, and a
// `staff`/`owner` row the reverse — but that invariant lives in `enqueueNotification`, which is
// the only writer, and in the pump that reads it. No CHECK constraint beyond the NOT NULLs
// states it: a CHECK here would have to be re-migrated the first time an audience is added, and
// the enqueue API is a narrower gate than the table.
export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(), // ULID via newId() — entity ids share the event-id grammar
    audience: text("audience").notNull(), // 'patient' | 'staff' | 'owner' (D8; app-enforced against the columns below)
    patientId: text("patient_id").references(() => patients.id), // nullable: set iff audience='patient'
    userId: text("user_id").references(() => users.id), // nullable: set iff audience is 'staff' | 'owner'
    templateKey: text("template_key").notNull(), // key into the code registry (D8); rendering happens at send
    params: jsonb("params").$type<Record<string, unknown>>().notNull(), // ONLY event-payload fields (D8/N10) — no name lookups
    dedupeKey: text("dedupe_key").notNull(), // UNIQUE below — at-least-once redelivery inserts nothing (GC15)
    sourceEventId: text("source_event_id"), // nullable: producers that are not dispatcher consumers have none
    refType: text("ref_type"), // nullable; with ref_id, the expire-by-ref handle (D13) and E-22's future seam
    refId: text("ref_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(), // the EVENT's time, never the wall clock (D5/D13)
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(), // computed at enqueue by the template (D5)
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }), // nullable: null = due immediately (reminders set it)
    status: text("status").notNull().default("queued"), // 'queued'|'sending'|'sent'|'suppressed'|'expired'|'undeliverable'
    rung: integer("rung").notNull().default(0), // ladder position (D6): 0 = first channel; audience decides the ladder
    attempts: integer("attempts").notNull().default(0), // attempts AT THE CURRENT RUNG; quiet-hours deferral counts none (D4)
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }), // nullable; the claim predicate's other half
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // PHASE O T4: the fourth of the four places the channel union is written down, and the one
    // that cannot import it — a SQL column has no TypeScript. The other three now read
    // `NOTIFY_CHANNELS` in `notify/adapters.ts`; this comment is updated in the same commit.
    sentChannel: text("sent_channel"), // 'whatsapp' | 'sms' | 'web_push' — which adapter accepted it (D11)
    sentTemplateVersion: integer("sent_template_version"), // the template version that actually rendered (D8)
    /**
     * Spec #1070 — THE ONE EXCEPTION TO D4: a number given FOR THIS MESSAGE. A pharmacy bill whose phone was corrected
     * is sent once to the number the patient gave at the counter, without touching the patient's record (which is
     * the registration desk's). Null on every other row, and then the pump reads contact truth exactly as D4 says.
     * Patient audience only; a deceased, merged-away or STOPped patient is still suppressed before it is read.
     */
    toPhone: text("to_phone"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("notifications_dedupe_key_ux").on(t.dedupeKey),
    index("notifications_status_next_attempt_idx").on(t.status, t.nextAttemptAt),
    index("notifications_ref_idx").on(t.refType, t.refId),
    // THE PRUNE INDEX (Plan 11a D7, riding migration 0016). This outbox gains a row per would-be
    // message and, until 11a, never lost one — ~10^6 rows/year at target volume plus a params
    // jsonb. `retentionSweep` deletes TERMINAL rows older than NOTIFY_RETAIN_DAYS in bounded
    // batches, and `(status, updated_at)` is that predicate's index. It is deliberately NOT the
    // claim index above: the claim reads `next_attempt_at`, the prune reads `updated_at`, and one
    // index cannot serve both leading-column orders.
    index("notifications_status_updated_at_idx").on(t.status, t.updatedAt),
  ],
);

/**
 * ═══ PHARMACY P6 (patient messages) — WHAT A PATIENT SAID ABOUT BEING MESSAGED ═══
 *
 * One row per patient, written only by `recordMessagePreference` (`notify/preferences.ts`) and read
 * by the pump AT SEND TIME (D4: contact truth is never snapshotted) and by `enqueueNotification`.
 * No row is the default: transactional messages go to the number on record, nothing that needs an
 * opt-in goes at all.
 *
 *   opted_out_at     "stop all messages" (DPDP Act 2023 s.6(4): consent withdrawn as easily as it
 *                    was given). Every patient-audience message is SUPPRESSED at send while it is set —
 *                    a bill, a report notice, a reminder alike.
 *   refill_reminders the one PURPOSE that needs an opt-IN (TRAI TCCCPR 2018 "service explicit"; DPDP
 *                    s.6 consent per specified purpose). Who asked, when, and at which desk are kept
 *                    beside it — the consent record the Act asks a Data Fiduciary to be able to show.
 *   channel          the rung the patient asked for first (`sms` | `whatsapp`); null = the template's own.
 *   language         the language they asked to be messaged in; null = `patients.language` (§6).
 *
 * The history of every change is the `message_preference.recorded` event; this row is the current state.
 */
export const patientMessagePreferences = pgTable(
  "patient_message_preferences",
  {
    patientId: text("patient_id").primaryKey().references(() => patients.id),
    channel: text("channel"),
    language: text("language"),
    refillReminders: boolean("refill_reminders").notNull().default(false),
    remindersConsentAt: timestamp("reminders_consent_at", { withTimezone: true }),
    remindersConsentBy: text("reminders_consent_by").references(() => users.id),
    remindersConsentVia: text("reminders_consent_via"),
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
    optedOutBy: text("opted_out_by").references(() => users.id),
    optedOutVia: text("opted_out_via"),
    updatedBy: text("updated_by").notNull().references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check("patient_message_preferences_channel_ck", sql`${t.channel} is null or ${t.channel} in ('sms', 'whatsapp')`),
    check("patient_message_preferences_language_ck", sql`${t.language} is null or ${t.language} in ('hi', 'en')`),
    // A reminder opt-in carries its record, always: who, when, where.
    check(
      "patient_message_preferences_consent_ck",
      sql`not ${t.refillReminders} or (${t.remindersConsentAt} is not null and ${t.remindersConsentBy} is not null and ${t.remindersConsentVia} is not null)`,
    ),
    check("patient_message_preferences_optout_ck", sql`${t.optedOutAt} is null or (${t.optedOutBy} is not null and ${t.optedOutVia} is not null)`),
    index("patient_message_preferences_reminders_idx").on(t.refillReminders),
  ],
);

/**
 * ═══ PHARMACY P6 (patient messages) — THE PROVIDER'S NAME FOR EACH TEMPLATE ═══
 *
 * TRAI's DLT regime refuses any commercial SMS whose text is not a template registered under the
 * hospital's entity, and the gateway must be told WHICH registration (the DLT content-template id).
 * WhatsApp Business sends a business-initiated message only as a template Meta has approved, by name.
 * Both are issued to the hospital by an outside portal after the owner contracts a provider, so they
 * are DATA recorded on a screen, keyed by our template key — never a code constant and never an env
 * key. The live SMS adapter REFUSES a template with no DLT id here (`notify/providers.ts`).
 */
export const notifyTemplateRegistrations = pgTable("notify_template_registrations", {
  templateKey: text("template_key").primaryKey(),
  dltTemplateId: text("dlt_template_id"),
  whatsappTemplateName: text("whatsapp_template_name"),
  updatedBy: text("updated_by").notNull().references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});
