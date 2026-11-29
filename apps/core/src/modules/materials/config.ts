/**
 * PLAN 14 T2 — the materials module's CONFIGURATION CONSTANTS.
 *
 * ═══ WHY THESE ARE NAMED EXPORTS AND NOT LITERALS IN LOGIC (§ 4A, and ledger §2.54) ═══
 *
 * Four of the values below are OWNER RULINGS taken on 2026-08-27 (O-2, O-6, O-8, O-11), and the
 * §4A paragraph that records them says in as many words: *"Values are configuration constants in
 * `materials/config.ts` with those defaults, not literals in logic — the CA/counsel sessions
 * (R-097, R-102) may move them without a code change."* A number typed into a rule is a number
 * that has to be found by grep when counsel changes it, and found in every place it was typed.
 *
 * ═══ ONE CONSTANT, ONE OWNER — EACH EXPORT IS READ BY EXACTLY ONE LOGIC FILE ═══
 *
 * That is 16a's DD5 and §2.54's remedy applied at declaration time rather than after the drift.
 * The owner of each is named beside it. If a second file needs one of these, the right move is for
 * the FIRST file to expose a function, not for the second to read the constant — otherwise the two
 * callers will eventually disagree about the units.
 */

/**
 * **O-2 RULED 2026-08-27** — the near-expiry bound, DD8 rule 5, read by `qc.ts` and by nothing else.
 *
 * The rule is `min(NEAR_EXPIRY_MIN_MONTHS, NEAR_EXPIRY_MIN_FRACTION × shelf_life_days)`, and the
 * `min` is the whole of it: a three-year antibiotic and a 180-day reagent cannot share one bound.
 * Six months of residual life on a 3-year drug is 16% of its life and rightly refused; six months
 * on a 180-day reagent is longer than the reagent has ever lived, and a flat six-month rule would
 * reject every single delivery of it (A13). The fast-mover exception the brainstorm asked about IS
 * the approval — `materials_near_expiry_acceptance` — rather than a second constant.
 *
 * `NEAR_EXPIRY_MIN_MONTHS` is expressed in DAYS at the point of use, and 6 months is taken as 183
 * days there rather than here, because "six months" is the RULING and 183 is an implementation of
 * it that `qc.ts` documents.
 */
export const NEAR_EXPIRY_MIN_MONTHS = 6;
/** The other half of O-2. 0.75 of the item's own `shelf_life_days`. Read by `qc.ts`. */
export const NEAR_EXPIRY_MIN_FRACTION = 0.75;

/**
 * **O-6 RULED 2026-08-27** — a vendor whose bank account has just changed cannot be paid for seven
 * days. Read by `vendors.ts` (`applyBankChange`), which stamps both `vendor_bank_changes.cooling_off_until`
 * and `vendors.first_payment_allowed_at` from the GRANT instant.
 *
 * **Nothing in this phase pays anyone, so nothing here can ENFORCE it** (DD10). 14c's payment run
 * refuses a payee whose `first_payment_allowed_at` is in the future. The column exists now so that
 * 14c READS the date rather than re-deriving it from the change row — two derivations of one date
 * is §2.54 pointed at money.
 */
export const BANK_CHANGE_COOLING_OFF_DAYS = 7;

/**
 * **O-11 RULED 2026-08-27** — blacklist for three years, and `reinstateVendor` before
 * `blacklist_until` is REFUSED (`blacklist_active`, A5). Read by `vendors.ts`.
 */
export const BLACKLIST_YEARS = 3;

/**
 * **O-11's four trigger codes**, and `blacklistVendor` takes its reason FROM THIS LIST rather than
 * as free text. Read by `vendors.ts`.
 *
 * Free text was the alternative and it is the wrong one: a blacklist is a three-year commercial
 * sanction with a legal tail, 14b's vendor scorecard needs to count them by kind, and "poor
 * quality" written forty different ways counts as forty different things. A reason outside this
 * list is a NEW SANCTION CLASS and belongs to whoever rules on it, not to the storekeeper typing
 * the row.
 */
export const BLACKLIST_REASONS = [
  /** Supplied goods that failed QC materially or repeatedly — the doc 09 §3 trigger. */
  "quality_failure",
  /** Spurious, falsified, or licence-less stock. The one with a criminal tail. */
  "regulatory_breach",
  /** An inducement offered to a buyer, a prescriber, or a storekeeper. */
  "integrity_breach",
  /** Persistent non-supply against accepted orders — the commercial trigger. */
  "chronic_non_supply",
] as const;

export type BlacklistReason = (typeof BLACKLIST_REASONS)[number];

