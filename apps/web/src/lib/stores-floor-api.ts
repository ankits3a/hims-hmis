import { api } from "./api";
import type { WirePickList, WirePorterDoneToday } from "@hmis/contracts";

/**
 * #1154 (phase 2, slice R7) — the client of `modules/stores/floor.controller.ts`: the pick drawer's lines (what the
 * supplying store can issue now, oldest expiry first) and the porter's Done today. Reads only; every act on the store
 * floor stays in `lib/stores-api.ts` (claim, issue, take, hand over, bring back, the gate's scan).
 */
const enc = encodeURIComponent;

export const pickList = (indentId: string): Promise<WirePickList> => api("GET", `/stores/tickets/${enc(indentId)}/pick`);
export const porterDoneToday = (): Promise<WirePorterDoneToday> => api("GET", "/stores/custody/done-today");
