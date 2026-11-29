/**
 * PLAN 16c — the pharmacy module's refusal vocabulary. Closed list, `LAB_ERROR_CODES`' shape:
 * a controller maps a code to a status, a screen renders it as a sentence, and a test names it.
 * Later tasks APPEND under their own heading; nothing is renamed.
 */
export const PHARMACY_ERROR_CODES = [
  "permission_denied",
  /** STAGE D1 — the ADR register: a report that does not say enough, one not on file, a later act on a closed one. */
  "invalid_adr",
  "unknown_adr",
  "adr_closed",
  /** STAGE D2 — the medication incident log: a report that contradicts itself, one not on file, a later act on a closed one. */
  "invalid_incident",
  "unknown_incident",
  "incident_closed",
  /**
   * STAGE D3 — the fridge log: a batch held by an open cold-chain excursion (or written off after one) may not
   * leave; a reading, fridge or close that does not make sense; a fridge or excursion not on file; a closed one.
   */
  "cold_chain_excursion_open",
  "invalid_cold_chain",
  "unknown_cold_unit",
  "unknown_excursion",
  "excursion_closed",
  /**
   * STAGE D5 — a restricted antimicrobial (every WHO AWaRe Reserve product, every carbapenem, and whatever the hospital
   * adds) leaves only with the antimicrobial steward's GRANTED approval bound to that dispense; nobody holds the steward
   * role yet; the only grant was given by the prescriber; a restricted antimicrobial asked for at the walk-in counter.
   */
  "antimicrobial_steward_approval_required",
  "antimicrobial_steward_not_appointed",
  "antimicrobial_self_approval",
  "restricted_antimicrobial_walk_in",
  /**
   * STAGE D4 — the emergency trays: a tray, template line, check or restock that does not make sense (a full check
   * that leaves a template item uncounted, a daily check without the seal seen, a restock of a check with nothing
   * short); a tray or check not on file; a check already restocked.
   */
  "invalid_tray",
  "unknown_tray",
  "unknown_tray_check",
  "tray_already_restocked",
  /** GAP A6 — a rack or strip label the books cannot stand behind: no rack, no batch of that item, no MRP, too many at once. */
  "invalid_label",
  // ── sale items and the price rule (T2) ──
  "unknown_item",
  "not_a_drug",
  "sale_item_exists",
  "unknown_sale_item",
  "sale_item_inactive",
  "price_unknown",
  "gst_slab_unknown",
  // ── queue, claim, verify (T3) ──
  "unknown_dispense",
  "unknown_line",
  "unknown_prescription",
  "prescription_superseded",
  "dispense_not_in_state",
  "line_not_open",
  "schedule_x_not_dispensed_here",
  "unresolved_medicine",
  "substitution_not_allowed",
  "consent_required",
  "allergy_block",
  "interaction_block",
  "qty_required",
  "store_missing",
  "not_found",
  // ── pick, bill, hand over (T4) ──
  "scheduled_needs_pharmacist",
  "identity_confirmation_required",
  "nothing_to_dispense",
  "batch_not_saleable",
  "short_stock",
  "fefo_override_unavailable",
  "identity_mismatch",
  // ── the close review (16c §8.5 pass 1): money before the drug, D8 ──
  "invoice_not_settled",
  // ── the close review, second contract sweep: expired stock ──
  "batch_expired",
  /**
   * ── FD-31, owner ruling 2026-09-12 ──
   *
   * *"The pharmacist will cross confirm the prescription slip (either the photo capture of
   * prescription or physical prescription slip) before generating the medicine bill."*
   *
   * 409 and not 403: the account is allowed to bill, the DISPENSE is not ready to be billed. It is
   * the same animal as `invoice_not_settled` two lines up — a state conflict the pharmacist clears
   * by doing the thing, not an authority they lack.
   */
  "slip_not_confirmed",
  "credit_not_available",
  /** OWNER 2026-10-02 — a standing item discount above 25% (the in-charge's limit), below zero, or not a whole number of basis points. */
  "standing_discount_refused",
  /**
   * THE SAME FACT AS `batch_expired`, A DIFFERENT REMEDY — which is why it is a different code.
   *
   * `batch_expired` is raised at the PICK, where the pharmacist NAMED a carton and can name
   * another; its string says "Choose another batch" and there that is true. This one is raised at
   * HAND OVER, on a line already picked, priced, billed and PAID. There is no batch to choose, the
   * money has moved, and the screen offers no such control. Reusing the code would hand the
   * pharmacist an impossible instruction at the one moment they are facing a patient.
   */
  "batch_expired_before_collection",
  // ── P2: the register of pharmacists (Pharmacy Act 1948 §42) ──
  /** The acting login has no current state council registration on file. */
  "pharmacist_not_registered",
  /** A registration is filed, and ended, by someone other than its holder. */
  "self_registration",
  "invalid_registration",
  "registration_expired",
  "registration_in_use",
  "registration_ended",
  "not_a_pharmacist_role",
  // ── P5: a paid dispense that cannot be collected ──
  /** An act whose record a reviewer will read, attempted without saying why. */
  "reason_required",
  // ── P6: sales returns (doc 16 O-7) ──
  "return_window_closed",
  "return_not_sealed",
  /** A cold-chain, frozen or narcotic item: its storage after it left the counter cannot be vouched for. */
  "return_not_accepted",
  "return_cut_strip",
  "return_short_expiry",
  "return_exceeds_dispensed",
  // ── P7 ──
  "invalid_day",
  // ── P9 ──
  "invalid_range",
  // ── P13 ──
  "scan_unknown",
  "scan_wrong_item",
  "scan_batch_unknown",
  "scan_batch_mismatch",
  // ── P19: walk-in retail sales ──
  /** No Form 20/21 licence is recorded for the retail store (Drugs and Cosmetics Act §18(c)). */
  "retail_licence_missing",
  /** The recorded licence does not cover today. */
  "retail_licence_lapsed",
  "invalid_retail_licence",
  "retail_store_missing",
  /** A Schedule H or H1 line with no outside prescription captured (r.65(9)). */
  "prescription_required",
  "invalid_prescription",
  "registration_not_permitted",
  "duplicate_suspected",
  "unknown_retail_sale",
  /**
   * The prescription photo could not be written (the kernel document store is not writable). The
   * sale is refused whole: a Schedule H sale without its prescription on file is not a sale.
   */
  "document_store_unavailable",
  // ── P20: paper dispenses entered after an outage ──
  /** Not a downtime kit's receipt sheet, or a serial the kit never reserved. */
  "sheet_invalid",
  "sheet_already_entered",
  /** The time on the sheet is in the future, or before the kit was printed. */
  "invalid_dispense_time",
  /** The time on the sheet fell while the hospital was not in downtime or degraded mode. */
  "not_in_downtime",
  "backfill_window_closed",
  /** A paper line must name the batch written on the sheet. */
  "batch_required",
  /** The person named as handing the medicine over is not pharmacy staff. */
  "unknown_pharmacist",
  // ── PD-5b: a line the pharmacist read, and the two books only a new moiety can trip ──
  /** The medicine chosen for a line nobody could place repeats a moiety already on the prescription. */
  "duplicate_block",
  /** A diagnosis the patient carries rules the medicine out and no prescriber ruled on it (a reading, or a code added after issue). */
  "drug_disease_block",
  // ── PD-D18: where the drug is ──
  /** A shelf label longer than the line can print (24 characters). */
  "invalid_shelf_location",
  // ── PD-9: the prescriber authorises what the check would refuse ──
  /** The check raises no such refusal on that line — there is nothing for the doctor to authorise. */
  "authorisation_not_needed",
  /** The request was already authorised or declined. */
  "authorisation_not_pending",
  "unknown_authorisation",
  // ── P1 (parity plan 2026-09-24): the short book ──
  /** A drug name under two characters, or a quantity that is not a positive whole number. */
  "invalid_short_book_entry",
  "unknown_short_book_entry",
  /** The entry was already resolved (ordered, received or dismissed). */
  "short_book_resolved",
  // ── #1067: the week's suggested levels ──
  /** Accept or Reject of a suggestion already decided, or of one a newer run replaced. */
  "level_suggestion_closed",
  // ── P1: the desk prints ──
  /** The paper asked for does not exist yet: no bill before the money, no label before the pick. */
  "nothing_to_print",
  // ── P5 (parity plan): the office's reports ──
  /** The GSTR-2B file is not the portal's JSON, nor a CSV with a GSTIN, invoice number, date and taxable value. */
  "gst_statement_unreadable",
  /** The Tally export before the accountant has confirmed the ledger names once. */
  "tally_ledgers_unconfirmed",
  /** A Tally ledger name left empty or longer than 100 characters. */
  "invalid_tally_ledgers",
  /** A voucher would not balance: a defect, and the whole file is refused. */
  "tally_unbalanced",
  // ── PHARMACY P6 — narcotic, psychotropic and Schedule X drugs under the law (`controlled.ts`) ──
  /** A narcotic drug (NDPS) line without a current RMI recognition (Form 3G) — the refusal names the licence. */
  "ndps_not_dispensed_here",
  /** A controlled-drug licence out of shape: a number, form, authority, holder or date missing, or recognition beyond three years. */
  "invalid_controlled_licence",
  /** The controlled-drug cabinet `PHARM-NDPS` does not exist (seed:pharmacy creates it). */
  "controlled_store_missing",
  /** A controlled medicine whose stock item is not kept in the narcotic cabinet (its storage class is not `narcotic`). */
  "controlled_item_not_in_cabinet",
  /** The person holding the cabinet lacks `pharmacy.ndps.custody`. */
  "custody_not_permitted",
  /** The witness's username and PIN did not match an active member of staff. */
  "witness_not_confirmed",
  /** Too many wrong PINs for that witness: wait, as at the shared-terminal switch. */
  "witness_throttled",
  /** The witness lacks `pharmacy.ndps.witness`. */
  "witness_not_permitted",
  /** The holder named as the witness: one person cannot be two keys. */
  "custody_same_person",
  /** A controlled line's prescription lacks what the law asks: the prescriber's registration number, the patient's address, a stated quantity. */
  "controlled_prescription_incomplete",
  /** More than the prescription states (dose × frequency × days). */
  "controlled_qty_exceeds_prescribed",
  /** The pharmacy's retained copy of the prescription is not on file (Schedule X's duplicate, D&C r.65(9)(a)). */
  "retained_prescription_required",
  /** Who took the controlled drug, and the identity they showed, is not recorded. */
  "collected_by_required",
  /** Schedule X: the pharmacist has not endorsed the prescription with the seller's name, address and date (r.65(11)(c)). */
  "endorsement_required",
  /** A narcotic line whose prescriber is not on the list of doctors trained under NDPS Rules r.2(ib). */
  "end_prescriber_not_trained",
  /** A trained-prescriber entry out of shape, a doctor already on the list, or not a doctor here. */
  "invalid_end_prescriber",
  /** No such current trained-prescriber entry. */
  "unknown_end_prescriber",
  /** A witnessed act at the cabinet out of shape: not the cabinet's, the Controller's nominee or approval missing. */
  "controlled_act_invalid",
  // ── PHARMACY P6 (hygiene) — item merge (`item-merge.ts`) ──
  /** A new use of an item merged into another (register it for sale, re-enable it, give it a shelf): the survivor is used instead. */
  "item_merged",
  // ── PHARMACY P6 (patient messages) ──
  /** Reminders were asked for a patient who stopped all messages: they resume messages first, in their own words. */
  "messages_stopped",
  /** The pharmacy's reminder phone, a DLT id or a WhatsApp template name is not in the shape the provider issues. */
  "invalid_message_setting",
  // ── GAP CLOSURE A1 (2026-09-28): the opening-stock sheet from a screen (`opening-stock.ts`) ──
  /** Not the template: a required column missing, an unknown column, no rows, or too many rows. */
  "opening_stock_unreadable",
  /** A row was refused (not on the shelf, expired, a bad MRP…): the sheet is received whole or not at all. */
  "opening_stock_refused",
  /**
   * #1047 — a supplier invoice typed in the stock-entry grid was refused: its header (supplier, invoice number and
   * date, store) or a row; `detail.reasons` / `detail.refusals` say which. Received whole or not at all.
   */
  "invoice_refused",
  /** #1047 — this supplier's invoice number is already on the books as a live GRN: the same invoice twice would double the stock. */
  "invoice_already_captured",
  // ── OWNER RULINGS 2026-09-30 (money): the sale-side discount (`discount.ts`) ──
  /** Above 10% (the in-charge) or above 25% / ₹25,000 (the owner): the bill waits for a GRANTED approval. */
  "discount_approval_required",
  /** The approval does not bind THIS bill and THIS discount: another dispense, another %, another amount, another tier. */
  "discount_not_bound",
  /** Spec #1023 — a free bill takes no tender, discount or credit. */
  "free_bill_takes_no_money",
  /** A walk-in discount that needs an approval names the customer first: an approval of money binds a patient. */
  "discount_needs_customer",
  /** 2026-09-30 — a Schedule X or NDPS line on a paper prescription at the desk: it needs the doctor's e-prescription. */
  "paper_rx_controlled",
  /* 2026-09-30 (owner) — `paper_rx_no_visit` is RETIRED: the desk now opens a no-fee pharmacy visit itself. */
  /**
   * 0093 / spec #1046 D7 — a Schedule H/H1 brand swap waits for the prescriber's agreement (a `substitution`
   * authorisation); a paper from a doctor who is not a user here cannot get one: give the brand written.
   */
  "substitution_needs_prescriber",
  /** Spec #1046 D6 — no balance is owed on this ticket: nothing was picked short, it is already open, or 30 days have passed. */
  "no_balance_owed",
  // ── spec #1070: a posted bill's non-money details corrected without cancelling it (`bill-correction.ts`) ──
  /** Money, lines, batches, tax, tender, discount, the patient, the invoice or the pharmacist: still a cancel or a return. */
  "correction_not_allowed",
  /** More than 30 days since the bill. */
  "correction_window_closed",
  /** The prescriber on a bill with a Schedule H/H1 line is corrected by the pharmacy in-charge, who did not sell it. */
  "correction_needs_incharge",
  /** The bill already reads what was asked, or has no such detail (no outside prescription, no attendant). */
  "nothing_to_correct",
  /** A value the bill cannot carry: a remark over 120 characters, a phone that is not ten digits, a date in the future. */
  "invalid_correction",
  // ── SPEC #1073: the UPI QR for the exact bill (`upi-qr.ts`) ──
  /** No UPI QR with that id. */
  "unknown_upi_qr",
  /** The QR was voided — the bill changed (a line, the discount, the credit, the cash part) or the mode was changed. */
  "upi_qr_void",
  /** The QR waited 15 minutes with no "Received": it lapsed, and its hold went back on the shelf. */
  "upi_qr_lapsed",
  // ── #1069 — catalogue hygiene: a new drug waits for a second look (`item-approval.ts`) ──
  /** A new item still waiting for approval is sold, dispensed or added to a ticket: it may be received, nothing more. */
  "item_pending_approval",
  /** The person who added a new item approves, corrects, rejects or replaces it: somebody else decides. */
  "item_approval_own_request",
  /** Approval asked while the GST slab, HSN, counter pack, MRP or schedule is not set; `detail.items` names what is missing. */
  "item_approval_incomplete",
  /** A new item with stock received is rejected or retired: approve it, or merge it on the merge sheet (`detail.mergeSheet`). */
  "item_has_stock",
  /** A decision on an item that is not waiting for approval (already decided, retired or merged). */
  "item_not_pending",
] as const;

