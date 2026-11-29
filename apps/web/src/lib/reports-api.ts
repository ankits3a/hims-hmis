import { api } from "./api";
import { printInFrame } from "./print-api";

/**
 * PHARMACY PARITY P5 — the office's Reports wire (`/pharmacy/office/reports/*`), transcribed from
 * `sales-register.ts`, `office-reports.ts` (materials' `reports.ts`), `gstr2b.ts` and `activity.ts`.
 * Money is integer paise; every date is an IST calendar day.
 */
export type ReportPreset = "today" | "week" | "month" | "fy" | "custom";
export const REPORT_PRESETS: readonly ReportPreset[] = ["today", "week", "month", "fy", "custom"];
export type RangeInput = { preset: ReportPreset; from: string; to: string; store: string };

export type SaleSource = "dispense" | "walk_in" | "downtime";
export type TenderLabel = "cash" | "upi" | "card" | "split" | "unpaid";
export const SALES_GROUPS = ["document", "item", "doctor", "patient", "operator", "tender"] as const;
export type SalesGroupBy = (typeof SALES_GROUPS)[number];
export const MARGIN_GROUPS = ["item", "category", "doctor"] as const;
export type MarginGroupBy = (typeof MARGIN_GROUPS)[number];

export type WireSalesLine = {
  itemId: string; itemCode: string; itemName: string; batchId: string; batchNo: string; expiryDate: string | null; qtyBase: number;
  hsn: string; rateBps: number; discountPaise: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; netPaise: number;
  costPaise: number | null; profitPaise: number | null;
};
export type WireSalesRow = {
  kind: "sale" | "refund"; id: string; docNo: string; invoiceId: string; invoiceNo: string; date: string; at: string; source: SaleSource;
  ref: string | null; storeCode: string | null; patientId: string; patientName: string; uhid: string; prescriber: string | null;
  operatorName: string; tender: TenderLabel | null; grossPaise: number; discountPaise: number; taxablePaise: number; cgstPaise: number;
  sgstPaise: number; roundingPaise: number; netPaise: number; outstandingPaise: number | null; costPaise: number | null;
  profitPaise: number | null; marginBps: number | null; lines: WireSalesLine[];
};
export type WireSalesGroup = {
  key: string; label: string; sub: string | null; sales: number; refunds: number; qtyBase: number | null; taxablePaise: number;
  cgstPaise: number; sgstPaise: number; discountPaise: number; returnsPaise: number; netPaise: number; profitPaise: number | null;
};
type Side = { count: number; grossPaise: number; discountPaise: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; roundingPaise: number; netPaise: number };
export type WireSalesRegister = {
  from: string; to: string; preset: string; groupBy: SalesGroupBy; storeCode: string | null; margin: boolean;
  rows: WireSalesRow[]; groups: WireSalesGroup[];
  totals: {
    sales: Side; refunds: Side; net: { taxablePaise: number; cgstPaise: number; sgstPaise: number; netPaise: number };
    costPaise: number | null; profitPaise: number | null; marginBps: number | null;
  };
};

export type WireMarginRow = { key: string; label: string; sub: string | null; qtyBase: number | null; revenuePaise: number; costPaise: number; marginPaise: number; marginBps: number | null };
export type WireMarginReport = {
  from: string; to: string; preset: string; groupBy: MarginGroupBy; storeCode: string | null; rows: WireMarginRow[];
  totals: { revenuePaise: number; costPaise: number; marginPaise: number; marginBps: number | null };
};

export type WireHsnRow = {
  hsn: string; rateBps: number; exempt: boolean; uqc: string; qty: number; taxablePaise: number; cgstPaise: number; sgstPaise: number;
  igstPaise: number; taxPaise: number; valuePaise: number;
};
export type WireHsnReport = {
  from: string; to: string; preset: string; storeCode: string | null; rows: WireHsnRow[];
  totals: { qty: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; taxPaise: number; valuePaise: number };
};

