import { sql } from "drizzle-orm";
import { check, date, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { hrStaff } from "./hr";

/**
 * ═══ HR-6 (#1184, owner 2026-12-10) — CONFIDENTIAL STAFF-RELATIONS CASE FILES ═══
 *
 * `hr_cases`: one grievance, POSH complaint or discipline case. `number` is `GR|IC|DC/<yyyy>/<seq>` (per kind
 * per IST year of opening, four digits), taken under a per-kind advisory lock. `status` is the last step.
 * The clock dates are set by the server: `decide_by` (grievance, opened + 30 days), `inquiry_by` (POSH, opened +
 * 90), `action_by` (POSH, report + 60), `reply_due` (discipline, opened + 7), `appeal_until` (discipline,
 * decision + 15). `late_reason` is required for a grievance more than a year late or a POSH complaint more than
 * three months late.
 *
 * `hr_case_steps`: the step log, never updated or deleted. `hr_case_reads`: one row per read of one case, the
 * audit of who looked. Read and written only by `modules/hr`, and only behind the kind's own permission: no
 * staff record, history, search, export or notice reads these tables.
 */
export const hrCases = pgTable(
  "hr_cases",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    number: text("number").notNull().unique("hr_cases_number_ux"),
    subjectStaffId: text("subject_staff_id").notNull().references(() => hrStaff.id),
    complainantStaffId: text("complainant_staff_id").references(() => hrStaff.id),
    incidentOn: date("incident_on", { mode: "string" }).notNull(),
    openedOn: date("opened_on", { mode: "string" }).notNull(),
    status: text("status").notNull(),
    decideBy: date("decide_by", { mode: "string" }),
    inquiryBy: date("inquiry_by", { mode: "string" }),
    actionBy: date("action_by", { mode: "string" }),
    replyDue: date("reply_due", { mode: "string" }),
    appealUntil: date("appeal_until", { mode: "string" }),
    lateReason: text("late_reason"),
    closedOn: date("closed_on", { mode: "string" }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hr_cases_kind_idx").on(t.kind, t.openedOn),
    check("hr_cases_kind_ck", sql`${t.kind} in ('grievance', 'posh', 'discipline')`),
    check("hr_cases_complainant_ck", sql`${t.kind} = 'discipline' or ${t.complainantStaffId} is not null`),
    check("hr_cases_late_reason_ck", sql`${t.lateReason} is null or length(${t.lateReason}) between 1 and 500`),
  ],
);

export const hrCaseSteps = pgTable(
  "hr_case_steps",
  {
    id: text("id").primaryKey(),
    caseId: text("case_id").notNull().references(() => hrCases.id),
    step: text("step").notNull(),
    onDate: date("on_date", { mode: "string" }).notNull(),
    by: text("by").notNull(),
    text: text("text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hr_case_steps_case_idx").on(t.caseId, t.createdAt),
    check("hr_case_steps_text_ck", sql`length(${t.text}) between 1 and 2000`),
  ],
);

export const hrCaseReads = pgTable(
  "hr_case_reads",
  {
    caseId: text("case_id").notNull().references(() => hrCases.id),
    by: text("by").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("hr_case_reads_case_idx").on(t.caseId, t.at)],
);
