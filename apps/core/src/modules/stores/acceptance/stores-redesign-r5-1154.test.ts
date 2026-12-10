import { ONE_TIME_NOTICES, oneTimeNoticeVersion } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { acknowledgeNotice, noticeSeen } from "../../../kernel/copilot/ledger";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1154, spec docs/specs/1154-stores-redesign.md (owner APPROVED 2026-12-10), slice R5: D8, the server half.
 *
 * "A first sign-in to a Stores screen starts that role's walkthrough once; skip or finish is remembered per user."
 * Remembered ON THE SERVER, in the one-time notice store the copilot's staff notice already uses (`copilot_notice_acks`,
 * one row per user per notice number): each role's walkthrough is a notice number of its own, so a skip on one computer
 * holds on every computer, one person's skip is not another's, and neither touches the copilot notice. The screens'
 * half (first visit starts it, "?" replays it): apps/web/src/screens/acceptance/stores-redesign-r5-1154.test.tsx.
 */
describe("Stores redesign R5: the walkthrough is remembered per user on the server (spec #1154)", () => {
  let db: Db;
  let teardown: () => Promise<void>;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => { await truncateAll(db); });

  it("spec #1154 D8: skip or finish of a role's walkthrough is remembered for that user only, apart from the copilot notice and the other roles' walkthroughs", async () => {
    const keeper = oneTimeNoticeVersion("tour.stores.storekeeper");
    const manager = oneTimeNoticeVersion("tour.stores.manager");
    expect(keeper).not.toBeNull();
    expect(manager).not.toBeNull();
    // Every Stores role has its own walkthrough, and no two notices share a number with each other or with the copilot's.
    for (const role of ["manager", "storekeeper", "ward", "hod", "porter", "guard"]) expect(oneTimeNoticeVersion(`tour.stores.${role}`)).not.toBeNull();
    const numbers = Object.values(ONE_TIME_NOTICES);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(numbers).not.toContain(1);
    // A key nobody registered is refused, never stored.
    expect(oneTimeNoticeVersion("tour.stores.nobody")).toBeNull();
    expect(oneTimeNoticeVersion("")).toBeNull();

    expect(await noticeSeen(db, "keeper-1", keeper!)).toBe(false);
    await acknowledgeNotice(db, "keeper-1", keeper!);
    await acknowledgeNotice(db, "keeper-1", keeper!); // a second tap is harmless
    expect(await noticeSeen(db, "keeper-1", keeper!)).toBe(true);
    // Per user: a second storekeeper still meets their walkthrough.
    expect(await noticeSeen(db, "keeper-2", keeper!)).toBe(false);
    // Apart: the same person's copilot notice and another role's walkthrough are untouched.
    expect(await noticeSeen(db, "keeper-1")).toBe(false);
    expect(await noticeSeen(db, "keeper-1", manager!)).toBe(false);
    // And dismissing the copilot notice does not mark a walkthrough seen.
    await acknowledgeNotice(db, "keeper-2");
    expect(await noticeSeen(db, "keeper-2", keeper!)).toBe(false);
  });
});
