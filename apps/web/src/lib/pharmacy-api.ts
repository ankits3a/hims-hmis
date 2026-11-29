import type { WireBillRow, WireBillRowPack } from "./pharmacy-bill";
import { api, ApiError } from "./api";
import en from "../locales/en.json";
import type { Eye, TaperStep } from "./eye-line";
import type { PickupBoard } from "@hmis/contracts";

/**
 * PLAN 16c — the pharmacy module's wire types and calls. Every shape here is what the server
 * returns, field for field; a field that stops crossing the wire fails a screen test instead of
 * silently vanishing (the `lab-api.ts` posture).
 */
export type WireSaleItem = {
  itemId: string; code: string; name: string; baseUom: string; gstRateBps: number | null;
  serviceId: string; serviceCode: string; category: string; active: boolean; itemActive: boolean;
  /** The standing discount to the patient on this medicine, in basis points (0 = none). Absent from an older server. */
  discountBps?: number;
};

export type WireSaleCandidate = { id: string; code: string; name: string; baseUom: string; gstRateBps: number | null };

/** Spec #1068 — the waiting-area pickup board (`GET /pharmacy/display`, `pharmacy.display.read`): tokens only. */
export const fetchPickupBoard = (): Promise<PickupBoard> => api<PickupBoard>("GET", "/pharmacy/display");

function qs(params: Record<string, string | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p.set(k, v);
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
}

export async function fetchSaleItems(q: { search?: string } = {}): Promise<WireSaleItem[]> {
  const { items } = await api<{ items: WireSaleItem[] }>("GET", `/pharmacy/sale-items${qs({ search: q.search })}`);
  return items;
}

export async function fetchSaleCandidates(q: { search?: string } = {}): Promise<WireSaleCandidate[]> {
  const { items } = await api<{ items: WireSaleCandidate[] }>("GET", `/pharmacy/sale-items/candidates${qs({ search: q.search })}`);
  return items;
}

export async function registerSaleItem(itemId: string): Promise<{ itemId: string; serviceId: string; serviceCode: string; category: string }> {
  return api("POST", "/pharmacy/sale-items", { itemId });
}

/** OWNER 2026-10-02 — the in-charge's act: the standing discount to the patient on one medicine, 0 to 25%. */
export async function setSaleItemDiscount(itemId: string, discountBps: number): Promise<void> {
  await api<{ ok: true }>("PUT", `/pharmacy/sale-items/${itemId}/discount`, { discountBps });
}

export async function patchSaleItem(itemId: string, patch: { active: boolean }): Promise<void> {
  await api<{ ok: true }>("PATCH", `/pharmacy/sale-items/${itemId}`, patch);
}

export function pharmacyErrorCode(e: unknown): string | null {
  if (e instanceof ApiError) {
    const body = e.body as { code?: unknown } | undefined;
    if (body !== undefined && typeof body.code === "string") return body.code;
  }
  return null;
}

