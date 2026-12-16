import type { StoresTowerClock, StoresTowerLane, WireTicket, WireTicketPerson } from "./stores";

/**
 * #1154 (spec items 5 and 6, slice R3) — the wire shapes of three Stores screens:
 *   · Requests (`/stores/requests`): today's requests from wards and departments, each with its board state;
 *   · Receive goods (`/stores/receive-goods`): a supplier's delivery into the central store (or a Stores sub-store),
 *     captured through materials' own GRN gate, signed by a second person through the non-drug QC;
 *   · Counts (`/stores/counts`): materials' blind counts, for Stores places only.
 * Types only: the server owns every rule (`apps/core/src/modules/stores/goods-in.ts`, `request-board.ts`).
 */

// ── Requests ──
/** One request on the Requests list: the ticket, and where it stands on the board (the control tower's own read). */
export type WireRequestRow = {
  ticket: WireTicket;
  /** The board lane; `stuck` wins over the lane it is stuck in (`under`). */
  lane: StoresTowerLane;
  under: Exclude<StoresTowerLane, "stuck">;
  /** Minutes on the lane's own clock (on the way: since the last hand-off; delivered: asked → received). */
  minutes: number;
  clock: { kind: StoresTowerClock; minutes: number } | null;
  /** Whose hands it is in now: the picker while picking, the porter (or the issuer) on the way. */
  holder: WireTicketPerson | null;
  floor: { id: string; code: string; name: string } | null;
};
export type WireRequestBoard = { at: string; rows: WireRequestRow[] };

// ── Places ──
/** A Stores place a delivery may go into, or a count may be taken at. Never a pharmacy store, never a shelf. */
export type WireStoresPlace = { id: string; code: string; name: string; kind: "central" | "sub" | "night" };

// ── Receive goods ──
/** A Stores item as the delivery form needs it: `dated` = its class carries a batch and an expiry. */
export type WireGoodsItem = {
  id: string; code: string; name: string; baseUom: string; dated: boolean;
  /** The cost of one base unit on the last paid delivery, for "same as last" / "5% above last". */
  lastCostPaise: number | null;
};
/** An open purchase order into a Stores place, with what is still to come on each line. */
export type WireGoodsOrder = {
  id: string; poNo: string; vendorId: string; vendorName: string; storeId: string; expectedDate: string | null;
  /** Counted in base units on the form: `orderedBase` is what is still to come, `unitCostPaise` the order's cost per base unit. */
  lines: {
    itemId: string; itemCode: string; itemName: string; baseUom: string; orderedBase: number;
    unitCostPaise: number; dated: boolean; lastCostPaise: number | null;
  }[];
};
/** A delivery already captured into a Stores place: waiting for the second person, or done. */
export type WireGoodsGrn = {
  id: string; grnNo: string; storeId: string; storeName: string; vendorName: string; challanNo: string; invoiceNo: string | null;
  status: string; capturedBy: WireTicketPerson; capturedAt: string; qcBy: WireTicketPerson | null; postedAt: string | null;
  poNo: string | null;
  lines: { itemId: string; itemName: string; qtyBase: number; baseUom: string; unitCostPaise: number; batchNo: string | null; expiryDate: string | null }[];
};
export type WireGoodsIn = {
  places: WireStoresPlace[];
  suppliers: { id: string; code: string; name: string }[];
  orders: WireGoodsOrder[];
  /** Captured in the last 7 days, or still waiting for the second person; newest first. */
  grns: WireGoodsGrn[];
  /** `capture`: may receive (`materials.grn.capture`); `sign`: may check and add to stock (`stores.grn.qc`). */
  may: { capture: boolean; sign: boolean };
  /** The hospital's two-person rule for GRNs (materials settings): the capturer may not check their own delivery. */
  twoPerson: boolean;
};
export type WireGoodsInCaptured = { grnId: string; grnNo: string };

// ── Counts ──
export type WireStoresCount = {
  id: string; storeId: string; storeCode: string; storeName: string;
  status: "counting" | "submitted" | "closed" | "cancelled";
  counter: WireTicketPerson; scheduledBy: string;
  frozenAt: string; countedAt: string | null; submittedAt: string | null; closedAt: string | null; closeNote: string | null;
  cancelReason: string | null; recountOf: string | null;
};
export type WireStoresCounts = {
  places: WireStoresPlace[];
  /** Every count at a Stores place (the manager's list, `materials.counts.manage`); empty for a counter. */
  counts: WireStoresCount[];
  /** The sheets the system gave the reader to count, at Stores places (`materials.counts.perform`). */
  mine: WireStoresCount[];
  may: { start: boolean; count: boolean };
};
