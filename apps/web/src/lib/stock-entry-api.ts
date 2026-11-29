import { api } from "./api";
import { materialsErrorText } from "./materials-api";
import { pharmacyErrorCode, pharmacyErrorText } from "./pharmacy-api";
import en from "../locales/en.json";
import type { WireOpeningCapture, WireOpeningCheck } from "./materials-api";

/**
 * STOCK ENTRY ON SCREEN (2026-09-29) — the wire contract of `pharmacy-opening-stock.controller.ts`'s grid
 * routes and the new-drug door, transcribed. The grid sends cells AS TYPED (text): the server's planner reads
 * them exactly as it reads a CSV, so there is one judgement and this file never re-derives it.
 *
 * The two small sums the grid shows live — cost per unit after the trade discount, and the margin against
 * MRP — mirror `costPerBase` in `opening-stock.ts` for display only; the server's figure is the one captured.
 */
export const PACK_TYPES = ["tablet_strip", "capsule_strip", "bottle", "vial", "ampoule", "tube", "pouch", "sachet", "box", "other"] as const;
export type PackType = (typeof PACK_TYPES)[number];

export type WireStockItem = {
  itemId: string; code: string; name: string; baseUom: string;
  packs: { uom: string; multiplier: number }[];
  gstRateBps: number | null; hsnCode: string | null;
  onSale: boolean; active: boolean;
  strength: string | null; form: string | null; schedule: string | null;
  rack: string | null; mrpPaise: number | null; mrpUom: string | null;
};

export type WireGridRow = {
  itemId: string; batch: string; expiry: string; mrpPerPack: string; packSize: string; packs: string;
  freePacks?: string; ratePerPack?: string; discountPct?: string; packType?: string; rack?: string; supplier?: string;
  boxes?: string; packsPerBox?: string;
};

export type WireStockCheck = WireOpeningCheck & {
  rows: (WireOpeningCheck["rows"][number] & { freePacks: number; ratePaise: number; discountBps: number })[];
};

export type NewDrugInput = {
  brandName: string; strength: string; medicineId: string; form: string; packType: PackType; packSize: number;
  hsnCode: string; gstRateBps: number; schedule: "H" | "H1" | "X" | "OTC" | null; mrpPerPackPaise: number;
  storage: "ambient" | "cold_2_8";
  /** The maker, as the strip prints it (the bill's Mfr. column); blank stays blank. */
  manufacturer?: string | null;
  /** #1069 — the door it came in by: the grid's sheet, or the same sheet in invoice mode. The item waits for approval. */
  source?: "new_drug_sheet" | "invoice_grid";
};
export type NewDrugResult = { itemId: string; code: string; name: string; uom: string; packSize: number; gstRateBps: number; pendingApproval?: boolean };

export const searchStockItems = async (search: string): Promise<WireStockItem[]> =>
  (await api<{ items: WireStockItem[] }>("GET", `/pharmacy/opening-stock/items?search=${encodeURIComponent(search)}`)).items;

export const fetchStockSuppliers = async (): Promise<{ id: string; code: string; name: string }[]> =>
  (await api<{ suppliers: { id: string; code: string; name: string }[] }>("GET", "/pharmacy/opening-stock/suppliers")).suppliers;

export const fetchStockMedicine = (id: string): Promise<{ id: string; name: string; form: string; strength: string | null; schedule: string | null }> =>
  api("GET", `/pharmacy/opening-stock/medicines/${encodeURIComponent(id)}`);

/** Judge the grid's rows. Writes nothing. */
export const checkStockRows = (rows: WireGridRow[]): Promise<WireStockCheck> =>
  api<WireStockCheck>("POST", "/pharmacy/opening-stock/check", { rows });

/** Judge them again on the server and capture them as GRNs for the pharmacist's QC. */
export const captureStockRows = (rows: WireGridRow[]): Promise<WireOpeningCapture> =>
  api<WireOpeningCapture>("POST", "/pharmacy/opening-stock/capture", { rows });

/** #1047 — the grid in "Supplier invoice" mode: the invoice's header (blank while typed; the check says what is missing). */
export type WireInvoiceHeader = {
  vendorId: string | null; invoiceNo: string; invoiceDate: string; purchaseOrderId: string | null; storeResourceId: string | null;
  rateIncludesGst: boolean;
};
/** #1061 — the reasons an amber price is captured with (`other` carries words). */
export const PRICE_REASONS = ["mrp_revised", "scheme_changed", "urgent_buy", "other"] as const;
export type PriceReasonCode = (typeof PRICE_REASONS)[number];
export type WirePriceReceipt = { grnNo: string; postedOn: string; vendorId: string; vendorName: string; paisePerBase: number };
/**
 * #1061 — a paid line against the item's last paid receipts (any supplier) and this supplier's contract, per base unit.
 * `amber`: more than 2% above one of them (the capture needs a reason); `first`: no receipt and no contract on record.
 */