/**
 * DD14 — the day-thresholds `sweepBatchExpiry` announces at, ONCE PER BATCH PER THRESHOLD.
 * Read by `expiry.ts` (T8) and by nothing else.
 *
 * DESCENDING is load-bearing: the sweep takes the FIRST threshold a batch has crossed and not yet
 * been notified for, so a batch that first appears with 40 days left announces 60 and 30 in that
 * order rather than announcing 90 for something already inside a month.
 */
export const EXPIRY_THRESHOLD_DAYS = [90, 60, 30] as const;

/**
 * §31(7) of the CGST Act: consignment stock not returned or paid for within 180 days of the challan
 * is a DEEMED SUPPLY on the challan date. Read by `grn.ts`, which computes
 * `deemed_supply_deadline = challan_date + DEEMED_SUPPLY_DAYS` AT INSERT and never recomputes it.
 *
 * That "never recomputes" is why this constant is safe to make configurable: moving it changes what
 * FUTURE lots get, and cannot move a deadline a tax position already depends on.
 */
export const DEEMED_SUPPLY_DAYS = 180;

/**
 * DD3 / DD8 rule 3 — the item classes for which a BATCH NUMBER AND AN EXPIRY DATE are mandatory at
 * the gate. Read by `qc.ts` and by nothing else, and stated ONCE (the plan says "that list is ONE
 * constant in `items.ts` read by the GRN gate — never restated").
 *
 * **THE PLAN NAMES TWO ADDRESSES FOR THIS ONE CONSTANT AND THEY DISAGREE — finding F3.** DD3 says
 * *"that list is ONE constant in `items.ts` read by the GRN gate"*; T2's own Produces list puts
 * `BATCH_MANDATORY_CLASSES` in THIS file, among the constants "each a named export read by exactly
 * one logic file". T2's list wins, because it is the operative instruction for the task that
 * creates the file — and because it is also the better address: `items.ts` is created by T3 and
 * `qc.ts` by T6, so a constant here is readable by both without either task editing the other's
 * file, while a constant in `items.ts` would make T6 depend on T3's module surface for a policy
 * that is not about items at all. The plan's INTENT — one constant, one owner, never restated — is
 * what both sentences agree on and what is preserved.
 *
 * NOT a database CHECK, unlike `ITEM_CLASS_VALUES`: this is a POLICY that a licensing change may
 * move, and that is a different kind of thing from the closed SET of classes, which a migration
 * must move. `materials.ts`'s header says the same in the other direction.
 */
export const BATCH_MANDATORY_CLASSES = ["drug", "consumable_dated", "reagent", "implant"] as const;

/**
 * DD8 rule 6 — the classes for which an MRP must be present on the GRN line. Read by `qc.ts`.
 *
 * A drug's MRP is a statutory printed price and an implant's is what the patient will be charged;
 * a box of gloves has a cost and no consumer price at all. Requiring MRP on everything would make
 * the storekeeper invent one, which is worse than not having it.
 */
export const MRP_MANDATORY_CLASSES = ["drug", "implant"] as const;

/**
 * DECIDED 2026-11-13 (not a ruling) — the classes whose expiry is a MONTH. An Indian drug label prints
 * MM/YYYY and means the month's last day (`@hmis/contracts` `drug-expiry.ts`), so `grn.ts` stores a
 * drug's expiry as month-end and treats two expiries in one month as the same batch. Reagents,
 * consumables and implants keep the exact day their label prints. Read by `grn.ts`.
 */
export const EXPIRY_IS_A_MONTH_CLASSES = ["drug"] as const;

/*
 * `MRP_MANDATORY_CLASSES` above and `TRANSIT_STORE_CODE` below are NOT in T2's enumerated Produces
 * list. They are here because DD8 rule 6 and DD9 each name a value that would otherwise be a
 * literal in `qc.ts` and `stores.ts` — precisely the shape this file exists to prevent — and
 * because T2 is the only task whose Files list carries `config.ts`, so a later task could not add
 * them without editing a file it does not own. Recorded as finding F4 rather than added silently.
 */

/**
 * DD9 — the CODE of the per-site transit store `ensureTransitStore` creates lazily, and the code
 * `listStores` excludes. Read by `stores.ts` and by nothing else: the exclusion is ONE predicate in
 * ONE reader (Plan 13 DD9's discipline), so every other caller sees the transit store exactly as
 * the real place it is.
 */
export const TRANSIT_STORE_CODE = "IN-TRANSIT";
/**
 * STORES S2b (#1112, decisions 8, 10) — the quarantine store: damaged goods sent back on a ticket and defective
 * goods a department returns wait here for a supplier return (`createSupplierReturn`). A real place with real
 * balances, created on first use (`ensureQuarantineStore`), like the transit store.
 */
