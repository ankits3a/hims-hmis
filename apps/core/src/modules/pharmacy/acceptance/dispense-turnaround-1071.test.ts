import { eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { openSessionFor } from "../../../../test/helpers/billing";
import { ensureRole, mkUser, testCfg } from "../../../../test/helpers/opd";
import { issueRx, line, seedPharmacyBase, stockIn } from "../../../../test/helpers/pharmacy";
import { grantPermissionToRole } from "../../../kernel/auth/permissions";
import { patients, pharmacyDispenses } from "../../../kernel/db/schema";
import { billDispense, previewDispenseBill } from "../bill";
import { claimDispense, findAtCounter } from "../claim";
import { handOverDispense } from "../handover";
import { PharmacyReportsController } from "../pharmacy-reports.controller";
import { pickDispense } from "../pick";
import { verifyDispense } from "../verify";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1071, spec docs/specs/1071-pharmacy-dispense-turnaround.md (owner APPROVED 2026-11-29):
 * the counter's times, read from the stamps every step already writes on `pharmacy_dispenses`. The screen halves
 * of D4–D6 are the web's (`apps/web/src/screens/acceptance/pharmacy-counter-times-1071.test.tsx`).
 *
 * One ticket walks the real desk on 17 Aug (claim 10:00, verify 10:02, pick 10:07, bill 10:10, hand over 10:11);
 * the rest are rows written with hand-set stamps on 18 and 19 Aug, so every minute below is a hand computation.
 * Every range is passed explicitly; nothing here reads the clock.
 */
jest.setTimeout(180_000);

const D17 = "2026-08-17";
const D18 = "2026-08-18";
const D19 = "2026-08-19";
const at = (day: string, hhmm: string): Date => new Date(`${day}T${hhmm}:00+05:30`);
const plus = (t: Date, minutes: number): Date => new Date(t.getTime() + minutes * 60_000);

type Stamps = { wait: number; verify: number; pick: number; bill: number; hand: number };

describe("dispense turnaround: the counter's times (spec #1071)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let reports: PharmacyReportsController;
  let anchor: { id: string; orderId: string; prescriptionId: string; encounterId: string; patientId: string; tokenNo: number | null };
  let n = 0;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  afterEach(() => { fx.unregister(); });

  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    reports = new PharmacyReportsController(db);
    await openSessionFor(db, { id: fx.pharmacist.id }, 0);
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-1", qtyBase: 100, mrpPaise: 12_000 });

    /* The real desk, 17 Aug: queued 09:50, claim 10:00, verify 10:02, pick 10:07, bill 10:10, hand over 10:11. */
    const A = fx.pharmacist.actor;
    const { issued, tokenNo } = await issueRx(db, fx, [line({ drug: "Crocin 500", medicineId: fx.med.crocin, frequency: "TDS", durationDays: 5 })], { at: at(D17, "09:30") });
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, at(D17, "09:50"));
    if (found.kind !== "dispense") throw new Error("no dispense");
    const id = found.dispense.id;
    await claimDispense(db, A, { dispenseId: id, door: "rx_qr" }, at(D17, "10:00"));
    await verifyDispense(db, A, fx.decls, id, { lines: [{ lineIdx: 0, qtyBase: 15 }] }, at(D17, "10:02"));
    await pickDispense(db, A, fx.decls, id, {}, at(D17, "10:07"));
    const preview = await previewDispenseBill(db, A, id, at(D17, "10:10"));
    await billDispense(db, A, id, { tenders: [{ mode: "cash", amountPaise: preview.totals.netPayablePaise }] }, at(D17, "10:10"));
    await handOverDispense(db, A, fx.decls, id, {}, at(D17, "10:11"));
    const row = (await db.select().from(pharmacyDispenses).where(eq(pharmacyDispenses.id, id)))[0]!;
    anchor = { id, orderId: row.orderId!, prescriptionId: row.prescriptionId, encounterId: row.encounterId, patientId: row.patientId, tokenNo };
  });

  /**
   * A ticket written with hand-set stamps: received at `day hhmm`, then each step `s` minutes after the one before,
   * every step completed by `by`. `upTo` stops it early; `status: "cancelled"` cancels it where it stopped.
   */
  async function ticket(day: string, hhmm: string, s: Stamps, by: string, opts: { status?: "cancelled"; upTo?: keyof Stamps } = {}): Promise<string> {
    n += 1;
    const id = newId();
    const received = at(day, hhmm);
    const claimed = plus(received, s.wait);
    const verified = plus(claimed, s.verify);
    const picked = plus(verified, s.pick);
    const billed = plus(picked, s.bill);
    const handed = plus(billed, s.hand);
    const order: (keyof Stamps)[] = ["wait", "verify", "pick", "bill", "hand"];
    const last = order.indexOf(opts.upTo ?? "hand");
    const has = (k: keyof Stamps): boolean => order.indexOf(k) <= last;
    const reached = (["claimed", "verified", "picked", "billed", "handed_over"] as const)[last]!;
    await db.insert(pharmacyDispenses).values({
      id, dispenseNo: `PX-${String(n)}`, orderId: anchor.orderId, prescriptionId: anchor.prescriptionId,
      prescriptionVersion: 1000 + n, patientId: anchor.patientId, encounterId: anchor.encounterId, storeResourceId: fx.storeId,
      status: opts.status ?? reached, createdBy: by, createdAt: received,
      claimedBy: by, claimedAt: claimed,
      verifiedBy: has("verify") ? by : null, verifiedAt: has("verify") ? verified : null,
      pickedBy: has("pick") ? by : null, pickedAt: has("pick") ? picked : null,
      billedAt: has("bill") ? billed : null,
      handedOverBy: has("hand") ? by : null, handedOverAt: has("hand") ? handed : null,
      ...(opts.status === "cancelled" ? { cancelledBy: by, cancelledAt: plus(claimed, 30), cancelReason: "patient left" } : {}),
    });
    return id;
  }

  const range = (from: string, to: string): { preset: string; from: string; to: string } => ({ preset: "custom", from, to });
  async function owner(): Promise<Actor> {
    await ensureRole(db, "owner");
    for (const p of ["pharmacy.reports.read", "staff.reports.read"]) await grantPermissionToRole(db, fx.registry, "owner", p);
    return (await mkUser(db, "the.owner", ["owner"])).actor;
  }

  it("spec #1071 D1: a ticket claimed 10:00, verified 10:02, picked 10:07, billed 10:10 and handed over 10:11 adds 2, 5, 3 and 1 minutes to those steps and 11 to counter time", async () => {
    const r = await reports.counterTimes(await owner(), range(D17, D17));
    const s = r.total!.steps;
    expect([s.verify, s.pick, s.bill, s.handOver, s.counter].map((x) => [x.n, x.medianMin, x.p90Min]))
      .toEqual([[1, 2, 2], [1, 5, 5], [1, 3, 3], [1, 1, 1], [1, 11, 11]]);
    expect(s.wait).toEqual({ n: 1, medianMin: 10, p90Min: 10 }); // received 09:50, claimed 10:00
    expect(r.slowest!.map((t) => t.minutes)).toEqual([{ wait: 10, verify: 2, pick: 5, bill: 3, handOver: 1, counter: 11 }]);
    // the bill is the invoice's: its issuer is the person of that step
    const mine = await reports.counterTimes(fx.pharmacist.actor, range(D17, D17));
    expect(mine.mine.bill.n).toBe(1);
  });

  it("spec #1071 D2: medians and 90th percentiles per day equal a hand computation over a seeded set", async () => {
    const A = fx.pharmacist.id;
    // 18 Aug — verify 2, 4, 6, 10; counter 8, 12, 20, 30; waiting 5, 10, 15, 20.
    await ticket(D18, "09:00", { wait: 5, verify: 2, pick: 3, bill: 2, hand: 1 }, A);
    await ticket(D18, "10:00", { wait: 10, verify: 4, pick: 5, bill: 2, hand: 1 }, A);
    await ticket(D18, "11:00", { wait: 15, verify: 6, pick: 8, bill: 4, hand: 2 }, A);
    await ticket(D18, "12:00", { wait: 20, verify: 10, pick: 12, bill: 6, hand: 2 }, A);
    // 19 Aug — verify 1, 3, 8; counter 5, 9, 40.
    await ticket(D19, "09:00", { wait: 3, verify: 1, pick: 2, bill: 1, hand: 1 }, A);
    await ticket(D19, "10:00", { wait: 6, verify: 3, pick: 4, bill: 1, hand: 1 }, A);
    await ticket(D19, "16:00", { wait: 9, verify: 8, pick: 20, bill: 10, hand: 2 }, A);

    const r = await reports.counterTimes(await owner(), range(D18, D19));
    const day = (d: string) => r.days!.find((x) => x.day === d)!;
    // percentile_cont: the median of four is the mean of the middle two; p90 of k values sits at 0.9 × (k − 1).
    //   18 Aug verify [2,4,6,10]: median (4+6)/2 = 5; p90 at 2.7 → 6 + 0.7 × (10 − 6) = 8.8
    //   18 Aug counter [8,12,20,30]: median 16; p90 at 2.7 → 20 + 0.7 × 10 = 27
    //   18 Aug waiting [5,10,15,20]: median 12.5; p90 at 2.7 → 15 + 0.7 × 5 = 18.5
    //   19 Aug verify [1,3,8]: median 3; p90 at 1.8 → 3 + 0.8 × 5 = 7
    //   19 Aug counter [5,9,40]: median 9; p90 at 1.8 → 9 + 0.8 × 31 = 33.8
    //   both days verify [1,2,3,4,6,8,10]: median 4; p90 at 5.4 → 8 + 0.4 × 2 = 8.8
    //   both days counter [5,8,9,12,20,30,40]: median 12; p90 at 5.4 → 30 + 0.4 × 10 = 34
    expect(r.days!.map((d) => [d.day, d.tickets])).toEqual([[D18, 4], [D19, 3]]);
    expect(day(D18).steps.verify).toEqual({ n: 4, medianMin: 5, p90Min: 8.8 });
    expect(day(D18).steps.counter).toEqual({ n: 4, medianMin: 16, p90Min: 27 });
    expect(day(D18).steps.wait).toEqual({ n: 4, medianMin: 12.5, p90Min: 18.5 });
    expect(day(D19).steps.verify).toEqual({ n: 3, medianMin: 3, p90Min: 7 });
    expect(day(D19).steps.counter).toEqual({ n: 3, medianMin: 9, p90Min: 33.8 });
    expect(r.total!.steps.verify).toEqual({ n: 7, medianMin: 4, p90Min: 8.8 });
    expect(r.total!.steps.counter).toEqual({ n: 7, medianMin: 12, p90Min: 34 });
  });

  it("spec #1071 D3: a cancelled ticket and a 9-hour step are excluded and appear in the left-out count", async () => {
    const A = fx.pharmacist.id;
    await ticket(D18, "09:00", { wait: 5, verify: 2, pick: 3, bill: 2, hand: 1 }, A);
    await ticket(D18, "09:30", { wait: 5, verify: 4, pick: 6, bill: 2, hand: 1 }, A, { status: "cancelled", upTo: "pick" });
    await ticket(D18, "10:00", { wait: 5, verify: 2, pick: 9 * 60, bill: 3, hand: 1 }, A); // picked nine hours after the check

    const r = await reports.counterTimes(await owner(), range(D18, D18));
    expect(r.leftOut).toEqual({ cancelled: 1, overEightHours: 1 });
    expect(r.total!.tickets).toBe(2);
    expect(r.total!.steps.verify).toEqual({ n: 2, medianMin: 2, p90Min: 2 }); // the cancelled ticket's 4 is not here
    expect(r.total!.steps.pick).toEqual({ n: 1, medianMin: 3, p90Min: 3 }); // neither the 540 nor the cancelled 6
    expect(r.total!.steps.counter.n).toBe(1); // 9 h 6 min of counter time is over the cap as well
    expect(r.total!.steps.bill.n).toBe(2); // the long ticket's other steps stay in
  });

  it("spec #1071 D4: the in-charge sees a row per person; a pharmacist calling the same read gets only their own figure and the average", async () => {
    await ensureRole(db, "pharmacy_incharge");
    await grantPermissionToRole(db, fx.registry, "pharmacy_incharge", "pharmacy.reports.read");
    const boss = await mkUser(db, "ph.boss", ["pharmacy", "pharmacy_incharge"]);
    const third = await mkUser(db, "ph.third", ["pharmacy"]);
    const people = [{ id: fx.pharmacist.id, verify: 2 }, { id: fx.aide.id, verify: 4 }, { id: third.id, verify: 6 }];
    for (const p of people) {
      for (let i = 0; i < 12; i += 1) await ticket(D18, `${String(9 + Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 10).padStart(2, "0")}`, { wait: 5, verify: p.verify, pick: 3, bill: 2, hand: 1 }, p.id);
    }

    const supervisor = await reports.counterTimes(boss.actor, range(D18, D18));
    expect(supervisor.people!.map((p) => p.userId).sort()).toEqual(people.map((p) => p.id).sort());
    for (const p of people) expect(supervisor.people!.find((x) => x.userId === p.id)!.steps.verify).toEqual({ n: 12, medianMin: p.verify, p90Min: p.verify });
    expect(supervisor.people!.find((x) => x.userId === third.id)!.name).toBe("ph.third");

    const own = await reports.counterTimes(fx.pharmacist.actor, range(D18, D18));
    expect(own.view).toBe("own");
    expect(own.mine.verify).toEqual({ n: 12, enough: true, medianMin: 2, p90Min: 2 });
    expect(own.average.verify).toEqual({ enough: true, medianMin: 4, p90Min: 6 });
    expect([own.people, own.total, own.days, own.hours, own.balance, own.leftOut, own.slowest]).toEqual([null, null, null, null, null, null, null]);
    const wire = JSON.stringify(own);
    for (const other of [fx.aide.id, third.id, "aide.ravi", "ph.third"]) expect(wire).not.toContain(other);
  });

  it("spec #1071 D5: with 2 people in the range the average reads \"—\"", async () => {
    for (const [by, verify] of [[fx.pharmacist.id, 2], [fx.aide.id, 4]] as const) {
      for (let i = 0; i < 20; i += 1) await ticket(D18, `${String(9 + Math.floor(i / 6)).padStart(2, "0")}:${String((i % 6) * 10).padStart(2, "0")}`, { wait: 5, verify, pick: 3, bill: 2, hand: 1 }, by);
    }
    const own = await reports.counterTimes(fx.pharmacist.actor, range(D18, D18));
    expect(own.mine.verify).toEqual({ n: 20, enough: true, medianMin: 2, p90Min: 2 });
    for (const step of ["wait", "verify", "pick", "handOver", "counter"] as const) {
      expect(own.average[step]).toEqual({ enough: false, medianMin: null, p90Min: null });
    }
  });

  it("spec #1071 D6: the slowest-tickets list carries no patient name or UHID", async () => {
    const A = fx.pharmacist.id;
    await ticket(D18, "09:00", { wait: 5, verify: 2, pick: 3, bill: 2, hand: 1 }, A); // counter 8
    await ticket(D18, "10:00", { wait: 5, verify: 10, pick: 20, bill: 15, hand: 5 }, A); // counter 50
    await ticket(D19, "11:00", { wait: 5, verify: 4, pick: 6, bill: 3, hand: 2 }, A); // counter 15

    const r = await reports.counterTimes(await owner(), range(D17, D19));
    expect(r.slowest!.map((t) => t.minutes.counter)).toEqual([50, 15, 11, 8]);
    for (const t of r.slowest!) expect(Object.keys(t).sort()).toEqual(["day", "dispenseId", "dispenseNo", "minutes", "receivedAt", "token"]);
    const real = r.slowest!.find((t) => t.dispenseId === anchor.id)!;
    expect(real.dispenseNo).toMatch(/^P/);
    expect(real.token).toBe(anchor.tokenNo);
    const p = (await db.select({ name: patients.name, uhid: patients.uhid }).from(patients).where(eq(patients.id, anchor.patientId)))[0]!;
    const wire = JSON.stringify(r);
    expect(wire).not.toContain(p.uhid);
    expect(wire).not.toContain(p.name);
    expect(wire).not.toContain(anchor.patientId);
  });
});
