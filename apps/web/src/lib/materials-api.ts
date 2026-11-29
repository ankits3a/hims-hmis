import { api, ApiError } from "./api";
import en from "../locales/en.json";

/**
 * PLAN 14 T9 — the materials wire contract, transcribed from `materials.controller.ts` exactly as
 * `formulary-api.ts` and `membership-api.ts` transcribe theirs: this file DESCRIBES what those
 * routes ship and never re-derives or widens it.
 *
 * ═══ MONEY IS INTEGER PAISE AND QUANTITIES ARE INTEGER BASE UNITS, ALL THE WAY TO THE INPUT ═══
 *
 * DD7 holds on this side of the wire too. `mrpPaise` and `unitCostPaise` are integers; `qtyInUom`
 * is an integer of the pack the storekeeper picked and `qtyBase` never crosses the wire on the way
 * IN at all — the server computes it, once, from the item's own UoM table (A2). A screen that did
 * the multiplication itself would be a second place a multiplier lives.
 *
 * ═══ `bank.accountNo` IS ALWAYS ALREADY MASKED ═══
 *
 * Every vendor read route masks it server-side (T4, A7). The type below says `accountNo: string`
 * because that is what arrives — `"••••9012"` — and there is deliberately no client-side masking
 * helper, because a client that could mask is a client somebody will one day ask to unmask.
 */

export type WireItem = {
  id: string; code: string; name: string; class: string;
  formularyMedicineId: string | null;
  hsnCode: string | null; gstRateBps: number | null;
  baseUom: string; batchTracked: boolean; serialTracked: boolean;
  storageClass: string; shelfLifeDays: number | null;
  abcClass: string | null; vedClass: string | null; active: boolean;
  /** GAP CLOSURE A2 — the marketer, the usual lead time, and the NABH safety flags. Absent from an older server. */
  manufacturer?: string | null; marketedBy?: string | null; leadTimeDays?: number | null; lasa?: boolean; highAlert?: boolean;
  mfgLicenceNo?: string | null; pharmacopoeia?: string | null; lasaNote?: string | null; storageMaxC?: number | null;
  /** PHARMACY P6 — set once the item was merged into another (it is then inactive for ever). */
  mergedIntoItemId?: string | null;
};

export type WireItemUom = {
  id: string; itemId: string; uom: string; toBaseMultiplier: number;
  isPurchaseUom: boolean; isIssueUom: boolean;
};

export type WireItemDetail = WireItem & {
  uoms: WireItemUom[]; barcodes: { id: string; code: string; packUom: string }[];
  /** GAP CLOSURE A2 — a drug's formulary medicine and its schedule (the catalogue owns it). Absent from an older server. */
  medicineName?: string | null; scheduleFlag?: string | null;
};

/** MASKED. See the header — `accountNo` is `"••••9012"`, and there is no unmasked shape here. */
export type WireVendor = {
  id: string; code: string; legalName: string; tradeName: string | null;
  gstin: string | null; pan: string | null; msmeClass: string | null;
  paymentTermsDays: number | null; classFlags: Record<string, boolean>;
  bank: { accountNo: string; ifsc?: string; bankName?: string } | null;
  firstPaymentAllowedAt: string | null;
  status: "draft" | "active" | "suspended" | "blacklisted";
  blacklistUntil: string | null; blacklistReason: string | null;
};

export type WireVendorDocument = {
  id: string; vendorId: string; type: string; number: string;
  validFrom: string | null; validTo: string | null;
};

export type WireStore = { id: string; code: string; name: string; status: string };

export type WireGrnLine = {
  id: string; itemId: string; uom: string; qtyInUom: number; qtyBase: number;
  batchNo: string | null; mfgDate: string | null; expiryDate: string | null;
  mrpPaise: number | null; mrpUom: string | null; unitCostPaise: number;
  freeGoods: boolean; qtyAcceptedBase: number; qtyRejectedBase: number;
  /** The RULE CODE that fired, rendered through its locale string — never shown raw (DD16). */
  rejectReason: string | null;
  nearExpiry: boolean; batchId: string | null;
  /** #1047 — the batch is on the shelf at another MRP: the post waits for the MRP approval. Absent from an older server. */
  mrpRevised?: boolean;
  /** #1047 / 0093 — the cost is an estimate (opening stock with no rate). */
  estimatedCost?: boolean;
};

