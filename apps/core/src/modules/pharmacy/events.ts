import { z } from "zod";
import { defineEvent } from "@hmis/contracts";

/**
 * PLAN 16c — the counter's events. Declared at T1 (the catalog is a module fact), EMITTED by T3
 * (queue/claim/verify) and T4 (pick/bill/hand over). Doc 16 §3.1 named them; the names here are
 * the ones that shipped. Stock and money events are NOT here: `material.consumed` is the ledger's
 * (materials) and the invoice is billing's — a dispense POINTS at both by id.
 */
const MODULE = "pharmacy";
const id = z.string().min(1);

/** D11 — a row entered the counter's queue: from the `prescription.issued` consumer, or from a first scan. */
export const dispenseQueued = defineEvent("dispense.queued", MODULE, z.object({
  dispenseId: id, prescriptionId: id, prescriptionVersion: z.number().int().positive(),
  patientId: id, encounterId: id, source: z.enum(["prescription_issued", "scan", "paper", "balance"]),
  /** Spec #1046 D6 — a balance ticket names the dispense whose owed quantities it gives. Additive. */
  balanceOf: id.nullable().default(null),
}));

/**
 * 2026-09-30 — a PAPER prescription entered at the desk by the pharmacist (`paper-rx.ts`). The audit
 * record of the door: who typed it, the prescriber as written, the date on the paper, the photo on
 * the patient's record (null when no line needed one), and what was asked for.
 */
export const paperRxEntered = defineEvent("paper_rx.entered", MODULE, z.object({
  dispenseId: id, prescriptionId: id, patientId: id, encounterId: id, source: z.literal("paper"),
  // 2026-09-30 (owner) — an OUTSIDE doctor's paper: `doctorId` null, `outside` true, the address as written.
  enteredBy: id, doctorId: id.nullable(), outside: z.boolean().default(false),
  prescriberName: z.string().min(1), prescriberRegNo: z.string().nullable(), prescriberAddress: z.string().nullable().default(null),
  rxDate: z.string(), documentId: id.nullable(),
  lines: z.array(z.object({
    lineIdx: z.number().int().nonnegative(), itemId: id, medicineId: id, qtyBase: z.number().int().positive(), scheduleFlag: z.string().nullable(),
  })).min(1),
}));

/**
 * 2026-09-30 (owner) — the desk opened a NO-FEE pharmacy visit (`openPharmacyVisitInTx`) because the patient
 * had no free hospital visit on the paper's date. Appended in the same transaction as the visit.
 */
export const paperRxVisitOpened = defineEvent("paper_rx.visit_opened", MODULE, z.object({
  encounterId: id, visitNo: z.string().min(1), patientId: id, rxDate: z.string(), openedBy: id,
}));

/** The counter took the Rx: through which door, and how many lines it carries. The order comes at verify. */
export const dispenseClaimed = defineEvent("dispense.claimed", MODULE, z.object({
  dispenseId: id, patientId: id, encounterId: id, prescriptionId: id,
  lineCount: z.number().int().positive(), door: z.enum(["rx_qr", "patient_qr", "token", "uhid"]),
}));

/**
 * D1 as executed + D9 — every line is settled, the re-check ran on the RESOLVED medicines, and
 * the `medication` order is placed: `dispenseNo` is its `P` number. Counts are KPI numerators.
 */
export const dispenseVerified = defineEvent("dispense.verified", MODULE, z.object({
  dispenseId: id, dispenseNo: id, orderId: id, patientId: id, encounterId: id,
  lineCount: z.number().int().positive(), declinedCount: z.number().int().nonnegative(), scheduled: z.boolean(),
  allergyHits: z.number().int().nonnegative(), interactionHits: z.number().int().nonnegative(),
  substitutions: z.number().int().nonnegative(),
  /** P2 — the verifying pharmacist's state council registration number. Null on payloads written before P2. */
  pharmacistRegNo: z.string().min(1).nullable().default(null),
  /**
   * PHARMACY P3 — the lines whose checks could see only part of the medicine (a component nobody
   * had reviewed), as they stood at the verify. Without it, `allergyHits: 0` read as "checked and
   * clean". Defaults to empty so earlier payloads still parse.
   */
  partlyCheckedLineIdxs: z.array(z.number().int().nonnegative()).default([]),
}));

