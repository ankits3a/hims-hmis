import { sql } from "drizzle-orm";
import {
  bigint, bigserial, boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text,
  timestamp, uniqueIndex,
} from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { formularyMedicines } from "./formulary";
import { resources } from "./resources";

/**
 * PLAN 14 T1 — MATERIALS: the first tables in this system that know a box of anything EXISTS.
 *
 * ═══ WHAT WAS TRUE BEFORE THIS FILE ═══
 *
 * OPD prescribes against a formulary (16a) and bills against a tariff (06/08), and nothing anywhere
 * recorded that a strip of a drug was on a shelf, which shelf, which batch, when it expires, what
 * MRP is printed on it, or WHO OWNS IT. `grep -rli vendor apps/core/src --include=*.ts` returned
 * zero non-test files at kickoff. Plan 15's mini-OT cannot exist without this: its central money
 * event is an implant scanned on use, and a scan-on-use needs a consignment lot to deploy FROM and
 * a ledger to write TO.
 *
 * ═══ THE SIXTEEN TABLES, AND WHY THEY ARE ONE FAMILY ═══
 *
 * Four masters (`items`, `item_uoms`, `item_barcodes`, `item_price_regulations`), three vendor
 * tables (`vendors`, `vendor_documents`, `vendor_bank_changes`), two batch tables (`stock_batches`,
 * `consignment_lots`), three ledger tables (`stock_ledger`, `stock_balances`, `stock_reservations`),
 * and two document pairs (`transfers`/`transfer_lines`, `grns`/`grn_lines`). Built per module, this
 * is ledger §2.54's mechanism applied to the most-copied table family in any hospital system —
 * pharmacy, the lab, the OT and the ward would each grow their own and the four would disagree by
 * the end of the first quarter. One ledger, in `materials`; every other module is a CALLER (§ 4A
 * item 2).
 *
 * ═══ AN ITEM IS NOT A MEDICINE (DD3) ═══
 *
 * `items.formulary_medicine_id` is a NULLABLE FK into `formulary_medicines` with a CHECK that makes
 * it exactly-iff: `(class = 'drug') = (formulary_medicine_id IS NOT NULL)`. Composition, salts,
 * strength and the schedule flag stay in the formulary and are NEVER copied here — that is 16a's
 * whole reason for existing, and a second copy of a drug's moiety list is a second answer to
 * "is this patient allergic to it". Non-drug classes (a glove, an implant, a reagent) have no
 * medicine and MUST NOT invent one; the CHECK enforces both directions because a `consumable` that
 * points at a medicine is the same defect wearing the other mask.
 *
 * **Packs are UoM rows, not items** (§ 4A item 1, PROVISIONAL). Brand × strength × form is the
 * formulary's grain and it is the item's grain; a box of 10 strips of 10 tablets is two
 * `item_uoms` rows over one item, and a pack barcode is an `item_barcodes` row carrying
 * `pack_uom`. If Plan 16 needs pack-level PRICING it already has `item_price_regulations.mrp_uom`.
 *
 * ═══ QUANTITIES ARE INTEGERS IN THE BASE UOM; MONEY IS INTEGER PAISE (DD7) ═══
 *
 * Every `qty_*` column in this file is `integer` and every one of them is in the ITEM'S BASE UNIT.
 * A GRN line captured as "3 boxes" stores `qty_in_uom = 3`, `uom = 'box'`, `qty_base = 300`, and the
 * multiplication happens ONCE, in `uom.ts`, from the item's OWN `item_uoms` table (T3, A2). There is
 * no float anywhere in this family and there is no "quantity in whatever unit the caller had".
 *
 * **`mrp_paise` NEVER travels without `mrp_uom`.** An MRP is printed on a PACK: ₹85 is the strip's
 * price, not the tablet's, and a system that stores the number without the unit has to divide by a
 * multiplier somewhere, in a rounding step nobody audited, to compare it with a per-tablet landed
 * cost. `stock_batches`, `grn_lines` and `item_price_regulations` all carry the pair. `landed_cost_paise`
 * is per BASE unit, always, and the two are compared only after `uom.ts` has put them in one unit
 * (16a DD5: one constant, one owner; ledger §2.93: verify a formula where its operands DIFFER).
 *
 * ═══ OWNERSHIP IS ON THE BATCH, AND IT IS IMMUTABLE (DD5) ═══
 *
 * Spec §11.19-D fix 7 puts the ownership dimension on stock LOCATIONS. This file puts it on
 * `stock_batches.ownership` instead, and the difference is load-bearing: a batch never changes hands
 * without leaving the ledger and re-entering as a different batch. A consignment implant bought
 * outright is a GRN of an OWNED batch, not a flag flip — the flag flip loses the event that the
 * money hung on. Balances are per `(resource, batch)`, so "ownership per location" is a JOIN and
 * fix 7's leakage triangle is a QUERY rather than a column. Immutability has no trigger behind it:
 * it is enforced by there being no write path that touches the column (T5, A11), which is the same
 * thing `resource_status_history`'s append-only property means.
 *
 * The unique key is `(item_id, lower(batch_no), OWNERSHIP)` and the third element is the one that
 * matters: the same physical batch number can arrive twice, once on a purchase challan and once on
 * a consignment challan, and those are two different piles of stock with two different owners and
 * two different money consequences.
 *
 * ═══ THE LEDGER IS APPEND-ONLY AND THE BALANCE CANNOT GO NEGATIVE (DD6) ═══
 *
 * `stock_ledger` has no update path and no delete path anywhere in the codebase. `stock_balances` is
 * the materialised read model — billing, pharmacy and the board query it — and it is written in the
 * SAME transaction that appends the ledger row, after locking the affected rows
 * `order by resource_id, batch_id for update` (the `receipts.ts:637` shape: set-then-rows, never
 * row-then-set). The CHECK below it is the half that survives a caller who forgets:
 * `qty_on_hand >= 0 AND qty_reserved <= qty_on_hand AND qty_frozen <= qty_on_hand`, defending the
 * invariant against EVERY write path including raw SQL in a future migration.
 *
 * **Negative stock is refused in this phase, full stop**, and that is chosen rather than defaulted.
 * A dispense recorded before its GRN during a downtime window is a real case (doc 16 H1) and it is
 * 16c's, with 11c's downtime kit. `occurred_at` MAY precede `recorded_at` — that is the downtime
 * convention and both columns exist for it — but the balance check applies in RECORDED order,
 * because that is the order the rows actually arrived and the only order a lock can serialise.
 *
 * **`seq` IS THE ORDERING KEY** on `stock_ledger`, not `id` and not `occurred_at`. `id` is a ULID
 * and ULIDs are never an ordering key (`ids.ts` WARNING, ledger §3.26); `occurred_at` is injected
 * and two rows can carry the same instant, or an earlier one than the row before them.
 *
 * ═══ VENDORS ARE NOT COUNTERPARTIES (DD4) ═══
 *
 * `counterparties` (Plan 09) has a CHECK closing `payee_class` to three COMMISSION classes, its
 * agreements are attribution and payout terms and its SoD pairs are payout-preparer/approver. A
 * supplier of gloves is none of those things: its SoD pairs are PO-approver/GRN-receiver and
 * custodian/counter, its documents are drug licences and Udyam certificates, and its lifecycle has
 * `blacklisted`. One table carrying both would be `patient_merge_requests.approval_id` again — a
 * column meaning two things. The seam is NAMED rather than built: when 14b exports payment vouchers
 * to Tally, a mapper derives the payee ledger name from either table, and a `payees` view can unify
 * them then.
 *
 * **Bank details are a JSONB object and every read path outside `vendor_bank_changes` masks the
 * account number to its last four** (T4, A7 — doc 09 §7's DPDP class: financial-sensitive, masked
 * in UI, change-controlled). The full new object lives on the change row, behind an owner approval.
 *
 * ═══ IDS ARE ULIDs; `seq` IS FOR ORDERING; MONEY IS `bigint` ═══
 *
 * `bigint(..., { mode: "number" })` for paise, the `regulated_prices` precedent. `integer` for
 * quantities: a hospital that moves more than two billion base units of one item in one movement has
 * a different problem than this column.
 */

/** The audit shape every master in this repo carries — `opd_departments`' columns, same names. */
const auditColumns = {
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * THE TEN ITEM CLASSES, and the list `items_class_ck` enforces.
 *
 * Exported so T3's logic and its tests read the same array the constraint was built from rather
 * than a transcription of it (16a F3: a closed set ships as a CHECK, because an out-of-set value
 * reads to every downstream reader in the SAFE-LOOKING direction — "not a drug", "not batched").
 *
 * `BATCH_MANDATORY_CLASSES` is deliberately NOT here: it is a `materials/config.ts` constant read by
 * exactly one logic file (the GRN gate, DD8 rule 3), because it is a POLICY that a CA or a licensing
 * change may move, and this is a CONSTRAINT that a migration must move.
 */
export const ITEM_CLASS_VALUES = [
  "drug", "consumable", "consumable_dated", "reagent", "implant", "stationery", "linen", "gas",
  "asset", "service",
] as const;

/** DD5's four. `owned` is the default nothing states; the other three all have a counterparty. */
export const OWNERSHIP_VALUES = ["owned", "consignment", "loaner", "donated"] as const;

/**
 * DD6's five reasons, and 14c's sixth: `adjust`, a count's variance written off or on after a second
 * person approved it (`stock_adjustments`). Every ledger row is one of them and the sign is the
 * reason's business.
 */
export const LEDGER_REASON_VALUES = ["grn", "issue", "receive", "consume", "return", "adjust"] as const;

// ═══════════════════════════════════ THE ITEM MASTER ═══════════════════════════════════

/**
 * WHAT A THING IS. One row per purchasable/consumable/stockable article.
 *
 * `class` decides almost everything downstream: whether a medicine is required (the CHECK below),
 * whether batch and expiry are mandatory at the GRN gate (DD8 rule 3, from `config.ts`), and
 * whether MRP is mandatory (rule 6). It is a CHECK rather than a convention for 16a F3's reason.
 *
 * `base_uom` is a STRING and not an FK into `item_uoms`, and that is not laziness: `item_uoms` rows
 * reference the item, so an FK the other way is a cycle, and the invariant that actually matters —
 * "exactly one UoM row has multiplier 1 and its name is `base_uom`" — is not expressible as a
 * foreign key in either direction. It is enforced at the write path and asserted (T3, A3).
 *
 * `shelf_life_days` is nullable and its absence is a FACT: a stationery item has no shelf life, and
 * DD8 rule 5's `min(6 months, 75% of shelf_life)` falls back to the six-month bound when it is null.
 */
/**
 * STORES S1 (#1111, decision 0099) — THE NON-DRUG CATEGORY TREE. Two levels: a top category (parent
 * null) and its sub-categories. Every Stores item names one (`items.category_id`); pharmacy items name
 * none, so the column is nullable and every pharmacy row is unchanged. The depth rule (a sub-category
 * never has children) lives in `modules/stores/items.ts`, which is the only writer.
 */
export const itemCategories = pgTable(
  "item_categories",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    nameHi: text("name_hi"),
    parentId: text("parent_id").references((): AnyPgColumn => itemCategories.id),
    active: boolean("active").notNull().default(true),
    /**
     * STORES S4 (#1114, ruling 0099 Q3) — what gets a QR tag. `always` (medical equipment: every unit, at any
     * value), `from_value` (IT, furniture: a GRN line at ₹5,000 or more per unit before GST is tagged, the rest
     * counted), `never`. A sub-category inherits its top category's rule when its own is weaker
     * (`stores/asset-rules.ts`). Pharmacy reads neither column.
     */
    tagRule: text("tag_rule").notNull().default("never"),
    /** STORES S4 — measuring and therapeutic equipment carries a calibration due date (inherited like `tag_rule`). */
    needsCalibration: boolean("needs_calibration").notNull().default(false),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("item_categories_code_lower_ux").using("btree", sql`lower(${t.code})`),
    index("item_categories_parent_idx").on(t.parentId),
    check("item_categories_not_own_parent_ck", sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
    check("item_categories_tag_rule_ck", sql`${t.tagRule} in ('always', 'from_value', 'never')`),
  ],
);

/** STORES S1 — how a Stores item is kept at a department (decision 4 of the spec). S4 (#1114) adds `tagged`: one QR per unit. */
export const ITEM_TRACK_MODE_VALUES = ["expensed", "shelf", "durable", "tagged"] as const;

export const items = pgTable(
  "items",
  {
    id: text("id").primaryKey(), // ULID via newId() — never an ordering key
    code: text("code").notNull(),
    name: text("name").notNull(),
    class: text("class").notNull(),
    /**
     * DD3. NULLABLE FK, and the CHECK below makes it exactly-iff with `class = 'drug'`. Production
     * held ZERO `formulary_medicines` at kickoff (Spike Q2), so on the live box no drug-class item
     * can be registered until the owner's platinumrx mining track (16a spec D2) lands one. That is a
     * named dependency and not a defect of this table: the alternative — a drug item with no
     * medicine — is precisely what 16a exists to make impossible.
     */
    formularyMedicineId: text("formulary_medicine_id").references(() => formularyMedicines.id),
    hsnCode: text("hsn_code"),
    gstRateBps: integer("gst_rate_bps"), // basis points: 12% is 1200. No float, ever.
    baseUom: text("base_uom").notNull(), // see the header — not an FK, and cannot be
    batchTracked: boolean("batch_tracked").notNull(),
    serialTracked: boolean("serial_tracked").notNull().default(false),
    storageClass: text("storage_class").notNull().default("ambient"),
    shelfLifeDays: integer("shelf_life_days"), // null = no shelf life; DD8 rule 5 falls back
    abcClass: text("abc_class"), // consumption-value class — 14b's replenishment reads it
    vedClass: text("ved_class"), // vital/essential/desirable — 14b's, same
    /**
     * GAP CLOSURE A2 (2026-09-28) — the item master's missing fields, from the owner's Healthray audit.
     * `manufacturer` is the marketer printed on the pack (free text; the formulary's CDS source spells it
     * several ways). `lead_time_days` is how long a PO to the usual supplier takes to arrive, read by
     * replenishment. `lasa` (look-alike / sound-alike) and `high_alert` are the NABH MOM safety flags: the
     * counter shows them on the line, so a pharmacist reads the label twice. Both default false: an unset
     * flag is "nobody has said so", never "safe".
     */
    manufacturer: text("manufacturer"),
    /**
     * OWNER 2026-10-02 — the maker and the marketer are two companies on a pack ("Mfd. by Cipla Ltd",
     * "Mktd. by Cipla Health Ltd"), so they are two fields. `manufacturer` is the maker; this is the marketer.
     * Free text, null when nobody has entered it. Rows written before this column hold whatever one name
     * was on file in `manufacturer`, and nothing moves them.
     */
    marketedBy: text("marketed_by"),
    /**
     * OWNER 2026-10-02 — what the pack itself prints, kept on the item so a recall notice, an inspector and the
     * counter read it without the strip in hand. All four are null until somebody enters them: an unset value
     * is "nobody has said so".
     *   - `mfg_licence_no`: the maker's manufacturing licence ("Mfg. Lic. No. M/563/2010").
     *   - `pharmacopoeia`: the standard the label claims — IP, BP, USP … Free text: the set is the label's, not ours.
     *   - `lasa_note`: WHICH names this one is confused with, in tall-man letters ("aciCLOVIR vs ganCICLOVIR").
     *     `lasa` stays the flag; this is the sentence a pharmacist reads beside it.
     *   - `storage_max_c`: "store below 25 °C" as a number. `storage_class` stays the category the cold chain keys on.
     */
    mfgLicenceNo: text("mfg_licence_no"),
    pharmacopoeia: text("pharmacopoeia"),
    lasaNote: text("lasa_note"),
    storageMaxC: integer("storage_max_c"),
    leadTimeDays: integer("lead_time_days"),
    lasa: boolean("lasa").notNull().default(false),
    highAlert: boolean("high_alert").notNull().default(false),
    active: boolean("active").notNull().default(true),
    /**
     * PHARMACY P6 — ITEM MERGE. Set once, when this item (a duplicate row of the same thing) was merged
     * into the item named here by an approved `item_merges` act. Its history stays written against THIS
     * id — ledger rows, batches, GRN and bill lines, dispense lines, registers — and every read that
     * aggregates by item resolves it to the survivor (`modules/materials/item-merge.ts`). Always ONE hop:
     * when the survivor is itself merged later, the items merged into it are re-pointed in the same act.
     * NULL for every item that was never merged.
     */
    mergedIntoItemId: text("merged_into_item_id").references((): AnyPgColumn => items.id),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    /**
     * STORES S1 (#1111) — four columns, all nullable or defaulted so every pharmacy row is unchanged.
     * `category_id` and `track_mode` are set on every Stores item and on no pharmacy item;
     * `search_aliases` holds the Hindi, Hinglish and local names a request search matches
     * ("kachra dabba"); `patient_billable` marks an item that can appear on a patient's bill, which
     * Stores refuses (ruling 0099 Q1).
     */
    categoryId: text("category_id").references(() => itemCategories.id),
    trackMode: text("track_mode"),
    searchAliases: text("search_aliases").array().notNull().default(sql`'{}'::text[]`),
    patientBillable: boolean("patient_billable").notNull().default(false),
    /**
     * STORES S4 (#1114, decision 18) — regulated equipment: `radiation` (X-ray, CT: the radiation regulator's
     * approval before a transfer or disposal) or `ultrasound` (PC-PNDT: the district authority's intimation). Set
     * by biomedical; null for everything else, pharmacy included.
     */
    regulatedBy: text("regulated_by"),
    /**
     * CATALOGUE HYGIENE (#1069) — a NEW drug waits for a second look. An item made by the pharmacy's new-drug sheet,
     * the price-list import or the invoice grid starts `pending`: it may be received and shelved, but it is not sold,
     * dispensed, added to a ticket or ordered until the pharmacy in-charge or the materials head (never the person who
     * asked) approves it. `rejected` is a new item turned away (a duplicate of one that exists, or a brand not bought),
     * and is never active again. Every row made before the column, and every item made any other way, is `approved`:
     * the default says so. `approval_source` is the door it came in by; asked by/at is who made it; decided by/at is
     * who approved or turned it away, and `approval_note` why it was turned away.
     */
    approvalState: text("approval_state").notNull().default("approved"),
    approvalSource: text("approval_source"),
    approvalAskedBy: text("approval_asked_by"),
    approvalAskedAt: timestamp("approval_asked_at", { withTimezone: true }),
    approvalDecidedBy: text("approval_decided_by"),
    approvalDecidedAt: timestamp("approval_decided_at", { withTimezone: true }),
    approvalNote: text("approval_note"),
    ...auditColumns,
  },
  (t) => [
    index("items_category_idx").on(t.categoryId),
    index("items_approval_state_idx").on(t.approvalState),
    check("items_approval_state_ck", sql`${t.approvalState} in ('approved', 'pending', 'rejected')`),
    check("items_approval_source_ck", sql`${t.approvalSource} is null or ${t.approvalSource} in ('new_drug_sheet', 'price_list', 'invoice_grid')`),
    /** A pending item names who asked and when; a decided one names who decided and when, both or neither. */
    check("items_approval_asked_ck", sql`${t.approvalState} <> 'pending' or (${t.approvalAskedBy} is not null and ${t.approvalAskedAt} is not null)`),
    check("items_approval_decided_ck", sql`(${t.approvalDecidedBy} is null) = (${t.approvalDecidedAt} is null)`),
    /** A turned-away item is never live again. */
    check("items_approval_rejected_ck", sql`${t.approvalState} <> 'rejected' or not ${t.active}`),
    check("items_track_mode_ck", sql`${t.trackMode} is null or ${t.trackMode} in ('expensed', 'shelf', 'durable', 'tagged')`),
    check("items_regulated_by_ck", sql`${t.regulatedBy} is null or ${t.regulatedBy} in ('radiation', 'ultrasound')`),
    /** A code is read off a label and case is not identity — the `formulary_salts_name_lower_ux` precedent. */
    uniqueIndex("items_code_lower_ux").using("btree", sql`lower(${t.code})`),
    index("items_class_active_idx").on(t.class, t.active),
    index("items_formulary_medicine_idx").on(t.formularyMedicineId),
    index("items_merged_into_idx").on(t.mergedIntoItemId),
    /**
     * A merged item is never its own survivor, carries the instant it was merged, and is never active
     * again: a merge is not undone by flipping `active` (the plan doc's "Item merge as built").
     */
    check("items_merged_ck", sql`(${t.mergedIntoItemId} is null) = (${t.mergedAt} is null) and (${t.mergedIntoItemId} is null or (${t.mergedIntoItemId} <> ${t.id} and not ${t.active}))`),
    check("items_class_ck", sql`${t.class} in ('drug', 'consumable', 'consumable_dated', 'reagent', 'implant', 'stationery', 'linen', 'gas', 'asset', 'service')`),
    check("items_storage_max_c_ck", sql`${t.storageMaxC} is null or ${t.storageMaxC} between -80 and 60`),
    check("items_lead_time_ck", sql`${t.leadTimeDays} is null or ${t.leadTimeDays} between 1 and 365`),
    check("items_storage_class_ck", sql`${t.storageClass} in ('ambient', 'cold_2_8', 'frozen', 'narcotic', 'flammable')`),
    /**
     * DD3, AND IT IS ONE OF THE FIVE CHECKS `materials.test.ts` READS OUT OF `pg_constraint` BY
     * NAME. The generator can silently fail to emit a CHECK; an assertion built from the drizzle
     * objects would pass for a migration that was never generated. What is pinned is what POSTGRES
     * HAS (§2.88).
     *
     * Written as an equality of two booleans rather than as two implications, because that is the
     * shape that cannot be half-implemented — T3's mutant A1 is exactly a validator that checks one
     * direction, and this constraint refuses both.
     */
    check("items_class_formulary_ck", sql`(${t.class} = 'drug') = (${t.formularyMedicineId} is not null)`),
  ],
);

/**
 * THE ONLY PLACE A MULTIPLIER LIVES. `to_base_multiplier` is how many BASE units one of this UoM is.
 *
 * Exactly one row per item has multiplier 1, and its `uom` equals `items.base_uom` — the invariant
 * the header of `items` explains cannot be a foreign key. `toBase(uoms, uom, qty)` (T3, `uom.ts`) is
 * the ONE function that applies a multiplier, and A2's mutant is a `toBase` that returns `qty * 10`
 * for anything non-base: it survives every fixture whose box happens to hold ten (§2.102), which is
 * why T3's discriminating input is TWO items whose `box` differs.
 */
export const itemUoms = pgTable(
  "item_uoms",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id").notNull().references(() => items.id),
    uom: text("uom").notNull(),
    toBaseMultiplier: integer("to_base_multiplier").notNull(),
    isPurchaseUom: boolean("is_purchase_uom").notNull().default(false),
    isIssueUom: boolean("is_issue_uom").notNull().default(false),
  },
  (t) => [
    uniqueIndex("item_uoms_item_uom_lower_ux").using("btree", t.itemId, sql`lower(${t.uom})`),
    check("item_uoms_multiplier_ck", sql`${t.toBaseMultiplier} > 0`),
  ],
);

