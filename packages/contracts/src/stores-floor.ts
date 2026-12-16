import type { WireTicketPerson } from "./stores";

/**
 * #1154 (phase 2, slice R7) — the store floor's two reads. Types only: the server owns every rule
 * (`apps/core/src/modules/stores/floor.ts`). Nothing here writes; the acts stay the S2a/S2b intents.
 *
 *   · The pick list of one request (`GET /stores/tickets/:indentId/pick`): per line, what the supplying store can
 *     give now (the same "available" the issue reads: on hand, less reserved and frozen, never expired or recalled)
 *     and its batches oldest-expiry first, the order the issue takes them (FEFO).
 *   · A porter's "Done today" (`GET /stores/custody/done-today`): the requests the reader carried that left their
 *     hands since midnight IST, and how (received at the ward, handed to another porter, taken back by the store).
 */
export type WirePickLine = {
  lineIdx: number;
  itemId: string;
  itemCode: string;
  /** What the supplying store can issue of this item now. */
  available: number;
  /** Oldest expiry first (FEFO), at most three; `batchCount` says how many there are in all. */
  batches: { batchNo: string; expiryDate: string | null; available: number }[];
  batchCount: number;
};
export type WirePickList = { indentId: string; store: { id: string; code: string; name: string }; lines: WirePickLine[] };

export type WirePorterDoneHow = "delivered" | "handed_on" | "taken_over" | "brought_back";
export type WirePorterDone = {
  ticket: { id: string; indentNo: string };
  from: { id: string; name: string };
  to: { id: string; name: string };
  /** Lines on the request (what the bag held). */
  items: number;
  how: WirePorterDoneHow;
  /** Who took it from the reader: the ward's receiver, the next porter, the keeper. */
  by: WireTicketPerson | null;
  /** When it left the reader's hands, and how long they carried it. */
  at: string;
  minutes: number;
};
export type WirePorterDoneToday = { rows: WirePorterDone[] };
