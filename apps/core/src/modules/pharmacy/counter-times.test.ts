import { eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser, testCfg } from "../../../test/helpers/opd";
import { issueRx, line, seedPharmacyBase } from "../../../test/helpers/pharmacy";
import { grantPermissionToRole } from "../../kernel/auth/permissions";
import { pharmacyDispenses } from "../../kernel/db/schema";
import { claimDispense, findAtCounter } from "./claim";
import { counterTimes } from "./counter-times";
import { pharmacyMetrics } from "./metrics";
import { verifyDispense } from "./verify";
import type { PharmacyFixture } from "../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1071 — counter times beyond the spec's six checks (those are `acceptance/dispense-turnaround-1071.test.ts`): the IST
 * hour, balance tickets apart, who may read it and whose rows they get, the 92-day cap, and the Hospital numbers tab.
 * Rows carry hand-set stamps on 18 Aug; one ticket is claimed and verified for real on 17 Aug only to own an order.
 */
jest.setTimeout(120_000);

const D17 = "2026-08-17";
const D18 = "2026-08-18";
const at = (day: string, hhmm: string): Date => new Date(`${day}T${hhmm}:00+05:30`);
const plus = (t: Date, m: number): Date => new Date(t.getTime() + m * 60_000);
const range = { preset: "custom", from: D18, to: D18 };