/** A code the locale knows becomes a sentence; anything else is the server's own message. */
export function pharmacyErrorText(e: unknown, t: (key: string) => string): string {
  const code = pharmacyErrorCode(e);
  if (code !== null && Object.prototype.hasOwnProperty.call(en.pharmacyErrors, code)) {
    return t(`pharmacyErrors.${code}`);
  }
  if (e instanceof ApiError) {
    const body = e.body as { message?: unknown } | undefined;
    return body !== undefined && typeof body.message === "string" ? body.message : e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

// ── T3 — the counter ──
export type WireRxLine = {
  drug: string; medicineId?: string | null; dose: string; route: string; frequency: string; durationDays: number | null; instructions: string | null; noSubstitution: boolean;
  /** The ophthal line. A tapered line's `frequency` is already the taper's text (the server writes it). */
  eye?: Eye | null; taper?: TaperStep[] | null;
};
export type WireMedicine = { id: string; brandName: string; strengthLabel: string | null; form: string; scheduleFlag?: string | null };
export type WireDispenseLine = {
  /** DESK FIXES 2026-09-30 — a further batch of the prescription line at this index (the pick split it). Absent from an older server. */
  splitFromLineIdx?: number | null;
  /** Spec #1046 D6 — what a short pick left owed on this line, in base units. Absent from an older server. */
  owedQtyBase?: number | null;
  /** Spec #1055 — a medicine the counter added by hand: why, who (and their name), when. Absent from an older server. */
  added?: WireAddedMark | null;
  lineIdx: number; rxLine: WireRxLine; status: string; declinedReason: string | null; substitutionType: string;
  qtyBase: number | null; scheduleFlag: string | null;
  orderedMedicine: WireMedicine | null; dispensedMedicine: WireMedicine | null;
  /** GAP CLOSURE A2 — `lasa` / `highAlert`: the item master's NABH safety flags. Absent from an older server. */
  /** `isIssueUom` (#1047): the counter pack is the issue pack (`packOf`). Absent from an older server: the smallest pack then. */
  item: { id: string; code: string; name: string; baseUom: string; uoms: { uom: string; toBaseMultiplier: number; isIssueUom?: boolean }[]; lasa?: boolean; highAlert?: boolean; lasaNote?: string | null } | null;
  /** What to tell the patient about the medicine being given: from its generic's reviewed monograph. Absent from an older server. */
  counselling?: { en: string; hi: string | null } | null;
  saleable: boolean; available: number | null; batchId: string | null; reservationId: string | null; ledgerEntryId: string | null;
  /** PD-D18 — where the item sits in the counter's store ("R-12"). Absent from an older server. */
  location?: string | null;
  /** PD-9 — requests to the prescriber about this line. Absent from an older server. */
  authorisations?: WireLineAuthorisation[];
  orderItemId: string | null; invoiceLineId: string | null; unitPaise: number | null; priceWinner: string | null;
  fefoOverride: boolean; pickNote: string | null;
  /** Pharmacy P3: a component of this line's medicine is not yet reviewed. Absent from an older server. */
  partlyChecked?: boolean;
  /** PD-4 — the sellable batches an OPEN line's pick would draw from, earliest expiry first. Absent from an older server. */
  /** What the bill will ask for this line at today's shelf price (`quote.ts`). Absent from an older server. */
  quote?: WireQuote | null;
  batches?: WireBatch[];
  /** PD-4 — once picked, the batch it was given from. Absent from an older server. */
  pickedBatch?: { batchNo: string; expiryDate: string | null } | null;
  /** Owner ruling 2026-10-03 — this line is taken from the loose tray, not a fresh strip. */
  fromLooseTray?: boolean;
  /** The salt(s) of the medicine the doctor wrote ("Amoxicillin + Clavulanic acid"). Absent from an older server. */
  salt?: string | null;
  /**
   * "salt" when the server placed a generic or free-text line on the stocked brand of the same
   * composition (same salts, strength per salt, form, route). Absent from an older server.
   */
  matchedBy?: "salt" | null;
  /** PHARMACY P6 — the NDPS Act class, and whether the line is controlled (NDPS or Schedule X). Absent from an older server. */
  ndpsClass?: string | null;
  controlled?: boolean;
};
/** Spec #1055, ruling 0094 — "added at the counter by <name>": not prescribed, or written on the doctor's paper only. */
export type WireAddedMark = {
  reason: "not_prescribed" | "paper"; by: string; byName: string | null; at: string;
  documentId: string | null; prescriberName: string | null; prescriberRegNo: string | null;
};
/** PHARMACY P6 — what the law asks before a controlled line is handed over, each ok or not (the counter agent's card). */
export type WireControlledCheck = {
  key: "licence_schedule_x" | "licence_ndps_rmi" | "prescriber_reg_no" | "trained_prescriber" | "patient_address" | "quantity"
    | "retained_prescription" | "endorsement" | "collected_by" | "witness";
  ok: boolean; detail: string; atHandover: boolean;
};
export type WireControlledChecklist = {
  lines: { lineIdx: number; drug: string; scheduleX: boolean; ndpsClass: string | null; prescribedQty: number | null; qtyBase: number | null }[];
  checks: WireControlledCheck[];
  blocking: WireControlledCheck["key"][];
};
export type ControlledHandover = {
  witness: { username: string; pin: string };
  collectedBy: { name: string; relation: string; idProof: string };
  retainedDocumentId: string;
  endorsed?: boolean;
};
export type WireBatch = { batchId: string; batchNo: string; expiryDate: string | null; available: number };
export type WirePatientSummary = { id: string; uhid: string; name: string | null; alias: string | null; restricted: boolean };
export type WireDispense = {
  /** The ticket at today's shelf prices, the server's own sum. Absent from an older server. */
  quotedTotalPaise?: number;
  id: string; status: string; dispenseNo: string | null; orderId: string | null; prescriptionId: string; prescriptionVersion: number;
  encounterId: string; storeResourceId: string | null; scheduled: boolean; invoiceId: string | null; identityConfirmedVia: string | null;
  claimedAt: string | null; verifiedAt: string | null; pickedAt: string | null; billedAt: string | null; handedOverAt: string | null;
  cancelReason: string | null; patient: WirePatientSummary; allergies: { substance: string; severity: string | null }[]; lines: WireDispenseLine[];
  /** PD-1 — who holds it. Absent from an older server. */
  claimedBy?: string | null; claimedByName?: string | null;
  /** PD-8 / E28 — typed from the doctor's paper, by whom, and whether the slip is confirmed. Absent from an older server. */
  transcribedBy?: string | null; transcribedByName?: string | null; slipConfirmedBy?: string | null;
  /** PD-9 — the doctor who wrote this prescription, whom the counter asks. Absent from an older server. */
  prescriberName?: string | null;
  /** PHARMACY P6 — the controlled lines' checklist; null when none. Absent from an older server. */
  controlled?: WireControlledChecklist | null;
  /** Spec #1046 D1 — who collected it, when the hand-over named them. Absent from an older server. */
  collectedBy?: { who: string; name: string | null; relation: string | null } | null;
  /** Spec #1046 D6 — a balance ticket: the dispense it completes. Absent from an older server. */
  balanceOf?: string | null;
  /** Spec #1046 D6 — a handed-over ticket that still owes a balance the counter may open now. Absent from an older server. */
  balanceOwed?: { lines: { lineIdx: number; drug: string; qtyBase: number; unit: string | null }[]; until: string } | null;
};
/** Spec #1046 D6 — open the balance ticket ("rest tomorrow") of a handed-over dispense; the answer is the new, queued ticket. */
export async function openBalanceDispense(id: string): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${id}/balance`, {});
}
/** FD-31 — the pharmacist's cross-confirmation of a transcribed prescription against the paper. */
export async function confirmDispenseSlip(id: string): Promise<{ slipConfirmedBy: string | null; slipConfirmedAt: string | null }> {
  return api("POST", `/pharmacy/dispenses/${id}/confirm-slip`, {});
}
export type WireQueueRow = {
  dispenseId: string; status: string; dispenseNo: string | null; scheduled: boolean; lineCount: number;
  createdAt: string; claimedAt: string | null; patient: WirePatientSummary;
  /** What the doctor wrote on that ticket, in order. Absent from an older server. */
  drugs?: string[];
  /** The IST day it was queued — an earlier day's open ticket stays on the line. Absent from an older server. */
  queuedOn?: string;
  /** FD-31 — who typed a paper slip, and whether a pharmacist has cross-confirmed it. */
  transcribedBy?: string | null; slipConfirmedBy?: string | null;
  /** PD-1 — who holds a claimed ticket. Absent from an older server. */
  claimedBy?: string | null; claimedByName?: string | null;
  /** PD-7 / C1 — a waiting ticket checked against the shelf; null once claimed. Absent from an older server. */
  shelf?: WireShelfCheck | null;
};
export type WireShelfCheck = { lines: number; onShelf: number; short: string[]; notStocked: string[]; unplaceable: number; scheduleX: boolean };
export type WireFindResult =
  | { kind: "dispense"; door: string; dispense: WireDispense }
  | { kind: "patients"; door: "uhid"; patients: WirePatientSummary[] }
  | {
    kind: "none"; door: string; reason: "not_found" | "qr_invalid" | "no_prescription_today" | "restricted";
    /** 2026-09-30 — on `no_prescription_today`, who was found: the desk offers the paper-prescription door. */
    patient?: { id: string; uhid: string; name: string | null; alias: string | null };
    /** 2026-10-02 — today's ticket for this patient was already handed over: that finished ticket. */
    lastDispenseId?: string;
    /** Spec #1046 D6 — a handed-over ticket of this patient that still owes a balance. Absent from an older server. */
    balanceDispenseId?: string;
  };
/** `about` is what the line says; `key` is the hit's identity, which a PD-9 authorisation names. */
export type WireAlternativeBlock = { book: "allergy" | "interaction" | "duplicate" | "drug_disease"; about: string; key: string };
/** PD-9 — one request to the prescriber about one refusal on one line. */
export type WireLineAuthorisation = {
  id: string; book: string; about: string; status: "pending" | "authorised" | "declined"; requestNote: string | null;
  decisionReason: string | null; requestedAt: string; decidedAt: string | null;
};
/** PD-7 C3 — each equivalent comes back already put to this patient's check, judged as verify judges. */
/** What the bill will ask for a medicine, from the batch the pick would take (`quote.ts`). `lastKnown`: the shelf is empty and this is the last printed MRP. */
export type WireQuote = {
  batchId: string; batchNo: string; expiryDate: string | null; unitPaise: number;
  pack: { uom: string; multiplier: number; paise: number } | null; lastKnown: boolean;
  /** Which bound set the price, and the printed MRP beside it. Absent from an older server. */
  winner?: "batch_mrp" | "ceiling"; mrpUnitPaise?: number | null;
};
export type WireAlternative = {
  medicineId: string; brandName: string; strengthLabel: string | null; form: string; itemId: string; itemCode: string; available: number;
  check: { verdict: "clear" | "not_checked" | "blocked"; blocks: WireAlternativeBlock[] };
  /** Absent from an older server. */
  quote?: WireQuote | null;
};

export async function fetchQueue(): Promise<WireQueueRow[]> {
  const { items } = await api<{ items: WireQueueRow[] }>("GET", "/pharmacy/queue");
  return items;
}
export async function findAtCounter(q: string): Promise<WireFindResult> {
  return api<WireFindResult>("GET", `/pharmacy/find${qs({ q })}`);
}
/** `GET /pharmacy/find/suggest` — who the typed words could be; a tap runs `findAtCounter` on the UHID. */
export type WireCounterSuggestion = WirePatientSummary & { hint: string | null };
export async function suggestAtCounter(q: string): Promise<WireCounterSuggestion[]> {
  const { items } = await api<{ items: WireCounterSuggestion[] }>("GET", `/pharmacy/find/suggest${qs({ q })}`);
  return items;
}
export async function fetchDispense(id: string): Promise<WireDispense> {
  return api<WireDispense>("GET", `/pharmacy/dispenses/${id}`);
}
/** The board's left rail: who is at the window (`patient-rail.ts`). Read once per ticket, never polled. */
export type WireRailVisit = {
  encounterId: string; serviceDate: string; departmentName: string | null; doctorName: string | null;
  status: string; prescriptionLineCount: number;
};
export type WireRailMedicine = { drug: string; sig: string; since: string };
export type WireRailBenefit = { planTitle: string; cardCode: string; usable: boolean; validTo: string };
export type WirePatientRail = {
  ageYears: number | null; sex: string | null; visits: WireRailVisit[]; alreadyTaking: WireRailMedicine[];
  benefits?: WireRailBenefit[]; account?: { outstandingPaise: number; advancePaise: number };
};

export async function fetchPatientRail(id: string): Promise<WirePatientRail> {
  return api<WirePatientRail>("GET", `/pharmacy/dispenses/${id}/patient`);
}

/** The board's three boxes on the done screen (`closing.ts`), read once when the ticket has closed. */
export type WireClosing = {
  ticket: { dispenseNo: string | null; claimedByName: string | null; claimedAt: string | null; handedOverAt: string | null; lines: number; substituted: number; declined: number };
  /** `roundingPaise` — the invoice's own rounding (what was taken minus the raw total). Absent from an older server. */
  money: { invoiceNo: string; netPayablePaise: number; roundingPaise?: number; cgstPaise: number; sgstPaise: number; receiptNo: string | null; changeGivenPaise: number; tenders: { mode: string; amountPaise: number; refText: string | null }[] } | null;
  registers: { h1Rows: number; batches: number };
};
export async function fetchClosing(id: string): Promise<WireClosing> {
  return api<WireClosing>("GET", `/pharmacy/dispenses/${id}/closing`);
}

export async function fetchAlternatives(id: string, lineIdx: number): Promise<{ items: WireAlternative[]; written: WireQuote | null }> {
  const r = await api<{ items: WireAlternative[]; written?: WireQuote | null }>("GET", `/pharmacy/dispenses/${id}/lines/${String(lineIdx)}/alternatives`);
  return { items: r.items, written: r.written ?? null };
}
/** C3b — the ticket's own lines, put to the check at the claim: what it would refuse, before the tick. */
export type WireLinePrecheck = { lineIdx: number; verdict: "clear" | "not_checked" | "blocked" | "unplaced"; blocks: WireAlternativeBlock[] };
export async function fetchPrecheck(id: string): Promise<WireLinePrecheck[]> {
  const { lines } = await api<{ lines: WireLinePrecheck[] }>("GET", `/pharmacy/dispenses/${id}/precheck`);
  return lines;
}
/** PD-5b — what a line the catalogue could not place may be read as: this ticket's shelf, never Schedule X. */
export async function fetchPlacements(id: string, lineIdx: number, q: string): Promise<WireRetailShelfEntry[]> {
  const { items } = await api<{ items: WireRetailShelfEntry[] }>("GET", `/pharmacy/dispenses/${id}/lines/${String(lineIdx)}/shelf${qs({ q })}`);
  return items;
}
/** PD-9 — ask the prescriber to authorise one refusal on one line. */
export async function askPrescriber(dispenseId: string, lineIdx: number, input: { book: string; about: string; note?: string }): Promise<WireLineAuthorisation> {
  return api<WireLineAuthorisation>("POST", `/pharmacy/dispenses/${dispenseId}/lines/${String(lineIdx)}/authorisations`, input);
}
/** STAGE D5 — where one restricted antimicrobial line stands with the antimicrobial steward. */
export type WireStewardLine = {
  lineIdx: number; drug: string; appointed: boolean;
  status: "none" | "pending" | "granted" | "rejected" | "self_approved";
  approvalId: string | null; decisionNote: string | null;
};
export async function fetchStewardLines(dispenseId: string): Promise<WireStewardLine[]> {
  const { lines } = await api<{ lines: WireStewardLine[] }>("GET", `/pharmacy/dispenses/${dispenseId}/steward`);
  return lines;
}
/** STAGE D5 — ask the antimicrobial steward to approve one restricted line; the decision is made in /approvals. */
export async function askSteward(
  dispenseId: string, lineIdx: number, input: { indication: string; cultureSent: boolean; plannedDays: number; note?: string },
): Promise<{ status: WireStewardLine["status"]; approvalId: string | null }> {
  return api("POST", `/pharmacy/dispenses/${dispenseId}/lines/${String(lineIdx)}/steward`, input);
}
/** STAGE D5 — what the steward reads beside the inbox card (`pharmacy.antimicrobial.approve`). */
export type WireStewardRequest = {
  approvalId: string; dispenseNo: string | null;
  lines: { lineIdx: number; drug: string; brandName: string; dose: string; frequency: string; durationDays: number | null }[];
  prescriberUserId: string | null; prescriberName: string | null;
};
export async function fetchStewardRequest(approvalId: string): Promise<WireStewardRequest> {
  return api<WireStewardRequest>("GET", `/pharmacy/steward-requests/${approvalId}`);
}
/** PD-9 — the request as the prescriber reads it. */
export type WireAuthorisationDetail = {
  authorisation: WireLineAuthorisation & { dispenseId: string; lineIdx: number; requestedBy: string };
  requestedByName: string | null;
  dispenseNo: string | null;
  patient: { name: string | null; alias: string | null; uhid: string; restricted: boolean } | null;
  line: { drug: string; dose: string; frequency: string; durationDays: number | null; instructions: string | null } | null;
  /** 0093 — a brand swap request: the brand on the line and the one the pharmacist would give. Absent from an older server. */
  swap?: { from: string; to: string } | null;
};
export async function fetchAuthorisation(id: string): Promise<WireAuthorisationDetail> {
  return api<WireAuthorisationDetail>("GET", `/pharmacy/authorisations/${id}`);
}
export async function decideAuthorisation(id: string, authorise: boolean, reason: string): Promise<WireLineAuthorisation> {
  return api<WireLineAuthorisation>("POST", `/pharmacy/authorisations/${id}/decision`, { authorise, reason });
}
/** PD-D18 — say where an item sits in a counter's store; an empty label clears it. */
export async function setShelfLocation(itemId: string, storeResourceId: string, location: string): Promise<{ location: string | null }> {
  return api<{ location: string | null }>("PUT", `/pharmacy/sale-items/${itemId}/location`, { storeResourceId, location });
}
export async function claimDispense(dispenseId: string, door: string, idempotencyKey: string): Promise<WireDispense> {
  return api<WireDispense>("POST", "/pharmacy/dispenses", { dispenseId, door }, idempotencyKey);
}
/** Owner 2026-10-03 — take over a colleague's held ticket, with a reason. */
export async function takeOverDispense(dispenseId: string, reason: string): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${encodeURIComponent(dispenseId)}/take-over`, { reason });
}
export type VerifyLine = { lineIdx: number; qtyBase: number; dispensedMedicineId?: string; patientConsent?: boolean };
export async function verifyDispense(id: string, lines: VerifyLine[], idempotencyKey: string): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${id}/verify`, { lines }, idempotencyKey);
}
/** Spec #1055, ruling 0094 — add a medicine to the ticket by hand (any schedule but X and narcotics). */
export type AddLineBody = {
  itemId: string; reason: "not_prescribed" | "paper"; qtyBase: number;
  dose?: string; frequency?: string; durationDays?: number;
  photo?: { mimeType: string; imageBase64: string };
  prescriber?: { name: string | null; registrationNo: string | null };
};
export async function addDispenseLine(id: string, body: AddLineBody, idempotencyKey: string): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${id}/lines`, body, idempotencyKey);
}
/** Spec #1064 — the desk's short reason list; `not_in_stock` records the lost demand and raises the short book on the server. */
export type DeclineReasonCode = "not_in_stock" | "patient_declined" | "cost" | "other";
export async function declineLine(id: string, lineIdx: number, reason: string, reasonCode?: DeclineReasonCode): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${id}/lines/${String(lineIdx)}/decline`, { reason, ...(reasonCode === undefined ? {} : { reasonCode }) });
}
/** P5 — a paid dispense that cannot be collected: cancelled, credited, the refund requested. */
export async function cancelBilledDispense(
  id: string, body: { reason: string; reasonClass: "mistake" | "genuine" }, idempotencyKey: string,
): Promise<{ dispense: WireDispense; creditNoteId: string; creditNoteNo: string; refundApprovalId: string }> {
  return api("POST", `/pharmacy/dispenses/${id}/refund`, body, idempotencyKey);
}
/** P6 — a sealed pack comes back after the hand-over. */
export async function acceptReturn(
  id: string,
  body: { lines: { lineIdx: number; qtyBase: number }[]; sealedIntact: true; reason: string; reasonClass: "mistake" | "genuine"; /** Owner ruling 2026-10-02 — keep the amount as pharmacy credit instead of a refund request. */ settle?: "refund" | "credit"; /** Owner ruling 2026-10-03 — where loose tablets go. */ looseTo?: "loose" | "damage" },
  idempotencyKey: string,
): Promise<{ dispense: WireDispense; creditNoteId: string; creditNoteNo: string; refundApprovalId: string | null; creditNotePaise?: number; creditKeptPaise?: number }> {
  return api("POST", `/pharmacy/dispenses/${id}/returns`, body, idempotencyKey);
}
export async function cancelDispense(id: string, reason: string): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${id}/cancel`, { reason });
}

