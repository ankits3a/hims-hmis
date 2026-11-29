import { sql } from "drizzle-orm";
import {
  bigint, bigserial, boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex,
} from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { roles, users } from "./auth";
import { invoiceLines, invoices } from "./billing";
import { formularyMedicines, formularySalts } from "./formulary";
import { items, purchaseOrders, stockBatches, stockLedger, stockReservations, stockWriteOffs, transfers } from "./materials";
import { opdDoctors, opdEncounters, opdPrescriptions } from "./opd";
import { orderItems, orders } from "./orders";
import { patientAllergies, patients } from "./patients";
import { resources } from "./resources";
import { services } from "./tariff";

/**
 * PLAN 16c T1 — THE OPD DISPENSE COUNTER'S FOUR TABLES.
 *
 * ═══ WHAT IS DELIBERATELY NOT HERE ═══
 *
 * No `pharmacy_batches`, no stock, no movements. Plan 14 §4A.2 ruled ONE stock ledger, in
 * `materials`, and 16c keeps it: a dispense line carries `batch_id`, `reservation_id` and
 * `ledger_entry_id` as REFERENCES into that ledger and writes none of those tables itself. The
 * pick is a reservation the ledger holds, the hand-over is a `consume` row the ledger writes, and
 * the balance is the ledger's to compute. A pharmacy that kept its own copy of the balance would
 * be the exact silent-loss shape Plan 14's close review found and fixed.
 *
 * ═══ THE QUEUE ROW EXISTS BEFORE THE ORDER DOES (D10/D11) ═══
 *
 * A dispense is QUEUED by the `prescription.issued` consumer (or by the first scan of an Rx nobody
 * queued) before a pharmacist has claimed it, and the `medication` order — with its `P` number —
 * is placed AT THE VERIFY (D1 as executed: the counter places it, but only once every line's
 * service is settled by resolution, substitution or decline — T3). So `order_id` and
 * `dispense_no` are nullable, and `pharmacy_dispenses_claimed_has_order_ck` makes "verified
 * without an order" impossible rather than merely unlikely. One live dispense per `(prescription, version)`: the partial unique index
 * below is what makes two counters' concurrent claims collapse to one (T3 A1), and it excludes
 * `cancelled` so a cancelled dispense can be re-queued.
 *
 * ═══ THE H1 REGISTER IS APPEND-ONLY, IN THE DATABASE (R-4) ═══
 *
 * Rule 65(3) of the Drugs and Cosmetics Rules requires a register of every Schedule H1 supply —
 * patient, prescriber, drug, quantity — retained three years and produced to the inspector. It is
 * written at hand-over and never edited: migration `0056` carries a trigger that refuses UPDATE and
 * DELETE on the table outright (the `lab_results_immutable` shape), so there is no edit endpoint
 * and this is why there cannot be one.
 */

const CLOSED_STATUSES = ["queued", "claimed", "verified", "picked", "billed", "handed_over", "cancelled"] as const;
export type PharmacyDispenseStatus = (typeof CLOSED_STATUSES)[number];
export const PHARMACY_DISPENSE_STATUSES = CLOSED_STATUSES;

/**
 * DD3 — a drug item's bridge to the tariff service it is billed as. One row per saleable item;
 * `service_id` is unique because two items billing as one service would make the invoice line's
 * `service_name` a lie about what left the shelf. The service is created by `registerSaleItem`
 * through `tariff/index.ts` in the same transaction (category per S2, `regulated: false` — the
 * law arrives per batch as `capUnitPaise`).
 */
export const pharmacySaleItems = pgTable(
  "pharmacy_sale_items",
  {
    itemId: text("item_id").primaryKey().references(() => items.id),
    serviceId: text("service_id").notNull().references(() => services.id),
    active: boolean("active").notNull().default(true),
    /**
     * OWNER 2026-10-02 — THE STANDING DISCOUNT TO THE PATIENT on this medicine, in basis points off the price
     * the counter charges (1500 = 15%). Zero is "none". It is set by the pharmacy in-charge
     * (`pharmacy.sale_items.discount`) and capped at 25% — the in-charge's own limit under the 2026-09-30
     * ruling; above that a discount is the owner's and is asked bill by bill. Every bill line of this item
     * carries it as its own discount; a larger discount on the same line (the counter's, a member's) wins instead.
     */
    discountBps: integer("discount_bps").notNull().default(0),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pharmacy_sale_items_service_ux").on(t.serviceId),
    check("pharmacy_sale_items_discount_ck", sql`${t.discountBps} between 0 and 2500`),
  ],
);

