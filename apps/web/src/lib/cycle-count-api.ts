import { api } from "./api";

/**
 * #1066 — the pharmacy's daily cycle count (`/pharmacy/cycle-counts`, `modules/pharmacy/cycle-count.ts`). Blind by
 * construction: nothing here carries a book quantity, so no screen can show one.
 */
export type WireCycleItem = {
  countId: string; storeCode: string; itemId: string; itemCode: string; itemName: string; shelfLocation: string | null;
  kind: "count" | "recount"; carried: boolean; done: boolean;
};
export type WireCycleDay = {
  day: string; perDay: number; storeCode: string | null; storeName: string | null; total: number; done: number; items: WireCycleItem[];
};
export type WireCycleSheet = {
  countId: string; kind: "count" | "recount"; storeCode: string; storeName: string; itemCode: string; itemName: string;
  shelfLocation: string | null; baseUom: string; pack: { uom: string; size: number } | null;
  lines: { lineId: string; batchNo: string; expiryDate: string | null }[];
};
export type CycleOutcome = "match" | "recount" | "miscount" | "adjustment" | "check" | "variance";
export type WireCycleResult = { countId: string; outcome: CycleOutcome; recountId: string | null; approvalId: string | null };
export type WireCycleStore = {
  storeCode: string; storeName: string; itemsWithStock: number; itemsCounted: number; countedPct: number;
  mismatches: number; confirmedNetPaise: number; confirmedAbsPaise: number;
};
export type WireCyclePerson = {
  userId: string; name: string; assigned: number; counted: number; missed: number; miscounts: number; mismatches: number;
  varianceNetPaise: number; varianceAbsPaise: number;
};
export type WireCycleTracker = { month: string; scope: "all" | "team" | "own"; perDay?: number; stores: WireCycleStore[]; people: WireCyclePerson[] };

export function fetchCycleToday(): Promise<WireCycleDay> {
  return api<WireCycleDay>("GET", "/pharmacy/cycle-counts/today");
}
export function fetchCycleSheet(countId: string): Promise<WireCycleSheet> {
  return api<WireCycleSheet>("GET", `/pharmacy/cycle-counts/${encodeURIComponent(countId)}/sheet`);
}
export function submitCycle(countId: string, lines: { lineId: string; countedQty: number }[]): Promise<WireCycleResult> {
  return api<WireCycleResult>("POST", `/pharmacy/cycle-counts/${encodeURIComponent(countId)}/submit`, { lines });
}
export function fetchCycleTracker(month: string | null): Promise<WireCycleTracker> {
  return api<WireCycleTracker>("GET", `/pharmacy/cycle-counts/tracker${month === null ? "" : `?month=${encodeURIComponent(month)}`}`);
}
export function saveCyclePerDay(perDay: number): Promise<{ perDay: number }> {
  return api<{ perDay: number }>("PUT", "/pharmacy/cycle-counts/settings", { perDay });
}

/** The strip helper: whole strips × the pack + loose units, in base units. Blank counts as nothing typed. */
export function baseUnits(strips: string, loose: string, packSize: number | null): number | null {
  const s = strips.trim() === "" ? 0 : Number(strips);
  const l = loose.trim() === "" ? 0 : Number(loose);
  if (strips.trim() === "" && loose.trim() === "") return null;
  if (!Number.isInteger(s) || !Number.isInteger(l) || s < 0 || l < 0) return null;
  return s * (packSize ?? 1) + l;
}
