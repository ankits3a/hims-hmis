import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { hrStaff } from "./hr";
import { staffCredentials } from "./roster";

/**
 * ═══ HR-1 (#1179, owner 2026-12-10) — PRIVILEGES, AND THE CREDENTIAL REMINDERS ALREADY SENT ═══
 *
 * Credentials themselves stay in roster's `staff_credentials` (keyed by login); there is no second
 * table for them. A privilege is keyed by the HR record, so a doctor without a login can hold one.
 * Its review falls three years after the grant (`review_due_on`, written once). Withdrawing records a
 * date, a reason and who — the row stays. Read and written only by `modules/hr`.
 */
export const hrPrivileges = pgTable(
  "hr_privileges",
  {
    id: text("id").primaryKey(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    /** Free text: "Laparoscopic cholecystectomy". */
    procedure: text("procedure").notNull(),
    grantedOn: date("granted_on", { mode: "string" }).notNull(),
    grantedBy: text("granted_by").notNull().references(() => users.id),
    reviewDueOn: date("review_due_on", { mode: "string" }).notNull(),
    withdrawnOn: date("withdrawn_on", { mode: "string" }),
    withdrawnReason: text("withdrawn_reason"),
    withdrawnBy: text("withdrawn_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hr_privileges_staff_idx").on(t.hrStaffId),
    check("hr_privileges_procedure_ck", sql`length(btrim(${t.procedure})) between 1 and 120`),
    check("hr_privileges_review_ck", sql`${t.reviewDueOn} > ${t.grantedOn}`),
    /** Withdrawn with a date, a reason and who — or not withdrawn at all. */
    check("hr_privileges_withdrawn_ck", sql`(${t.withdrawnOn} is null) = (${t.withdrawnReason} is null) and (${t.withdrawnOn} is null) = (${t.withdrawnBy} is null)`),
  ],
);

/**
 * One row per credential per threshold (90, 60, 30 days) the reminder job has spent. A run that finds
 * a credential inside 30 days on its first sight sends ONE notice and spends all three.
 */
export const hrCredentialReminders = pgTable(
  "hr_credential_reminders",
  {
    credentialId: text("credential_id").notNull().references(() => staffCredentials.id),
    threshold: integer("threshold").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.credentialId, t.threshold], name: "hr_credential_reminders_pk" }),
    check("hr_credential_reminders_threshold_ck", sql`${t.threshold} in (30, 60, 90)`),
  ],
);
