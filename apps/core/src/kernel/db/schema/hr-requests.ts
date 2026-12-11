import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { hrStaff } from "./hr";

/**
 * ═══ HR-4 (#1182, owner 2026-12-10) — CORRECTION REQUESTS ═══
 *
 * `hr_correction_requests`: a person asks HR to correct one of their own details (mobile, email,
 * emergency contact, date of birth, name spelling). HR applies it (through the same path as
 * `PATCH /hr/staff/:id`, so the record's audit event and history are the same) or declines it with a
 * note. ONE open request per person and field (partial unique index). The note and the decision note
 * stay on this row: never in an event or a notification. `created_by` / `decided_by` are login ids.
 * Read and written only by `modules/hr`.
 */
export const hrCorrectionRequests = pgTable(
  "hr_correction_requests",
  {
    id: text("id").primaryKey(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    field: text("field").notNull(),
    newValue: text("new_value").notNull(),
    note: text("note"),
    status: text("status").notNull().default("open"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
  },
  (t) => [
    check("hr_correction_requests_field_ck", sql`${t.field} in ('mobile', 'email', 'emergency_name', 'emergency_phone', 'date_of_birth', 'full_name')`),
    check("hr_correction_requests_status_ck", sql`${t.status} in ('open', 'applied', 'declined')`),
    check("hr_correction_requests_value_ck", sql`length(${t.newValue}) between 1 and 120`),
    check("hr_correction_requests_note_ck", sql`${t.note} is null or length(${t.note}) <= 200`),
    check(
      "hr_correction_requests_decided_ck",
      sql`(${t.status} = 'open' and ${t.decidedBy} is null and ${t.decidedAt} is null and ${t.decisionNote} is null) or (${t.status} <> 'open' and ${t.decidedBy} is not null and ${t.decidedAt} is not null)`,
    ),
    check(
      "hr_correction_requests_decline_note_ck",
      sql`${t.status} <> 'declined' or length(btrim(coalesce(${t.decisionNote}, ''))) between 1 and 200`,
    ),
    uniqueIndex("hr_correction_requests_one_open_uq").on(t.hrStaffId, t.field).where(sql`${t.status} = 'open'`),
    index("hr_correction_requests_status_idx").on(t.status, t.createdAt),
    index("hr_correction_requests_staff_idx").on(t.hrStaffId, t.createdAt),
  ],
);