describe("counterTimes (#1071)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let anchor: { orderId: string; prescriptionId: string; encounterId: string; patientId: string };
  let n = 0;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  afterEach(() => { fx.unregister(); });
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    const { issued } = await issueRx(db, fx, [line({ drug: "Crocin 500", medicineId: fx.med.crocin })], { at: at(D17, "09:30") });
    const found = await findAtCounter(db, testCfg, fx.pharmacist.actor, issued.qrPayload, at(D17, "09:40"));
    if (found.kind !== "dispense") throw new Error("no dispense");
    await claimDispense(db, fx.pharmacist.actor, { dispenseId: found.dispense.id, door: "rx_qr" }, at(D17, "09:45"));
    await verifyDispense(db, fx.pharmacist.actor, fx.decls, found.dispense.id, { lines: [{ lineIdx: 0, qtyBase: 10 }] }, at(D17, "09:46"));
    const row = (await db.select().from(pharmacyDispenses).where(eq(pharmacyDispenses.id, found.dispense.id)))[0]!;
    anchor = { orderId: row.orderId!, prescriptionId: row.prescriptionId, encounterId: row.encounterId, patientId: row.patientId };
  });

  /** A handed-over ticket received at `hhmm` on 18 Aug: waiting 5, check `verify`, pick 3, bill 2, hand over 1 — all by `by`. */
  async function ticket(hhmm: string, verify: number, by: string, balanceOf: string | null = null): Promise<string> {
    n += 1;
    const id = newId();
    const received = at(D18, hhmm);
    const claimed = plus(received, 5);
    const verified = plus(claimed, verify);
    const picked = plus(verified, 3);
    const billed = plus(picked, 2);
    await db.insert(pharmacyDispenses).values({
      id, dispenseNo: `PU-${String(n)}`, orderId: anchor.orderId, prescriptionId: anchor.prescriptionId, prescriptionVersion: 2000 + n,
      patientId: anchor.patientId, encounterId: anchor.encounterId, storeResourceId: fx.storeId, status: "handed_over", balanceOf,
      createdBy: by, createdAt: received, claimedBy: by, claimedAt: claimed, verifiedBy: by, verifiedAt: verified, pickedBy: by, pickedAt: picked,
      billedAt: billed, handedOverBy: by, handedOverAt: plus(billed, 1),
    });
    return id;
  }

  async function holder(username: string, role: string, perms: string[]): Promise<Actor> {
    await ensureRole(db, role);
    for (const p of perms) await grantPermissionToRole(db, fx.registry, role, p);
    return (await mkUser(db, username, [role])).actor;
  }

  it("groups by the IST hour of arrival and keeps balance tickets apart, in no other figure", async () => {
    const src = await ticket("09:05", 2, fx.pharmacist.id);
    await ticket("09:55", 4, fx.pharmacist.id);
    await ticket("23:30", 6, fx.pharmacist.id); // 18:00 UTC — still 18 Aug in IST
    await ticket("10:00", 30, fx.pharmacist.id, src); // the balance ("rest tomorrow") of the first
    const r = await counterTimes(db, await holder("the.owner", "owner", ["pharmacy.reports.read"]), range, at(D18, "23:59"));
    expect(r.hours!.map((h) => [h.hour, h.tickets, h.steps.verify.medianMin])).toEqual([[9, 2, 3], [23, 1, 6]]);
    expect(r.total!.tickets).toBe(3);
    expect(r.total!.steps.verify).toEqual({ n: 3, medianMin: 4, p90Min: 5.6 });
    expect(r.balance).toEqual({ tickets: 1, steps: expect.objectContaining({ verify: { n: 1, medianMin: 30, p90Min: 30 } }) as unknown });
    expect(r.slowest!.map((s) => s.minutes.verify)).toEqual([6, 4, 2]);
    expect(r.days!.map((d) => d.day)).toEqual([D18]);
  });

  it("is refused to a reader holding neither the office's reports nor the counter", async () => {
    await expect(counterTimes(db, fx.clerk.actor, range, at(D18, "12:00"))).rejects.toMatchObject({ code: "permission_denied" });
    await expect(counterTimes(db, { type: "system", id: "sweep" } as unknown as Actor, range, at(D18, "12:00"))).rejects.toMatchObject({ code: "permission_denied" });
  });

  it("reads at most 92 days: a financial year is refused, a quarter is read", async () => {
    const owner = await holder("the.owner", "owner", ["pharmacy.reports.read"]);
    await expect(counterTimes(db, owner, { preset: "fy" }, at("2026-11-29", "12:00"))).rejects.toMatchObject({ code: "invalid_range" });
    await expect(counterTimes(db, owner, { preset: "custom", from: "2026-06-02", to: "2026-09-01" }, at(D18, "12:00"))).resolves.toMatchObject({ view: "office" });
  });

  it("whose rows: the owner (staff figures) every person, the in-charge their own people only, an office reader with no pharmacy team none", async () => {
    await ticket("09:00", 2, fx.pharmacist.id);
    await ticket("09:10", 4, fx.aide.id);
    await ticket("09:20", 6, fx.clerk.id); // not a pharmacy role: on nobody's pharmacy team
    const owner = await holder("the.owner", "owner", ["pharmacy.reports.read", "staff.reports.read"]);
    expect((await counterTimes(db, owner, range, at(D18, "12:00"))).people!.map((p) => p.name)).toEqual(["aide.ravi", "clerk", "ph.mehta"]);
    const boss = await holder("ph.boss", "pharmacy_incharge", ["pharmacy.reports.read"]);
    expect((await counterTimes(db, boss, range, at(D18, "12:00"))).people!.map((p) => p.name)).toEqual(["aide.ravi", "ph.mehta"]);
    const accounts = await holder("accounts", "billing_manager", ["pharmacy.reports.read"]);
    const office = await counterTimes(db, accounts, range, at(D18, "12:00"));
    expect([office.view, office.people ?? []]).toEqual(["office", []]);
  });

  it("the Hospital numbers pharmacy tab carries the counter's medians over the same range", async () => {
    await ticket("09:00", 2, fx.pharmacist.id);
    await ticket("10:00", 4, fx.pharmacist.id);
    const m = await pharmacyMetrics(db, fx.pharmacist.actor, { from: D18, to: D18 });
    expect(m.counterTimes.verify).toEqual({ n: 2, medianMin: 3, p90Min: 3.8 });
    expect(m.counterTimes.counter).toEqual({ n: 2, medianMin: 9, p90Min: 9.8 });
  });
});
