import { ApiError, api } from "./api";
import type {
  WireImportResult, WireItemRequest, WireOverBookCard, WireReorderLine, WireShelfView, WireStoresCategory, WireStoresItem, WireStoresPickers,
  WireStoresShelf, WireStoresStore, WireTicket, WireTicketTimeline, WireCustodyResult, WirePorterRow, WireCustodyLookup, WireReturnTicket, WireLateScan,
  WireGatePass, WireGatePassForm, WireGatePassLookup, WireGatePassScanResult, WireTowerSummary, WireTowerView,
  WireBulkBatch, WireBulkMatch, WireBulkSetup, WireBulkSummary, WireStockItem, WireStoresStock, WireStoresToday, StoresTrackMode,
} from "@hmis/contracts";
import type { WireRenderedDocument } from "./print-api";

/**
 * STORES S1 (#1111) — the client of `modules/stores/stores.controller.ts`. The wire shapes live in
 * `packages/contracts/src/stores.ts`; nothing a department screen reads carries money.
 */
const enc = encodeURIComponent;

/** The server's refusal code (`not_permitted`, `more_than_on_hand`…), or null for anything else. */
export function storesErrorCode(e: unknown): string | null {
  if (!(e instanceof ApiError)) return null;
  const body = e.body as { code?: unknown } | null;
  if (body !== null && typeof body === "object" && typeof body.code === "string") return body.code;
  return e.status === 403 ? "not_permitted" : null;
}

/* ── the shelf (department) ── */
export const getShelf = (shelfId: string): Promise<WireShelfView> => api("GET", `/stores/shelves/${enc(shelfId)}`);
export const myShelves = (): Promise<{ shelves: WireStoresShelf[] }> => api("GET", "/stores/my-shelves");
export const recordUse = (shelfId: string, itemId: string, qty: number): Promise<{ ledgerEntryIds: string[] }> =>
  api("POST", `/stores/shelves/${enc(shelfId)}/use`, { itemId, qty });
export const undoUse = (shelfId: string, rowId: string, reason: string): Promise<{ ledgerEntryId: string }> =>
  api("POST", `/stores/shelves/${enc(shelfId)}/undo`, { rowId, reason });
export const saveCheck = (shelfId: string, lines: { itemId: string; counted: number }[]): Promise<{ checkId: string; overBook: { itemId: string }[] }> =>
  api("POST", `/stores/shelves/${enc(shelfId)}/check`, { lines });
export const reorderDraft = (shelfId: string): Promise<{ lines: WireReorderLine[] }> => api("GET", `/stores/shelves/${enc(shelfId)}/reorder`);
export const saveReorder = (shelfId: string, lines: { itemId: string; qty: number }[]): Promise<{ draftId: string }> =>
  api("POST", `/stores/shelves/${enc(shelfId)}/reorder`, { lines });
export const receiveTransfer = (shelfId: string, transferId: string): Promise<{ status: string }> =>
  api("POST", `/stores/shelves/${enc(shelfId)}/receive`, { transferId });
export const requestItem = (shelfId: string, name: string): Promise<{ requestId: string }> =>
  api("POST", `/stores/shelves/${enc(shelfId)}/requests`, { name });
export const searchItems = (q: string): Promise<{ items: { id: string; code: string; name: string; baseUom: string; trackMode: string }[] }> =>
  api("GET", `/stores/search?q=${enc(q.trim())}`);

/* ── the masters (the materials head) ── */
export const listCategories = (): Promise<{ categories: WireStoresCategory[] }> => api("GET", "/stores/categories");
export const addCategory = (b: { code: string; name: string; nameHi?: string | null; parentId?: string | null }): Promise<{ categoryId: string }> =>
  api("POST", "/stores/categories", b);
export const listItems = (): Promise<{ items: WireStoresItem[] }> => api("GET", "/stores/items");
export const addItem = (b: {
  code: string; name: string; class: string; baseUom: string; categoryId: string | null; trackMode: StoresTrackMode | null; searchAliases?: string[];
}): Promise<{ itemId: string }> => api("POST", "/stores/items", b);
/** #1154 (R8, Setup's item drawer): the group, how it is kept and the other names — each its own audited act (decision 11). */
export const editItem = (itemId: string, b: { categoryId?: string; trackMode?: string; searchAliases?: string[]; reason?: string | null }): Promise<{ ok: true }> =>
  api("POST", `/stores/items/${enc(itemId)}`, b);
