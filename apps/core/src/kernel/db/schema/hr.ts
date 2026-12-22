import { sql } from "drizzle-orm";
import { boolean, check, date, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { orgDepartments } from "./org";

/**
 * ═══ HR-0 (#1178, owner 2026-12-10) — ONE STAFF RECORD PER PERSON ═══
 *
 * A person is in HR with or without a login (`user_id`) and with or without an attendance-machine pin
 * (`attendance_pin`): college staff on the machine and outsourced workers are people too. Job details
 * are DATED ROWS (`hr_staff_jobs`): a transfer or promotion is a new row with an "effective from" date
 * and a reason, never an overwrite, and every reader picks the row in force on its date.
 *
 * DPDP: only what employment needs. No PAN, no bank, no Aadhaar — payroll holds those. Dates are IST
 * calendar dates (`date`, read as strings); `left_at` is the one instant, HMIS's own clock.
 * Read and written only by `modules/hr`.
 */
const audit = {
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const hrStaff = pgTable(
  "hr_staff",
  {
    id: text("id").primaryKey(),
    staffCode: text("staff_code").notNull(),
    fullName: text("full_name").notNull(),
    gender: text("gender"),
    dateOfBirth: date("date_of_birth", { mode: "string" }),
    /** Ten digits, normalised on write. Personal data: HR readers only. */
    mobile: text("mobile"),
    email: text("email"),
    emergencyName: text("emergency_name"),
    emergencyPhone: text("emergency_phone"),
    /** The login this person is, 1:1 — set by the administrator's login task, never re-pointed. */
    userId: text("user_id").references(() => users.id),
    /** The attendance machine's pin, 1:1. The machine's own copy (`att_staff`) is never written by HR. */
    attendancePin: text("attendance_pin"),
    needsLogin: boolean("needs_login").notNull().default(false),
    joiningDate: date("joining_date", { mode: "string" }).notNull(),
    probationEndsOn: date("probation_ends_on", { mode: "string" }),
    confirmedOn: date("confirmed_on", { mode: "string" }),
    contractEndsOn: date("contract_ends_on", { mode: "string" }),
    lifecycle: text("lifecycle").notNull().default("active"),
    noticeGivenOn: date("notice_given_on", { mode: "string" }),
    lastWorkingDay: date("last_working_day", { mode: "string" }),
    exitReason: text("exit_reason"),
    leftAt: timestamp("left_at", { withTimezone: true }),
    ...audit,
  },
  (t) => [
    uniqueIndex("hr_staff_staff_code_ux").on(t.staffCode),
    uniqueIndex("hr_staff_user_ux").on(t.userId),
    uniqueIndex("hr_staff_attendance_pin_ux").on(t.attendancePin),
    index("hr_staff_mobile_idx").on(t.mobile),
    check("hr_staff_gender_ck", sql`${t.gender} is null or ${t.gender} in ('male', 'female', 'other')`),
    check("hr_staff_lifecycle_ck", sql`${t.lifecycle} in ('active', 'on_notice', 'left')`),
    check("hr_staff_exit_reason_ck", sql`${t.exitReason} is null or ${t.exitReason} in ('resigned', 'retired', 'contract_ended', 'terminated', 'dismissed', 'death', 'absconded')`),
    check("hr_staff_exit_dated_ck", sql`${t.lifecycle} = 'active' or ${t.lastWorkingDay} is not null`),
    check("hr_staff_left_at_ck", sql`(${t.lifecycle} = 'left') = (${t.leftAt} is not null)`),
  ],
);

/** A job as it stands from `effective_from`. One row per person per date; the row in force is the latest on or before the date read. */
export const hrStaffJobs = pgTable(
  "hr_staff_jobs",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id").notNull().references(() => hrStaff.id),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    employmentType: text("employment_type").notNull(),
    departmentId: text("department_id").references(() => orgDepartments.id),
    /** A `ROSTER_GRADES` value (`kernel/db/schema/roster.ts`), checked on write. */
    grade: text("grade"),
    designation: text("designation"),
    managerStaffId: text("manager_staff_id").references((): AnyPgColumn => hrStaff.id),
    /** #1236 — HR's yes or no on earning overtime. Null: the default for the grade and type (`earnsOvertime`, contracts). */
    earnsOvertime: boolean("earns_overtime"),
    reason: text("reason").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("hr_staff_jobs_staff_from_ux").on(t.staffId, t.effectiveFrom),
    check("hr_staff_jobs_type_ck", sql`${t.employmentType} in ('permanent', 'fixed_term', 'resident', 'intern', 'guest_consultant', 'outsourced', 'to_confirm')`),
  ],
);

/** Joining and exit checklists. Exit never waits for these (policy section 15): they are HR's to-do, not a gate. */
export const hrChecklistItems = pgTable(
  "hr_checklist_items",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id").notNull().references(() => hrStaff.id),
    list: text("list").notNull(),
    itemKey: text("item_key").notNull(),
    status: text("status").notNull().default("open"),
    doneBy: text("done_by"),
    doneAt: timestamp("done_at", { withTimezone: true }),
    note: text("note"),
  },
  (t) => [
    uniqueIndex("hr_checklist_items_ux").on(t.staffId, t.list, t.itemKey),
    check("hr_checklist_items_list_ck", sql`${t.list} in ('joining', 'exit')`),
    check("hr_checklist_items_status_ck", sql`${t.status} in ('open', 'done', 'not_needed')`),
  ],
);