export const dispenseLineDeclined = defineEvent("dispense.line_declined", MODULE, z.object({
  dispenseId: id, lineIdx: z.number().int().nonnegative(), patientId: id, reason: z.string().min(1),
  /** Spec #1064 — the desk's short reason list; absent for a decline sent as words only. */
  reasonCode: z.enum(["not_in_stock", "patient_declined", "cost", "other"]).optional(),
}));

/** D6 — a generic substitution with the patient's consent; the doctor is NOTIFIED, not asked. */
export const substitutionRecorded = defineEvent("substitution.recorded", MODULE, z.object({
  dispenseId: id, lineIdx: z.number().int().nonnegative(), patientId: id, doctorId: id,
  orderedMedicineId: id, dispensedMedicineId: id, consentBy: id,
}));

/**
 * Spec #1055, ruling 0094 — a medicine ADDED to the ticket by hand at the counter: not prescribed, or written on the
 * doctor's paper only. `addedByName` is said on the ticket and the bill ("added at the counter by <name>"); a paper
 * line carries its slip's photo and the prescriber as written. `reserved` — added to a ticket already collected, its
 * stock was held at once (FEFO). Added while claimed, the check gives it an order item; added after the check it has
 * none (the kernel's order takes no item once placed).
 */
export const lineAdded = defineEvent("dispense.line_added", MODULE, z.object({
  dispenseId: id, lineIdx: z.number().int().nonnegative(), patientId: id, reason: z.enum(["not_prescribed", "paper"]),
  medicineId: id, itemId: id, qtyBase: z.number().int().positive(), scheduleFlag: z.string().nullable(),
  addedBy: id, addedByName: z.string().min(1), dispenseStatus: z.enum(["claimed", "verified", "picked"]),
  documentId: id.nullable(), prescriberName: z.string().nullable(), prescriberRegNo: z.string().nullable(),
  reserved: z.boolean(),
}));

/**
 * PD-5b — a line the catalogue could not place, read as a medicine by the pharmacist at the check.
 * Not a substitution: nothing the doctor named was replaced, so there is no consent to name. The
 * resolver is named because a person, not the catalogue, decided what the doctor's words meant.
 */
export const lineResolved = defineEvent("dispense.line_resolved", MODULE, z.object({
  dispenseId: id, lineIdx: z.number().int().nonnegative(), patientId: id, doctorId: id,
  dispensedMedicineId: id, resolvedBy: id,
}));

/**
 * 2026-09-23 — a line the doctor named no brand on (free words, or a formulary generic) was filled with
 * the stocked brand of exactly its composition (`auto-match.ts`). The actor is the rule; `onClaimOf` is
 * the pharmacist whose claim (or re-opening) ran it. `candidates` is how many shelf medicines matched.
 */
export const lineMatched = defineEvent("dispense.line_matched", MODULE, z.object({
  dispenseId: id, lineIdx: z.number().int().nonnegative(), patientId: id, orderedMedicineId: id.nullable(),
  dispensedMedicineId: id, itemId: id, rule: z.literal("salt"), candidates: z.number().int().positive(), onClaimOf: id,
}));

/**
 * PD-D18 — where an item sits in a counter's store was set, replaced or (`location: null`) cleared.
 * Master data a pharmacist walks by, so a change to it is on the record with who made it.
 */
export const shelfLocationSet = defineEvent("shelf.location_set", MODULE, z.object({
  storeResourceId: id, itemId: id, location: z.string().min(1).nullable(),
}));

/**
 * PD-9 (owner ruling 2026-09-19) — the counter asked the PRESCRIBER to authorise one refusal on one
 * line, and the prescriber decided. Ids and the book only: the substance and the reasons live on the
 * row, which the ticket and the doctor read under their own gates.
 */
export const authorisationRequested = defineEvent("authorisation.requested", MODULE, z.object({
  authorisationId: id, dispenseId: id, lineIdx: z.number().int().nonnegative(), patientId: id,
  book: z.enum(["allergy", "interaction", "duplicate", "drug_disease", "substitution"]), prescriberUserId: id, requestedBy: id,
}));
export const authorisationDecided = defineEvent("authorisation.decided", MODULE, z.object({
  authorisationId: id, dispenseId: id, lineIdx: z.number().int().nonnegative(), patientId: id,
  status: z.enum(["authorised", "declined"]), decidedBy: id,
}));

