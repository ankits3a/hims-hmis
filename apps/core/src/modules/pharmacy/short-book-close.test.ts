import { and, eq, sql } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { seedPharmacyBase } from "../../../test/helpers/pharmacy";
import { istDayString } from "../../kernel/approvals/cumulative";
import { grantPermissionToRole } from "../../kernel/auth/permissions";
import { seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { events, pharmacyShortBook } from "../../kernel/db/schema";
import { runDispatchCycle } from "../../kernel/events/dispatcher";
import { SubscriptionBus } from "../../kernel/events/subscriptions";
import {
  activateVendor, addVendorDocument, approveSupplierReturn, captureGrn, createStore, createSupplierReturn, dispatchSupplierReturn, postGrn,
  registerMaterialsApprovalTypes, registerVendor, runGateQc,
} from "../materials";
import { RETAIL_PHARMACY_STORE_CODE } from "./config";
import { pharmacyManifest } from "./manifest";
import { addShortBookEntry, listCounterShortBook, noteAskedFor } from "./short-book";
import { PHARMACY_SHORT_BOOK_CONSUMER, shortBookConsumer } from "./short-book-close";
import type { Actor } from "@hmis/contracts";
import type { PharmacyFixture } from "../../../test/helpers/pharmacy";
import type { Db } from "../../kernel/db/client";

/**
 * Spec #1067 — the short book's closing rules at their edges (the acceptance file walks the main road): a row with no
 * quantity closes on the first receipt, a patients' row waits for what they asked, a receipt at the other counter
 * touches nothing, and a return more than 7 days after the receipt opens nothing.
 */
describe("the short book closed by the purchase (spec #1067)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;
  let head: { id: string; actor: Actor };
  let vendorId: string;
  const DAY = 86_400_000;
  const NOW = new Date();
  const later = (n: number): Date => new Date(NOW.getTime() + n * DAY);
  const farExpiry = `${String(NOW.getUTCFullYear() + 2)}-12-31`;

  jest.setTimeout(60_000);
  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    for (const p of ["materials.vendors.manage", "materials.grn.capture", "materials.grn.qc", "materials.returns.manage"]) await grantPermissionToRole(db, fx.registry, "pharmacy", p);
    await ensureRole(db, "materials_head");
    for (const p of ["materials.stock.read", "materials.returns.manage", "materials.returns.approve"]) await grantPermissionToRole(db, fx.registry, "materials_head", p);
    head = await mkUser(db, "mat.head", ["materials_head"]);
    ({ vendorId } = await withTx(db, (tx) => registerVendor(tx, fx.incharge.actor, { code: "ALPHA", legalName: "ALPHA Distributors Pvt Ltd" })));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, fx.incharge.actor, vendorId, NOW));
  });
  afterEach(() => { fx.unregister(); });

  async function received(itemId: string, strips: number, batchNo: string, storeResourceId = fx.storeId): Promise<string> {
    const { grnId } = await withTx(db, (tx) => captureGrn(tx, fx.incharge.actor, {
      vendorId, source: "challan", storeResourceId, challanNo: `CH-${batchNo}`, challanDate: istDayString(NOW), now: NOW,
      lines: [{ itemId, uom: "strip", qtyInUom: strips, batchNo, expiryDate: farExpiry, mrpPaise: 9_000, mrpUom: "strip", unitCostPaise: 500 }],
    }));
    await withTx(db, (tx) => runGateQc(tx, fx.pharmacist.actor, grnId));
    await withTx(db, (tx) => postGrn(tx, fx.pharmacist.actor, grnId, NOW));
    return ((await db.execute(sql`select batch_id from grn_lines where grn_id = ${grnId}`)).rows as { batch_id: string }[])[0]!.batch_id;
  }
  async function deliver(): Promise<void> {
    const bus = new SubscriptionBus();
    for (const s of pharmacyManifest.subscriptions) if (s.consumer === PHARMACY_SHORT_BOOK_CONSUMER) bus.on(s.consumer, s.event, shortBookConsumer(db));
    await runDispatchCycle(db, bus, { now: new Date() });
  }
  async function returned(batchId: string, qtyBase: number, reason: "damaged", at: Date): Promise<void> {
    const r = await createSupplierReturn(db, A, { vendorId, lines: [{ batchId, storeResourceId: fx.storeId, qtyBase, reason, note: "back to the supplier" }] }, { now: at });
    await approveSupplierReturn(db, head.actor, r.id, at);
    await dispatchSupplierReturn(db, fx.incharge.actor, r.id, at);
  }
  const row = async (id: string) => (await db.select().from(pharmacyShortBook).where(eq(pharmacyShortBook.id, id)))[0]!;

  it("closes a row with no quantity on the first receipt, with the resolved event", async () => {
    const { entry } = await addShortBookEntry(db, A, { itemId: fx.item.crocin, drugName: "Crocin", source: "desk" }, NOW);
    await received(fx.item.crocin, 1, "CR-1");
    await deliver();
    expect(await row(entry.id)).toMatchObject({ resolution: "received", receivedBase: 10, resolvedBy: fx.pharmacist.id });
    const resolved = await db.select().from(events).where(eq(events.name, "short_book.resolved"));
    expect(resolved.map((e) => e.payload)).toEqual([{ entryId: entry.id, storeResourceId: fx.storeId, resolution: "received" }]);
  });

  it("a row patients asked for waits for what they asked; a receipt at the other counter touches nothing", async () => {
    const { resourceId: retailId } = await withTx(db, (tx) => createStore(tx, { type: "user", id: "01HMATERIALSHEAD00000000001" }, { code: RETAIL_PHARMACY_STORE_CODE, name: "Walk-in retail pharmacy" }));
    const asked = await noteAskedFor(db, A, { source: "counter_search", itemId: fx.item.calpol, qtyBase: 25 }, NOW);
    const id = asked.shortBook!.entry.id;
    await received(fx.item.calpol, 2, "CP-OPD"); // the OPD counter's receipt
    await deliver();
    expect(await row(id)).toMatchObject({ receivedBase: 0, resolvedAt: null });
    await received(fx.item.calpol, 2, "CP-R1", retailId);
    await deliver();
    expect((await listCounterShortBook(db)).find((e) => e.id === id)).toMatchObject({ receivedBase: 20, stillWantedBase: 5 });
    await received(fx.item.calpol, 1, "CP-R2", retailId);
    await deliver();
    expect(await row(id)).toMatchObject({ resolution: "received", receivedBase: 30 });
  });

  it("a return more than 7 days after the receipt opens nothing", async () => {
    const { entry } = await addShortBookEntry(db, A, { itemId: fx.item.crocin, drugName: "Crocin", qtyWanted: 10, source: "desk" }, NOW);
    const batchId = await received(fx.item.crocin, 3, "CR-2");
    await deliver();
    expect(await row(entry.id)).toMatchObject({ resolution: "received" });
    await returned(batchId, 10, "damaged", later(8));
    await deliver();
    const crocin = await db.select().from(pharmacyShortBook).where(and(eq(pharmacyShortBook.itemId, fx.item.crocin), eq(pharmacyShortBook.storeResourceId, fx.storeId)));
    expect(crocin.map((r) => r.id)).toEqual([entry.id]);
  });
});