export const QUARANTINE_STORE_CODE = "QUARANTINE";
/**
 * STORES S2c (#1119, decision 1) — goods out of the hospital on a returnable gate pass (repair, calibration, refill,
 * loan): a real place with real balances, created on first use (`ensureOutOnPassStore`), like the transit store.
 * The guard's exit scan moves stock here; the entry scan moves it back to the source.
 */
export const OUT_ON_PASS_STORE_CODE = "OUT-ON-PASS";
/**
 * STORES S4b (#1114, edge case 10) — a condemned tagged unit (or a lost one) waits here, off every shelf and never
 * issued, until its write-off is posted: a real place with real balances, created on first use
 * (`ensureCondemnedStore`), like the transit store. Only the Stores condemnation intents move stock into or out of it.
 */
export const CONDEMNED_STORE_CODE = "CONDEMNED";

// ═══ PLAN 14c, FIRST SLICE — COUNTS (phase doc `docs/superpowers/plans/2026-09-17-phase-materials-counts.md`) ═══

/**
 * S10's custodian, read off the ledger: whoever moved stock at a store within this many days keeps
 * it, and does not count it. No custody master exists; the ledger already says whose hands the
 * stock passed through, and a month covers any rota.
 */
export const COUNT_CUSTODY_DAYS = 30;

/**
 * An EMPTY batch stays on a count sheet when it moved at the store within this many days. Stock
 * found where the books say none is (an unrecorded return, a mis-picked batch) is a finding with the
 * same weight as stock missing (doc 09 I3), and the sheet is where it can be written down.
 */
export const COUNT_EMPTY_LOOKBACK_DAYS = 90;

/**
 * Doc 16 H7: a line more than 10% out (in basis points of the expected quantity) or more than
 * ₹2,000 out at landed cost is counted again, blind. Exactly 10% is a variance, not a recount.
 */
export const COUNT_RECOUNT_FRACTION_BPS = 1000;
export const COUNT_RECOUNT_PAISE = 200_000;

// ═══ PHARMACY PARITY P2 — PURCHASE ORDERS (plan `docs/superpowers/plans/2026-09-24-pharmacy-healthray-parity.md`) ═══
//
// The owner has not ruled on procurement limits yet. Each value below is a DEFAULT — owner may
// change — recorded as such in the plan doc, and a configuration value here rather than a literal in
// `purchase-orders.ts`, the O-2/O-6 posture this file's header states.

/**
 * DEFAULT — owner may change. A purchase order whose total (GST included) is AT OR BELOW this many
 * paise is approved by `materials_head` (`materials_po_approval`); above it by the owner
 * (`materials_po_approval_owner`). ₹50,000. Read by `purchase-orders.ts`.
 */
export const PO_HEAD_APPROVAL_LIMIT_PAISE = 5_000_000;

/**
 * DEFAULT — owner may change. A GRN may receive up to this many basis points MORE than a purchase
 * order line ordered (200 = 2%); more is refused `po_over_receipt`. Free goods are counted
 * separately and never against it. Less than ordered leaves the line open (short supplied). Read by
 * `purchase-orders.ts`.
 */
export const PO_RECEIPT_TOLERANCE_BPS = 200;

/**
 * #1061 / ruling 0096 — THE PURCHASE PRICE CHECK. A paid supplier GRN line whose cost per base unit is MORE than
 * this above the item's last paid receipt (any supplier) or this supplier's contract rate is amber and is captured
 * only with a reason (`price-check.ts`). The owner's number; changing it is a new ruling.
 */
export const PRICE_CHECK_THRESHOLD_BPS = 200;
/** #1061 — a difference of this many paise per base unit or less is the floor of a per-unit cost, never a rise. */
export const PRICE_CHECK_ROUNDING_PAISE = 1;

/**
 * #1072, ruling 0103 Q2 — a supplier rate claim is drafted when a matched bill's pharmacy lines cost this much or more
 * (before GST) above the supplier's own contract; a line counts when it is more than `PRICE_CHECK_ROUNDING_PAISE` a
 * base unit above it. The owner's number; changing it is a new ruling.
 */
export const RATE_CLAIM_MIN_EXCESS_PAISE = 5_000;
/** #1072 — a claim sent this many days ago with no credit note joins the office's needs list. */
export const RATE_CLAIM_UNANSWERED_DAYS = 30;

// ═══ PHARMACY PARITY P3 — PAYING SUPPLIERS (plan `docs/superpowers/plans/2026-09-24-pharmacy-healthray-parity.md`) ═══
//
// The owner has not ruled on the match tolerance or the payment limits. Each value below is a
// DEFAULT — owner may change — recorded as such in the plan doc. `supplier-bills.ts` reads the
// match and terms values, `payments.ts` the payment ones; nothing else reads them.