export type WirePurchaseLine = {
  itemId: string; itemCode: string; itemName: string; hsnCode: string | null; batchNo: string | null; qty: number; uom: string;
  ratePaise: number; taxablePaise: number; gstRateBps: number; cgstPaise: number; sgstPaise: number; igstPaise: number;
};
export type WirePurchaseRow = {
  kind: "bill" | "debit_note" | "credit_note"; id: string; docNo: string; vendorDocNo: string | null; ref: string | null; date: string;
  vendorId: string; vendorCode: string; vendorName: string; gstin: string | null; interState: boolean; taxablePaise: number;
  cgstPaise: number; sgstPaise: number; igstPaise: number; roundOffPaise: number; totalPaise: number; paidPaise: number | null;
  duePaise: number | null; status: string; lines: WirePurchaseLine[];
};
type PMoney = { count: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; roundOffPaise: number; totalPaise: number };
export type WirePurchaseRegister = {
  from: string; to: string; preset: string; rows: WirePurchaseRow[];
  totals: { bills: PMoney & { paidPaise: number; duePaise: number }; debitNotes: PMoney; creditNotes: PMoney; net: Omit<PMoney, "count"> };
};

export type WireValuationRow = {
  storeResourceId: string; storeCode: string; storeName: string; itemId: string; itemCode: string; itemName: string; baseUom: string;
  hsnCode: string | null; batchId: string; batchNo: string; expiryDate: string | null; ownership: string; qtyBase: number;
  landedCostPaise: number; costValuePaise: number; mrpPerBasePaise: number | null; mrpValuePaise: number | null;
  /** #1047 / 0093 — the cost is an estimate (opening stock with no rate). Absent from an older server. */
  estimatedCost?: boolean;
};
export type WireValuationGroup = { key: string; code: string; name: string; batches: number; qtyBase: number | null; costValuePaise: number; mrpValuePaise: number; baseUom?: string };
export type WireValuation = {
  asOf: string; rows: WireValuationRow[]; byStore: WireValuationGroup[]; byItem: WireValuationGroup[];
  totals: {
    batches: number; costValuePaise: number; mrpValuePaise: number; noMrpBatches: number;
    /** #1047 / 0093 — the cost value split into what is known and what is estimated. Absent from an older server. */
    knownCostValuePaise?: number; estimatedCostValuePaise?: number; estimatedBatches?: number;
  };
  vendorOwned: { batches: number; qtyBase: number }; truncated: boolean;
};

export const NON_MOVING_DAYS = [30, 60, 90, 180] as const;
export type NonMovingSuggestion = "return" | "write_off" | "watch";
export type WireNonMovingRow = {
  storeResourceId: string; storeCode: string; storeName: string; itemId: string; itemCode: string; itemName: string; baseUom: string;
  batchId: string; batchNo: string; expiryDate: string | null; ownership: string; recalled: boolean; qtyBase: number; landedCostPaise: number;
  costValuePaise: number; lastMovedAt: string | null; idleDays: number | null; vendorId: string | null; supplierName: string;
  supplierKind: string; suggestion: NonMovingSuggestion; returnableUntil: string | null;
};
export type WireNonMoving = {
  asOf: string; days: number; since: string; rows: WireNonMovingRow[];
  totals: { batches: number; items: number; costValuePaise: number; returnValuePaise: number; writeOffValuePaise: number }; truncated: boolean;
};

export type ReconBucket = "matched" | "mismatch" | "only_2b" | "only_books";
export const RECON_BUCKETS: readonly ReconBucket[] = ["mismatch", "only_2b", "only_books", "matched"];
export type WireReconRow = {
  bucket: ReconBucket; gstin: string; supplier: string; invoiceNo: string;
  twoB: { date: string; taxablePaise: number; igstPaise: number; cgstPaise: number; sgstPaise: number; valuePaise: number } | null;
  books: { billId: string; billNo: string; date: string; status: string; taxablePaise: number; igstPaise: number; cgstPaise: number; sgstPaise: number; totalPaise: number } | null;
  diffs: { field: "date" | "taxable" | "igst" | "cgst" | "sgst"; twoB: string | number; books: string | number }[];
};
type Heads = { taxablePaise: number; igstPaise: number; cgstPaise: number; sgstPaise: number };
export type WireGstr2b = {
  from: string; to: string; preset: string; period: string | null; gstin: string | null; counts: Record<ReconBucket, number>;
  rows: WireReconRow[]; totals: { twoB: Heads; books: Heads };
  notes: { count: number; valuePaise: number; rows: { gstin: string; tradeName: string; invoiceNo: string; date: string; valuePaise: number; noteType: string }[] };
};