export const importItems = (rows: { code: string; name: string; class: string; baseUom: string; category: string; trackMode: string; aliases?: string | null }[], dryRun: boolean): Promise<WireImportResult> =>
  api("POST", "/stores/items/import", { rows, dryRun });
export const listStores = (): Promise<{ stores: WireStoresStore[] }> => api("GET", "/stores/stores");
export const addStore = (b: { code: string; name: string; kind: "central" | "sub" | "night" }): Promise<{ storeId: string }> => api("POST", "/stores/stores", b);
export const listAllShelves = (): Promise<{ shelves: WireStoresShelf[] }> => api("GET", "/stores/shelves");
export const addShelf = (b: { code: string; name: string; floorId: string; departmentId: string; suppliedBy: string }): Promise<{ shelfId: string }> =>
  api("POST", "/stores/shelves", b);
export const pickers = (): Promise<WireStoresPickers> => api("GET", "/stores/pickers");
export const setPar = (b: { shelfId: string; itemId: string; minBase: number; reorderBase: number; maxBase: number }): Promise<{ ok: true }> =>
  api("POST", "/stores/par", b);
export const listRequests = (): Promise<{ requests: WireItemRequest[] }> => api("GET", "/stores/requests?status=open");
export const resolveRequest = (requestId: string, outcome: "created" | "use_existing", itemId: string): Promise<{ ok: true }> =>
  api("POST", `/stores/requests/${enc(requestId)}/resolve`, { outcome, itemId });
export const overBookCards = (): Promise<{ cards: WireOverBookCard[] }> => api("GET", "/stores/cards");

/* ── S2a (#1112): tickets — raise, approve, pick, the timeline ── */
export type TicketPriority = "routine" | "urgent" | "emergency";
export const raiseTicket = (shelfId: string, b: { lines: { itemId: string; qtyBase: number }[]; priority: TicketPriority; emergencyReason?: string | null }): Promise<WireTicket> =>
  api("POST", `/stores/shelves/${enc(shelfId)}/tickets`, { ...b, channel: "phone" });
export const ticketsToApprove = (): Promise<{ tickets: WireTicket[] }> => api("GET", "/stores/tickets/to-approve");
export const ticketsToPick = (): Promise<{ tickets: WireTicket[] }> => api("GET", "/stores/tickets/to-pick");
export const getTicket = (indentId: string): Promise<{ ticket: WireTicket; timeline: WireTicketTimeline }> => api("GET", `/stores/tickets/${enc(indentId)}`);
export const approveTicket = (indentId: string, lines: { lineIdx: number; qtyBase: number }[]): Promise<WireTicket> =>
  api("POST", `/stores/tickets/${enc(indentId)}/approve`, { lines });
export const declineTicket = (indentId: string, reason: string): Promise<WireTicket> => api("POST", `/stores/tickets/${enc(indentId)}/decline`, { reason });
export const claimTicket = (indentId: string): Promise<WireTicket> => api("POST", `/stores/tickets/${enc(indentId)}/claim`, {});
/** S4 (#1114): a tagged line names the units the keeper scanned (`unitIds`); without lines the store issues what it can. */
export const issueTicket = (indentId: string, lines?: { lineIdx: number; qtyBase: number; unitIds?: string[] }[]): Promise<WireTicket> =>
  api("POST", `/stores/tickets/${enc(indentId)}/issue`, lines === undefined ? {} : { lines });

/* ── S2b (#1112): the custody chain, the receipt, "Add to open ticket?" ── */
/** S4b (#1114): `unitIds`, the tagged units the receiver scanned on a unit line (the rest of the line is the short). */
export type DeliverLine = { lineIdx: number; accepted: number; short?: number; wrong?: number; damaged?: number; unitIds?: string[] };
/** A key per post, so a retried tap records once (decision 14). */
const clientKey = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
export const ticketsToReceive = (): Promise<{ tickets: WireTicket[] }> => api("GET", "/stores/tickets/to-receive");
export const deliverTicket = (indentId: string, lines: DeliverLine[]): Promise<WireCustodyResult> =>
  api("POST", `/stores/tickets/${enc(indentId)}/deliver`, { lines, clientKey: clientKey(), scannedAt: new Date().toISOString() });