/** D2 — every line holds a reservation on the ledger; a FEFO override is named, never silent. */
export const dispensePicked = defineEvent("dispense.picked", MODULE, z.object({
  dispenseId: id, patientId: id,
  lines: z.array(z.object({
    lineIdx: z.number().int().nonnegative(), batchId: id, qtyBase: z.number().int().positive(), fefoOverride: z.boolean(),
    /** P13 — the pack was scanned and matched the line's item. Absent on older events. */
    scanned: z.boolean().default(false),
    /** DESK FIXES 2026-09-30 — a further batch of the prescription line at this index (the pick split it). Absent on older events. */
    splitFrom: z.number().int().nonnegative().nullable().default(null),
  })).min(1),
}));

export const dispenseBilled = defineEvent("dispense.billed", MODULE, z.object({
  dispenseId: id, patientId: id, encounterId: id, invoiceId: id, netPaise: z.number().int().nonnegative(),
}));

/** The drug left the counter: the ledger rows exist, the H1 register rows exist, the order items are `completed`. */
export const dispenseHandedOver = defineEvent("dispense.handed_over", MODULE, z.object({
  dispenseId: id, dispenseNo: id, patientId: id, encounterId: id, handedOverBy: id,
  ledgerEntryIds: z.array(id).min(1), h1RegisterRows: z.number().int().nonnegative(), identityConfirmedVia: z.enum(["token", "phone_last4", "collected_by"]).nullable(),
  /** Spec #1046 D1 — who collected it, when that was the identity way: the patient, or an attendant named with a relation. Additive. */
  collectedBy: z.object({ who: z.enum(["self", "attendant"]), name: z.string().min(1).nullable(), relation: z.string().min(1).nullable() }).nullable().default(null),
  /**
   * P2 — the handing-over pharmacist's registration number, when they have one. A dispense with no
   * scheduled line may be handed over by the aide, who has none, so it is nullable by design.
   */
  pharmacistRegNo: z.string().min(1).nullable().default(null),
  /**
   * PHARMACY P6 — the controlled lines' register rows (the cabinet's, `controlled_stock_register`) and the
   * witness who held the second key. Additive: earlier payloads parse as none and null.
   */
  controlledRegisterRows: z.number().int().nonnegative().default(0),
  witnessId: id.nullable().default(null),
}));

export const dispenseCancelled = defineEvent("dispense.cancelled", MODULE, z.object({
  dispenseId: id, patientId: id, fromStatus: z.string().min(1), reason: z.string().min(1), reservationsReleased: z.number().int().nonnegative(),
  /**
   * P5 — a BILLED dispense is cancelled with the refund credit note it raised and the refund approval
   * it filed. Null for a dispense cancelled before the bill, and on payloads written before P5.
   */
  creditNoteId: id.nullable().default(null),
  refundApprovalId: id.nullable().default(null),
}));

/** P2 — a state council registration was filed for a pharmacist (a renewal names the row it ended). */
export const pharmacistRegistered = defineEvent("pharmacist.registered", MODULE, z.object({
  registrationId: id, userId: id, council: z.string().min(1), registrationNo: z.string().min(1),
  validUntil: z.string().nullable(), supersededId: id.nullable(),
}));

/** P2 — a registration stopped being current, with the reason. */
export const pharmacistRegistrationEnded = defineEvent("pharmacist.registration_ended", MODULE, z.object({
  registrationId: id, userId: id, reason: z.string().min(1),
}));

/**
 * P6 — a sealed pack came back after the hand-over: restocked, credited, its refund requested. The
 * attestation that it was sealed and intact is the pharmacist's, and it is recorded here.
 */
export const dispenseLineReturned = defineEvent("dispense.line_returned", MODULE, z.object({
  dispenseId: id, patientId: id,
  lines: z.array(z.object({ lineIdx: z.number().int().nonnegative(), qtyBase: z.number().int().positive(), batchId: id, ledgerEntryId: id, looseQty: z.number().int().positive().optional(), looseTo: z.enum(["loose", "damage"]).optional() })).min(1),
  sealedIntact: z.literal(true), reason: z.string().min(1), reasonClass: z.enum(["mistake", "genuine"]),
  /** Null when the patient KEPT the amount as pharmacy credit (owner ruling 2026-10-02): nothing to approve. */
  creditNoteId: id, refundApprovalId: id.nullable(),
  creditKeptPaise: z.number().int().nonnegative().optional(),
}));

/**
 * P19 — a walk-in sale: stock consumed, invoice issued and paid, H1 rows written, in one act. The
 * customer was registered by the sale when `registeredHere`.
 */
