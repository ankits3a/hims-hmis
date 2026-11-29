import { and, asc, eq, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../../test/helpers/opd";
import { seedPharmacyBase, stockIn } from "../../../../test/helpers/pharmacy";
import { grantPermissionToRole } from "../../../kernel/auth/permissions";
import { seedSodPairs } from "../../../kernel/auth/sod";
import { withTx } from "../../../kernel/db/client";
import { events, pharmacyShortBook } from "../../../kernel/db/schema";
import { runDispatchCycle } from "../../../kernel/events/dispatcher";
import { SubscriptionBus } from "../../../kernel/events/subscriptions";
import { istDayString } from "../../../kernel/approvals/cumulative";
import {
  activateVendor, addVendorDocument, approveSupplierReturn, cancelPurchaseOrder, captureGrn, createPurchaseOrder, createSupplierReturn,
  decidePurchaseOrder, dispatchSupplierReturn, postGrn, postMovements, registerMaterialsApprovalTypes, registerVendor, runGateQc,
  sendPurchaseOrder, setStockLevel, stockLevelsAt, submitPurchaseOrder, updateItem,
} from "../../materials";
import {
  PHARMACY_SHORT_BOOK_CONSUMER, acceptLevelSuggestions, levelSuggestions, pharmacyManifest, rejectLevelSuggestion, runLevelSuggestions,
  shortBookConsumer, suggestLevels,
} from "../index";
import { addShortBookEntry, listOpenShortBook } from "../short-book";
import type { Actor } from "@hmis/contracts";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1067, spec docs/specs/1067-pharmacy-min-max-short-book.md (owner APPROVED 2026-11-29; ruling 0103
 * Q4): a suggested min / reorder / max for every item at the two counters, from 90 days of sales, shown as a preview a
 * person accepts or rejects; and the short book closed by the purchase itself — on order when a PO is sent, received
 * when the goods are posted, open again when the PO is cancelled or the goods go back within 7 days. The screens'
 * half is apps/web/src/screens/acceptance/min-max-1067.test.tsx.
 *
 * Every act is given its time, relative to the real clock (sales the last 90 days, receipts today), never pinned.
 */
const DAY = 86_400_000;
const HEAD_SEED: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };

jest.setTimeout(60_000);