export type WireGrn = {
  id: string; grnNo: string; vendorId: string; source: string;
  challanNo: string; challanDate: string; invoiceNo: string | null;
  storeResourceId: string; status: string;
  capturedBy: string; qcBy: string | null; postedAt: string | null; approvalId: string | null;
  lines: WireGrnLine[];
  /** #1047 — the supplier invoice's date, the MRP-revision approval, and a cancel's reason. Absent from an older server. */
  invoiceDate?: string | null; mrpApprovalId?: string | null; cancelReason?: string | null;
  /** The list's (walk 2026-11-13): the supplier's name and the value at cost before GST. Absent from the detail read. */
  vendorName?: string; valuePaise?: number;
};

export type WireExpiringBatch = {
  batchId: string; itemId: string; batchNo: string; expiryDate: string;
  daysRemaining: number; qtyOnHandTotal: number;
};

export type WireTransfer = {
  id: string; fromResourceId: string; toResourceId: string; status: string;
  issuedAt: string; receivedAt: string | null;
  lines: { id: string; batchId: string; qtyIssued: number; qtyReceived: number | null; discrepancyReason: string | null }[];
};

export type CaptureLineInput = {
  itemId: string; uom: string; qtyInUom: number;
  batchNo?: string | null; mfgDate?: string | null; expiryDate?: string | null;
  mrpPaise?: number | null; mrpUom?: string | null;
  unitCostPaise: number; freeGoods?: boolean;
  /** #1061 — why a line is priced more than 2% above its reference; the server refuses such a line without one. */
  priceReason?: { code: string; text?: string | null };
};

// ─────────────────────────────── items ───────────────────────────────

export async function fetchItems(q: { search?: string; class?: string } = {}): Promise<WireItem[]> {
  const params = new URLSearchParams();
  if (q.search !== undefined && q.search !== "") params.set("search", q.search);
  if (q.class !== undefined && q.class !== "") params.set("class", q.class);
  const qs = params.toString();
  const { items } = await api<{ items: WireItem[] }>("GET", `/materials/items${qs === "" ? "" : `?${qs}`}`);
  return items;
}

export async function fetchItem(id: string): Promise<WireItemDetail> {
  const { item } = await api<{ item: WireItemDetail }>("GET", `/materials/items/${id}`);
  return item;
}

export type CreateItemInput = {
  code: string; name: string; class: string; baseUom: string; batchTracked: boolean;
  formularyMedicineId?: string | null; hsnCode?: string | null; gstRateBps?: number | null;
  shelfLifeDays?: number | null; storageClass?: string;
  manufacturer?: string | null; marketedBy?: string | null; leadTimeDays?: number | null; lasa?: boolean; highAlert?: boolean;
  mfgLicenceNo?: string | null; pharmacopoeia?: string | null; lasaNote?: string | null; storageMaxC?: number | null;
  uoms?: { uom: string; toBaseMultiplier: number }[];
};

export async function createItem(input: CreateItemInput): Promise<{ itemId: string }> {
  return api<{ itemId: string }>("POST", "/materials/items", input);
}

export async function patchItem(id: string, patch: Partial<CreateItemInput> & { active?: boolean }): Promise<void> {
  await api<{ ok: true }>("PATCH", `/materials/items/${id}`, patch);
}

// ─────────────────────────────── vendors ───────────────────────────────

export async function fetchVendors(q: { search?: string; status?: string } = {}): Promise<WireVendor[]> {
  const params = new URLSearchParams();
  if (q.search !== undefined && q.search !== "") params.set("search", q.search);
  if (q.status !== undefined && q.status !== "") params.set("status", q.status);
  const qs = params.toString();
  const { vendors } = await api<{ vendors: WireVendor[] }>("GET", `/materials/vendors${qs === "" ? "" : `?${qs}`}`);
  return vendors;
}

export async function fetchVendor(id: string): Promise<{ vendor: WireVendor; documents: WireVendorDocument[] }> {
  return api<{ vendor: WireVendor; documents: WireVendorDocument[] }>("GET", `/materials/vendors/${id}`);
}

