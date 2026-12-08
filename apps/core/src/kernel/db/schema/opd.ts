import { sql } from "drizzle-orm";
import {
  bigserial, boolean, check, date, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, primaryKey,
} from "drizzle-orm/pg-core";
import { receipts } from "./billing";
import { patients } from "./patients";
import { resources } from "./resources";

/**
 * OPD module tables (Plan 07). Kernel-located by the shipped one-migration-dir convention; ownership
 * is code discipline — only modules/opd touches them (spec §4). Text ids are ULIDs via newId() and are
 * NEVER an ordering key (ids.ts WARNING, ledger §3.26): arrival order is opd_queue_entries.seq (bigserial),
 * recency is a timestamp. Dates are IST calendar dates stored as 'YYYY-MM-DD' strings (mode: "string");
 * instants are timestamptz.
 *
 * Deliberately NO foreign key from any OPD table into users or workflow_instances (plain text ids — the
 * patient_merge_requests.approval_id precedent), so the twelve tables join exactly ONE truncate group
 * (the patients statement in test/helpers/db.ts).
 */

/** Single audited config row (id = 'main'), seeded by scripts/seed-opd.ts. Missing ⇒ every OPD write hard-fails (no fallbacks). */
export const opdConfig = pgTable("opd_config", {
  id: text("id").primaryKey(),
  slotMinutes: integer("slot_minutes").notNull().default(10), // owner decision: 10-minute slots
  followUpDefaultDays: integer("follow_up_default_days").notNull().default(7), // §11.1 default; owner: 7
  followUpExtensionDays: jsonb("follow_up_extension_days").notNull(), // number[] — the values a doctor may set: [15, 21, 30]
  extensionCapPerDoctorPerMonth: integer("extension_cap_per_doctor_per_month").notNull().default(30), // §11.19-C fix 14
  maxSkipsBeforeLeft: integer("max_skips_before_left").notNull().default(3),
  perkEveryNth: integer("perk_every_nth"), // E-32 bounded interleave; null = off. Plan 09 sets it.
  dangerRanges: jsonb("danger_ranges").notNull(), // DangerRangesConfig (modules/opd/config.ts) — age-banded thresholds + required fields
  letterhead: jsonb("letterhead").notNull(), // { name: string; addressLines: string[] } — printed on the e-Rx
  // RC-1 T2 / D3 — the counter flow the seat's lock pill wears. Two axes: SEQUENCE
  // (`queue_first` — today's shipped behaviour — or `bill_first`, served by the deferred queue
  // join) and TOKEN LANE (`token_first` or `token_on_payment` — printing and stamps only; token
  // allocation never moves with it, and the lane is meaningful only under `queue_first`).
  // Text + zod like every enum here: the same schemas guard read and write, no CHECK.
  counterSequence: text("counter_sequence").notNull().default("queue_first"),
  tokenLane: text("token_lane").notNull().default("token_first"),
  // Spec #1031 (owner 2026-11-03) — may the vitals seat print a new token slip after it moves a patient
  // to another department? OFF: staff write the new token on the old slip by hand.
  vitalsMovePrintSlip: boolean("vitals_move_print_slip").notNull().default(false),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const opdDepartments = pgTable(
  "opd_departments",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(), // short stable code, e.g. 'MED', 'PED' — printed on token slips
    name: text("name").notNull(),
    // RC-1 T2 / D7 — wait v0 is `waitingCount × avgConsultMinutes`, minutes AND a clock time on
    // the seat. A future pace model replaces THIS COLUMN'S READ, not the wire shape.
    avgConsultMinutes: integer("avg_consult_minutes").notNull().default(6),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("opd_departments_code_ux").on(t.code)],
);

/**
 * PLAN 13 T7 — **`opd_rooms` IS GONE.** It stood here from Plan 07 until 2026-08-27; `0032` copied
 * every row into `resources` with its id preserved and repointed both foreign keys, and `0033`
 * dropped the table after that migration had been deployed to production and verified.
 *
 * A room is a `resources` row of kind `'room'` (`schema/resources.ts`), reached through
 * `modules/opd/masters.ts`'s `listRooms`/`createRoom`/`updateRoom`, whose external shape is
 * unchanged — that is DD9, and it is why no controller, no contract and no screen moved with the
 * table. The absence is recorded rather than left as a gap because "where did the room table go" is
 * the first question a reader of this file will have.
 */

/** Doctor profile — a Plan 02 user (user_id, plain text, no FK) with one primary OPD department. */
export const opdDoctors = pgTable(
  "opd_doctors",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(), // users.id — plain text (see header)
    displayName: text("display_name").notNull(), // shown on displays, slips, e-Rx
    /**
     * ═══ FD-29 — THE DOCTOR ID THE PRESCRIPTION PRINTS (owner, 2026-09-06) ═══
     *
     * *"As a medical Institution with college, there's no need of mentioning Dr. Name and their
     * registration number. Only Dr. ID is required."* The A4 letterhead had been printing the name
     * and the council number because THIS COLUMN DID NOT EXIST — `DR-0114` appeared in five design
     * canvases and nowhere in the schema, and a sheet cannot print a field the system does not hold.
     *
     * MINTED, NOT REQUIRED OF THE ADMIN: `nextDoctorCode` assigns `DR-` + four digits at creation,
     * so no doctor is ever without one and no clerk has to invent a numbering scheme. FIXED once the
     * doctor exists: #1127 (owner 2026-11-19, decision 0100) — `updateDoctor` refuses a change, since
     * a changed id makes every prescription already printed name nobody. Unique, because a shared id
     * on a prescription identifies nobody.
     *
     * NOT `registrationNo`, which stays: that is the NMC/state-council number, it is a different
     * fact about a different authority, and the e-Rx still prints it.
     */
    code: text("code").notNull(),
    registrationNo: text("registration_no"), // NMC/state council registration — printed on the e-Rx
    departmentId: text("department_id").notNull().references(() => opdDepartments.id),
    specialty: text("specialty"),
    /**
     * 2026-10-04 (owner) — the doctor's DESIGNATION in this hospital: "Guest Faculty", "Senior
     * Resident", "Assistant Professor". Not the specialty (Neurosurgeon stays there). Shown as a quiet
     * tag on the front desk's doctor rows and the appointment book; NOT printed on hospital paper
     * (owner 2026-09-06: Doctor ID only). Nullable free text.
     */
    designation: text("designation"),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("opd_doctors_user_ux").on(t.userId),
    uniqueIndex("opd_doctors_code_ux").on(t.code),
    index("opd_doctors_department_idx").on(t.departmentId),
  ],
);

/**
 * #914 (owner 2026-10-17) — a doctor's SECONDARY OPD department, held until a specialist fills a
 * vacant department. The primary stays on `opd_doctors.department_id`, so every reader of that
 * column (lab, radiology, roster units, pace, bench) keeps the doctor where it was.
 *
 * At most one per doctor at a time: the open row (`to_date` null) is unique, and `secondary.ts`
 * refuses a second while one still runs on or after today. `to_date` is the LAST day served,
 * inclusive, like `opd_doctor_leaves.to_date`. Rows are never deleted: an ended row is history, and
 * one withdrawn before its first day keeps `to_date = from_date - 1` (it served no day).
 *
 * Money (owner 2026-10-17): the visit's department decides the charge and any split; nothing here
 * prices anything.
 */
export const opdDoctorSecondaryDepartments = pgTable(
  "opd_doctor_secondary_departments",
  {
    id: text("id").primaryKey(),
    doctorId: text("doctor_id").notNull().references(() => opdDoctors.id),
    departmentId: text("department_id").notNull().references(() => opdDepartments.id),
    fromDate: date("from_date", { mode: "string" }).notNull(),
    toDate: date("to_date", { mode: "string" }), // inclusive; null = until ended
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    endedBy: text("ended_by"),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    index("opd_doctor_secondary_departments_doctor_idx").on(t.doctorId),
    index("opd_doctor_secondary_departments_department_idx").on(t.departmentId),
    uniqueIndex("opd_doctor_secondary_departments_open_ux").on(t.doctorId).where(sql`to_date is null`),
    check("opd_doctor_secondary_departments_dates_ck", sql`${t.toDate} is null or ${t.toDate} >= ${t.fromDate} - 1`),
  ],
);

/** Weekly availability template. Times are IST 'HH:MM'. Slots are derived, never materialised (slots.ts). */
export const opdDoctorSchedules = pgTable(
  "opd_doctor_schedules",
  {
    id: text("id").primaryKey(),
    doctorId: text("doctor_id").notNull().references(() => opdDoctors.id),
    weekday: integer("weekday").notNull(), // 0 = Sunday … 6 = Saturday (IST calendar)
    startTime: text("start_time").notNull(), // 'HH:MM'
    endTime: text("end_time").notNull(), // 'HH:MM', exclusive
    // PLAN 13 T6 — REPOINTED at the registry. The value is UNCHANGED: room ids are ULIDs, so
    // `0032` preserved every one of them and only this foreign key's TARGET moved.
    roomId: text("room_id").notNull().references(() => resources.id),
    // #914 — the department this session serves; null ⇒ the doctor's primary department.
    departmentId: text("department_id").references(() => opdDepartments.id),
    slotMinutes: integer("slot_minutes"), // null ⇒ opd_config.slot_minutes
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    validTo: date("valid_to", { mode: "string" }), // null = open-ended
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("opd_doctor_schedules_doctor_idx").on(t.doctorId)],
);