/**
 * DEFAULT — owner may change. The three-way match: a bill line's taxable value may differ from what
 * the GRN received at the PO's rate by this many basis points (100 = 1%) OR by
 * `BILL_MATCH_TOLERANCE_MIN_PAISE`, whichever is LARGER; the bill's total against the expected total
 * likewise. Beyond it the bill is `held_for_match` until `materials.bills.accept_difference` accepts
 * the difference with a reason. Read by `supplier-bills.ts`.
 */
export const BILL_MATCH_TOLERANCE_BPS = 100;
/** DEFAULT — owner may change. The floor of the match tolerance: ₹10. Read by `supplier-bills.ts`. */
export const BILL_MATCH_TOLERANCE_MIN_PAISE = 1_000;

/**
 * DEFAULT — owner may change. A vendor with no `payment_terms_days` is due this many days after the
 * bill date. Read by `supplier-bills.ts`.
 */
export const DEFAULT_SUPPLIER_TERMS_DAYS = 30;

/**
 * LAW — MSMED Act 2006 s.15: a buyer pays a micro or small supplier by the agreed day, and never
 * later than 45 days from the day of acceptance of the goods. A vendor with `msme_class` set is due
 * `min(payment_terms_days, 45)` days after acceptance (the earliest linked GRN's posting day, IST).
 * DEFAULT — owner may change: the clock is applied to every `msme_class` (medium included), which
 * pays a medium enterprise earlier than the Act requires and never later. Read by `supplier-bills.ts`.
 */
export const MSME_MAX_PAYMENT_DAYS = 45;

/**
 * LAW — Income-tax Act s.40A(3): an expense paid otherwise than by an account-payee cheque, draft or
 * bank transfer is disallowed when the payments to one person in one day exceed ₹10,000. A cash
 * payment that would take the day's cash to one vendor past this is REFUSED. Read by `payments.ts`.
 */
export const CASH_PAYMENT_DAILY_LIMIT_PAISE = 1_000_000;

/**
 * DEFAULT — owner may change. The agent's payment-run draft proposes every accepted bill due within
 * this many days from today, overdue first — MSME before others, then the oldest due date. Read by
 * `payments.ts`.
 */
export const PAYMENT_RUN_HORIZON_DAYS = 7;

// ═══ PHARMACY PARITY P4 — RETURNS TO THE SUPPLIER, AND DESTRUCTION (plan `docs/superpowers/plans/2026-09-24-pharmacy-healthray-parity.md`) ═══
//
// The owner has not ruled on the return window or on write-off authority. Each value below is a
// DEFAULT — owner may change — recorded as such in the plan doc. `supplier-returns.ts` reads them and
// nothing else does.

/**
 * DEFAULT — owner may change. A vendor takes an EXPIRED batch back for credit up to this many days
 * after its printed expiry (the rate contract's return window). `vendors.expiry_return_days`
 * overrides it per vendor. Past it the stock cannot go back and is destroyed under the BMW Rules
 * (a write-off). Read by `supplier-returns.ts`.
 */
export const EXPIRY_RETURN_WINDOW_DAYS = 90;

/**
 * DEFAULT — owner may change. A batch whose expiry falls within this many days is NEAR EXPIRY and
 * may be returned at any time before it expires (the vendor re-sells short-dated stock). Read by
 * `supplier-returns.ts`.
 */
export const NEAR_EXPIRY_RETURN_DAYS = 90;

/**
 * DECIDED (not a ruling): the vendor codes that are not suppliers — the hospital's own shelf at
 * go-live (`scripts/import-opening-stock.ts`) and the rehearsal stock (`scripts/load-trial-stock.ts`).
 * Their batches are shown as such on the expiry report and are never drafted onto a return: there is
 * nobody to send them back to. Read by `supplier-returns.ts`, and (2026-11-13) by `vendors.ts`
 * `supplierVendorsOnly`, which keeps them out of the last purchase, the rate contracts, the vendors to
 * buy from and the challans awaiting a bill.
 */
export const NON_SUPPLIER_VENDOR_CODES = ["OPENING-STOCK", "TRIAL-STOCK"] as const;

/**
 * #1047 — DECIDED by the spec ("opening stock is a source, not a vendor"): the GRN source of the opening count
 * (`pharmacy/opening-stock.ts`). Whichever supplier a row names, such a GRN is the hospital's own shelf counted at
 * go-live, so it stays out of the last purchase (and so the agent's PO drafts), the challans awaiting a bill,
 * manual supplier billing and the "purchases received" metric. Its stock is owned and sells like any other.
 */
export const OPENING_STOCK_SOURCE = "opening_stock";

/** DECIDED: the expiry report's presets, in days from today (plus "expired" and a custom range). */
export const EXPIRY_REPORT_PRESET_DAYS = [30, 60, 90] as const;