export const retailSold = defineEvent("retail.sold", MODULE, z.object({
  saleId: id, patientId: id, invoiceId: id, storeResourceId: id,
  /** P20 — null for a paper dispense at the OPD counter, which sells under the hospital's licence. */
  licenceId: id.nullable(),
  registeredHere: z.boolean(), scheduled: z.boolean(), h1RegisterRows: z.number().int().nonnegative(),
  lines: z.array(z.object({
    lineIdx: z.number().int().nonnegative(), medicineId: id, itemId: id, batchId: id,
    qtyBase: z.number().int().positive(), scheduleFlag: z.string().nullable(), ledgerEntryId: id, fefoOverride: z.boolean(),
  })).min(1),
  netPaise: z.number().int().nonnegative(),
  pharmacistRegNo: z.string().min(1).nullable(),
  /**
   * P20 — `downtime` for a paper dispense entered after an outage: `soldAt` is the time on the
   * sheet, `soldBy` who handed it over, and a clinical hit is recorded here rather than refused.
   */
  channel: z.enum(["walk_in", "downtime"]).default("walk_in"),
  soldAt: z.string().min(1).nullable().default(null),
  soldBy: id.nullable().default(null),
  sheet: z.object({ kitId: id, serial: z.number().int().positive(), desk: z.string().min(1) }).nullable().default(null),
  checkHits: z.object({ allergies: z.number().int().nonnegative(), severeInteractions: z.number().int().nonnegative() })
    .default({ allergies: 0, severeInteractions: 0 }),
}));

/**
 * P19b — sealed packs of a walk-in sale (or of a paper dispense) came back: restocked into the
 * sale's store, credited, the refund requested. The sale stays as it was; this event is the record.
 */
export const retailLineReturned = defineEvent("retail.line_returned", MODULE, z.object({
  saleId: id, patientId: id, storeResourceId: id, channel: z.enum(["walk_in", "downtime"]),
  lines: z.array(z.object({ lineIdx: z.number().int().nonnegative(), qtyBase: z.number().int().positive(), batchId: id, ledgerEntryId: id, looseQty: z.number().int().positive().optional(), looseTo: z.enum(["loose", "damage"]).optional() })).min(1),
  sealedIntact: z.literal(true), reason: z.string().min(1), reasonClass: z.enum(["mistake", "genuine"]),
  creditNoteId: id, refundApprovalId: id.nullable(),
}));

/** P19 — a Form 20/21 retail licence was recorded for a store. */
export const retailLicenceRecorded = defineEvent("retail.licence_recorded", MODULE, z.object({
  licenceId: id, storeResourceId: id, form20No: z.string().min(1), form21No: z.string().min(1),
  validFrom: z.string().min(1), validTo: z.string().min(1),
}));

/**
 * P1 (parity plan 2026-09-24) — "out of X" was noted at the counter: by the desk's `N`, a declined
 * line's sheet, or the counter agent's draft once a person confirmed it.
 */
export const shortBookNoted = defineEvent("short_book.noted", MODULE, z.object({
  entryId: id, storeResourceId: id, itemId: id.nullable(), drugName: z.string().min(1),
  qtyWanted: z.number().int().positive().nullable(), source: z.enum(["desk", "agent", "reorder", "counter", "reopen"]), dispenseId: id.nullable(),
}));

/** P1 — a short-book entry was closed: ordered, received, or dismissed. */
export const shortBookResolved = defineEvent("short_book.resolved", MODULE, z.object({
  entryId: id, storeResourceId: id, resolution: z.enum(["ordered", "received", "dismissed"]),
}));

/** PHARMACY P6 — a controlled-drug licence (RMI recognition, Form 20F) was recorded. */
export const controlledLicenceRecorded = defineEvent("controlled.licence_recorded", MODULE, z.object({
  licenceId: id, kind: z.enum(["ndps_rmi", "schedule_x"]), licenceNo: z.string().min(1), form: z.string().min(1),
  validFrom: z.string().min(1), validUntil: z.string().min(1),
}));

/** PHARMACY P6 — a doctor's training under NDPS Rules r.2(ib) was recorded; they may prescribe a narcotic drug here. */
export const endPrescriberRecorded = defineEvent("controlled.prescriber_recorded", MODULE, z.object({
  entryId: id, doctorId: id, training: z.string().min(1),
}));

