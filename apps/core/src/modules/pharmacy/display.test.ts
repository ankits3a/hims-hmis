import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { MON, MON2, issueRx, line, seedPharmacyBase, stockIn } from "../../../test/helpers/pharmacy";
import { mkPatient, testCfg } from "../../../test/helpers/opd";
import { pharmacyDispenses } from "../../kernel/db/schema";
import { claimDispense, findAtCounter } from "./claim";
import { pickupBoard } from "./display";
import { pickDispense } from "./pick";
import { verifyDispense } from "./verify";
import type { Actor } from "@hmis/contracts";
import type { PharmacyFixture } from "../../../test/helpers/pharmacy";
import type { Db } from "../../kernel/db/client";

/**
 * Spec #1068 — the pickup board's day and its balance mark, beside the acceptance file
 * (`acceptance/pickup-board-1068.test.ts`). Every step passes its time.
 */
const DAY_MS = 24 * 60 * 60_000;

describe("the pickup board read (spec #1068)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-1", qtyBase: 100, expiryDate: "2027-12-31", mrpPaise: 12000 });
  });
  afterEach(() => { fx.unregister(); });

  async function claimed(patientId?: string): Promise<{ id: string; tokenNo: number }> {
    const { issued, tokenNo } = await issueRx(db, fx, [line({ drug: "Crocin 500", medicineId: fx.med.crocin })], { at: MON, ...(patientId === undefined ? {} : { patientId }) });
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, MON2);
    if (found.kind !== "dispense" || tokenNo === null) throw new Error("no ticket");
    await claimDispense(db, A, { dispenseId: found.dispense.id, door: "rx_qr" }, MON2);
    return { id: found.dispense.id, tokenNo };
  }

  it("reads one IST day: a ticket claimed yesterday is not on today's board; picked today, it is Ready under its P-number", async () => {
    const t = await claimed();
    const nextDay = new Date(MON2.getTime() + DAY_MS);
    expect(await pickupBoard(db, nextDay)).toMatchObject({ day: "2026-08-18", preparing: { tokens: [], more: 0 }, ready: { tokens: [], more: 0 } });

    await verifyDispense(db, A, fx.decls, t.id, { lines: [{ lineIdx: 0, qtyBase: 10 }] }, nextDay);
    await pickDispense(db, A, fx.decls, t.id, {}, nextDay);
    const board = await pickupBoard(db, nextDay);
    const [row] = await db.select({ no: pharmacyDispenses.dispenseNo }).from(pharmacyDispenses).where(eq(pharmacyDispenses.id, t.id));
    // Yesterday's visit holds yesterday's token, so today it is the P-number's last four.
    expect(board.ready.tokens).toEqual([{ token: row!.no!.slice(-4), source: "dispense_no", balance: false }]);
  });

  it("marks a balance ticket, oldest first in its column", async () => {
    const first = await claimed();
    const other = await mkPatient(db, fx.clerk.actor, { name: "Kamla Bai", phone: "9123456780", ageYears: 61 });
    const second = await claimed(other.id);
    // The read maps `balance_of` to the mark; how a balance ticket is opened is `claim.ts`'s and #1046's subject.
    await db.update(pharmacyDispenses).set({ balanceOf: first.id }).where(eq(pharmacyDispenses.id, second.id));
    await db.update(pharmacyDispenses).set({ claimedAt: new Date(MON2.getTime() - 60_000) }).where(eq(pharmacyDispenses.id, second.id));

    const board = await pickupBoard(db, MON2);
    expect(board.preparing.tokens).toEqual([
      { token: String(second.tokenNo), source: "opd_token", balance: true },
      { token: String(first.tokenNo), source: "opd_token", balance: false },
    ]);
  });
});