export const takeCustody = (code: string): Promise<WireCustodyResult> =>
  api("POST", "/stores/custody/take", { code, clientKey: clientKey(), scannedAt: new Date().toISOString() });
export const handOverCustody = (code: string, fromUserId: string): Promise<WireCustodyResult> =>
  api("POST", "/stores/custody/hand-over", { code, fromUserId, clientKey: clientKey(), scannedAt: new Date().toISOString() });
export const returnUndelivered = (indentId: string): Promise<WireCustodyResult> =>
  api("POST", `/stores/tickets/${enc(indentId)}/return-undelivered`, { clientKey: clientKey(), scannedAt: new Date().toISOString() });
export const myCustody = (): Promise<{ rows: WirePorterRow[] }> => api("GET", "/stores/custody/mine");
/* ── S2b UX pass (#1112): the porter's lookup, the keeper's take-back list and late scans ── */
export const custodyLookup = (code: string): Promise<WireCustodyLookup> => api("GET", `/stores/custody/lookup?code=${enc(code)}`);
export const ticketsComingBack = (): Promise<{ tickets: WireTicket[] }> => api("GET", "/stores/tickets/coming-back");
export const acceptReturn = (indentId: string): Promise<WireTicket> => api("POST", `/stores/tickets/${enc(indentId)}/accept-return`, {});
export const returnsToReceive = (): Promise<{ returns: WireReturnTicket[] }> => api("GET", "/stores/returns/to-receive");
export const receiveReturn = (transferId: string): Promise<WireReturnTicket> => api("POST", `/stores/returns/${enc(transferId)}/receive`, {});
export const lateScans = (): Promise<{ scans: WireLateScan[] }> => api("GET", "/stores/custody/late-scans");
export const confirmLateScan = (handoffId: string): Promise<{ ok: true }> => api("POST", `/stores/custody/late-scans/${enc(handoffId)}/confirm`, {});
export const openTicketFor = (shelfId: string): Promise<{ ticket: WireTicket | null }> => api("GET", `/stores/shelves/${enc(shelfId)}/open-ticket`);
/** UX pass (walk finding 5): the shelf's newest tickets, any stage — "My tickets". */
export const shelfTickets = (shelfId: string): Promise<{ tickets: WireTicket[] }> => api("GET", `/stores/shelves/${enc(shelfId)}/tickets`);
/** UX pass (walk finding 14): who a refused reader asks — the department's HOD — by shelf or by ticket. */
export type WireWhoToAsk = { department: { id: string; name: string }; ask: { id: string; name: string }[] };
export const whoToAsk = (at: { shelfId: string } | { indentId: string }): Promise<WireWhoToAsk> =>
  api("GET", "shelfId" in at ? `/stores/who-to-ask?shelfId=${enc(at.shelfId)}` : `/stores/who-to-ask?indentId=${enc(at.indentId)}`);
export const addToOpenTicket = (indentId: string, lines: { itemId: string; qtyBase: number }[]): Promise<{ ticket: WireTicket; added: string[]; alreadyOn: string[] }> =>
  api("POST", `/stores/tickets/${enc(indentId)}/add`, { lines });

/* ── S2c (#1119): gate passes — the store raises, the guard scans ── */
export type GatePassRaise =
  | { kind: "returnable"; storeId: string; purpose: "repair" | "calibration" | "refill" | "loan"; party: string; dueBack: string; lines: { itemId: string; qty: number }[]; note?: string | null }
  | { kind: "non_returnable"; refType: "supplier_return" | "write_off" | "scrap_sale"; refId: string; note?: string | null };
export const listGatePasses = (): Promise<{ passes: WireGatePass[] }> => api("GET", "/stores/gate-passes");
export const gatePassForm = (): Promise<WireGatePassForm> => api("GET", "/stores/gate-passes/form");
export const raiseGatePass = (input: GatePassRaise): Promise<WireGatePass> => api("POST", "/stores/gate-passes", input);
export const closeGatePass = (passId: string, reason: string): Promise<WireGatePass> => api("POST", `/stores/gate-passes/${enc(passId)}/close`, { reason });
export const gatePassPrint = (passId: string): Promise<WireRenderedDocument | null> => api("GET", `/stores/gate-passes/${enc(passId)}/print`);
export const gatePassLookup = (code: string): Promise<WireGatePassLookup> => api("GET", `/stores/gate-passes/lookup?code=${enc(code)}`);
export const scanGatePass = (code: string, act: "exit" | "entry", lines?: { itemId: string; qty: number }[]): Promise<WireGatePassScanResult> =>
  api("POST", "/stores/gate-passes/scan", { code, act, ...(lines === undefined ? {} : { lines }), clientKey: clientKey(), scannedAt: new Date().toISOString() });