/** WALK FINDING 2026-09-29 — what a near-expiry approval is about: the GRN, its supplier and its short-dated lines. */
export type WireNearExpiryView = {
  grnId: string; grnNo: string; vendorName: string; challanNo: string; invoiceNo: string | null;
  lines: { itemCode: string; itemName: string; batchNo: string | null; expiryDate: string | null; daysLeft: number | null; qtyBase: number; baseUom: string }[];
};
export async function fetchNearExpiryView(grnId: string): Promise<WireNearExpiryView> {
  return api<WireNearExpiryView>("GET", `/materials/grns/${grnId}/near-expiry`);
}

/** A supplier's bank changes, account numbers MASKED (the server never sends the new one on this read). */
export type WireBankChange = { id: string; vendorId: string; oldMasked: string | null; newMasked: string; status: string };
export async function fetchBankChanges(vendorId: string): Promise<WireBankChange[]> {
  const { changes } = await api<{ changes: WireBankChange[] }>("GET", `/materials/vendors/${vendorId}/bank-changes`);
  return changes;
}

export async function createVendor(input: {
  code: string; legalName: string; tradeName?: string | null;
  gstin?: string | null; pan?: string | null; paymentTermsDays?: number | null;
  classFlags?: Record<string, boolean>;
}): Promise<{ vendorId: string }> {
  return api<{ vendorId: string }>("POST", "/materials/vendors", input);
}

export async function addVendorDocument(vendorId: string, input: {
  type: string; number: string; validFrom?: string | null; validTo?: string | null;
}): Promise<{ documentId: string }> {
  return api<{ documentId: string }>("POST", `/materials/vendors/${vendorId}/documents`, input);
}

export async function activateVendor(vendorId: string): Promise<void> {
  await api<{ ok: true }>("POST", `/materials/vendors/${vendorId}/activate`, {});
}
export async function suspendVendor(vendorId: string, reason: string): Promise<void> {
  await api<{ ok: true }>("POST", `/materials/vendors/${vendorId}/suspend`, { reason });
}
export async function reinstateVendor(vendorId: string): Promise<void> {
  await api<{ ok: true }>("POST", `/materials/vendors/${vendorId}/reinstate`, {});
}
export async function blacklistVendor(vendorId: string, reason: string): Promise<{ blacklistUntil: string }> {
  return api<{ blacklistUntil: string }>("POST", `/materials/vendors/${vendorId}/blacklist`, { reason });
}

// ─────────────────────────────── stores, stock, the GRN gate ───────────────────────────────

export async function fetchStores(): Promise<WireStore[]> {
  const { stores } = await api<{ stores: WireStore[] }>("GET", "/materials/stores");
  return stores;
}

export async function fetchGrns(): Promise<WireGrn[]> {
  const { grns } = await api<{ grns: WireGrn[] }>("GET", "/materials/grns");
  return grns;
}

export async function fetchGrn(id: string): Promise<WireGrn> {
  const { grn } = await api<{ grn: WireGrn }>("GET", `/materials/grns/${id}`);
  return grn;
}

/**
 * OWNER RULING 2026-09-30 — the stores' settings. `grnQcNeedsSecondPerson` off (the default) lets the
 * person who captured a GRN check and post it; on, the server refuses them (`grn_same_person`).
 */
export type WireMaterialsSettings = { grnQcNeedsSecondPerson: boolean; updatedBy: string | null; updatedAt: string | null };

export async function fetchMaterialsSettings(): Promise<WireMaterialsSettings> {
  const { settings } = await api<{ settings: WireMaterialsSettings }>("GET", "/materials/settings");
  return settings;
}

export async function saveMaterialsSettings(patch: { grnQcNeedsSecondPerson: boolean }): Promise<WireMaterialsSettings> {
  const { settings } = await api<{ settings: WireMaterialsSettings }>("PUT", "/materials/settings", patch);
  return settings;
}

export async function captureGrn(input: {
  vendorId: string; source: string; storeResourceId: string;
  challanNo: string; challanDate: string; invoiceNo?: string | null;
  /** PARITY P2 — receive against this purchase order. */
  purchaseOrderId?: string;
  lines: CaptureLineInput[];
}): Promise<{ grnId: string; grnNo: string }> {
  return api<{ grnId: string; grnNo: string }>("POST", "/materials/grns", input);
}

