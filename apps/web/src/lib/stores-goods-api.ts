import { api } from "./api";
import type {
  WireBillRead, WireBillReadSetup, WireGoodsIn, WireGoodsInCaptured, WireGoodsItem, WireRequestBoard, WireStoresCount, WireStoresCounts,
} from "@hmis/contracts";
import type { WireRenderedDocument } from "./print-api";

/**
 * #1154 (slice R3) — the client of `modules/stores/goods-in.controller.ts`: the Requests list, Receive goods and
 * Counts. The count sheet, its submission, the review and the variance's approval stay materials' own routes
 * (`lib/materials-api.ts`); only the Stores places and the start of a count come from here.
 */
const enc = encodeURIComponent;

export const requestBoard = (): Promise<WireRequestBoard> => api("GET", "/stores/request-board");
export const issueSlip = (indentId: string): Promise<WireRenderedDocument | null> => api("GET", `/stores/tickets/${enc(indentId)}/slip`);

export const goodsIn = (): Promise<WireGoodsIn> => api("GET", "/stores/goods-in");
export const goodsItems = (q: string): Promise<{ items: WireGoodsItem[] }> => api("GET", `/stores/goods-in/items?q=${enc(q.trim())}`);
export type GoodsInBody = {
  storeId: string; vendorId: string; purchaseOrderId: string | null; challanNo: string; challanDate: string; invoiceNo: string | null;
  /** #1166: the reading of the bill this delivery was filled from (it goes with the receipt; the draft bill comes at post). */
  billReadId?: string | null;
  lines: {
    itemId: string; uom: string; qtyInUom: number; unitCostPaise: number; batchNo: string | null; expiryDate: string | null;
    priceReason: { code: string; text: string | null } | null;
    billLineId?: string | null;
  }[];
};
export const receiveGoods = (b: GoodsInBody): Promise<WireGoodsInCaptured> => api("POST", "/stores/goods-in", b);

// #1166 (decision 0110): "Fill from the bill" — the reading of the supplier's bill, its pages and the crops' images.
export type BillSheetBody = { name: string; sha256: string | null; rows: number; columns: Record<string, string>; lines: unknown[] };
export const billReadSetup = (): Promise<WireBillReadSetup> => api("GET", "/stores/bill-reads/setup");
export const startBillRead = (b: { storeId: string; purchaseOrderId: string | null; sheet?: BillSheetBody | null }): Promise<WireBillRead> =>
  api("POST", "/stores/bill-reads", b);
export const getBillRead = (id: string): Promise<WireBillRead> => api("GET", `/stores/bill-reads/${enc(id)}`);
export const addBillPage = (id: string, b: { name: string; mimeType: string; imageBase64: string }): Promise<WireBillRead> =>
  api("POST", `/stores/bill-reads/${enc(id)}/pages`, b);
export const readBillPages = (id: string): Promise<WireBillRead> => api("POST", `/stores/bill-reads/${enc(id)}/read`);
export const addBillSheet = (id: string, b: BillSheetBody): Promise<WireBillRead> => api("POST", `/stores/bill-reads/${enc(id)}/sheet`, b);
export const billPageImage = (id: string, sourceId: string): Promise<{ mimeType: string; imageBase64: string }> =>
  api("GET", `/stores/bill-reads/${enc(id)}/pages/${enc(sourceId)}/image`);

export const storesCounts = (): Promise<WireStoresCounts> => api("GET", "/stores/counts");
export const startStoresCount = (storeId: string): Promise<WireStoresCount> => api("POST", "/stores/counts", { storeId });