export type WirePriceCheck = {
  status: "ok" | "amber" | "first";
  refKind: "last_receipt" | "contract" | null; refPaisePerBase: number | null; riseBps: number | null;
  receipts: WirePriceReceipt[];
  contract: { vendorId: string; vendorName: string; uom: string; multiplier: number; ratePaise: number; paisePerBase: number } | null;
  cheaper: { vendorId: string; vendorName: string; paisePerBase: number } | null;
};
export type WireInvoiceRow = Omit<WireGridRow, "rack" | "supplier"> & { priceReason?: PriceReasonCode; priceReasonText?: string };
export type WireInvoiceCheck = {
  headerReasons: string[]; rows: (WireStockCheck["rows"][number] & { priceCheck?: WirePriceCheck | null })[];
  refusals: number; units: number; newUoms: number; costPaise: number;
  duplicateOf: { grnId: string; grnNo: string } | null;
  authority: WireStockCheck["authority"];
  /** #1061 — the supplier's accepted credit notes not yet set off; absent from an older server. */
  unusedCreditPaise?: number;
};
export type WireInvoiceCapture = { grnId: string; grnNo: string; lines: number; uomsAdded: number };

/** Judge the invoice's header and rows. Writes nothing. */
export const checkInvoiceRows = (header: WireInvoiceHeader, rows: WireInvoiceRow[]): Promise<WireInvoiceCheck> =>
  api<WireInvoiceCheck>("POST", "/pharmacy/opening-stock/invoice/check", { header, rows });

/** Judge it again and capture ONE GRN for the pharmacist's QC. */
export const captureInvoiceRows = (header: WireInvoiceHeader, rows: WireInvoiceRow[]): Promise<WireInvoiceCapture> =>
  api<WireInvoiceCapture>("POST", "/pharmacy/opening-stock/invoice/capture", { header, rows });

/** The stores a supplier invoice is received into (the OPD and walk-in counters). */
export const fetchInvoiceStores = async (): Promise<{ id: string; code: string; name: string }[]> =>
  (await api<{ stores: { id: string; code: string; name: string }[] }>("GET", "/pharmacy/opening-stock/invoice/stores")).stores;

/** The supplier's orders still open for receipt — the invoice's optional PO (needs `materials.stock.read`). */
export const fetchReceivableOrders = async (vendorId: string): Promise<{ id: string; poNo: string }[]> =>
  (await api<{ purchaseOrders: { id: string; poNo: string }[] }>(
    "GET", `/materials/purchase-orders?vendorId=${encodeURIComponent(vendorId)}&status=approved,sent,part_received`,
  )).purchaseOrders.map((p) => ({ id: p.id, poNo: p.poNo }));

export const createNewDrug = (input: NewDrugInput): Promise<NewDrugResult> =>
  api<NewDrugResult>("POST", "/pharmacy/opening-stock/new-drug", input);

/** One drug's GST slab, with its sale category in the same transaction (`pharmacy.sale_items.manage`). */
export const setGstSlab = (itemId: string, rateBps: number): Promise<{ categoryChanged: boolean }> =>
  api("PUT", `/pharmacy/sale-items/${encodeURIComponent(itemId)}/gst-slab`, { rateBps });

/** A pharmacy refusal in the pharmacy's words, a materials one in the item master's, else the server's sentence. */
export function stockErrorText(e: unknown, t: (key: string) => string): string {
  const code = pharmacyErrorCode(e);
  if (code !== null && Object.prototype.hasOwnProperty.call(en.pharmacyErrors, code)) return pharmacyErrorText(e, t);
  return materialsErrorText(e, t);
}

/** "35.50" → 3550; null for anything that is not rupees with at most two decimals (the server's reader). */
export function paiseOf(text: string): number | null {
  if (!/^\s*\d+(\.\d{1,2})?\s*$/.test(text)) return null;
  const [r, p = ""] = text.trim().split(".");
  return Number(r) * 100 + Number(p.padEnd(2, "0"));
}

/** The cost of one unit after the trade discount — `costPerBase` on the server, for the live figure only. */
export function unitCostPaise(ratePaise: number, discountBps: number, packSize: number): number {
  return Math.floor((ratePaise * (10_000 - discountBps)) / (10_000 * packSize));
}

/** A new pack size on an item (`materials.items.manage`) — a new unit; existing units are never resized. */
export const addPackSize = (itemId: string, uom: string, toBaseMultiplier: number): Promise<{ itemUomId: string }> =>
  api("POST", `/materials/items/${encodeURIComponent(itemId)}/uoms`, { uom, toBaseMultiplier, isPurchaseUom: true, isIssueUom: true });