export type PharmacyErrorCode = (typeof PHARMACY_ERROR_CODES)[number];

export class PharmacyError extends Error {
  constructor(
    readonly code: PharmacyErrorCode,
    message?: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message ?? `pharmacy refused: ${code}`);
    this.name = "PharmacyError";
  }
}

const STATUS: Record<PharmacyErrorCode, number> = {
  permission_denied: 403,
  unknown_item: 404,
  not_a_drug: 409,
  sale_item_exists: 409,
  unknown_sale_item: 404,
  sale_item_inactive: 409,
  price_unknown: 409,
  gst_slab_unknown: 409,
  unknown_dispense: 404,
  unknown_line: 404,
  unknown_prescription: 404,
  prescription_superseded: 409,
  dispense_not_in_state: 409,
  line_not_open: 409,
  schedule_x_not_dispensed_here: 409,
  unresolved_medicine: 409,
  substitution_not_allowed: 409,
  consent_required: 409,
  allergy_block: 409,
  invalid_adr: 400,
  unknown_adr: 404,
  adr_closed: 409,
  invalid_incident: 400,
  unknown_incident: 404,
  incident_closed: 409,
  cold_chain_excursion_open: 409,
  invalid_cold_chain: 400,
  unknown_cold_unit: 404,
  unknown_excursion: 404,
  excursion_closed: 409,
  antimicrobial_steward_approval_required: 409,
  antimicrobial_steward_not_appointed: 409,
  antimicrobial_self_approval: 409,
  restricted_antimicrobial_walk_in: 409,
  invalid_tray: 400,
  unknown_tray: 404,
  unknown_tray_check: 404,
  tray_already_restocked: 409,
  invalid_label: 400,
  interaction_block: 409,
  qty_required: 400,
  store_missing: 409,
  not_found: 404,
  scheduled_needs_pharmacist: 403,
  identity_confirmation_required: 409,
  nothing_to_dispense: 409,
  batch_not_saleable: 409,
  short_stock: 409,
  fefo_override_unavailable: 409,
  identity_mismatch: 409,
  invoice_not_settled: 409,
  batch_expired: 409,
  slip_not_confirmed: 409,
  credit_not_available: 409,
  standing_discount_refused: 400,
  batch_expired_before_collection: 409,
  pharmacist_not_registered: 403,
  self_registration: 403,
  invalid_registration: 400,
  registration_expired: 409,
  registration_in_use: 409,
  registration_ended: 409,
  not_a_pharmacist_role: 409,
  reason_required: 400,
  return_window_closed: 409,
  return_not_sealed: 409,
  return_not_accepted: 409,
  return_cut_strip: 409,
  return_short_expiry: 409,
  return_exceeds_dispensed: 409,
  invalid_day: 400,
  invalid_range: 400,
  scan_unknown: 409,
  scan_wrong_item: 409,
  scan_batch_unknown: 409,
  scan_batch_mismatch: 409,
  retail_licence_missing: 409,
  retail_licence_lapsed: 409,
  invalid_retail_licence: 400,
  retail_store_missing: 409,
  prescription_required: 409,
  invalid_prescription: 400,
  registration_not_permitted: 403,
  duplicate_suspected: 409,
  unknown_retail_sale: 404,
  document_store_unavailable: 503,
  sheet_invalid: 409,
  sheet_already_entered: 409,
  invalid_dispense_time: 400,
  not_in_downtime: 409,
  backfill_window_closed: 409,
  batch_required: 400,
  unknown_pharmacist: 409,
  duplicate_block: 409,
  drug_disease_block: 409,
  invalid_shelf_location: 400,
  authorisation_not_needed: 409,
  authorisation_not_pending: 409,
  unknown_authorisation: 404,
  invalid_short_book_entry: 400,
  unknown_short_book_entry: 404,
  short_book_resolved: 409,
  level_suggestion_closed: 409,
  nothing_to_print: 409,
  gst_statement_unreadable: 400,
  tally_ledgers_unconfirmed: 409,
  invalid_tally_ledgers: 400,
  tally_unbalanced: 500,
  ndps_not_dispensed_here: 409,
  invalid_controlled_licence: 400,
  controlled_store_missing: 409,
  controlled_item_not_in_cabinet: 409,
  custody_not_permitted: 403,
  witness_not_confirmed: 403,
  witness_throttled: 429,
  witness_not_permitted: 403,
  custody_same_person: 409,
  controlled_prescription_incomplete: 409,
  controlled_qty_exceeds_prescribed: 409,
  retained_prescription_required: 409,
  collected_by_required: 409,
  endorsement_required: 409,
  end_prescriber_not_trained: 409,
  invalid_end_prescriber: 400,
  unknown_end_prescriber: 404,
  controlled_act_invalid: 409,
  item_merged: 409,
  messages_stopped: 409,
  invalid_message_setting: 400,
  opening_stock_unreadable: 400,
  opening_stock_refused: 409,
  invoice_refused: 409,
  invoice_already_captured: 409,
  discount_approval_required: 409,
  discount_not_bound: 409,
  free_bill_takes_no_money: 409,
  discount_needs_customer: 409,
  paper_rx_controlled: 409,
  substitution_needs_prescriber: 409,
  no_balance_owed: 409,
  correction_not_allowed: 400,
  correction_window_closed: 409,
  correction_needs_incharge: 403,
  nothing_to_correct: 409,
  invalid_correction: 400,
  unknown_upi_qr: 404,
  upi_qr_void: 409,
  upi_qr_lapsed: 409,
  item_pending_approval: 409,
  item_approval_own_request: 409,
  item_approval_incomplete: 409,
  item_has_stock: 409,
  item_not_pending: 409,
};

export function pharmacyHttpStatus(code: PharmacyErrorCode): number {
  return STATUS[code];
}