/** Planned leave (§11.5 cascade): blocks slots, marks affected bookings needs_rebooking. */
export const opdDoctorLeaves = pgTable(
  "opd_doctor_leaves",
  {
    id: text("id").primaryKey(),
    doctorId: text("doctor_id").notNull().references(() => opdDoctors.id),
    fromDate: date("from_date", { mode: "string" }).notNull(),
    toDate: date("to_date", { mode: "string" }).notNull(), // inclusive
    reason: text("reason").notNull(),
    status: text("status").notNull().default("scheduled"), // 'scheduled' | 'cancelled'
    /**
     * PHASE R (R4) — **THE ABSENCE THIS ROW PROJECTS.**
     *
     * `staff_absences` is the system of record for who is away, for EVERY member of staff; this
     * table is the OPD's own view of the subset that belongs to a consultant with a clinic. The
     * link is here rather than on the absence because the absence knows nothing of OPD — the
     * roster reaches into no module (plan §2.4) — and because a cancel on either side must be able
     * to find the other. NULL on rows written before this phase.
     *
     * **PLAIN TEXT, NOT A FOREIGN KEY, and for a structural reason rather than laziness.**
     * `org_departments` references `opd_departments`, and `roster.ts` references `org.ts`; a real
     * FK here would close the loop `opd → roster → org → opd`, and a cycle between drizzle table
     * modules resolves to `undefined` at load time rather than failing loudly. `opd_doctors.user_id`
     * is the precedent three columns up, for the same reason.
     */
    absenceId: text("absence_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    cancelledBy: text("cancelled_by"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (t) => [index("opd_doctor_leaves_doctor_idx").on(t.doctorId)],
);

export const opdAppointments = pgTable(
  "opd_appointments",
  {
    id: text("id").primaryKey(),
    // `A2608250042` — numbered on the SLOT's date, not the booking instant, so the day's list
    // reads 1..N in the order the desk will work it. A reschedule mints a NEW appointment row
    // (rescheduledToId/rescheduledFromId), which therefore takes a fresh number on its new date;
    // the old number is burned, which is fine because this series is not gapless.
    appointmentNo: text("appointment_no").notNull(),
    patientId: text("patient_id").notNull().references(() => patients.id),
    doctorId: text("doctor_id").notNull().references(() => opdDoctors.id),
    departmentId: text("department_id").notNull().references(() => opdDepartments.id),
    serviceDate: date("service_date", { mode: "string" }).notNull(), // IST calendar date of slot_start
    slotStart: timestamp("slot_start", { withTimezone: true }).notNull(),
    slotEnd: timestamp("slot_end", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("booked"), // 'booked' | 'checked_in' | 'cancelled' | 'no_show' | 'needs_rebooking' | 'rescheduled'
    source: text("source").notNull().default("desk"), // 'desk' | 'phone' — the booking channel (self-booking arrives Plan 10)
    note: text("note"),
    encounterId: text("encounter_id"), // set on check-in; plain text (encounters FK appointments, not the reverse)
    rescheduledToId: text("rescheduled_to_id"),
    rescheduledFromId: text("rescheduled_from_id"),
    cancelReason: text("cancel_reason"),
    leaveId: text("leave_id"), // set when needs_rebooking was caused by a leave (cancelling that leave restores 'booked')
    // Owner 2026-10-09 — HOW the patient is seen, never who booked it (that is `source`): a tele-call
    // is booked at the counter for a future slot and the doctor rings the number kept beside it.
    // The number is the one to ring for THIS appointment (10 digits, normalised by the server); the
    // patient's own record is not rewritten by a booking.
    mode: text("mode").notNull().default("in_person"), // 'in_person' | 'tele'
    telePhone: text("tele_phone"),
    // TELE-CALL, PAID BEFORE THE SLOT (owner 2026-10-09). The desk's quote and the advance receipt
    // that met it. `advance_quoted_at` set is "covered": a receipt for exactly the quote, or a
    // ₹0 quote with no receipt at all (a free follow-up). The stamped quote — not today's price
    // list — is what the slot-time opening honours.
    advanceReceiptId: text("advance_receipt_id").references(() => receipts.id),
    advanceQuotePaise: integer("advance_quote_paise"),
    advanceQuotedAt: timestamp("advance_quoted_at", { withTimezone: true }),
    bookedBy: text("booked_by").notNull(),
    bookedAt: timestamp("booked_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * PLAN 07c T8 / DD13 — THE COMPOSITE `(actor, date)` INDEX THE PER-PERSON BRIEF NEEDS.
     *
     * Measured at kickoff: this table had NO index on its actor column, alone or paired with a
     * date, and neither did any of the other seven a brief touches. Every "what did I do" query was
     * a sequential scan, and at 2,000 visits/day a six-month window is millions of rows. The nightly
     * roll (`user_day_facts`) is what keeps the long windows off the primary tables — this index is
     * what keeps the ROLL itself cheap, since it runs once per active user per night.
     */
    index("opd_appointments_booked_by_at_idx").on(t.bookedBy, t.bookedAt),
    // ONE live booking per doctor-slot — the arbiter for the booking race (single loser code: slot_taken).
    uniqueIndex("opd_appointments_slot_ux")
      .on(t.doctorId, t.slotStart)
      .where(sql`${t.status} in ('booked', 'checked_in', 'needs_rebooking')`),
    uniqueIndex("opd_appointments_appointment_no_ux").on(t.appointmentNo),
    index("opd_appointments_doctor_date_idx").on(t.doctorId, t.serviceDate),
    index("opd_appointments_patient_idx").on(t.patientId),
    index("opd_appointments_status_idx").on(t.status),
    // E0.6 — the copilot's name mask reads the day's appointments on every ask (kernel/copilot/names.ts).
    index("opd_appointments_service_date_idx").on(t.serviceDate),
    check("opd_appointments_mode_ck", sql`${t.mode} in ('in_person', 'tele')`),
    check("opd_appointments_tele_phone_ck", sql`${t.mode} <> 'tele' or ${t.telePhone} is not null`),
  ],
);

/** One row per doctor per IST day: the token counter, the call counter, in/out status, the room. */
/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-20 — THE TOKEN SERIES IS THE DEPARTMENT'S, NOT THE DOCTOR'S
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Owner, 2026-09-04: *"the token number should be not according to the doctor but Department. For
 * Example it should be 'MED - 4', 'PED - 290'."*
 *
 * This is what `opd_departments.code` was always for — its own comment has said "e.g. 'MED', 'PED'
 * — printed on token slips" since it was written, and nothing printed them.
 *
 * ═══ WHY A TABLE AND NOT `opd_queue_sessions.next_token` ═══
 *
 * A session is a DOCTOR-DAY, so its counter restarts per doctor: three doctors sitting in Medicine
 * all issued a token 1, and the hall heard "number 4" called three times for three different
 * people. The counter has to live where the series does — one per department per day — and the
 * allocation is the same UPDATE … RETURNING pattern `allocateToken` already used, moved one level
 * out. `next_token` stays on the session: existing rows keep meaning what they meant, and nothing
 * reads it after this change.
 *
 * DAY-SCOPED, so Monday starts at 1 again. `service_date` is the IST calendar day the rest of this
 * schema already keys visits by, not a timestamp.
 */
export const opdDepartmentTokens = pgTable(
  "opd_department_tokens",
  {
    departmentId: text("department_id").notNull().references(() => opdDepartments.id),
    serviceDate: date("service_date", { mode: "string" }).notNull(),
    /** Allocated by INSERT … ON CONFLICT DO UPDATE SET next_token = next_token + 1 RETURNING. */
    nextToken: integer("next_token").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.departmentId, t.serviceDate] })],
);

export const opdQueueSessions = pgTable(
  "opd_queue_sessions",
  {
    id: text("id").primaryKey(),
    doctorId: text("doctor_id").notNull().references(() => opdDoctors.id),
    serviceDate: date("service_date", { mode: "string" }).notNull(),
    // PLAN 13 T6 — REPOINTED at the registry, like the schedules FK above. NULLABLE here and NOT
    // NULL there, which is why the backfill's precondition guard is load-bearing (A11): an orphan
    // behind the NOT NULL one halts the migration rather than being migrated.
    roomId: text("room_id").references(() => resources.id), // from the day's schedule template; null if unscheduled
    status: text("status").notNull().default("not_started"), // 'not_started' | 'in' | 'out' | 'closed'
    nextToken: integer("next_token").notNull().default(1), // allocated by UPDATE … SET next_token = next_token + 1 RETURNING
    callsMade: integer("calls_made").notNull().default(0), // drives the E-32 every-Nth interleave
    openedAt: timestamp("opened_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /**
     * PLAN 07c T6 — WHO OPENED AND WHO CLOSED THE DOCTOR-DAY.
     *
     * Measured at kickoff: this table stamped WHEN and never WHO, and `setSessionStatus` — its only
     * writer — appended no event at all. So *"who opened Dr Rao's queue this morning"* was
     * unanswerable from any table and from the event log alike, and the consequence is bigger than a
     * missing audit column: **a session that never opened produces no waiting alert**, because
     * nobody can be waiting on a queue that does not exist yet. Silent lateness was the one thing a
     * supervisor's desk most needed to show and the one thing nothing in the system recorded.
     *
     * NULLABLE, and permanently so: every row written before this migration has no answer, and a
     * backfilled guess about who opened a queue three weeks ago would be worse than the gap. Null
     * means "not recorded", which is true.
     *
     * PLAIN TEXT, NO FOREIGN KEY — this file's own header rule, followed rather than re-litigated:
     * no OPD table references `users`, so the twelve of them stay in ONE truncate group in
     * `test/helpers/db.ts`. `opened_by` on `opd_encounters` is stored the same way.
     */
    openedBy: text("opened_by"),
    closedBy: text("closed_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("opd_queue_sessions_doctor_date_ux").on(t.doctorId, t.serviceDate)],
);

/**
 * The encounter spine (spec §6). type is an OPEN text enum ('opd' now; 'ipd' | 'er' | 'teleconsult' later) and every
 * clinical/assignment column is nullable so later encounter types need no redesign. status MIRRORS the workflow
 * instance's current state and is written ONLY by encounters.ts moveEncounter, in the same transaction as
 * transition() — the instance is the arbiter, this column is the read model.
 */
export const opdEncounters = pgTable(
  "opd_encounters",
  {
    id: text("id").primaryKey(),
    // The human-facing visit number — `V2608250147` (kernel/episodes/series.ts). ONE PER
    // ENCOUNTER, INCLUDING SAME-DAY RE-ENTRY: a patient sent back through the queue after lab
    // results re-enters on a new opd_queue_entries row that REUSES the token, and this encounter
    // — with this number — is still the visit those results belong to. Minting a second number
    // there would attach the result to a visit that never ordered it.
    visitNo: text("visit_no").notNull(),
    patientId: text("patient_id").notNull().references(() => patients.id), // canonical id at open; merged-loser history is found via listMergedLoserIds
    type: text("type").notNull().default("opd"),
    status: text("status").notNull().default("registered"), // opd_visit states: registered | waiting | in_consultation | awaiting_results | completed | abandoned
    workflowInstanceId: text("workflow_instance_id").notNull(), // workflow_instances.id — plain text (see header)
    departmentId: text("department_id").references(() => opdDepartments.id),
    doctorId: text("doctor_id").references(() => opdDoctors.id),
    appointmentId: text("appointment_id").references(() => opdAppointments.id),
    serviceDate: date("service_date", { mode: "string" }).notNull(),
    visitType: text("visit_type").notNull(), // 'new' | 'revisit' | 'renewal' — auto-detected at open (visit-type.ts); Plan 08's fee branch
    intendedPayer: text("intended_payer").notNull().default("self"), // 'self' | 'tpa' | 'pmjay' | 'corporate' (§6)
    referralSource: text("referral_source"), // 'self' | 'internal_doctor' | 'external_rmp' | 'camp' | 'other' — attribution capture (§6); Plan 09 uses it
    referrerName: text("referrer_name"),
    /**
     * OWNER RULING 2026-09-24 (money) — THE VISIT AN INTERNAL REFERRAL OPENED, AND FROM WHICH VISIT.
     * Set ONLY by `referInternally` (opd/referral.ts); no route body carries it. Its presence makes
     * this visit the anchor of a 7-day free window in THIS department (visit-type.ts). It is not
     * `referralSource = 'internal_doctor'`: the desk picks that from a list for attribution, and a
     * dropdown the clerk sets must not be the thing that waives a fee.
     */
    referredFromEncounterId: text("referred_from_encounter_id"),
    /**
     * ═══ FD-7 T9 / OWNER RULING R4 — THE CHANNEL-PARTNER SLIP, GIVEN A HOME ═══
     *
     * `attributionCode` was a per-request parameter and nothing else — handed to `feeQuote` and to
     * `issueInvoice` on every call and stored nowhere in between. `charge-rules.ts` says in its own
     * comment that "the clerk attaches the slip during registration, long before billing is opened",
     * and there was no column for it to be attached TO, so the cashier had to re-type it or lose it.
     *
     * ON THE ENCOUNTER rather than the patient, because a slip is ONE PER VISIT (V6). It is the CODE
     * as presented, not a foreign key: `attribution_ids` is the partner's own issue book, the code
     * may be typed before anyone has looked it up, and billing is the surface that validates the
     * code binds to this patient (RC-2 review MAJOR 5). Storing an unvalidated string here and
     * validating it where the money is decided keeps the desk fast and the guard in one place.
     */
    attributionCode: text("attribution_code"),
    /**
     * ═══ FD-32 — PAY BEFORE VITALS, AND THE DOOR THAT OPENS ANYWAY (OWNER RULING 2026-09-13) ═══
     *
     * Owner: *"No patient should reach vitals desk until he has paid. However, in case of emergency
     * or VIP patient, the front desk could enable the patient to bypass the billing with a warning
     * sign/disclaimer/notification on each desk where the patient goes."*
     *
     * So the guard is not a lock — it is a door with a named person's hand on it. `feeBypassBy` is
     * that person, `feeBypassReason` is what they typed, and neither is nullable-by-accident: the
     * bypass exists only where all three are set together.
     *
     * TWO DOORS WRITE THESE COLUMNS, AND ONLY TWO (owner ruling 2026-09-20): the front desk's
     * `POST /opd/visits/:id/fee-bypass`, where a clerk types the sentence, and the vitals bay's
     * emergency save, which stamps a fixed one in the nurse's name rather than put a text box
     * between a collapsing patient and their first BP. First writer wins in both.
     *
     * ON THE ENCOUNTER AND NOT ON A CONFIG FLAG, deliberately. A hospital-wide "skip billing" switch
     * is a switch somebody leaves on; this is per-visit, per-patient, and carries the name of the
     * person who opened it to every desk downstream. The marker the owner asked for on the vitals
     * bay, the consultation and the OPD Order Desk is rendered FROM THESE COLUMNS, so the warning
     * and the authority that created it can never drift apart.
     *
     * It does NOT mean "free". The fee is still owed and the bill is still raised; what was waived
     * is the ORDER of the two, which is why nothing here touches the ledger.
     */
    feeBypassBy: text("fee_bypass_by"),
    feeBypassReason: text("fee_bypass_reason"),
    feeBypassAt: timestamp("fee_bypass_at", { withTimezone: true }),
    /**
     * ═══ THE DOCTOR'S DOOR, AND IT IS A DIFFERENT DOOR (OWNER RULING 2026-09-20) ═══
     *
     * Owner: *"the emergency at the bay doesn't open the doctor's door. It waits for bill to be paid
     * until doctor opens the token from his dashboard manually … once the bill is paid then the
     * token automatically moves to the display board in the queue towards the doctor consultation."*
     *
     * So an unsettled token WAITS — held out of the callable queue and off the public board — and
     * exactly two things release it: the money arriving (derived, never stored: `feeStatus` flips
     * the moment the ledger does), or the doctor deciding to see the patient anyway. These three
     * columns are that second thing, and they are SEPARATE from `feeBypass*` on purpose: FD-32's
     * waiver opens the vitals bay, this opens the consulting room, and one column serving both
     * would make a nurse's emergency into a doctor's decision nobody made.
     *
     * The reason is mandatory for the same reason the clerk's is: "emergency" and "the chairman's
     * guest" are different facts with different consequences, and only a sentence can tell them
     * apart. First writer wins; the fee stays owed either way.
     */
    consultFeeOverrideBy: text("consult_fee_override_by"),
    consultFeeOverrideReason: text("consult_fee_override_reason"),
    consultFeeOverrideAt: timestamp("consult_fee_override_at", { withTimezone: true }),
    /**
     * ═══ THE PATIENT'S OWN WORDS, AS TOLD AT THE FRONT DESK (owner, 2026-09-23) ═══
     *
     * Owner: *"If the patient has given his chief complaint on the front desk, the system will carry
     * the chief complain on the doctors desk too so that the patient doesn't have to repeat the same
     * chief complaint."* Desk One has asked "what brings them in?" since FD-8, but only to rank
     * departments — the answer was thrown away the moment the visit opened.
     *
     * KEPT APART FROM `chiefComplaint`, deliberately (D15). That column is the DOCTOR's entry; this
     * is what a clerk typed, exactly as typed, with whose hands and when. The consult seeds its tags
     * from it, but seeding is the doctor's act, so the record always says who said what. Written
     * once, at open, from the acting user on the SERVER — the client never names the author.
     */
    deskComplaint: text("desk_complaint"),
    deskComplaintBy: text("desk_complaint_by"),
    deskComplaintAt: timestamp("desk_complaint_at", { withTimezone: true }),
    // Consultation record (T7) — nullable until the doctor writes it.
    chiefComplaint: text("chief_complaint"),
    diagnosis: text("diagnosis"),
    icd10Code: text("icd10_code"), // §11.19-E fix 31: capturable at consult, not only at MRD coding
    advice: text("advice"),
    admissionAdvised: boolean("admission_advised").notNull().default(false),
    /**
     * PLAN 07d T5 / DD4 — **ADVISED TESTS, WHICH ARE ADVICE AND NOT AN ORDER.**
     *
     * `AdvisedTest[]`: the priced services a doctor selected during the consultation, each carrying
     * the price AS OF THE MOMENT OF ADVICE. It creates no order, books no sample and returns no
     * result — there is no lab or radiology module in this system, no order table, no result table
     * and no accession (measured, §2). What it is instead is the thing an Indian hospital actually
     * does before a LIMS lands: the doctor writes the tests on the slip with what they cost, the
     * patient takes it to the counter, and somebody bills them.
     *
     * ═══ THE PRICE IS COPIED, NOT REFERENCED, AND THAT IS THE DECISION ═══
     *
     * A price stored beside the service id is a snapshot; a price looked up at print time is
     * whatever the tariff says today. E-9 is explicit that the slip carries the AS-OF date and the
     * counter reprices — so the snapshot is what makes the printed sheet honest about being a
     * quotation from a particular afternoon rather than a promise.
     *
     * A COLUMN, NOT A TABLE. DD7 forbids new tables and this respects it: the purpose of that rule
     * is to stop this phase building the ordering pipeline that belongs to Plan 17, and a list of
     * names and prices on the encounter is the opposite of an order. It is also what makes the
     * DEMAND SIGNAL real — DD4 says the selections tell Plan 17 which tests to carry first, and a
     * selection that was never persisted tells nobody anything.
     */
    advisedTests: jsonb("advised_tests"),
    /**
     * ═══ CONSULT V2 (owner, 2026-09-23) — THE SECTIONS THE DOCTOR'S SCREEN WAS MISSING ═══
     *
     * Examination, treatment and two notes, written by the same `saveConsultNote` path as the
     * complaint and the diagnosis — so the same treating-doctor and in_consultation guards hold, and
     * autosave covers them. `examination` is `{ group: 'general'|'systemic'|'local', text }[]`;
     * `treatment` is the procedures and non-drug care given in the room, as text.
     *
     * `doctorNote` is part of the clinical record; `internalComment` is for staff and the next doctor.
     * NEITHER is printed: the Rx print reads its own fields and never these.
     *
     * `diagnosisKind` says whether the diagnoses are provisional or final. Null = not said.
     *
     * `rxStockChoices` is D14: when the pharmacy had none of a medicine and the screen offered an
     * alternative, what was offered and what the doctor kept — `{ offeredMedicineId, keptMedicineId,
     * chosen: 'swap'|'keep', at }[]`. An audit of the offer, never a gate on the prescription.
     */
    examination: jsonb("examination"),
    treatment: jsonb("treatment"),
    doctorNote: text("doctor_note"),
    internalComment: text("internal_comment"),
    diagnosisKind: text("diagnosis_kind"),
    rxStockChoices: jsonb("rx_stock_choices"),
    /**
     * ═══ THE PRESCRIPTION BEING WRITTEN, NOT YET ISSUED (consult walk 2026-09-28, defect A) ═══
     *
     * The editor's rows as the doctor left them — `{ drug, dose, route, frequency, durationDays,
     * instructions, noSubstitution, medicineId?, eye?, taper? }[]`, possibly incomplete — saved by the
     * consult note's own path (treating doctor, in_consultation, the edit lease) so a reload, a second
     * tab or a lease takeover finds them. NULL = nothing unissued. It is NOT a prescription: nothing
     * downstream reads it (the pharmacy, the print, FHIR and the QR all read `opd_prescriptions`), and
     * it is not the scribe's transcription (`opd_prescription_drafts`), which a desk may issue.
     */
    rxDraft: jsonb("rx_draft"),
    /**
     * ═══ D17 — ONE TAB EDITS AT A TIME (owner, 2026-09-23) ═══
     *
     * A doctor may open a patient in a new browser tab. Two tabs writing the same note would each
     * autosave over the other, so the consultation carries an EDIT LEASE: the tab holding
     * `editLeaseToken` until `editLeaseUntil` edits, every other tab is read-only and offers "Take over
     * editing here". A lease is a heartbeat, not a lock — it lapses by itself when the tab closes.
     * Every takeover is appended to `editTakeovers` (`{ by, at, fromToken }[]`) and never removed.
     */
    editLeaseToken: text("edit_lease_token"),
    editLeaseBy: text("edit_lease_by"),
    editLeaseUntil: timestamp("edit_lease_until", { withTimezone: true }),
    editTakeovers: jsonb("edit_takeovers"),
    /**
     * ═══ THE LAYOUT THIS VISIT WAS STARTED UNDER (board `Profiles`; 01-CONSULT-ENGINE.md §3, D1) ═══
     *
     * *"Changes apply to new visits only."* `startConsultation` stamps the ids of the department
     * default and the doctor's overlay in force at that moment (`modules/opd/layout.ts`), and the
     * visit's consult reads THOSE versions for the rest of its life. Null means no row of that scope
     * existed then — the base layout. Plain columns, written once, never rewritten.
     */
    layoutDefaultId: text("layout_default_id").references(() => opdConsultLayouts.id),
    layoutOverlayId: text("layout_overlay_id").references(() => opdConsultLayouts.id),
    referralTo: text("referral_to"),
    referralNote: text("referral_note"),
    followUpDays: integer("follow_up_days"), // stamped at completion: config default or an extension value
    followUpExtended: boolean("follow_up_extended").notNull().default(false),
    dangerFlagged: boolean("danger_flagged").notNull().default(false), // set by vitals; never auto-cleared in Plan 07
    consultStartedAt: timestamp("consult_started_at", { withTimezone: true }),
    consultCompletedAt: timestamp("consult_completed_at", { withTimezone: true }),
    /**
     * ═══ CONSULTED ON PAPER (owner ruling 2026-10-06) ═══
     *
     * Some doctors write on paper and never open the dashboard, so a patient they have seen would
     * sit "waiting" all day. The slip desk filing the photographed prescription, or the desk scribe
     * typing it, closes the visit. `completed_via` is null for a completion the doctor made on the
     * screen and `'paper'` for this one; the three columns beside it say on whose word, when, and
     * on what evidence (`'slip_photo'` → a `patient_documents.id`, `'transcription'` → an
     * `opd_prescriptions.id` or, for tests alone, the encounter's own id).
     *
     * The doctor's look is OPTIONAL and never holds the patient: `paper_confirmed_*` records it when
     * it happens. A supervisor who finds the wrong visit was closed reopens it with a reason
     * (`paper_reopen*`), which clears `completed_via` and puts the patient back in the line.
     */
    completedVia: text("completed_via"),
    paperCompletedBy: text("paper_completed_by"),
    paperCompletedAt: timestamp("paper_completed_at", { withTimezone: true }),
    paperEvidenceKind: text("paper_evidence_kind"),
    paperEvidenceId: text("paper_evidence_id"),
    paperConfirmedBy: text("paper_confirmed_by"),
    paperConfirmedAt: timestamp("paper_confirmed_at", { withTimezone: true }),
    paperReopenedBy: text("paper_reopened_by"),
    paperReopenedAt: timestamp("paper_reopened_at", { withTimezone: true }),
    paperReopenReason: text("paper_reopen_reason"),
    /**
     * ═══ THE PATIENT DID NOT COME — A GUARDIAN BROUGHT THE REPORTS (owner 2026-10-07) ═══
     *
     * A revisit where a relative or attendant comes alone to show the doctor the reports. There is
     * nobody to weigh, so the vitals bay or the front desk marks it and the visit goes straight to
     * the doctor's line (`patient-absent.ts`). Who said so and when (`_by`, `_at`), and who came
     * (`_relation`, one of a fixed list, and an optional `_name`). All four null on every other visit.
     */
    patientAbsentBy: text("patient_absent_by"),
    patientAbsentAt: timestamp("patient_absent_at", { withTimezone: true }),
    patientAbsentRelation: text("patient_absent_relation"),
    patientAbsentName: text("patient_absent_name"),
    // TELE-CALL (owner 2026-10-09). `consult_mode` says how the doctor sees this patient; a tele
    // visit is opened by the system at its slot, once the desk has been paid, and is closed only
    // after the doctor records that they spoke. The outcome columns are the doctor's two answers.
    consultMode: text("consult_mode").notNull().default("in_person"), // 'in_person' | 'tele'
    teleCallStartedAt: timestamp("tele_call_started_at", { withTimezone: true }),
    teleOutcome: text("tele_outcome"), // null | 'spoke' | 'no_answer'
    teleOutcomeAt: timestamp("tele_outcome_at", { withTimezone: true }),
    teleOutcomeBy: text("tele_outcome_by"),
    teleNoAnswerCount: integer("tele_no_answer_count").notNull().default(0),
    /**
     * App home round 2 (owner 2026-10-07, decision 0043) — "ASK THE DESK TO RE-CHECK". The doctor
     * read what the desk typed from their paper and a line is wrong or unclear: they send it back
     * with a reason instead of retyping it. Open while `asked_at` is set and `done_at` is not; the
     * desk's next save (or its own "re-checked") closes it. Never holds the patient or the pharmacy.
     */
    paperRecheckAskedBy: text("paper_recheck_asked_by"),
    paperRecheckAskedAt: timestamp("paper_recheck_asked_at", { withTimezone: true }),
    paperRecheckReason: text("paper_recheck_reason"),
    paperRecheckDoneBy: text("paper_recheck_done_by"),
    paperRecheckDoneAt: timestamp("paper_recheck_done_at", { withTimezone: true }),
    paperRecheckDoneNote: text("paper_recheck_done_note"),
    abandonedAt: timestamp("abandoned_at", { withTimezone: true }),
    abandonReason: text("abandon_reason"),
    /**
     * MEDICAL CAMPS #1156 (decision 0103) — the camp pass this visit used, if any. The pass made the
     * visit a free `revisit` (`opd/visit-pass.ts`); billing reads this column so a pass visit is never
     * charged, even if a revisit fee is priced later. ONE live visit per pass is the partial unique
     * index below; a visit that ends `abandoned` drops out of it, which is how the pass is given back.
     */
    visitPassId: text("visit_pass_id").references(() => opdVisitPasses.id),
    openedBy: text("opened_by").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * PLAN 07c T8 / DD13 — THE COMPOSITE `(actor, date)` INDEX THE PER-PERSON BRIEF NEEDS.
     *
     * Measured at kickoff: this table had NO index on its actor column, alone or paired with a
     * date, and neither did any of the other seven a brief touches. Every "what did I do" query was
     * a sequential scan, and at 2,000 visits/day a six-month window is millions of rows. The nightly
     * roll (`user_day_facts`) is what keeps the long windows off the primary tables — this index is
     * what keeps the ROLL itself cheap, since it runs once per active user per night.
     */
    index("opd_encounters_opened_by_date_idx").on(t.openedBy, t.serviceDate),
    // Visit-type detection: newest completed consult of this patient in this department.
    uniqueIndex("opd_encounters_visit_no_ux").on(t.visitNo),
    index("opd_encounters_patient_dept_completed_idx").on(t.patientId, t.departmentId, t.consultCompletedAt),
    // Extension cap: this doctor's extended completions in an IST month.
    index("opd_encounters_doctor_completed_idx").on(t.doctorId, t.consultCompletedAt),
    index("opd_encounters_doctor_date_idx").on(t.doctorId, t.serviceDate),
    index("opd_encounters_patient_opened_idx").on(t.patientId, t.openedAt),
    index("opd_encounters_status_idx").on(t.status),
    // E0.6 — the copilot's name mask reads the day's patients on every ask (kernel/copilot/names.ts).
    index("opd_encounters_service_date_idx").on(t.serviceDate),
    check("opd_encounters_diagnosis_kind_ck", sql`${t.diagnosisKind} is null or ${t.diagnosisKind} in ('provisional', 'final')`),
    uniqueIndex("opd_encounters_visit_pass_live_ux").on(t.visitPassId)
      .where(sql`${t.visitPassId} is not null and ${t.status} <> 'abandoned'`),
  ],
);

/**
 * MEDICAL CAMPS #1156 (decision 0103) — A FREE-VISIT PASS. One consult in any OPD department, free,
 * inside `[valid_from, valid_to]`. OPD owns it because OPD owns the free visit it grants, as it owns
 * the internal-referral window; `modules/camps` issues it through opd's index (`source = 'camp'`,
 * `source_ref` = the camp). Only `appointment_id` is ever set later; "used" is DERIVED from the live visit
 * that names it (`opd_encounters.visit_pass_id`), so a visit that is abandoned gives the pass back
 * without a write here.
 */
export const opdVisitPasses = pgTable(
  "opd_visit_passes",
  {
    id: text("id").primaryKey(),
    /** Printed on the card and read out on the phone: 8 characters, no 0/O/1/I, shown as XXXX-XXXX. */
    code: text("code").notNull(),
    patientId: text("patient_id").notNull().references(() => patients.id),
    source: text("source").notNull(), // 'camp'
    sourceRef: text("source_ref").notNull(), // the camp's id
    doctorId: text("doctor_id").references(() => opdDoctors.id), // the doctor the card names
    appointmentId: text("appointment_id"), // the slot booked with it, if any
    validFrom: timestamp("valid_from", { withTimezone: true }).notNull(),
    validTo: timestamp("valid_to", { withTimezone: true }).notNull(),
    issuedBy: text("issued_by").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("opd_visit_passes_code_ux").on(t.code),
    index("opd_visit_passes_patient_idx").on(t.patientId),
    index("opd_visit_passes_source_idx").on(t.source, t.sourceRef),
    check("opd_visit_passes_window_ck", sql`${t.validTo} > ${t.validFrom}`),
    check("opd_visit_passes_source_ck", sql`${t.source} in ('camp')`),
  ],
);

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE COMPLAINT VOCABULARY — MANY PHRASINGS, ONE MEANING, AND THE DOCTOR'S WORDS UNTOUCHED
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Owner, 2026-09-14: *"how are we tackling 'chest pain', 'pain in chest', 'tight chest', 'heavy
 * chest', 'seene me dard', 'chhaati me dard'? Are we mapping different phrases with common meaning?
 * And is our system learning vocabulary of doctor?"*
 *
 * Measured before any of this: the answer was NO to both. The suggester read 64 English strings
 * built at module load from `knowledge.json` — zero Devanagari, zero romanised Hindi, no synonyms —
 * and nothing ever wrote to it. A doctor typing `seene me dard` five hundred times got no
 * suggestion on the five hundred and first.
 *
 * ═══ THE SHAPE IS THE ONE THIS LANE HAS USED THREE TIMES ═══
 *
 * Diagnosis keeps the doctor's words AND an ICD-10 code. An allergy keeps the words and an allergen
 * class. A prescription line keeps the words and a medicine id. In every case the free text is what
 * is stored and shown, and the code is what a machine may reason about. A complaint gets the same
 * treatment: `opd_encounters.chief_complaint` still holds exactly what the doctor typed — nothing
 * here changes that, and `TagField`'s law is untouched — and a CONCEPT is what the syndrome matcher
 * and the worklist read.
 *
 * ═══ THE CONCEPT IS NOT STORED ON THE ENCOUNTER, AND THAT IS DELIBERATE ═══
 *
 * It is RESOLVED from the term wherever it is needed. Storing it would freeze a mapping that is
 * still being learnt: map `seene me dard` next month and every note written before it would
 * silently disagree with every note written after. Resolution at read time means a mapping improves
 * the past as well as the future, which is what a vocabulary that is still growing requires.
 */
export const opdComplaintConcepts = pgTable(
  "opd_complaint_concepts",
  {
    /** A stable key, e.g. `chest_pain`. Referenced by terms and by nothing that a doctor types. */
    key: text("key").primaryKey(),
    /** What a human calls it on the mapping screen. Never shown in place of the doctor's words. */
    label: text("label").notNull(),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

/**
 * One surface form. `chest pain`, `seene me dard` and `सीने में दर्द` are three rows of one concept.
 *
 * ═══ ROMANISED HINDI IS STORED, NOT TRANSLITERATED ═══
 *
 * There is no standard romanisation: `seene`, `sine` and `seenay` are all things a doctor types,
 * and an algorithm that mapped one would miss the others while inventing forms nobody uses. So each
 * spelling is a ROW, and the ones that matter are discovered from what doctors actually type
 * (`opd_complaint_term_usage`) rather than imagined in advance.
 */
export const opdComplaintTerms = pgTable(
  "opd_complaint_terms",
  {
    id: text("id").primaryKey(),
    conceptKey: text("concept_key").notNull().references(() => opdComplaintConcepts.key),
    term: text("term").notNull(),
    /** `en` | `hi` (Devanagari) | `hinglish` (Hindi in Latin letters). Shown on the mapping screen. */
    script: text("script").notNull(),
    /** `seed` — shipped; `mapped` — a human mapped it off the worklist. Never a machine alone. */
    source: text("source").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /** One surface form means ONE thing. Two concepts claiming `cough` is a coin toss at every keystroke. */
    uniqueIndex("opd_complaint_terms_term_ux").using("btree", sql`lower(${t.term})`),
    index("opd_complaint_terms_concept_idx").on(t.conceptKey),
    check("opd_complaint_terms_script_ck", sql`${t.script} in ('en', 'hi', 'hinglish')`),
    check("opd_complaint_terms_source_ck", sql`${t.source} in ('seed', 'mapped')`),
  ],
);

/**
 * ═══ WHAT THIS HOSPITAL ACTUALLY TYPES — THE LEARNING, AND IT NEEDS NO MODEL ═══
 *
 * `curation.ts` already states the philosophy this tree believes in: *the prescribing stream is the
 * worklist* — coverage grows along the path of actual use rather than by somebody trying to type an
 * entire pharmacopoeia in. The same move here. Every complaint tag on a COMPLETED consultation is
 * counted, and the suggester ranks by it.
 *
 * Two things follow, and the second is the one that answers the owner's question:
 *
 *   · A phrase a doctor uses is offered back to them, whether or not anyone has mapped it. That is
 *     the vocabulary learning, with no NLP at all — `seene me dard` is suggested on the 51st use
 *     because it was used fifty times, not because a machine understood it.
 *   · The most-used terms with NO concept become a ranked worklist. The synonym sets then grow from
 *     real use, most-frequent first, exactly as `unresolvedTop` grows the formulary.
 *
 * COUNTED ON COMPLETION, ONCE. The note autosaves on every blur, so counting there would inflate a
 * phrase by however many times the doctor tabbed out of the box. A completed consultation happens
 * once per encounter and is the honest unit.
 */
export const opdComplaintTermUsage = pgTable(
  "opd_complaint_term_usage",
  {
    /** Lower-cased surface form, exactly as the doctor committed it apart from case. */
    term: text("term").notNull(),
    /** Whose habit this is. The hospital's total is the sum across doctors. */
    doctorId: text("doctor_id").notNull().references(() => opdDoctors.id),
    uses: integer("uses").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.term, t.doctorId] }),
    /** The worklist reads "most used across the hospital", which is this index. */
    index("opd_complaint_term_usage_uses_idx").on(t.uses),
  ],
);

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE ADVICE LIBRARY — THE ONE FIELD THE PATIENT READS
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Owner's own idea, 2026-09-14: *"a prefilled template saved as a module."* Every other field on
 * the consult screen is read by staff. Advice is read by the patient, at home, tomorrow morning —
 * it prints on the e-Rx (`rx-print.tsx`) — and that is what shapes this table.
 *
 * ═══ WHO OWNS A TEMPLATE: THE HOSPITAL, AND ALSO EACH DOCTOR ═══
 *
 * Owner ruling: a shared library with the doctor's own favourites floated to the top. So
 * `owner_user_id` is NULL for a hospital row and the doctor's id for their own — one table, two
 * scopes, and the list a doctor sees is their rows first and then everyone's. A per-doctor-only
 * design was rejected for a measured reason and not a taste: the list is empty on day one and
 * every new doctor starts cold.
 *
 * ═══ BOTH SCRIPTS ARE STORED; THE DOCTOR CHOOSES WHICH ONE GOES ON THE SLIP ═══
 *
 * Owner ruling: *"Doctor chooses the language per template"* — each template offers its English and
 * its Hindi side by side and tapping inserts only the one tapped. So both live on the row and
 * NEITHER is a translation performed at print time.
 *
 * The i18n layer cannot help here and it is worth being exact about why: `rx.advice` translates the
 * LABEL, and `encounter.advice` is printed verbatim as the value. A patient who reads only
 * Devanagari gets nothing from a translated label above English prose. The script has to be in the
 * stored string, which is why it is in this table.
 *
 * Either column may be null and at least one must not be: a doctor's own template may be written
 * in one script only, and a half-filled row is more useful than no row. The field then offers one
 * button instead of two. What is refused is a row with no text in either script.
 */
export const opdAdviceTemplates = pgTable(
  "opd_advice_templates",
  {
    id: text("id").primaryKey(),
    /** NULL = the hospital's shared library. Otherwise the `users.id` who saved it. */
    ownerUserId: text("owner_user_id"),
    /** The short label on the chip — what the doctor scans for, never what is printed. */
    title: text("title").notNull(),
    /**
     * ═══ THE TYPED KEYWORD, AND WHY IT MUST NOT START INSIDE A WORD ═══
     *
     * Owner, 2026-09-14, asked for Raycast-style snippets: type `;rest` in the advice box and the
     * template expands where the caret is. Null for a template that is only ever TAPPED, which
     * every seeded row is.
     *
     * Expansion fires WHILE THE DOCTOR TYPES, so a keyword of `rest` would detonate inside "rest
     * and fluids", "arrest" and "restrict". `keywordProblem` (web `lib/snippets.ts`) requires a
     * leading `;`, `/` or `\` and the service refuses anything else — the check is on both sides
     * because the browser's is a courtesy and this one is the rule.
     *
     * Unique per owner, case-folded: two of a doctor's own snippets answering to `;uri` is a
     * coin toss about which one expands, and the doctor would never find out which.
     */
    keyword: text("keyword"),
    /**
     * BOTH ARE NULLABLE AND AT LEAST ONE MUST BE PRESENT — see the CHECK below.
     *
     * The first cut had `text_en NOT NULL`, which quietly asserted that every template is written
     * in English first. A doctor who writes their advice in Hindi — for a field the PATIENT reads,
     * in a hospital where most patients read Devanagari — would have had it stored in the English
     * column and offered back under an "English" button. The column would have been lying about
     * its own contents, and nothing would ever have said so.
     */
    textEn: text("text_en"),
    textHi: text("text_hi"),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /** The list is read as "mine, then the hospital's", which is this index in that order. */
    index("opd_advice_templates_owner_idx").on(t.ownerUserId, t.title),
    /** A template with no text at all is not a template. One script is enough; none is not. */
    check("opd_advice_templates_text_ck", sql`${t.textEn} is not null or ${t.textHi} is not null`),
    /**
     * One keyword per owner, case-folded, and NULLs do not collide — Postgres treats them as
     * distinct, which is what lets every tapped-only template leave the column empty.
     */
    uniqueIndex("opd_advice_templates_keyword_ux")
      .on(t.ownerUserId, sql`lower(${t.keyword})`)
      .where(sql`${t.keyword} is not null`),
  ],
);

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE DIAGNOSES OF ONE ENCOUNTER — ONE ROW EACH, AND EACH ONE KEEPS ITS OWN CODE
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Owner, 2026-09-14: the diagnosis field takes SEVERAL tags — a primary diagnosis and the
 * comorbidities beside it, which is how an OPD note actually reads ("Acute URI · Type 2 DM · HTN").
 *
 * ═══ WHY THIS IS A TABLE WHEN CHIEF COMPLAINT IS NOT ═══
 *
 * `TagField` deliberately changed no schema for chief complaint: the tags join with " · " into the
 * column that was already there, and nothing downstream — the print, the e-Rx, the timeline, the
 * MRD coder's screen — learns a new shape. That works because a complaint is only ever WORDS.
 *
 * A diagnosis is words AND A CODE, and the two must stay married. Three tags of which the second
 * and third carry codes cannot be stored as two parallel " · " strings: the moment one tag is
 * free-typed the lists are different lengths and every reader has to guess the pairing. That is
 * the parallel-array defect this tree keeps finding, and here it would put one patient's ICD-10
 * code against another patient's diagnosis on a claim.
 *
 * So the structured truth lives here, one row per diagnosis, `seq` in the order the doctor wrote
 * them — and `opd_encounters.diagnosis` / `.icd10_code` are still written as the de-normalised
 * DISPLAY values, so every existing reader is untouched. Normalise for the data, de-normalise for
 * the document: the reader that needs the pairing joins this table, and the print does not have to.
 *
 * ═══ NO FOREIGN KEY TO `icd10_codes`, ON PURPOSE ═══
 *
 * `icd10_code` is nullable and unconstrained. A doctor may write a diagnosis this catalogue has
 * never heard of — the same law the drug field keeps — and a reference table able to REFUSE one
 * would turn a foreign standard's coverage into a clinical constraint. Null is the ordinary case
 * for a free-typed tag, not an error.
 */
export const opdEncounterDiagnoses = pgTable(
  "opd_encounter_diagnoses",
  {
    encounterId: text("encounter_id").notNull().references(() => opdEncounters.id),
    /** 0-based, the order the doctor committed them. `seq` 0 is the primary diagnosis. */
    seq: integer("seq").notNull(),
    /** EXACTLY what the doctor committed — the field never rewrites the doctor's words. */
    text: text("text").notNull(),
    /** The catalogue code when the tag was PICKED; null when it was typed. */
    icd10Code: text("icd10_code"),
    /**
     * WHICH EYE — 'od' | 'os' | 'ou' (board "Ophthal", 2026-09-23: "each eye-code asks which eye").
     * ICD-10 has no laterality, so the eye lives beside the code. Written only when `isEyeCode`
     * (`@hmis/contracts`) says the code is an eye code; null for every other code whatever the
     * client sent, and null on an eye code the doctor has not yet placed — not a gate (no ruling).
     */
    laterality: text("laterality"),
    /**
     * Where the committed diagnosis came from (decision 0050, P0): typed, picked from search, a
     * suggestion tapped, a spoken note, or the desk's reading of the paper. Null on every row written
     * before, and whenever the client did not say — learning then counts it as typed.
     */
    source: text("source"),
  },
  (t) => [
    primaryKey({ columns: [t.encounterId, t.seq] }),
    check("opd_encounter_diagnoses_source_ck", sql`${t.source} is null or ${t.source} in ('typed', 'search', 'suggested', 'voice', 'paper')`),
    check("opd_encounter_diagnoses_laterality_ck", sql`${t.laterality} is null or ${t.laterality} in ('od', 'os', 'ou')`),
    /** MRD and every claim count by code, so the code is the one thing read across encounters. */
    index("opd_encounter_diagnoses_code_idx").on(t.icd10Code),
  ],
);


/** Queue rows. seq is the arrival order (bigserial — never the ULID id). One live row per encounter at a time. */
export const opdQueueEntries = pgTable(
  "opd_queue_entries",
  {
    id: text("id").primaryKey(),
    seq: bigserial("seq", { mode: "number" }),
    sessionId: text("session_id").notNull().references(() => opdQueueSessions.id),
    encounterId: text("encounter_id").notNull().references(() => opdEncounters.id),
    tokenNo: integer("token_no").notNull(), // per doctor-day; a re-entry row REUSES the token
    kind: text("kind").notNull(), // 'appointment' | 'walk_in'
    appointmentAt: timestamp("appointment_at", { withTimezone: true }), // slot_start for appointments; null for walk-ins
    status: text("status").notNull(), // 'waiting_vitals' | 'waiting' | 'called' | 'in_consult' | 'done' | 'left' | 'transferred' | 'cancelled'
    danger: boolean("danger").notNull().default(false), // class 0
    reEntry: boolean("re_entry").notNull().default(false), // class 1 (same-day return with results)
    perk: boolean("perk").notNull().default(false), // E-32 hook — Plan 09 sets it; never true in Plan 07
    eligibleAt: timestamp("eligible_at", { withTimezone: true }), // set when the row becomes 'waiting' (and reset on a skip)
    calledAt: timestamp("called_at", { withTimezone: true }),
    callCount: integer("call_count").notNull().default(0),
    skips: integer("skips").notNull().default(0),
    doneAt: timestamp("done_at", { withTimezone: true }),
    /**
     * ═══ THE PARKED CONSULTATION — the patient who stepped out mid-consultation ═══
     *
     * Owner, 2026-09-13: *"in between the patient decide to stop and he gets outside for 15
     * minutes … I need to have an option to park that patient on dashboard and call next patient."*
     *
     * Set when the doctor parks; null the rest of the time. **NOT A `status` VALUE, for the same
     * reason `bench_state` is not one** (D3, above): the row must stay `in_consult`, because that
     * is the value every callable filter in this module already excludes and the value that keeps
     * the encounter's own workflow state at `in_consultation` — a parked patient's half-written
     * note, prescription and vitals stay exactly where the doctor left them, and resuming is one
     * column write rather than a second consultation.
     *
     * It is what separates "with the doctor now" from "held aside, gone for a cup of tea", and
     * before it the two were the same row: the doctor called the next token, the previous patient
     * stayed `in_consult` and **no screen rendered `in_consult` rows at all**, so a patient who had
     * been half-seen vanished from the hall with their visit still open.
     *
     * `parked_by` is plain text and no FK — this file's header rule for actor columns.
     */
    parkedAt: timestamp("parked_at", { withTimezone: true }),
    parkedBy: text("parked_by"),
    /**
     * ═══ THE SKIP, AND WHY IT NOW SAYS WHAT IT WAS FOR ═══
     *
     * Owner, 2026-09-13: *"doctors do not have any input box or pre-identified reason to select as
     * a reason to why the doctor has to skip the patient … it should be auditable. right?"*
     *
     * It should, and it was not. `skips` counted and `queue.skipped` recorded WHO and WHEN, and the
     * one question a skip exists to answer — why is this patient not being seen — was recorded
     * nowhere. Measured the same day in the owner's own data: one patient reached the three-skip cap
     * and left the queue with her visit still `waiting`, and no row in this database could say
     * whether she had gone to pay a bill or gone home.
     *
     * `skip_reason` is a CODED value from `SKIP_REASONS` (queue.ts) and never free text, for the
     * reason `unlock_reason` is: a coded reason can be counted, and "how many patients missed their
     * turn because billing was slow" is a question a hospital gets to ask. `skip_note` is the free
     * text that rides beside it, mandatory only under `other`.
     *
     * `pre_skip_eligible_at` IS THE UNDO, and it is the whole reason this is four columns and not
     * two. A skip moves `eligible_at` to now — that is what losing your turn MEANS here — so an undo
     * that did not restore it would hand the patient back a place at the end of the queue and call
     * it a correction. The column holds the turn the patient had before the most recent skip; one
     * undo restores it, and a second has nothing left to restore and says so.
     */
    skipReason: text("skip_reason"),
    skipNote: text("skip_note"),
    skippedAt: timestamp("skipped_at", { withTimezone: true }),
    skippedBy: text("skipped_by"),
    preSkipEligibleAt: timestamp("pre_skip_eligible_at", { withTimezone: true }),
    /**
     * ═══ VD-1 T1 / D3 — THE BENCH, AND WHY IT IS NOT A STATUS ═══
     *
     * `null` | `'resting'` | `'away'`. Where a patient physically is between arriving at the bay
     * and having her vitals taken: on the rest chairs for a five-minute recheck, or stepped out
     * with her turn held.
     *
     * **THESE ARE NOT `status` VALUES AND NOT WORKFLOW STATES, AND BOTH halves matter.** Not
     * `status`, because the row must stay `waiting_vitals` — that is the value `listQueue`'s
     * callable filter excludes, and a resting patient who became callable is exactly the accident
     * this seat exists to prevent. Not a workflow state, because `opd_visit` is a **Class A**
     * definition (`workflow-def.ts`): a new state costs owner + medical-superintendent two-key
     * approval and a definition version, and the engine gates its transitions on ROLE KEYS rather
     * than permissions, so the bay's sub-states would have to be re-granted as definition data to
     * say something the queue already knows.
     *
     * The turn is held by the `seq` the row already has. Coming back from `away` is one column
     * write and no re-queue, which is the whole point: *"her turn was held, not lost."*
     */
    benchState: text("bench_state"),
    /** When a `resting` patient is due back. The recall lives on the bench in peripheral vision — a rest timer in a drawer is a forgotten patient. */
    recallAt: timestamp("recall_at", { withTimezone: true }),
    /**
     * ═══ VD-1 T1 / D4 — THE ESCALATION, AND THE ONE THING CANCEL MOVES ═══
     *
     * `'none' | 'recheck_demanded' | 'escalated' | 'cancelled'`. The danger protocol the owner
     * ruled on 31-Aug: ONE danger reading only demands the other arm now; a DOUBLE-CONFIRMED one
     * lets the agent set queue class 0 by itself, with ten seconds to cancel at the desk.
     *
     * **THIS IS A QUEUE FACT AND `opd_encounters.danger_flagged` IS A CLINICAL FACT, AND THE
     * SEPARATION IS THE WHOLE DESIGN.** Shipped behaviour flags danger on the first reading and
     * bumps the class with it, in one boolean, forever — so a cancel that had to move that boolean
     * would either be theatre (the next save re-raises it) or would delete a patient-safety flag.
     * It does neither: `danger_flagged` and the `vitals.danger_flagged` event fire on every danger
     * reading exactly as they do today, and what cancel reverts is `danger` on THIS row — whether
     * the board reorders and the doctor is called now. The doctor still gets the flag and both
     * takes. The signed-off autonomy ladder is the authority: *"ASKS (never alone): anything that
     * downgrades urgency."* The agent bumps; only a person un-bumps, with their name on it.
     *
     * `escalated_at` is the window, and it is a STORED INSTANT rather than a server timer (D8): a
     * `setTimeout` is lost on restart and unobservable in a test, while `escalated_at + 10s` is a
     * comparison any reader can make and any clock can fake. The countdown is the screen's.
     */
    escalation: text("escalation").notNull().default("none"),
    escalatedAt: timestamp("escalated_at", { withTimezone: true }),
    /** The class the entry held before the bump, so cancel restores rather than guesses. */
    escalatedFromClass: integer("escalated_from_class"),
    /** Who cancelled. Plain text, no FK — this file's header rule. Null while the escalation stands. */
    escalationBy: text("escalation_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("opd_queue_entries_session_status_idx").on(t.sessionId, t.status),
    index("opd_queue_entries_encounter_idx").on(t.encounterId),
  ],
);

export const opdVitals = pgTable(
  "opd_vitals",
  {
    id: text("id").primaryKey(),
    encounterId: text("encounter_id").notNull().references(() => opdEncounters.id),
    patientId: text("patient_id").notNull().references(() => patients.id),
    heightCm: doublePrecision("height_cm"),
    weightKg: doublePrecision("weight_kg"), // §11.8: the pediatric weight context — required under 18
    sbp: integer("sbp"),
    dbp: integer("dbp"),
    pulse: integer("pulse"),
    rr: integer("rr"),
    spo2: integer("spo2"),
    tempC: doublePrecision("temp_c"),
    /**
     * OWNER 2026-10-08 — finger-prick capillary glucose in mg/dL (a whole number, 20–600) and WHEN it
     * was taken: 'fasting' | 'random' | 'after_food'. Both null or both set (`checkGlucose`). Not
     * ranged, not flagged: a clinical threshold is an owner ruling not yet made.
     */
    glucoseMgDl: integer("glucose_mg_dl"),
    glucoseTiming: text("glucose_timing"),
    notes: text("notes"),
    ageYearsAtRecord: integer("age_years_at_record"), // null when DOB unknown (adult band applied)
    band: text("band").notNull(), // 'infant' | 'child_1_5' | 'child_6_12' | 'adult'
    dangerFlags: jsonb("danger_flags").notNull(), // DangerFlag[] — [] when normal
    /**
     * ═══ VD-1 T1 / D1 — THE READING, AND WHY THE SCALARS ABOVE DO NOT MOVE ═══
     *
     * The scalar columns above hold ONE number per vital, which is everything the shipped desk
     * could say. The Bay One seat's atom is a **reading**: a value with a SOURCE (the nurse typed
     * it, a serial device sent it, she counted it for fifteen seconds), sometimes a SECOND TAKE
     * after five minutes on the rest chairs, and sometimes a value that was seen and deliberately
     * NOT put on the chart.
     *
     * `readings` carries that, keyed by vital: `{ takes: [...], source, held?: [...], note? }`.
     * `takes` holds every take in order; `held` holds values the sanity gates refused to chart
     * (T2's 45 % SpO₂); `note` holds the old value beside an unlocked carry-forward.
     *
     * **THE SCALARS KEEP THE OPERATIVE TAKE — THE LAST ONE — AND THAT IS THE DECISION.** Four
     * readers select these columns today (`vitals.ts`, `encounters.ts`, `history.ts`,
     * `prescriptions.ts`), the e-Rx prints `vitals[vitals.length - 1]`, and `evaluateVitals`
     * ranges over them. Storing the pair here instead of beside them would have required editing
     * all four to stay correct; storing it beside them requires editing none, and a reader that
     * has never heard of `readings` still prints the number the doctor should act on. After a
     * rest-and-recheck that is the SECOND reading, which is the clinically operative one — and
     * the first is not lost, it is in `takes`.
     *
     * **THE PAIR IS NEVER AVERAGED AND NEVER OVERWRITTEN.** That is the owner's DECIDED line, and
     * here it is a property of storage rather than of anybody's discipline: an average has nowhere
     * to be written, because `takes` is a list and the scalar is one of its members.
     */
    readings: jsonb("readings").notNull().default(sql`'{}'::jsonb`),
    /**
     * VD-1 T1 / D5 — MUAC (mid-upper-arm circumference), required under six and meaningless over
     * it. It is a first-class vital rather than a note because it is the ₹160 tape that finds
     * starvation: its SAM / MAM / green bands are `opd_config` data, and a number kept in prose
     * cannot be banded, trended or flagged.
     */
    muacCm: doublePrecision("muac_cm"),
    /**
     * VD-1 T1 — the questions asked at the bench and their answers: BP medicine taken this
     * morning, fasting, just climbed the stairs. `{ key, question, answer }[]`. They ride the
     * encounter to the doctor because a systolic of 158 means one thing after four flights of
     * stairs and another thing at rest, and the person who knows which is the one holding the cuff.
     */
    contextChips: jsonb("context_chips").notNull().default(sql`'[]'::jsonb`),
    /**
     * VD-1 T1 / D7 — the keys NOT measured today, carried forward from the last recorded reading.
     * Stored rather than derived because it is a claim about PROVENANCE: "this height is from
     * March" is a different fact from "this height is 151", and only the first one can be audited.
     * T2's lock refuses a different number for a carried key without a preset unlock reason.
     */
    carriedForward: jsonb("carried_forward").notNull().default(sql`'[]'::jsonb`),
    /**
     * ═══ VD-1 T1 / D2 — AN AMENDMENT IS THE NEXT ROW, NEVER AN EDIT ═══
     *
     * The owner ruled that a saved chart is amendable at this desk. This is the LIMS pattern,
     * inherited rather than re-derived — `lab_results.supersedes_result_id` and
     * `lab_reports.prior_version_id`, whose own header says *"there is no edit endpoint and there
     * must not be one"*.
     *
     * **AND IT IS WHAT SEPARATES AN AMENDMENT FROM A PAIR.** Both produce "two readings", and
     * nothing could tell them apart if both were rows. A rest-and-recheck pair is ONE row with two
     * takes; a correction is a NEW row naming its predecessor, whose `status` becomes
     * `superseded`. The field-level trail the owner ruled — old value, actor, clock — is the DIFF
     * between the two versions, computed at read time. There is no second audit table, because a
     * trail that can disagree with the record is worse than no trail.
     */
    supersedesVitalsId: text("supersedes_vitals_id"),
    amendmentReason: text("amendment_reason"),
    status: text("status").notNull().default("active"), // 'active' | 'superseded'
    /**
     * VD-1 T1 / D11 — a declared emergency save: BP + pulse + SpO₂ only, the rest of the required
     * set waived. DECLARED, never inferred from the numbers — a nurse decides a patient is
     * crashing, and a system that guessed would sometimes guess in the direction of accepting a
     * half-filled chart for somebody who was merely frightened.
     */
    emergency: boolean("emergency").notNull().default(false),
    recordedBy: text("recorded_by").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * PLAN 07c T8 / DD13 — THE COMPOSITE `(actor, date)` INDEX THE PER-PERSON BRIEF NEEDS.
     *
     * Measured at kickoff: this table had NO index on its actor column, alone or paired with a
     * date, and neither did any of the other seven a brief touches. Every "what did I do" query was
     * a sequential scan, and at 2,000 visits/day a six-month window is millions of rows. The nightly
     * roll (`user_day_facts`) is what keeps the long windows off the primary tables — this index is
     * what keeps the ROLL itself cheap, since it runs once per active user per night.
     */
    index("opd_vitals_recorded_by_at_idx").on(t.recordedBy, t.recordedAt),
    index("opd_vitals_encounter_idx").on(t.encounterId),
    index("opd_vitals_patient_idx").on(t.patientId),
  ],
);

/** Versioned per encounter; a re-issue supersedes. document is a FHIR-shaped Bundle (fhir.ts). */
export const opdPrescriptions = pgTable(
  "opd_prescriptions",
  {
    id: text("id").primaryKey(),
    encounterId: text("encounter_id").notNull().references(() => opdEncounters.id),
    patientId: text("patient_id").notNull().references(() => patients.id),
    /**
     * The HOSPITAL prescriber of record. NULL only for a paper prescription an OUTSIDE doctor wrote,
     * entered at the pharmacy desk (owner, 2026-09-30): then the three `outside_prescriber_*` columns
     * below carry who wrote it, and `opd_prescriptions_prescriber_ck` makes one of the two mandatory.
     */
    doctorId: text("doctor_id").references(() => opdDoctors.id),
    /**
     * ═══ 2026-09-30 — AN OUTSIDE DOCTOR'S PAPER PRESCRIPTION, AT THE PHARMACY DESK (OWNER) ═══
     *
     * Rule 65(3) asks the H1 register for the prescriber's name, registration number and address;
     * an outside doctor is on no master of ours, so the prescription row is where they are recorded.
     * Set only by `issuePharmacyPaperPrescription` with an outside prescriber; always with
     * `transcribed_by` (the pharmacist typed it).
     */
    outsidePrescriberName: text("outside_prescriber_name"),
    outsidePrescriberRegNo: text("outside_prescriber_reg_no"),
    outsidePrescriberAddress: text("outside_prescriber_address"),
    version: integer("version").notNull(), // 1, 2, … per encounter (allocated under a FOR UPDATE of the encounter row)
    lines: jsonb("lines").notNull(), // RxLine[]
    document: jsonb("document").notNull(), // FHIR Bundle
    allergyOverrides: jsonb("allergy_overrides").notNull(), // AllergyOverride[] — [] when none
    /**
     * PLAN 16a close remediation (independent review C4) — THE REASONS ARE THE RECORD.
     *
     * A doctor who prescribes through a SEVERE interaction is required to type why. Until these two
     * columns existed that justification lived only in the request body: length-checked, counted on
     * the KPI event, and then dropped. There was no medico-legal record of the decision and no way
     * to recover it — while `allergy_overrides` beside it kept exactly that record for the milder
     * warning. Both default to `[]` for every row written before this migration.
     */
    interactionOverrides: jsonb("interaction_overrides").notNull().default(sql`'[]'::jsonb`),
    duplicateOverrides: jsonb("duplicate_overrides").notNull().default(sql`'[]'::jsonb`),
    /**
     * P24 — and the same law for the fourth axis. A doctor who prescribes a drug this patient's
     * recorded DISEASE forbids types why, and that reason is the record: it says a clinician saw
     * the diagnosis, weighed it, and decided anyway. Defaults to `[]` like its two neighbours.
     */
    drugDiseaseOverrides: jsonb("drug_disease_overrides").notNull().default(sql`'[]'::jsonb`),
    /**
     * #621 — the fifth axis, the same law: a doctor who prescribes through a renal dose warning (a
     * reviewed band the patient's eGFR reaches, or no eGFR within 90 days) types why, naming the
     * generic. `{ lineIndex, genericId, reason }[]`; `[]` when none.
     */
    renalOverrides: jsonb("renal_overrides").notNull().default(sql`'[]'::jsonb`),
    status: text("status").notNull().default("active"), // 'active' | 'superseded'
    /**
     * ═══ FD-31 — TYPED FROM A PAPER SLIP, AND BY WHOM (OWNER RULING 2026-09-12) ═══
     *
     * NULL is the ordinary prescription: the treating doctor entered it themselves and `issued_by`
     * is that doctor. NON-NULL means the OPD Order Desk typed it off a slip the doctor signed in
     * pen — `doctor_id` is still the prescriber of record, because the doctor DID prescribe; what
     * changed is only who operated the keyboard.
     *
     * A COLUMN AND NOT A DERIVED PREDICATE. "Transcribed" could be computed as `issued_by` not
     * matching the doctor's user id, but that is a join and a comparison at every reader, and the
     * pharmacy's bill gate must not depend on getting it right — one reader with the predicate
     * inverted would bill a transcription as if a doctor had keyed it. The precedent is one module
     * over: `orders.ordering_clinician_id` is a separate column from `ordered_by_id` for exactly
     * this reason, and its comment says so ("a nurse keying a consultant's verbal order is the
     * normal case").
     */
    transcribedBy: text("transcribed_by"),
    issuedBy: text("issued_by").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * PLAN 07c T8 / DD13 — THE COMPOSITE `(actor, date)` INDEX THE PER-PERSON BRIEF NEEDS.
     *
     * Measured at kickoff: this table had NO index on its actor column, alone or paired with a
     * date, and neither did any of the other seven a brief touches. Every "what did I do" query was
     * a sequential scan, and at 2,000 visits/day a six-month window is millions of rows. The nightly
     * roll (`user_day_facts`) is what keeps the long windows off the primary tables — this index is
     * what keeps the ROLL itself cheap, since it runs once per active user per night.
     */
    index("opd_prescriptions_issued_by_at_idx").on(t.issuedBy, t.issuedAt),
    uniqueIndex("opd_prescriptions_encounter_version_ux").on(t.encounterId, t.version),
    index("opd_prescriptions_patient_idx").on(t.patientId),
    check("opd_prescriptions_prescriber_ck", sql`(${t.doctorId} is not null) <> (${t.outsidePrescriberName} is not null)`),
    check("opd_prescriptions_outside_transcribed_ck", sql`${t.outsidePrescriberName} is null or ${t.transcribedBy} is not null`),
  ],
);

/**
 * ═══ THE PAPER SLIP, TRANSCRIBED — AND INERT UNTIL A DOCTOR TOUCHES IT ═══
 *
 * Owner ruling, 2026-09-12: *"Go with draft then confirm, doctor taps to issue."*
 *
 * The problem it answers, in the owner's words: *"doctors have so tight schedule that they fail to
 * enter his observation on the operating system. They just write manually by pen on the
 * prescription slip."* A scribe at the OPD door transcribes what the doctor wrote; the doctor
 * issues it.
 *
 * ═══ WHY THIS IS A SEPARATE TABLE AND NOT A `status` ON `opd_prescriptions` ═══
 *
 * Because a draft must be UNREACHABLE by everything downstream, and a status column is a filter
 * that every reader has to remember. `pharmacy/queue.ts` enqueues a dispense from an
 * `opd_prescriptions` row; `verify.ts` loads one by id; the FHIR bundle, the QR and the printed
 * sheet all read that table. A draft sharing it would be one forgotten `WHERE status <> 'draft'`
 * away from being dispensed — and the forgetting would be silent. Here there is no such clause to
 * forget: nothing downstream joins this table at all, and a draft becomes real only by passing
 * through `issuePrescription`, which is where `requireTreatingDoctor` and every safety check live.
 *
 * ═══ NO `doctor_id` COLUMN, DELIBERATELY ═══
 *
 * A draft names no prescriber. The prescriber is decided at ISSUE time and only by the encounter's
 * own treating doctor being the actor — storing an intended one here would be a claim the scribe
 * is not authorised to make, and it would be the first stone of an on-behalf path. The encounter
 * already says whose patient this is.
 */
export const opdPrescriptionDrafts = pgTable(
  "opd_prescription_drafts",
  {
    id: text("id").primaryKey(),
    encounterId: text("encounter_id").notNull().references(() => opdEncounters.id),
    patientId: text("patient_id").notNull().references(() => patients.id),
    /** RxLine[] — the SAME shape `opd_prescriptions.lines` carries, so issuing is a hand-off. */
    lines: jsonb("lines").notNull(),
    /** What the scribe could not read, or what the doctor should look at. Free text, never a line. */
    note: text("note"),
    /** 'pending' | 'issued' | 'discarded'. One PENDING row per encounter (partial unique index). */
    status: text("status").notNull().default("pending"),
    draftedBy: text("drafted_by").notNull(),
    draftedAt: timestamp("drafted_at", { withTimezone: true }).notNull().defaultNow(),
    /** The doctor who issued or discarded it, and when. Null while pending. */
    resolvedBy: text("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    /**
     * The prescription this draft became. The whole medico-legal chain — *typed by Priya, issued by
     * Dr Rao* — is recoverable from here, which is why `opd_prescriptions` needs no new column:
     * `issued_by` there is the DOCTOR (it always was), and `drafted_by` here is the scribe.
     */
    issuedPrescriptionId: text("issued_prescription_id"),
    /**
     * Owner ruling 2026-10-06 — LINES HELD FOR THE DOCTOR. When the desk scribe types a paper
     * prescription and a line raises a hard warning (an allergy, a severe interaction, a repeated
     * salt, a contraindication), the scribe may not clear it: the clean lines are issued and the
     * rest wait HERE, as the pending draft, with the warnings that held them. Null on an ordinary
     * FD-30 draft. `HeldAlert[]` (`modules/opd/paper-consult.ts`).
     */
    heldAlerts: jsonb("held_alerts"),
  },
  (t) => [
    /**
     * ONE PENDING DRAFT PER ENCOUNTER, enforced by the database rather than by a read-then-write.
     * Two scribes at one door, or a double submit, would otherwise leave two pending slips and the
     * doctor would issue whichever they happened to be shown.
     */
    uniqueIndex("opd_rx_drafts_pending_ux").on(t.encounterId).where(sql`status = 'pending'`),
    index("opd_rx_drafts_patient_idx").on(t.patientId),
    index("opd_rx_drafts_drafted_by_at_idx").on(t.draftedBy, t.draftedAt),
  ],
);

/**
 * ═══ THE PATIENT REMINDER — A STICKY NOTE THAT OUTLIVES THE VISIT (Consult v2, 2026-09-23) ═══
 *
 * "Prefers generic medicines", "hard of hearing, speak slowly": something every doctor who opens this
 * patient should see, on every visit, until somebody clears it. It belongs to the PATIENT, not to an
 * encounter, which is why it is a table and not a column. One ACTIVE reminder per patient (the partial
 * unique index): setting a new one clears the old one in the same transaction, so there is never a
 * question of which of two notes is current. Nothing is deleted — a cleared row keeps who cleared it.
 */
export const opdPatientReminders = pgTable(
  "opd_patient_reminders",
  {
    id: text("id").primaryKey(),
    patientId: text("patient_id").notNull().references(() => patients.id),
    text: text("text").notNull(),
    setBy: text("set_by").notNull(),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
    clearedBy: text("cleared_by"),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("opd_patient_reminders_active_ux").on(t.patientId).where(sql`cleared_at is null`),
  ],
);

/**
 * ═══ THE CONSULT ENGINE'S VISIT RECORD (01-CONSULT-ENGINE.md §3; D1, D7) ═══
 *
 * One row per SAVE of one section of one visit — the ophthalmology vision grid, the slit lamp, the
 * IOP, the glasses prescription. The section's DEFINITION lives in code (`modules/opd/sections.ts`)
 * under a key and a version, and the row stores the version it was filled under, so a later change
 * to the grid never rewrites how an old visit reads or prints (D1).
 *
 * APPEND-ONLY (D7). A correction is a new row whose `supersedes_id` names the one it replaces; the
 * current value is the row nothing supersedes. Who wrote it and when is on every row, so the
 * optometrist's vision test and the doctor's slit lamp keep their own authors.
 */
export const opdSectionRecords = pgTable(
  "opd_section_records",
  {
    id: text("id").primaryKey(),
    encounterId: text("encounter_id").notNull().references(() => opdEncounters.id),
    patientId: text("patient_id").notNull().references(() => patients.id),
    sectionKey: text("section_key").notNull(),
    sectionVersion: integer("section_version").notNull(),
    body: jsonb("body").notNull(),
    /** 'typed' today; 'template' | 'agent-draft' | 'work-up' arrive with the engine's later slices (§3). */
    source: text("source").notNull().default("typed"),
    authorId: text("author_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    supersedesId: text("supersedes_id"),
  },
  (t) => [
    index("opd_section_records_encounter_idx").on(t.encounterId, t.sectionKey),
    index("opd_section_records_patient_idx").on(t.patientId, t.sectionKey),
    /** One live row per section per visit: a row can be superseded once, never forked. */
    uniqueIndex("opd_section_records_supersedes_ux").on(t.supersedesId).where(sql`supersedes_id is not null`),
    /** …and one ROOT per section per visit, so two first saves racing cannot both become current. */
    uniqueIndex("opd_section_records_root_ux").on(t.encounterId, t.sectionKey).where(sql`supersedes_id is null`),
    check("opd_section_records_version_ck", sql`${t.sectionVersion} > 0`),
  ],
);

/**
 * ═══ THE CONSULT LAYOUT — DEPARTMENT DEFAULT AND DOCTOR OVERLAY (board `Profiles`; 01-CONSULT-ENGINE.md §3, D1) ═══
 *
 * Which consult sections a department's screen shows, in what order, and which are mandatory
 * (`doctor_id` null — the admin's default), and each doctor's own order and hidden sections within
 * those bounds (`doctor_id` set — the overlay). The body is validated by ONE pure resolver
 * (`modules/opd/layout.ts`) that the routes and the tests share.
 *
 * APPEND-ONLY AND VERSIONED. Every save is a new row, `version` one more than the scope's last; the
 * current layout is the highest version, and the audit list is the rows themselves, diffed pairwise
 * on read — no prose is stored. An encounter stamps the ids it started under, so an old visit keeps
 * reading in its own version.
 */
export const opdConsultLayouts = pgTable(
  "opd_consult_layouts",
  {
    id: text("id").primaryKey(),
    departmentId: text("department_id").notNull().references(() => opdDepartments.id),
    doctorId: text("doctor_id").references(() => opdDoctors.id),
    version: integer("version").notNull(),
    body: jsonb("body").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    /** One version number per scope: the department default… */
    uniqueIndex("opd_consult_layouts_default_ux").on(t.departmentId, t.version).where(sql`doctor_id is null`),
    /** …and each doctor's overlay in that department. Two racing saves cannot both become version N. */
    uniqueIndex("opd_consult_layouts_overlay_ux").on(t.departmentId, t.doctorId, t.version).where(sql`doctor_id is not null`),
    check("opd_consult_layouts_version_ck", sql`${t.version} > 0`),
  ],
);

/**
 * PHONE CONSULT (decision 0048, owner 2026-10-07) — "My sets" and the hospital's starter sets.
 *
 * A set is a bundle a doctor adds in one tap: medicine lines, tests, advice. It holds NO patient
 * data — it is the doctor's habit about a condition, like an advice template. Applying one only
 * fills the screen; every line then goes through the visit's own checks for THAT patient.
 *
 *   · `scope = 'doctor'`     — one doctor's own (`owner_user_id` set, `department_id` null). Live at once.
 *   · `scope = 'department'` — the hospital's starter list for one OPD department. It is shown to
 *     nobody until that department's unit head has SIGNED it (`signed_by`, `signed_at`); an edit
 *     after signing is a new unsigned row state (the service clears the signature).
 *
 * A controlled medicine (Schedule H1, Schedule X, an NDPS moiety) is never stored in a set — the
 * service refuses it; this table carries no trace of one.
 */
export const opdRxSets = pgTable(
  "opd_rx_sets",
  {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    ownerUserId: text("owner_user_id"),
    departmentId: text("department_id").references(() => opdDepartments.id),
    name: text("name").notNull(),
    /** `{ lines, tests, advice, reviewDays }` — validated by `modules/opd/rx-sets.ts` on every write. */
    body: jsonb("body").notNull(),
    signedBy: text("signed_by"),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check("opd_rx_sets_scope_ck", sql`${t.scope} in ('doctor', 'department')`),
    check("opd_rx_sets_owner_ck", sql`(${t.scope} = 'doctor' and ${t.ownerUserId} is not null and ${t.departmentId} is null) or (${t.scope} = 'department' and ${t.departmentId} is not null and ${t.ownerUserId} is null)`),
    check("opd_rx_sets_signed_ck", sql`(${t.signedBy} is null) = (${t.signedAt} is null)`),
    index("opd_rx_sets_owner_idx").on(t.ownerUserId),
    index("opd_rx_sets_department_idx").on(t.departmentId),
  ],
);

/**
 * PHONE CONSULT — the voice meter. ONE ROW PER SPOKEN NOTE, AND IT HOLDS NO WORDS.
 *
 * The audio is forwarded and dropped; the transcript goes back to the doctor and is stored nowhere
 * by this table. What is kept is what the owner asked to measure in place of a trial: how long the
 * clip was, how long the text was, and — once the doctor saved it — how many characters they had to
 * change. No encounter, no patient: the meter is about the doctor and the model, not about anybody
 * who was in the room.
 */
export const opdVoiceUsage = pgTable(
  "opd_voice_usage",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    /** IST calendar day, 'YYYY-MM-DD'. */
    day: date("day", { mode: "string" }).notNull(),
    model: text("model").notNull(),
    seconds: integer("seconds").notNull(),
    transcriptChars: integer("transcript_chars").notNull(),
    /** Null until the doctor saves (or discards) what was heard. */
    changedChars: integer("changed_chars"),
    keptChars: integer("kept_chars"),
    ok: boolean("ok").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("opd_voice_usage_user_day_idx").on(t.userId, t.day),
    index("opd_voice_usage_day_idx").on(t.day),
    check("opd_voice_usage_seconds_ck", sql`${t.seconds} >= 0`),
  ],
);

/** PHONE CONSULT — the voice switches, one row (`id = 'main'`). Absent ⇒ the shipped defaults. */
export const opdVoiceSettings = pgTable(
  "opd_voice_settings",
  {
    id: text("id").primaryKey(),
    enabled: boolean("enabled").notNull().default(true),
    /**
     * The second switch (decision 0049's review): "did you mean", the doctor's most-used diagnoses
     * and the suggested tests. Off ⇒ the phone offers nothing it worked out; typing and search stay.
     */
    suggestionsEnabled: boolean("suggestions_enabled").notNull().default(true),
    model: text("model").notNull().default("gpt-4o-transcribe"),
    /** Minutes of audio the whole hospital may send in one IST day. */
    dailyMinutesCap: integer("daily_minutes_cap").notNull().default(120),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check("opd_voice_settings_model_ck", sql`${t.model} in ('gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'whisper-1')`),
    check("opd_voice_settings_cap_ck", sql`${t.dailyMinutesCap} >= 0 and ${t.dailyMinutesCap} <= 6000`),
  ],
);

/**
 * PHONE CONSULT — LOOK-ALIKE / SOUND-ALIKE MEDICINE NAMES. A pair of lower-case name stems
 * ("hydroxyzine", "hydralazine"): when the doctor picks a medicine whose name or moiety starts with
 * one, the phone asks "X — not Y?" and takes a second tap. `reviewedBy` null ⇒ the pair came from
 * the shipped standard list and no pharmacist of this hospital has confirmed it; it still asks.
 */
export const opdLasaPairs = pgTable(
  "opd_lasa_pairs",
  {
    id: text("id").primaryKey(),
    nameA: text("name_a").notNull(),
    nameB: text("name_b").notNull(),
    active: boolean("active").notNull().default(true),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("opd_lasa_pairs_pair_uq").on(t.nameA, t.nameB),
    check("opd_lasa_pairs_order_ck", sql`${t.nameA} < ${t.nameB} and ${t.nameA} = lower(${t.nameA}) and ${t.nameB} = lower(${t.nameB})`),
    check("opd_lasa_pairs_reviewed_ck", sql`(${t.reviewedBy} is null) = (${t.reviewedAt} is null)`),
  ],
);

/**
 * SPEC #613 — THE PHARMACIST'S ABBREVIATION LIST: "amox" means amoxicillin. One abbreviation names one
 * moiety. The alias pipeline uses a row ONLY when it is active AND signed (`reviewed_by`): the opposite
 * of `opd_lasa_pairs`, which warns while unreviewed, because a list that answers must be stricter than
 * one that only warns. The shipped rows arrive unsigned.
 */
export const opdMedicineAbbreviations = pgTable(
  "opd_medicine_abbreviations",
  {
    id: text("id").primaryKey(),
    abbreviation: text("abbreviation").notNull(),
    moiety: text("moiety").notNull(),
    active: boolean("active").notNull().default(true),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("opd_medicine_abbreviations_abbreviation_uq").on(t.abbreviation),
    check("opd_medicine_abbreviations_lower_ck", sql`${t.abbreviation} = lower(${t.abbreviation}) and ${t.moiety} = lower(${t.moiety}) and ${t.abbreviation} <> ${t.moiety}`),
    check("opd_medicine_abbreviations_reviewed_ck", sql`(${t.reviewedBy} is null) = (${t.reviewedAt} is null)`),
  ],
);

/**
 * PHONE CONSULT — A WORD THAT MATCHED NOTHING. A medicine, test or diagnosis term a doctor typed
 * or spoke that the catalogue could not answer. The TERM only (≤ 60 characters), never a patient,
 * a visit or the sentence around it. It feeds a later alias tool; nothing reads it to decide care.
 */
export const opdTermMisses = pgTable(
  "opd_term_misses",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    term: text("term").notNull(),
    /** Where the match was tried: 'search' (typed) or 'voice' (heard). */
    stage: text("stage").notNull(),
    userId: text("user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("opd_term_misses_kind_term_idx").on(t.kind, t.term),
    check("opd_term_misses_kind_ck", sql`${t.kind} in ('medicine', 'test', 'diagnosis')`),
    check("opd_term_misses_stage_ck", sql`${t.stage} in ('search', 'voice')`),
    check("opd_term_misses_term_ck", sql`char_length(${t.term}) between 2 and 60`),
  ],
);

/**
 * PHONE CONSULT — WHAT BECAME OF A SUGGESTION. One row per offered thing the doctor took
 * ('accepted'), left ('dismissed'), or per thing they wrote with no offer at all ('manual').
 * Kind, source, outcome, doctor, time — no medicine name, no patient.
 */
export const opdSuggestionEvents = pgTable(
  "opd_suggestion_events",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    source: text("source").notNull(),
    outcome: text("outcome").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /*
     * Decision 0050, P0 — THE ONE SUGGESTION LOG. The phone consult's three-column counter (0048)
     * grew into the plan's `cds_suggestion_events` IN PLACE: one table, not two. Every column below
     * is nullable because the rows written before carry none of them. `encounter_id` is the join to
     * what the visit finally held and stays; there is NO patient id here and never a patient's name.
     */
    /** Which screen's suggestion: `consult_web`, `consult_phone`, `scribe`, `desk`. */
    surface: text("surface"),
    doctorId: text("doctor_id"),
    departmentId: text("department_id"),
    encounterId: text("encounter_id"),
    /** `dx:J06`, `tx:viral fever`, `cc:cough+fever` — what the suggestion was FOR. */
    contextKey: text("context_key"),
    /** The item itself: a medicine id or normalised name, an ICD code, a test code, a phrase. */
    itemKey: text("item_key"),
    /** 0-based position on the screen; null for a row that is not about a position. A `shown` row carries its items here. */
    rankShown: integer("rank_shown"),
    items: jsonb("items").$type<string[]>(),
    /** Whose pattern put it there: personal, dept, hospital, starter, alias — null until P1 ranks. */
    sourceLevel: text("source_level"),
    /** One id for the chips drawn together, so a `shown` row and its taps and crosses can be joined. */
    batchId: text("batch_id"),
  },
  (t) => [
    index("opd_suggestion_events_at_idx").on(t.createdAt),
    index("opd_suggestion_events_doctor_item_idx").on(t.userId, t.surface, t.contextKey, t.itemKey, t.createdAt),
    check("opd_suggestion_events_kind_ck", sql`${t.kind} in ('medicine', 'test', 'diagnosis', 'complaint', 'advice', 'dose', 'department', 'alias')`),
    check("opd_suggestion_events_source_ck", sql`${t.source} in ('typed', 'voice', 'search', 'set', 'repeat', 'suggested', 'paper')`),
    check("opd_suggestion_events_outcome_ck", sql`${t.outcome} in ('accepted', 'dismissed', 'manual', 'shown', 'edited')`),
    check("opd_suggestion_events_level_ck", sql`${t.sourceLevel} is null or ${t.sourceLevel} in ('personal', 'dept', 'hospital', 'starter', 'alias')`),
  ],
);

/**
 * Decision 0050, P0 — ONE ROW PER ISSUED PRESCRIPTION LINE, in the shape counting needs. Written
 * INSIDE the issue transaction (`cds-rx-lines.ts`), and for a scribe's transcription the same way: a
 * typed-from-paper line is the doctor's. The prescription document is untouched — this is a copy for
 * arithmetic, not the record. `encounter_id` is here; a patient id is not.
 *
 * A line whose prescriber is not one of this hospital's doctors is not written (nothing to learn).
 */
export const cdsRxLines = pgTable(
  "cds_rx_lines",
  {
    prescriptionId: text("prescription_id").notNull().references(() => opdPrescriptions.id),
    lineIndex: integer("line_index").notNull(),
    encounterId: text("encounter_id").notNull(),
    doctorId: text("doctor_id").notNull(),
    departmentId: text("department_id"),
    serviceDate: date("service_date", { mode: "string" }).notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    /** `dx:J06` when the visit's primary diagnosis is coded, `tx:<words>` when typed, null when none. */
    dxKey: text("dx_key"),
    complaintConcepts: jsonb("complaint_concepts").$type<string[]>().notNull().default([]),
    /** `adult` | `pediatric` — `cds/regimen.ts` `bandFor` on the charted weight, else the age. */
    band: text("band").notNull(),
    medicineId: text("medicine_id"),
    /** The line's drug text, lower-cased and single-spaced: the key when no medicine was picked. */
    drugKey: text("drug_key").notNull(),
    /** Sorted formulary salt ids joined by '+', when the medicine resolved; the moiety set. */
    moietySet: text("moiety_set"),
    doseRaw: text("dose_raw").notNull(),
    doseAmount: doublePrecision("dose_amount"),
    doseUnit: text("dose_unit"),
    frequencyRaw: text("frequency_raw").notNull(),
    /** One of the closed set (`@hmis/contracts` RX_FREQUENCIES) or `other`. */
    frequency: text("frequency").notNull(),
    durationDays: integer("duration_days"),
    route: text("route").notNull(),
    source: text("source"),
    fromSuggestion: boolean("from_suggestion").notNull().default(false),
    /** A safety override was recorded against this line — never learned as a default. */
    hadOverride: boolean("had_override").notNull().default(false),
    /** Typed by the desk from the doctor's paper. Counts as the doctor's line. */
    transcribed: boolean("transcribed").notNull().default(false),
    awareCategory: text("aware_category"),
    scheduleFlag: text("schedule_flag"),
    antimicrobialRestricted: boolean("antimicrobial_restricted").notNull().default(false),
    ndps: boolean("ndps").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.prescriptionId, t.lineIndex] }),
    index("cds_rx_lines_doctor_dx_idx").on(t.doctorId, t.dxKey, t.serviceDate),
    index("cds_rx_lines_dept_dx_idx").on(t.departmentId, t.dxKey, t.serviceDate),
    check("cds_rx_lines_band_ck", sql`${t.band} in ('adult', 'pediatric')`),
    check("cds_rx_lines_frequency_ck", sql`${t.frequency} in ('OD', 'BD', 'TDS', 'QID', 'HS', 'SOS', 'STAT', 'other')`),
  ],
);

/**
 * #614 (plan P3) — ONE ROW PER DESK ROUTING THAT BECAME A VISIT OR AN APPOINTMENT. The desk's
 * department suggestion (`POST /opd/triage`) hands back a `triageId`; the walk-in or the booking
 * carries it, and this row joins what was suggested to where the patient was sent. The LABEL — the
 * department where the visit completed — is read from `opd_encounters` at query time, so a move after
 * the desk is counted where it ended and nothing has to write here at completion.
 *
 * No complaint text and no patient id: the concept set is a sorted list of the hospital's own
 * complaint concept keys, recognised in the MASKED complaint (`desk-routing.ts`).
 */
export const cdsDeskRoutingOutcomes = pgTable(
  "cds_desk_routing_outcomes",
  {
    id: text("id").primaryKey(),
    triageId: text("triage_id").notNull(),
    encounterId: text("encounter_id").references(() => opdEncounters.id),
    appointmentId: text("appointment_id").references(() => opdAppointments.id),
    /** Sorted concept keys joined by '|'; null when the words did not reduce to a usable set. */
    conceptKey: text("concept_key"),
    /** `adult` | `pediatric` | `unknown` — the age the desk sent, cut where `cds/regimen.ts` cuts it. */
    band: text("band").notNull(),
    /** Held out of every learned channel for good: the evaluation set grows from these. */
    holdout: boolean("holdout").notNull(),
    suggested: jsonb("suggested").$type<string[]>().notNull(),
    /** What ranked the suggestion the desk saw: `keywords` | `model` | `prior`. */
    source: text("source").notNull(),
    pickedDepartmentId: text("picked_department_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cds_desk_routing_outcomes_triage_uq").on(t.triageId),
    index("cds_desk_routing_outcomes_concept_idx").on(t.conceptKey),
    check("cds_desk_routing_outcomes_band_ck", sql`${t.band} in ('adult', 'pediatric', 'unknown')`),
    check("cds_desk_routing_outcomes_source_ck", sql`${t.source} in ('keywords', 'model', 'prior')`),
    check("cds_desk_routing_outcomes_link_ck", sql`${t.encounterId} is not null or ${t.appointmentId} is not null`),
  ],
);

/**
 * #614 (plan P3, channels 2 and 3) — ONE ROW PER NIGHTLY BUILD OF WHAT THE DESK'S MODEL IS FED
 * beyond the hand-written department descriptions: a vocabulary TAIL per department and a few
 * EXAMPLES mined from corrections, both keyed by department id, and the evaluation that decided
 * whether they went live (`desk-routing-feed.ts`). The newest row that is not `failed` is what the
 * desk serves: `live` serves its feed, `refused` and `empty` serve the descriptions alone.
 *
 * No patient and no visit is named here. The tail is single words seen at several patients; an
 * example is a masked sentence of at most twelve words that recurred at two or more patients.
 */
export const cdsDeskRoutingFeeds = pgTable(
  "cds_desk_routing_feeds",
  {
    id: text("id").primaryKey(),
    builtAt: timestamp("built_at", { withTimezone: true }).notNull(),
    /** `live` | `refused` | `failed` | `empty`. */
    status: text("status").notNull(),
    /** A closed code: `floor` | `weekly_drop` | `no_chooser` | `provider_failed`; null when live or empty. */
    reason: text("reason"),
    tail: jsonb("tail").$type<Record<string, string[]>>().notNull(),
    examples: jsonb("examples").$type<Record<string, string[]>>().notNull(),
    /** What the triage cache key carries, so a new feed is never answered from an old one. */
    fingerprint: text("fingerprint").notNull(),
    /** Percent right on the 46 fixed cases with the feed, and with the descriptions alone. */
    floorScore: doublePrecision("floor_score"),
    baselineFloorScore: doublePrecision("baseline_floor_score"),
    /** Percent of held-out visits right with the feed; null when there were none. */
    holdoutScore: doublePrecision("holdout_score"),
    holdoutVisits: integer("holdout_visits").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("cds_desk_routing_feeds_built_idx").on(t.builtAt),
    check("cds_desk_routing_feeds_status_ck", sql`${t.status} in ('live', 'refused', 'failed', 'empty')`),
  ],
);

/**
 * Decision 0050, P0 — each doctor's own switch for the suggestions this system draws from counts.
 * ON unless the doctor turns it off (DECIDED: these are the doctor's own patterns handed back, not
 * the copilot's proactive mode of decision 0006).
 *
 * #619 — decision 0006's two toggles live in the same per-doctor row, both OFF by default:
 * `copilot_proactive` (off = the copilot speaks only when asked) and `copilot_draft_prose` (off =
 * retrieve, check and structure only). A flip of `copilot_draft_prose` appends
 * `opd.copilot_draft_prose_set` (`modules/opd/copilot-settings.ts`).
 */
export const cdsDoctorPrefs = pgTable(
  "cds_doctor_prefs",
  {
    userId: text("user_id").primaryKey(),
    suggestionsOn: boolean("suggestions_on").notNull().default(true),
    copilotProactive: boolean("copilot_proactive").notNull().default(false),
    copilotDraftProse: boolean("copilot_draft_prose").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
);

/**
 * Decision 0050, plan §6 / P4 (#615) — A DOCTOR'S RESET WATERMARK, one row per (doctor's user,
 * surface). The doctor's OWN ranking on that surface ignores evidence from before `reset_at`;
 * nothing is deleted — the department's and hospital's counts keep every row, without a name.
 * `complaint_baseline` is for the one surface whose evidence is a running counter
 * (`opd_complaint_term_usage`): the doctor's uses per term at the moment of the reset, subtracted
 * from their own count afterwards. Every other surface reads the timestamp.
 */
export const cdsDoctorLearningResets = pgTable(
  "cds_doctor_learning_resets",
  {
    userId: text("user_id").notNull(),
    surface: text("surface").notNull(),
    resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
    complaintBaseline: jsonb("complaint_baseline").$type<Record<string, number>>().notNull().default({}),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.surface] }),
    check("cds_doctor_learning_resets_surface_ck", sql`${t.surface} in ('complaints', 'diagnoses', 'tests', 'findings', 'hidden')`),
  ],
);