/* ── S3 (#1113): the control tower and the owner's one line ── */
export const getTower = (): Promise<WireTowerView> => api("GET", "/stores/tower");
export const getTowerSummary = (): Promise<WireTowerSummary> => api("GET", "/stores/tower/summary");

/* ── #1164: add items in bulk from photos or any sheet ── */
export const bulkSetup = (): Promise<WireBulkSetup> => api("GET", "/stores/bulk/setup");
export const bulkBatches = (): Promise<{ batches: WireBulkSummary[] }> => api("GET", "/stores/bulk");
export const startBulk = (): Promise<WireBulkBatch> => api("POST", "/stores/bulk", {});
export const getBulk = (batchId: string): Promise<WireBulkBatch> => api("GET", `/stores/bulk/${enc(batchId)}`);
export const addBulkPage = (batchId: string, b: { name: string; mimeType: "image/jpeg" | "image/png"; imageBase64: string }): Promise<WireBulkBatch> =>
  api("POST", `/stores/bulk/${enc(batchId)}/pages`, b);
export const readBulkPages = (batchId: string): Promise<WireBulkBatch> => api("POST", `/stores/bulk/${enc(batchId)}/read`, {});
export const addBulkSheet = (batchId: string, b: {
  name: string; sha256: string | null; rows: number; columns: Record<string, string>;
  lines: { name: string; unit: string | null; qty: number | null; ratePaise: number | null; gstRateBps?: number | null; code: string | null; category: string | null; batchNo: string | null; expiry: string | null }[];
}): Promise<WireBulkBatch> => api("POST", `/stores/bulk/${enc(batchId)}/sheet`, b);
export const bulkPageImage = (batchId: string, sourceId: string): Promise<{ mimeType: string; imageBase64: string }> =>
  api("GET", `/stores/bulk/${enc(batchId)}/pages/${enc(sourceId)}/image`);
export const matchBulk = (lines: { name: string; unit?: string | null; code?: string | null }[]): Promise<{ matches: WireBulkMatch[] }> =>
  api("POST", "/stores/bulk/match", { lines });
export type BulkSaveLine = {
  lineId: string; name: string; unit: string; qty: number | null; ratePaise: number | null;
  use: { kind: "existing"; itemId: string } | { kind: "new"; code: string; class: string; category: string; trackMode: string; aliases?: string | null };
};
export const saveBulk = (batchId: string, b: { storeId: string | null; lines: BulkSaveLine[] }): Promise<WireBulkBatch> =>
  api("POST", `/stores/bulk/${enc(batchId)}/save`, b);
export const signBulk = (batchId: string): Promise<WireBulkBatch> => api("POST", `/stores/bulk/${enc(batchId)}/sign`, {});
export const declineBulk = (batchId: string, reason: string): Promise<WireBulkBatch> => api("POST", `/stores/bulk/${enc(batchId)}/decline`, { reason });
export const discardBulk = (batchId: string): Promise<WireBulkBatch> => api("POST", `/stores/bulk/${enc(batchId)}/discard`, {});
/** The refusal's detail (`lines_refused` names each line), or null. */
export function storesErrorDetail(e: unknown): Record<string, unknown> | null {
  if (!(e instanceof ApiError)) return null;
  const body = e.body as { detail?: unknown } | null;
  return body !== null && typeof body === "object" && typeof body.detail === "object" && body.detail !== null ? body.detail as Record<string, unknown> : null;
}

/* ── #1154 (R2): Today and Stock ── */
export const getToday = (): Promise<WireStoresToday> => api("GET", "/stores/today");
export const getStock = (storeId?: string): Promise<WireStoresStock> =>
  api("GET", storeId === undefined ? "/stores/stock" : `/stores/stock?store=${enc(storeId)}`);
export const getStockItem = (itemId: string, storeId?: string): Promise<WireStockItem> =>
  api("GET", `/stores/stock/${enc(itemId)}${storeId === undefined ? "" : `?store=${enc(storeId)}`}`);