// ── T4 — pick, bill, hand over, the label ──
/** `short` (walk 2026-11-13, #1055): why a partial is short — the shelf (a balance is owed) or the patient's ask (nothing is). */
export type PickLine = { lineIdx: number; qtyBase?: number; pickNote?: string; short?: "shelf" | "patient"; batchId?: string; scan?: string };
/** P13 — what the pack in hand is, checked as it is scanned. */
export async function checkPickScan(id: string, lineIdx: number, code: string): Promise<{ itemCode: string; batchNo: string | null; expiryDate: string | null }> {
  return api("GET", `/pharmacy/dispenses/${id}/lines/${String(lineIdx)}/scan${qs({ code })}`);
}
export async function pickDispense(id: string, lines: PickLine[], idempotencyKey: string): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${id}/pick`, { lines }, idempotencyKey);
}
/** `pack`: the server folded a pack residue into this drug's line and says how its quantity reads (loose-MRP ruling). Absent from an older server. */
/** `lineIdx` (walk 2026-11-13, #1055): the dispense line the row bills; null on the walk-in cart; absent from an older server. */
export type WirePricedLine = { lineId: string; serviceId: string; serviceName: string; qty: number; unitPaise: number; grossPaise: number; discountPaise: number; netPaise: number; gst: { rateBps: number; exempt: boolean }; pack?: WireBillRowPack | null; lineIdx?: number | null };
/**
 * OWNER RULINGS 2026-09-30 (money). `byTender`: the payable under each rounding rule — `cash` (any cash, a split,
 * or the owner's credit: the nearest rupee, halves up) and `digital` (UPI or card alone: to the paisa). `discount`:
 * the discount priced on this bill and who must approve it. Both absent from an older server.
 */
export type TenderPayable = { netPayablePaise: number; roundingPaise: number };
export type DiscountKind = "percent_bps" | "flat_paise";
export type DiscountTier = "pharmacist" | "pharmacy_incharge" | "owner";
export type DiscountAsk = { kind: DiscountKind; value: number; reason: string };
export type WireDiscountQuote = { kind: DiscountKind; value: number; amountPaise: number; tier: DiscountTier; approverRole: "pharmacy_incharge" | "owner" | null };
export type WirePricedDraft = {
  /** Spec #1023 — the pharmacy fee switch makes this bill free. Absent from an older server. */
  free?: boolean;
  lines: WirePricedLine[];
  totals: { grossPaise: number; discountPaise: number; cgstPaise: number; sgstPaise: number; rawTotalPaise: number; netPayablePaise: number; roundingPaise: number };
  byTender?: { cash: TenderPayable; digital: TenderPayable };
  /** Owner ruling 2026-10-02 — pharmacy credit this patient holds (absent from an older server). */
  creditAvailablePaise?: number;
  discount?: WireDiscountQuote | null;
  /** Spec #1073 — a UPI QR can be drawn for this bill (a UPI id is set, the bill is not free). Absent from an older server. */
  upiQr?: boolean;
};
export async function previewBill(id: string, discount?: DiscountAsk | null): Promise<WirePricedDraft> {
  const q = discount == null ? "" : qs({ discountKind: discount.kind, discountValue: String(discount.value), discountReason: discount.reason });
  return api<WirePricedDraft>("GET", `/pharmacy/dispenses/${id}/bill/preview${q}`);
}
export type Tender = { mode: "cash" | "upi" | "card"; amountPaise: number; refText?: string };
/** A sale discount on the bill; above 10% with the granted approval for THIS bill and discount. */
export type BillDiscount = DiscountAsk & { approvalId?: string };
/** GAP A3b — `credit`: the whole bill on the OWNER's granted `billing_credit_owner` approval (tenders empty). */
export async function billDispense(id: string, input: { tenders: Tender[]; free?: true; changeGivenPaise?: number; credit?: { reason: string; approvalId: string }; discount?: BillDiscount; /** Owner ruling 2026-10-02 — pharmacy credit kept at a return, spent first. */ useCreditPaise?: number }, idempotencyKey: string): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${id}/bill`, input, idempotencyKey);
}
/**
 * Spec #1073 — a UPI QR for the exact bill, drawn by the server (`rows`: '1' a dark module), pending until the cashier
 * taps "Received" with the UPI reference. `amountPaise` is what the QR asks for; a split's cash part rides beside it.
 */