/**
 * Decision 0051 / plan §7a, phase P2 — A LEARNED ALIAS: a term a doctor typed or spoke ("pan forty")
 * and the ONE catalogue medicine an automatic pipeline says it means. No person reviews a row: a
 * chooser picks from formulary candidates, a second model answers one closed question, rules in
 * code check the rest (`modules/opd/alias-pipeline.ts`). There is NO patient and NO visit here —
 * the term, a catalogue id, two models' numbers and closed codes; never free text from a model.
 *
 *   proposed   — something refused (`refusal` says what). Never shown, never read by a search.
 *   suggestion — both models agreed above their lines and every rule passed. Shown as a suggestion only.
 *   trusted    — earned by use (`trustByUse`); demoted — the monthly re-audit took it back;
 *   undone     — the owner's one-tap undo (`undone_by`, `undone_at`).
 *
 * One row per (kind, term): a second target for the same term is a refusal, never a second row.
 * `kind` allows 'complaint' and 'test' for the later uses of the same pattern; only 'medicine' is written.
 */
export const cdsAliases = pgTable(
  "cds_aliases",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    /** Lower-case, NFC, single-spaced. */
    term: text("term").notNull(),
    /**
     * The term with its spoken numbers written as digits ("pan forty" → "pan 40"; `readTerm(term).digits`).
     * What a typed search is compared with, so "pan forty" and "pan 40" find the same nickname. Null on a
     * row written before the search read this table; such a row is simply never found.
     */
    termKey: text("term_key"),
    /** `formulary_medicines.id` — null only on a 'proposed' row whose chooser found no target. */
    medicineId: text("medicine_id"),
    /**
     * #613 — a COMPLAINT alias's target: an existing `opd_complaint_concepts.key` (plain text, as the
     * complaint tables keep it). Null on a medicine alias and on a 'proposed' complaint row with no concept.
     */
    conceptKey: text("concept_key"),
    state: text("state").notNull(),
    /** The VERSIONED model id that chose, and how sure it was. */
    chooserName: text("chooser_name"),
    chooserConfidence: doublePrecision("chooser_confidence"),
    reviewerName: text("reviewer_name"),
    reviewerAnswer: text("reviewer_answer"),
    reviewerProbability: doublePrecision("reviewer_probability"),
    reasonCode: text("reason_code"),
    /** 'pass', the first rule that refused, or 'not_run' when there was no target to check. */
    ruleResult: text("rule_result").notNull(),
    /** Why the row is only 'proposed' — the first thing in the pipeline that said no. Null on a live row. */
    refusal: text("refusal"),
    /** The target has a look-alike neighbour: a screen must ask for a second tap before using it. */
    lasaGuard: boolean("lasa_guard").notNull().default(false),
    distinctDoctors: integer("distinct_doctors").notNull().default(0),
    taps: integer("taps").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    /** When the pipeline (or the re-audit) last checked this row. */
    auditedAt: timestamp("audited_at", { withTimezone: true }),
    undoneBy: text("undone_by"),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("cds_aliases_kind_term_uq").on(t.kind, t.term),
    index("cds_aliases_state_idx").on(t.state),
    index("cds_aliases_term_key_idx").on(t.termKey),
    check("cds_aliases_kind_ck", sql`${t.kind} in ('medicine', 'complaint', 'test')`),
    check("cds_aliases_term_ck", sql`char_length(${t.term}) between 2 and 60 and ${t.term} = lower(${t.term})`),
    check("cds_aliases_state_ck", sql`${t.state} in ('proposed', 'suggestion', 'trusted', 'demoted', 'undone')`),
    check("cds_aliases_reviewer_answer_ck", sql`${t.reviewerAnswer} is null or ${t.reviewerAnswer} in ('yes', 'no', 'unsure')`),
    check(
      "cds_aliases_reason_code_ck",
      sql`${t.reasonCode} is null or ${t.reasonCode} in ('name_match', 'strength_match', 'brand_nickname', 'ambiguous_strength', 'ambiguous_form', 'lookalike_risk', 'not_a_medicine')`,
    ),
    check(
      "cds_aliases_rule_result_ck",
      sql`${t.ruleResult} in ('pass', 'not_run', 'multiple_targets', 'strength_mismatch', 'strength_unstated', 'form_mismatch', 'controlled_drug', 'lookalike_conflict', 'same_model')`,
    ),
    check(
      "cds_aliases_refusal_ck",
      sql`${t.refusal} is null or ${t.refusal} in ('identifier_in_term', 'no_candidates', 'chooser_unavailable', 'chooser_none', 'chooser_below_line', 'reviewer_unavailable', 'reviewer_no', 'reviewer_unsure', 'reviewer_below_line', 'multiple_targets', 'strength_mismatch', 'strength_unstated', 'form_mismatch', 'controlled_drug', 'lookalike_conflict', 'same_model')`,
    ),
    /* A row anyone can be SHOWN names its medicine, passed every rule and was refused by nothing. */
    check(
      "cds_aliases_live_ck",
      /*
        #613 — a live COMPLAINT alias names an existing concept and passed its rule; it has no reviewer
        (the closed concept set is the check). A live medicine alias is exactly what it was.
      */
      sql`${t.state} not in ('suggestion', 'trusted') or (${t.ruleResult} = 'pass' and ${t.refusal} is null and ((${t.kind} = 'medicine' and ${t.medicineId} is not null and ${t.reviewerAnswer} = 'yes') or (${t.kind} = 'complaint' and ${t.conceptKey} is not null)))`,
    ),
    /* #613 — a complaint alias never names a medicine, and a medicine alias never names a concept. */
    check("cds_aliases_target_ck", sql`(${t.kind} = 'complaint' and ${t.medicineId} is null) or (${t.kind} <> 'complaint' and ${t.conceptKey} is null)`),
    check("cds_aliases_undone_ck", sql`(${t.undoneBy} is null) = (${t.undoneAt} is null) and ((${t.state} = 'undone') = (${t.undoneAt} is not null))`),
    check("cds_aliases_probabilities_ck", sql`(${t.chooserConfidence} is null or ${t.chooserConfidence} between 0 and 1) and (${t.reviewerProbability} is null or ${t.reviewerProbability} between 0 and 1)`),
  ],
);