/**
 * The barcode on the pack. GLOBALLY unique on `lower(code)` — a scanner does not know which item it
 * is about to read, so a code that resolves to two items resolves to neither.
 *
 * `vendor_id` carries NO foreign key, deliberately: `vendors` is declared below this table, and more
 * to the point a vendor-specific barcode may name a supplier who is later blacklisted without the
 * barcode ceasing to be a fact about the carton. T3 validates the id at the write path.
 */
export const itemBarcodes = pgTable(
  "item_barcodes",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id").notNull().references(() => items.id),
    code: text("code").notNull(),
    packUom: text("pack_uom").notNull(), // WHICH pack this barcode is on — a box code is not a strip code
    vendorId: text("vendor_id"), // no FK — see the header
  },
  (t) => [
    uniqueIndex("item_barcodes_code_lower_ux").using("btree", sql`lower(${t.code})`),
    index("item_barcodes_item_idx").on(t.itemId),
  ],
);

/**
 * The `regulated_prices` shape (schema/tariff.ts:75-95) keyed by ITEM instead of by SERVICE, and it
 * is a deliberate SECOND table rather than a widened first one (DD8, § 4A item 4): `regulated_prices`
 * is per SERVICE, this is per ITEM, and a drug is both. The bridge belongs to whichever phase first
 * BILLS an item, and this phase does not.
 *
 * APPEND-ONLY, exactly as `regulated_prices` is: an NPPA gazette revision is a NEW effective-dated
 * row, never an UPDATE, because the row history IS the change-control trail.
 *
 * **`seq` and the tie-break are the point of this table.** Two rows can share an `effective_from` —
 * a correction issued the same day as the thing it corrects — and `order by effective_from desc`
 * alone returns EITHER. `effectiveRegulation` orders by `(effective_from desc, seq desc)`, and T3's
 * A4 mutant is a query that drops the second key.
 */
export const itemPriceRegulations = pgTable(
  "item_price_regulations",
  {
    seq: bigserial("seq", { mode: "number" }), // the tie-break — see the header
    id: text("id").primaryKey(),
    itemId: text("item_id").notNull().references(() => items.id),
    mrpDefaultPaise: bigint("mrp_default_paise", { mode: "number" }),
    mrpUom: text("mrp_uom"), // NEVER travels without the paise — see the file header
    ceilingPaise: bigint("ceiling_paise", { mode: "number" }), // DPCO/NPPA notified ceiling
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    gazetteRef: text("gazette_ref"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("item_price_regulations_item_idx").on(t.itemId, t.effectiveFrom)],
);

// ═══════════════════════════════════ THE VENDOR MASTER ═══════════════════════════════════

/**
 * WHO SUPPLIED IT. See the file header for why this is not `counterparties`.
 *
 * `status` is a four-value CHECK and `blacklisted` is a TERMINAL-ish state with a CLOCK:
 * `blacklist_until = now + 3 years` (**O-11 RULED**), and `reinstateVendor` before that instant is
 * refused (T4, A5). The clock is what makes the mutant interesting — a reinstate that checks only
 * `status === 'blacklisted'` passes every single-leg fixture.
 *
 * `bank` is JSONB and NOTHING but `applyBankChange` writes it (T4, A6). `first_payment_allowed_at`
 * is written at the same moment and exists NOW rather than in 14c, so that 14c's payment run READS
 * the cooling-off instead of re-deriving it from the change row — two derivations of one date is
 * §2.54's mechanism pointed at money.
 *
 * `class_flags` is JSONB rather than four booleans because the set grows (doc 09 §3 already implies
 * `blood_bank` and `aerb`), and because nothing in this phase BRANCHES on more than
 * `drugLicensed` — a column per flag would be four migrations for one predicate.
 */
export const vendors = pgTable(
  "vendors",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    legalName: text("legal_name").notNull(),
    tradeName: text("trade_name"),
    gstin: text("gstin"),
    gstinVerifiedAt: timestamp("gstin_verified_at", { withTimezone: true }),
    pan: text("pan"),
    msmeUdyamNo: text("msme_udyam_no"),
    msmeClass: text("msme_class"), // micro | small | medium — 14b's MSME clock (R-099) reads it
    /** STORES S5a (#1115, decision 12) — maker | service | trader; nullable, additive (pharmacy never reads it). */
    msmeActivity: text("msme_activity"),
    /** STORES S5a (#1115, decision 12) — the supplier's own declaration that it issues e-invoices; S6 reads it. */
    einvoiceApplicable: boolean("einvoice_applicable"),
    /** STORES S5a (#1115, decision 12) — a supplier with no GSTIN declares why (unregistered); "can quote" reads it. */
    gstUnregisteredReason: text("gst_unregistered_reason"),
    paymentTermsDays: integer("payment_terms_days"),
    /**
     * PARITY P4 — how many days after a batch's expiry this vendor still takes it back for credit
     * (the rate contract's return window). NULL = the configured default
     * (`EXPIRY_RETURN_WINDOW_DAYS`, 90). DEFAULT — owner may change.
     */
    expiryReturnDays: integer("expiry_return_days"),
    classFlags: jsonb("class_flags").$type<Record<string, boolean>>().notNull().default(sql`'{}'::jsonb`),
    /** MASKED on every read path outside `vendor_bank_changes` (T4, A7). Written ONLY by `applyBankChange`. */
    bank: jsonb("bank").$type<Record<string, unknown>>(),
    firstPaymentAllowedAt: timestamp("first_payment_allowed_at", { withTimezone: true }), // DD10 — 14c reads it
    status: text("status").notNull().default("draft"),
    blacklistUntil: timestamp("blacklist_until", { withTimezone: true }),
    blacklistReason: text("blacklist_reason"),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("vendors_code_lower_ux").using("btree", sql`lower(${t.code})`),
    index("vendors_status_idx").on(t.status),
    check("vendors_status_ck", sql`${t.status} in ('draft', 'active', 'suspended', 'blacklisted')`),
    check("vendors_msme_activity_ck", sql`${t.msmeActivity} is null or ${t.msmeActivity} in ('maker', 'service', 'trader')`),
  ],
);

/**
 * The paperwork a vendor's class obliges. `valid_to` is NULLABLE and null means OPEN-ENDED, which is
 * the honest reading of a PAN certificate — and it is why `hasValidDocument(tx, vendorId, type, onDate)`
 * (T4) must test `valid_to IS NULL OR valid_to >= onDate` rather than a bare comparison. T6's A16
 * mutant is exactly a check that ignores `valid_to` altogether, and its discriminating input is a
 * consignment agreement that expired THE DAY BEFORE the challan date — a vendor with no document at
 * all cannot tell the two implementations apart.
 */