export async function runGrnQc(grnId: string): Promise<{ status: string; verdicts: { grnLineId: string; verdict: string; rule?: string }[] }> {
  return api<{ status: string; verdicts: { grnLineId: string; verdict: string; rule?: string }[] }>(
    "POST", `/materials/grns/${grnId}/qc`, {},
  );
}

export async function requestNearExpiry(grnId: string, note?: string): Promise<{ approvalId: string }> {
  return api<{ approvalId: string }>("POST", `/materials/grns/${grnId}/near-expiry-request`, { note });
}

/** #1047 — ask the materials head to approve a batch's new MRP (a line held as `mrp_revised`). */
export async function requestMrpRevision(grnId: string, note?: string): Promise<{ approvalId: string }> {
  return api<{ approvalId: string }>("POST", `/materials/grns/${grnId}/mrp-revision-request`, { note });
}

/** #1047 — cancel a captured GRN before it posts, with the reason. */
export async function cancelGrn(grnId: string, reason: string): Promise<{ grnId: string; grnNo: string; status: "cancelled" }> {
  return api("POST", `/materials/grns/${grnId}/cancel`, { reason });
}

/** #1047 — what an MRP-revision approval is about: each batch's MRP on the books and the delivery's. */
export type WireMrpRevisionView = {
  grnId: string; grnNo: string; vendorName: string; challanNo: string; invoiceNo: string | null;
  lines: {
    itemCode: string; itemName: string; batchNo: string | null; expiryDate: string | null; qtyBase: number; baseUom: string;
    current: { mrpPaise: number | null; mrpUom: string | null } | null; incoming: { mrpPaise: number | null; mrpUom: string | null };
  }[];
};
export async function fetchMrpRevisionView(grnId: string): Promise<WireMrpRevisionView> {
  return api<WireMrpRevisionView>("GET", `/materials/grns/${grnId}/mrp-revision`);
}

/** #1047 — correct a pack in place (`strip10` was really `strip15`); refused while anything counts in it. */
export async function replaceItemUom(itemId: string, input: { fromUom: string; uom: string; toBaseMultiplier: number }): Promise<{ itemUomId: string; repointed: string[] }> {
  return api("POST", `/materials/items/${encodeURIComponent(itemId)}/uoms/replace`, input);
}

/** #1047 — a supplier's credit note without a return. */
export const STANDALONE_CREDIT_KINDS = ["rate_difference", "scheme", "breakage", "other"] as const;
export type StandaloneCreditKind = (typeof STANDALONE_CREDIT_KINDS)[number];
export type WireStandaloneCredit = {
  id: string; creditNo: string; vendorId: string; vendorCode: string; vendorName: string; kind: StandaloneCreditKind;
  vendorCreditNoteNo: string; creditNoteDate: string; taxablePaise: number; gstPaise: number; amountPaise: number; interState: boolean;
  note: string | null; status: "accepted" | "cancelled"; recordedAt: string; cancelReason: string | null;
  /** #1072 — the rate claim it answers (absent from an older server). */
  claimId?: string | null; settledBillPaise?: number;
};
export async function recordStandaloneCredit(input: {
  vendorId: string; kind: StandaloneCreditKind; vendorCreditNoteNo: string; creditNoteDate: string; taxablePaise: number; gstPaise: number;
  interState?: boolean; note?: string | null;
  /** #1072 — a rate-difference note against a sent rate claim. */
  claimId?: string | null;
}): Promise<{ creditNoteId: string; creditNo: string; amountPaise: number }> {
  return api("POST", "/materials/supplier-credits", input);
}
export async function fetchStandaloneCredits(): Promise<WireStandaloneCredit[]> {
  return (await api<{ credits: WireStandaloneCredit[] }>("GET", "/materials/supplier-credits")).credits;
}
export async function cancelStandaloneCredit(id: string, reason: string): Promise<{ ok: true }> {
  return api("POST", `/materials/supplier-credits/${encodeURIComponent(id)}/cancel`, { reason });
}

