import { boardCards, requireTowerReader } from "./tower";
import { ticketTimeline } from "./timeline";
import { renderIssueVoucher } from "./voucher";
import type { WireRequestBoard, WireTicket } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { RenderedDocument } from "../../kernel/printing/document-kit";

/**
 * #1154 (spec item 5, slice R3) — THE REQUESTS LIST: today's requests from wards and departments, one row each.
 *
 * Not a new read of the tickets: it IS the control tower's (`tower.ts` `boardCards`), so the list, the tower, the Stuck
 * card and the chaser can never disagree about where a request is or how long it has been there. Every open request,
 * and the ones delivered today; a row carries the ticket (lines asked / approved / sent, the receipt, the shorts) and
 * the board's lane, minutes and holder. The drawer's timeline is the ticket's own read (`GET tickets/:id`).
 * Gated as the tower is (`stores.tower.read`: the materials head, the storekeeper, the duty manager).
 */
export async function requestBoard(db: Db, actor: Actor, now: Date = new Date()): Promise<WireRequestBoard> {
  await requireTowerReader(db, actor);
  const cards = await boardCards(db, now);
  return {
    at: now.toISOString(),
    rows: cards.map((c) => ({
      ticket: c.ticket as WireTicket, lane: c.card.lane, under: c.under, minutes: c.card.minutes, clock: c.card.clock,
      holder: c.card.holder, floor: c.card.floor,
    })),
  };
}

/**
 * "Print issue slip" from the browser: the same render the issue queued (`voucher.ts`), for whoever may read the
 * request (the timeline's own rule). Null when the request has not been issued: there is no slip yet.
 */
export async function issueSlip(db: Db, actor: Actor, indentId: string): Promise<RenderedDocument | null> {
  const timeline = await ticketTimeline(db, actor, indentId);
  return renderIssueVoucher(db, { indentId: timeline.indentId });
}