export type WireUpiQr = {
  id: string; kind: "dispense" | "walk_in"; dispenseId: string | null; label: string;
  status: "pending" | "confirmed" | "voided" | "lapsed";
  amountPaise: number; cashPaise: number; vpa: string; payeeName: string; uri: string; qr: string[];
  raisedAt: string; expiresAt: string; closeReason: string | null;
};
export type WireUpiQrAnswer = { qr: WireUpiQr; reason: null } | { qr: null; reason: "free" | "zero_payable" | "no_upi_id" };
/** The bill as the desk holds it: a split's cash part, pharmacy credit spent first, the discount. */
export type UpiQrBill = { cashPaise?: number; useCreditPaise?: number; discount?: BillDiscount };
export async function showDispenseUpiQr(id: string, bill: UpiQrBill): Promise<WireUpiQrAnswer> {
  return api<WireUpiQrAnswer>("POST", `/pharmacy/dispenses/${id}/upi-qr`, bill);
}
export async function confirmDispenseUpi(id: string, qrId: string, body: UpiQrBill & { refText: string }, idempotencyKey: string): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${id}/upi-qr/${qrId}/received`, body, idempotencyKey);
}
/** "Change mode", or the bill changed on the screen: the QR stops waiting. */
export async function voidUpiQr(qrId: string, reason: "mode_changed" | "bill_changed"): Promise<WireUpiQr> {
  return api<WireUpiQr>("POST", `/pharmacy/upi-qrs/${qrId}/void`, { reason });
}
export type DiscountAskResult = { approvalId: string; tier: DiscountTier; amountPaise: number };
/** OWNER RULING 2026-09-30 — ask the in-charge (or the owner) for a discount above 10% on this dispense. */
export async function askDispenseDiscount(id: string, ask: DiscountAsk): Promise<DiscountAskResult> {
  return api<DiscountAskResult>("POST", `/pharmacy/dispenses/${id}/discount-requests`, ask);
}
export type WireDiscountRequest = { approvalId: string; status: string; amountPaise: number | null; tier: DiscountTier; decisionNote: string | null };
export async function fetchDiscountRequest(approvalId: string): Promise<WireDiscountRequest> {
  return api<WireDiscountRequest>("GET", `/pharmacy/discount-requests/${approvalId}`);
}
/**
 * D7 — how the person at the window was confirmed. Spec #1046 D1 — the third way: who collected it, the
 * patient themself or an attendant named with their relation (OPD's "Who came?" list).
 */
export type HandoverIdentity =
  | { via: "token" | "phone_last4"; value: string }
  | { via: "collected_by"; who: "self" }
  | { via: "collected_by"; who: "attendant"; name: string; relation: string };
export async function handOverDispense(
  id: string, identity: HandoverIdentity | null, idempotencyKey: string, controlled?: ControlledHandover,
): Promise<WireDispense> {
  return api<WireDispense>("POST", `/pharmacy/dispenses/${id}/handover`, {
    ...(identity === null ? {} : { identity }), ...(controlled === undefined ? {} : { controlled }),
  }, idempotencyKey);
}
export type WireLabel = {
  dispenseNo: string | null; status: string; patient: { display: string; uhid: string }; handedOverAt: string | null;
  lines: {
    lineIdx: number; drug: string; strength: string | null; form: string | null; qtyBase: number; unit: string; packs: string | null; batchNo: string; expiryDate: string | null; directions: string; substitutedFor: string | null;
    /** Spec #1046 D5 — the maker on the pack. Absent from an older server. */
    manufacturer?: string | null;
    /** Spec #1055 — a medicine added at the counter by hand: the bill says so, and why. Absent from an older server. */
    added?: { reason: "not_prescribed" | "paper"; byName: string } | null;
  }[];
  /** Spec #1046 D5 — the current drug licence numbers the bill prints; null when none. Absent from an older server. */
  licence?: { form20No: string; form21No: string } | null;
  /** P2 — who verified the dispense, and the registration current then. Absent from an older server. */
  pharmacist?: { name: string; council: string | null; registrationNo: string | null } | null;
  /** The issued bill, one row per drug (loose-MRP ruling). Null before the bill; absent from an older server. */
  billRows?: WireBillRow[] | null;
};
export async function fetchLabel(id: string): Promise<WireLabel> {
  return api<WireLabel>("GET", `/pharmacy/dispenses/${id}/label`);
}

// ── P2 — the register of pharmacists (Pharmacy Act 1948 §42) ──
export type WirePharmacistRegistration = {
  id: string; userId: string; council: string; registrationNo: string; validUntil: string | null;
  recordedBy: string; recordedAt: string; endedAt: string | null; endedBy: string | null; endReason: string | null;
};
export type WirePharmacist = {
  userId: string; username: string; fullName: string; active: boolean;
  current: WirePharmacistRegistration | null; history: WirePharmacistRegistration[];
  /** P15 — days left once inside the renewal window; absent from an older server. */
  renewalDueInDays?: number | null;
};
/**
 * Walk 2026-11-13 (#1055) — the caller's full name, read off `/auth/me`'s profile: the name the server writes on a line
 * the counter adds ("added at the counter by <full name>"), so the sheet that promises it says the same name. Null when
 * the account has none.
 */
export async function fetchMyFullName(): Promise<string | null> {
  const me = await api<{ profile?: { fullName?: string | null } | null }>("GET", "/auth/me");
  const name = (me.profile?.fullName ?? "").trim();
  return name === "" ? null : name;
}
/** The desk header's pill: the caller's OWN current registration, or null. 404 from an older server. */
export async function fetchMyRegistration(): Promise<{ registration: { council: string; registrationNo: string; validUntil: string | null } | null }> {
  return api("GET", "/pharmacy/pharmacists/me");
}
export async function fetchPharmacists(): Promise<WirePharmacist[]> {
  const { items } = await api<{ items: WirePharmacist[] }>("GET", "/pharmacy/pharmacists");
  return items;
}
export async function filePharmacistRegistration(
  userId: string, body: { council: string; registrationNo: string; validUntil: string | null },
): Promise<{ id: string; supersededId: string | null }> {
  return api("POST", `/pharmacy/pharmacists/${userId}/registrations`, body);
}
export async function endPharmacistRegistration(registrationId: string, reason: string): Promise<void> {
  await api("POST", `/pharmacy/pharmacists/registrations/${registrationId}/end`, { reason });
}

// ── P16 — GST slabs against the notification ──
export type WireGstPlanRow = {
  itemId: string; code: string; name: string; current: number | null; suggested: number | null; basis: string | null;
  verdict: "set" | "differs" | "ok" | "unknown"; categoryStale: boolean;
};
export async function fetchGstPlan(): Promise<WireGstPlanRow[]> {
  return (await api<{ items: WireGstPlanRow[] }>("GET", "/pharmacy/sale-items/gst-plan")).items;
}
export async function applyGstPlan(overwrite: boolean): Promise<{ slabsSet: number; categoriesSynced: number }> {
  return api("POST", "/pharmacy/sale-items/gst-plan/apply", { overwrite });
}

// ── P4 — the reorder list ──
export type WireReorderLine = {
  itemId: string; code: string; name: string; baseUom: string;
  status: "stock_out" | "reorder" | "ok" | "no_movement";
  available: number; usedInWindow: number; daysOfCover: number | null;
  /** P8: what the pace will not sell before its batch expires; not counted as cover. */
  unsoldByExpiry: number;
  suggestBase: number; suggestPacks: string | null;
  source: { storeCode: string; storeName: string; available: number } | null;
  /** PARITY P2 — the store's levels, and what is ordered, drafted, and to buy (base units). */
  levels?: { minBase: number; reorderBase: number; maxBase: number } | null;
  onOrderBase?: number; inDraftBase?: number; orderBase?: number;
};
export type WireExpiringLine = {
  itemId: string; code: string; name: string; baseUom: string;
  batchId: string; batchNo: string; expiryDate: string; daysLeft: number;
  available: number; unsoldByExpiry: number; action: "move_back" | "sell_first";
};
export type WireExpiredLine = {
  itemId: string; code: string; name: string; baseUom: string; batchId: string; batchNo: string; expiryDate: string; onHand: number;
};
export type WireReorderAdvice = {
  asOf: string;
  /** PARITY P2 — the counter's store, whose levels the list edits. */
  store?: { id: string; code: string };
  window: { days: number; minCoverDays: number; targetCoverDays: number; nearExpiryDays: number };
  items: WireReorderLine[];
  expiring: WireExpiringLine[];
  expiredOnShelf: WireExpiredLine[];
};
export async function fetchReorderAdvice(): Promise<WireReorderAdvice> {
  return api<WireReorderAdvice>("GET", "/pharmacy/reorder");
}

// ── Spec #1067 — the week's suggested min / reorder / max, a preview a person accepts or rejects ──
export type WireLevel = { minBase: number; reorderBase: number; maxBase: number };
export type WireLevelRow = {
  id: string; itemId: string; code: string; name: string; baseUom: string; storeResourceId: string; storeCode: string;
  /** `too_few_sales` / `expiry_near` carry no suggestion: the person sets the level by hand. */
  kind: "suggest" | "same" | "too_few_sales" | "expiry_near";
  current: WireLevel | null; suggested: WireLevel | null;
  usePerDay: number; sales: number; daysInStock: number;
  leadDays: number; leadFrom: "item" | "history" | "default";
  vedClass: "V" | "E" | "D"; abcClass: "A" | "B" | "C"; classed: boolean; safetyDays: number; coverDays: number;
  packBase: number; packUom: string | null;
  costPerBasePaise: number | null; impactPaise: number | null;
};
export type WireLevelPreview = {
  lastRun: { id: string; at: string; source: "weekly" | "now"; itemsChecked: number } | null;
  nextRunAt: string;
  totalImpactPaise: number;
  rows: WireLevelRow[];
  setByHand: WireLevelRow[];
};
export async function fetchLevelSuggestions(): Promise<WireLevelPreview> {
  return api<WireLevelPreview>("GET", "/pharmacy/reorder/levels");
}
export async function runLevelSuggestions(): Promise<{ runId: string; itemsChecked: number }> {
  return api("POST", "/pharmacy/reorder/levels/run", {});
}
export async function acceptLevelSuggestions(ids: readonly string[]): Promise<{ accepted: string[] }> {
  return api("POST", "/pharmacy/reorder/levels/accept", { ids });
}
export async function rejectLevelSuggestion(id: string, reason: string): Promise<{ id: string; status: "rejected" }> {
  return api("POST", `/pharmacy/reorder/levels/${id}/reject`, { reason });
}

// ── P9 — the Schedule H1 register ──
export type WireH1RegisterRow = {
  entryNo: number; dispensedAt: string; patientId: string; patientName: string; patientAddress: string | null;
  restricted: boolean; prescriberName: string; prescriberRegNo: string | null;
  /** P19 — a walk-in's outside prescriber, and where the row came from. Absent from an older server. */
  prescriberAddress?: string | null; source?: "counter" | "walk_in";
  drugName: string;
  batchNo: string; qtyBase: number; unit: string; pharmacistRegNo: string | null;
  /** Spec #1070 — the prescriber as a bill correction made it read, when and by whom. Absent from an older server. */
  corrected?: { prescriberName: string; prescriberRegNo: string | null; prescriberAddress: string | null; on: string; by: string } | null;
};
export type WireH1Register = { period: { from: string; to: string }; rows: WireH1RegisterRow[] };
export async function fetchH1Register(from: string, to: string): Promise<WireH1Register> {
  return api<WireH1Register>("GET", `/pharmacy/registers/h1${qs({ from, to })}`);
}

// ── P7 — the counter's day ──
export type WireCounterSummary = {
  day: string; handedOver: number;
  medianMinutes: { queueToHandover: number | null; claimToHandover: number | null };
  /** Absent for a pharmacist whose own drawer is uncounted (blind count, owner ruling 2026-09-28). */
  billedPaise?: number;
  open: { queued: number; claimed: number; verified: number; picked: number; billed: number };
  declinedLines: number; declinedTop: { reason: string; lines: number }[];
  substitutions: number; cancelled: number; refundedAfterBilling: number; returns: number;
  partlyCheckedLines: number; scheduledHandovers: number;
  /** P14 — absent from an older server. */
  queuedToday?: number; notCollected?: number; scan?: { pickedLines: number; scannedLines: number };
};
export async function fetchCounterSummary(day?: string): Promise<WireCounterSummary> {
  return api<WireCounterSummary>("GET", `/pharmacy/summary${qs({ day })}`);
}

// ── P12 — the leakage triangle ──
export type WireLeakageReport = {
  day: string;
  store: { code: string; name: string };
  dispensed: { lines: number; units: number };
  mismatches: {
    /** P19b — absent from an older server, which only read counter dispenses. */
    source?: "dispense" | "walk_in" | "downtime";
    dispenseId: string | null; dispenseNo: string | null; saleId?: string | null; invoiceNo?: string | null; itemCode: string; batchNo: string;
    issued: number; returned: number; billed: number; credited: number; unbilledUnits: number; unbilledPaise: number;
  }[];
  otherConsumption: { itemCode: string; batchNo: string; units: number; refType: string | null; refId: string | null; actorId: string; actorName?: string; occurredAt: string }[];
  counted: { counts: number; varianceUnits: number; variancePaise: number; lines: { countId: string; itemCode: string; batchNo: string; varianceQty: number; variancePaise: number }[] };
  summary: { unbilledUnits: number; unbilledPaise: number; otherUnits: number; countVarianceUnits: number; countVariancePaise: number };
};
export type LeakageStore = "PHARM-OPD" | "PHARM-RETAIL";
export async function fetchLeakage(day: string, store: LeakageStore = "PHARM-OPD"): Promise<WireLeakageReport> {
  return api<WireLeakageReport>("GET", `/pharmacy/leakage${qs({ day, store })}`);
}

// ── P19 — the walk-in retail counter ──
export type WireRetailLicence = {
  id: string; form20No: string; form21No: string; validFrom: string; validTo: string;
  pharmacistInCharge: string; note: string | null; recordedBy: string; recordedAt: string;
};
export type WireRetailState = {
  storeCode: string; storePresent: boolean;
  state: "no_store" | "missing" | "not_yet_valid" | "lapsed" | "current";
  licence: WireRetailLicence | null; daysLeft: number | null;
};
export type WireRetailShelfEntry = {
  medicineId: string; brandName: string; strengthLabel: string | null; form: string; scheduleFlag: string | null;
  itemId: string; itemCode: string; itemName: string; baseUom: string; available: number; scannedBatchId: string | null;
};
/** `itemId` — the shelf row chosen (#1047): a medicine may have two items, and the one picked is the one sold. */
export type RetailLine = { medicineId: string; itemId?: string; qtyBase: number; batchId?: string };
export type WireRetailPreview = {
  /** Spec #1023 — as on the desk's preview. */
  free?: boolean;
  licence: WireRetailState;
  prescriptionRequired: boolean;
  lines: {
    lineIdx: number; medicineId: string; brandName: string; strengthLabel: string | null; form: string; scheduleFlag: string | null;
    itemId: string; batchId: string; batchNo: string; expiryDate: string | null; qtyBase: number; fefoOverride: boolean;
    /** UX-AUDIT 2026-09-28 — the line's rate, GST (inside the MRP) and amount. Absent from an older server. */
    price?: { unitPaise: number; grossPaise: number; discountPaise: number; taxPaise: number; gstRateBps: number; amountPaise: number };
  }[];
  /** `roundingPaise`: absent from an older server. */
  totals: { grossPaise: number; discountPaise: number; taxPaise: number; roundingPaise?: number; netPayablePaise: number };
  /** OWNER RULINGS 2026-09-30 — as on the desk's preview. Absent from an older server. */
  byTender?: { cash: TenderPayable; digital: TenderPayable };
  /** Owner ruling 2026-10-02 — pharmacy credit this patient holds (absent from an older server). */
  creditAvailablePaise?: number;
  discount?: WireDiscountQuote | null;
  /** Spec #1073 — as on the desk's preview. */
  upiQr?: boolean;
  checks: {
    allergies: { lineIdx: number; substance: string }[];
    interactions: { lineIdx: number; severity: string; note: string }[];
    duplicates: number; partlyCheckedLineIdxs: number[];
  } | null;
};
export type RetailCustomer =
  | { existingId: string }
  | { register: { name: string; sex: "male" | "female" | "other" | "unknown"; ageYears?: number; phone?: string; addressLine?: string }; acknowledgedDuplicates?: boolean };
export type RetailPrescription = {
  prescriberName: string; prescriberRegNo: string; prescriberAddress: string; rxDate: string;
  photo: { mimeType: "image/jpeg" | "image/png" | "application/pdf"; imageBase64: string };
};
export type RetailSaleBody = {
  customer: RetailCustomer; lines: RetailLine[]; prescription?: RetailPrescription;
  tenders: { mode: "cash" | "upi" | "card"; amountPaise: number; refText?: string }[];
  changeGivenPaise?: number;
  /** OWNER RULING 2026-09-30 — the discount; above 10% with its approval, asked for the cart `draftId`. */
  discount?: BillDiscount;
  draftId?: string;
};
export type WireRetailSale = {
  id: string; soldAt: string; soldBy: string; soldByName: string;
  /** P20 — absent from an older server. */
  channel?: "walk_in" | "downtime"; enteredBy?: string; enteredAt?: string; storeCode?: string;
  sheet?: { kitId: string; serial: number; desk: string } | null;
  patient: { id: string; uhid: string; name: string; phone: string | null; registeredHere: boolean };
  invoiceId: string; invoiceNo: string; netPaise: number; scheduled: boolean;
  prescription: { prescriberName: string; prescriberRegNo: string; prescriberAddress: string; rxDate: string; documentId: string | null } | null;
  pharmacistRegNo: string | null;
  /** Spec #1046 D5 — who sold it and their registration then, and the licence it sold under. Absent from an older server. */
  pharmacist?: { name: string; registrationNo: string | null };
  licence?: { form20No: string; form21No: string } | null;
  lines: {
    lineIdx: number; medicineId: string; drugName: string; itemId: string; itemCode: string; itemName: string; batchId: string;
    batchNo: string; expiryDate: string | null; qtyBase: number; baseUom: string; unitPaise: number; scheduleFlag: string | null; fefoOverride: boolean;
    /** Spec #1046 D5 — the maker on the pack. Absent from an older server. */
    manufacturer?: string | null;
    /** P19b — absent from an older server. */
    returnedQtyBase?: number;
  }[];
  /** The bill, one row per drug (loose-MRP ruling). Absent from an older server. */
  billRows?: WireBillRow[] | null;
  /** OWNER RULINGS 2026-09-30 — MRP total, discount and why, GST inside, rounding, collected. Absent from an older server. */
  money?: { grossPaise: number; discountPaise: number; discountReason: string | null; taxPaise: number; roundingPaise: number; netPaise: number } | null;
  /** Spec #1070 — the remark a correction printed on the bill, and when it was last corrected. Absent from an older server. */
  remark?: string | null;
  correctedAt?: string | null;
};
export type WireRetailSaleRow = {
  id: string; soldAt: string; soldBy: string; invoiceId: string; invoiceNo: string; netPaise: number;
  scheduled: boolean; lineCount: number; registeredHere: boolean;
  /** UX-AUDIT 2026-09-28 — who bought it; a restricted customer has no name. Absent from an older server. */
  customer?: { uhid: string; name: string | null; alias: string | null } | null;
  /** P20 — absent from an older server. */
  channel?: "walk_in" | "downtime"; enteredAt?: string; sheet?: { desk: string; serial: number } | null;
};
/** The near-match refusal carries who matched (`duplicate_suspected`). */
export type WireDuplicateCandidate = { id: string; uhid: string; name: string | null; phone: string | null };

/** #638 — an item's saleable batches at the retail store (earliest expiry first) and its shelf, for a manual choice. */
export type WireRetailBatches = { location: string | null; batches: { batchId: string; batchNo: string; expiryDate: string | null; available: number }[] };
export async function fetchRetailBatches(itemId: string): Promise<WireRetailBatches> {
  return api<WireRetailBatches>("GET", `/pharmacy/retail/batches${qs({ itemId })}`);
}
/** #638 — the customer in hand: ACTIVE allergies and the medicines an issued prescription still has them taking. */
export type WireRetailPatientContext = {
  allergies: { substance: string; reaction: string | null; severity: string | null }[];
  currentMedicines: { drug: string; dose: string; frequency: string; durationDays: number | null; issuedAt: string; assumedCurrent: boolean }[];
};
export async function fetchRetailPatientContext(patientId: string): Promise<WireRetailPatientContext> {
  return api<WireRetailPatientContext>("GET", `/pharmacy/retail/patients/${encodeURIComponent(patientId)}/context`);
}

export async function fetchRetailState(): Promise<WireRetailState> {
  return api<WireRetailState>("GET", "/pharmacy/retail/state");
}
export async function searchRetailShelf(q: string): Promise<WireRetailShelfEntry[]> {
  const { items } = await api<{ items: WireRetailShelfEntry[] }>("GET", `/pharmacy/retail/shelf${qs({ q })}`);
  return items;
}
export async function previewRetailSale(body: { patientId?: string; lines: RetailLine[]; discount?: DiscountAsk }): Promise<WireRetailPreview> {
  return api<WireRetailPreview>("POST", "/pharmacy/retail/preview", body);
}
/** OWNER RULING 2026-09-30 — ask for a walk-in discount above 10% on the cart `draftId` (the customer named first). */
export async function askRetailDiscount(body: { draftId: string; patientId?: string; lines: RetailLine[]; discount: DiscountAsk }): Promise<DiscountAskResult> {
  return api<DiscountAskResult>("POST", "/pharmacy/retail/discount-requests", body);
}
export async function sellRetail(body: RetailSaleBody, idempotencyKey: string): Promise<WireRetailSale> {
  return api<WireRetailSale>("POST", "/pharmacy/retail/sales", body, idempotencyKey);
}
/** Spec #1073 D5 — the walk-in cart's UPI QR: the cart `draftId` is held on the shelf while it waits (15 minutes). */
export async function showRetailUpiQr(body: { draftId: string; patientId?: string; lines: RetailLine[]; cashPaise?: number; discount?: BillDiscount }): Promise<WireUpiQrAnswer> {
  return api<WireUpiQrAnswer>("POST", "/pharmacy/retail/upi-qr", body);
}
/** "Received" on the walk-in QR: the sale as it would be sent, without its tenders — the QR's amount (and the split's cash) pays it. */
export async function confirmRetailUpi(
  qrId: string, body: Omit<RetailSaleBody, "tenders" | "changeGivenPaise"> & { refText: string; cashPaise?: number }, idempotencyKey: string,
): Promise<WireRetailSale> {
  return api<WireRetailSale>("POST", `/pharmacy/retail/upi-qr/${qrId}/received`, body, idempotencyKey);
}
/**
 * OWNER RULINGS 0014 / 0017 — the day's walk-in list leaves `netPaise` OFF for a seller whose drawer is still uncounted
 * (billing's `collectionsBlind`); a drawer supervisor, or the seller once counted, gets it.
 */
export type WireRetailSaleListRow = Omit<WireRetailSaleRow, "netPaise"> & { netPaise?: number };
export async function fetchRetailSales(day?: string): Promise<WireRetailSaleListRow[]> {
  const { items } = await api<{ items: WireRetailSaleListRow[] }>("GET", `/pharmacy/retail/sales${qs({ day })}`);
  return items;
}
export async function fetchRetailSale(id: string): Promise<WireRetailSale> {
  return api<WireRetailSale>("GET", `/pharmacy/retail/sales/${id}`);
}
/** P19b — the sale a bill belongs to, when the customer brings the bill back. */
export async function fetchRetailSaleByBill(no: string): Promise<WireRetailSale> {
  return api<WireRetailSale>("GET", `/pharmacy/retail/bill${qs({ no })}`);
}
// ── Spec #1070 — a posted bill's non-money details, corrected without cancelling it ──
export type WireBillCorrection = {
  id: string; actId: string; field: string; oldValue: string | null; newValue: string | null;
  reason: string; correctedBy: string; correctedByName: string; correctedAt: string;
};
export type WireBillForCorrection = {
  invoiceId: string; invoiceNo: string; issuedAt: string; windowClosesAt: string; open: boolean;
  kind: "walk_in" | "downtime" | "counter"; saleId: string | null; dispenseId: string | null; dispenseNo: string | null;
  patient: { id: string; uhid: string; name: string }; scheduled: boolean; soldByNames: string[];
  prescriberEditable: "outside" | "paper" | null;
  prescriber: { name: string; regNo: string | null; address: string | null; rxDate: string | null; doctorId: string | null } | null;
  prescriberNeedsInCharge: boolean; documentId: string | null;
  collector: { name: string; relation: string } | null; remark: string | null; phone: string | null;
  corrections: WireBillCorrection[];
};
export type BillCorrectionBody = {
  reason: string;
  prescriber?: { name?: string; regNo?: string; address?: string; rxDate?: string; doctorId?: string };
  collector?: { name?: string; relation?: string };
  remark?: string;
  phone?: string;
};
/** Either counter's bill, by its number, as the correction sheet shows it. */
export async function fetchBillForCorrection(no: string): Promise<WireBillForCorrection> {
  return api<WireBillForCorrection>("GET", `/pharmacy/bills/correction${qs({ no })}`);
}
export async function correctPharmacyBill(
  invoiceId: string, body: BillCorrectionBody,
): Promise<{ actId: string; corrections: WireBillCorrection[]; message: { id: string | null; skipped: string | null } | null }> {
  return api("POST", `/pharmacy/bills/${encodeURIComponent(invoiceId)}/corrections`, body);
}

/** P19b — a sealed pack of a walk-in sale (or a paper dispense) comes back. */
export async function acceptRetailReturn(
  saleId: string,
  body: { lines: { lineIdx: number; qtyBase: number }[]; sealedIntact: true; reason: string; reasonClass: "mistake" | "genuine" },
  idempotencyKey: string,
): Promise<{ sale: WireRetailSale; creditNoteId: string; creditNoteNo: string; refundApprovalId: string }> {
  return api("POST", `/pharmacy/retail/sales/${saleId}/returns`, body, idempotencyKey);
}
export async function fetchRetailLicences(): Promise<{ items: WireRetailLicence[]; state: WireRetailState }> {
  return api("GET", "/pharmacy/retail/licences");
}
export async function recordRetailLicence(body: {
  form20No: string; form21No: string; validFrom: string; validTo: string; pharmacistInCharge: string; note?: string;
}): Promise<WireRetailLicence> {
  return api<WireRetailLicence>("POST", "/pharmacy/retail/licences", body);
}

// ── P20 — paper dispenses entered after an outage ──
export type CounterStoreCode = "PHARM-OPD" | "PHARM-RETAIL";
export type WireSheetCheck = { valid: boolean; desk: string | null; serial: number | null; kitGeneratedAt: string | null; enteredSaleId: string | null };
export type WirePharmacyStaff = { userId: string; fullName: string; username: string; registered: boolean };
export type WireCounterBatch = { batchId: string; batchNo: string; expiryDate: string | null; onHand: number; available: number; recalled: boolean };
export type PaperDispenseBody = Omit<RetailSaleBody, "lines"> & {
  sheetQr: string; storeCode: CounterStoreCode; occurredAt: string; dispensedBy: string;
  lines: { medicineId: string; qtyBase: number; batchId: string }[];
};

export async function checkDowntimeSheet(qr: string): Promise<WireSheetCheck> {
  return api<WireSheetCheck>("GET", `/pharmacy/downtime/sheet${qs({ qr })}`);
}
export async function fetchPharmacyStaff(): Promise<WirePharmacyStaff[]> {
  const { items } = await api<{ items: WirePharmacyStaff[] }>("GET", "/pharmacy/downtime/staff");
  return items;
}
export async function searchCounterShelf(store: CounterStoreCode, q: string): Promise<WireRetailShelfEntry[]> {
  const { items } = await api<{ items: WireRetailShelfEntry[] }>("GET", `/pharmacy/downtime/shelf${qs({ store, q })}`);
  return items;
}
export async function fetchCounterBatches(store: CounterStoreCode, itemId: string): Promise<WireCounterBatch[]> {
  const { items } = await api<{ items: WireCounterBatch[] }>("GET", `/pharmacy/downtime/batches${qs({ store, itemId })}`);
  return items;
}
export async function previewPaperDispense(body: { storeCode: CounterStoreCode; occurredAt: string; patientId?: string; lines: RetailLine[] }): Promise<WireRetailPreview> {
  return api<WireRetailPreview>("POST", "/pharmacy/downtime/preview", body);
}
export async function enterPaperDispense(body: PaperDispenseBody, idempotencyKey: string): Promise<WireRetailSale> {
  return api<WireRetailSale>("POST", "/pharmacy/downtime/dispenses", body, idempotencyKey);
}
export async function fetchPaperDispenses(): Promise<WireRetailSaleRow[]> {
  const { items } = await api<{ items: WireRetailSaleRow[] }>("GET", "/pharmacy/downtime/dispenses");
  return items;
}

// ── PARITY P1 — the desk prints, keeps a short book, and knows the shift ──
export type WirePharmacyPrintJob = { id: string; document: string; status: string; lastError: string | null; printedAt: string | null; createdAt: string };
/** `relay`: queued to the counter's roll. `browser`: no relay serves the roll — print `fetchDispensePaper` here. */
export type WireSendPaper =
  | { via: "relay"; jobs: WirePharmacyPrintJob[] }
  | { via: "browser"; documents: string[] };
/** Spec #1046 D3 — the bill prints at payment and the labels at hand-over: `documents` narrows the paper; absent, both. */
export type PharmacyPaperDoc = "pharmacy_bill" | "pharmacy_labels";
export async function sendDispensePaper(id: string, reprint = false, documents?: readonly PharmacyPaperDoc[]): Promise<WireSendPaper> {
  return api<WireSendPaper>("POST", `/pharmacy/dispenses/${id}/print`, {
    ...(reprint ? { reprint: true } : {}), ...(documents === undefined ? {} : { documents }),
  });
}
export async function fetchDispensePrintJobs(id: string): Promise<{ jobs: WirePharmacyPrintJob[] }> {
  return api<{ jobs: WirePharmacyPrintJob[] }>("GET", `/pharmacy/dispenses/${id}/print`);
}
/** The bill and the labels, the relay's own rendering, for the browser's print. */
export async function fetchDispensePaper(id: string, documents?: readonly PharmacyPaperDoc[]): Promise<{ html: string; title: string; page: { widthMm: number; heightMm: number | null } }> {
  return api("GET", `/pharmacy/dispenses/${id}/paper${documents === undefined ? "" : `?documents=${documents.join(",")}`}`);
}

export type WireShortBookEntry = {
  id: string; storeResourceId: string; itemId: string | null; drugName: string; qtyWanted: number | null;
  /** `counter` — raised by patients asking (spec #1064), not noted by hand; `reopen` — goods sent back (spec #1067). */
  source: "desk" | "agent" | "reorder" | "counter" | "reopen"; dispenseId: string | null; notedBy: string; notedAt: string;
  resolvedAt: string | null; resolvedBy: string | null; resolution: string | null;
  /** Spec #1064 — times asked for while open, and the quantity in all (base units). Absent from an older server. */
  askedCount?: number; askedQtyBase?: number;
  /** #1064 follow-up — the counter's store the row is open at (the list read carries it). */
  storeCode?: string;
  /** On the list read only. */
  notedByName?: string | null;
  /**
   * Spec #1067 — on order with a sent PO (its number on the list read); received so far, and what is still wanted
   * (null when no quantity is known); the closed row a reopened one came from. Absent from an older server.
   */
  purchaseOrderId?: string | null; poNo?: string | null; onOrderAt?: string | null;
  receivedBase?: number; stillWantedBase?: number | null; reopenedFrom?: string | null;
};
export async function fetchShortBook(): Promise<{ entries: WireShortBookEntry[] }> {
  return api<{ entries: WireShortBookEntry[] }>("GET", "/pharmacy/short-book");
}
export async function noteShortBook(input: {
  itemId?: string; drugName: string; qtyWanted?: number; source: "desk" | "agent" | "reorder"; dispenseId?: string;
}): Promise<{ entry: WireShortBookEntry; created: boolean }> {
  return api<{ entry: WireShortBookEntry; created: boolean }>("POST", "/pharmacy/short-book", input);
}
/**
 * Spec #1064 — the walk-in counter's "Note as asked for": the shelf row's item (a search with no stock, or a short
 * line), or the name as typed (a search that found nothing). The server records the demand and, for an item, raises
 * the short book.
 */
export type AskedForBody = {
  source: "counter_search" | "counter_short"; itemId?: string; medicineId?: string; typedName?: string; qtyBase: number;
};
export type WireAskedFor = {
  demand: { id: string; itemId: string | null; typedName: string | null; qtyAskedBase: number; source: string };
  shortBook: { created: boolean; entry: WireShortBookEntry } | null;
};
/** One `idempotencyKey` per press, kept for a retry: the server answers a replay with the first note. */
export async function noteAskedFor(body: AskedForBody, idempotencyKey: string): Promise<WireAskedFor> {
  return api<WireAskedFor>("POST", "/pharmacy/retail/asked-for", body, idempotencyKey);
}
export async function resolveShortBook(id: string, resolution: "ordered" | "received" | "dismissed"): Promise<WireShortBookEntry> {
  return api<WireShortBookEntry>("POST", `/pharmacy/short-book/${id}/resolve`, { resolution });
}

export type WireMyShift = {
  /** `takenPaise` / `byMode` are absent while the drawer is uncounted (blind count, owner ruling 2026-09-28). */
  day: string; handedOver: number; takenPaise?: number; byMode?: { cash: number; upi: number; card: number };
  receipts: number; returns: number; refunds: number;
  /** `expectedCashPaise` is absent before the count unless the reader supervises drawers (blind count, owner ruling 2026-09-28). */
  drawer: { status: string; openingFloatPaise: number; expectedCashPaise?: number } | null;
  /** Spec #1073 D7 — today's UPI QRs I showed that were voided or lapsed: check the UPI app for each. Absent from an older server. */
  upiNotConfirmed?: { id: string; label: string; status: "voided" | "lapsed"; raisedAt: string }[];
};
export async function fetchMyShift(): Promise<WireMyShift> {
  return api<WireMyShift>("GET", "/pharmacy/summary/mine");
}

/** PHARMACY P6 — the pharmacy's copy of a controlled prescription, filed on the patient's record; the hand-over names it. */
export async function captureRetainedPrescription(id: string, photo: { mimeType: string; imageBase64: string }): Promise<{ documentId: string }> {
  return api("POST", `/pharmacy/dispenses/${id}/retained-prescription`, { photo });
}

// ── 2026-09-30 — dispense from a paper prescription at the desk (`paper-rx.ts`) ──
export type WirePaperRxContext = {
  patient: { id: string; uhid: string; name: string | null };
  rxDate: string;
  /** `pharmacy`: the desk's own no-fee visit (2026-09-30), not a consultation. */
  visits: { encounterId: string; visitNo: string; doctorId: string | null; doctorName: string | null; hasPrescription: boolean; pharmacy?: boolean }[];
  doctors: { id: string; displayName: string; registrationNo: string | null; departmentId?: string | null; departmentName?: string | null }[];
};

/** Owner ruling 2026-10-02 — the desk's settings (`GET/PUT /pharmacy/settings`): quick desk mode. */
export type WirePharmacySettings = { quickDesk: boolean; updatedBy: string | null; updatedAt: string | null };
export async function fetchPharmacySettings(): Promise<WirePharmacySettings> {
  const { settings } = await api<{ settings: WirePharmacySettings }>("GET", "/pharmacy/settings");
  return settings;
}
export async function savePharmacySettings(patch: { quickDesk: boolean }): Promise<WirePharmacySettings> {
  const { settings } = await api<{ settings: WirePharmacySettings }>("PUT", "/pharmacy/settings", patch);
  return settings;
}
export type PaperRxLine = { itemId: string; qtyBase: number; dose?: string; frequency?: string; durationDays?: number | null };
export type PaperRxBody = {
  patientId: string; doctorId?: string; rxDate: string;
  /** 2026-09-30 (owner) — an OUTSIDE doctor's paper: name; registration number and address for H/H1. */
  outside?: { name: string; registrationNo: string | null; address: string | null };
  photo?: { mimeType: string; imageBase64: string };
  lines: PaperRxLine[];
};
export async function fetchPaperRxContext(patientId: string, rxDate: string): Promise<WirePaperRxContext> {
  return api<WirePaperRxContext>("GET", `/pharmacy/paper-rx/context${qs({ patientId, rxDate })}`);
}
export async function searchPaperRxShelf(q: string): Promise<WireRetailShelfEntry[]> {
  const { items } = await api<{ items: WireRetailShelfEntry[] }>("GET", `/pharmacy/paper-rx/shelf${qs({ q })}`);
  return items;
}
export async function enterPaperRx(body: PaperRxBody, idempotencyKey: string): Promise<WireDispense> {
  return api<WireDispense>("POST", "/pharmacy/paper-rx", body, idempotencyKey);
}