/**
 * ═══ HOW LONG PATIENTS WAIT — THE NIGHTLY LEARNING (owner 2026-10-09) ═══
 *
 * "I want a system in place that keeps learning these metrics and show suggestions to improve the
 * metrics based on analysis." Both tables are written only by `modules/opd/flow-learning.ts`, from
 * stored timestamps and fixed rules — never by a model (the owner's standing rule: a model never
 * writes a fact shown as fact). Neither holds a patient or names a member of staff.
 *
 * `opd_flow_baselines` — each department's own rolling numbers (and the hospital's), the last 28 days,
 * per leg, by weekday × hour. `scope` is 'hospital' or an `opd_departments.id` (plain text, house
 * precedent for a derived table). `weekday` 0 = Monday … 6 = Sunday and `hour` 8..20 IST; −1 in
 * either means "every". Replaced whole on each run.
 */
export const opdFlowBaselines = pgTable(
  "opd_flow_baselines",
  {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    leg: text("leg").notNull(),
    weekday: integer("weekday").notNull(),
    hour: integer("hour").notNull(),
    n: integer("n").notNull(),
    medianMin: doublePrecision("median_min"),
    p90Min: doublePrecision("p90_min"),
    windowFrom: date("window_from", { mode: "string" }).notNull(),
    windowTo: date("window_to", { mode: "string" }).notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("opd_flow_baselines_cell_uq").on(t.scope, t.leg, t.weekday, t.hour),
    check("opd_flow_baselines_leg_ck", sql`${t.leg} in ('desk_vitals', 'vitals_doctor', 'desk_doctor', 'consult')`),
    check("opd_flow_baselines_weekday_ck", sql`${t.weekday} between -1 and 6`),
    check("opd_flow_baselines_hour_ck", sql`${t.hour} = -1 or ${t.hour} between 0 and 23`),
  ],
);