describe("suggested min/max and the short book's closing rules (spec #1067)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;
  let head: { id: string; actor: Actor };
  const NOW = new Date();
  const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * DAY);
  const later = (n: number): Date => new Date(NOW.getTime() + n * DAY);
  const farExpiry = `${String(NOW.getUTCFullYear() + 2)}-12-31`;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    // Whoever sets levels today (`setStockLevel`: materials.po.raise) is who accepts or rejects a suggestion.
    for (const p of ["materials.po.raise", "materials.vendors.manage", "materials.grn.capture", "materials.grn.qc", "materials.returns.manage"]) {
      await grantPermissionToRole(db, fx.registry, "pharmacy", p);
    }
    await ensureRole(db, "materials_head");
    for (const p of ["materials.stock.read", "materials.returns.manage", "materials.returns.approve"]) await grantPermissionToRole(db, fx.registry, "materials_head", p);
    head = await mkUser(db, "mat.head", ["materials_head"]);
  });
  afterEach(() => { fx.unregister(); });

  /** `days` days of sales at the OPD counter, `perDay` tablets each day, one sale a day, the stock in the day before. */
  async function sold(itemId: string, perDay: number, days: number): Promise<string> {
    const batchId = await stockIn(db, fx, { itemId, batchNo: `H-${itemId.slice(-6)}`, qtyBase: perDay * days + 200, expiryDate: farExpiry, at: daysAgo(91) });
    await withTx(db, (tx) => postMovements(tx, HEAD_SEED, Array.from({ length: days }, (_, i) => ({
      resourceId: fx.storeId, batchId, qtyDelta: -perDay, reason: "consume" as const, refType: "test_sale", refId: newId(), occurredAt: daysAgo(i + 1),
    }))));
    return batchId;
  }
  const opdRow = async (itemId: string, at: Date = NOW) => (await levelSuggestions(db, A, at)).rows.find((r) => r.itemId === itemId && r.storeCode === "PHARM-OPD");
  const levelEvents = async () => db.select().from(events).where(eq(events.name, "stock_level.set")).orderBy(asc(events.seq));

  it("spec #1067 D1: an item selling 20 tablets a day, lead 3 days, Essential and B, at strips of 10, is suggested min 140, reorder 200, max 500", async () => {
    // The rule itself (ruling 0103 Q4: decision 0101's safety days V15/E7/D3, cover A7/B15/C30).
    expect(suggestLevels({ usePerDay: 20, leadDays: 3, vedClass: "E", abcClass: "B", packBase: 10, capBase: null }))
      .toEqual({ minBase: 140, reorderBase: 200, maxBase: 500 });
    // An unclassed drug counts as Essential and B.
    expect(suggestLevels({ usePerDay: 20, leadDays: 3, vedClass: null, abcClass: null, packBase: 10, capBase: null }))
      .toEqual({ minBase: 140, reorderBase: 200, maxBase: 500 });

    // And from the ledger: 90 days of 20 a day at the OPD counter.
    await withTx(db, (tx) => updateItem(tx, HEAD_SEED, fx.item.crocin, { leadTimeDays: 3, vedClass: "E", abcClass: "B" }));
    await sold(fx.item.crocin, 20, 90);
    const run = await runLevelSuggestions(db, A, NOW, { source: "now" });
    expect(run.itemsChecked).toBeGreaterThanOrEqual(3);
    const row = await opdRow(fx.item.crocin);
    expect(row).toMatchObject({
      kind: "suggest", usePerDay: 20, leadDays: 3, vedClass: "E", abcClass: "B",
      suggested: { minBase: 140, reorderBase: 200, maxBase: 500 }, current: null,
    });
  });

  it("spec #1067 D2: an item with fewer than 5 sales in 90 days gets 'Too few sales' and no suggestion", async () => {
    const batchId = await stockIn(db, fx, { itemId: fx.item.calpol, batchNo: "CP-1", qtyBase: 100, expiryDate: farExpiry, at: daysAgo(91) });
    await withTx(db, (tx) => postMovements(tx, HEAD_SEED, [10, 30, 50, 70].map((d) => ({
      resourceId: fx.storeId, batchId, qtyDelta: -5, reason: "consume" as const, refType: "test_sale", refId: newId(), occurredAt: daysAgo(d),
    }))));
    await runLevelSuggestions(db, A, NOW, { source: "now" });
    const preview = await levelSuggestions(db, A, NOW);
    expect(preview.rows.find((r) => r.itemId === fx.item.calpol)).toBeUndefined();
    expect(preview.setByHand.find((r) => r.itemId === fx.item.calpol && r.storeCode === "PHARM-OPD"))
      .toMatchObject({ kind: "too_few_sales", sales: 4, suggested: null });
    expect((await stockLevelsAt(db, fx.storeId, [fx.item.calpol])).size).toBe(0);
  });

  it("spec #1067 D3: Accept writes the level with a stock_level.set event; Reject needs a reason and hides the row next week", async () => {
    await withTx(db, (tx) => updateItem(tx, HEAD_SEED, fx.item.crocin, { leadTimeDays: 3 }));
    await withTx(db, (tx) => updateItem(tx, HEAD_SEED, fx.item.azithro, { leadTimeDays: 3 }));
    await sold(fx.item.crocin, 20, 90);
    await sold(fx.item.azithro, 10, 90);
    await runLevelSuggestions(db, A, NOW, { source: "now" });
    const crocin = (await opdRow(fx.item.crocin))!;
    const azithro = (await opdRow(fx.item.azithro))!;
    expect([crocin.kind, azithro.kind]).toEqual(["suggest", "suggest"]);

    // Only who sets levels today may accept.
    await expect(acceptLevelSuggestions(db, fx.aide.actor, [crocin.id], NOW)).rejects.toMatchObject({ code: "permission_denied" });
    await acceptLevelSuggestions(db, A, [crocin.id], NOW);
    expect((await stockLevelsAt(db, fx.storeId, [fx.item.crocin])).get(fx.item.crocin)).toEqual({ minBase: 140, reorderBase: 200, maxBase: 500 });
    const written = await levelEvents();
    expect(written).toHaveLength(1);
    expect(written[0]!.payload).toMatchObject({ itemId: fx.item.crocin, storeResourceId: fx.storeId, minBase: 140, reorderBase: 200, maxBase: 500, previous: null });

    await expect(rejectLevelSuggestion(db, A, azithro.id, "   ", NOW)).rejects.toMatchObject({ code: "reason_required" });
    await rejectLevelSuggestion(db, A, azithro.id, "festival stock is bought by hand", NOW);
    expect((await stockLevelsAt(db, fx.storeId, [fx.item.azithro])).size).toBe(0);
    expect(await levelEvents()).toHaveLength(1);

    // Next week's run: the rejected item is not shown again (its use moved less than 25%).
    await runLevelSuggestions(db, A, later(7), { source: "weekly" });
    const next = await levelSuggestions(db, A, later(7));
    expect(next.rows.find((r) => r.itemId === fx.item.azithro)).toBeUndefined();
    expect(next.setByHand.find((r) => r.itemId === fx.item.azithro)).toBeUndefined();
  });

  it("spec #1067 D4: each row's ₹ impact and the total equal the midpoint change × cost per base unit", async () => {
    await withTx(db, (tx) => updateItem(tx, HEAD_SEED, fx.item.crocin, { leadTimeDays: 3 }));
    await withTx(db, (tx) => updateItem(tx, HEAD_SEED, fx.item.azithro, { leadTimeDays: 3 }));
    await sold(fx.item.crocin, 20, 90);
    await sold(fx.item.azithro, 10, 90);
    await setStockLevel(db, A, { itemId: fx.item.crocin, storeResourceId: fx.storeId, minBase: 100, reorderBase: 150, maxBase: 300 }, NOW);
    await runLevelSuggestions(db, A, NOW, { source: "now" });
    const preview = await levelSuggestions(db, A, NOW);
    const crocin = preview.rows.find((r) => r.itemId === fx.item.crocin)!;
    const azithro = preview.rows.find((r) => r.itemId === fx.item.azithro)!;
    // The test batches cost ₹5 a tablet (500 paise per base unit).
    expect(crocin).toMatchObject({ current: { minBase: 100, reorderBase: 150, maxBase: 300 }, suggested: { minBase: 140, reorderBase: 200, maxBase: 500 }, costPerBasePaise: 500 });
    // ((140 + 500) / 2 − (100 + 300) / 2) × 500 = 120 × 500.
    expect(crocin.impactPaise).toBe(60_000);
    // No level today holds nothing at a midpoint: (70 + 250) / 2 × 500.
    expect(azithro).toMatchObject({ current: null, suggested: { minBase: 70, reorderBase: 100, maxBase: 250 }, costPerBasePaise: 500, impactPaise: 80_000 });
    for (const r of preview.rows) {
      if (r.impactPaise === null) continue;
      const mid = (l: { minBase: number; maxBase: number } | null): number => (l === null ? 0 : (l.minBase + l.maxBase) / 2);
      expect(r.impactPaise).toBe(Math.round((mid(r.suggested) - mid(r.current)) * r.costPerBasePaise!));
    }
    expect(preview.totalImpactPaise).toBe(preview.rows.reduce((s, r) => s + (r.impactPaise ?? 0), 0));
    expect(preview.totalImpactPaise).toBe(140_000);
  });

  it("spec #1067 D5: a run with nothing accepted changes no level", async () => {
    await sold(fx.item.crocin, 20, 90);
    await sold(fx.item.azithro, 10, 90);
    await setStockLevel(db, A, { itemId: fx.item.crocin, storeResourceId: fx.storeId, minBase: 100, reorderBase: 150, maxBase: 300 }, NOW);
    const before = await stockLevelsAt(db, fx.storeId, [fx.item.crocin, fx.item.azithro, fx.item.calpol]);
    await runLevelSuggestions(db, A, NOW, { source: "now" });
    await runLevelSuggestions(db, A, later(7), { source: "weekly" });
    expect((await levelSuggestions(db, A, later(7))).rows.length).toBeGreaterThan(0);
    expect(await stockLevelsAt(db, fx.storeId, [fx.item.crocin, fx.item.azithro, fx.item.calpol])).toEqual(before);
    expect(await levelEvents()).toHaveLength(1); // the one level set by hand above
  });

  // ═══ the short book's closing rules ═══

  async function aSupplier(code: string): Promise<string> {
    const { vendorId } = await withTx(db, (tx) => registerVendor(tx, fx.incharge.actor, { code, legalName: `${code} Distributors Pvt Ltd` }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, fx.incharge.actor, vendorId, NOW));
    return vendorId;
  }
  /** A PO for `strips` strips at the OPD counter: drafted and submitted by the pharmacist, approved by the head, sent. */
  async function sentPo(vendorId: string, itemId: string, strips: number): Promise<{ id: string; poNo: string }> {
    const po = await createPurchaseOrder(db, A, { vendorId, storeResourceId: fx.storeId, lines: [{ itemId, qtyPacks: strips, ratePaise: 5_000 }] }, { now: NOW });
    await submitPurchaseOrder(db, A, po.id, NOW);
    await decidePurchaseOrder(db, head.actor, po.id, "approve", "ok", NOW);
    const sent = await sendPurchaseOrder(db, A, po.id, NOW);
    return { id: sent.id, poNo: sent.poNo };
  }
  /** `strips` strips received and posted at the OPD counter (against `poId` when given). */
  async function received(vendorId: string, itemId: string, strips: number, batchNo: string, poId: string | null = null): Promise<string> {
    const { grnId } = await withTx(db, (tx) => captureGrn(tx, fx.incharge.actor, {
      vendorId, source: "challan", storeResourceId: fx.storeId, challanNo: `CH-${batchNo}`, challanDate: istDayString(NOW), now: NOW,
      ...(poId === null ? {} : { purchaseOrderId: poId }),
      lines: [{ itemId, uom: "strip", qtyInUom: strips, batchNo, expiryDate: farExpiry, mrpPaise: 9_000, mrpUom: "strip", unitCostPaise: 500 }],
    }));
    await withTx(db, (tx) => runGateQc(tx, fx.pharmacist.actor, grnId));
    await withTx(db, (tx) => postGrn(tx, fx.pharmacist.actor, grnId, NOW));
    return grnId;
  }
  /** The worker's dispatch, for the short book's consumer only, as the manifest declares it. */
  async function deliver(): Promise<void> {
    const bus = new SubscriptionBus();
    for (const s of pharmacyManifest.subscriptions) {
      if (PHARMACY_SHORT_BOOK_CONSUMER !== undefined && s.consumer === PHARMACY_SHORT_BOOK_CONSUMER) bus.on(s.consumer, s.event, shortBookConsumer(db));
    }
    await runDispatchCycle(db, bus, { now: new Date() });
  }
  const entryRow = async (id: string) => (await db.select().from(pharmacyShortBook).where(eq(pharmacyShortBook.id, id)))[0]!;

  it("spec #1067 D6: sending a PO with the item marks its open entry on order; posting a GRN of the full quantity closes it as received; half the quantity leaves it open for the other half", async () => {
    const vendorId = await aSupplier("ALPHA");
    const { entry } = await addShortBookEntry(db, A, { itemId: fx.item.crocin, drugName: "Crocin", qtyWanted: 20, source: "desk" }, NOW);

    const po = await sentPo(vendorId, fx.item.crocin, 2);
    await deliver();
    expect((await listOpenShortBook(db)).find((e) => e.id === entry.id)).toMatchObject({ purchaseOrderId: po.id, poNo: po.poNo, resolvedAt: null });

    // Half the quantity: still open, ten wanted.
    await received(vendorId, fx.item.crocin, 1, "CR-A", po.id);
    await deliver();
    expect((await listOpenShortBook(db)).find((e) => e.id === entry.id)).toMatchObject({ receivedBase: 10, stillWantedBase: 10, resolvedAt: null });

    // The other half: closed as received.
    await received(vendorId, fx.item.crocin, 1, "CR-B", po.id);
    await deliver();
    expect((await listOpenShortBook(db)).find((e) => e.id === entry.id)).toBeUndefined();
    expect(await entryRow(entry.id)).toMatchObject({ resolution: "received", receivedBase: 20 });

    // A second delivery of the same events changes nothing (the consumer is idempotent).
    await deliver();
    expect(await entryRow(entry.id)).toMatchObject({ resolution: "received", receivedBase: 20 });
  });

  it("spec #1067 D7: cancelling the PO returns the entry to open; a supplier return within 7 days opens a new linked entry", async () => {
    const vendorId = await aSupplier("ALPHA");
    // Cancel: on order, then open again with no PO.
    const { entry: calpol } = await addShortBookEntry(db, A, { itemId: fx.item.calpol, drugName: "Calpol", qtyWanted: 10, source: "desk" }, NOW);
    const po = await sentPo(vendorId, fx.item.calpol, 1);
    await deliver();
    expect((await listOpenShortBook(db)).find((e) => e.id === calpol.id)).toMatchObject({ purchaseOrderId: po.id });
    await cancelPurchaseOrder(db, A, po.id, "supplier has none", NOW);
    await deliver();
    expect((await listOpenShortBook(db)).find((e) => e.id === calpol.id)).toMatchObject({ purchaseOrderId: null, poNo: null, resolvedAt: null });

    // Return: received and closed, then sent back as damaged two days later — a new entry, linked; the closed row untouched.
    const { entry: crocin } = await addShortBookEntry(db, A, { itemId: fx.item.crocin, drugName: "Crocin", qtyWanted: 10, source: "desk" }, NOW);
    const grnId = await received(vendorId, fx.item.crocin, 1, "CR-DMG");
    await deliver();
    const closed = await entryRow(crocin.id);
    expect(closed).toMatchObject({ resolution: "received" });
    // The batch the GRN posted.
    const [batch] = (await db.execute(sql`select batch_id from grn_lines where grn_id = ${grnId}`)).rows as { batch_id: string }[];
    const ret = await createSupplierReturn(db, A, {
      vendorId, lines: [{ batchId: batch!.batch_id, storeResourceId: fx.storeId, qtyBase: 10, reason: "damaged", note: "strips crushed in the carton" }],
    }, { now: later(2) });
    await approveSupplierReturn(db, head.actor, ret.id, later(2));
    await dispatchSupplierReturn(db, fx.incharge.actor, ret.id, later(2));
    await deliver();
    const reopened = (await listOpenShortBook(db)).filter((e) => e.itemId === fx.item.crocin);
    expect(reopened).toEqual([expect.objectContaining({ source: "reopen", reopenedFrom: crocin.id, resolvedAt: null })]);
    expect(await entryRow(crocin.id)).toEqual(closed);
    const rows = await db.select().from(pharmacyShortBook).where(and(eq(pharmacyShortBook.itemId, fx.item.crocin), eq(pharmacyShortBook.storeResourceId, fx.storeId)));
    expect(rows).toHaveLength(2);
  });
});
