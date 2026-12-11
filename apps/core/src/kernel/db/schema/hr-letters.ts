import { sql } from "drizzle-orm";
import { check, date, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { hrStaff } from "./hr";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/**
 * ═══ HR-5 (#1183, owner 2026-12-10) — THE HR LETTER REGISTER ═══
 *
 * One row per letter issued: appointment, confirmation of probation, relieving, experience certificate.
 * `number` is `HR/<code>/<yyyy>/<seq>` (APT, CNF, REL, EXP; the sequence per kind per IST year of issue,
 * four digits), taken under a per-kind advisory lock in the issuing transaction.
 *
 * `fields` is the SNAPSHOT of everything the letter prints; a letter is always rendered from it, never
 * from today's record. An appointment letter's snapshot holds the monthly gross pay HR typed — the only
 * place HMIS keeps a pay figure — so `fields` goes only to `hr.staff.manage` holders.
 *
 * A row is never updated except once, to set `superseded_by` when the same kind is issued again to the
 * same person. `issued_by` is a login id. Read and written only by `modules/hr`.
 */
export const hrLetters = pgTable(
  "hr_letters",
  {
    id: text("id").primaryKey(),
    number: text("number").notNull().unique("hr_letters_number_ux"),
    kind: text("kind").notNull(),
    hrStaffId: text("hr_staff_id").notNull().references(() => hrStaff.id),
    issuedOn: date("issued_on", { mode: "string" }).notNull(),
    issuedBy: text("issued_by").notNull(),
    fields: jsonb("fields").notNull(),
    supersededBy: text("superseded_by").references((): AnyPgColumn => hrLetters.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hr_letters_staff_idx").on(t.hrStaffId, t.kind, t.createdAt),
    check("hr_letters_kind_ck", sql`${t.kind} in ('appointment', 'confirmation', 'relieving', 'experience')`),
    check("hr_letters_not_self_ck", sql`${t.supersededBy} is null or ${t.supersededBy} <> ${t.id}`),
  ],
);