/** PHARMACY P6 — a trained-prescriber entry was ended (the doctor left, or it was recorded in error). */
export const endPrescriberEnded = defineEvent("controlled.prescriber_ended", MODULE, z.object({
  entryId: id, doctorId: id, reason: z.string().min(1),
}));

/** PHARMACY P6 — the cabinet's balance check: who held, who witnessed, whether it balanced, and the MS's request if not. */
export const controlledChecked = defineEvent("controlled.checked", MODULE, z.object({
  countId: id, storeResourceId: id, holderId: id, witnessId: id, batches: z.number().int().nonnegative(),
  balanced: z.boolean(), approvalId: id.nullable(),
}));

/**
 * PHARMACY P6 — an act at the cabinet made under two keys from the office: a GRN posted into it, a transfer
 * received into it, a return dispatched from it, a destruction, a balance check's adjustment booked.
 */
export const controlledActWitnessed = defineEvent("controlled.act_witnessed", MODULE, z.object({
  act: z.enum(["grn_post", "transfer_receive", "return_dispatch", "write_off_post", "adjustment_post"]),
  refId: id, storeResourceId: id, holderId: id, witnessId: id, officers: z.number().int().nonnegative(),
}));

/**
 * STAGE D1 — an adverse drug reaction was reported, and each suspected medicine was written to the patient's
 * allergy book in the same transaction. Ids and codes only: the reaction's words stay in the register.
 */
export const adrReported = defineEvent("adr.reported", MODULE, z.object({
  reportId: id, patientId: id, seriousness: z.string().min(1), suspects: z.number().int().positive(), allergyIds: z.array(id).min(1),
}));

/** STAGE D1 — a later act on a report: WHO-UMC causality, sent to PvPI, closed. */
export const adrEventRecorded = defineEvent("adr.event_recorded", MODULE, z.object({
  reportId: id, eventId: id, kind: z.enum(["causality_assessed", "sent_to_pvpi", "closed"]),
}));

/**
 * STAGE D2 — a medication error or near miss was recorded. Codes only: the narrative stays in the log, and the
 * reporter is the envelope's actor (the audit trail), never a payload field a consumer could display.
 */
export const incidentRecorded = defineEvent("incident.recorded", MODULE, z.object({
  incidentId: id, kind: z.enum(["near_miss", "error"]), category: z.string().min(1), stage: z.string().min(1), type: z.string().min(1),
}));

/** STAGE D2 — a later act on a medication incident: reviewed (root cause, action taken) or closed. */
export const incidentEventRecorded = defineEvent("incident.event_recorded", MODULE, z.object({
  incidentId: id, eventId: id, kind: z.enum(["reviewed", "closed"]),
}));

/** STAGE D3 — a fridge was added or edited (label, range, active): the before and the after, the unit's audit trail. */
const coldUnitState = z.object({ label: z.string().min(1), lowC: z.string().min(1), highC: z.string().min(1), active: z.boolean() });
export const coldUnitSaved = defineEvent("coldchain.unit_saved", MODULE, z.object({
  unitId: id, storeResourceId: id, before: coldUnitState.nullable(), after: coldUnitState,
}));

/** STAGE D3 — a fridge was read; `excursionId` is the excursion that reading opened, if it opened one. */
export const coldReadingRecorded = defineEvent("coldchain.reading_recorded", MODULE, z.object({
  unitId: id, readingId: id, currentC: z.string().min(1), minC: z.string().min(1), maxC: z.string().min(1),
  outOfRange: z.boolean(), excursionId: id.nullable(),
}));

/** STAGE D3 — an excursion was closed: every held batch released (with its reason) or written off. */
export const coldExcursionClosed = defineEvent("coldchain.excursion_closed", MODULE, z.object({
  excursionId: id, unitId: id, released: z.number().int().nonnegative(), writtenOff: z.number().int().nonnegative(), writeOffId: id.nullable(),
}));

/** STAGE D4 — an emergency tray was set up or its keepers changed: the before (null when new) and the after. */
const trayState = z.object({ name: z.string().min(1), location: z.string().min(1), custodianRoles: z.array(z.string().min(1)) });
export const traySaved = defineEvent("trays.tray_saved", MODULE, z.object({
  trayId: id, code: z.string().min(1), before: trayState.nullable(), after: trayState,
}));

