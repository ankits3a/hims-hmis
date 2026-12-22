import { sql } from "drizzle-orm";
import { check, date, index, numeric, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { hrStaff } from "./hr";
import { orgDepartments } from "./org";

/**
 * ═══ HR-9 (#1236, owner 2026-12-22) — OVERTIME REQUESTS ═══
 *
 * One LIVE request (waiting or approved) per person per shift date: the hours asked for in steps of 0.5 and
 * a reason, decided once by whoever decides the person's leave. `department_id` is the department it waits
 * in, fixed when it is filed (as on `staff_absences`); null is a hospital-wide decider's. The hours PAYABLE are
 * never stored: they are computed on read against the attendance machine's day (`modules/hr/overtime.ts`),
 * so a late punch corrects them. The reason and the decline note stay on the row, never in an event.
 * `requested_by` / `decided_by` are login ids. Read and written only by `modules/hr`.
 */
export const hrOvertimeRequests = pgTable(
  "hr_overtime_requests",
  {
    id: text("id").primaryKey(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    /** The IST date the shift began on. */
    onDate: date("on_date", { mode: "string" }).notNull(),
    hours: numeric("hours", { precision: 3, scale: 1 }).notNull(),
    reason: text("reason").notNull(),
    departmentId: text("department_id").references(() => orgDepartments.id),
    status: text("status").notNull().default("requested"),
    requestedBy: text("requested_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
  },
  (t) => [
    uniqueIndex("hr_overtime_requests_live_ux").on(t.hrStaffId, t.onDate).where(sql`${t.status} in ('requested', 'approved')`),
    index("hr_overtime_requests_date_idx").on(t.onDate),
    index("hr_overtime_requests_status_idx").on(t.status),
    check("hr_overtime_requests_status_ck", sql`${t.status} in ('requested', 'approved', 'declined', 'cancelled')`),
    check("hr_overtime_requests_hours_ck", sql`${t.hours} between 0.5 and 12 and mod(${t.hours} * 2, 1) = 0`),
    check("hr_overtime_requests_reason_ck", sql`length(btrim(${t.reason})) > 0`),
    check("hr_overtime_requests_decided_ck", sql`(${t.status} in ('approved', 'declined')) = (${t.decidedBy} is not null) and (${t.decidedBy} is null) = (${t.decidedAt} is null)`),
    check("hr_overtime_requests_declined_ck", sql`${t.status} <> 'declined' or length(btrim(coalesce(${t.decisionNote}, ''))) > 0`),
  ],
);