export type WireActivityChange = { field: string; label: string; before: string | number | boolean | null; after: string | number | boolean | null };
export type WireActivityEntry = {
  at: string; name: string; actorId: string; actorName: string; status: string | null; changes: WireActivityChange[];
  facts: Record<string, string | number | boolean | null>;
  /** STAGE C — the document as it stood after this event (absent from a server older than stage C). */
  state?: Record<string, string | number | boolean | null>;
};
export type WireActivity = { kind: string; id: string; no: string; label: string; entries: WireActivityEntry[]; labels?: Record<string, string> };
export type WireActivityFeed = { from: string; to: string; rows: { at: string; name: string; actorName: string; docNo: string | null; amountPaise: number | null }[] };

// ── STAGE C (`office-stock-reports.ts`, materials' `stock-reports.ts`) ──
export type AbcClass = "A" | "B" | "C";
export type WireTopSellingRow = {
  rank: number; itemId: string; itemCode: string; itemName: string; qtyBase: number; valuePaise: number;
  unitShareBps: number | null; valueShareBps: number | null; cumulativeValueBps: number | null; abc: AbcClass;
};
export type WireTopSelling = {
  from: string; to: string; preset: string; storeCode: string | null; byValue: WireTopSellingRow[]; byUnits: WireTopSellingRow[];
  totals: { items: number; qtyBase: number; valuePaise: number }; classes: Record<AbcClass, { items: number; valuePaise: number }>;
};
export type WireLossRow = {
  source: "write_off" | "count"; docId: string; docNo: string | null; date: string; at: string; storeCode: string; storeName: string;
  itemId: string; itemCode: string; itemName: string; batchId: string; batchNo: string; expiryDate: string | null;
  qtyBase: number; valuePaise: number; reason: string; requestedBy: string; approvedBy: string | null; postedBy: string | null;
  disposalAgency: string | null; manifestNo: string | null; note: string | null;
};
export type WireLossRegister = {
  from: string; to: string; rows: WireLossRow[]; byReason: { reason: string; lines: number; qtyBase: number; valuePaise: number }[];
  totals: { lines: number; qtyBase: number; valuePaise: number }; truncated: boolean;
};
export const STOCK_IN_KINDS = ["grn", "transferIn", "saleReturn", "adjustIn"] as const;
export const STOCK_OUT_KINDS = ["sale", "transferOut", "supplierReturn", "writeOff"] as const;
export type WireDailyStockRow = {
  itemId: string; itemCode: string; itemName: string; baseUom: string; openingQty: number;
  in: Record<(typeof STOCK_IN_KINDS)[number], number>; inQty: number; out: Record<(typeof STOCK_OUT_KINDS)[number], number>; outQty: number; closingQty: number;
};
export type WireDailyStock = {
  from: string; to: string; rows: WireDailyStockRow[]; totals: { items: number; openingQty: number; inQty: number; outQty: number; closingQty: number }; truncated: boolean;
};
export type WireCatalogueRow = {
  id: string; code: string; name: string; class: string; hsnCode: string | null; gstRateBps: number | null; baseUom: string; storageClass: string;
  manufacturer: string | null; marketedBy?: string | null;
  mfgLicenceNo?: string | null; pharmacopoeia?: string | null; lasaNote?: string | null; storageMaxC?: number | null; leadTimeDays: number | null; lasa: boolean; highAlert: boolean; schedule: string | null;
  packs: { uom: string; toBase: number }[];
  levels: { storeResourceId: string; storeCode: string; minBase: number; reorderBase: number; maxBase: number }[];
  racks: { storeCode: string; location: string }[];
};
export type WireCatalogue = { storeCode: string | null; rows: WireCatalogueRow[]; truncated: boolean };

function query(r: Partial<RangeInput> & Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(r)) {
    if (v === undefined || v === "") continue;
    if ((k === "from" || k === "to") && r.preset !== "custom") continue;
    p.set(k, String(v));
  }
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
}