// ── #1072 (ruling 0103) — the supplier rate claim (`modules/materials/rate-claims.ts`) ──
export const RATE_CLAIM_DROP_REASONS = ["contract_out_of_date", "supplier_disputes", "other"] as const;
export type RateClaimDropReason = (typeof RATE_CLAIM_DROP_REASONS)[number];
export type RateClaimStatus = "draft" | "sent" | "part_credited" | "credited" | "dropped";
export type WireRateClaim = {
  id: string; billId: string; billNo: string; vendorBillNo: string; billDate: string; billStatus: string; billTotalPaise: number;
  vendorId: string; vendorCode: string; vendorName: string; vendorGstin: string | null; status: RateClaimStatus; interState: boolean;
  excessPaise: number; gstPaise: number; totalPaise: number; creditedPaise: number; openPaise: number;
  sentAt: string | null; sentBy: string | null; droppedAt: string | null; droppedBy: string | null;
  dropReasonCode: RateClaimDropReason | null; dropReason: string | null; createdAt: string;
};
export type WireRateClaimLine = {
  id: string; grnId: string; grnNo: string; itemId: string; itemCode: string; itemName: string; hsnCode: string | null;
  uom: string; multiplier: number; qtyPacks: number; freeBase: number; baseQty: number; billedPerBase: number; contractPerBase: number;
  billedPaise: number; contractPaise: number; excessPaise: number; gstRateBps: number; gstPaise: number;
  contract: { rateId: string; ratePaise: number; multiplier: number; discountBps: number; schemeBuy: number | null; schemeFree: number | null };
};
export type WireRateClaimView = WireRateClaim & {
  grnNos: string[]; lines: WireRateClaimLine[]; names: Record<string, string>;
  credits: { id: string; creditNo: string; vendorCreditNoteNo: string; creditNoteDate: string; amountPaise: number; settledBillPaise: number; status: string }[];
};
export async function fetchRateClaims(filter: { vendorId?: string; status?: RateClaimStatus[] } = {}): Promise<WireRateClaim[]> {
  const q = new URLSearchParams();
  if (filter.vendorId !== undefined) q.set("vendorId", filter.vendorId);
  for (const s of filter.status ?? []) q.append("status", s);
  const qs = q.toString();
  return (await api<{ claims: WireRateClaim[] }>("GET", `/materials/rate-claims${qs === "" ? "" : `?${qs}`}`)).claims;
}
export async function fetchRateClaim(id: string): Promise<WireRateClaimView> {
  return (await api<{ claim: WireRateClaimView }>("GET", `/materials/rate-claims/${encodeURIComponent(id)}`)).claim;
}
export async function sendRateClaim(id: string): Promise<WireRateClaimView> {
  return (await api<{ claim: WireRateClaimView }>("POST", `/materials/rate-claims/${encodeURIComponent(id)}/send`, {})).claim;
}
export async function dropRateClaim(id: string, reason: { code: RateClaimDropReason; text?: string | null }): Promise<WireRateClaimView> {
  return (await api<{ claim: WireRateClaimView }>("POST", `/materials/rate-claims/${encodeURIComponent(id)}/drop`, reason)).claim;
}

export async function postGrn(grnId: string): Promise<{ status: string; ledgerEntryIds: string[] }> {
  return api<{ status: string; ledgerEntryIds: string[] }>("POST", `/materials/grns/${grnId}/post`, {});
}

export async function fetchExpiring(): Promise<WireExpiringBatch[]> {
  const { batches } = await api<{ batches: WireExpiringBatch[] }>("GET", "/materials/expiring");
  return batches;
}

