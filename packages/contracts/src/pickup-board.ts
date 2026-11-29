import { z } from "zod";

/**
 * SPEC #1068 — THE PHARMACY PICKUP BOARD's wire (`GET /pharmacy/display`), the TV in the waiting area.
 *
 * Two columns, each a list of TOKENS and a count of the rest: Being prepared (a ticket claimed or verified) and Ready
 * (picked or billed). A token is the patient's OPD token for today, or, for a ticket with no token today (a paper
 * prescription, a balance ticket from another day), the last four digits of its P-number.
 *
 * The shape is strict and carries digits and two flags, nothing else: no patient, no medicine and no money field can
 * ride on it, so a confidential patient or a free dispense (0083) needs no case of its own. The controller parses its
 * own answer through `pickupBoardSchema` before it leaves, so a field added to the read is refused, not shown.
 */

/** At most this many tokens per column, oldest first; the rest are counted in `more`. */
export const PICKUP_BOARD_MAX_PER_COLUMN = 24;

/** `opd_token`: today's OPD token. `dispense_no`: the last four digits of the P-number (no token today). */
export const PICKUP_TOKEN_SOURCES = ["opd_token", "dispense_no"] as const;

export const pickupTokenSchema = z.strictObject({
  token: z.string().regex(/^\d{1,5}$/),
  source: z.enum(PICKUP_TOKEN_SOURCES),
  /** A balance ticket (`balance_of` set): the medicines owed from an earlier hand-over. */
  balance: z.boolean(),
});

export const pickupColumnSchema = z.strictObject({
  tokens: z.array(pickupTokenSchema).max(PICKUP_BOARD_MAX_PER_COLUMN),
  more: z.number().int().nonnegative(),
});

export const pickupBoardSchema = z.strictObject({
  /** The IST day the board reads, `YYYY-MM-DD`. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  preparing: pickupColumnSchema,
  ready: pickupColumnSchema,
});

export type PickupToken = z.infer<typeof pickupTokenSchema>;
export type PickupColumn = z.infer<typeof pickupColumnSchema>;
export type PickupBoard = z.infer<typeof pickupBoardSchema>;
