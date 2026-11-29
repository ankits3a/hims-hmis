import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { PICKUP_BOARD_MAX_PER_COLUMN } from "@hmis/contracts";
import { istDayString, istDayWindow } from "../../kernel/approvals/cumulative";
import { opdEncounters, opdQueueEntries, pharmacyDispenses } from "../../kernel/db/schema";
import type { PickupBoard, PickupColumn, PickupToken } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * SPEC #1068 — **THE PICKUP BOARD**, what the TV in the pharmacy's waiting area shows: two columns of tokens.
 *
 *   Being prepared  a ticket in `claimed` or `verified` — a pharmacist has it in hand.
 *   Ready           a ticket in `picked` or `billed` — the medicine is on the counter; come to the window.
 *
 * Hand-over and cancel take a token off (the two terminal states are not read). Queued tickets are not shown: an
 * untouched ticket stays on the counter's line `QUEUED_CARRY_DAYS` (3), and most of those were filled elsewhere.
 *
 * ═══ A BOUNDED READ OF TODAY ═══
 *
 * The desk already polls `listQueue`, which has no limit (MAP §6). This read is not that: each column is the tickets
 * that ENTERED it during today's IST day (claimed today; picked today), oldest first, at most
 * `PICKUP_BOARD_MAX_PER_COLUMN`, plus one count for the "+N more". A ticket from an earlier day left open is the
 * desk's to close, not the hall's to watch. Three small queries per poll whatever the day's volume (plus the token
 * lookup for at most 48 visits). Only the OPD counter's tickets are `pharmacy_dispenses` rows; the walk-in counter
 * sells in one step and has no queue, so nothing here filters by store.
 *
 * ═══ THE TOKEN (DPDP) ═══
 *
 * Today's OPD token — the number on the patient's slip — read as the hand-over check reads it (`handover.ts`: the
 * visit's last `opd_queue_entries` row), and only when the visit's service date is today. A ticket with no token today
 * (a paper prescription's no-fee visit; a balance ticket from an earlier visit) shows the last four digits of its
 * P-number, which the counter says aloud. Nothing else leaves: no name, no alias (an alias on a public TV announces
 * that the person has one), no UHID, phone, medicine or amount — the wire (`pickupBoardSchema`) has no field for any
 * of them. No PHI access row is written, the OPD board's rule: a TV polling every fifteen seconds discloses a number.
 */
const PREPARING = ["claimed", "verified"] as const;
const READY = ["picked", "billed"] as const;

type Row = { id: string; dispenseNo: string | null; encounterId: string; balanceOf: string | null };

export async function pickupBoard(db: Db, now: Date): Promise<PickupBoard> {
  const day = istDayString(now);
  const { start, end } = istDayWindow(now);

  const read = async (states: readonly string[], since: typeof pharmacyDispenses.claimedAt | typeof pharmacyDispenses.pickedAt): Promise<{ rows: Row[]; total: number }> => {
    const where = and(inArray(pharmacyDispenses.status, [...states]), gte(since, start), lt(since, end));
    const rows = await db
      .select({ id: pharmacyDispenses.id, dispenseNo: pharmacyDispenses.dispenseNo, encounterId: pharmacyDispenses.encounterId, balanceOf: pharmacyDispenses.balanceOf })
      .from(pharmacyDispenses)
      .where(where)
      .orderBy(asc(since), asc(pharmacyDispenses.id))
      .limit(PICKUP_BOARD_MAX_PER_COLUMN);
    const [counted] = await db.select({ n: sql<number>`count(*)::int` }).from(pharmacyDispenses).where(where);
    return { rows, total: counted?.n ?? rows.length };
  };
  const preparing = await read(PREPARING, pharmacyDispenses.claimedAt);
  const ready = await read(READY, pharmacyDispenses.pickedAt);

  const encounterIds = [...new Set([...preparing.rows, ...ready.rows].map((r) => r.encounterId))];
  const tokenOf = new Map<string, number>();
  if (encounterIds.length > 0) {
    const entries = await db
      .select({ encounterId: opdQueueEntries.encounterId, tokenNo: opdQueueEntries.tokenNo })
      .from(opdQueueEntries)
      .innerJoin(opdEncounters, eq(opdEncounters.id, opdQueueEntries.encounterId))
      .where(and(inArray(opdQueueEntries.encounterId, encounterIds), eq(opdEncounters.serviceDate, day)))
      .orderBy(asc(opdQueueEntries.seq));
    for (const e of entries) tokenOf.set(e.encounterId, e.tokenNo); // the last row wins, as at the hand-over
  }

  const entry = (r: Row): PickupToken | null => {
    const balance = r.balanceOf !== null;
    const token = tokenOf.get(r.encounterId);
    if (token !== undefined) return { token: String(token), source: "opd_token", balance };
    const digits = (r.dispenseNo ?? "").replace(/\D/g, "");
    // A P-number is minted when the ticket is queued; a row without one has nothing the hall could hold.
    return digits === "" ? null : { token: digits.slice(-4).padStart(4, "0"), source: "dispense_no", balance };
  };
  const columnOf = (c: { rows: Row[]; total: number }): PickupColumn => {
    const tokens = c.rows.map(entry).filter((t): t is PickupToken => t !== null);
    return { tokens, more: Math.max(0, c.total - c.rows.length) };
  };
  return { day, preparing: columnOf(preparing), ready: columnOf(ready) };
}
