import { sql } from "drizzle-orm";
import {
  boolean, check, date, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex,
} from "drizzle-orm/pg-core";
import { opdDoctors } from "./opd";
import { patients } from "./patients";

/**
 * ═══ MEDICAL CAMPS v1 (#1156, decision 0107, spec docs/specs/1156-medical-camps.md) ═══
 *
 * A free village camp: who ran it, who came, what was found, what the doctor said and gave. The pass
 * a patient leaves with is OPD's (`opd_visit_passes`), because OPD owns the free visit it grants.
 *
 * Actor columns are plain text, never an FK into `users` (the DD17 precedent in `membership.ts`): an
 * actor may be a system, and a table with no FK pointing at `users` costs the test truncate nothing.
 */

export const CAMP_THEMES = ["general", "diabetes_bp", "eye", "women", "child", "joint", "dental", "other"] as const;
export type CampTheme = (typeof CAMP_THEMES)[number];

export const CAMP_TEAM_ROLES = ["registration", "vitals", "doctor", "pharmacist", "guide", "coordinator"] as const;
export type CampTeamRole = (typeof CAMP_TEAM_ROLES)[number];

/** One camp: a day, a place, a theme, and the terms of the pass it hands out. */
export const camps = pgTable(
  "camps",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    campDate: date("camp_date", { mode: "string" }).notNull(), // the IST calendar day
    place: text("place").notNull(),
    theme: text("theme").notNull(),
    /** Owner 2026-12-07: 15 days. Counted in IST calendar days after the camp day, inclusive. */
    passValidityDays: integer("pass_validity_days").notNull().default(15),
    /** Owner 2026-12-07: not decided; printed on the card, applied at the lab bill by a later issue. */
    testDiscountPercent: integer("test_discount_percent").notNull().default(0),
    /** D5 — the camp's own stock place (a materials store), made when the pharmacist first issues stock to it. */
    stockStoreId: text("stock_store_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("camps_date_idx").on(t.campDate),
    check("camps_terms_ck", sql`${t.passValidityDays} between 1 and 90 and ${t.testDiscountPercent} between 0 and 100`),
  ],
);

/** The staff who work a camp, by role. A person may hold more than one role at one camp. */
export const campTeam = pgTable(
  "camp_team",
  {
    id: text("id").primaryKey(),
    campId: text("camp_id").notNull().references(() => camps.id),
    userId: text("user_id").notNull(),
    role: text("role").notNull(),
  },
  (t) => [uniqueIndex("camp_team_member_ux").on(t.campId, t.userId, t.role)],
);

/** The OPD doctors who consult at a camp: the patient's hospital slot is booked with one of them. */
export const campDoctors = pgTable(
  "camp_doctors",
  {
    id: text("id").primaryKey(),
    campId: text("camp_id").notNull().references(() => camps.id),
    doctorId: text("doctor_id").notNull().references(() => opdDoctors.id),
  },
  (t) => [uniqueIndex("camp_doctors_ux").on(t.campId, t.doctorId)],
);

/**
 * One patient at one camp. CONSENT IS PER REGISTRATION (D3): which channels the patient agreed to,
 * and who asked and when. Both channels off is a registration with no consent: `consent_at` and
 * `consent_by` are null, and no camp message may be sent to it. The kernel's STOP
 * (`patient_message_preferences`) silences everything on top of this.
 */