/**
 * `opd_flow_findings` — what the rules found, from a CLOSED set of types (`flow-rules.ts`). One OPEN
 * or DISMISSED row per `finding_key` (type · scope · leg · weekday · window); a RESOLVED row is history,
 * and the same pattern coming back opens a new row. "×" (dismiss) and "Tried it" are the only two
 * human acts, by the owner or the Medical Superintendent, each audited as an event.
 */
export const opdFlowFindings = pgTable(
  "opd_flow_findings",
  {
    id: text("id").primaryKey(),
    findingKey: text("finding_key").notNull(),
    type: text("type").notNull(),
    scope: text("scope").notNull(),
    leg: text("leg").notNull(),
    weekday: integer("weekday"),
    hourFrom: integer("hour_from"),
    hourTo: integer("hour_to"),
    observedMin: doublePrecision("observed_min").notNull(),
    baselineMin: doublePrecision("baseline_min").notNull(),
    patients: integer("patients").notNull(),
    minutesLost: integer("minutes_lost").notNull(),
    firstSeen: date("first_seen", { mode: "string" }).notNull(),
    lastSeen: date("last_seen", { mode: "string" }).notNull(),
    state: text("state").notNull().default("open"),
    dismissedBy: text("dismissed_by"),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    /** The observed median when × was pressed — it comes back early only at 20 % worse than this. */
    dismissedObservedMin: doublePrecision("dismissed_observed_min"),
    triedBy: text("tried_by"),
    triedAt: timestamp("tried_at", { withTimezone: true }),
    beforeMedianMin: doublePrecision("before_median_min"),
    afterMedianMin: doublePrecision("after_median_min"),
    resolvedOn: date("resolved_on", { mode: "string" }),
    minutesWon: integer("minutes_won"),
    /** A fixed code the engine writes ('returned', 'returned_worse'); never free text from a model. */
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("opd_flow_findings_live_uq").on(t.findingKey).where(sql`${t.state} <> 'resolved'`),
    index("opd_flow_findings_state_idx").on(t.state),
    check("opd_flow_findings_type_ck", sql`${t.type} in ('bay_peak', 'doctor_start_late', 'dept_outlier', 'week_regression', 'consult_up')`),
    check("opd_flow_findings_state_ck", sql`${t.state} in ('open', 'dismissed', 'resolved')`),
    check("opd_flow_findings_leg_ck", sql`${t.leg} in ('desk_vitals', 'vitals_doctor', 'desk_doctor', 'consult')`),
    check("opd_flow_findings_dismissed_ck", sql`(${t.state} = 'dismissed') = (${t.dismissedAt} is not null) and (${t.dismissedBy} is null) = (${t.dismissedAt} is null)`),
    check("opd_flow_findings_tried_ck", sql`(${t.triedBy} is null) = (${t.triedAt} is null)`),
    check("opd_flow_findings_note_ck", sql`${t.note} is null or ${t.note} in ('returned', 'returned_worse')`),
  ],
);
