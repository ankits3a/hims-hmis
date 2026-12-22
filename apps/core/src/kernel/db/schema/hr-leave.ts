import { sql } from "drizzle-orm";
import { check, date, index, integer, numeric, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { hrStaff } from "./hr";
import { staffAbsences } from "./roster";

/**
 * ═══ HR-2 (#1180, owner 2026-12-10) — LEAVE RULES AND THE LEAVE LEDGER ═══
 *
 * `hr_leave_rules`: the entitlement of each employment type for each kind of leave, as DATED rows. HR
 * changes a rule by adding a row with a later `effective_from`; nothing is edited. The rule in force on a
 * date is the row with the greatest `effective_from` on or before it.
 *
 * `hr_leave_ledger`: every movement of a person's leave, signed, in steps of 0.5. The balance is the sum
 * of the rows. A row is never updated or deleted: a correction is a new row. Two partial unique indexes
 * make the writers idempotent — the jobs by `period`, the roster consumer by `absence_id`.
 * `by` is a login id or a system actor id (`hr.leave`), so it carries no foreign key.
 * Read and written only by `modules/hr`.
 */

export const hrLeaveRules = pgTable(
  "hr_leave_rules",
  {
    id: text("id").primaryKey(),
    employmentType: text("employment_type").notNull(),
    kind: text("kind").notNull(),
    daysPerYear: numeric("days_per_year", { precision: 5, scale: 1 }).notNull(),
    accrual: text("accrual").notNull(),
    /** Null: the balance lapses at year end. */
    carryForwardCap: numeric("carry_forward_cap", { precision: 5, scale: 1 }),
    usableAfterMonths: integer("usable_after_months").notNull().default(0),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("hr_leave_rules_type_kind_from_ux").on(t.employmentType, t.kind, t.effectiveFrom),
    check("hr_leave_rules_kind_ck", sql`${t.kind} in ('EL', 'CL', 'ML', 'academic')`),
    check("hr_leave_rules_accrual_ck", sql`${t.accrual} in ('monthly', 'yearly')`),
    check("hr_leave_rules_days_ck", sql`${t.daysPerYear} >= 0 and ${t.daysPerYear} <= 365`),
    check("hr_leave_rules_cap_ck", sql`${t.carryForwardCap} is null or ${t.carryForwardCap} >= 0`),
    check("hr_leave_rules_usable_ck", sql`${t.usableAfterMonths} between 0 and 120`),
  ],
);

export const hrLeaveLedger = pgTable(
  "hr_leave_ledger",
  {
    id: text("id").primaryKey(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    kind: text("kind").notNull(),
    /** The IST date the movement applies to: a leave's first day, the 1st an accrual is credited on. */
    onDate: date("on_date", { mode: "string" }).notNull(),
    days: numeric("days", { precision: 5, scale: 1 }).notNull(),
    source: text("source").notNull(),
    absenceId: text("absence_id").references(() => staffAbsences.id),
    /** '2027-01' (accrual), '2027' (year end), 'opening', the day worked (comp off earned and lapsed, #1236) — the idempotency key of the writer. */
    period: text("period"),
    by: text("by").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hr_leave_ledger_staff_idx").on(t.hrStaffId, t.kind, t.onDate),
    uniqueIndex("hr_leave_ledger_period_ux").on(t.hrStaffId, t.kind, t.source, t.period).where(sql`${t.period} is not null`),
    uniqueIndex("hr_leave_ledger_absence_ux").on(t.absenceId, t.source).where(sql`${t.absenceId} is not null`),
    check("hr_leave_ledger_kind_ck", sql`${t.kind} in ('EL', 'CL', 'ML', 'academic', 'comp_off')`),
    check("hr_leave_ledger_source_ck", sql`${t.source} in ('opening', 'accrual', 'year_credit', 'carry_forward', 'lapse', 'taken', 'returned', 'adjustment', 'encash_list', 'earned')`),
    check("hr_leave_ledger_half_ck", sql`mod(${t.days} * 2, 1) = 0`),
    check("hr_leave_ledger_reason_ck", sql`${t.source} not in ('opening', 'adjustment') or length(btrim(coalesce(${t.reason}, ''))) > 0`),
    check("hr_leave_ledger_absence_ck", sql`(${t.source} in ('taken', 'returned')) = (${t.absenceId} is not null)`),
  ],
);
