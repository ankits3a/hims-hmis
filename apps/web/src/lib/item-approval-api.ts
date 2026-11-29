import { api } from "./api";
import type { WireDuplicate } from "./item-merge-api";

/**
 * #1069 — catalogue hygiene: the new-item queue (`/pharmacy/office/new-items*`) and the items view's data-quality
 * counts (`/pharmacy/office/item-quality`). Transcribed from `modules/pharmacy/item-approval.ts` and
 * `modules/pharmacy/catalogue-quality.ts`; quantities are base units, money is paise.
 */
export type NewItemSource = "new_drug_sheet" | "price_list" | "invoice_grid";
export type NewItemMissing = "gst_slab" | "hsn" | "counter_pack" | "mrp" | "schedule";

export type WireNewItem = {
  itemId: string; code: string; name: string; source: NewItemSource | null;
  askedBy: { id: string; name: string | null }; askedAt: string; ageMinutes: number; own: boolean;
  medicine: { id: string; name: string; form: string; strength: string | null } | null;
  schedule: string | null; baseUom: string; pack: { uom: string; multiplier: number } | null;
  mrpPaise: number | null; mrpUom: string | null; gstRateBps: number | null; hsnCode: string | null; storageClass: string;
  stockWaitingBase: number; missing: NewItemMissing[];
  twins: { itemId: string; code: string; name: string }[];
};

export type NewItemCorrection = {
  name?: string; pack?: { uom: string; multiplier: number }; mrpPerPackPaise?: number; gstRateBps?: number; hsnCode?: string;
  schedule?: "H" | "H1" | "X" | "OTC";
};

export const fetchNewItems = async (): Promise<WireNewItem[]> => (await api<{ rows: WireNewItem[] }>("GET", "/pharmacy/office/new-items")).rows;
export const approveNewItems = (itemIds: string[]): Promise<{ approved: string[] }> => api("POST", "/pharmacy/office/new-items/approve", { itemIds });
export const correctNewItem = async (itemId: string, patch: NewItemCorrection): Promise<WireNewItem | null> =>
  (await api<{ row: WireNewItem | null }>("POST", `/pharmacy/office/new-items/${encodeURIComponent(itemId)}/correct`, patch)).row;
export const rejectNewItem = (itemId: string, reason: string): Promise<{ itemId: string }> =>
  api("POST", `/pharmacy/office/new-items/${encodeURIComponent(itemId)}/reject`, { reason });
export const replaceWithExistingItem = (itemId: string, existingItemId: string): Promise<{ itemId: string; existingItemId: string }> =>
  api("POST", `/pharmacy/office/new-items/${encodeURIComponent(itemId)}/use-existing`, { existingItemId });

export const QUALITY_KEYS = [
  "no_gst_slab", "no_hsn", "no_counter_pack", "no_schedule", "ndps_storage_mismatch", "no_mrp", "no_shelf_location", "no_min_max", "near_duplicates",
] as const;
export type QualityKey = (typeof QUALITY_KEYS)[number];

export type WireQualityItem = {
  itemId: string; code: string; name: string; baseUom: string; medicineId: string | null; medicineName?: string | null;
  gstRateBps: number | null; hsnCode: string | null; schedule: string | null; storageClass: string; ndpsClass: string | null;
  packs: { uom: string; multiplier: number }[]; counterPack: { uom: string; multiplier: number } | null;
  mrpPaise: number | null; mrpUom?: string | null; shelf: string | null;
  levels: { minBase: number; reorderBase: number; maxBase: number } | null; onHandBase: number; onSale: boolean; pending?: boolean;
};
export type WireQuality = {
  store: { id: string; code: string; name: string };
  stores: { id: string; code: string; name: string }[];
  checks: { key: QualityKey; count: number; itemIds: string[] }[];
  items: WireQualityItem[];
  pairs: WireDuplicate[] | null;
};

export const fetchItemQuality = (storeId: string | null): Promise<WireQuality> =>
  api("GET", `/pharmacy/office/item-quality${storeId === null ? "" : `?${new URLSearchParams({ storeId }).toString()}`}`);