// ── the transfer screen (2026-09-17) ──
export type WireTransferView = {
  id: string; ref: string; status: "in_transit" | "received" | "discrepancy"; note: string | null;
  from: { id: string; code: string; name: string }; to: { id: string; code: string; name: string };
  issuedBy: { id: string; name: string }; issuedAt: string;
  receivedBy: { id: string; name: string } | null; receivedAt: string | null;
  lines: {
    id: string; itemId: string; itemCode: string; itemName: string; baseUom: string;
    batchId: string; batchNo: string; expiryDate: string | null;
    qtyIssued: number; qtyReceived: number | null; discrepancyReason: string | null;
  }[];
};
export async function fetchTransferWorklist(storeId?: string): Promise<{ awaiting: WireTransferView[]; recent: WireTransferView[] }> {
  const q = storeId === undefined || storeId === "" ? "" : `?${new URLSearchParams({ storeId }).toString()}`;
  return api<{ awaiting: WireTransferView[]; recent: WireTransferView[] }>("GET", `/materials/transfers/worklist${q}`);
}
/** Walk 2026-11-13 — what an item holds on hand over every store and batch (the item master's retire asks with it). */
export async function fetchOnHand(itemId: string): Promise<number> {
  const { balances } = await api<{ balances: { qtyOnHand: number }[] }>(
    "GET", `/materials/stock/balances?${new URLSearchParams({ itemId }).toString()}`,
  );
  return balances.reduce((sum, b) => sum + b.qtyOnHand, 0);
}
/** What a store can give of an item now: on hand, less reserved and frozen, over every batch. */
export async function fetchAvailableAt(resourceId: string, itemId: string): Promise<number> {
  const { balances } = await api<{ balances: { qtyOnHand: number; qtyReserved: number; qtyFrozen: number }[] }>(
    "GET", `/materials/stock/balances?${new URLSearchParams({ resourceId, itemId }).toString()}`,
  );
  return balances.reduce((sum, b) => sum + Math.max(0, b.qtyOnHand - b.qtyReserved - b.qtyFrozen), 0);
}
export async function issueTransfer(input: {
  fromResourceId: string; toResourceId: string; note?: string; lines: { itemId: string; qtyBase: number }[];
}): Promise<{ transferId: string; lines: { transferLineId: string; batchId: string; qtyIssued: number }[] }> {
  return api("POST", "/materials/transfers", input);
}
export async function receiveTransfer(
  transferId: string, lines: { lineId: string; qtyReceived: number }[],
): Promise<{ status: string; shortfalls: { transferLineId: string; qtyShort: number }[] }> {
  return api("POST", `/materials/transfers/${transferId}/receive`, { lines });
}

export async function fetchDiscrepancies(): Promise<WireTransfer[]> {
  const { transfers } = await api<{ transfers: WireTransfer[] }>("GET", "/materials/transfers/discrepancies");
  return transfers;
}

/**
 * The server's own message, never a client-side re-derivation.
 *
 * `materials.controller.ts` maps every `MaterialsError` — and, since finding F13, every
 * `ApprovalError` — to a 4xx carrying `{ message, code }`. The screen shows the MESSAGE, which is
 * the sentence the module wrote about its own refusal; a client that rebuilt the sentence from the
 * code would be a second copy of the error catalogue (§2.54), and it would drift.
 */
