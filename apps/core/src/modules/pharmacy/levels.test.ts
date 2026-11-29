import { asc, eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { mkUser } from "../../../test/helpers/opd";
import { seedPharmacyBase, stockIn } from "../../../test/helpers/pharmacy";
import { istDayString } from "../../kernel/approvals/cumulative";
import { grantPermissionToRole } from "../../kernel/auth/permissions";
import { seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { pharmacyLevelRuns, pharmacyLevelSuggestions } from "../../kernel/db/schema";
import {
  activateVendor, addVendorDocument, captureGrn, createPurchaseOrder, createStore, decidePurchaseOrder, postGrn, postMovements,
  registerMaterialsApprovalTypes, registerVendor, runGateQc, sendPurchaseOrder, submitPurchaseOrder, updateItem,
} from "../materials";
import { RETAIL_PHARMACY_STORE_CODE } from "./config";
import {
  acceptLevelSuggestions, lastWeeklySlot, levelImpactPaise, levelSuggestions, nextWeeklySlot, rejectLevelSuggestion, runLevelSuggestions,
  runWeeklyLevelSuggestionsIfDue, suggestLevels,
} from "./levels";
import type { Actor } from "@hmis/contracts";
import type { PharmacyFixture } from "../../../test/helpers/pharmacy";
import type { Db } from "../../kernel/db/client";

/**
 * Spec #1067 — the suggested levels' edges the acceptance file (acceptance/min-max-1067.test.ts) does not walk: the
 * other classes and the pack, the expiry cap, a stock-out not lowering use, the lead time's three sources, the 25%
 * rule after a rejection, the weekly slot, the walk-in counter, and a row a newer run replaced.
 */
describe("suggestLevels — the cover rule (ruling 0103 Q4)", () => {
  const base = { usePerDay: 20, leadDays: 3, vedClass: null, abcClass: null, packBase: 10, capBase: null };
  it("takes the safety days by VED and the cover days by ABC", () => {
    // Vital: 20 × 15 = 300; 20 × 18 = 360; + 20 × 7 (A) = 500.
    expect(suggestLevels({ ...base, vedClass: "V", abcClass: "A" })).toEqual({ minBase: 300, reorderBase: 360, maxBase: 500 });
    // Desirable, C: 20 × 3 = 60; 20 × 6 = 120; + 20 × 30 = 720.
    expect(suggestLevels({ ...base, vedClass: "d", abcClass: "c" })).toEqual({ minBase: 60, reorderBase: 120, maxBase: 720 });
  });
  it("rounds each figure up to the counter pack and keeps max above the reorder level", () => {
    // 2.3 a day, E/B, strips of 10: 16.1 → 20; 23 → 30; 57.5 → 60.
    expect(suggestLevels({ ...base, usePerDay: 2.3 })).toEqual({ minBase: 20, reorderBase: 30, maxBase: 60 });
    // A slow line: everything inside one strip still leaves a strip between reorder and max.
    expect(suggestLevels({ ...base, usePerDay: 0.06 })).toEqual({ minBase: 10, reorderBase: 10, maxBase: 20 });
    // Loose stock (no pack): whole units.
    expect(suggestLevels({ ...base, usePerDay: 2.3, packBase: 1 })).toEqual({ minBase: 17, reorderBase: 23, maxBase: 58 });
  });
  it("caps max at what sells before the nearest expiry less 30 days, and suggests nothing when that leaves no room", () => {
    expect(suggestLevels({ ...base, capBase: 455 })).toEqual({ minBase: 140, reorderBase: 200, maxBase: 450 });
    expect(suggestLevels({ ...base, capBase: 205 })).toBeNull();
    expect(suggestLevels({ ...base, usePerDay: 0 })).toBeNull();
  });
  it("prices the midpoint change", () => {
    expect(levelImpactPaise({ minBase: 100, reorderBase: 150, maxBase: 300 }, { minBase: 140, reorderBase: 200, maxBase: 500 }, 500)).toBe(60_000);
    expect(levelImpactPaise(null, { minBase: 70, reorderBase: 100, maxBase: 250 }, 333)).toBe(53_280);
    expect(levelImpactPaise({ minBase: 140, reorderBase: 200, maxBase: 500 }, { minBase: 70, reorderBase: 100, maxBase: 250 }, 500)).toBe(-80_000);
  });
});

describe("the weekly slot (Monday 06:00 IST)", () => {
  it("finds the latest and the next Monday 06:00 IST", () => {
    // Wed 2026-11-25 10:00 IST.
    const wed = new Date("2026-11-25T04:30:00.000Z");
    expect(lastWeeklySlot(wed).toISOString()).toBe("2026-11-23T00:30:00.000Z");
    expect(nextWeeklySlot(wed).toISOString()).toBe("2026-11-30T00:30:00.000Z");
    // Monday 05:59 IST is still last week's slot; 06:00 is this week's.
    expect(lastWeeklySlot(new Date("2026-11-30T00:29:00.000Z")).toISOString()).toBe("2026-11-23T00:30:00.000Z");
    expect(lastWeeklySlot(new Date("2026-11-30T00:30:00.000Z")).toISOString()).toBe("2026-11-30T00:30:00.000Z");
  });
});

describe("the run, the preview and the decision (spec #1067)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;
  const HEAD_SEED: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };
  const DAY = 86_400_000;
  const NOW = new Date();
  const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * DAY);
  const later = (n: number): Date => new Date(NOW.getTime() + n * DAY);
  const farExpiry = `${String(NOW.getUTCFullYear() + 2)}-12-31`;

  jest.setTimeout(60_000);
  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    for (const p of ["materials.po.raise", "materials.vendors.manage", "materials.grn.capture", "materials.grn.qc"]) await grantPermissionToRole(db, fx.registry, "pharmacy", p);
  });
  afterEach(() => { fx.unregister(); });

  /** Sales of `perDay` on each of the given days ago, at `resourceId` (the OPD counter by default). */
  async function salesOn(itemId: string, perDay: number, days: readonly number[], opts: { resourceId?: string; expiry?: string; stock?: number } = {}): Promise<string> {
    const resourceId = opts.resourceId ?? fx.storeId;
    const batchId = await stockIn(db, fx, { itemId, batchNo: `L-${newId().slice(-6)}`, qtyBase: opts.stock ?? perDay * days.length + 200, expiryDate: opts.expiry ?? farExpiry, at: daysAgo(91), resourceId });
    await withTx(db, (tx) => postMovements(tx, HEAD_SEED, days.map((d) => ({
      resourceId, batchId, qtyDelta: -perDay, reason: "consume" as const, refType: "test_sale", refId: newId(), occurredAt: daysAgo(d),
    }))));
    return batchId;
  }
  const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const rowOf = async (itemId: string, storeCode = "PHARM-OPD", at: Date = NOW) =>
    (await levelSuggestions(db, A, at)).rows.find((r) => r.itemId === itemId && r.storeCode === storeCode);

  it("divides by the days in stock, so a stock-out does not lower use", async () => {
    // 60 sales of 10 on days 90..31, then the shelf is empty for the last 30 days.
    await salesOn(fx.item.crocin, 10, range(31, 90), { stock: 600 });
    await runLevelSuggestions(db, A, NOW, { source: "now" });
    const row = await rowOf(fx.item.crocin);
    expect(row).toMatchObject({ usePerDay: 10, sales: 60, usedBase: 600 });
    expect(row!.daysInStock).toBeGreaterThanOrEqual(60);
    expect(row!.daysInStock).toBeLessThanOrEqual(61);
  });

  it("takes the lead time from the item, else the median of the last POs, else 3 days", async () => {
    await salesOn(fx.item.crocin, 10, range(1, 90));
    await salesOn(fx.item.calpol, 10, range(1, 90));
    await salesOn(fx.item.azithro, 10, range(1, 90));
    await withTx(db, (tx) => updateItem(tx, HEAD_SEED, fx.item.crocin, { leadTimeDays: 5 }));
    // Calpol: one PO sent today and received two days later.
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    const head = await mkUser(db, "mat.head", ["materials_head"]);
    const { vendorId } = await withTx(db, (tx) => registerVendor(tx, fx.incharge.actor, { code: "ALPHA", legalName: "ALPHA Distributors Pvt Ltd" }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, fx.incharge.actor, vendorId, NOW));
    const po = await createPurchaseOrder(db, A, { vendorId, storeResourceId: fx.storeId, lines: [{ itemId: fx.item.calpol, qtyPacks: 1, ratePaise: 5_000 }] }, { now: daysAgo(2) });
    await submitPurchaseOrder(db, A, po.id, daysAgo(2));
    await decidePurchaseOrder(db, head.actor, po.id, "approve", "ok", daysAgo(2));
    await sendPurchaseOrder(db, A, po.id, daysAgo(2));
    const { grnId } = await withTx(db, (tx) => captureGrn(tx, fx.incharge.actor, {
      vendorId, source: "challan", storeResourceId: fx.storeId, challanNo: "CH-L1", challanDate: istDayString(NOW), now: NOW, purchaseOrderId: po.id,
      lines: [{ itemId: fx.item.calpol, uom: "strip", qtyInUom: 1, batchNo: "CP-L1", expiryDate: farExpiry, mrpPaise: 9_000, mrpUom: "strip", unitCostPaise: 500 }],
    }));
    await withTx(db, (tx) => runGateQc(tx, fx.pharmacist.actor, grnId));
    await withTx(db, (tx) => postGrn(tx, fx.pharmacist.actor, grnId, NOW));

    await runLevelSuggestions(db, A, NOW, { source: "now" });
    expect(await rowOf(fx.item.crocin)).toMatchObject({ leadDays: 5, leadFrom: "item" });
    expect(await rowOf(fx.item.calpol)).toMatchObject({ leadDays: 2, leadFrom: "history" });
    expect(await rowOf(fx.item.azithro)).toMatchObject({ leadDays: 3, leadFrom: "default" });
  });

  it("says 'expiry too near' when the nearest batch leaves no room above the reorder level", async () => {
    const soon = istDayString(later(40));
    await salesOn(fx.item.crocin, 20, range(1, 90), { expiry: soon });
    await runLevelSuggestions(db, A, NOW, { source: "now" });
    const preview = await levelSuggestions(db, A, NOW);
    expect(preview.rows.find((r) => r.itemId === fx.item.crocin)).toBeUndefined();
    expect(preview.setByHand.find((r) => r.itemId === fx.item.crocin)).toMatchObject({ kind: "expiry_near", suggested: null });
  });

  it("hides a rejected item for 4 weeks unless its use moves more than 25%", async () => {
    await salesOn(fx.item.crocin, 10, range(1, 90));
    await salesOn(fx.item.azithro, 10, range(1, 90));
    await runLevelSuggestions(db, A, NOW, { source: "now" });
    await rejectLevelSuggestion(db, A, (await rowOf(fx.item.crocin))!.id, "kept by hand", NOW);
    await rejectLevelSuggestion(db, A, (await rowOf(fx.item.azithro))!.id, "kept by hand", NOW);
    // In the week after, crocin sells 100 a day for six days: its use rises by more than 25%. Azithro sells nothing more.
    await salesOn(fx.item.crocin, 100, [-1, -2, -3, -4, -5, -6]);
    await runLevelSuggestions(db, A, later(7), { source: "weekly" });
    expect(await rowOf(fx.item.crocin, "PHARM-OPD", later(7))).toMatchObject({ kind: "suggest" });
    expect(await rowOf(fx.item.azithro, "PHARM-OPD", later(7))).toBeUndefined();
    // Written, not shown.
    const hidden = await db.select().from(pharmacyLevelSuggestions).where(eq(pharmacyLevelSuggestions.status, "hidden"));
    expect(hidden.map((h) => h.itemId)).toEqual([fx.item.azithro]);
    // Five weeks on, the rejection no longer hides it.
    await runLevelSuggestions(db, A, later(35), { source: "weekly" });
    expect(await rowOf(fx.item.azithro, "PHARM-OPD", later(35))).toMatchObject({ kind: "suggest" });
  });

  it("covers the walk-in counter too, and only the latest run's open rows can be decided", async () => {
    const { resourceId: retailId } = await withTx(db, (tx) => createStore(tx, HEAD_SEED, { code: RETAIL_PHARMACY_STORE_CODE, name: "Walk-in retail pharmacy" }));
    await salesOn(fx.item.crocin, 20, range(1, 90), { resourceId: retailId });
    await runLevelSuggestions(db, A, NOW, { source: "now" });
    const retail = (await rowOf(fx.item.crocin, RETAIL_PHARMACY_STORE_CODE))!;
    expect(retail).toMatchObject({ storeResourceId: retailId, suggested: { minBase: 140, reorderBase: 200, maxBase: 500 } });
    // The OPD counter sold none of it: too few sales there, and nothing to list.
    expect((await levelSuggestions(db, A, NOW)).setByHand.find((r) => r.itemId === fx.item.crocin)).toBeUndefined();
    await runLevelSuggestions(db, A, NOW, { source: "now" });
    await expect(acceptLevelSuggestions(db, A, [retail.id], NOW)).rejects.toMatchObject({ code: "level_suggestion_closed" });
    const fresh = (await rowOf(fx.item.crocin, RETAIL_PHARMACY_STORE_CODE))!;
    await acceptLevelSuggestions(db, A, [fresh.id], NOW);
    await expect(acceptLevelSuggestions(db, A, [fresh.id], NOW)).rejects.toMatchObject({ code: "level_suggestion_closed" });
    await expect(rejectLevelSuggestion(db, A, fresh.id, "late", NOW)).rejects.toMatchObject({ code: "level_suggestion_closed" });
    await expect(levelSuggestions(db, fx.aide.actor, NOW)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(runLevelSuggestions(db, fx.aide.actor, NOW, { source: "now" })).rejects.toMatchObject({ code: "permission_denied" });
  });

  it("the weekly run runs once per Monday slot and records who ran it", async () => {
    await salesOn(fx.item.crocin, 20, range(1, 90));
    const first = await runWeeklyLevelSuggestionsIfDue(db, NOW);
    expect(first).toMatchObject({ source: "weekly" });
    expect(await runWeeklyLevelSuggestionsIfDue(db, new Date(NOW.getTime() + 60_000))).toBeNull();
    const runs = await db.select().from(pharmacyLevelRuns).orderBy(asc(pharmacyLevelRuns.at));
    expect(runs).toEqual([expect.objectContaining({ source: "weekly", runBy: "pharmacy-levels", itemsChecked: 3 })]);
    const preview = await levelSuggestions(db, A, NOW);
    expect(preview.lastRun).toMatchObject({ source: "weekly", itemsChecked: 3 });
    expect(preview.nextRunAt.getTime()).toBe(nextWeeklySlot(NOW).getTime());
  });
});