export const pharmacyDispenses = pgTable(
  "pharmacy_dispenses",
  {
    id: text("id").primaryKey(), // ULID via newId()
    /** The `P` number (EPISODE_SERIES `pharmacy_dispense`), minted with the order at the claim. */
    dispenseNo: text("dispense_no"),
    orderId: text("order_id").references(() => orders.id),
    prescriptionId: text("prescription_id").notNull().references(() => opdPrescriptions.id),
    prescriptionVersion: integer("prescription_version").notNull(),
    patientId: text("patient_id").notNull().references(() => patients.id),
    encounterId: text("encounter_id").notNull().references(() => opdEncounters.id),
    /** The materials store the counter picks from — `PHARM-OPD` (config). A registry resource of kind `store`. */
    storeResourceId: text("store_resource_id").references(() => resources.id),
    status: text("status").notNull().default("queued"),
    /** D8 — the `pharmacy_dispense` definition's instance, started at the claim. Plain text, the `opd_encounters` precedent. */
    workflowInstanceId: text("workflow_instance_id"),
    /** Set when any line is Schedule H/H1: hand-over then needs `pharmacy.dispense.scheduled` (D7). */
    scheduled: boolean("scheduled").notNull().default(false),
    claimedBy: text("claimed_by"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    verifiedBy: text("verified_by"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    pickedBy: text("picked_by"),
    pickedAt: timestamp("picked_at", { withTimezone: true }),
    /**
     * ═══ FD-31 — THE PHARMACIST SAW THE SLIP (OWNER RULING 2026-09-12) ═══
     *
     * Owner: *"the pharmacist will cross confirm the prescription slip (either the photo capture of
     * prescription or physical prescription slip) before generating the medicine bill."*
     *
     * Set only on a dispense whose prescription was TRANSCRIBED (`opd_prescriptions.transcribed_by`
     * is not null). On a doctor-entered Rx there is nothing to cross-confirm — the prescriber
     * operated the keyboard — and demanding the ceremony there would train a pharmacist to click it
     * without looking, which is how a real control becomes a habit. `billDispense` refuses while it
     * is null on a transcribed one; the WINDOW is the bill, per the owner's sentence, not the claim.
     */
    slipConfirmedBy: text("slip_confirmed_by"),
    slipConfirmedAt: timestamp("slip_confirmed_at", { withTimezone: true }),
    invoiceId: text("invoice_id").references(() => invoices.id),
    billedAt: timestamp("billed_at", { withTimezone: true }),
    handedOverBy: text("handed_over_by"),
    handedOverAt: timestamp("handed_over_at", { withTimezone: true }),
    /** D7 — how the person at the window was confirmed for a scheduled hand-over: `token` | `phone_last4` | `collected_by`. */
    identityConfirmedVia: text("identity_confirmed_via"),
    /**
     * Spec #1046 D1 — the third way at a scheduled hand-over: who collected it, as the pharmacist was told.
     * `self` (the patient) or `attendant`, who then has a name and a relation (the list OPD's "Who came?" uses,
     * `GUARDIAN_RELATIONS`). Null on every other hand-over; set together with `identity_confirmed_via = 'collected_by'`.
     */
    collectedBy: text("collected_by"),
    collectorName: text("collector_name"),
    collectorRelation: text("collector_relation"),
    /**
     * Spec #1046 D6 — a BALANCE ticket ("rest tomorrow"): the dispense whose owed quantities this one gives.
     * It holds only the lines the source left owed (`pharmacy_dispense_lines.owed_qty_base`) and runs the
     * normal pipeline. One live balance per source (`pharmacy_dispenses_live_balance_ux`); a balance row is
     * outside `pharmacy_dispenses_live_rx_ux`, so it does not collide with the handed-over source.
     */
    balanceOf: text("balance_of").references((): AnyPgColumn => pharmacyDispenses.id),
    /**
     * Spec #1070 — a remark printed on the bill, set only by a correction after the bill (`bill-correction.ts`), at most
     * 120 characters. The correction row keeps what it was before.
     */
    billRemark: text("bill_remark"),
    cancelledBy: text("cancelled_by"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pharmacy_dispenses_no_ux").on(t.dispenseNo),
    uniqueIndex("pharmacy_dispenses_live_rx_ux")
      .on(t.prescriptionId, t.prescriptionVersion)
      .where(sql`${t.status} <> 'cancelled' and ${t.balanceOf} is null`),
    uniqueIndex("pharmacy_dispenses_live_balance_ux")
      .on(t.balanceOf)
      .where(sql`${t.status} <> 'cancelled' and ${t.balanceOf} is not null`),
    index("pharmacy_dispenses_status_idx").on(t.status, t.createdAt),
    index("pharmacy_dispenses_patient_idx").on(t.patientId),
    index("pharmacy_dispenses_encounter_idx").on(t.encounterId),
    check("pharmacy_dispenses_status_ck", sql`${t.status} in ('queued', 'claimed', 'verified', 'picked', 'billed', 'handed_over', 'cancelled')`),
    check(
      "pharmacy_dispenses_claimed_has_order_ck",
      sql`${t.status} not in ('verified', 'picked', 'billed', 'handed_over') or (${t.orderId} is not null and ${t.dispenseNo} is not null and ${t.storeResourceId} is not null)`,
    ),
    check("pharmacy_dispenses_identity_ck", sql`${t.identityConfirmedVia} is null or ${t.identityConfirmedVia} in ('token', 'phone_last4', 'collected_by')`),
    check("pharmacy_dispenses_bill_remark_ck", sql`${t.billRemark} is null or (btrim(${t.billRemark}) <> '' and char_length(${t.billRemark}) <= 120)`),
    check(
      "pharmacy_dispenses_collected_ck",
      sql`(${t.collectedBy} is null and ${t.collectorName} is null and ${t.collectorRelation} is null)
        or (${t.collectedBy} = 'self' and ${t.collectorName} is null and ${t.collectorRelation} is null)
        or (${t.collectedBy} = 'attendant' and btrim(${t.collectorName}) <> '' and ${t.collectorRelation} is not null)`,
    ),
  ],
);

export const pharmacyDispenseLines = pgTable(
  "pharmacy_dispense_lines",
  {
    id: text("id").primaryKey(),
    dispenseId: text("dispense_id").notNull().references(() => pharmacyDispenses.id),
    lineIdx: integer("line_idx").notNull(),
    /** The `RxLine` as the doctor issued it — the counter reads it, never rewrites it. */
    rxLine: jsonb("rx_line").notNull(),
    orderedMedicineId: text("ordered_medicine_id").references(() => formularyMedicines.id),
    dispensedMedicineId: text("dispensed_medicine_id").references(() => formularyMedicines.id),
    /** D6: `none` (as prescribed) | `resolved` (free text → one medicine) | `generic` (same salts, strength, route; consent). */
    substitutionType: text("substitution_type").notNull().default("none"),
    consentBy: text("consent_by"),
    consentAt: timestamp("consent_at", { withTimezone: true }),
    itemId: text("item_id").references(() => items.id),
    /** In the item's BASE unit (tablets, ml), never packs — `toBase`/`fromBase` are the only converters (Plan 14 DD7). */
    qtyBase: integer("qty_base"),
    batchId: text("batch_id").references(() => stockBatches.id),
    reservationId: text("reservation_id").references(() => stockReservations.id),
    ledgerEntryId: text("ledger_entry_id").references(() => stockLedger.id),
    /** T4 — the pharmacist took a later batch than FEFO offered; named, never silent (`dispense.picked` carries it too). */
    fefoOverride: boolean("fefo_override").notNull().default(false),
    /** T4 — why the quantity picked is less than verified (short stock) — a partial dispense's reason. */
    pickNote: text("pick_note"),
    /**
     * Spec #1046 D6 — what a partial pick left owed, in base units: verified minus picked, written by the pick
     * that took less with a reason. A balance ticket gives it (`pharmacy_dispenses.balance_of`). Null when
     * nothing is owed.
     */
    owedQtyBase: integer("owed_qty_base"),
    orderItemId: text("order_item_id").references(() => orderItems.id),
    invoiceLineId: text("invoice_line_id").references(() => invoiceLines.id),
    unitPaise: bigint("unit_paise", { mode: "number" }),
    /** R-1: which bound won at the bill — `batch_mrp` | `ceiling` | `tariff`. Recorded on the line, not re-derived. */
    priceWinner: text("price_winner"),
    /** Mirrored from the dispensed medicine at verify so the gate reads one column: `H` | `H1` | `X` | `OTC` | null. */
    scheduleFlag: text("schedule_flag"),
    /**
     * PHARMACY P6 — the NDPS Act class of the dispensed medicine (`narcotic` | `psychotropic` | null),
     * mirrored beside `schedule_flag` at the claim and the verify. A line with either this set or
     * Schedule X is a CONTROLLED line: it is picked from the cabinet and handed over under two keys.
     */
    ndpsClass: text("ndps_class"),
    /**
     * DESK FIXES 2026-09-30 — the pick split this line across batches FEFO: this row carries one of
     * the later batches of the prescription line `split_from_line_idx` names (same rx line, same
     * medicine), so the label, the bill and the H1 register each get one row per batch. Null on
     * every line the doctor's prescription laid, and on every line picked from one batch.
     */
    splitFromLineIdx: integer("split_from_line_idx"),
    /**
     * Spec #1055, ruling 0094 — a medicine the COUNTER added by hand (`add-line.ts`): why (`not_prescribed`, or `paper`
     * — the doctor wrote it on paper only), who and when; for `paper`, the slip's photo (a patient document) and the
     * prescriber as written (name and registration number, required for H1). Null on every line the prescription laid.
     * A split of an added line (`split_from_line_idx`) carries the same marks, so the H1 register reads them per batch.
     */
    addedReason: text("added_reason"),
    addedBy: text("added_by"),
    addedAt: timestamp("added_at", { withTimezone: true }),
    addedDocumentId: text("added_document_id"),
    addedPrescriberName: text("added_prescriber_name"),
    addedPrescriberRegNo: text("added_prescriber_reg_no"),
    status: text("status").notNull().default("open"),
    declinedReason: text("declined_reason"),
    /**
     * Spec #1064 — the decline's reason from the desk's short list: `not_in_stock` (records lost demand and raises the
     * short book), `patient_declined`, `cost`, `other`. Null for a decline sent as words only (as before the list).
     */
    declinedReasonCode: text("declined_reason_code"),
    declinedBy: text("declined_by"),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("pharmacy_dispense_lines_idx_ux").on(t.dispenseId, t.lineIdx),
    index("pharmacy_dispense_lines_batch_idx").on(t.batchId),
    check("pharmacy_dispense_lines_status_ck", sql`${t.status} in ('open', 'declined')`),
    check("pharmacy_dispense_lines_substitution_ck", sql`${t.substitutionType} in ('none', 'resolved', 'generic')`),
    check("pharmacy_dispense_lines_generic_consent_ck", sql`${t.substitutionType} <> 'generic' or ${t.consentBy} is not null`),
    check("pharmacy_dispense_lines_qty_ck", sql`${t.qtyBase} is null or ${t.qtyBase} > 0`),
    check("pharmacy_dispense_lines_owed_ck", sql`${t.owedQtyBase} is null or ${t.owedQtyBase} > 0`),
    check("pharmacy_dispense_lines_winner_ck", sql`${t.priceWinner} is null or ${t.priceWinner} in ('batch_mrp', 'ceiling', 'tariff')`),
    check("pharmacy_dispense_lines_schedule_ck", sql`${t.scheduleFlag} is null or ${t.scheduleFlag} in ('H', 'H1', 'X', 'OTC')`),
    check("pharmacy_dispense_lines_ndps_ck", sql`${t.ndpsClass} is null or ${t.ndpsClass} in ('narcotic', 'psychotropic')`),
    check("pharmacy_dispense_lines_declined_ck", sql`${t.status} <> 'declined' or ${t.declinedReason} is not null`),
    check(
      "pharmacy_dispense_lines_declined_code_ck",
      sql`${t.declinedReasonCode} is null or (${t.status} = 'declined' and ${t.declinedReasonCode} in ('not_in_stock', 'patient_declined', 'cost', 'other'))`,
    ),
    check(
      "pharmacy_dispense_lines_added_ck",
      sql`(${t.addedReason} is null and ${t.addedBy} is null and ${t.addedAt} is null and ${t.addedDocumentId} is null and ${t.addedPrescriberName} is null and ${t.addedPrescriberRegNo} is null)
        or (${t.addedReason} in ('not_prescribed', 'paper') and ${t.addedBy} is not null and ${t.addedAt} is not null
          and (${t.addedReason} = 'paper' or (${t.addedDocumentId} is null and ${t.addedPrescriberName} is null and ${t.addedPrescriberRegNo} is null)))`,
    ),
  ],
);

/**
 * R-4 — the Schedule H1 register, Rule 65(3) fields, one row per H1 line handed over. Names and
 * addresses are COPIED at write time: the register must read the same in three years whatever the
 * patient record has since become (a merge, a correction, an alias), and the FK to the line is for
 * the auditor's join, not for the register's meaning.
 */
export const pharmacyRegH1 = pgTable(
  "pharmacy_reg_h1",
  {
    seq: bigserial("seq", { mode: "number" }).notNull(),
    id: text("id").primaryKey(),
    /** The counter's line, or (P19) null when `retail_line_id` names a walk-in sale's line. Exactly one is set. */
    dispenseLineId: text("dispense_line_id").references(() => pharmacyDispenseLines.id),
    retailLineId: text("retail_line_id").references(() => pharmacyRetailSaleLines.id),
    dispensedAt: timestamp("dispensed_at", { withTimezone: true }).notNull(),
    patientId: text("patient_id").notNull().references(() => patients.id),
    patientName: text("patient_name").notNull(),
    patientAddress: text("patient_address"),
    prescriberName: text("prescriber_name").notNull(),
    prescriberRegNo: text("prescriber_reg_no"),
    /**
     * PHARMACY P19 — Rule 65(3) asks for the prescriber's name AND ADDRESS. A walk-in's prescriber
     * practises elsewhere, so the address is copied from the prescription. Null on counter rows,
     * whose prescriber practises at this hospital.
     */
    prescriberAddress: text("prescriber_address"),
    drugName: text("drug_name").notNull(),
    medicineId: text("medicine_id").references(() => formularyMedicines.id),
    batchNo: text("batch_no").notNull(),
    qtyBase: integer("qty_base").notNull(),
    unit: text("unit").notNull(),
    recordedBy: text("recorded_by").notNull(),
    /**
     * PHARMACY P2 — the state council registration number of the pharmacist who handed the drug
     * over, as it stood at that moment. Null on rows written before the register existed.
     */
    pharmacistRegNo: text("pharmacist_reg_no"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("pharmacy_reg_h1_dispensed_idx").on(t.dispensedAt),
    check("pharmacy_reg_h1_qty_ck", sql`${t.qtyBase} > 0`),
    check("pharmacy_reg_h1_one_source_ck", sql`(${t.dispenseLineId} is null) <> (${t.retailLineId} is null)`),
  ],
);

/**
 * PHARMACY P2 — THE REGISTER OF PHARMACISTS: WHO MAY DO WHAT THE PHARMACY ACT RESERVES.
 *
 * The Pharmacy Act 1948 §42 reserves dispensing to a registered pharmacist. A ROLE says what a
 * login may touch; it says nothing about whether the person holds a state pharmacy council
 * registration, and on this deployment `pharmacy` is also held by a login that is not a pharmacist.
 * This table is that fact. Phase doc `docs/superpowers/plans/2026-09-16-phase-pharmacy-p2-pharmacist-register.md`.
 *
 * ═══ A ROW IS NEVER EDITED ═══
 *
 * A renewal ends the current row and records a new one, and a mistake is ended with a reason, so the
 * register shows its own history. `ended_*` are the only columns ever written after the insert, and
 * all three are written together or not at all.
 *
 * ═══ ONE CURRENT ROW PER PERSON, AND PER CERTIFICATE ═══
 *
 * Two partial unique indexes over the rows not yet ended: a person cannot hold two current
 * registrations here, and one council's number cannot be current on two people.
 */
export const pharmacyPharmacistRegistrations = pgTable(
  "pharmacy_pharmacist_registrations",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id),
    /** The state pharmacy council that issued it, as written on the certificate. */
    council: text("council").notNull(),
    registrationNo: text("registration_no").notNull(),
    /** Councils renew periodically; null for a registration with no end date on the certificate. */
    validUntil: date("valid_until", { mode: "string" }),
    recordedBy: text("recorded_by").notNull().references(() => users.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: text("ended_by").references(() => users.id),
    endReason: text("end_reason"),
  },
  (t) => [
    uniqueIndex("pharmacy_pharmacist_reg_current_user_ux").on(t.userId).where(sql`${t.endedAt} is null`),
    uniqueIndex("pharmacy_pharmacist_reg_current_no_ux")
      .using("btree", sql`lower(${t.council})`, sql`lower(${t.registrationNo})`)
      .where(sql`${t.endedAt} is null`),
    check("pharmacy_pharmacist_reg_ended_ck",
      sql`(${t.endedAt} is null) = (${t.endedBy} is null) and (${t.endedAt} is null) = (${t.endReason} is null)`),
    check("pharmacy_pharmacist_reg_not_self_ck", sql`${t.recordedBy} <> ${t.userId}`),
    check("pharmacy_pharmacist_reg_text_ck", sql`btrim(${t.council}) <> '' and btrim(${t.registrationNo}) <> ''`),
  ],
);

/**
 * ═══ PHARMACY P19 — WALK-IN RETAIL SALES ═══
 *
 * Phase doc `docs/superpowers/plans/2026-09-17-phase-pharmacy-p19-retail-sales.md`. A walk-in sale is
 * not a dispense: it has no visit and no prescriber in this hospital, so it places no order. It
 * shares the ledger, the price rule, billing and the H1 register with the counter.
 *
 * The licence (R-2): no sale to the public without a current Form 20/21 licence for the retail
 * store. A row is never edited; a renewal or a correction is a new row and the latest row is the
 * licence.
 */
export const pharmacyRetailLicences = pgTable(
  "pharmacy_retail_licences",
  {
    id: text("id").primaryKey(),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    /** Form 20: retail sale of drugs other than those in Schedules C, C1 and X. */
    form20No: text("form20_no").notNull(),
    /** Form 21: retail sale of drugs in Schedules C and C1, other than Schedule X. */
    form21No: text("form21_no").notNull(),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    validTo: date("valid_to", { mode: "string" }).notNull(),
    /** The registered pharmacist named on the licence, as printed. */
    pharmacistInCharge: text("pharmacist_in_charge").notNull(),
    note: text("note"),
    recordedBy: text("recorded_by").notNull().references(() => users.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("pharmacy_retail_licences_store_idx").on(t.storeResourceId, t.recordedAt),
    check("pharmacy_retail_licences_dates_ck", sql`${t.validTo} >= ${t.validFrom}`),
    check("pharmacy_retail_licences_text_ck",
      sql`btrim(${t.form20No}) <> '' and btrim(${t.form21No}) <> '' and btrim(${t.pharmacistInCharge}) <> ''`),
  ],
);

/**
 * One walk-in sale: sold, billed and handed over in one act. The outside prescription's fields are
 * present exactly when a line is Schedule H or H1 (`scheduled`).
 *
 * PHARMACY P20 — the same record holds a PAPER DISPENSE entered after an outage (`channel`
 * `downtime`): the medicine left on paper, at either counter, while the screens were dark, and it
 * can no longer be attached to an order. Its `sold_at` is the time written on the sheet, `sold_by`
 * is the pharmacist who handed it over, `entered_by` is who typed it in, and the kit sheet it was
 * written on is named, once. A walk-in sale needs the retail licence; an OPD counter sheet does not.
 */
export const pharmacyRetailSales = pgTable(
  "pharmacy_retail_sales",
  {
    id: text("id").primaryKey(),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    /** `walk_in` (P19) or `downtime` (P20). */
    channel: text("channel").notNull().default("walk_in"),
    licenceId: text("licence_id").references(() => pharmacyRetailLicences.id),
    patientId: text("patient_id").notNull().references(() => patients.id),
    /** The customer was registered by this sale. */
    registeredHere: boolean("registered_here").notNull().default(false),
    scheduled: boolean("scheduled").notNull(),
    rxPrescriberName: text("rx_prescriber_name"),
    rxPrescriberRegNo: text("rx_prescriber_reg_no"),
    rxPrescriberAddress: text("rx_prescriber_address"),
    rxDate: date("rx_date", { mode: "string" }),
    /** The photo, filed on the customer's record as `outside_prescription`. */
    rxDocumentId: text("rx_document_id"),
    invoiceId: text("invoice_id").notNull().references(() => invoices.id),
    /** The seller's council registration number when a scheduled line was sold (P2). */
    pharmacistRegNo: text("pharmacist_reg_no"),
    soldBy: text("sold_by").notNull().references(() => users.id),
    soldAt: timestamp("sold_at", { withTimezone: true }).notNull(),
    /** P20 — who entered the row; the seller for a walk-in sale. */
    enteredBy: text("entered_by").references(() => users.id),
    /** P20 — the downtime kit sheet (a `receipt` form) the paper dispense was written on. */
    downtimeKitId: text("downtime_kit_id"),
    downtimeSerial: integer("downtime_serial"),
    downtimeDesk: text("downtime_desk"),
    /** Spec #1070 — the bill's remark, set only by a correction (`bill-correction.ts`); at most 120 characters, printed. */
    billRemark: text("bill_remark"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pharmacy_retail_sales_invoice_ux").on(t.invoiceId),
    check("pharmacy_retail_sales_bill_remark_ck", sql`${t.billRemark} is null or (btrim(${t.billRemark}) <> '' and char_length(${t.billRemark}) <= 120)`),
    uniqueIndex("pharmacy_retail_sales_sheet_ux").on(t.downtimeKitId, t.downtimeSerial).where(sql`${t.downtimeKitId} is not null`),
    check("pharmacy_retail_sales_channel_ck", sql`${t.channel} in ('walk_in', 'downtime')`),
    check("pharmacy_retail_sales_licence_ck", sql`${t.channel} <> 'walk_in' or ${t.licenceId} is not null`),
    check(
      "pharmacy_retail_sales_sheet_ck",
      sql`(${t.channel} = 'downtime') = (${t.downtimeKitId} is not null and ${t.downtimeSerial} is not null and ${t.downtimeDesk} is not null and ${t.enteredBy} is not null)`,
    ),
    index("pharmacy_retail_sales_sold_idx").on(t.soldAt),
    index("pharmacy_retail_sales_patient_idx").on(t.patientId),
    check(
      "pharmacy_retail_sales_rx_ck",
      sql`not ${t.scheduled} or (${t.rxPrescriberName} is not null and ${t.rxPrescriberRegNo} is not null and ${t.rxPrescriberAddress} is not null and ${t.rxDate} is not null and ${t.rxDocumentId} is not null and ${t.pharmacistRegNo} is not null)`,
    ),
  ],
);

export const pharmacyRetailSaleLines = pgTable(
  "pharmacy_retail_sale_lines",
  {
    id: text("id").primaryKey(),
    saleId: text("sale_id").notNull().references(() => pharmacyRetailSales.id),
    lineIdx: integer("line_idx").notNull(),
    medicineId: text("medicine_id").notNull().references(() => formularyMedicines.id),
    itemId: text("item_id").notNull().references(() => items.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    qtyBase: integer("qty_base").notNull(),
    ledgerEntryId: text("ledger_entry_id").notNull().references(() => stockLedger.id),
    invoiceLineId: text("invoice_line_id").notNull().references(() => invoiceLines.id),
    unitPaise: bigint("unit_paise", { mode: "number" }).notNull(),
    priceWinner: text("price_winner").notNull(),
    scheduleFlag: text("schedule_flag"),
    fefoOverride: boolean("fefo_override").notNull().default(false),
  },
  (t) => [
    uniqueIndex("pharmacy_retail_sale_lines_idx_ux").on(t.saleId, t.lineIdx),
    index("pharmacy_retail_sale_lines_batch_idx").on(t.batchId),
    check("pharmacy_retail_sale_lines_qty_ck", sql`${t.qtyBase} > 0`),
    check("pharmacy_retail_sale_lines_winner_ck", sql`${t.priceWinner} in ('batch_mrp', 'ceiling', 'tariff')`),
    check("pharmacy_retail_sale_lines_schedule_ck", sql`${t.scheduleFlag} is null or ${t.scheduleFlag} in ('H', 'H1', 'OTC')`),
  ],
);

/**
 * ═══ PD-D18 — WHERE THE DRUG IS, PER COUNTER'S STORE ═══
 *
 * The pharmacist's slowest act is the walk to the shelf, and nothing recorded where to walk: `items`
 * has no bin, and a bin is not an item's fact anyway — the same strip sits on rack 3 at the OPD
 * counter and in a drawer at the retail one. So it is keyed by (store, item), set by whoever manages
 * the counter's items (`pharmacy.sale_items.manage`), and printed on the line beside the batch.
 *
 * A LABEL, not a structure: "R-12", "rack 3 · shelf 2", "fridge". A counter that later wants aisles
 * and bays can parse its own labels; a schema that guessed the hierarchy would be wrong for most.
 * Clearing a location deletes the row — "unknown" is the absence of a row, never an empty string.
 */
export const pharmacyShelfLocations = pgTable(
  "pharmacy_shelf_locations",
  {
    id: text("id").primaryKey(), // ULID via newId()
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    itemId: text("item_id").notNull().references(() => items.id),
    location: text("location").notNull(),
    setBy: text("set_by").notNull(),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pharmacy_shelf_locations_store_item_ux").on(t.storeResourceId, t.itemId),
    check("pharmacy_shelf_locations_label_ck", sql`length(btrim(${t.location})) between 1 and 24 and ${t.location} = btrim(${t.location})`),
  ],
);

/**
 * ═══ PD-9 — THE PRESCRIBER AUTHORISES WHAT THE CHECK WOULD REFUSE (owner ruling 2026-09-19) ═══
 *
 * "The doctor must authorise dispensing against a recorded allergy." The check refuses a line the
 * four books stop and no prescriber override covers (an allergy recorded after the issue is the
 * common case). The counter used to be able only to send the patient back. Now the pharmacist ASKS
 * the prescribing doctor — by name, not a role — and the doctor authorises or declines with a reason;
 * an authorisation clears exactly that refusal on exactly that line, and nothing else.
 *
 * Addressed to a PERSON (`prescriber_user_id`), because the ruling is "the doctor", not "a doctor":
 * the generic approvals engine routes to a role, which would let any doctor decide. The hit is named
 * by `book` + `about` (the allergy's substance, the pair, the moiety, the ruling) — so a substitute
 * or a reading carrying the same substance on the same line is covered, and a different one is not.
 * `decided_by <> requested_by` is the lab's `same_actor` rule, held by the database.
 */
export const pharmacyAuthorisations = pgTable(
  "pharmacy_authorisations",
  {
    id: text("id").primaryKey(), // ULID via newId()
    dispenseId: text("dispense_id").notNull().references(() => pharmacyDispenses.id),
    lineIdx: integer("line_idx").notNull(),
    /** The four books `refusalsOf` refuses on, and `substitution` (0093, spec #1046 D7): a Schedule H/H1 brand swap, `about` = the substitute medicine. */
    book: text("book").notNull(),
    about: text("about").notNull(),
    prescriberUserId: text("prescriber_user_id").notNull(),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    requestNote: text("request_note"),
    status: text("status").notNull().default("pending"),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionReason: text("decision_reason"),
  },
  (t) => [
    index("pharmacy_authorisations_prescriber_idx").on(t.prescriberUserId, t.status),
    uniqueIndex("pharmacy_authorisations_one_open_ux").on(t.dispenseId, t.lineIdx, t.book, t.about).where(sql`${t.status} = 'pending'`),
    check("pharmacy_authorisations_book_ck", sql`${t.book} in ('allergy', 'interaction', 'duplicate', 'drug_disease', 'substitution')`),
    check("pharmacy_authorisations_status_ck", sql`${t.status} in ('pending', 'authorised', 'declined')`),
    check("pharmacy_authorisations_decided_ck", sql`(${t.status} = 'pending') = (${t.decidedBy} is null and ${t.decidedAt} is null and ${t.decisionReason} is null)`),
    check("pharmacy_authorisations_reason_ck", sql`${t.decisionReason} is null or length(btrim(${t.decisionReason})) >= 3`),
    check("pharmacy_authorisations_same_actor_ck", sql`${t.decidedBy} is null or ${t.decidedBy} <> ${t.requestedBy}`),
  ],
);

/**
 * ═══ PHARMACY P1 — THE SHORT BOOK: "OUT OF X", SAID AT THE COUNTER AND KEPT ═══
 *
 * The approved parity plan (2026-09-24, P1): a pharmacist who turns a patient away for want of a
 * drug says so in one key (`N`), or the counter agent drafts it from "Pan 40 khatam", and the line
 * lands here with who and when. `/pharmacy/reorder` reads the open rows first; P2's purchase-order
 * draft will read them too. A row is an OBSERVATION, not a stock figure: stock stays in materials.
 *
 * `item_id` when the drug is one the counter knows, else only the name as said — a drug the
 * hospital has never stocked is exactly what a short book is for. One OPEN row per drug per store
 * (by item, or by the lower-cased name when there is no item): a second pharmacist noting the same
 * shortage is told it is already noted, rather than doubling the reorder list.
 *
 * Resolved once, with how: `ordered`, `received`, or `dismissed`. The resolved columns move together.
 */
export const pharmacyShortBook = pgTable(
  "pharmacy_short_book",
  {
    id: text("id").primaryKey(), // ULID via newId()
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    itemId: text("item_id").references(() => items.id),
    drugName: text("drug_name").notNull(),
    qtyWanted: integer("qty_wanted"),
    source: text("source").notNull(),
    /** The ticket the shortage was met on, when it was met on one. */
    dispenseId: text("dispense_id").references(() => pharmacyDispenses.id),
    notedBy: text("noted_by").notNull(),
    notedAt: timestamp("noted_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by"),
    resolution: text("resolution"),
    /**
     * Spec #1064 — how many times patients asked for it while this row was open, and how much in all (base units),
     * from `pharmacy_demand`. Zero on a row noted by hand that nobody has asked for since.
     */
    askedCount: integer("asked_count").notNull().default(0),
    askedQtyBase: integer("asked_qty_base").notNull().default(0),
    /**
     * Spec #1067 — CLOSED BY THE PURCHASE ITSELF (`short-book-close.ts`). A PO sent with the item for this store marks
     * the row on order (the PO and when); it stays open. A cancelled PO clears both. Posted receipts at this store add
     * to `received_base`; the row closes as `received` once that covers what is wanted. A supplier return of the
     * item within 7 days of that receipt opens a NEW row, source `reopen`, `reopened_from` the closed one — a closed
     * row is never edited.
     */
    purchaseOrderId: text("purchase_order_id").references(() => purchaseOrders.id),
    onOrderAt: timestamp("on_order_at", { withTimezone: true }),
    receivedBase: integer("received_base").notNull().default(0),
    reopenedFrom: text("reopened_from").references((): AnyPgColumn => pharmacyShortBook.id),
  },
  (t) => [
    index("pharmacy_short_book_open_idx").on(t.storeResourceId, t.resolvedAt),
    index("pharmacy_short_book_po_idx").on(t.purchaseOrderId),
    uniqueIndex("pharmacy_short_book_open_item_ux").on(t.storeResourceId, t.itemId).where(sql`${t.resolvedAt} is null and ${t.itemId} is not null`),
    uniqueIndex("pharmacy_short_book_open_name_ux").on(t.storeResourceId, sql`lower(${t.drugName})`).where(sql`${t.resolvedAt} is null and ${t.itemId} is null`),
    check("pharmacy_short_book_name_ck", sql`length(btrim(${t.drugName})) between 2 and 120`),
    check("pharmacy_short_book_qty_ck", sql`${t.qtyWanted} is null or ${t.qtyWanted} > 0`),
    check("pharmacy_short_book_source_ck", sql`${t.source} in ('desk', 'agent', 'reorder', 'counter', 'reopen')`),
    check("pharmacy_short_book_asked_ck", sql`${t.askedCount} >= 0 and ${t.askedQtyBase} >= 0`),
    check("pharmacy_short_book_on_order_ck", sql`(${t.purchaseOrderId} is null) = (${t.onOrderAt} is null)`),
    check("pharmacy_short_book_received_ck", sql`${t.receivedBase} >= 0`),
    check("pharmacy_short_book_reopen_ck", sql`(${t.source} = 'reopen') = (${t.reopenedFrom} is not null)`),
    check("pharmacy_short_book_resolution_ck", sql`${t.resolution} is null or ${t.resolution} in ('ordered', 'received', 'dismissed')`),
    check("pharmacy_short_book_resolved_ck", sql`(${t.resolvedAt} is null) = (${t.resolvedBy} is null) and (${t.resolvedAt} is null) = (${t.resolution} is null)`),
  ],
);

/**
 * ═══ SPEC #1064 — LOST DEMAND: A MEDICINE ASKED FOR AND NOT SUPPLIED ═══
 *
 * One row per event, written by the pharmacy (`modules/pharmacy/short-book.ts` `recordDemand`) at four doors:
 * `desk_decline` (an OPD desk line declined as not in stock), `counter_search` (the walk-in counter's search found no
 * stock, or no such medicine), `counter_short` (a walk-in line larger than the stock), `balance_owed` (a line picked
 * short that leaves a balance). The office's Missed sales report reads it.
 *
 * The medicine is the hospital's item when the counter knows it (`item_id`, and its formulary medicine), else only the
 * name as typed — a new-item request. NO PATIENT is stored here: the ticket (`dispense_id`) may link it for an audit,
 * nothing names the person. A row for a catalogue item raised the short book entry `short_book_entry_id`.
 */
export const pharmacyDemand = pgTable(
  "pharmacy_demand",
  {
    id: text("id").primaryKey(), // ULID via newId()
    /** The counter's store where it was asked for. */
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    itemId: text("item_id").references(() => items.id),
    medicineId: text("medicine_id").references(() => formularyMedicines.id),
    /** The name as said or typed, when the hospital has no item for it. */
    typedName: text("typed_name"),
    /** In the item's BASE unit (tablets, ml); a typed name's is a count as said. */
    qtyAskedBase: integer("qty_asked_base").notNull(),
    source: text("source").notNull(),
    dispenseId: text("dispense_id").references(() => pharmacyDispenses.id),
    shortBookEntryId: text("short_book_entry_id").references(() => pharmacyShortBook.id),
    notedBy: text("noted_by").notNull(),
    notedAt: timestamp("noted_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("pharmacy_demand_noted_idx").on(t.notedAt),
    index("pharmacy_demand_item_idx").on(t.itemId, t.notedAt),
    check("pharmacy_demand_source_ck", sql`${t.source} in ('desk_decline', 'counter_search', 'counter_short', 'balance_owed')`),
    check("pharmacy_demand_qty_ck", sql`${t.qtyAskedBase} > 0`),
    check("pharmacy_demand_named_ck", sql`${t.itemId} is not null or ${t.typedName} is not null`),
    check("pharmacy_demand_typed_ck", sql`${t.typedName} is null or length(btrim(${t.typedName})) between 2 and 120`),
  ],
);

/**
 * ═══ SPEC #1067 — SUGGESTED MIN / REORDER / MAX, EACH WEEK, WITH A PREVIEW ═══
 *
 * `pharmacy_level_runs` is one row per run (the Monday 06:00 IST run, or "Run now"); `pharmacy_level_suggestions` one
 * row per item per counter store in that run: the level it found, what it suggests (null when there were too few
 * sales or the nearest expiry leaves no room), and every input the figure came from (use per day, sales, days in
 * stock, lead time and where it came from, the classes, the pack, the cap, the cost), so a row can be recomputed by
 * hand. A run writes NO level: only a person's Accept does, through materials' `setStockLevel` (`stock_level.set`).
 * Reject keeps the level, needs a reason, and hides the item for 4 weeks unless its use moves more than 25%.
 */
export const pharmacyLevelRuns = pgTable(
  "pharmacy_level_runs",
  {
    id: text("id").primaryKey(),
    source: text("source").notNull(),
    runBy: text("run_by").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    itemsChecked: integer("items_checked").notNull(),
    suggested: integer("suggested").notNull(),
    tooFewSales: integer("too_few_sales").notNull(),
  },
  (t) => [
    index("pharmacy_level_runs_at_idx").on(t.at),
    check("pharmacy_level_runs_source_ck", sql`${t.source} in ('weekly', 'now')`),
    check("pharmacy_level_runs_counts_ck", sql`${t.itemsChecked} >= 0 and ${t.suggested} >= 0 and ${t.tooFewSales} >= 0`),
  ],
);

export const pharmacyLevelSuggestions = pgTable(
  "pharmacy_level_suggestions",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull().references(() => pharmacyLevelRuns.id),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    itemId: text("item_id").notNull().references(() => items.id),
    /** `suggest` (numbers below), `same` (as set now), `too_few_sales` (under 5 sales in 90 days), `expiry_near`. */
    kind: text("kind").notNull(),
    /** `open` until a person decides; `hidden` = written while a recent rejection stands. */
    status: text("status").notNull(),
    curMinBase: integer("cur_min_base"),
    curReorderBase: integer("cur_reorder_base"),
    curMaxBase: integer("cur_max_base"),
    minBase: integer("min_base"),
    reorderBase: integer("reorder_base"),
    maxBase: integer("max_base"),
    usePerDay: numeric("use_per_day", { precision: 12, scale: 3 }).notNull(),
    usedBase: integer("used_base").notNull(),
    sales: integer("sales").notNull(),
    daysInStock: integer("days_in_stock").notNull(),
    leadDays: integer("lead_days").notNull(),
    /** `item` (the item's own lead time), `history` (median PO-to-GRN of the last 3 POs), `default`. */
    leadFrom: text("lead_from").notNull(),
    vedClass: text("ved_class").notNull(),
    abcClass: text("abc_class").notNull(),
    classed: boolean("classed").notNull(),
    safetyDays: integer("safety_days").notNull(),
    coverDays: integer("cover_days").notNull(),
    packBase: integer("pack_base").notNull(),
    packUom: text("pack_uom"),
    /** What sells before the nearest batch's expiry less 30 days; null with no dated stock. */
    capBase: integer("cap_base"),
    costPerBasePaise: integer("cost_per_base_paise"),
    impactPaise: bigint("impact_paise", { mode: "number" }),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    rejectReason: text("reject_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("pharmacy_level_suggestions_run_idx").on(t.runId),
    index("pharmacy_level_suggestions_item_idx").on(t.storeResourceId, t.itemId, t.createdAt),
    check("pharmacy_level_suggestions_kind_ck", sql`${t.kind} in ('suggest', 'same', 'too_few_sales', 'expiry_near')`),
    check("pharmacy_level_suggestions_status_ck", sql`${t.status} in ('open', 'accepted', 'rejected', 'hidden')`),
    check("pharmacy_level_suggestions_lead_from_ck", sql`${t.leadFrom} in ('item', 'history', 'default')`),
    check("pharmacy_level_suggestions_levels_ck", sql`(${t.minBase} is null and ${t.reorderBase} is null and ${t.maxBase} is null) or (${t.minBase} >= 0 and ${t.minBase} <= ${t.reorderBase} and ${t.reorderBase} < ${t.maxBase})`),
    check("pharmacy_level_suggestions_suggest_ck", sql`(${t.kind} in ('suggest', 'same')) = (${t.minBase} is not null)`),
    check("pharmacy_level_suggestions_decided_ck", sql`(${t.decidedAt} is null) = (${t.decidedBy} is null) and (${t.status} in ('accepted', 'rejected')) = (${t.decidedAt} is not null)`),
    check("pharmacy_level_suggestions_reject_ck", sql`(${t.status} = 'rejected') = (${t.rejectReason} is not null)`),
  ],
);

/**
 * ═══ PHARMACY PARITY P5 — THE TALLY LEDGER MAPPING (TallyPrime XML, owner ruling 2026-09-25) ═══
 *
 * One row (`id = 'main'`): the ledger names the hospital's TallyPrime company uses for the pharmacy's
 * vouchers (sales, output and input GST, purchases, cash, bank, round-off, the return shortfall, how a
 * patient is named as a party), as the accountant confirmed them on the office's settings screen.
 * `ledgers` is `modules/pharmacy/tally.ts`'s `TallyLedgers`, validated there. The ROW'S EXISTENCE is
 * the confirmation: until the accountant saves it once the export refuses (the defaults are names,
 * not the company's ledgers), and the census reads the same fact (`pharmacy_tally_ledgers_confirmed`).
 */
export const pharmacyTallyConfig = pgTable(
  "pharmacy_tally_config",
  {
    id: text("id").primaryKey(),
    ledgers: jsonb("ledgers").notNull(),
    updatedBy: text("updated_by").notNull().references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [check("pharmacy_tally_config_one_row_ck", sql`${t.id} = 'main'`)],
);

/**
 * PHARMACY P6 (patient messages) — the pharmacy's own line for a refill reminder's "call <number>".
 * ONE ROW (`id = 'main'`, the Tally config's shape), recorded by the pharmacist in charge on the office's
 * Messages side. Until it exists the daily reminder job holds every reminder: a reminder that tells a
 * patient to call nobody is worse than none.
 */
export const pharmacyMessageSettings = pgTable(
  "pharmacy_message_settings",
  {
    id: text("id").primaryKey(),
    contactPhone: text("contact_phone").notNull(),
    updatedBy: text("updated_by").notNull().references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [check("pharmacy_message_settings_one_row_ck", sql`${t.id} = 'main'`)],
);

/**
 * PARITY P5 — EVERY TALLY EXPORT MADE: the range, who and when, how many of each voucher, the total
 * debited, the SHA-256 of the vouchers file, the ledger mapping it used, and BOTH files as written —
 * so a re-export of a range is seen before it is made, and an earlier file downloads again byte for
 * byte (the checksum proves it). Append-only by use: nothing updates or deletes a row.
 */
export const pharmacyTallyExports = pgTable(
  "pharmacy_tally_exports",
  {
    id: text("id").primaryKey(),
    fromDate: date("from_date", { mode: "string" }).notNull(),
    toDate: date("to_date", { mode: "string" }).notNull(),
    voucherCount: integer("voucher_count").notNull(),
    counts: jsonb("counts").notNull(),
    debitPaise: bigint("debit_paise", { mode: "number" }).notNull(),
    checksum: text("checksum").notNull(),
    ledgers: jsonb("ledgers").notNull(),
    vouchersXml: text("vouchers_xml").notNull(),
    mastersXml: text("masters_xml").notNull(),
    exportedBy: text("exported_by").notNull().references(() => users.id),
    exportedAt: timestamp("exported_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("pharmacy_tally_exports_range_idx").on(t.fromDate, t.toDate),
    index("pharmacy_tally_exports_at_idx").on(t.exportedAt),
    check("pharmacy_tally_exports_range_ck", sql`${t.toDate} >= ${t.fromDate}`),
    check("pharmacy_tally_exports_money_ck", sql`${t.voucherCount} >= 0 and ${t.debitPaise} >= 0`),
    check("pharmacy_tally_exports_checksum_ck", sql`${t.checksum} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * ═══ PHARMACY P6 — THE LICENCES THE CONTROLLED DRUGS NEED (brief 2026-09-26) ═══
 *
 * Kind `ndps_rmi`: the State Drugs Controller's recognition of the hospital as a Recognised Medical
 * Institution under NDPS Rules 1985 r.52C (as amended by G.S.R. 359(E), 5 May 2015) — without it no
 * essential narcotic drug is possessed or dispensed. Kind `schedule_x`: the drug licence for the retail
 * sale of Schedule X drugs (D&C Rules 1945, Form 20F). The owner enters each as printed; the counter
 * refuses the drugs the missing one covers, naming it.
 *
 * A row is never edited: a renewal or a correction is a new row, and the latest row of a kind is the
 * licence (the `pharmacy_retail_licences` rule).
 */
export const pharmacyControlledLicences = pgTable(
  "pharmacy_controlled_licences",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    licenceNo: text("licence_no").notNull(),
    /** The form the certificate is in, as printed ("Form 20F", "Form 3E" …). */
    form: text("form").notNull(),
    issuingAuthority: text("issuing_authority").notNull(),
    /** The licensee as printed: the hospital's name, and the person named on it (the pharmacist or medical officer in charge). */
    holderName: text("holder_name").notNull(),
    responsiblePerson: text("responsible_person").notNull(),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    /** The last day it covers — the certificate's end, or the day the retention fee falls due for one that does not end. */
    validUntil: date("valid_until", { mode: "string" }).notNull(),
    /** Where the signed original / scanned copy is kept (a file number, a drawer) — the app keeps no licence image yet. */
    documentRef: text("document_ref"),
    note: text("note"),
    recordedBy: text("recorded_by").notNull().references(() => users.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("pharmacy_controlled_licences_kind_idx").on(t.kind, t.recordedAt),
    check("pharmacy_controlled_licences_kind_ck", sql`${t.kind} in ('ndps_rmi', 'schedule_x')`),
    check("pharmacy_controlled_licences_dates_ck", sql`${t.validUntil} >= ${t.validFrom}`),
    check("pharmacy_controlled_licences_text_ck",
      sql`btrim(${t.licenceNo}) <> '' and btrim(${t.form}) <> '' and btrim(${t.issuingAuthority}) <> '' and btrim(${t.holderName}) <> '' and btrim(${t.responsiblePerson}) <> ''`),
  ],
);

/**
 * PHARMACY P6 — THE DOCTORS WHO MAY PRESCRIBE AN ESSENTIAL NARCOTIC DRUG HERE. NDPS Rules r.2(ib): for the
 * essential-narcotic-drug chapters the registered medical practitioner is one who "has undergone training in
 * pain relief and palliative care … or … opioid substitution therapy". A council registration does not say
 * so; this list does. The pharmacist in charge (or the owner, or the MS) records the training beside the RMI
 * licence; the counter refuses a narcotic line whose prescriber is not on it.
 *
 * Like the register of pharmacists: never edited, a mistake or a departure is ENDED with a reason, and one
 * doctor has at most one current row.
 */
export const pharmacyEndPrescribers = pgTable(
  "pharmacy_end_prescribers",
  {
    id: text("id").primaryKey(),
    doctorId: text("doctor_id").notNull().references(() => opdDoctors.id),
    /** The course and who ran it, as the certificate says ("IAPC foundation course in palliative care, 2024"). */
    training: text("training").notNull(),
    recordedBy: text("recorded_by").notNull().references(() => users.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: text("ended_by").references(() => users.id),
    endReason: text("end_reason"),
  },
  (t) => [
    uniqueIndex("pharmacy_end_prescribers_current_ux").on(t.doctorId).where(sql`${t.endedAt} is null`),
    check("pharmacy_end_prescribers_ended_ck",
      sql`(${t.endedAt} is null) = (${t.endedBy} is null) and (${t.endedAt} is null) = (${t.endReason} is null)`),
    check("pharmacy_end_prescribers_text_ck", sql`btrim(${t.training}) <> ''`),
  ],
);

/**
 * ═══ PHARMACY STAGE D1 — THE ADVERSE DRUG REACTION REGISTER (PvPI Suspected ADR Reporting Form) ═══
 *
 * Three tables, all APPEND-ONLY by trigger (migration hand-carries them, the `pharmacy_reg_h1` shape):
 *
 *   `pharmacy_adr_reports`  — one reaction as it was reported: the patient, what happened, when, how serious,
 *                             how it ended, dechallenge/rechallenge, who reported it. The form's sections A, B and D.
 *   `pharmacy_adr_suspects` — the suspected medicines (section C, item 8). Each carries `allergy_id NOT NULL`:
 *                             recording the reaction WRITES the patient's allergy in the same transaction, so a
 *                             suspect that did not reach the allergy book is a row the database cannot hold
 *                             (the `imaging_contrast_reactions` rule, 18a-iii D2).
 *   `pharmacy_adr_events`   — every later act: WHO-UMC causality assessed, sent to PvPI, closed. A state change is a
 *                             new row, never an edit.
 *
 * Concomitant medicines (item 11) are a jsonb list on the report: they are context for the assessor and write
 * no allergy, so they need no key of their own.
 */
export const ADR_SERIOUSNESS = [
  "death", "life_threatening", "hospitalisation", "disability", "congenital_anomaly", "other_medically_important", "not_serious",
] as const;
export type AdrSeriousness = (typeof ADR_SERIOUSNESS)[number];
export const ADR_OUTCOMES = ["recovered", "recovering", "not_recovered", "fatal", "unknown"] as const;
export type AdrOutcome = (typeof ADR_OUTCOMES)[number];
/** Items 9 and 10 of the form: did it abate when the drug stopped, did it come back when it was restarted. */
export const ADR_CHALLENGE = ["yes", "no", "unknown", "na"] as const;
export type AdrChallenge = (typeof ADR_CHALLENGE)[number];
export const ADR_EVENT_KINDS = ["causality_assessed", "sent_to_pvpi", "closed"] as const;
export type AdrEventKind = (typeof ADR_EVENT_KINDS)[number];
/** The WHO-UMC causality categories. */
export const ADR_CAUSALITY = ["certain", "probable", "possible", "unlikely", "conditional", "unclassifiable"] as const;
export type AdrCausality = (typeof ADR_CAUSALITY)[number];
/** How the form went to PvPI: the AMC (ADR monitoring centre) it is attached to, the ADR PvPI app, or e-mail. */
export const ADR_CHANNELS = ["amc", "pvpi_app", "email"] as const;
export type AdrChannel = (typeof ADR_CHANNELS)[number];

const inList = (xs: readonly string[]): string => xs.map((x) => `'${x}'`).join(", ");

export type AdrConcomitant = { name: string; dose: string | null; route: string | null; startDate: string | null; stopDate: string | null; indication: string | null };

export const pharmacyAdrReports = pgTable(
  "pharmacy_adr_reports",
  {
    id: text("id").primaryKey(),
    /** The register's own serial — `ADR-000042` on screen and on paper. An append-only table never re-uses one. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    patientId: text("patient_id").notNull().references(() => patients.id),
    /** Item 7 — the reaction in the reporter's words. */
    reaction: text("reaction").notNull(),
    /** Item 5 — the day it started; item 6 — the day it resolved, when it has. */
    onsetDate: date("onset_date", { mode: "string" }).notNull(),
    recoveryDate: date("recovery_date", { mode: "string" }),
    seriousness: text("seriousness").notNull(),
    outcome: text("outcome").notNull(),
    dechallenge: text("dechallenge").notNull(),
    rechallenge: text("rechallenge").notNull(),
    /** Item 4. */
    weightKg: numeric("weight_kg", { precision: 5, scale: 1 }),
    /** Item 11 — concomitant medicines, including self-medication and herbal remedies. */
    concomitants: jsonb("concomitants").$type<AdrConcomitant[]>().notNull().default(sql`'[]'::jsonb`),
    /** Item 12 — relevant tests and laboratory data, with dates. */
    relevantTests: text("relevant_tests"),
    /** Item 13 — relevant medical and medication history (pregnancy, hepatic or renal dysfunction, alcohol …). */
    relevantHistory: text("relevant_history"),
    reportedBy: text("reported_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pharmacy_adr_reports_seq_ux").on(t.seq),
    index("pharmacy_adr_reports_patient_idx").on(t.patientId),
    index("pharmacy_adr_reports_created_idx").on(t.createdAt),
    check("pharmacy_adr_reports_seriousness_ck", sql.raw(`seriousness in (${inList(ADR_SERIOUSNESS)})`)),
    check("pharmacy_adr_reports_outcome_ck", sql.raw(`outcome in (${inList(ADR_OUTCOMES)})`)),
    check("pharmacy_adr_reports_dechallenge_ck", sql.raw(`dechallenge in (${inList(ADR_CHALLENGE)})`)),
    check("pharmacy_adr_reports_rechallenge_ck", sql.raw(`rechallenge in (${inList(ADR_CHALLENGE)})`)),
    check("pharmacy_adr_reports_reaction_ck", sql`btrim(${t.reaction}) <> ''`),
    check("pharmacy_adr_reports_recovery_ck", sql`${t.recoveryDate} is null or ${t.recoveryDate} >= ${t.onsetDate}`),
    check("pharmacy_adr_reports_concomitants_ck", sql`jsonb_typeof(${t.concomitants}) = 'array'`),
  ],
);

export const pharmacyAdrSuspects = pgTable(
  "pharmacy_adr_suspects",
  {
    id: text("id").primaryKey(),
    reportId: text("report_id").notNull().references(() => pharmacyAdrReports.id),
    /** 1-based order on the form. */
    position: integer("position").notNull(),
    /** The moiety, when the drug is in the formulary — what the allergy book matches the next prescription by. */
    saltId: text("salt_id").references(() => formularySalts.id),
    /** The drug as the form names it (brand or generic). */
    name: text("name").notNull(),
    itemId: text("item_id").references(() => items.id),
    batchNo: text("batch_no"),
    manufacturer: text("manufacturer"),
    dose: text("dose"),
    route: text("route"),
    frequency: text("frequency"),
    indication: text("indication"),
    startDate: date("start_date", { mode: "string" }),
    stopDate: date("stop_date", { mode: "string" }),
    /** The dispense it was handed over on, when the pharmacy gave it. */
    dispenseId: text("dispense_id").references(() => pharmacyDispenses.id),
    /** The patient's allergy this suspect wrote — NOT NULL: the loop has to close (D1). */
    allergyId: text("allergy_id").notNull().references(() => patientAllergies.id),
  },
  (t) => [
    uniqueIndex("pharmacy_adr_suspects_position_ux").on(t.reportId, t.position),
    check("pharmacy_adr_suspects_name_ck", sql`btrim(${t.name}) <> ''`),
    check("pharmacy_adr_suspects_dates_ck", sql`${t.stopDate} is null or ${t.startDate} is null or ${t.stopDate} >= ${t.startDate}`),
  ],
);

export const pharmacyAdrEvents = pgTable(
  "pharmacy_adr_events",
  {
    id: text("id").primaryKey(),
    reportId: text("report_id").notNull().references(() => pharmacyAdrReports.id),
    kind: text("kind").notNull(),
    /** `causality_assessed` — the WHO-UMC category. */
    causality: text("causality"),
    /** `sent_to_pvpi` — the day it went, how, and the reference PvPI or the AMC gave back. */
    sentOn: date("sent_on", { mode: "string" }),
    channel: text("channel"),
    pvpiRef: text("pvpi_ref"),
    note: text("note"),
    recordedBy: text("recorded_by").notNull().references(() => users.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("pharmacy_adr_events_report_idx").on(t.reportId, t.recordedAt),
    /** A report goes to PvPI once and closes once; causality may be re-assessed. */
    uniqueIndex("pharmacy_adr_events_sent_ux").on(t.reportId).where(sql`kind = 'sent_to_pvpi'`),
    uniqueIndex("pharmacy_adr_events_closed_ux").on(t.reportId).where(sql`kind = 'closed'`),
    check("pharmacy_adr_events_kind_ck", sql.raw(`kind in (${inList(ADR_EVENT_KINDS)})`)),
    check("pharmacy_adr_events_causality_ck",
      sql.raw(`(kind = 'causality_assessed') = (causality is not null) and (causality is null or causality in (${inList(ADR_CAUSALITY)}))`)),
    check("pharmacy_adr_events_sent_ck",
      sql.raw(`(kind = 'sent_to_pvpi') = (sent_on is not null and channel is not null) and (channel is null or channel in (${inList(ADR_CHANNELS)})) and (kind = 'sent_to_pvpi' or pvpi_ref is null)`)),
  ],
);

/**
 * ═══ PHARMACY STAGE D2 — THE MEDICATION ERROR AND NEAR-MISS LOG (NABH MOM, NCC MERP index A–I) ═══
 *
 * Two tables, both APPEND-ONLY by trigger (the migration hand-carries it, the D1 shape):
 *
 *   `pharmacy_medication_incidents`       — one incident as it was reported: near miss or error, the stage it
 *                                           happened at, what went wrong, the NCC MERP category, what
 *                                           contributed, what happened in the reporter's words. Optionally
 *                                           the patient, the dispense line and the item it concerned.
 *   `pharmacy_medication_incident_events` — every later act: `reviewed` (root cause, action taken) and
 *                                           `closed`. A state change is a new row, never an edit.
 *
 * ═══ BLAME-FREE ═══
 *
 * `reported_by` is the reporter's user id — the audit trail keeps it. `reporter_role` is the role through
 * which that person held `pharmacy.incidents.record` WHEN they reported, snapshotted so a later change of
 * post does not rewrite who-reported-as-what. Only a holder of `pharmacy.incidents.review` is ever told the
 * name; everyone else, and every export and report, sees the role (`modules/pharmacy/incidents.ts`).
 *
 * ═══ KIND AGREES WITH CATEGORY — a CHECK, not a convention ═══
 *
 * NCC MERP: A (circumstances capable of causing error) and B (an error that did not reach the patient) are
 * near misses; C–I reached the patient and are errors. The NABH indicator counts errors per 1,000 dispensed
 * lines, so a row whose kind contradicts its category would silently move the hospital's number.
 */
export const MED_INCIDENT_KINDS = ["near_miss", "error"] as const;
export type MedIncidentKind = (typeof MED_INCIDENT_KINDS)[number];
export const MED_INCIDENT_STAGES = ["prescribing", "transcribing", "dispensing", "administration", "monitoring"] as const;
export type MedIncidentStage = (typeof MED_INCIDENT_STAGES)[number];
export const MED_INCIDENT_TYPES = [
  "wrong_drug", "wrong_strength", "wrong_dose", "wrong_quantity", "wrong_patient", "wrong_route", "expired", "lasa_mixup", "omission", "other",
] as const;
export type MedIncidentType = (typeof MED_INCIDENT_TYPES)[number];
/** The NCC MERP Index for Categorizing Medication Errors. */
export const NCC_MERP_CATEGORIES = ["A", "B", "C", "D", "E", "F", "G", "H", "I"] as const;
export type NccMerpCategory = (typeof NCC_MERP_CATEGORIES)[number];
/** A and B never reached the patient. */
export const NEAR_MISS_CATEGORIES = ["A", "B"] as const;
export const MED_INCIDENT_FACTORS = ["lasa", "look_alike_packaging", "illegible_rx", "workload", "interruption", "other"] as const;
export type MedIncidentFactor = (typeof MED_INCIDENT_FACTORS)[number];
export const MED_INCIDENT_EVENT_KINDS = ["reviewed", "closed"] as const;
export type MedIncidentEventKind = (typeof MED_INCIDENT_EVENT_KINDS)[number];

export const pharmacyMedicationIncidents = pgTable(
  "pharmacy_medication_incidents",
  {
    id: text("id").primaryKey(),
    /** The log's own serial — `MI-000042` on screen. An append-only table never re-uses one. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    kind: text("kind").notNull(),
    stage: text("stage").notNull(),
    type: text("type").notNull(),
    category: text("category").notNull(),
    patientId: text("patient_id").references(() => patients.id),
    dispenseLineId: text("dispense_line_id").references(() => pharmacyDispenseLines.id),
    itemId: text("item_id").references(() => items.id),
    /** Contributing factors, a multi-select; each a member of `MED_INCIDENT_FACTORS`. */
    factors: text("factors").array().notNull().default(sql`'{}'::text[]`),
    whatHappened: text("what_happened").notNull(),
    /** The audit trail's reporter. Shown by name only to `pharmacy.incidents.review`. */
    reportedBy: text("reported_by").notNull().references(() => users.id),
    /** The role the reporter recorded under, snapshotted — what everyone else, and every export, is shown. */
    reporterRole: text("reporter_role").notNull().references(() => roles.key),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pharmacy_medication_incidents_seq_ux").on(t.seq),
    index("pharmacy_medication_incidents_created_idx").on(t.createdAt),
    index("pharmacy_medication_incidents_patient_idx").on(t.patientId),
    check("pharmacy_medication_incidents_kind_ck", sql.raw(`kind in (${inList(MED_INCIDENT_KINDS)})`)),
    check("pharmacy_medication_incidents_stage_ck", sql.raw(`stage in (${inList(MED_INCIDENT_STAGES)})`)),
    check("pharmacy_medication_incidents_type_ck", sql.raw(`type in (${inList(MED_INCIDENT_TYPES)})`)),
    check("pharmacy_medication_incidents_category_ck", sql.raw(`category in (${inList(NCC_MERP_CATEGORIES)})`)),
    /** NCC MERP: A–B never reached the patient (near miss); C–I did (error). The indicator counts on this. */
    check("pharmacy_medication_incidents_kind_category_ck",
      sql.raw(`(kind = 'near_miss') = (category in (${inList(NEAR_MISS_CATEGORIES)}))`)),
    check("pharmacy_medication_incidents_factors_ck", sql.raw(`factors <@ array[${inList(MED_INCIDENT_FACTORS)}]::text[]`)),
    check("pharmacy_medication_incidents_what_ck", sql`btrim(${t.whatHappened}) <> ''`),
  ],
);

export const pharmacyMedicationIncidentEvents = pgTable(
  "pharmacy_medication_incident_events",
  {
    id: text("id").primaryKey(),
    incidentId: text("incident_id").notNull().references(() => pharmacyMedicationIncidents.id),
    kind: text("kind").notNull(),
    /** `reviewed` — why it happened, and what was changed so it does not happen again. */
    rootCause: text("root_cause"),
    actionTaken: text("action_taken"),
    note: text("note"),
    recordedBy: text("recorded_by").notNull().references(() => users.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("pharmacy_medication_incident_events_incident_idx").on(t.incidentId, t.recordedAt),
    /** An incident closes once; a review may be revised (the latest counts). */
    uniqueIndex("pharmacy_medication_incident_events_closed_ux").on(t.incidentId).where(sql`kind = 'closed'`),
    check("pharmacy_medication_incident_events_kind_ck", sql.raw(`kind in (${inList(MED_INCIDENT_EVENT_KINDS)})`)),
    check("pharmacy_medication_incident_events_review_ck",
      sql.raw(`(kind = 'reviewed') = (root_cause is not null and btrim(root_cause) <> '' and action_taken is not null and btrim(action_taken) <> '')
        and (kind = 'reviewed' or (root_cause is null and action_taken is null))`)),
  ],
);

/**
 * ═══ PHARMACY STAGE D3 — THE FRIDGE TEMPERATURE LOG AND THE EXCURSION HOLD (D&C Rules 1945, NABH MOM) ═══
 *
 * Six tables:
 *
 *   `pharmacy_cold_units`             — a fridge in a store: a label, the range it must hold (2.0–8.0 °C by
 *                                       default), active or not. A MASTER row, edited in place by the service
 *                                       under `pharmacy.coldchain.manage`, every edit an audit event with the
 *                                       before and after (`coldchain.unit_saved`); the trigger refuses a DELETE
 *                                       and any change of the store or of who created it.
 *   `pharmacy_cold_readings`          — APPEND-ONLY by trigger: the thermometer's current, and its min and max
 *                                       since the last reset, one decimal place, who read it and when.
 *   `pharmacy_cold_excursions`        — opened by the service in the reading's own transaction when any of
 *                                       current/min/max is outside the unit's range. At most ONE open per unit
 *                                       (a partial unique index on `closed_at is null`). `closed_at` is the
 *                                       one column that may change, once, from null — the status-column
 *                                       exception of the stage's shared rules; the close itself is a row below.
 *   `pharmacy_cold_excursion_batches` — APPEND-ONLY: the batches the excursion put on hold, FROZEN when it
 *                                       opened — every batch of a `cold_2_8` item with stock on hand in the
 *                                       unit's store at that instant.
 *   `pharmacy_cold_excursion_closes`  — APPEND-ONLY: who closed it and when, one per excursion; and
 *   `pharmacy_cold_excursion_decisions` — APPEND-ONLY: one decision per held batch, `release` with the reason
 *                                       (the product's stability data) or `write_off` with the materials
 *                                       write-off it raised.
 */
export const COLD_EXCURSION_DECISIONS = ["release", "write_off"] as const;
export type ColdExcursionDecision = (typeof COLD_EXCURSION_DECISIONS)[number];
/** The storage class a fridge excursion puts on hold. */
export const COLD_STORAGE_CLASS = "cold_2_8";
/** A thermometer reading outside this is a typing slip, not a temperature. */
const COLD_READING_BOUNDS = "between -50 and 60";

export const pharmacyColdUnits = pgTable(
  "pharmacy_cold_units",
  {
    id: text("id").primaryKey(),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    label: text("label").notNull(),
    lowC: numeric("low_c", { precision: 4, scale: 1 }).notNull().default("2.0"),
    highC: numeric("high_c", { precision: 4, scale: 1 }).notNull().default("8.0"),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("pharmacy_cold_units_store_label_ux").using("btree", t.storeResourceId, sql`lower(${t.label})`),
    check("pharmacy_cold_units_label_ck", sql`btrim(${t.label}) <> ''`),
    check("pharmacy_cold_units_range_ck", sql.raw(`low_c < high_c and low_c ${COLD_READING_BOUNDS} and high_c ${COLD_READING_BOUNDS}`)),
  ],
);

export const pharmacyColdReadings = pgTable(
  "pharmacy_cold_readings",
  {
    id: text("id").primaryKey(),
    unitId: text("unit_id").notNull().references(() => pharmacyColdUnits.id),
    currentC: numeric("current_c", { precision: 4, scale: 1 }).notNull(),
    /** The min/max thermometer's minimum and maximum since it was last reset. */
    minC: numeric("min_c", { precision: 4, scale: 1 }).notNull(),
    maxC: numeric("max_c", { precision: 4, scale: 1 }).notNull(),
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
    takenBy: text("taken_by").notNull().references(() => users.id),
    note: text("note"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("pharmacy_cold_readings_unit_taken_idx").on(t.unitId, t.takenAt),
    check("pharmacy_cold_readings_order_ck", sql.raw(`min_c <= current_c and current_c <= max_c`)),
    check("pharmacy_cold_readings_bounds_ck", sql.raw(`min_c ${COLD_READING_BOUNDS} and max_c ${COLD_READING_BOUNDS}`)),
  ],
);

export const pharmacyColdExcursions = pgTable(
  "pharmacy_cold_excursions",
  {
    id: text("id").primaryKey(),
    /** The register's serial — `CE-000042` on screen. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    unitId: text("unit_id").notNull().references(() => pharmacyColdUnits.id),
    /** Copied from the unit: the store whose batches are held. */
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    /** The reading that was out of range. */
    readingId: text("reading_id").notNull().references(() => pharmacyColdReadings.id),
    /** The range the reading was judged against, as it stood then. */
    lowC: numeric("low_c", { precision: 4, scale: 1 }).notNull(),
    highC: numeric("high_c", { precision: 4, scale: 1 }).notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    /** Set once, by the close, in the close's transaction; the only column the trigger lets change. */
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("pharmacy_cold_excursions_seq_ux").on(t.seq),
    uniqueIndex("pharmacy_cold_excursions_reading_ux").on(t.readingId),
    /** At most one open excursion per unit. */
    uniqueIndex("pharmacy_cold_excursions_open_ux").on(t.unitId).where(sql`closed_at is null`),
    index("pharmacy_cold_excursions_store_idx").on(t.storeResourceId),
  ],
);

export const pharmacyColdExcursionBatches = pgTable(
  "pharmacy_cold_excursion_batches",
  {
    excursionId: text("excursion_id").notNull().references(() => pharmacyColdExcursions.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    itemId: text("item_id").notNull().references(() => items.id),
    /** On hand in the store when the excursion opened. */
    qtyOnHand: integer("qty_on_hand").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.excursionId, t.batchId], name: "pharmacy_cold_excursion_batches_pk" }),
    index("pharmacy_cold_excursion_batches_batch_idx").on(t.batchId),
    check("pharmacy_cold_excursion_batches_qty_ck", sql`${t.qtyOnHand} > 0`),
  ],
);

export const pharmacyColdExcursionCloses = pgTable(
  "pharmacy_cold_excursion_closes",
  {
    excursionId: text("excursion_id").primaryKey().references(() => pharmacyColdExcursions.id),
    note: text("note"),
    closedBy: text("closed_by").notNull().references(() => users.id),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
  },
);

export const pharmacyColdExcursionDecisions = pgTable(
  "pharmacy_cold_excursion_decisions",
  {
    id: text("id").primaryKey(),
    excursionId: text("excursion_id").notNull(),
    batchId: text("batch_id").notNull(),
    decision: text("decision").notNull(),
    /** `release` — why the batch is still good: the product's stability data. */
    reason: text("reason"),
    /** `write_off` — the destruction write-off it raised (materials, approval by the MS). */
    writeOffId: text("write_off_id").references(() => stockWriteOffs.id),
    decidedBy: text("decided_by").notNull().references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.excursionId, t.batchId], foreignColumns: [pharmacyColdExcursionBatches.excursionId, pharmacyColdExcursionBatches.batchId], name: "pharmacy_cold_excursion_decisions_batch_fk" }),
    uniqueIndex("pharmacy_cold_excursion_decisions_batch_ux").on(t.excursionId, t.batchId),
    index("pharmacy_cold_excursion_decisions_held_idx").on(t.batchId).where(sql`decision = 'write_off'`),
    check("pharmacy_cold_excursion_decisions_decision_ck", sql.raw(`decision in (${inList(COLD_EXCURSION_DECISIONS)})`)),
    check("pharmacy_cold_excursion_decisions_shape_ck",
      sql.raw(`(decision = 'release') = (reason is not null and btrim(reason) <> '') and (decision = 'write_off') = (write_off_id is not null)`)),
  ],
);

/**
 * ═══ PHARMACY STAGE D4 — CRASH-CART AND EMERGENCY-TRAY CHECKS (NABH MOM: emergency medications are available,
 * standardised, checked and replenished promptly after use) ═══
 *
 * A TRAY IS A STORE: a `resources` row of kind `store`, a child of `PHARM-OPD`, `attributes.tray = true` and a
 * location label. Its stock is real stock, so FEFO, expiry and the ledger already work. Three tables:
 *
 *   `pharmacy_tray_templates`   — the fixed list: item and par quantity per tray, and an optional expiry margin
 *                                 (days; 30 when null). A MASTER row edited in place under `pharmacy.trays.manage`,
 *                                 every save a `trays.template_saved` event with the before and the after (D3's
 *                                 fridge shape). The trigger refuses DELETE (set it inactive) and any change of
 *                                 tray, item or creator.
 *   `pharmacy_tray_checks`      — APPEND-ONLY: daily seal / monthly full / after use; the seal seen and the new
 *                                 seal; the result the SERVER decided (`ok` / `deficient`) and why (`findings`);
 *                                 after use, the optional patient and the event. The ONE change it takes is the
 *                                 restock (`restock_transfer_id`, `restocked_by`, `restocked_at`), once, from null —
 *                                 the status-column exception of the stage's shared rules.
 *   `pharmacy_tray_check_lines` — APPEND-ONLY: per template item, the par then, the quantity present, the earliest
 *                                 expiry seen, the batch if scanned, how many of those expire inside the margin,
 *                                 what the use consumed from the ledger, and the quantity the restock is to issue.
 */
export const TRAY_CHECK_KINDS = ["daily_seal", "monthly_full", "after_use"] as const;
export type TrayCheckKind = (typeof TRAY_CHECK_KINDS)[number];
export const TRAY_CHECK_RESULTS = ["ok", "deficient"] as const;
export type TrayCheckResult = (typeof TRAY_CHECK_RESULTS)[number];

export const pharmacyTrayTemplates = pgTable(
  "pharmacy_tray_templates",
  {
    id: text("id").primaryKey(),
    trayResourceId: text("tray_resource_id").notNull().references(() => resources.id),
    itemId: text("item_id").notNull().references(() => items.id),
    /** Base units the tray holds when complete. */
    parQty: integer("par_qty").notNull(),
    /** A line expiring within this many days is deficient; null is the stage's 30. */
    minExpiryDays: integer("min_expiry_days"),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("pharmacy_tray_templates_tray_item_ux").on(t.trayResourceId, t.itemId),
    check("pharmacy_tray_templates_par_ck", sql`${t.parQty} > 0 and ${t.parQty} <= 10000`),
    check("pharmacy_tray_templates_margin_ck", sql`${t.minExpiryDays} is null or (${t.minExpiryDays} between 0 and 365)`),
  ],
);

export const pharmacyTrayChecks = pgTable(
  "pharmacy_tray_checks",
  {
    id: text("id").primaryKey(),
    /** The register's serial — `TC-000042` on screen. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    trayResourceId: text("tray_resource_id").notNull().references(() => resources.id),
    kind: text("kind").notNull(),
    sealSeen: text("seal_seen"),
    sealNew: text("seal_new"),
    /** Decided by the server from the lines and the seal, never taken from the client. */
    result: text("result").notNull(),
    /** Why it is deficient: `seal_mismatch`, `short`, `expiring`. Empty when ok. */
    findings: jsonb("findings").$type<string[]>().notNull().default([]),
    /** `after_use` only: whom the tray was used on, if known, and the event ("code blue OPD 2"). */
    patientId: text("patient_id").references(() => patients.id),
    event: text("event"),
    note: text("note"),
    checkedBy: text("checked_by").notNull().references(() => users.id),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    /** The restock from PHARM-OPD this deficient check raised: set once, from null, all three together. */
    restockTransferId: text("restock_transfer_id").references(() => transfers.id),
    restockedBy: text("restocked_by").references(() => users.id),
    restockedAt: timestamp("restocked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("pharmacy_tray_checks_seq_ux").on(t.seq),
    index("pharmacy_tray_checks_tray_at_idx").on(t.trayResourceId, t.checkedAt),
    check("pharmacy_tray_checks_kind_ck", sql.raw(`kind in (${inList(TRAY_CHECK_KINDS)})`)),
    check("pharmacy_tray_checks_result_ck", sql.raw(`result in (${inList(TRAY_CHECK_RESULTS)})`)),
    check("pharmacy_tray_checks_after_use_ck", sql.raw(`kind = 'after_use' or (patient_id is null and event is null)`)),
    check("pharmacy_tray_checks_restock_ck",
      sql.raw(`(restock_transfer_id is null) = (restocked_by is null) and (restock_transfer_id is null) = (restocked_at is null) and (restock_transfer_id is null or result = 'deficient')`)),
  ],
);

export const pharmacyTrayCheckLines = pgTable(
  "pharmacy_tray_check_lines",
  {
    checkId: text("check_id").notNull().references(() => pharmacyTrayChecks.id),
    itemId: text("item_id").notNull().references(() => items.id),
    /** The template's par when the check was made. */
    parQty: integer("par_qty").notNull(),
    qtyPresent: integer("qty_present").notNull(),
    earliestExpiry: date("earliest_expiry"),
    /** The batch, if the checker scanned one. */
    batchId: text("batch_id").references(() => stockBatches.id),
    /** Of what is present, how many expire inside the margin (to be replaced). */
    qtyExpiring: integer("qty_expiring").notNull().default(0),
    /** `after_use`: what left the tray's ledger as consumption (on hand less present). */
    qtyUsed: integer("qty_used").notNull().default(0),
    /** What the restock issues for this line: par less present, plus the expiring. */
    qtyRestock: integer("qty_restock").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.checkId, t.itemId], name: "pharmacy_tray_check_lines_pk" }),
    check("pharmacy_tray_check_lines_qty_ck",
      sql.raw(`par_qty > 0 and qty_present >= 0 and qty_expiring >= 0 and qty_expiring <= qty_present and qty_used >= 0 and qty_restock >= 0`)),
  ],
);

/**
 * OWNER RULING 2026-10-02 (quick desk mode) — the pharmacy desk's own settings. ONE ROW (`id = 'main'`,
 * the `materials_settings` shape), and its ABSENCE is the default: no row means every setting is off.
 *
 * `quick_desk` — when true, the desk bills a paper prescription without three of its checks: the photo
 * of a Schedule H/H1 paper, the state-council registration of the person at the counter (verify and a
 * scheduled hand-over), and the slip cross-confirm before the bill (`settings.ts`). OFF until the owner
 * turns it on. Changed only by a holder of `pharmacy.licences.manage`; every change is the
 * `pharmacy_settings.changed` event.
 */
export const pharmacySettings = pgTable(
  "pharmacy_settings",
  {
    id: text("id").primaryKey(),
    quickDesk: boolean("quick_desk").notNull().default(false),
    /** #1066 — items each pharmacy person is given to count blind on an IST day they sign in (0 = off, at most 30). */
    cycleCountItems: integer("cycle_count_items").notNull().default(10),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check("pharmacy_settings_one_row_ck", sql`${t.id} = 'main'`),
    check("pharmacy_settings_cycle_count_items_ck", sql`${t.cycleCountItems} between 0 and 30`),
  ],
);

/**
 * OWNER RULING 2026-10-02 (pharmacy credit) — the pharmacy's own book of the credit a patient KEPT from
 * a return instead of taking a refund, and of where it was USED. Billing's ledger holds the money (the
 * surplus goes back onto the receipt it came from, where it is the patient's advance); this table is
 * what says WHICH unallocated money is pharmacy credit, so a deposit held for something else — or the
 * change-due remainder of a cash receipt — is never spent at this counter.
 *
 *   `kept` — a return's credit note freed `amount_paise` on `receipt_id`; `invoice_id` is the bill
 *            returned against, `credit_note_id` its credit note.
 *   `used` — `amount_paise` of `receipt_id` settled `invoice_id`, the NEW bill.
 *
 * Append-only: a balance is Σ kept − Σ used per receipt, never a column anybody updates.
 */
export const pharmacyCreditMoves = pgTable(
  "pharmacy_credit_moves",
  {
    id: text("id").primaryKey(),
    patientId: text("patient_id").notNull().references(() => patients.id),
    kind: text("kind").notNull(),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    receiptId: text("receipt_id").notNull(),
    invoiceId: text("invoice_id").notNull().references(() => invoices.id),
    creditNoteId: text("credit_note_id"),
    dispenseId: text("dispense_id").references(() => pharmacyDispenses.id),
    actorId: text("actor_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check("pharmacy_credit_moves_kind_ck", sql`${t.kind} in ('kept', 'used')`),
    check("pharmacy_credit_moves_amount_ck", sql`${t.amountPaise} > 0`),
    check("pharmacy_credit_moves_kept_ck", sql`${t.kind} <> 'kept' or ${t.creditNoteId} is not null`),
    index("pharmacy_credit_moves_patient_idx").on(t.patientId),
    index("pharmacy_credit_moves_invoice_idx").on(t.invoiceId),
  ],
);

/**
 * ═══ SPEC #1070 — A POSTED BILL'S NON-MONEY DETAILS, CORRECTED WITHOUT CANCELLING IT ═══
 *
 * One row per field a correction changed: the bill (`invoice_id`, and the dispense or walk-in sale it is the bill of),
 * the field, what it read before and what it reads now, the reason, who and when. `act_id` groups the rows one
 * submission wrote. Money, lines, tax, tender and the patient are never fields here (`bill-correction.ts` refuses them).
 *
 * The registers are not edited: `pharmacy_reg_h1` refuses UPDATE by trigger, so its reader shows a prescriber
 * correction from these rows beside the entry as written. These rows refuse UPDATE and DELETE the same way
 * (migration 0251): a wrong correction is corrected by a further one.
 *
 * `scheduled` — the bill carries a Schedule H/H1 line (a prescriber correction then needs the in-charge and is
 * listed on the owner's Exceptions page). `notification_id` — the bill message a phone correction queued.
 */
export const BILL_CORRECTION_FIELDS = [
  "prescriber_name", "prescriber_reg_no", "prescriber_address", "rx_date", "prescriber_doctor",
  "collector_name", "collector_relation", "remark", "phone",
] as const;
export type BillCorrectionField = (typeof BILL_CORRECTION_FIELDS)[number];

export const pharmacyBillCorrections = pgTable(
  "pharmacy_bill_corrections",
  {
    seq: bigserial("seq", { mode: "number" }).notNull(),
    id: text("id").primaryKey(),
    actId: text("act_id").notNull(),
    invoiceId: text("invoice_id").notNull().references(() => invoices.id),
    dispenseId: text("dispense_id").references(() => pharmacyDispenses.id),
    retailSaleId: text("retail_sale_id").references(() => pharmacyRetailSales.id),
    field: text("field").$type<BillCorrectionField>().notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    reason: text("reason").notNull(),
    scheduled: boolean("scheduled").notNull(),
    correctedBy: text("corrected_by").notNull().references(() => users.id),
    correctedAt: timestamp("corrected_at", { withTimezone: true }).notNull(),
    notificationId: text("notification_id"),
  },
  (t) => [
    index("pharmacy_bill_corrections_invoice_idx").on(t.invoiceId, t.seq),
    index("pharmacy_bill_corrections_at_idx").on(t.correctedAt),
    check("pharmacy_bill_corrections_one_bill_ck", sql`(${t.dispenseId} is null) <> (${t.retailSaleId} is null)`),
    check("pharmacy_bill_corrections_field_ck", sql`${t.field} in ('prescriber_name', 'prescriber_reg_no', 'prescriber_address', 'rx_date', 'prescriber_doctor', 'collector_name', 'collector_relation', 'remark', 'phone')`),
    check("pharmacy_bill_corrections_reason_ck", sql`btrim(${t.reason}) <> ''`),
    check("pharmacy_bill_corrections_changed_ck", sql`${t.oldValue} is distinct from ${t.newValue}`),
  ],
);

/**
 * SPEC #1073 — A UPI QR FOR THE EXACT BILL, PENDING UNTIL THE CASHIER CONFIRMS (owner 2026-11-29, ruling 0103).
 *
 * One row per QR the counter drew. Showing the QR is the act this row records: a payment ASKED for, of
 * `amount_paise` to the hospital UPI id `vpa` (the one tele-call uses), never a payment received. No invoice and
 * no receipt exist while it is `pending`; the cashier's "Received" with the UPI reference bills it through the
 * counter's own bill path and stamps `invoice_id`. Any change to the bill, or "Change mode", makes it `voided`;
 * after `expires_at` (15 minutes) it is `lapsed`. A voided or lapsed row stays: the shift lists them so the
 * cashier checks the UPI app for money that came anyway.
 *
 *   `dispense` — the OPD desk's picked ticket (`dispense_id`); its reservations are held while pending.
 *   `walk_in`  — the walk-in cart (`draft_id`, the sale's id once sold); its batches are held by materials
 *                reservations (ref `pharmacy_upi_hold`, ref id = this row) for the same 15 minutes.
 *
 * `lines` is the bill the QR was drawn for (dispense: line, batch, quantity; walk-in: the planned cart), so a
 * confirm against a changed bill is refused. `seq` names a walk-in hold on the patient's UPI app ("W-12").
 */
export const pharmacyUpiQrs = pgTable(
  "pharmacy_upi_qrs",
  {
    id: text("id").primaryKey(),
    seq: integer("seq").notNull().generatedAlwaysAsIdentity(),
    kind: text("kind").notNull(),
    dispenseId: text("dispense_id").references(() => pharmacyDispenses.id),
    draftId: text("draft_id"),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    patientId: text("patient_id").references(() => patients.id),
    /** What the QR asks for: the UPI part (all of it for UPI alone; the rest after the cash in a split). */
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    cashPaise: bigint("cash_paise", { mode: "number" }).notNull().default(0),
    /** The bill's payable under the tender's rounding (0019) when the QR was drawn. */
    payablePaise: bigint("payable_paise", { mode: "number" }).notNull(),
    /** Pharmacy credit (0023) spent on the bill first. */
    creditPaise: bigint("credit_paise", { mode: "number" }).notNull().default(0),
    discount: jsonb("discount"),
    lines: jsonb("lines").notNull(),
    vpa: text("vpa").notNull(),
    payeeName: text("payee_name").notNull().default(""),
    status: text("status").notNull().default("pending"),
    raisedBy: text("raised_by").notNull().references(() => users.id),
    raisedAt: timestamp("raised_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    closedBy: text("closed_by"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closeReason: text("close_reason"),
    upiRef: text("upi_ref"),
    invoiceId: text("invoice_id").references(() => invoices.id),
  },
  (t) => [
    check("pharmacy_upi_qrs_kind_ck", sql`${t.kind} in ('dispense', 'walk_in')`),
    check("pharmacy_upi_qrs_doc_ck", sql`(${t.kind} = 'dispense' and ${t.dispenseId} is not null) or (${t.kind} = 'walk_in' and ${t.draftId} is not null)`),
    check("pharmacy_upi_qrs_status_ck", sql`${t.status} in ('pending', 'confirmed', 'voided', 'lapsed')`),
    check("pharmacy_upi_qrs_money_ck", sql`${t.amountPaise} > 0 and ${t.cashPaise} >= 0 and ${t.creditPaise} >= 0 and ${t.payablePaise} > 0`),
    check("pharmacy_upi_qrs_confirmed_ck", sql`${t.status} <> 'confirmed' or (${t.upiRef} is not null and ${t.invoiceId} is not null)`),
    check("pharmacy_upi_qrs_closed_ck", sql`${t.status} = 'pending' or ${t.closedAt} is not null`),
    uniqueIndex("pharmacy_upi_qrs_pending_dispense_ux").on(t.dispenseId).where(sql`${t.status} = 'pending' and ${t.dispenseId} is not null`),
    uniqueIndex("pharmacy_upi_qrs_pending_draft_ux").on(t.draftId).where(sql`${t.status} = 'pending' and ${t.draftId} is not null`),
    index("pharmacy_upi_qrs_raised_idx").on(t.raisedBy, t.raisedAt),
    index("pharmacy_upi_qrs_pending_idx").on(t.status, t.expiresAt),
  ],
);