export const vendorDocuments = pgTable(
  "vendor_documents",
  {
    id: text("id").primaryKey(),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    type: text("type").notNull(),
    number: text("number").notNull(),
    validFrom: date("valid_from", { mode: "string" }),
    validTo: date("valid_to", { mode: "string" }), // null = open-ended — see the header
    fileRef: text("file_ref"),
    verifiedBy: text("verified_by"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("vendor_documents_vendor_type_idx").on(t.vendorId, t.type),
    check("vendor_documents_type_ck", sql`${t.type} in ('drug_licence_20b', 'drug_licence_21b', 'gst_certificate', 'pan', 'cancelled_cheque', 'udyam', 'dpdp_processor_agreement', 'consignment_agreement', 'iso', 'aerb_type_approval', 'payment_terms_agreement')`),
  ],
);

/**
 * THE ONLY TABLE THAT HOLDS AN UNMASKED ACCOUNT NUMBER, and the whole of the change-control trail
 * for one (DD10, **O-6 RULED**: owner approval always, 7-day cooling-off).
 *
 * `approval_id` is PLAIN TEXT and not an FK, the `patient_merge_requests.approval_id` precedent:
 * the approval is written by the approvals engine in its own transaction and this row is created
 * beside it, so an FK would order two writes that have no ordering.
 *
 * `old_masked`/`new_masked` are what a screen renders; `new_bank` is what `applyBankChange` copies
 * onto the vendor once the approval is GRANTED. `cooling_off_until` is stamped from the GRANT
 * instant, not from the request instant — a request that sat unapproved for a month must not
 * shorten the window it exists to create.
 */
export const vendorBankChanges = pgTable(
  "vendor_bank_changes",
  {
    id: text("id").primaryKey(),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    oldMasked: text("old_masked"), // null when the vendor had no bank at all
    newMasked: text("new_masked").notNull(),
    newBank: jsonb("new_bank").$type<Record<string, unknown>>().notNull(),
    requestedBy: text("requested_by").notNull(),
    approvalId: text("approval_id").notNull(), // plain text — see the header
    status: text("status").notNull().default("pending"),
    coolingOffUntil: timestamp("cooling_off_until", { withTimezone: true }),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("vendor_bank_changes_vendor_idx").on(t.vendorId),
    check("vendor_bank_changes_status_ck", sql`${t.status} in ('pending', 'applied', 'rejected')`),
  ],
);

/**
 * OWNER 2026-10-04 — A VENDOR'S RATE CONTRACT: the rate a vendor quoted for an item, per pack, before GST.
 *
 * Aptus Drugs quoted 206 Hauz Pharma drugs with an MRP and a rate per packing. Until now the only rate the
 * system knew was the LAST GRN's, so a vendor's first order had no price at all and a bill above the quote
 * passed unnoticed. One row is one quoted rate for one item from one vendor:
 *
 *   - `rate_paise`: NET rate per `uom` pack, EXCLUDING GST (a quote "inclusive of GST" is divided out
 *     before it gets here — the PO line's `rate_paise` is ex-GST too, and that is what this prefills).
 *   - `mrp_paise`: the MRP per pack the vendor quoted, when it did.
 *   - `valid_from` / `valid_to`: the quote's period (`valid_to` null = until replaced).
 *   - A new rate for the same vendor and item ENDS the old row (`ended_at`, `ended_by`) and inserts a new
 *     one: the history is the table. At most one open row per vendor and item.
 */
export const vendorItemRates = pgTable(
  "vendor_item_rates",
  {
    id: text("id").primaryKey(),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    itemId: text("item_id").notNull().references(() => items.id),
    uom: text("uom").notNull(),
    multiplier: integer("multiplier").notNull(),
    ratePaise: bigint("rate_paise", { mode: "number" }).notNull(),
    gstRateBps: integer("gst_rate_bps").notNull(),
    mrpPaise: bigint("mrp_paise", { mode: "number" }),
    validFrom: date("valid_from").notNull(),
    validTo: date("valid_to"),
    /** Where the rate came from: "Aptus quotation 2026-10-04", "price-list import". */
    source: text("source"),
    /**
     * #1072 — the contract's promised trade discount on `rate_paise` (basis points; 1000 = 10%) and its scheme, buy
     * `scheme_buy` get `scheme_free` free (10 + 1). Defaulted / null, so every rate recorded before is unchanged. The
     * effective contract cost per base unit = rate × (1 − discount) × buy ÷ (buy + free) ÷ multiplier
     * (`materials/rate-claims.ts`); the price check (#1061) still reads `rate_paise` alone.
     */
    discountBps: integer("discount_bps").notNull().default(0),
    schemeBuy: integer("scheme_buy"),
    schemeFree: integer("scheme_free"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    endedBy: text("ended_by"),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("vendor_item_rates_open_ux").on(t.vendorId, t.itemId).where(sql`${t.endedAt} is null`),
    check("vendor_item_rates_terms_ck", sql`${t.discountBps} between 0 and 9999 and (${t.schemeBuy} is null) = (${t.schemeFree} is null) and (${t.schemeBuy} is null or (${t.schemeBuy} > 0 and ${t.schemeFree} > 0))`),
    index("vendor_item_rates_item_idx").on(t.itemId),
    check("vendor_item_rates_money_ck", sql`${t.ratePaise} >= 0 and ${t.gstRateBps} >= 0 and ${t.multiplier} > 0 and (${t.mrpPaise} is null or ${t.mrpPaise} > 0)`),
    check("vendor_item_rates_period_ck", sql`${t.validTo} is null or ${t.validTo} >= ${t.validFrom}`),
    check("vendor_item_rates_ended_ck", sql`(${t.endedAt} is null) = (${t.endedBy} is null)`),
  ],
);

// ═══════════════════════════════════ BATCHES AND LOTS ═══════════════════════════════════

/**
 * A PHYSICAL PILE OF ONE ITEM WITH ONE EXPIRY AND ONE OWNER. The grain the whole ledger keys on.
 *
 * See the file header for why `ownership` is here and why it is in the unique key.
 *
 * `recall_status` is `none | frozen` and freezing is ONE ACTION at EVERY location (DD14): the batch
 * row flips and every `stock_balances` row of that batch gets `qty_frozen = qty_on_hand` in the same
 * transaction, under the DD6 lock. A12's mutant freezes only the store the caller passed, and only a
 * fixture holding one batch in THREE stores can tell them apart.
 *
 * `expiry_notified_thresholds` is a JSONB array of the day-thresholds already announced for this
 * batch, and it is what makes `sweepBatchExpiry` idempotent per `(batch, threshold)` rather than
 * per run (DD14). A daily job that re-emits at 90 days every morning for a month is a job an
 * operator mutes.
 *
 * `grn_line_id` and `consignment_lot_id` carry NO foreign keys, and that is a CYCLE, not an
 * oversight: `grn_lines.batch_id` points HERE (set at post) and `consignment_lots.batch_id` points
 * HERE, so an FK in the other direction would make two mutually-referencing pairs that no single
 * INSERT order can satisfy. The back-references are ids the reader resolves, and T6 writes them.
 */
export const stockBatches = pgTable(
  "stock_batches",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id").notNull().references(() => items.id),
    batchNo: text("batch_no").notNull(),
    mfgDate: date("mfg_date", { mode: "string" }),
    expiryDate: date("expiry_date", { mode: "string" }), // null only for classes DD8 rule 3 exempts
    mrpPaise: bigint("mrp_paise", { mode: "number" }),
    mrpUom: text("mrp_uom"), // NEVER travels without the paise — see the file header
    landedCostPaise: bigint("landed_cost_paise", { mode: "number" }).notNull(), // PER BASE UNIT
    vendorId: text("vendor_id").references(() => vendors.id),
    grnLineId: text("grn_line_id"), // no FK — see the header (cycle)
    ownership: text("ownership").notNull(),
    consignmentLotId: text("consignment_lot_id"), // no FK — see the header (cycle)
    recallStatus: text("recall_status").notNull().default("none"),
    expiryNotifiedThresholds: jsonb("expiry_notified_thresholds").$type<number[]>().notNull().default(sql`'[]'::jsonb`),
    /**
     * #1047 / ruling 0093 — `landed_cost_paise` is an ESTIMATE (opening stock counted with no known rate:
     * MRP without GST less 20%), not a price anybody paid. The valuation shows it apart. Copied from the
     * GRN line that created the batch.
     */
    estimatedCost: boolean("estimated_cost").notNull().default(false),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /** DD5 — OWNERSHIP IS IN THE KEY. One batch number, two owners, two piles. */
    uniqueIndex("stock_batches_item_batch_ownership_ux").using("btree", t.itemId, sql`lower(${t.batchNo})`, t.ownership),
    index("stock_batches_item_expiry_idx").on(t.itemId, t.expiryDate), // FEFO reads this
    index("stock_batches_recall_idx").on(t.recallStatus),
    /** One of the five CHECKs `materials.test.ts` reads out of `pg_constraint` BY NAME. */
    check("stock_batches_ownership_ck", sql`${t.ownership} in ('owned', 'consignment', 'loaner', 'donated')`),
    check("stock_batches_recall_status_ck", sql`${t.recallStatus} in ('none', 'frozen')`),
  ],
);

/**
 * ONE ROW PER (CHALLAN, ITEM, BATCH) OF CONSIGNMENT STOCK — the thing Plan 15 deploys FROM (DD5).
 *
 * `deemed_supply_deadline` is `challan_date + 180 days` under §31(7) of the CGST Act, COMPUTED AT
 * INSERT AND NEVER RECOMPUTED. That is the whole reason it is a stored column rather than a view:
 * the 180 days runs from the challan, and a config change to `DEEMED_SUPPLY_DAYS` next year must not
 * silently move a deadline that a tax position already depends on. T6's acceptance checks the
 * arithmetic across a month boundary AND a leap day, because `+180` is exactly the formula §2.93
 * says to verify where its operands differ.
 *
 * `agreement_document_id` is NOT NULL and it is **O-8 RULED**: no signed agreement on file, no
 * consignment GRN. The FK is what makes that structural instead of a check somebody can forget.
 *
 * The 150-day aging flag, the vendor statement reconciliation and the auto-PO are 14c's. What lives
 * here is the counter triple and its CHECK, so that a deployment beyond the lot is refused by the
 * DATABASE as well as by the consumer (T7, A20).
 */
export const consignmentLots = pgTable(
  "consignment_lots",
  {
    id: text("id").primaryKey(),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    agreementDocumentId: text("agreement_document_id").notNull().references(() => vendorDocuments.id),
    challanNo: text("challan_no").notNull(),
    challanDate: date("challan_date", { mode: "string" }).notNull(),
    itemId: text("item_id").notNull().references(() => items.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    qtyReceived: integer("qty_received").notNull().default(0),
    qtyDeployed: integer("qty_deployed").notNull().default(0),
    qtyReturned: integer("qty_returned").notNull().default(0),
    deemedSupplyDeadline: date("deemed_supply_deadline", { mode: "string" }).notNull(),
    status: text("status").notNull().default("open"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("consignment_lots_vendor_idx").on(t.vendorId, t.challanDate),
    index("consignment_lots_batch_idx").on(t.batchId),
    index("consignment_lots_deadline_idx").on(t.deemedSupplyDeadline), // 14c's 150-day aging sweep
    check("consignment_lots_status_ck", sql`${t.status} in ('open', 'reconciled', 'closed')`),
    /**
     * One of the five CHECKs `materials.test.ts` reads out of `pg_constraint` BY NAME, and the one
     * that makes A20 a DATABASE property rather than only a consumer property.
     */
    check("consignment_lots_qty_ck", sql`${t.qtyDeployed} + ${t.qtyReturned} <= ${t.qtyReceived}`),
  ],
);

// ═══════════════════════════════════ THE LEDGER ═══════════════════════════════════

/**
 * EVERY MOVEMENT THAT HAS EVER HAPPENED. Append-only; see the file header.
 *
 * `qty_delta` is SIGNED and its CHECK is `<> 0` — a movement of zero is not a movement, it is a bug
 * that would otherwise sit in the history looking like an event. Sign convention: POSITIVE into the
 * resource, NEGATIVE out of it, so a transfer is TWO rows (out of the source, into `IN-TRANSIT`) and
 * then two more at receive. `postMovement` (T5) is the ONLY writer.
 *
 * `patient_id` / `encounter_id` are nullable and PLAIN TEXT — a `consume` row for an implant carries
 * both, a `grn` row carries neither, and no FK can point at two parents (the file header's
 * `occupant_ref` reasoning, one table over).
 *
 * `event_id` is nullable and is how the consumption consumer's idempotency claim is TRACEABLE from
 * the ledger side: given a duplicated `consignment.deployed`, the one row that was written names the
 * event that wrote it (T7, A19).
 */
export const stockLedger = pgTable(
  "stock_ledger",
  {
    seq: bigserial("seq", { mode: "number" }), // THE ordering key — see the file header
    id: text("id").primaryKey(),
    resourceId: text("resource_id").notNull().references(() => resources.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    itemId: text("item_id").notNull().references(() => items.id),
    qtyDelta: integer("qty_delta").notNull(), // signed — see the header
    reason: text("reason").notNull(),
    refType: text("ref_type"), // 'grn' | 'transfer' | 'consignment_deployment' | …
    refId: text("ref_id"),
    eventId: text("event_id"),
    patientId: text("patient_id"), // plain text — see the header
    encounterId: text("encounter_id"),
    costCenter: text("cost_center"),
    actorId: text("actor_id").notNull(), // plain text — the `approvals.ts` precedent
    /**
     * PHARMACY P6 — THE SECOND KEY. At a controlled store (the NDPS / Schedule X cabinet, `controlled.ts`)
     * every movement is made by two people: `actor_id` holds the cabinet, `witness_id` witnessed the
     * movement. `postMovements` refuses a movement there without one; the CHECK refuses one person as both.
     * Null everywhere else.
     */
    witnessId: text("witness_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(), // MAY precede recordedAt
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("stock_ledger_resource_batch_idx").on(t.resourceId, t.batchId, t.seq),
    index("stock_ledger_item_idx").on(t.itemId, t.seq),
    index("stock_ledger_encounter_idx").on(t.encounterId), // `consumptionsFor(encounterId)` (T7)
    /** One of the five CHECKs `materials.test.ts` reads out of `pg_constraint` BY NAME. */
    check("stock_ledger_qty_delta_ck", sql`${t.qtyDelta} <> 0`),
    check("stock_ledger_reason_ck", sql`${t.reason} in ('grn', 'issue', 'receive', 'consume', 'return', 'adjust')`),
    check("stock_ledger_witness_ck", sql`${t.witnessId} is null or ${t.witnessId} <> ${t.actorId}`),
  ],
);

/**
 * THE READ MODEL, materialised in the same transaction as the ledger row (DD6). PK is
 * `(resource_id, batch_id)`, which is also the LOCK ORDER `postMovement` takes rows in — A9's
 * deadlock property is that ordering, and its mutant is a `postMovement` that locks in the CALLER'S
 * line order.
 *
 * The CHECK is the invariant's last line of defence and it is written as one constraint over three
 * clauses on purpose: three separate CHECKs would let a future migration drop the middle one without
 * anything reading differently until a reservation went wrong.
 */
export const stockBalances = pgTable(
  "stock_balances",
  {
    resourceId: text("resource_id").notNull().references(() => resources.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    itemId: text("item_id").notNull().references(() => items.id),
    qtyOnHand: integer("qty_on_hand").notNull().default(0),
    qtyReserved: integer("qty_reserved").notNull().default(0),
    qtyFrozen: integer("qty_frozen").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.resourceId, t.batchId], name: "stock_balances_pk" }),
    index("stock_balances_item_idx").on(t.itemId),
    /** One of the five CHECKs `materials.test.ts` reads out of `pg_constraint` BY NAME. */
    check(
      "stock_balances_non_negative_ck",
      sql`${t.qtyOnHand} >= 0 and ${t.qtyReserved} <= ${t.qtyOnHand} and ${t.qtyFrozen} <= ${t.qtyOnHand}`,
    ),
  ],
);

/**
 * A HOLD ON STOCK THAT HAS NOT MOVED YET — the pharmacy seam (DD14 of Plan 13's posture: functions
 * with tests and NO route until the first caller mounts one).
 *
 * `expires_at` is nullable because an OT case's hold has no natural expiry and a counter's does.
 * Nothing in this phase sweeps them; 16c will.
 */
export const stockReservations = pgTable(
  "stock_reservations",
  {
    id: text("id").primaryKey(),
    resourceId: text("resource_id").notNull().references(() => resources.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    qty: integer("qty").notNull(),
    refType: text("ref_type").notNull(),
    refId: text("ref_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    status: text("status").notNull().default("held"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("stock_reservations_resource_batch_idx").on(t.resourceId, t.batchId),
    index("stock_reservations_ref_idx").on(t.refType, t.refId),
    check("stock_reservations_qty_ck", sql`${t.qty} > 0`),
    check("stock_reservations_status_ck", sql`${t.status} in ('held', 'consumed', 'released')`),
  ],
);

// ═══════════════════════════════════ TWO-SIDED MOVEMENT ═══════════════════════════════════

/**
 * AN ISSUE THAT HAS NOT BEEN RECEIVED YET. DD9: issue moves stock into a REAL `IN-TRANSIT` store
 * (a registry resource of kind `store`, created lazily by `ensureTransitStore`), and receive moves
 * it out. A shortfall STAYS IN TRANSIT and the header goes to `discrepancy` — it is never silently
 * written down, and `material.discrepancy_flagged` fires in the same transaction (§11.10:
 * "discrepancies surface same-hour").
 *
 * Resolution — return to source, or write off — is 14c's variance machinery. In this phase a
 * discrepancy is VISIBLE and nothing hides it, which is the safe direction and the whole of what
 * A18 asserts.
 */
export const transfers = pgTable(
  "transfers",
  {
    id: text("id").primaryKey(),
    fromResourceId: text("from_resource_id").notNull().references(() => resources.id),
    toResourceId: text("to_resource_id").notNull().references(() => resources.id),
    status: text("status").notNull().default("in_transit"),
    issuedBy: text("issued_by").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    receivedBy: text("received_by"),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    note: text("note"),
  },
  (t) => [
    index("transfers_from_idx").on(t.fromResourceId, t.status),
    index("transfers_to_idx").on(t.toResourceId, t.status),
    // STORES S2b (#1112, decision 8) — `returned`: brought back undelivered, the whole of it IN-TRANSIT → source,
    // signed by the source's keeper (`returnInTransit`). No pharmacy path writes it.
    check("transfers_status_ck", sql`${t.status} in ('in_transit', 'received', 'discrepancy', 'returned')`),
  ],
);

/** One batch quantity on one transfer. `qty_received` is NULL until the other side signs. */
export const transferLines = pgTable(
  "transfer_lines",
  {
    id: text("id").primaryKey(),
    transferId: text("transfer_id").notNull().references(() => transfers.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    qtyIssued: integer("qty_issued").notNull(),
    qtyReceived: integer("qty_received"), // null = not yet received
    discrepancyReason: text("discrepancy_reason"),
  },
  (t) => [
    index("transfer_lines_transfer_idx").on(t.transferId),
    check("transfer_lines_qty_issued_ck", sql`${t.qtyIssued} > 0`),
  ],
);

/**
 * PHARMACY GAP A6b — AN INDENT: a sub-store (a ward, the OT, a pharmacy counter) asking a supplying
 * store for stock. It moves nothing. The supplying store answers it by ISSUING an ordinary transfer
 * (`issueStock`, FEFO, through `IN-TRANSIT`) whose id it records here, or by rejecting it with a
 * reason; the requester may cancel it while it is still asked. The receipt is the transfer's own.
 *
 *   requested → issued (transfer_id) | rejected (reject_reason) | cancelled (cancel_reason)
 *
 * `indent_no` from `EPISODE_SERIES.store_indent` (`MIN2609290001`). The header is immutable but for
 * that one transition, and a line only takes its `qty_issued`, once (a trigger in the migration).
 */
export const storeIndents = pgTable(
  "store_indents",
  {
    id: text("id").primaryKey(),
    indentNo: text("indent_no").notNull(),
    fromResourceId: text("from_resource_id").notNull().references(() => resources.id),
    toResourceId: text("to_resource_id").notNull().references(() => resources.id),
    status: text("status").notNull().default("requested"),
    note: text("note"),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    rejectReason: text("reject_reason"),
    cancelReason: text("cancel_reason"),
    transferId: text("transfer_id").references(() => transfers.id),
    /**
     * STORES S2a (#1112, decision 1) — THE APPROVAL STAMPS, all nullable or defaulted false: a pharmacy indent
     * carries none, and "no stamp" means "no approval needed", exactly as before S2. Fixed at raise:
     * `approval_required` (a Stores ticket; the HOD answers it) and `issue_before_approval` (an emergency: the
     * store may issue first, the HOD reviews afterwards). The decision (`approved` | `declined`), who, when, the
     * decline's reason and whether the medical superintendent answered as the HOD's stand-in are WRITE-ONCE:
     * the migration's trigger refuses changing or clearing them, and an indent is never deleted.
     */
    approvalRequired: boolean("approval_required").notNull().default(false),
    issueBeforeApproval: boolean("issue_before_approval").notNull().default(false),
    approvalDecision: text("approval_decision"),
    approvalBy: text("approval_by"),
    approvalAt: timestamp("approval_at", { withTimezone: true }),
    approvalReason: text("approval_reason"),
    approvalForHod: boolean("approval_for_hod"),
    /** Decision 4: the HOD's look at an emergency the store issued first ("Agree" | "Query"). Write-once. */
    reviewDecision: text("review_decision"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
  },
  (t) => [
    uniqueIndex("store_indents_indent_no_ux").on(t.indentNo),
    index("store_indents_to_idx").on(t.toResourceId, t.status),
    index("store_indents_from_idx").on(t.fromResourceId, t.status),
    check("store_indents_status_ck", sql`${t.status} in ('requested', 'issued', 'rejected', 'cancelled')`),
    check("store_indents_stores_ck", sql`${t.fromResourceId} <> ${t.toResourceId}`),
    check("store_indents_issued_ck", sql`(${t.status} = 'issued') = (${t.transferId} is not null)`),
    check("store_indents_rejected_ck", sql`${t.status} <> 'rejected' or ${t.rejectReason} is not null`),
    check("store_indents_cancelled_ck", sql`${t.status} <> 'cancelled' or ${t.cancelReason} is not null`),
    check("store_indents_decided_ck", sql`(${t.status} = 'requested') = (${t.decidedAt} is null) and (${t.decidedAt} is null) = (${t.decidedBy} is null)`),
    check("store_indents_approval_ck", sql`(${t.approvalDecision} is null or (${t.approvalRequired} and ${t.approvalDecision} in ('approved', 'declined')))
      and (${t.approvalDecision} is null) = (${t.approvalBy} is null) and (${t.approvalDecision} is null) = (${t.approvalAt} is null)
      and (${t.approvalDecision} is null) = (${t.approvalForHod} is null)
      and (${t.approvalDecision} is distinct from 'declined' or ${t.approvalReason} is not null)
      and (not ${t.issueBeforeApproval} or ${t.approvalRequired})`),
    check("store_indents_review_ck", sql`(${t.reviewDecision} is null or (${t.issueBeforeApproval} and ${t.reviewDecision} in ('agree', 'query')))
      and (${t.reviewDecision} is null) = (${t.reviewedBy} is null) and (${t.reviewDecision} is null) = (${t.reviewedAt} is null)`),
  ],
);

/** One item asked for on an indent, in base units. `qty_issued` is NULL until the issue, and may be short or 0. */
export const storeIndentLines = pgTable(
  "store_indent_lines",
  {
    id: text("id").primaryKey(),
    indentId: text("indent_id").notNull().references(() => storeIndents.id),
    lineIdx: integer("line_idx").notNull(),
    itemId: text("item_id").notNull().references(() => items.id),
    qtyBase: integer("qty_base").notNull(),
    qtyIssued: integer("qty_issued"),
    /** STORES S2a (#1112, decision 3) — the HOD may approve less than asked, never more. Null: approved as asked (or no approval). Write-once. */
    qtyApproved: integer("qty_approved"),
  },
  (t) => [
    uniqueIndex("store_indent_lines_idx_ux").on(t.indentId, t.lineIdx),
    uniqueIndex("store_indent_lines_item_ux").on(t.indentId, t.itemId),
    check("store_indent_lines_qty_ck", sql`${t.qtyBase} > 0 and (${t.qtyIssued} is null or ${t.qtyIssued} >= 0)`),
    check("store_indent_lines_approved_ck", sql`${t.qtyApproved} is null or (${t.qtyApproved} >= 0 and ${t.qtyApproved} <= ${t.qtyBase})`),
  ],
);

// ═══════════════════════════ BUYING (PHARMACY PARITY P2) ═══════════════════════════

/**
 * PARITY P2 — THE LEVELS A STORE KEEPS AN ITEM AT. One row per item per store, in BASE units.
 *
 *   - `min_base`: the safety stock. Below it the item is short whatever the forecast says.
 *   - `reorder_base`: the reorder level. At or below it the reorder list suggests an order.
 *   - `max_base`: the order-up-to level. The suggestion is `max − (on hand + on order)`.
 *
 * A row, not three columns on `items`: the OPD counter and the main store keep one drug at
 * different levels. Written by whoever raises purchase orders (`materials.po.raise`).
 */
export const itemStockLevels = pgTable(
  "item_stock_levels",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id").notNull().references(() => items.id),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    minBase: integer("min_base").notNull(),
    reorderBase: integer("reorder_base").notNull(),
    maxBase: integer("max_base").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("item_stock_levels_item_store_ux").on(t.itemId, t.storeResourceId),
    index("item_stock_levels_store_idx").on(t.storeResourceId),
    check("item_stock_levels_order_ck", sql`0 <= ${t.minBase} and ${t.minBase} <= ${t.reorderBase} and ${t.reorderBase} < ${t.maxBase}`),
  ],
);

/**
 * PARITY P2 — A PURCHASE ORDER: one vendor, one receiving store, many lines.
 *
 *   draft → pending_approval → approved → sent → part_received → received
 *                 └→ draft (rejected, with the reason)     draft/pending/approved/sent → cancelled
 *
 *   - `po_no` from `EPISODE_SERIES.purchase_order` (`PO2609240001`), the GRN's grammar.
 *   - `source`: `agent` when the counter agent drafted it from the reorder list and the short book,
 *     `manual` when a person started it. Either way nothing leaves a draft without a person.
 *   - `approval_id` / `approval_tier`: the `kernel/approvals` request filed at submit, and which of
 *     the two types it went to (`head` up to the configured limit, `owner` above it).
 *   - Totals are kept on the header in paise and recomputed on every write of the lines.
 *   - `approved_by` is who granted the approval. The GRN refuses them as its receiver
 *     (`po_approver_grn_receiver`).
 */
export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: text("id").primaryKey(),
    poNo: text("po_no").notNull(),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    status: text("status").notNull(),
    source: text("source").notNull(),
    expectedDate: date("expected_date", { mode: "string" }),
    terms: text("terms"),
    note: text("note"),
    subtotalPaise: bigint("subtotal_paise", { mode: "number" }).notNull().default(0),
    gstPaise: bigint("gst_paise", { mode: "number" }).notNull().default(0),
    totalPaise: bigint("total_paise", { mode: "number" }).notNull().default(0),
    approvalId: text("approval_id"), // plain text, the `grns.approval_id` precedent
    approvalTier: text("approval_tier"),
    submittedBy: text("submitted_by"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    rejectionNote: text("rejection_note"),
    sentBy: text("sent_by"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    cancelledBy: text("cancelled_by"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    /**
     * STORES S5b (#1115, decision 10) — the Stores award this order was made from; null for every pharmacy order (and
     * for any order made by hand). Plain text (the `approval_id` precedent): materials knows no Stores table. When set,
     * `submitPurchaseOrder` asks the registered award check (`registerAwardPoGuard`) and refuses a PO that differs from
     * its award; a null leaves every existing path exactly as it was.
     */
    awardId: text("award_id"),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("purchase_orders_po_no_ux").on(t.poNo),
    index("purchase_orders_award_idx").on(t.awardId),
    index("purchase_orders_vendor_idx").on(t.vendorId, t.status),
    index("purchase_orders_status_idx").on(t.status, t.expectedDate),
    check("purchase_orders_status_ck", sql`${t.status} in ('draft', 'pending_approval', 'approved', 'sent', 'part_received', 'received', 'cancelled')`),
    check("purchase_orders_source_ck", sql`${t.source} in ('manual', 'agent')`),
    check("purchase_orders_tier_ck", sql`${t.approvalTier} is null or ${t.approvalTier} in ('head', 'owner')`),
    check("purchase_orders_totals_ck", sql`${t.subtotalPaise} >= 0 and ${t.gstPaise} >= 0 and ${t.totalPaise} = ${t.subtotalPaise} + ${t.gstPaise}`),
    check("purchase_orders_approved_ck", sql`(${t.approvedAt} is null) = (${t.approvedBy} is null) and (${t.status} not in ('approved', 'sent', 'part_received', 'received') or ${t.approvedBy} is not null)`),
    check("purchase_orders_cancelled_ck", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  ],
);

/**
 * One line of a purchase order, in the PACK the vendor sells (`uom`, `multiplier` base units each,
 * copied from `item_uoms` when the line is written so a later change to the pack cannot move an
 * order already placed).
 *
 *   - `qty_packs` ordered and paid for; `free_packs` promised free (the scheme).
 *   - `rate_paise`: the PTR per pack before GST. `line_total_paise = qty_packs × rate_paise`.
 *   - `mrp_paise`: the MRP per pack the buyer expects printed; the GRN gate checks what arrives.
 *   - `received_base` / `free_received_base`: what posted GRNs accepted against this line, in base
 *     units. `received_base` may pass `qty_packs × multiplier` by the configured tolerance, no more.
 *   - One line per item per order.
 */
export const purchaseOrderLines = pgTable(
  "purchase_order_lines",
  {
    id: text("id").primaryKey(),
    purchaseOrderId: text("purchase_order_id").notNull().references(() => purchaseOrders.id),
    itemId: text("item_id").notNull().references(() => items.id),
    uom: text("uom").notNull(),
    multiplier: integer("multiplier").notNull(),
    qtyPacks: integer("qty_packs").notNull(),
    freePacks: integer("free_packs").notNull().default(0),
    ratePaise: bigint("rate_paise", { mode: "number" }).notNull(),
    /**
     * OWNER 2026-10-02 — THE VENDOR'S TRADE DISCOUNT AS ITS OWN FIGURE. `list_rate_paise` is the rate per pack
     * before the discount and `discount_bps` the discount (1250 = 12.5%). `rate_paise` STAYS the NET rate per
     * pack — `round(list × (10000 − bps) / 10000)` — and it is the only rate anything downstream reads: the
     * line total, the order's approval tier, the GRN's unit cost, the three-way match, Tally. So recording a
     * discount changes no money path; it only keeps what the net rate was made of. A row written before this
     * column, or with no discount named, has a null list rate and a zero discount: its list rate is its rate.
     */
    listRatePaise: bigint("list_rate_paise", { mode: "number" }),
    discountBps: integer("discount_bps").notNull().default(0),
    gstRateBps: integer("gst_rate_bps").notNull(),
    mrpPaise: bigint("mrp_paise", { mode: "number" }),
    lineTotalPaise: bigint("line_total_paise", { mode: "number" }).notNull(),
    receivedBase: integer("received_base").notNull().default(0),
    freeReceivedBase: integer("free_received_base").notNull().default(0),
  },
  (t) => [
    uniqueIndex("purchase_order_lines_item_ux").on(t.purchaseOrderId, t.itemId),
    check("purchase_order_lines_qty_ck", sql`${t.qtyPacks} > 0 and ${t.freePacks} >= 0 and ${t.multiplier} > 0`),
    check("purchase_order_lines_money_ck", sql`${t.ratePaise} >= 0 and ${t.gstRateBps} >= 0 and ${t.lineTotalPaise} = ${t.qtyPacks} * ${t.ratePaise}`),
    check("purchase_order_lines_discount_ck", sql`${t.discountBps} between 0 and 10000 and (${t.discountBps} = 0 or ${t.listRatePaise} is not null) and (${t.listRatePaise} is null or ${t.listRatePaise} >= ${t.ratePaise})`),
    check("purchase_order_lines_received_ck", sql`${t.receivedBase} >= 0 and ${t.freeReceivedBase} >= 0`),
  ],
);

// ═══════════════════════════════════ THE GRN GATE ═══════════════════════════════════

/**
 * GOODS RECEIVED. Two-stage on purpose (DD8): `captured_by` records what came off the lorry so the
 * lorry can leave, `qc_by` records the verdict when the pharmacist arrives. **Capture and QC may be
 * the same user in this phase** — the SoD pairs S10 names are PO-approver/receiver and
 * custodian/counter, neither of which exists until 14b/14c, and inventing a third pair here would be
 * a rule nobody ruled.
 *
 * `grn_no` comes from `EPISODE_SERIES.grn` (T1, `series.ts`) rather than a private counter: one
 * daily-number grammar for the whole house is the reason that table exists.
 *
 * `po_ref` stays free text; parity P2 adds `purchase_order_id`, the real link, beside it.
 * `approval_id` carries no FK for the `vendor_bank_changes` reason.
 */
export const grns = pgTable(
  "grns",
  {
    id: text("id").primaryKey(),
    grnNo: text("grn_no").notNull(),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    source: text("source").notNull(),
    poRef: text("po_ref"), // free text as the challan printed it; `purchase_order_id` is the link
    /** PARITY P2 — the order this delivery is received against, when there is one. */
    purchaseOrderId: text("purchase_order_id").references(() => purchaseOrders.id),
    challanNo: text("challan_no").notNull(),
    challanDate: date("challan_date", { mode: "string" }).notNull(),
    invoiceNo: text("invoice_no"),
    /** #1047 — the supplier invoice's own date, as printed (the stock-entry grid's invoice mode); the bill draft prefills it. */
    invoiceDate: date("invoice_date", { mode: "string" }),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    status: text("status").notNull().default("draft"),
    capturedBy: text("captured_by").notNull(),
    qcBy: text("qc_by"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    approvalId: text("approval_id"), // near-expiry acceptance — plain text, see `vendor_bank_changes`
    /** #1047 — the `materials_mrp_revision` approval a line held as `mrp_revised` waits for. Plain text, as `approval_id`. */
    mrpApprovalId: text("mrp_approval_id"),
    /** #1047 — a captured GRN cancelled before posting: who, when, why. A posted GRN is never cancelled. */
    cancelledBy: text("cancelled_by"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("grns_grn_no_ux").on(t.grnNo),
    index("grns_vendor_idx").on(t.vendorId, t.challanDate),
    index("grns_store_status_idx").on(t.storeResourceId, t.status),
    index("grns_purchase_order_idx").on(t.purchaseOrderId),
    /** `opening_stock` (#1047): the hospital's own shelf counted at go-live — a source, not a purchase. */
    check("grns_source_ck", sql`${t.source} in ('challan', 'consignment_challan', 'donation', 'opening_stock')`),
    check("grns_status_ck", sql`${t.status} in ('draft', 'gate_qc', 'accepted', 'partially_accepted', 'rejected', 'posted', 'cancelled')`),
    check("grns_cancelled_ck", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  ],
);

/**
 * ONE LINE OF ONE GRN, and the row DD7's conversion is captured on: `qty_in_uom` + `uom` is what the
 * storekeeper typed, `qty_base` is what the ledger will move, and `uom.ts` is the ONE place the
 * multiplier between them is applied.
 *
 * `unit_cost_paise` is PER BASE UNIT (landed cost per tablet, not per box). `mrp_paise` is per
 * `mrp_uom`, the pack the price is printed on. Rule 6 compares them, and it compares them ONLY after
 * `uom.ts` has put them in one unit — and the comparison is `<`, not `<=` (A15), so an MRP EQUAL to
 * cost passes and a free-goods line (cost 0) never trips it.
 *
 * `batch_id` is NULL until post: the batch row is found-or-created at `postGrn` (A14), so a GRN that
 * never posts leaves no batch behind.
 */
export const grnLines = pgTable(
  "grn_lines",
  {
    id: text("id").primaryKey(),
    grnId: text("grn_id").notNull().references(() => grns.id),
    itemId: text("item_id").notNull().references(() => items.id),
    uom: text("uom").notNull(),
    qtyInUom: integer("qty_in_uom").notNull(),
    qtyBase: integer("qty_base").notNull(),
    batchNo: text("batch_no"),
    mfgDate: date("mfg_date", { mode: "string" }),
    expiryDate: date("expiry_date", { mode: "string" }),
    mrpPaise: bigint("mrp_paise", { mode: "number" }),
    mrpUom: text("mrp_uom"), // NEVER travels without the paise — see the file header
    unitCostPaise: bigint("unit_cost_paise", { mode: "number" }).notNull(), // PER BASE UNIT
    freeGoods: boolean("free_goods").notNull().default(false),
    qtyAcceptedBase: integer("qty_accepted_base").notNull().default(0),
    qtyRejectedBase: integer("qty_rejected_base").notNull().default(0),
    rejectReason: text("reject_reason"), // the RuleCode that fired — the screen renders its locale string
    nearExpiry: boolean("near_expiry").notNull().default(false),
    tempLogRef: text("temp_log_ref"), // cold-chain: the data-logger file for a 2-8 line
    batchId: text("batch_id").references(() => stockBatches.id), // null until post — see the header
    /** #1047 / 0093 — `unit_cost_paise` is an estimate (an opening-stock row with no rate), not a paid price. */
    estimatedCost: boolean("estimated_cost").notNull().default(false),
    /** #1047 — QC found the batch already on the books at another MRP (same expiry): posting waits for `mrp_approval_id`. */
    mrpRevised: boolean("mrp_revised").notNull().default(false),
    /**
     * #1061 / 0096 — the purchase price check. Set only on a paid line captured MORE than 2% above a reference:
     * the reference (per base unit, rounded to the paisa), which one (`last_receipt` or `contract`), and the
     * reason the person gave (`other` carries its words). All four null on every other line.
     */
    priceRefPaisePerBase: bigint("price_ref_paise_per_base", { mode: "number" }),
    priceRefKind: text("price_ref_kind"),
    priceReasonCode: text("price_reason_code"),
    priceReasonText: text("price_reason_text"),
    /**
     * #1053 — a paid line typed from a supplier's invoice (`pharmacy/opening-stock.ts` `captureSupplierInvoice`): its
     * value before GST for all `qty_base` units exactly as the invoice states it (packs × rate less the discount, a rate
     * with GST divided by 1 + the rate once for the line, half up: `invoiceLinePaise`). The bill is drafted and matched
     * on it (`supplier-bills.ts` `expectationsOf`); `unit_cost_paise` stays the floored cost per unit the stock is
     * valued at. Null on every other line. Never below the stock's value, and above it by at most the two floors: a
     * paisa a pack (the rate without GST) and a paisa a unit (the cost per unit).
     */
    lineValuePaise: bigint("line_value_paise", { mode: "number" }),
  },
  (t) => [
    index("grn_lines_grn_idx").on(t.grnId),
    index("grn_lines_item_idx").on(t.itemId),
    check("grn_lines_qty_in_uom_ck", sql`${t.qtyInUom} > 0`),
    check("grn_lines_qty_base_ck", sql`${t.qtyBase} > 0`),
    check("grn_lines_price_check_ck", sql`(${t.priceReasonCode} is null) = (${t.priceRefPaisePerBase} is null)
      and (${t.priceReasonCode} is null) = (${t.priceRefKind} is null)
      and (${t.priceRefKind} is null or ${t.priceRefKind} in ('last_receipt', 'contract'))
      and (${t.priceReasonCode} is null or ${t.priceReasonCode} in ('mrp_revised', 'scheme_changed', 'urgent_buy', 'other'))
      and (${t.priceReasonCode} is distinct from 'other' or coalesce(btrim(${t.priceReasonText}), '') <> '')`),
    check("grn_lines_line_value_ck", sql`${t.lineValuePaise} is null or (not ${t.freeGoods}
      and ${t.lineValuePaise} between ${t.qtyBase} * ${t.unitCostPaise} and ${t.qtyBase} * (${t.unitCostPaise} + 1) + ${t.qtyInUom})`),
  ],
);

// ═══════════════════════════ PAYING (PHARMACY PARITY P3) ═══════════════════════════

/**
 * PARITY P3 — A SUPPLIER'S BILL (the purchase invoice), matched three ways: PO ↔ GRN ↔ bill.
 *
 *   draft ─match→ matched ─accept→ accepted ─pay→ part_paid ─pay→ paid
 *            └──→ held_for_match ─accept the difference (reason)→ accepted
 *   draft / matched / held_for_match / accepted (nothing paid or in a run) ─cancel→ cancelled
 *
 *   - `bill_no` is OURS, from `EPISODE_SERIES.supplier_bill` (`MSB…`) — the stable voucher number
 *     P5's Tally export carries. `vendor_bill_no` is the vendor's, as printed; `vendor_bill_key` is it
 *     upper-cased with spaces, `-` and `/` removed, and a live bill is unique per vendor, key and
 *     Indian financial year (`fy`, `2026-27`) — the duplicate the partial index refuses.
 *   - Money in paise. `total = taxable + cgst + sgst + igst + round_off`; an inter-state bill carries
 *     IGST only, an intra-state bill CGST + SGST only. `expected_total_paise` is what the GRN
 *     received at the PO's rate would have cost, GST included — the match's yardstick.
 *   - `acceptance_date` is the MSME clock's start (the day the goods were accepted: the earliest
 *     linked GRN's posting, IST); `due_date` is stamped at acceptance and never recomputed.
 *   - `paid_paise` is the sum of recorded payments against it (`supplier_payment_run_lines`).
 */
export const supplierBills = pgTable(
  "supplier_bills",
  {
    id: text("id").primaryKey(),
    billNo: text("bill_no").notNull(),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    vendorBillNo: text("vendor_bill_no").notNull(),
    vendorBillKey: text("vendor_bill_key").notNull(),
    billDate: date("bill_date", { mode: "string" }).notNull(),
    fy: text("fy").notNull(),
    purchaseOrderId: text("purchase_order_id").references(() => purchaseOrders.id),
    status: text("status").notNull(),
    interState: boolean("inter_state").notNull().default(false),
    taxablePaise: bigint("taxable_paise", { mode: "number" }).notNull().default(0),
    cgstPaise: bigint("cgst_paise", { mode: "number" }).notNull().default(0),
    sgstPaise: bigint("sgst_paise", { mode: "number" }).notNull().default(0),
    igstPaise: bigint("igst_paise", { mode: "number" }).notNull().default(0),
    roundOffPaise: integer("round_off_paise").notNull().default(0),
    totalPaise: bigint("total_paise", { mode: "number" }).notNull().default(0),
    expectedTotalPaise: bigint("expected_total_paise", { mode: "number" }).notNull().default(0),
    heldReason: text("held_reason"),
    matchedAt: timestamp("matched_at", { withTimezone: true }),
    differenceAcceptedBy: text("difference_accepted_by"),
    differenceReason: text("difference_reason"),
    acceptedBy: text("accepted_by"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptanceDate: date("acceptance_date", { mode: "string" }),
    msme: boolean("msme").notNull().default(false),
    termsDays: integer("terms_days"),
    dueDate: date("due_date", { mode: "string" }),
    paidPaise: bigint("paid_paise", { mode: "number" }).notNull().default(0),
    note: text("note"),
    cancelledBy: text("cancelled_by"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    /**
     * STORES S6b (#1116, decisions 4–5) — both nullable; every pharmacy bill leaves them null. `irn` the e-invoice's
     * reference number as printed (not checked against the GST portal). `tds_paise` the TDS deducted when the bill was
     * booked, from a CA-signed table (null = "TDS not checked": nothing was deducted). A deduction is a settlement, so
     * it is counted in `paid_paise` at booking (the payable is the total less TDS).
     */
    irn: text("irn"),
    tdsPaise: bigint("tds_paise", { mode: "number" }),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("supplier_bills_bill_no_ux").on(t.billNo),
    uniqueIndex("supplier_bills_vendor_key_fy_ux").on(t.vendorId, t.vendorBillKey, t.fy).where(sql`${t.status} <> 'cancelled'`),
    index("supplier_bills_vendor_idx").on(t.vendorId, t.status),
    index("supplier_bills_status_due_idx").on(t.status, t.dueDate),
    check("supplier_bills_status_ck", sql`${t.status} in ('draft', 'matched', 'held_for_match', 'accepted', 'part_paid', 'paid', 'cancelled')`),
    check("supplier_bills_money_ck", sql`${t.taxablePaise} >= 0 and ${t.cgstPaise} >= 0 and ${t.sgstPaise} >= 0 and ${t.igstPaise} >= 0 and ${t.roundOffPaise} between -99 and 99 and ${t.totalPaise} = ${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise} + ${t.roundOffPaise}`),
    check("supplier_bills_tax_kind_ck", sql`(${t.interState} and ${t.cgstPaise} = 0 and ${t.sgstPaise} = 0) or (not ${t.interState} and ${t.igstPaise} = 0)`),
    check("supplier_bills_paid_ck", sql`${t.paidPaise} >= 0 and ${t.paidPaise} <= ${t.totalPaise}`),
    check("supplier_bills_accepted_ck", sql`${t.status} not in ('accepted', 'part_paid', 'paid') or (${t.acceptedBy} is not null and ${t.dueDate} is not null)`),
    check("supplier_bills_difference_ck", sql`(${t.differenceAcceptedBy} is null) = (${t.differenceReason} is null)`),
    check("supplier_bills_cancelled_ck", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  ],
);

/**
 * One line of a supplier's bill: one item from one GRN, in the pack the vendor billed.
 *
 *   - `qty_packs × rate_paise = taxable_paise`; GST at `gst_rate_bps`, half up per line, split into
 *     CGST + SGST (intra-state) or IGST (inter-state) as the header says.
 *   - `expected_base` is what that GRN ACCEPTED of the item (paid quantity, free goods apart);
 *     `expected_rate_paise` the PO line's rate per this pack (the GRN's cost when there is no PO);
 *     `expected_taxable_paise = expected_base / multiplier × expected rate`, and `expected_gst_rate_bps`
 *     the PO's (or the item's) rate.
 *   - `mismatch` lists why the line is outside the match, `null` when it is inside it.
 */
export const supplierBillLines = pgTable(
  "supplier_bill_lines",
  {
    id: text("id").primaryKey(),
    billId: text("bill_id").notNull().references(() => supplierBills.id),
    /**
     * STORES S6a (#1116, decision 3) — a line names the GRN it bills OR (a service) the service entry sheet,
     * `ses_id`, never both and never neither (`supplier_bill_lines_doc_ck`). Every pharmacy line names a GRN, as before.
     * `ses_id` is plain text (the `award_id` precedent): materials knows no Stores table.
     */
    grnId: text("grn_id").references(() => grns.id),
    sesId: text("ses_id"),
    itemId: text("item_id").notNull().references(() => items.id),
    uom: text("uom").notNull(),
    multiplier: integer("multiplier").notNull(),
    qtyPacks: integer("qty_packs").notNull(),
    ratePaise: bigint("rate_paise", { mode: "number" }).notNull(),
    taxablePaise: bigint("taxable_paise", { mode: "number" }).notNull(),
    gstRateBps: integer("gst_rate_bps").notNull(),
    cgstPaise: bigint("cgst_paise", { mode: "number" }).notNull().default(0),
    sgstPaise: bigint("sgst_paise", { mode: "number" }).notNull().default(0),
    igstPaise: bigint("igst_paise", { mode: "number" }).notNull().default(0),
    expectedBase: integer("expected_base").notNull(),
    expectedRatePaise: bigint("expected_rate_paise", { mode: "number" }).notNull(),
    expectedTaxablePaise: bigint("expected_taxable_paise", { mode: "number" }).notNull(),
    expectedGstRateBps: integer("expected_gst_rate_bps").notNull(),
    mismatch: text("mismatch"),
    /**
     * #637 — the vendor's trade discount, as billed. `list_rate_paise` is the rate per pack before it (null = no discount
     * named); `discount_paise` is the amount off per pack actually applied, so `rate_paise = list − discount` and the
     * taxable value and GST stay on the discounted rate; `discount_bps` is the percent when the bill stated one (the
     * amount is then list less the half-up net rate, as on the PO line, #450, and the check holds the two to that), else 0.
     */
    listRatePaise: bigint("list_rate_paise", { mode: "number" }),
    discountBps: integer("discount_bps").notNull().default(0),
    discountPaise: bigint("discount_paise", { mode: "number" }).notNull().default(0),
    /**
     * STORES S6b (#1116, decisions 4–5) — all nullable; a pharmacy line leaves every one null. `gst_credit` the line's
     * input-credit mark (`eligible` | `not_available` | `shared`, a Stores or service line only); `reverse_charge` true =
     * the supplier billed no GST and the hospital owes it (the line's GST columns are then 0). `tds_paise` the TDS
     * deducted on this line at booking, its `tds_nature`, the signed table row it came from (`tds_ref`: table id and
     * section) and, when a person changed the proposal, `tds_reason`.
     */
    gstCredit: text("gst_credit"),
    reverseCharge: boolean("reverse_charge"),
    tdsPaise: bigint("tds_paise", { mode: "number" }),
    tdsNature: text("tds_nature"),
    tdsRef: text("tds_ref"),
    tdsReason: text("tds_reason"),
  },
  (t) => [
    check("supplier_bill_lines_gst_credit_ck", sql`${t.gstCredit} is null or ${t.gstCredit} in ('eligible', 'not_available', 'shared')`),
    check("supplier_bill_lines_reverse_charge_ck", sql`${t.reverseCharge} is not true or (${t.cgstPaise} = 0 and ${t.sgstPaise} = 0 and ${t.igstPaise} = 0)`),
    check("supplier_bill_lines_tds_ck", sql`${t.tdsPaise} is null or (${t.tdsPaise} >= 0 and ${t.tdsPaise} <= ${t.taxablePaise})`),
    check(
      "supplier_bill_lines_discount_ck",
      sql`(${t.listRatePaise} is null and ${t.discountBps} = 0 and ${t.discountPaise} = 0) or (${t.listRatePaise} >= 0 and ${t.discountBps} between 0 and 10000 and ${t.discountPaise} between 0 and ${t.listRatePaise} and ${t.ratePaise} = ${t.listRatePaise} - ${t.discountPaise} and (${t.discountBps} = 0 or ${t.discountPaise} = ${t.listRatePaise} - (${t.listRatePaise} * (10000 - ${t.discountBps}) + 5000) / 10000))`,
    ),
    uniqueIndex("supplier_bill_lines_grn_item_ux").on(t.billId, t.grnId, t.itemId),
    uniqueIndex("supplier_bill_lines_ses_item_ux").on(t.billId, t.sesId, t.itemId).where(sql`${t.sesId} is not null`),
    index("supplier_bill_lines_grn_idx").on(t.grnId),
    index("supplier_bill_lines_ses_idx").on(t.sesId),
    check("supplier_bill_lines_doc_ck", sql`(${t.grnId} is null) <> (${t.sesId} is null)`),
    check("supplier_bill_lines_qty_ck", sql`${t.qtyPacks} >= 0 and ${t.multiplier} > 0 and ${t.expectedBase} >= 0`),
    // #1053 — the value before GST is packs × rate to within HALF A PAISA A PACK, not exactly: a rate with GST taken out
    // (Rs 14.00 at 5% is Rs 13.3333 a strip) has no whole-paisa rate, so the invoice's line value (Rs 266.67 for 20) is
    // kept with the nearest rate (Rs 13.33). Exactly packs × rate when the rate is whole; never negative.
    check(
      "supplier_bill_lines_money_ck",
      sql`${t.ratePaise} >= 0 and ${t.gstRateBps} >= 0 and ${t.taxablePaise} >= 0 and 2 * abs(${t.taxablePaise} - ${t.qtyPacks} * ${t.ratePaise}) <= ${t.qtyPacks}`,
    ),
  ],
);

/**
 * PARITY P3 — A PAYMENT RUN: the bills a person proposes to pay now, authorised by the owner.
 *
 *   draft ─submit→ pending_authorisation ─authorise→ authorised ─every vendor recorded→ completed
 *                        └─reject→ draft (with the reason)   draft/pending/authorised, nothing paid ─cancel→ cancelled
 *
 *   - `run_no` from `EPISODE_SERIES.payment_run` (`MPR…`). `created_by` is the PREPARER, and only the
 *     preparer submits it, so the kernel's requester ≠ approver is the preparer ≠ authoriser rule.
 *   - `approval_id`: the `materials_payment_run_approval` request (approver `owner`).
 *   - `authorised_by` may not record a payment on it (`payment_authoriser_recorder`).
 */
export const supplierPaymentRuns = pgTable(
  "supplier_payment_runs",
  {
    id: text("id").primaryKey(),
    runNo: text("run_no").notNull(),
    status: text("status").notNull(),
    source: text("source").notNull(),
    totalPaise: bigint("total_paise", { mode: "number" }).notNull().default(0),
    note: text("note"),
    approvalId: text("approval_id"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    authorisedBy: text("authorised_by"),
    authorisedAt: timestamp("authorised_at", { withTimezone: true }),
    rejectionNote: text("rejection_note"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledBy: text("cancelled_by"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("supplier_payment_runs_run_no_ux").on(t.runNo),
    index("supplier_payment_runs_status_idx").on(t.status),
    check("supplier_payment_runs_status_ck", sql`${t.status} in ('draft', 'pending_authorisation', 'authorised', 'completed', 'cancelled')`),
    check("supplier_payment_runs_source_ck", sql`${t.source} in ('manual', 'agent')`),
    check("supplier_payment_runs_total_ck", sql`${t.totalPaise} >= 0`),
    check("supplier_payment_runs_authorised_ck", sql`(${t.authorisedAt} is null) = (${t.authorisedBy} is null) and (${t.status} not in ('authorised', 'completed') or ${t.authorisedBy} is not null)`),
    check("supplier_payment_runs_cancelled_ck", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  ],
);

/**
 * A money voucher: one vendor paid on one run, by one mode, on one date (`payment_no` from
 * `EPISODE_SERIES.supplier_payment`, `MPV…`). A bank mode carries its reference (UTR, cheque no.);
 * cash never carries more than the §40A(3) limit per vendor per day — checked in the act, summed
 * over every cash payment to that vendor that day.
 */
export const supplierPayments = pgTable(
  "supplier_payments",
  {
    id: text("id").primaryKey(),
    paymentNo: text("payment_no").notNull(),
    runId: text("run_id").notNull().references(() => supplierPaymentRuns.id),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    mode: text("mode").notNull(),
    reference: text("reference"),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    recordedBy: text("recorded_by").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * STORES S6a (#1116, decision 9) — true on every payment recorded after the cut-over: its reference was checked for
     * shape (NEFT 16, RTGS 22, UPI 12 digits) and reuse. Old rows stay false, so an old duplicate cannot fail the
     * partial unique index below (or the deploy that builds it).
     */
    referenceChecked: boolean("reference_checked").notNull().default(false),
  },
  (t) => [
    uniqueIndex("supplier_payments_payment_no_ux").on(t.paymentNo),
    uniqueIndex("supplier_payments_bank_reference_ux").on(t.mode, t.reference).where(sql`${t.referenceChecked} and ${t.mode} in ('neft', 'rtgs', 'upi')`),
    uniqueIndex("supplier_payments_run_vendor_ux").on(t.runId, t.vendorId),
    index("supplier_payments_vendor_idx").on(t.vendorId, t.paidOn),
    check("supplier_payments_mode_ck", sql`${t.mode} in ('neft', 'rtgs', 'upi', 'cheque', 'cash')`),
    check("supplier_payments_reference_ck", sql`${t.mode} = 'cash' or ${t.reference} is not null`),
    check("supplier_payments_amount_ck", sql`${t.amountPaise} > 0`),
  ],
);

/**
 * One bill on a payment run: `pay_paise` now, `credit_paise` offset by the vendor's accepted credit
 * notes (parity P4; `Payable = Total − Credit`). `payment_id` is set when the vendor's payment is
 * recorded; until then pay + credit is RESERVED against the bill, so no two open runs can pay the
 * same rupee.
 *
 * P4 relaxed the money CHECK: a bill the vendor's credit covers in full is settled on the run with
 * `pay_paise = 0`. The act still refuses a VENDOR whose lines pay nothing at all (no voucher can be
 * written for ₹0), so the credit-only settlement always rides on a real payment.
 */
export const supplierPaymentRunLines = pgTable(
  "supplier_payment_run_lines",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull().references(() => supplierPaymentRuns.id),
    billId: text("bill_id").notNull().references(() => supplierBills.id),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    payPaise: bigint("pay_paise", { mode: "number" }).notNull(),
    creditPaise: bigint("credit_paise", { mode: "number" }).notNull().default(0),
    paymentId: text("payment_id").references(() => supplierPayments.id),
  },
  (t) => [
    uniqueIndex("supplier_payment_run_lines_bill_ux").on(t.runId, t.billId),
    index("supplier_payment_run_lines_bill_idx").on(t.billId),
    check("supplier_payment_run_lines_money_ck", sql`${t.payPaise} >= 0 and ${t.creditPaise} >= 0 and ${t.payPaise} + ${t.creditPaise} > 0`),
  ],
);

// ═══════════════════════════════════ COUNTS (PLAN 14c, FIRST SLICE) ═══════════════════════════════════

/**
 * A BLIND STOCK COUNT OF ONE STORE. Phase doc `docs/superpowers/plans/2026-09-17-phase-materials-counts.md`,
 * doc 09 §3.9.
 *
 *   - `counter_user_id` is chosen by the system from holders of `materials.counts.perform` who did not
 *     schedule the count and do not keep the store (S10's custodian / counter pair). The CHECK keeps
 *     the scheduler off the sheet whatever the code does.
 *   - `frozen_at` is the instant the system's figures were copied onto the lines. `counted_at` is the
 *     instant the sheet describes, which may be earlier than the submission (K8: a count on paper
 *     during an outage), and never earlier than the freeze.
 *   - `recount_of` links H7's automatic blind recount to the count whose lines it re-counts, and
 *     `recount_id` on the original points forward to it.
 *   - One count BEING COUNTED per store, by partial unique index: two sheets on one shelf at once is
 *     how a count goes wrong. A submitted count awaiting review does not block its own recount.
 *   - User ids are plain text, the `stock_ledger.actor_id` precedent.
 *   - No adjustment column: writing a variance off needs two keys, and runbook O1 is open.
 */
export const stockCounts = pgTable(
  "stock_counts",
  {
    id: text("id").primaryKey(),
    resourceId: text("resource_id").notNull().references(() => resources.id),
    status: text("status").notNull(),
    scheduledBy: text("scheduled_by").notNull(),
    counterUserId: text("counter_user_id").notNull(),
    recountOf: text("recount_of"),
    recountId: text("recount_id"),
    frozenAt: timestamp("frozen_at", { withTimezone: true }).notNull(),
    countedAt: timestamp("counted_at", { withTimezone: true }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    closedBy: text("closed_by"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closeNote: text("close_note"),
    cancelledBy: text("cancelled_by"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    /**
     * PHARMACY P6 — `blind` (14c: a system-chosen counter who keeps nothing in the store) or
     * `controlled_check` (the NDPS / Schedule X cabinet's daily balance check: its holder counts with a
     * witness, `scheduled_by` = the holder, `counter_user_id` = the witness, so the SoD CHECK below is
     * also "two different people"). A variance on either goes to the medical superintendent the same way.
     */
    kind: text("kind").notNull().default("blind"),
    /**
     * #1066 — a `cycle` count (the pharmacy's rolling daily count) is ONE item at one store, given to one person on
     * one IST day: `item_id` is the item, `cycle_day` the day it was handed out. `scheduled_by` is the system
     * (`materials/cycle-counts.ts` `CYCLE_COUNT_SCHEDULER`) and the counter may be a keeper of the store (this kind
     * only). Both columns are null on every other kind (`stock_counts_cycle_ck`).
     */
    itemId: text("item_id").references(() => items.id),
    cycleDay: date("cycle_day", { mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("stock_counts_resource_idx").on(t.resourceId, t.frozenAt),
    // #1066: a cycle count is one item, many a day at one store; the one-sheet-per-store rule is the whole-store counts'.
    uniqueIndex("stock_counts_one_counting_uq").on(t.resourceId).where(sql`${t.status} = 'counting' and ${t.kind} <> 'cycle'`),
    index("stock_counts_cycle_counter_idx").on(t.counterUserId, t.cycleDay).where(sql`${t.kind} = 'cycle'`),
    index("stock_counts_cycle_item_idx").on(t.resourceId, t.itemId, t.cycleDay).where(sql`${t.kind} = 'cycle'`),
    check("stock_counts_kind_ck", sql`${t.kind} in ('blind', 'controlled_check', 'cycle')`),
    check("stock_counts_cycle_ck", sql`(${t.kind} = 'cycle') = (${t.itemId} is not null and ${t.cycleDay} is not null)`),
    check("stock_counts_status_ck", sql`${t.status} in ('counting', 'submitted', 'closed', 'cancelled')`),
    check("stock_counts_sod_ck", sql`${t.counterUserId} <> ${t.scheduledBy}`),
    check("stock_counts_counted_ck", sql`(${t.countedAt} is null) = (${t.submittedAt} is null) and (${t.countedAt} is null or ${t.countedAt} >= ${t.frozenAt})`),
    check("stock_counts_closed_ck", sql`(${t.status} = 'closed') = (${t.closedAt} is not null) and (${t.closedAt} is null) = (${t.closedBy} is null)`),
    check("stock_counts_cancelled_ck", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  ],
);

/**
 * One batch on a count sheet. `system_qty` is `qty_on_hand` at the freeze; the counter never reads
 * it. At submission `moved_qty` is the ledger's net movement between the freeze and `counted_at`,
 * and `variance_qty = counted_qty − (system_qty + moved_qty)`. So a sale during the count is not
 * the counter's variance. `variance_paise` is the variance at the batch's landed cost per base unit.
 * `flag`: `match`, `variance`, or `recount` (H7's threshold).
 */
export const stockCountLines = pgTable(
  "stock_count_lines",
  {
    id: text("id").primaryKey(),
    countId: text("count_id").notNull().references(() => stockCounts.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    itemId: text("item_id").notNull().references(() => items.id),
    systemQty: integer("system_qty").notNull(),
    countedQty: integer("counted_qty"),
    movedQty: integer("moved_qty"),
    varianceQty: integer("variance_qty"),
    variancePaise: bigint("variance_paise", { mode: "number" }),
    flag: text("flag"),
    /**
     * #1066 — a `cycle` count only: the stock held at submission for picked tickets (`qty_reserved`), set aside in a
     * basket and so outside both the count and the expected figure: `variance_qty = counted_qty − (system_qty +
     * moved_qty − held_qty)`. Null on every other kind, whose counters count the reserved strips with the shelf.
     */
    heldQty: integer("held_qty"),
  },
  (t) => [
    uniqueIndex("stock_count_lines_batch_uq").on(t.countId, t.batchId),
    check("stock_count_lines_counted_ck", sql`${t.countedQty} is null or ${t.countedQty} >= 0`),
    check("stock_count_lines_flag_ck", sql`${t.flag} is null or ${t.flag} in ('match', 'variance', 'recount')`),
    check("stock_count_lines_settled_ck", sql`(${t.countedQty} is null) = (${t.flag} is null) and (${t.flag} is null) = (${t.varianceQty} is null)`),
  ],
);

/**
 * 14c, SECOND SLICE — A COUNT'S VARIANCE, WRITTEN OFF (OR ON) WITH A SECOND KEY.
 * Phase doc `docs/superpowers/plans/2026-09-17-phase-materials-adjustments.md`.
 *
 * One row per count line whose variance is to be booked. Rows requested together share one approval
 * (`materials_stock_adjustment`, decided by the medical superintendent), and nothing is posted until
 * it is granted. Posting writes one `adjust` ledger row per line (`ledger_entry_id`) and never
 * updates an earlier one. A count line is booked at most once; a refused request frees it.
 *   - `qty_delta`: the variance being booked: negative writes stock off, positive books found stock.
 *   - `value_paise`: that quantity at the batch's landed cost, for the approver and the report.
 *   - `reason_code`: `shrinkage` (unexplained loss), `damage`, `expiry`, `entry_error`, `found`.
 *   - `status`: `requested` → `posted`, or `refused` when the approval was rejected.
 */
export const stockAdjustments = pgTable(
  "stock_adjustments",
  {
    id: text("id").primaryKey(),
    resourceId: text("resource_id").notNull().references(() => resources.id),
    countId: text("count_id").notNull().references(() => stockCounts.id),
    countLineId: text("count_line_id").notNull().references(() => stockCountLines.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    itemId: text("item_id").notNull().references(() => items.id),
    qtyDelta: integer("qty_delta").notNull(),
    valuePaise: bigint("value_paise", { mode: "number" }).notNull(),
    reasonCode: text("reason_code").notNull(),
    note: text("note"),
    approvalId: text("approval_id").notNull(),
    status: text("status").notNull(),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    postedBy: text("posted_by"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    ledgerEntryId: text("ledger_entry_id"),
  },
  (t) => [
    // A line is booked at most once; a refused request leaves it free to be asked again.
    uniqueIndex("stock_adjustments_line_live_uq").on(t.countLineId).where(sql`${t.status} <> 'refused'`),
    index("stock_adjustments_approval_idx").on(t.approvalId),
    check("stock_adjustments_qty_ck", sql`${t.qtyDelta} <> 0`),
    check("stock_adjustments_status_ck", sql`${t.status} in ('requested', 'posted', 'refused')`),
    check("stock_adjustments_reason_ck", sql`${t.reasonCode} in ('shrinkage', 'damage', 'expiry', 'entry_error', 'found')`),
    check("stock_adjustments_posted_ck", sql`(${t.status} = 'posted') = (${t.ledgerEntryId} is not null) and (${t.postedAt} is null) = (${t.postedBy} is null) and (${t.status} = 'posted') = (${t.postedAt} is not null)`),
    check("stock_adjustments_found_ck", sql`(${t.reasonCode} = 'found') = (${t.qtyDelta} > 0) or ${t.reasonCode} = 'entry_error'`),
  ],
);

// ═══════════════════════ RETURNING (PHARMACY PARITY P4) ═══════════════════════
//
// Plan `docs/superpowers/plans/2026-09-24-pharmacy-healthray-parity.md`, P4: expiry, damage and
// recall → a return to the supplier with our DEBIT NOTE → the vendor's CREDIT NOTE → an offset on the
// next payment run (P3's `credit_paise`); and the BMW-Rules destruction write-off for what cannot go
// back. Every money document carries our own number and its date, for P5's Tally export.

/**
 * PARITY P4 — A RECALL: one batch, the alert behind it, and whether it is still open.
 *
 *   - `recall_no` from `EPISODE_SERIES.stock_recall` (`MRC…`), the register's number.
 *   - `source`: `cdsco` (a CDSCO / state drug-controller alert), `manufacturer`, or `internal`.
 *   - Raising one freezes the batch everywhere (`recallBatch`, DD14); closing one needs the batch
 *     gone from every store (returned or destroyed). One OPEN recall per batch.
 */
export const stockRecalls = pgTable(
  "stock_recalls",
  {
    id: text("id").primaryKey(),
    recallNo: text("recall_no").notNull(),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    itemId: text("item_id").notNull().references(() => items.id),
    source: text("source").notNull(),
    reference: text("reference"),
    reason: text("reason").notNull(),
    status: text("status").notNull(),
    raisedBy: text("raised_by").notNull(),
    raisedAt: timestamp("raised_at", { withTimezone: true }).notNull(),
    closedBy: text("closed_by"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closeNote: text("close_note"),
  },
  (t) => [
    uniqueIndex("stock_recalls_recall_no_ux").on(t.recallNo),
    uniqueIndex("stock_recalls_open_batch_ux").on(t.batchId).where(sql`${t.status} = 'open'`),
    index("stock_recalls_status_idx").on(t.status, t.raisedAt),
    check("stock_recalls_source_ck", sql`${t.source} in ('cdsco', 'manufacturer', 'internal')`),
    check("stock_recalls_status_ck", sql`${t.status} in ('open', 'closed')`),
    check("stock_recalls_closed_ck", sql`(${t.status} = 'closed') = (${t.closedAt} is not null) and (${t.closedAt} is null) = (${t.closedBy} is null)`),
  ],
);

/**
 * PARITY P4 — A RETURN TO THE SUPPLIER (the purchase return), and on dispatch OUR DEBIT NOTE.
 *
 *   draft ─approve (materials head, never the drafter)→ approved ─dispatch (never the approver)→ dispatched
 *     dispatched ─the vendor's credit note recorded→ credited      dispatched ─no credit coming (the head, a reason)→ closed
 *     draft / approved ─cancel (a reason)→ cancelled
 *
 *   - `return_no` from `EPISODE_SERIES.supplier_return` (`MRT…`); `debit_note_no` from
 *     `EPISODE_SERIES.debit_note` (`MDN…`), issued at dispatch with its date and the vendor's GSTIN as
 *     it stood — the voucher P5 exports, with the input-GST reversal split CGST + SGST or IGST.
 *   - `source`: `agent` (the expiry list's draft a person asked for), `recall` (one tap from a recall,
 *     `recall_id` set), or `manual`.
 *   - Money in paise: `total = taxable + cgst + sgst + igst`; the lines carry the same split.
 *   - `credited_paise`: what the vendor's accepted credit note gives back (≤ the debit note).
 */
export const supplierReturns = pgTable(
  "supplier_returns",
  {
    id: text("id").primaryKey(),
    returnNo: text("return_no").notNull(),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    status: text("status").notNull(),
    source: text("source").notNull(),
    recallId: text("recall_id").references(() => stockRecalls.id),
    interState: boolean("inter_state").notNull().default(false),
    taxablePaise: bigint("taxable_paise", { mode: "number" }).notNull().default(0),
    cgstPaise: bigint("cgst_paise", { mode: "number" }).notNull().default(0),
    sgstPaise: bigint("sgst_paise", { mode: "number" }).notNull().default(0),
    igstPaise: bigint("igst_paise", { mode: "number" }).notNull().default(0),
    totalPaise: bigint("total_paise", { mode: "number" }).notNull().default(0),
    note: text("note"),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    dispatchedBy: text("dispatched_by"),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    debitNoteNo: text("debit_note_no"),
    debitNoteDate: date("debit_note_date", { mode: "string" }),
    vendorGstin: text("vendor_gstin"),
    creditedPaise: bigint("credited_paise", { mode: "number" }).notNull().default(0),
    closedBy: text("closed_by"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closeReason: text("close_reason"),
    cancelledBy: text("cancelled_by"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("supplier_returns_return_no_ux").on(t.returnNo),
    uniqueIndex("supplier_returns_debit_note_no_ux").on(t.debitNoteNo).where(sql`${t.debitNoteNo} is not null`),
    index("supplier_returns_vendor_idx").on(t.vendorId, t.status),
    index("supplier_returns_status_idx").on(t.status),
    check("supplier_returns_status_ck", sql`${t.status} in ('draft', 'approved', 'dispatched', 'credited', 'closed', 'cancelled')`),
    check("supplier_returns_source_ck", sql`${t.source} in ('manual', 'agent', 'recall')`),
    check("supplier_returns_money_ck", sql`${t.taxablePaise} >= 0 and ${t.cgstPaise} >= 0 and ${t.sgstPaise} >= 0 and ${t.igstPaise} >= 0 and ${t.totalPaise} = ${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise}`),
    check("supplier_returns_tax_kind_ck", sql`(${t.interState} and ${t.cgstPaise} = 0 and ${t.sgstPaise} = 0) or (not ${t.interState} and ${t.igstPaise} = 0)`),
    check("supplier_returns_approved_ck", sql`(${t.approvedAt} is null) = (${t.approvedBy} is null) and (${t.status} not in ('approved', 'dispatched', 'credited', 'closed') or ${t.approvedBy} is not null)`),
    check("supplier_returns_dispatched_ck", sql`(${t.status} in ('dispatched', 'credited', 'closed')) = (${t.dispatchedAt} is not null) and (${t.dispatchedAt} is null) = (${t.dispatchedBy} is null) and (${t.dispatchedAt} is null) = (${t.debitNoteNo} is null) and (${t.debitNoteNo} is null) = (${t.debitNoteDate} is null)`),
    check("supplier_returns_credited_ck", sql`${t.creditedPaise} >= 0 and ${t.creditedPaise} <= ${t.totalPaise} and (${t.status} = 'credited' or ${t.creditedPaise} = 0)`),
    check("supplier_returns_closed_ck", sql`(${t.status} = 'closed') = (${t.closedAt} is not null) and (${t.closedAt} is null) = (${t.closeReason} is null) and (${t.closedAt} is null) = (${t.closedBy} is null)`),
    check("supplier_returns_cancelled_ck", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  ],
);

/**
 * One batch leaving one store on a return. `rate_paise` is PER BASE UNIT before GST — the GRN's cost
 * for that batch (`stock_batches.landed_cost_paise`) unless a person changed it on the draft;
 * `taxable = qty_base × rate`, GST half-up per line, split as the header says. `reason`: `expired`,
 * `near_expiry`, `damaged`, `recalled`. `ledger_entry_id` is the `return` row dispatch wrote. `note`
 * (gap-closure A5) is the person's words for the line on a manual return — what was damaged and how.
 */
export const supplierReturnLines = pgTable(
  "supplier_return_lines",
  {
    id: text("id").primaryKey(),
    returnId: text("return_id").notNull().references(() => supplierReturns.id),
    itemId: text("item_id").notNull().references(() => items.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    reason: text("reason").notNull(),
    qtyBase: integer("qty_base").notNull(),
    ratePaise: bigint("rate_paise", { mode: "number" }).notNull(),
    taxablePaise: bigint("taxable_paise", { mode: "number" }).notNull(),
    gstRateBps: integer("gst_rate_bps").notNull(),
    cgstPaise: bigint("cgst_paise", { mode: "number" }).notNull().default(0),
    sgstPaise: bigint("sgst_paise", { mode: "number" }).notNull().default(0),
    igstPaise: bigint("igst_paise", { mode: "number" }).notNull().default(0),
    hsnCode: text("hsn_code"),
    ledgerEntryId: text("ledger_entry_id"),
    /** A5 — the person's words for this line (why it goes back). Nullable: the agent's and the recall's drafts carry none. */
    note: text("note"),
  },
  (t) => [
    uniqueIndex("supplier_return_lines_batch_ux").on(t.returnId, t.batchId, t.storeResourceId),
    index("supplier_return_lines_batch_idx").on(t.batchId),
    check("supplier_return_lines_reason_ck", sql`${t.reason} in ('expired', 'near_expiry', 'damaged', 'recalled')`),
    check("supplier_return_lines_qty_ck", sql`${t.qtyBase} > 0`),
    check("supplier_return_lines_money_ck", sql`${t.ratePaise} >= 0 and ${t.gstRateBps} >= 0 and ${t.taxablePaise} = ${t.qtyBase} * ${t.ratePaise} and ${t.cgstPaise} >= 0 and ${t.sgstPaise} >= 0 and ${t.igstPaise} >= 0`),
  ],
);

/**
 * PARITY P4 — THE VENDOR'S CREDIT NOTE against one of our returns, as accepted. Its own number
 * (`credit_no`, `EPISODE_SERIES.supplier_credit`, `MCN…`) beside the vendor's, and its date.
 *
 *   - `amount_paise` may be LESS than the debit note (`debit_note_paise`); the difference then
 *     carries a reason (and the materials head's hand). Never more.
 *   - An accepted credit is an OFFSET the next payment run spends (`supplier_payment_run_lines.credit_paise`).
 *   - One live credit note per return; a cancelled one (recorded in error, and not yet spent) frees it.
 *   - #1047 — a credit note may come WITHOUT a return (`return_id` null): a rate difference, a scheme, a
 *     breakage allowance or another reason (`kind`), with its taxable value and GST as the supplier
 *     printed them. `debit_note_paise` is then its own amount (no difference); it sets off exactly as a
 *     return's credit does. `kind = 'return'` is exactly the credit against a return.
 */
export const supplierCreditNotes = pgTable(
  "supplier_credit_notes",
  {
    id: text("id").primaryKey(),
    creditNo: text("credit_no").notNull(),
    returnId: text("return_id").references(() => supplierReturns.id),
    /** #1047 — `return` (against one of our returns) or a standalone `rate_difference` / `scheme` / `breakage` / `other`. */
    kind: text("kind").notNull().default("return"),
    /** #1047 — a standalone credit's taxable value and GST, as the supplier printed them (null on a return's credit). */
    taxablePaise: bigint("taxable_paise", { mode: "number" }),
    gstPaise: bigint("gst_paise", { mode: "number" }),
    /** #1047 — what a standalone credit is for, in the person's words. */
    note: text("note"),
    /** #1047 — a standalone credit's GST is IGST (true) or CGST + SGST (false); null on a return's credit, which splits like its debit note. */
    interState: boolean("inter_state"),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    vendorCreditNoteNo: text("vendor_credit_note_no").notNull(),
    creditNoteDate: date("credit_note_date", { mode: "string" }).notNull(),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    debitNotePaise: bigint("debit_note_paise", { mode: "number" }).notNull(),
    differencePaise: bigint("difference_paise", { mode: "number" }).notNull(),
    differenceReason: text("difference_reason"),
    status: text("status").notNull(),
    recordedBy: text("recorded_by").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    cancelledBy: text("cancelled_by"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    /**
     * #1072 — the rate claim this `rate_difference` note answers, and the part of it that settled the claim's own bill
     * at once (the payment run had already withheld the claim from that bill). Only the rest (`amount −
     * settled_bill_paise`) joins the vendor's credit a run sets off (`vendorCredits`), so a claim is set off once.
     */
    claimId: text("claim_id").references((): AnyPgColumn => supplierRateClaims.id),
    settledBillPaise: bigint("settled_bill_paise", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    uniqueIndex("supplier_credit_notes_credit_no_ux").on(t.creditNo),
    index("supplier_credit_notes_claim_idx").on(t.claimId),
    check("supplier_credit_notes_claim_ck", sql`(${t.claimId} is null or ${t.kind} = 'rate_difference') and ${t.settledBillPaise} >= 0 and ${t.settledBillPaise} <= ${t.amountPaise} and (${t.settledBillPaise} = 0 or ${t.claimId} is not null)`),
    uniqueIndex("supplier_credit_notes_live_return_ux").on(t.returnId).where(sql`${t.status} = 'accepted'`),
    index("supplier_credit_notes_vendor_idx").on(t.vendorId, t.status),
    check("supplier_credit_notes_status_ck", sql`${t.status} in ('accepted', 'cancelled')`),
    check("supplier_credit_notes_money_ck", sql`${t.amountPaise} > 0 and ${t.amountPaise} <= ${t.debitNotePaise} and ${t.differencePaise} = ${t.debitNotePaise} - ${t.amountPaise}`),
    check("supplier_credit_notes_reason_ck", sql`(${t.differencePaise} = 0) = (${t.differenceReason} is null)`),
    check("supplier_credit_notes_cancelled_ck", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null) and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
    check("supplier_credit_notes_kind_ck", sql`${t.kind} in ('return', 'rate_difference', 'scheme', 'breakage', 'other') and (${t.kind} = 'return') = (${t.returnId} is not null)`),
    check("supplier_credit_notes_parts_ck", sql`(${t.taxablePaise} is null) = (${t.gstPaise} is null) and (${t.taxablePaise} is null) = (${t.interState} is null) and (${t.taxablePaise} is null or (${t.taxablePaise} >= 0 and ${t.gstPaise} >= 0 and ${t.amountPaise} = ${t.taxablePaise} + ${t.gstPaise}))`),
  ],
);

/**
 * #1072 — A SUPPLIER RATE CLAIM (spec docs/specs/1072-supplier-rate-claim.md, ruling 0103): one per supplier bill,
 * drafted when the bill is matched and its pharmacy lines cost more than this supplier's own contract by ₹50 or more.
 *
 *   draft ─send→ sent ─credit note for part→ part_credited ─the rest→ credited      draft / sent / part_credited ─drop→ dropped
 *
 *   - `excess_paise` is the price difference before GST, `gst_paise` the GST on it at each line's rate,
 *     `total_paise` what the supplier owes back; `credited_paise` the credit notes recorded against it.
 *   - While sent (or part-credited), the payment run withholds what is still open from the bill (`payments.ts`).
 *   - A draft is re-judged in place when its bill is matched again; any other status is left alone.
 */
export const supplierRateClaims = pgTable(
  "supplier_rate_claims",
  {
    id: text("id").primaryKey(),
    billId: text("bill_id").notNull().references(() => supplierBills.id),
    vendorId: text("vendor_id").notNull().references(() => vendors.id),
    status: text("status").notNull(),
    interState: boolean("inter_state").notNull().default(false),
    excessPaise: bigint("excess_paise", { mode: "number" }).notNull(),
    gstPaise: bigint("gst_paise", { mode: "number" }).notNull(),
    totalPaise: bigint("total_paise", { mode: "number" }).notNull(),
    creditedPaise: bigint("credited_paise", { mode: "number" }).notNull().default(0),
    sentBy: text("sent_by"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    droppedBy: text("dropped_by"),
    droppedAt: timestamp("dropped_at", { withTimezone: true }),
    dropReasonCode: text("drop_reason_code"),
    dropReason: text("drop_reason"),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("supplier_rate_claims_bill_ux").on(t.billId),
    index("supplier_rate_claims_vendor_idx").on(t.vendorId, t.status),
    index("supplier_rate_claims_status_sent_idx").on(t.status, t.sentAt),
    check("supplier_rate_claims_status_ck", sql`${t.status} in ('draft', 'sent', 'part_credited', 'credited', 'dropped')`),
    check("supplier_rate_claims_money_ck", sql`${t.excessPaise} > 0 and ${t.gstPaise} >= 0 and ${t.totalPaise} = ${t.excessPaise} + ${t.gstPaise} and ${t.creditedPaise} >= 0 and ${t.creditedPaise} <= ${t.totalPaise}`),
    check("supplier_rate_claims_sent_ck", sql`(${t.sentAt} is null) = (${t.sentBy} is null) and (${t.status} not in ('sent', 'part_credited', 'credited') or ${t.sentAt} is not null)`),
    check("supplier_rate_claims_dropped_ck", sql`(${t.status} = 'dropped') = (${t.droppedAt} is not null) and (${t.droppedAt} is null) = (${t.droppedBy} is null) and (${t.droppedAt} is null) = (${t.dropReasonCode} is null)`),
  ],
);

/**
 * One line of a rate claim: one billed pharmacy line against the contract rate in force on the bill date. `base_qty`
 * is the base units received for it (paid plus free goods of the item on the same GRN); `contract_paise` what they
 * cost at the contract (half up to the paisa); `excess_paise = billed_paise − contract_paise`. No foreign key to the
 * bill line: a match re-writes the bill's lines (the claim names its GRN and item instead).
 */
export const supplierRateClaimLines = pgTable(
  "supplier_rate_claim_lines",
  {
    id: text("id").primaryKey(),
    claimId: text("claim_id").notNull().references(() => supplierRateClaims.id),
    grnId: text("grn_id").notNull().references(() => grns.id),
    itemId: text("item_id").notNull().references(() => items.id),
    rateId: text("rate_id").notNull().references(() => vendorItemRates.id),
    uom: text("uom").notNull(),
    multiplier: integer("multiplier").notNull(),
    qtyPacks: integer("qty_packs").notNull(),
    freeBase: integer("free_base").notNull().default(0),
    baseQty: integer("base_qty").notNull(),
    billedPaise: bigint("billed_paise", { mode: "number" }).notNull(),
    contractRatePaise: bigint("contract_rate_paise", { mode: "number" }).notNull(),
    contractMultiplier: integer("contract_multiplier").notNull(),
    contractDiscountBps: integer("contract_discount_bps").notNull().default(0),
    schemeBuy: integer("scheme_buy"),
    schemeFree: integer("scheme_free"),
    contractPaise: bigint("contract_paise", { mode: "number" }).notNull(),
    excessPaise: bigint("excess_paise", { mode: "number" }).notNull(),
    gstRateBps: integer("gst_rate_bps").notNull(),
    gstPaise: bigint("gst_paise", { mode: "number" }).notNull(),
  },
  (t) => [
    index("supplier_rate_claim_lines_claim_idx").on(t.claimId),
    check("supplier_rate_claim_lines_money_ck", sql`${t.excessPaise} > 0 and ${t.excessPaise} = ${t.billedPaise} - ${t.contractPaise} and ${t.gstPaise} >= 0 and ${t.baseQty} > 0 and ${t.freeBase} >= 0`),
  ],
);

/**
 * PARITY P4 — A DESTRUCTION WRITE-OFF (Bio-Medical Waste Management Rules 2016: expired and discarded
 * medicines, yellow category (d), go to the common treatment facility against a manifest).
 *
 *   requested ─approval granted, disposal details given → posted          requested ─approval rejected→ refused
 *
 *   - `write_off_no` from `EPISODE_SERIES.stock_write_off` (`MWO…`). One store per write-off.
 *   - The approval is the SAME route a count's variance takes: `materials_stock_adjustment`, decided
 *     by the medical superintendent, subject `stock_write_off`. Nothing posts before it is granted.
 *   - Posting writes one `adjust` ledger row out per line and needs the disposal agency, its
 *     manifest / challan number and the handover date.
 */
export const stockWriteOffs = pgTable(
  "stock_write_offs",
  {
    id: text("id").primaryKey(),
    writeOffNo: text("write_off_no").notNull(),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    reason: text("reason").notNull(),
    status: text("status").notNull(),
    totalValuePaise: bigint("total_value_paise", { mode: "number" }).notNull().default(0),
    approvalId: text("approval_id").notNull(),
    disposalAgency: text("disposal_agency"),
    manifestNo: text("manifest_no"),
    disposalDate: date("disposal_date", { mode: "string" }),
    note: text("note"),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    postedBy: text("posted_by"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    refusedAt: timestamp("refused_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("stock_write_offs_write_off_no_ux").on(t.writeOffNo),
    index("stock_write_offs_approval_idx").on(t.approvalId),
    index("stock_write_offs_status_idx").on(t.status),
    check("stock_write_offs_reason_ck", sql`${t.reason} in ('expiry', 'damage', 'recall', 'condemned')`),
    check("stock_write_offs_status_ck", sql`${t.status} in ('requested', 'posted', 'refused')`),
    check("stock_write_offs_value_ck", sql`${t.totalValuePaise} >= 0`),
    check("stock_write_offs_posted_ck", sql`(${t.status} = 'posted') = (${t.postedAt} is not null) and (${t.postedAt} is null) = (${t.postedBy} is null) and (${t.status} <> 'posted' or (${t.disposalAgency} is not null and ${t.manifestNo} is not null and ${t.disposalDate} is not null))`),
    check("stock_write_offs_refused_ck", sql`(${t.status} = 'refused') = (${t.refusedAt} is not null)`),
  ],
);

/** One batch on a write-off: the quantity destroyed, its value at landed cost, and the `adjust` row. */
export const stockWriteOffLines = pgTable(
  "stock_write_off_lines",
  {
    id: text("id").primaryKey(),
    writeOffId: text("write_off_id").notNull().references(() => stockWriteOffs.id),
    itemId: text("item_id").notNull().references(() => items.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    qtyBase: integer("qty_base").notNull(),
    valuePaise: bigint("value_paise", { mode: "number" }).notNull(),
    ledgerEntryId: text("ledger_entry_id"),
  },
  (t) => [
    uniqueIndex("stock_write_off_lines_batch_ux").on(t.writeOffId, t.batchId),
    index("stock_write_off_lines_batch_idx").on(t.batchId),
    check("stock_write_off_lines_qty_ck", sql`${t.qtyBase} > 0 and ${t.valuePaise} >= 0`),
  ],
);

// ═══════════════════ THE CONTROLLED-DRUG CABINET (PHARMACY P6) ═══════════════════
//
// Brief `docs/superpowers/plans/2026-09-26-pharmacy-p6-ndps-schedule-x-law.md`. NDPS narcotic and
// psychotropic drugs and Schedule X drugs live in a CONTROLLED store (a `store` resource whose
// attributes say `controlled: true` — the cabinet, `PHARM-NDPS`), and every movement into or out of it
// is made by two people (`stock_ledger.witness_id`). This register is written by `postMovements`
// itself, in the same transaction as the ledger row, so it cannot drift from the stock it records.

/**
 * PHARMACY P6 — THE REGISTER OF THE CABINET: one row per ledger movement at a controlled store, with
 * the particulars the statutory registers ask for COPIED at write time (the drug as named, the batch,
 * who it came from or went to, the prescriber and the patient, both keys), and the batch's balance in
 * the cabinet after the movement, read under the ledger's lock. The NDPS register (NDPS Rules r.52H /
 * Form 3H) is the rows whose `ndps_class` is set; the Schedule X register (D&C Rules r.65(9)(d)) is the
 * rows whose `schedule_flag` is `X`; a drug that is both is in both prints.
 *
 * ═══ APPEND-ONLY IN THE DATABASE ═══
 *
 * The migration carries a trigger that refuses UPDATE and DELETE outright (the `pharmacy_reg_h1` shape,
 * migration 0056): a wrong entry is corrected by a further movement and its row, never by an edit.
 */
export const controlledStockRegister = pgTable(
  "controlled_stock_register",
  {
    seq: bigserial("seq", { mode: "number" }).notNull(),
    id: text("id").primaryKey(),
    ledgerEntryId: text("ledger_entry_id").notNull().references(() => stockLedger.id),
    storeResourceId: text("store_resource_id").notNull().references(() => resources.id),
    itemId: text("item_id").notNull().references(() => items.id),
    batchId: text("batch_id").notNull().references(() => stockBatches.id),
    medicineId: text("medicine_id").references(() => formularyMedicines.id),
    /** As the item master names it at the movement. */
    drugName: text("drug_name").notNull(),
    batchNo: text("batch_no").notNull(),
    expiryDate: date("expiry_date", { mode: "string" }),
    /** The NDPS class and the D&C schedule of the medicine AT THE MOVEMENT — which register(s) the row belongs to. */
    ndpsClass: text("ndps_class"),
    scheduleFlag: text("schedule_flag"),
    /** The ledger's reason (`grn`, `receive`, `issue`, `consume`, `return`, `adjust`) and its direction. */
    movement: text("movement").notNull(),
    direction: text("direction").notNull(),
    qtyBase: integer("qty_base").notNull(),
    unit: text("unit").notNull(),
    /** The batch's quantity in this store after the movement (the running balance), under the ledger's lock. */
    balanceAfter: integer("balance_after").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    holderId: text("holder_id").notNull(),
    holderName: text("holder_name").notNull(),
    witnessId: text("witness_id").notNull(),
    witnessName: text("witness_name").notNull(),
    /** The holder's state pharmacy council number when a pharmacist held the key (r.65(21): "signature of the pharmacist"). */
    holderRegNo: text("holder_reg_no"),
    /**
     * Anyone else the act needed present: `[{ userId, name, role }]`. Destruction's officer nominated by the
     * Controller of Drugs (NDPS Rules r.52V(1)) is not a user of this system, so `userId` is null for them.
     */
    extraWitnesses: jsonb("extra_witnesses").$type<{ userId: string | null; name: string; role: string }[]>().notNull().default(sql`'[]'::jsonb`),
    /** Who it came from or went to: the supplier, the patient, the other store, the disposal agency. */
    counterparty: text("counterparty"),
    counterpartyAddress: text("counterparty_address"),
    /** The supplier's drug licence number (r.65(21): "name, address and licence number of the supplier"). */
    counterpartyLicence: text("counterparty_licence"),
    /** The supplier's invoice / challan, the bill, the return note, the destruction manifest — and its date. */
    documentRef: text("document_ref"),
    documentDate: date("document_date", { mode: "string" }),
    /** The prescription's reference (its number and version) on an issue to a patient. */
    rxRef: text("rx_ref"),
    patientId: text("patient_id"),
    prescriberName: text("prescriber_name"),
    prescriberRegNo: text("prescriber_reg_no"),
    /** The prescription kept by the pharmacy (a `patient_documents` row) — Schedule X's retained copy. */
    retainedDocumentId: text("retained_document_id"),
    /** The person the drug was handed to (the patient or an attendant, with the relation) and the identity they showed. */
    collectedBy: text("collected_by"),
    collectedIdProof: text("collected_id_proof"),
    note: text("note"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("controlled_stock_register_ledger_ux").on(t.ledgerEntryId),
    index("controlled_stock_register_store_idx").on(t.storeResourceId, t.occurredAt),
    index("controlled_stock_register_batch_idx").on(t.batchId, t.seq),
    check("controlled_stock_register_qty_ck", sql`${t.qtyBase} > 0 and ${t.balanceAfter} >= 0`),
    check("controlled_stock_register_direction_ck", sql`${t.direction} in ('in', 'out')`),
    check("controlled_stock_register_movement_ck", sql`${t.movement} in ('grn', 'issue', 'receive', 'consume', 'return', 'adjust')`),
    check("controlled_stock_register_two_keys_ck", sql`${t.witnessId} <> ${t.holderId}`),
    check("controlled_stock_register_ndps_ck", sql`${t.ndpsClass} is null or ${t.ndpsClass} in ('narcotic', 'psychotropic')`),
  ],
);

// ═══════════════════════════ ITEM MERGE (PHARMACY P6, HYGIENE) ═══════════════════════════

/**
 * PHARMACY P6 — MERGE A DUPLICATE ITEM: one row per governed act "merge item B into item A".
 * Module logic `modules/materials/item-merge.ts`; the plan doc's "Item merge as built".
 *
 *   requested (the materials head, with the reason) ─ approval `materials_stock_adjustment` (the medical
 *   superintendent; never the requester) ─granted→ merged (one transaction, by a holder of
 *   `materials.items.merge`)                        ─rejected→ refused, nothing moved
 *
 * HISTORY IS NOT REWRITTEN. B's ledger rows, batches, GRN / bill / return lines, dispense lines and
 * registers keep pointing at B; `items.merged_into_item_id` says where B went and every aggregating read
 * resolves it. What MOVES is live, mutable state: stock on hand (an `adjust` pair per batch per store,
 * `ref_type = 'item_merge'`, into a batch of A with the same number, expiry, MRP and cost), open order
 * lines, levels, shelf locations, open short-book rows, barcodes, pack units, the sale registration.
 * `moved` records what the act moved, as it moved it — the merge's own record, never recomputed.
 *
 * One live act per merged item (a partial unique index): the same B cannot be requested twice, and a
 * merged B is never requested again.
 */
export const itemMerges = pgTable(
  "item_merges",
  {
    id: text("id").primaryKey(), // ULID via newId()
    /** A — the item that stays and takes B's live state. */
    survivorItemId: text("survivor_item_id").notNull().references(() => items.id),
    /** B — the duplicate that is retired. */
    mergedItemId: text("merged_item_id").notNull().references(() => items.id),
    reason: text("reason").notNull(),
    /** `agent` when raised from the agent's "possible duplicates" list, `manual` otherwise. */
    source: text("source").notNull().default("manual"),
    status: text("status").notNull().default("requested"),
    approvalId: text("approval_id").notNull(), // plain text — the `vendor_bank_changes` precedent
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    mergedBy: text("merged_by"),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    refusedAt: timestamp("refused_at", { withTimezone: true }),
    moved: jsonb("moved").$type<Record<string, unknown>>(),
  },
  (t) => [
    uniqueIndex("item_merges_live_ux").on(t.mergedItemId).where(sql`${t.status} in ('requested', 'merged')`),
    index("item_merges_survivor_idx").on(t.survivorItemId),
    index("item_merges_status_idx").on(t.status, t.requestedAt),
    index("item_merges_approval_idx").on(t.approvalId),
    check("item_merges_distinct_ck", sql`${t.survivorItemId} <> ${t.mergedItemId}`),
    check("item_merges_status_ck", sql`${t.status} in ('requested', 'merged', 'refused')`),
    check("item_merges_source_ck", sql`${t.source} in ('agent', 'manual')`),
    check("item_merges_reason_ck", sql`length(btrim(${t.reason})) between 3 and 500`),
    check("item_merges_merged_ck", sql`(${t.status} = 'merged') = (${t.mergedAt} is not null) and (${t.mergedAt} is null) = (${t.mergedBy} is null) and (${t.status} <> 'merged' or ${t.moved} is not null)`),
    check("item_merges_refused_ck", sql`(${t.status} = 'refused') = (${t.refusedAt} is not null)`),
  ],
);

/**
 * OWNER RULING 2026-09-30 (two-person GRN) — the stores' own settings. ONE ROW (`id = 'main'`, the
 * `pharmacy_tally_config` shape), and its ABSENCE is the default: no row means every setting is off.
 *
 * `grn_qc_needs_second_person` — when true, the person who CAPTURED a goods receipt may not run its
 * gate QC or post it (`grn.ts` `assertSecondPersonForGrn`). The owner ruled it a setting, OFF until he
 * turns it on: "currently admin login can do both". Changed only by a holder of
 * `materials.stores.manage`, and every change is the `store_settings.changed` event.
 */
export const materialsSettings = pgTable(
  "materials_settings",
  {
    id: text("id").primaryKey(),
    grnQcNeedsSecondPerson: boolean("grn_qc_needs_second_person").notNull().default(false),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [check("materials_settings_one_row_ck", sql`${t.id} = 'main'`)],
);
