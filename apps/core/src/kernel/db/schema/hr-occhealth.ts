import { sql } from "drizzle-orm";
import { boolean, check, date, index, numeric, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { hrStaff } from "./hr";

/**
 * ═══ HR-7 (#1185, owner 2026-12-10) — THE OCCUPATIONAL HEALTH REGISTER ═══
 *
 * Hepatitis B doses and antibody titres, needle-stick and splash exposures with PEP and their 6-week,
 * 3-month and 6-month follow-ups, and the yearly health check. Read and written only by `modules/hr`,
 * and only under `hr.occhealth.manage` (the staff health doctor) — except an exposure's first row, which
 * the exposed person writes through `POST /hr/exposures/report` (who, when, what kind).
 *
 * No clinical notes anywhere: a health check is a date and an outcome word, an exposure records no test
 * result. Details stay in the person's patient record if they were treated as a patient. Statuses and due
 * dates are computed at read time and never stored. Its own file so the migration renumbers alone.
 * `by` / `reported_by` are login ids.
 */
export const hrHepbDoses = pgTable(
  "hr_hepb_doses",
  {
    id: text("id").primaryKey(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    dose: text("dose").notNull(),
    givenOn: date("given_on", { mode: "string" }).notNull(),
    by: text("by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("hr_hepb_doses_staff_dose_ux").on(t.hrStaffId, t.dose),
    check("hr_hepb_doses_dose_ck", sql`${t.dose} in ('1', '2', '3', 'booster')`),
  ],
);

export const hrHepbTitres = pgTable(
  "hr_hepb_titres",
  {
    id: text("id").primaryKey(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    valueMiu: numeric("value_miu", { precision: 10, scale: 2 }).notNull(),
    testedOn: date("tested_on", { mode: "string" }).notNull(),
    by: text("by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hr_hepb_titres_staff_idx").on(t.hrStaffId, t.testedOn),
    check("hr_hepb_titres_value_ck", sql`${t.valueMiu} >= 0`),
  ],
);

export const hrExposures = pgTable(
  "hr_exposures",
  {
    id: text("id").primaryKey(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    kind: text("kind").notNull(),
    /** Null until the doctor records it. */
    sourceKnown: boolean("source_known"),
    pepStartedAt: timestamp("pep_started_at", { withTimezone: true }),
    reportedBy: text("reported_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    fu6wDoneOn: date("fu_6w_done_on", { mode: "string" }),
    fu3mDoneOn: date("fu_3m_done_on", { mode: "string" }),
    fu6mDoneOn: date("fu_6m_done_on", { mode: "string" }),
  },
  (t) => [
    index("hr_exposures_staff_idx").on(t.hrStaffId, t.occurredAt),
    check("hr_exposures_kind_ck", sql`${t.kind} in ('needle_stick', 'splash', 'other')`),
    check("hr_exposures_pep_ck", sql`${t.pepStartedAt} is null or ${t.pepStartedAt} >= ${t.occurredAt}`),
  ],
);

export const hrHealthChecks = pgTable(
  "hr_health_checks",
  {
    id: text("id").primaryKey(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    doneOn: date("done_on", { mode: "string" }).notNull(),
    outcome: text("outcome").notNull(),
    by: text("by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hr_health_checks_staff_idx").on(t.hrStaffId, t.doneOn),
    check("hr_health_checks_outcome_ck", sql`${t.outcome} in ('fit', 'fit_with_advice', 'referred')`),
  ],
);