export function materialsErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const body = e.body as { message?: unknown; code?: string } | null;
    return messageText(body?.message) ?? body?.code ?? e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * 2026-10-03 — a field the server refuses (a 400 from zod) carries `message` as a LIST of issues
 * ({ path, message, … }), not a sentence. Handed to React as it was, that list crashed the whole vendor
 * sheet (React error #31) and took its buttons with it. Whatever the server sends, a screen gets a string.
 */
export function messageText(message: unknown): string | null {
  if (typeof message === "string") return message;
  if (Array.isArray(message)) {
    const parts = message.map((m) => {
      if (typeof m === "string") return m;
      if (m !== null && typeof m === "object") {
        const issue = m as { path?: unknown; message?: unknown };
        const where = Array.isArray(issue.path) && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
        return `${where}${typeof issue.message === "string" ? issue.message : JSON.stringify(m)}`;
      }
      return String(m);
    });
    return parts.length === 0 ? null : parts.join("; ");
  }
  return null;
}

/** The refusal's CODE, for a screen that needs to render a locale string rather than the message. */
export function materialsErrorCode(e: unknown): string | null {
  if (e instanceof ApiError) {
    const body = e.body as { code?: string } | null;
    return body?.code ?? null;
  }
  return null;
}

/**
 * ═══ CLOSE REVIEW m6 — WHAT A SCREEN ACTUALLY SHOWS: THE LOCALE STRING, THEN THE MESSAGE ═══
 *
 * `materialsErrorCode` shipped with the docstring above — *"for a screen that needs to render a
 * locale string"* — and **no screen called it.** All three rendered `materialsErrorMessage`, which
 * is the server's sentence and the server's sentence is English. So a Hindi storekeeper got a Hindi
 * form, Hindi buttons, Hindi QC verdicts (`materialsGrn.rule_*`, thirteen keys, both locales — that
 * half was done right), and then an English sentence at the only moment the screen has something
 * urgent to say. T9's acceptance asked for the locale string.
 *
 * The order here is deliberate and it is NOT a fallback chain bolted on for safety:
 *
 *   · **The CODE first**, through `materialsErrors.<code>` — 24 keys, one per member of
 *     `MaterialsErrorCode`, in `en.json` and `hi.json`. This is the sentence a user reads.
 *   · **The server's MESSAGE second**, for anything with no key: an `ApprovalError`, a
 *     `ResourceError` (which only became mappable at all in this same remediation, M1), a
 *     validation refusal from the pipe. A wrong-language sentence beats a blank box or a raw code.
 *
 * Membership is tested against the IMPORTED `en.json` rather than i18next's missing-key behaviour,
 * which is configuration and can change under us. `i18n.test.ts` already asserts `hi` mirrors `en`
 * key-for-key, so one check covers both locales; **`apps/core/src/modules/materials/errors.test.ts`**
 * ("m6: every declared code has a sentence in BOTH locales") then asserts this block against the
 * module's union in both directions, so a code added in `apps/core` cannot reach a screen with no
 * sentence to show for it, and a stale sentence cannot outlive its code.
 *
 * **SECOND-PASS FINDING F2 — that sentence originally named `materials-errors-parity.test.ts`, and
 * no such file exists.** The property was guarded all along, by the file named above; only the
 * citation was invented. It is recorded rather than quietly corrected because of where it happened:
 * this is §2.122's defect — a claim about the test suite, in the file the test would guard —
 * committed **inside the remediation for §2.122**, by the session that wrote the lesson. The
 * mechanical form that entry prescribes (`grep` the sources for every `*.test.ts` string and `find`
 * each one repo-wide) was run against `apps/core/src/modules/materials` and found nothing, because
 * this file is in `apps/web`. **A census scoped to where the defect last appeared is not a census.**
 */
export function materialsErrorText(e: unknown, t: (key: string) => string): string {
  const code = materialsErrorCode(e);
  if (code !== null && Object.prototype.hasOwnProperty.call(en.materialsErrors, code)) {
    return t(`materialsErrors.${code}`);
  }
  return materialsErrorMessage(e);
}

// ── Plan 14c, first slice — blind counts ──
export type WireCountHeader = {
  id: string; storeResourceId: string; storeCode: string; storeName: string;
  status: "counting" | "submitted" | "closed" | "cancelled";
  scheduledBy: string; counterUserId: string; counterName: string;
  recountOf: string | null; recountId: string | null;
  frozenAt: string; countedAt: string | null; submittedAt: string | null;
  closedBy: string | null; closedAt: string | null; closeNote: string | null;
  cancelledBy: string | null; cancelledAt: string | null; cancelReason: string | null;
};
export type WireCountReviewLine = {
  lineId: string; itemId: string; itemCode: string; itemName: string; baseUom: string;
  batchId: string; batchNo: string; expiryDate: string | null;
  systemQty: number; countedQty: number | null; movedQty: number | null;
  varianceQty: number | null; variancePaise: number | null; flag: "match" | "variance" | "recount" | null;
};
export type WireCountReview = WireCountHeader & {
  lines: WireCountReviewLine[];
  totals: { lines: number; matched: number; variances: number; recounts: number; netVariancePaise: number };
};
export type WireCountSheet = {
  id: string; storeCode: string; storeName: string; frozenAt: string;
  lines: { lineId: string; itemCode: string; itemName: string; baseUom: string; batchNo: string; expiryDate: string | null }[];
};

export async function scheduleCount(storeResourceId: string): Promise<WireCountHeader> {
  return api<WireCountHeader>("POST", "/materials/counts", { storeResourceId });
}
export async function fetchCounts(): Promise<WireCountHeader[]> {
  return (await api<{ items: WireCountHeader[] }>("GET", "/materials/counts")).items;
}
export async function fetchMyCounts(): Promise<WireCountHeader[]> {
  return (await api<{ items: WireCountHeader[] }>("GET", "/materials/counts/mine")).items;
}
export async function fetchCount(id: string): Promise<WireCountReview> {
  return api<WireCountReview>("GET", `/materials/counts/${encodeURIComponent(id)}`);
}
export async function fetchCountSheet(id: string): Promise<WireCountSheet> {
  return api<WireCountSheet>("GET", `/materials/counts/${encodeURIComponent(id)}/sheet`);
}
export async function submitCount(id: string, body: { countedAt: string; lines: { lineId: string; countedQty: number }[] }): Promise<WireCountHeader> {
  return api<WireCountHeader>("POST", `/materials/counts/${encodeURIComponent(id)}/submit`, body);
}
export async function closeCount(id: string, note: string): Promise<WireCountHeader> {
  return api<WireCountHeader>("POST", `/materials/counts/${encodeURIComponent(id)}/close`, { note });
}
export async function cancelCount(id: string, reason: string): Promise<WireCountHeader> {
  return api<WireCountHeader>("POST", `/materials/counts/${encodeURIComponent(id)}/cancel`, { reason });
}

// ── Plan 14c, second slice — booking a count's variance with a second key ──
export type AdjustmentReason = "shrinkage" | "damage" | "expiry" | "entry_error" | "found";
export type WireAdjustment = {
  id: string; countId: string; countLineId: string; batchId: string; batchNo: string; itemId: string; itemCode: string;
  qtyDelta: number; valuePaise: number; reasonCode: AdjustmentReason; note: string | null;
  approvalId: string; approvalStatus: string; status: "requested" | "posted" | "refused";
  requestedBy: string; requestedAt: string; postedAt: string | null; ledgerEntryId: string | null;
};
export async function requestAdjustment(countId: string, body: { lines: { lineId: string; reasonCode: AdjustmentReason }[]; note?: string }): Promise<{ approvalId: string; adjustments: WireAdjustment[] }> {
  return api("POST", `/materials/counts/${encodeURIComponent(countId)}/adjustments`, body);
}
export async function fetchAdjustments(countId: string): Promise<WireAdjustment[]> {
  return (await api<{ items: WireAdjustment[] }>("GET", `/materials/counts/${encodeURIComponent(countId)}/adjustments`)).items;
}
export async function postAdjustment(approvalId: string): Promise<{ posted: number; refused: number }> {
  return api("POST", `/materials/adjustments/${encodeURIComponent(approvalId)}/post`, {});
}

// ── Gap closure A1 — the opening-stock sheet (`/pharmacy/opening-stock`, gated on `materials.grn.capture`) ──
export type WireOpeningGrnState = "new" | "captured" | "posted" | "awaiting_approval" | "approved" | "rejected";
export type WireOpeningCheck = {
  fileHash: string;
  rows: {
    line: number; brand: string; itemCode: string | null; itemName: string | null; batch: string; expiryDate: string;
    packs: number; packSize: number; uom: string | null; newUom: boolean; near: boolean; mrpPaise: number;
    costPerBasePaise: number; rack: string; reasons: string[];
    /** #1047 / 0093 — the cost is the estimate (no rate given). Absent from an older server. */
    estimatedCost?: boolean;
  }[];
  grns: { challanNo: string; near: boolean; lines: number; state: WireOpeningGrnState; grnNo: string | null }[];
  refusals: number; units: number; newUoms: number; needsVendor: boolean; zeroCost: number; racks: number;
  /** #1047 — rows valued at the estimate. Absent from an older server. */
  estimated?: number;
  authority: { permission: string; held: boolean; why: "new_pack_sizes" | "opening_vendor" | "racks" }[];
};
export type WireOpeningCapture = {
  captured: { grnId: string; grnNo: string; challanNo: string; near: boolean; lines: number }[];
  alreadyOnBooks: number; uomsAdded: number; vendorCreated: boolean; racksSet: number; racksLeft: number;
};

/** Judge every row of the sheet. Writes nothing. */
export const checkOpeningStock = (content: string): Promise<WireOpeningCheck> =>
  api<WireOpeningCheck>("POST", "/pharmacy/opening-stock/check", { content });

/** Judge it again on the server and capture it as GRNs for the pharmacist's QC. */
export const captureOpeningStock = (content: string): Promise<WireOpeningCapture> =>
  api<WireOpeningCapture>("POST", "/pharmacy/opening-stock/capture", { content });