const BASE = "/pharmacy/office/reports";
export const fetchReportStores = async (): Promise<{ code: string; name: string }[]> => (await api<{ stores: { code: string; name: string }[] }>("GET", `${BASE}/stores`)).stores;
export const fetchSalesRegister = (r: RangeInput, groupBy: SalesGroupBy): Promise<WireSalesRegister> => api("GET", `${BASE}/sales${query({ ...r, groupBy })}`);
/** Owner 2026-10-03 — the pharmacy's credit notes in a range: to whom, how much, what became of the money. */
export type CreditSettlement = "kept_as_credit" | "refund_paid" | "refund_approved" | "refund_requested" | "refund_refused" | "none";
export type WireCreditNoteRow = {
  id: string; creditNoteNo: string; date: string; at: string; invoiceNo: string; patientId: string; patientName: string; uhid: string;
  kind: string; reason: string; netPaise: number; issuedByName: string; settlement: CreditSettlement; keptPaise: number; refundPaise: number;
};
export type WireCreditNoteRegister = {
  from: string; to: string; preset: string; rows: WireCreditNoteRow[];
  byPatient: { patientId: string; patientName: string; uhid: string; count: number; netPaise: number; keptPaise: number; refundPaise: number }[];
  totals: { count: number; netPaise: number; keptPaise: number; refundRequestedPaise: number; refundPaidPaise: number };
};
/** Owner 2026-10-03 — every bill with its ticket, GST, credit notes against it and credit spent. */
export type WireTicketCreditNote = { id: string; creditNoteNo: string; date: string; taxablePaise: number; gstPaise: number; netPaise: number };
export type WireTicketInvoiceRow = {
  invoiceId: string; invoiceNo: string; date: string; ticket: string | null; source: "dispense" | "walk_in" | "downtime";
  patientId: string; patientName: string; uhid: string; taxablePaise: number; cgstPaise: number; sgstPaise: number; netPaise: number;
  tender: "cash" | "upi" | "card" | "split" | "unpaid" | null; creditUsedPaise: number; outstandingPaise: number | null;
  creditNotes: WireTicketCreditNote[]; returnedPaise: number; finalPaise: number;
};
export type WireTicketInvoices = {
  from: string; to: string; preset: string; rows: WireTicketInvoiceRow[];
  totals: { bills: number; netPaise: number; gstPaise: number; returnedPaise: number; finalPaise: number; creditUsedPaise: number; outstandingPaise: number };
};
export const fetchTicketInvoices = (r: RangeInput): Promise<WireTicketInvoices> => api("GET", `${BASE}/ticket-invoices${query(r)}`);
/** Owner 2026-10-03 — the GST book for the CA. */
type GMoney = { taxablePaise: number; cgstPaise: number; sgstPaise: number; netPaise: number };
export type WireGstBook = {
  from: string; to: string; preset: string;
  rates: { rateBps: number; sales: GMoney; returns: GMoney; net: GMoney }[];
  totals: { sales: GMoney; returns: GMoney; net: GMoney };
  creditNotes: { id: string; creditNoteNo: string; date: string; invoiceNo: string; invoiceDate: string; patientName: string; uhid: string; taxablePaise: number; cgstPaise: number; sgstPaise: number; netPaise: number }[];
  money: { billedPaise: number; paidFromCreditPaise: number; outstandingPaise: number; collectedPaise: number };
};
export const fetchGstBook = (r: RangeInput): Promise<WireGstBook> => api("GET", `${BASE}/gst-book${query(r)}`);
/** Owner 2026-10-03 — the pharmacy's accounts for the CA, one period on one screen. */
type ASide = { count: number; grossPaise: number; discountPaise: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; roundingPaise: number; netPaise: number };
export type WireAccountsDocument = {
  at: string; type: "bill" | "credit_note" | "refund_paid" | "credit_kept" | "credit_used" | "purchase_bill" | "debit_note";
  no: string; party: string; amountPaise: number; gstPaise: number | null; mode: string | null; by: string;
};
export type WirePharmacyAccounts = {
  from: string; to: string; preset: string; sales: ASide; returns: ASide; netSalesPaise: number;
  gst: { outputPaise: number; inputPaise: number; netPayablePaise: number };
  moneyIn: { cashPaise: number; upiPaise: number; cardPaise: number; totalPaise: number; fromCreditPaise: number; outstandingPaise: number };
  moneyOut: { count: number; cashPaise: number; bankPaise: number; totalPaise: number };
  credit: { keptPaise: number; usedPaise: number; heldNowPaise: number };
  purchases: { bills: number; taxablePaise: number; gstPaise: number; totalPaise: number; paidPaise: number; duePaise: number; returnsPaise: number };
  documents: WireAccountsDocument[];
};
export const fetchPharmacyAccounts = (r: RangeInput): Promise<WirePharmacyAccounts> => api("GET", `${BASE}/accounts${query(r)}`);
export const fetchCreditNoteRegister = (r: RangeInput): Promise<WireCreditNoteRegister> => api("GET", `${BASE}/credit-notes${query(r)}`);
export const fetchMargin = (r: RangeInput, groupBy: MarginGroupBy): Promise<WireMarginReport> => api("GET", `${BASE}/margin${query({ ...r, groupBy })}`);
export const fetchHsn = (r: RangeInput): Promise<WireHsnReport> => api("GET", `${BASE}/hsn${query(r)}`);
/** GAP A4 — the period's GSTR-3B figures from the books (`pharmacy/gstr3b.ts`). */
export type WireGstr3bHeads = { taxablePaise: number; igstPaise: number; cgstPaise: number; sgstPaise: number };
export type WireSetOff = { liabilityPaise: number; byIgstPaise: number; byOwnPaise: number; cashPaise: number; carryForwardPaise: number };
export type WireGstr3b = {
  from: string; to: string; preset: string;
  outward: {
    taxable: WireGstr3bHeads; nilExempt: { taxablePaise: number }; byRate: { rateBps: number; taxablePaise: number; cgstPaise: number; sgstPaise: number }[];
    /** OWNER RULINGS 2026-09-30 — the pharmacy bills' discount and rounding, both already out of the taxable value. Absent from an older server. */
    discountPaise?: number; roundingPaise?: number;
  };
  itc: { available: WireGstr3bHeads; reversed: WireGstr3bHeads; net: { igstPaise: number; cgstPaise: number; sgstPaise: number }; bills: number; debitNotes: number };
  creditNotesUnsplitPaise: number;
  payable: { igst: WireSetOff; cgst: WireSetOff; sgst: WireSetOff; cashPaise: number };
};
export const fetchGstr3b = (r: RangeInput): Promise<WireGstr3b> => api("GET", `${BASE}/gstr3b${query(r)}`);
export const fetchPurchaseRegister = (r: RangeInput): Promise<WirePurchaseRegister> => api("GET", `${BASE}/purchases${query(r)}`);
/** #637 — the vendors' trade discount over the period's booked supplier bills, by vendor (`materials/reports.ts`). */
export type WireVendorDiscountRow = {
  vendorId: string; vendorCode: string; vendorName: string; gstin: string | null; bills: number;
  grossPaise: number; discountPaise: number; taxablePaise: number; gstPaise: number; totalPaise: number; discountBps: number;
};
export type WireVendorDiscounts = {
  from: string; to: string; preset: string; rows: WireVendorDiscountRow[];
  totals: Omit<WireVendorDiscountRow, "vendorId" | "vendorCode" | "vendorName" | "gstin">;
};
export const fetchVendorDiscounts = (r: RangeInput): Promise<WireVendorDiscounts> => api("GET", `${BASE}/vendor-discounts${query(r)}`);
/** #1061 — the period's GRN lines bought more than 2% above the last purchase or the contract, with reasons (margin right). */
export type WirePurchaseAnalysisRow = {
  grnId: string; grnLineId: string; grnNo: string; capturedOn: string; capturedBy: string; capturedByName: string | null; status: string;
  vendorId: string; vendorName: string; itemId: string; itemCode: string; itemName: string; qtyBase: number;
  paidPaisePerBase: number; refPaisePerBase: number; refKind: string; riseBps: number; extraPaise: number;
  reasonCode: string; reasonText: string | null;
};
export type WirePurchaseAnalysis = {
  from: string; to: string; preset: string; rows: WirePurchaseAnalysisRow[];
  byVendor: { vendorId: string; vendorName: string; lines: number; extraPaise: number }[]; totalExtraPaise: number;
};
export const fetchPurchaseAnalysis = (r: RangeInput): Promise<WirePurchaseAnalysis> => api("GET", `${BASE}/purchase-analysis${query(r)}`);
/** #1065 (ruling 0097) — a day's pharmacy exceptions, biggest first, with totals by kind (`modules/pharmacy/exceptions.ts`). The owner's. */
export const EXCEPTION_KINDS = [
  "refund", "discount", "stock_adjustment", "write_off", "mrp_revision", "leakage", "cash", "purchase_price", "supplier_credit", "rate_claim", "downtime",
  "bill_correction",
] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];
export type WireExceptionRow = {
  id: string; kind: ExceptionKind; paise: number; who: string | null; at: string | null; what: string; link: string;
  /** The record's own reference (P-number, bill, GRN, write-off, count…): shown as text where the link is not the viewer's. */
  ref?: string;
  /** Any one of these rights opens `link`'s screen; without one the page shows `ref` instead of a link. */
  linkNeeds?: string[];
  /** The row that already carries this money (a leakage line a refund explains): listed, not counted again. */
  sameMoneyAs?: string | null;
};
export type WireExceptions = {
  day: string; rows: WireExceptionRow[]; totals: { kind: ExceptionKind; count: number; paise: number }[]; count: number; totalPaise: number;
};
export const fetchExceptions = (day: string): Promise<WireExceptions> => api("GET", `${BASE}/exceptions${query({ day })}`);
/** Spec #1064 — medicines asked for and not supplied: by item, and the names the catalogue lacks apart. */
export type WireMissedSalesRow = {
  itemId: string; itemCode: string; itemName: string; baseUom: string; timesAsked: number; qtyBase: number;
  mrpUnitPaise: number | null; estimatedValuePaise: number | null; stockNow: number; openPoBase: number; lastAskedAt: string;
};
export type WireMissedSalesTyped = { name: string; medicineId: string | null; timesAsked: number; qtyBase: number; lastAskedAt: string };
export type WireMissedSales = {
  from: string; to: string; preset: string; rows: WireMissedSalesRow[]; typed: WireMissedSalesTyped[];
  totals: { timesAsked: number; qtyBase: number; estimatedValuePaise: number };
};
export const fetchMissedSales = (r: RangeInput): Promise<WireMissedSales> => api("GET", `${BASE}/missed-sales${query(r)}`);
/** #1071 — the dispense counter's time at each step (`pharmacy/counter-times.ts`). Minutes; null where there is no figure. */
export const COUNTER_STEPS = ["wait", "verify", "pick", "bill", "handOver", "counter"] as const;
export type CounterStep = (typeof COUNTER_STEPS)[number];
export type WireTiming = { n: number; medianMin: number | null; p90Min: number | null };
export type WireStepTimes = Record<CounterStep, WireTiming>;
export type WireCounterSlow = { dispenseId: string; dispenseNo: string | null; token: number | null; day: string; receivedAt: string; minutes: Record<CounterStep, number | null> };
export type WireCounterTimes = {
  from: string; to: string; preset: string;
  /** `own`: a counter-only reader — their figure and the pharmacy's average, nothing else. */
  view: "office" | "own";
  mine: Record<CounterStep, WireTiming & { enough: boolean }>;
  /** No n and no headcount: the server withholds the figure below 3 people or 30 tickets (`enough` false). */
  average: Record<CounterStep, { enough: boolean; medianMin: number | null; p90Min: number | null }>;
  total: { tickets: number; steps: WireStepTimes } | null;
  days: { day: string; tickets: number; steps: WireStepTimes }[] | null;
  hours: { hour: number; tickets: number; steps: WireStepTimes }[] | null;
  balance: { tickets: number; steps: WireStepTimes } | null;
  leftOut: { cancelled: number; overEightHours: number } | null;
  slowest: WireCounterSlow[] | null;
  /** The owner's every person, a supervisor's own people; null for anybody else. */
  people: { userId: string; name: string; steps: WireStepTimes }[] | null;
};
export const fetchCounterTimes = (r: RangeInput): Promise<WireCounterTimes> => api("GET", `${BASE}/counter-times${query({ ...r, store: undefined })}`);
export const fetchValuation = (asOf: string, store: string): Promise<WireValuation> => api("GET", `${BASE}/valuation${query({ asOf, store })}`);
export const fetchNonMoving = (days: number, store: string): Promise<WireNonMoving> => api("GET", `${BASE}/non-moving${query({ days, store })}`);
export const reconcileGstr2b = (input: { format: "json" | "csv"; content: string; preset: ReportPreset; from: string; to: string }): Promise<WireGstr2b> =>
  api("POST", `${BASE}/gstr2b`, input.preset === "custom" ? input : { format: input.format, content: input.content, preset: input.preset });
