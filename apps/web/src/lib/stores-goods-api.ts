import { api } from "./api";
import type {
  WireGoodsIn, WireGoodsInCaptured, WireGoodsItem, WireRequestBoard, WireStoresCount, WireStoresCounts,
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
  lines: {
    itemId: string; uom: string; qtyInUom: number; unitCostPaise: number; batchNo: string | null; expiryDate: string | null;
    priceReason: { code: string; text: string | null } | null;
  }[];
};
export const receiveGoods = (b: GoodsInBody): Promise<WireGoodsInCaptured> => api("POST", "/stores/goods-in", b);

export const storesCounts = (): Promise<WireStoresCounts> => api("GET", "/stores/counts");
export const startStoresCount = (storeId: string): Promise<WireStoresCount> => api("POST", "/stores/counts", { storeId });
