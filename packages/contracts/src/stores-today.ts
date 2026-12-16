import type { StoresTowerClock, StoresTrackMode, WireTicketPerson } from "./stores";

/**
 * #1154 (spec items 3 and 4, slice R2) — the store manager's and the storekeeper's Today, and Stock.
 *
 * Today is ONE work list read from the rows the tower, the planner, the buying desk, the counts and the paying desk
 * already keep (`apps/core/src/modules/stores/today.ts`): nothing about a job is stored. Stock is every Stores item with
 * where it is — the central store, the department shelves, on the way — read from the one ledger
 * (`apps/core/src/modules/stores/stock.ts`). Every number on both screens is data; the screens say the words.
 */

/** The work list's kinds, in the order the list shows them (the board's order: stuck first). */
export const STORES_TODAY_KINDS = ["stuck", "to_pick", "to_approve", "on_the_way", "running_low", "arriving", "count_due", "on_hold"] as const;
export type StoresTodayKind = (typeof STORES_TODAY_KINDS)[number];

/** A request on the list: the full number (the screen formats it "Request 0019"), where it goes, what it carries. */
export type WireTodayTicket = {
  indentNo: string;
  department: string;
  priority: "routine" | "urgent" | "emergency";
  lines: { name: string; qty: number; uom: string }[];
  /** Whose hands it is in (on the way), or who is picking it. */
  holder: WireTicketPerson | null;
  /** A stuck request: which clock broke. */
  clock: StoresTowerClock | null;
  /** The stage under a stuck card. */
  under: "requested" | "approved" | "picking" | "in_transit" | "delivered";
};

export type WireTodayJob =
  | { kind: "stuck" | "to_pick" | "to_approve" | "on_the_way"; id: string; refId: string; minutes: number; ticket: WireTodayTicket }
  | {
    kind: "running_low"; id: string; refId: string;
    item: { code: string; name: string; uom: string; onHand: number; minBase: number; reorderBase: number; maxBase: number; lastsDays: number | null; out: boolean };
  }
  | { kind: "arriving"; id: string; refId: string; po: { poNo: string; vendor: string; lines: number; expected: string | null; daysLate: number } }
  | { kind: "count_due"; id: string; refId: string; minutes: number; count: { place: string; status: "counting" | "submitted" } }
  | { kind: "on_hold"; id: string; refId: string; minutes: number; hold: { billId: string; billNo: string; vendor: string; kind: string } };

/** The "Set up the store" card's five steps (the materials head only; absent once every step is done). */
export type WireTodaySetup = {
  categories: number;
  centralStore: boolean;
  items: number;
  shelves: { done: number; of: number };
  staff: { storekeepers: number; shelfKeepers: number };
};

export type WireStoresToday = {
  at: string;
  /** The central store the list is about (its name heads the screen). */
  store: { id: string; code: string; name: string } | null;
  jobs: WireTodayJob[];
  /** The chips this reader sees, in order ("Bills on hold" only for a reader of the paying desk). */
  kinds: StoresTodayKind[];
  /** The at-a-glance tiles that have data behind them; a tile with no source is left out (never a made-up number). */
  tiles: { requestsToday: number; runningLow: number; givenAndReceivedPct: number | null };
  /** Null for a reader who does not hold the masters, and once every step is done. */
  setup: WireTodaySetup | null;
};

/* ═══════════════════════════════ Stock ═══════════════════════════════ */

export type StoresStockState = "ok" | "low" | "out" | "none";

/** One item's stock, read from the ledger's balances (spec #1154 D3: the parts add up to the ledger). */
export type WireCentralStock = {
  itemId: string;
  /** On hand at the central store(s). */
  central: number;
  /** On hand at department shelves, in all and per shelf. */
  departments: number;
  departmentPlaces: { placeId: string; departmentId: string | null; qty: number }[];
  /** On hand at the other Stores places (a sub-store, the night store). */
  otherStores: number;
  /** Between two signatures: issued and not yet received (or coming back). */
  inTransit: number;
};

export type WireStockRow = {
  itemId: string; code: string; name: string; group: string | null; groupId: string | null; baseUom: string; trackMode: StoresTrackMode;
  /** At the store the screen is looking at (the central store unless another is chosen). */
  inStore: number;
  central: number; departments: number; otherStores: number; inTransit: number;
  /** Usual stock at that store: order when below (`reorderBase`), fill up to (`maxBase`). */
  usual: { minBase: number; reorderBase: number; maxBase: number } | null;
  state: StoresStockState;
  expiring60: boolean;
  notMoved90: boolean;
  tagged: boolean;
};

export type WireStoresStock = {
  at: string;
  store: { id: string; code: string; name: string } | null;
  stores: { id: string; code: string; name: string; kind: string }[];
  groups: { id: string; name: string }[];
  items: WireStockRow[];
  /** What this reader may do from the drawer; the server asks again on every act. */
  may: { setUsual: boolean; editItem: boolean; askToBuy: boolean; give: boolean };
};

export type WireStockMove = {
  at: string;
  kind: "given" | "received" | "supplier" | "used" | "counted" | "opening" | "returned" | "adjusted";
  /** The Stores place the row is at, and the other end of a transfer. */
  place: string;
  other: string | null;
  /** Signed, at `place`. */
  qty: number;
  by: WireTicketPerson;
  /** The request a transfer answered (full number), or a GRN number. */
  indentNo: string | null;
  docNo: string | null;
};

export type WireStockItem = {
  row: WireStockRow;
  places: { id: string; name: string; kind: string; qty: number }[];
  transit: { indentId: string | null; indentNo: string | null; qty: number }[];
  moves: WireStockMove[];
  /** Issues from the store per day over the last 28 days, and how long what is there lasts at that rate. */
  usePerDay: number | null;
  lastsDays: number | null;
};