export const campRegistrations = pgTable(
  "camp_registrations",
  {
    id: text("id").primaryKey(),
    campId: text("camp_id").notNull().references(() => camps.id),
    patientId: text("patient_id").notNull().references(() => patients.id),
    village: text("village"),
    consentWhatsapp: boolean("consent_whatsapp").notNull().default(false),
    consentSms: boolean("consent_sms").notNull().default(false),
    consentAt: timestamp("consent_at", { withTimezone: true }),
    consentBy: text("consent_by"),
    /**
     * D3 — the patient said STOP (a WhatsApp reply, or to a caller): no camp message is queued again for this
     * registration. `messages_stopped_via` is 'whatsapp_reply' or 'call'.
     */
    messagesStoppedAt: timestamp("messages_stopped_at", { withTimezone: true }),
    messagesStoppedVia: text("messages_stopped_via"),
    registeredBy: text("registered_by").notNull(),
    registeredAt: timestamp("registered_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("camp_registrations_camp_patient_ux").on(t.campId, t.patientId),
    index("camp_registrations_patient_idx").on(t.patientId),
    check("camp_registrations_consent_ck", sql`(${t.consentWhatsapp} or ${t.consentSms}) = (${t.consentAt} is not null and ${t.consentBy} is not null)`),
  ],
);

/**
 * The screening (D4). One row per registration; a correction replaces it and says who and when.
 * `flags` and `high_risk` are what `modules/camps/screening.ts` computed from these numbers at that
 * moment, stored so the call list and the card read the same verdict the staff saw.
 */
export const campScreenings = pgTable(
  "camp_screenings",
  {
    id: text("id").primaryKey(),
    registrationId: text("registration_id").notNull().references(() => campRegistrations.id),
    bpSystolic: integer("bp_systolic"),
    bpDiastolic: integer("bp_diastolic"),
    sugarMgdl: integer("sugar_mgdl"), // random blood sugar
    hbGdl: doublePrecision("hb_gdl"),
    spo2: integer("spo2"),
    heightCm: doublePrecision("height_cm"),
    weightKg: doublePrecision("weight_kg"),
    bmi: doublePrecision("bmi"),
    visionLeft: text("vision_left"), // Snellen, as written: "6/12"
    visionRight: text("vision_right"),
    flags: jsonb("flags").notNull(), // string[]
    highRisk: boolean("high_risk").notNull(),
    recordedBy: text("recorded_by").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("camp_screenings_registration_ux").on(t.registrationId),
    index("camp_screenings_high_risk_idx").on(t.highRisk, t.recordedAt),
  ],
);

/**
 * The camp doctor's note: findings, advice, and the medicines given (D5's prescription half). The
 * medicines are lines as the doctor wrote them; issuing them from camp stock is the second PR.
 */
export const campConsults = pgTable(
  "camp_consults",
  {
    id: text("id").primaryKey(),
    registrationId: text("registration_id").notNull().references(() => campRegistrations.id),
    doctorId: text("doctor_id").notNull().references(() => opdDoctors.id),
    findings: text("findings"),
    advice: text("advice"),
    medicines: jsonb("medicines").notNull(), // { name, dose, frequency, days, qty }[]
    recordedBy: text("recorded_by").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("camp_consults_registration_ux").on(t.registrationId)],
);

/**
 * D5 — one medicine given at the camp: which batch, how many, and the pharmacist who gave it. The stock itself
 * moves in the materials ledger (a `consume` out of the camp's store, `ref_type = 'camp_dispense'`); this row is
 * the camp's own record for the card, the report and the reconciliation.
 */
export const campDispenses = pgTable(
  "camp_dispenses",
  {
    id: text("id").primaryKey(),
    campId: text("camp_id").notNull().references(() => camps.id),
    registrationId: text("registration_id").notNull().references(() => campRegistrations.id),
    itemId: text("item_id").notNull(),
    itemName: text("item_name").notNull(),
    batchId: text("batch_id").notNull(),
    batchNo: text("batch_no").notNull(),
    qty: integer("qty").notNull(),
    /** Per base unit, copied from the batch at the moment it was given (the report's medicine cost). */
    unitCostPaise: integer("unit_cost_paise").notNull(),
    dispensedBy: text("dispensed_by").notNull(),
    dispensedAt: timestamp("dispensed_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("camp_dispenses_camp_idx").on(t.campId),
    index("camp_dispenses_registration_idx").on(t.registrationId),
    check("camp_dispenses_qty_ck", sql`${t.qty} > 0 and ${t.unitCostPaise} >= 0`),
  ],
);

/**
 * D9 — one follow-up call and what came of it. Append-only: the call list reads the latest row per
 * registration. `next_call_at` is when the patient should be tried again (no answer: four hours; "call later":
 * the time they asked for); a reached outcome closes the patient's current reasons.
 */
export const CAMP_CALL_OUTCOMES = ["coming", "rebooked", "not_coming", "no_answer", "call_later", "wrong_number", "stop_messages"] as const;
export type CampCallOutcome = (typeof CAMP_CALL_OUTCOMES)[number];

export const campCalls = pgTable(
  "camp_calls",
  {
    id: text("id").primaryKey(),
    campId: text("camp_id").notNull().references(() => camps.id),
    registrationId: text("registration_id").notNull().references(() => campRegistrations.id),
    reason: text("reason").notNull(), // the list's reason at the time of the call
    outcome: text("outcome").notNull(),
    note: text("note"),
    nextCallAt: timestamp("next_call_at", { withTimezone: true }),
    calledBy: text("called_by").notNull(),
    calledAt: timestamp("called_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("camp_calls_registration_idx").on(t.registrationId, t.calledAt)],
);

/** D10 — what a camp cost beyond its medicines (tent, transport, food, printing), entered by hand. */
export const campCosts = pgTable(
  "camp_costs",
  {
    id: text("id").primaryKey(),
    campId: text("camp_id").notNull().references(() => camps.id),
    label: text("label").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    addedBy: text("added_by").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("camp_costs_camp_idx").on(t.campId), check("camp_costs_amount_ck", sql`${t.amountPaise} > 0`)],
);
