/**
 * #1154 (spec item 9, D8) — ONE-TIME NOTICES: things a person sees once and dismisses for good, on any computer.
 *
 * The server already keeps exactly this for the copilot's staff notice (owner ruling 2026-10-10: notice first):
 * `copilot_notice_acks`, one row per user per notice NUMBER (`apps/core/src/kernel/copilot/ledger.ts`). A walkthrough
 * that starts once per role and is remembered when skipped or finished is the same fact, so it is a notice number of
 * its own in the same store (`GET`/`POST /copilot/notice?key=`), not a new table. No key = the copilot's staff notice,
 * whose numbers are its own versions (1, 2, …); every key here is 1001 or above so the two can never meet.
 *
 * A key is only ever one of these: the server refuses any other, so a client cannot write arbitrary rows. A new
 * walkthrough (another module's) adds a line with the next free number; a number is never reused.
 */
export const ONE_TIME_NOTICES = {
  "tour.stores.manager": 1001,
  "tour.stores.storekeeper": 1002,
  "tour.stores.ward": 1003,
  "tour.stores.hod": 1004,
  "tour.stores.porter": 1005,
  "tour.stores.guard": 1006,
} as const;
export type OneTimeNoticeKey = keyof typeof ONE_TIME_NOTICES;

/** The notice number for a key, or null for a key nobody registered. */
export function oneTimeNoticeVersion(key: string): number | null {
  return Object.prototype.hasOwnProperty.call(ONE_TIME_NOTICES, key) ? ONE_TIME_NOTICES[key as OneTimeNoticeKey] : null;
}