/** STAGE D4 — a tray's template line was added or edited (par, expiry margin, active): the before and the after. */
const trayLineState = z.object({ parQty: z.number().int().positive(), minExpiryDays: z.number().int().nonnegative().nullable(), active: z.boolean() });
export const trayTemplateSaved = defineEvent("trays.template_saved", MODULE, z.object({
  templateId: id, trayId: id, itemId: id, before: trayLineState.nullable(), after: trayLineState,
}));

/** STAGE D4 — a tray was checked; the result is the server's, `consumed` the units an after-use check took off the ledger. */
export const trayChecked = defineEvent("trays.checked", MODULE, z.object({
  checkId: id, trayId: id, kind: z.enum(["daily_seal", "monthly_full", "after_use"]), result: z.enum(["ok", "deficient"]),
  findings: z.array(z.string().min(1)), consumed: z.number().int().nonnegative(), patientId: id.nullable(),
}));

/** STAGE D4 — a deficient check was restocked from PHARM-OPD: the transfer that carries exactly the deficit. */
export const trayRestocked = defineEvent("trays.restocked", MODULE, z.object({
  checkId: id, trayId: id, transferId: id, units: z.number().int().positive(),
}));

/**
 * OWNER RULING 2026-10-02 — a pharmacy desk setting changed: which one, what it was, what it is now,
 * and (on the envelope) who changed it. "Who switched quick desk mode on, and when" is the question.
 */
export const pharmacySettingsChanged = defineEvent("pharmacy_settings.changed", MODULE, z.union([
  z.object({ setting: z.literal("quick_desk"), from: z.boolean(), to: z.boolean() }),
  // #1066 — items each pharmacy person is given to count a day (0 = off).
  z.object({ setting: z.literal("cycle_count_items"), from: z.number().int(), to: z.number().int() }),
]));

/** OWNER 2026-10-02 — an item's standing discount to the patient was set, changed or removed (`toBps` 0). */
export const saleItemDiscountSet = defineEvent("sale_item.discount_set", MODULE, z.object({
  itemId: id, fromBps: z.number().int().min(0).max(2500), toBps: z.number().int().min(0).max(2500),
}));

/** Owner 2026-10-03 — a colleague's held ticket was taken over before hand-over (`takeover.ts`). */
export const dispenseTakenOver = defineEvent("dispense.taken_over", MODULE, z.object({
  dispenseId: id, patientId: id, fromUserId: id, toUserId: id,
  status: z.enum(["claimed", "verified", "picked", "billed"]), reason: z.string().min(3).max(200),
}));

/** The catalog, in source order (`LAB_EVENTS`' discipline). A later task that adds a `defineEvent` above adds it here. */
/**
 * #1063 — the weekly expiry action list RAN (Monday 07:00 IST, or a person's Run now): what it checked, how the batches
 * fell, and the supplier returns it drafted or added to. It IS the run's log — the page's "last run" and "batches
 * checked" read the newest one — so nothing else records a run.
 */
const count = z.number().int().nonnegative();
export const expiryActionsRan = defineEvent("expiry_actions.ran", MODULE, z.object({
  trigger: z.enum(["schedule", "run_now"]), asOf: z.string(), batchesChecked: count,
  groups: z.object({ return: count, move: count, at_risk: count, write_off: count, ndps: count }),
  returnsCreated: count, returnsExtended: count, linesAdded: count, returnIds: z.array(id),
  skipped: z.array(z.object({ vendorId: id, code: z.string() })),
}));

export const PHARMACY_EVENTS = [
  dispenseQueued, paperRxEntered, paperRxVisitOpened, dispenseClaimed, dispenseVerified, dispenseLineDeclined, substitutionRecorded, lineResolved, lineMatched, lineAdded, shelfLocationSet,
  authorisationRequested, authorisationDecided,
  dispensePicked, dispenseBilled, dispenseHandedOver, dispenseCancelled,
  pharmacistRegistered, pharmacistRegistrationEnded, dispenseLineReturned,
  retailSold, retailLicenceRecorded, retailLineReturned,
  shortBookNoted, shortBookResolved,
  controlledLicenceRecorded, endPrescriberRecorded, endPrescriberEnded, controlledChecked, controlledActWitnessed,
  adrReported, adrEventRecorded, incidentRecorded, incidentEventRecorded,
  coldUnitSaved, coldReadingRecorded, coldExcursionClosed,
  traySaved, trayTemplateSaved, trayChecked, trayRestocked,
  pharmacySettingsChanged,
  saleItemDiscountSet,
  dispenseTakenOver,
  expiryActionsRan,
] as const;
