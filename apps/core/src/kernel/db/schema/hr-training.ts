import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { hrStaff } from "./hr";

/**
 * ═══ HR-3 (#1181, owner 2026-12-10) — THE MANDATORY TRAINING REGISTER ═══
 *
 * `hr_training_courses`: the courses (seeded with the policy's four; HR adds more and switches them off).
 * `validity_months` null: done once, never expires.
 *
 * `hr_training_sessions`: one session HR held (course, date, trainer).
 *
 * `hr_training_records`: one per person trained. A record is NEVER updated except to void it, once, with a
 * reason (`voided_at`, `voided_by`, `void_reason` all set together). `valid_until` is the LAST valid day
 * (done on + validity months), null for a once-only course. `recorded_by` / `created_by` are login ids.
 * Read and written only by `modules/hr`.
 */

export const hrTrainingCourses = pgTable(
  "hr_training_courses",
  {
    key: text("key").primaryKey(),
    name: text("name").notNull(),
    audience: text("audience").notNull(),
    validityMonths: integer("validity_months"),
    dueAfterJoiningDays: integer("due_after_joining_days").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by").notNull(),
  },
  (t) => [
    check("hr_training_courses_audience_ck", sql`${t.audience} in ('everyone', 'clinical', 'nurses')`),
    check("hr_training_courses_validity_ck", sql`${t.validityMonths} is null or ${t.validityMonths} between 1 and 120`),
    check("hr_training_courses_due_ck", sql`${t.dueAfterJoiningDays} between 0 and 365`),
  ],
);

export const hrTrainingSessions = pgTable(
  "hr_training_sessions",
  {
    id: text("id").primaryKey(),
    courseKey: text("course_key").notNull().references(() => hrTrainingCourses.key),
    heldOn: date("held_on", { mode: "string" }).notNull(),
    trainerName: text("trainer_name").notNull(),
    note: text("note"),
    recordedBy: text("recorded_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("hr_training_sessions_course_idx").on(t.courseKey, t.heldOn)],
);

export const hrTrainingRecords = pgTable(
  "hr_training_records",
  {
    id: text("id").primaryKey(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    courseKey: text("course_key").notNull().references(() => hrTrainingCourses.key),
    doneOn: date("done_on", { mode: "string" }).notNull(),
    validUntil: date("valid_until", { mode: "string" }),
    sessionId: text("session_id").references(() => hrTrainingSessions.id),
    recordedBy: text("recorded_by").notNull(),
    note: text("note"),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: text("voided_by"),
    voidReason: text("void_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hr_training_records_staff_idx").on(t.hrStaffId, t.courseKey, t.doneOn),
    check("hr_training_records_valid_ck", sql`${t.validUntil} is null or ${t.validUntil} >= ${t.doneOn}`),
    check(
      "hr_training_records_void_ck",
      sql`(${t.voidedAt} is null and ${t.voidedBy} is null and ${t.voidReason} is null) or (${t.voidedAt} is not null and ${t.voidedBy} is not null and length(btrim(coalesce(${t.voidReason}, ''))) > 0)`,
    ),
  ],
);