export const fetchActivityFeed = (r: RangeInput): Promise<WireActivityFeed> => api("GET", `${BASE}/activity${query(r)}`);
export const fetchTopSelling = (r: RangeInput): Promise<WireTopSelling> => api("GET", `${BASE}/top-selling${query(r)}`);
export const fetchLossRegister = (r: RangeInput): Promise<WireLossRegister> => api("GET", `${BASE}/losses${query(r)}`);
export const fetchDailyStock = (r: RangeInput): Promise<WireDailyStock> => api("GET", `${BASE}/daily-stock${query(r)}`);
export const fetchCatalogue = (store: string): Promise<WireCatalogue> => api("GET", `${BASE}/catalogue${query({ store })}`);
export const fetchActivity = (no: string): Promise<WireActivity> => api("GET", `${BASE}/activity/document${query({ no })}`);

/**
 * The portal's GSTR-2B JSON carries e-invoice reference numbers, dates and flags the match never
 * reads; they are dropped before the upload so a month's file stays well inside the API's 1 MB body.
 */
const DROP_2B = new Set(["irn", "irngendate", "srctyp", "itcavl", "rsn", "diffprcnt", "rev", "pos", "supfildt", "supprd", "chksum", "cess", "num"]);
export function trimGstr2bJson(text: string): string {
  return JSON.stringify(JSON.parse(text) as unknown, (k, v: unknown) => (DROP_2B.has(k) ? undefined : v));
}

/** Integer paise as rupees for a cell: `1,234.50`. */
export const money = (paise: number | null | undefined): string =>
  paise === null || paise === undefined ? "—" : (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Basis points as a percentage: `23.5%`. */
export const pct = (bps: number | null | undefined): string => (bps === null || bps === undefined ? "—" : `${(bps / 100).toFixed(1)}%`);
export const todayIst = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** A report as A4 for the browser to print or save as PDF (the PO's path): a heading, the table, the totals. */
export function printReport(title: string, subtitle: string, header: readonly string[], rows: readonly (readonly string[])[], totals: readonly string[] | null, numeric: readonly boolean[]): boolean {
  const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const cell = (text: string, i: number, tag: "td" | "th"): string => `<${tag}${numeric[i] === true ? ' class="n"' : ""}>${esc(text)}</${tag}>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page{size:210mm 297mm;margin:12mm}body{font-family:"Segoe UI",Arial,"Nirmala UI",sans-serif;font-size:10px;color:#111;margin:0}
h1{font-size:15px;margin:0 0 2px}.sub{color:#444;margin-bottom:8px}table{width:100%;border-collapse:collapse}
th,td{border-bottom:1px solid #ccc;padding:3px 4px;text-align:left;vertical-align:top}th{background:#f2f2f2;-webkit-print-color-adjust:exact}
.n{text-align:right;font-variant-numeric:tabular-nums}tfoot td{font-weight:700;border-top:2px solid #111}
</style></head><body><h1>${esc(title)}</h1><div class="sub">${esc(subtitle)}</div><table>
<thead><tr>${header.map((h, i) => cell(h, i, "th")).join("")}</tr></thead>
<tbody>${rows.map((r) => `<tr>${r.map((c, i) => cell(c, i, "td")).join("")}</tr>`).join("")}</tbody>
${totals === null ? "" : `<tfoot><tr>${totals.map((c, i) => cell(c, i, "td")).join("")}</tr></tfoot>`}</table></body></html>`;
  return printInFrame({ html, title, page: { widthMm: 210, heightMm: 297 } });
}
