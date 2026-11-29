import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { openSessionFor } from "../../../test/helpers/billing";
import { MON, MON2, issueRx, line, seedPharmacyBase, stockIn } from "../../../test/helpers/pharmacy";
import { ensureRole, mkUser, testCfg } from "../../../test/helpers/opd";
import { grantPermissionToRole } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import { events, items } from "../../kernel/db/schema";
import { addMedicine, addSalt } from "../formulary";
import {
  activateVendor, addVendorDocument, createPurchaseOrder, createStore, effectiveRegulation, registerItem, registerVendor, uomsByItems,
} from "../materials";
import { shelfIndex } from "./auto-match";
import { claimDispense, findAtCounter } from "./claim";
import { RETAIL_PHARMACY_STORE_CODE } from "./config";
import { stockForDoctor } from "./doctor-stock";
import { approveNewItems, correctNewItem, newItemsQueue, rejectNewItem } from "./item-approval";
import { officeNeeds } from "./office-needs";
import { planPurchaseDrafts } from "./purchase-drafts";
import { importPriceList } from "./price-list-import";
import { previewPaperDispense, recordRetailLicence, sellRetail } from "./retail";
import { shelfByMedicine } from "./shelf";
import { addShortBookEntry } from "./short-book";
import { createStockDrug } from "./stock-drug";
import { verifyDispense } from "./verify";
import { catalogueQuality } from "./catalogue-quality";
import type { NewStockDrug } from "./stock-drug";
import type { PharmacyFixture } from "../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { DocumentStore } from "../../kernel/documents/store";

/**
 * #1069 — every door a pending item must not pass, one test each (the spec's done-means are the acceptance file;
 * this is the sweep the brief asked for): the walk-in sale and the downtime paper sheet (`retail.ts`), verify
 * (`verify.ts`), the brand auto-match (`auto-match.ts`), the shelf's default choice (`shelf.ts`), the doctor's stock
 * view, the purchase order (`materials/purchase-orders.ts`) and the agent's drafts from the short book
 * (`purchase-drafts.ts`). Plus the rules around the decision: the right, the default for other items, corrections,
 * and the office's needs row after 24 hours.
 */
const HEAD: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };
const docs: DocumentStore = { put: async () => {}, get: async () => Buffer.alloc(0), remove: async () => {} };
const HOUR = 3_600_000;

describe("a new drug waits for a second look (#1069): the doors", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    for (const p of ["materials.items.manage", "materials.vendors.manage", "materials.po.raise"]) await grantPermissionToRole(db, fx.registry, "pharmacy", p);
    await openSessionFor(db, { id: fx.pharmacist.id }, 0);
  });
  afterEach(() => { fx.unregister(); });

  async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
    try {
      await p;
      return undefined;
    } catch (e) {
      return (e as { code?: string }).code ?? String(e);
    }
  }

  async function incharge(): Promise<{ id: string; actor: Actor }> {
    await ensureRole(db, "pharmacy_incharge");
    for (const p of ["pharmacy.items.approve", "pharmacy.retail.manage"]) await grantPermissionToRole(db, fx.registry, "pharmacy_incharge", p);
    return mkUser(db, "ph.boss", ["pharmacy", "pharmacy_incharge"]);
  }

  async function medicine(brandName: string, salt = `${brandName} salt`): Promise<string> {
    return withTx(db, async (tx) => {
      const s = await addSalt(tx, A, { name: salt, drugClass: `${salt} class` });
      return (await addMedicine(tx, A, {
        brandName, form: "tablet", routeClass: "systemic", strengthLabel: "650 mg", scheduleFlag: "OTC", salts: [{ saltId: s.saltId, strength: "650 mg" }],
      })).medicineId;
    });
  }

  const newDrug = (medicineId: string, brandName: string, over: Partial<NewStockDrug> = {}): NewStockDrug => ({
    brandName, strength: "650 mg", medicineId, form: "tablet", packType: "tablet_strip", packSize: 15,
    hsnCode: "30049099", gstRateBps: 1200, schedule: null, mrpPerPackPaise: 3200, storage: "ambient", ...over,
  });

  async function pendingDrug(brand = "Dolo 650"): Promise<{ itemId: string; medicineId: string }> {
    const medicineId = await medicine(brand);
    const made = await createStockDrug(db, A, newDrug(medicineId, brand), MON);
    return { itemId: made.itemId, medicineId };
  }

  async function aSupplier(): Promise<string> {
    const { vendorId } = await withTx(db, (tx) => registerVendor(tx, A, { code: "MEDPLUS", legalName: "MEDPLUS Distributors Pvt Ltd" }));
    await withTx(db, (tx) => addVendorDocument(tx, A, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, A, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, A, vendorId, MON));
    return vendorId;
  }

  it("an item made any other way, and every item from before, is approved: the default says so", async () => {
    const { itemId } = await withTx(db, (tx) => registerItem(tx, HEAD, {
      code: "PLAIN1", name: "Plain tablet", class: "drug", baseUom: "tablet", batchTracked: true, formularyMedicineId: fx.med.ibuprofen, gstRateBps: 1200,
    }));
    const [row] = await db.select().from(items).where(eq(items.id, itemId));
    expect({ state: row!.approvalState, asked: row!.approvalAskedBy }).toEqual({ state: "approved", asked: null });
    const [seeded] = await db.select().from(items).where(eq(items.id, fx.item.crocin));
    expect(seeded!.approvalState).toBe("approved");
  });

  it("walk-in counter: the sale itself (not only its preview) refuses a pending item", async () => {
    const boss = await incharge();
    const { itemId, medicineId } = await pendingDrug();
    const { resourceId } = await withTx(db, (tx) => createStore(tx, HEAD, { code: RETAIL_PHARMACY_STORE_CODE, name: "Walk-in retail pharmacy" }));
    await recordRetailLicence(db, boss.actor, {
      form20No: "RLF20-1069", form21No: "RLF21-1069", validFrom: "2026-01-01", validTo: "2030-12-31", pharmacistInCharge: "In-charge",
    }, MON);
    await stockIn(db, fx, { itemId, batchNo: "R1", qtyBase: 30, resourceId, mrpPaise: 3200, mrpUom: "strip" });
    expect(await codeOf(sellRetail(db, docs, A, {
      customer: { register: { name: "Ramesh Patil", sex: "male", ageYears: 52, phone: "9822001122" } },
      lines: [{ medicineId, itemId, qtyBase: 15 }], tenders: [{ mode: "cash", amountPaise: 3200 }],
    }, undefined, MON))).toBe("item_pending_approval");
  });

  it("downtime paper sheet: a pending item is not entered as sold", async () => {
    const { itemId, medicineId } = await pendingDrug();
    await stockIn(db, fx, { itemId, batchNo: "D1", qtyBase: 30, mrpPaise: 3200, mrpUom: "strip" });
    expect(await codeOf(previewPaperDispense(db, A, { storeCode: "PHARM-OPD", occurredAt: MON, lines: [{ medicineId, qtyBase: 15 }] }, MON2)))
      .toBe("item_pending_approval");
  });

  it("verify: a prescribed line whose only brand is pending is laid out on the claim and refused at verify", async () => {
    const { itemId, medicineId } = await pendingDrug();
    const { issued } = await issueRx(db, fx, [line({ drug: "Dolo 650", medicineId })], { at: MON });
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, MON2);
    if (found.kind !== "dispense") throw new Error("no dispense");
    const claimed = await claimDispense(db, A, { dispenseId: found.dispense.id, door: "rx_qr" }, MON2);
    expect(claimed.lines[0]?.item?.id).toBe(itemId);
    expect(await codeOf(verifyDispense(db, A, fx.decls, found.dispense.id, { lines: [{ lineIdx: 0, qtyBase: 15 }] }, MON2))).toBe("item_pending_approval");
  });

  it("the shelf: an approved brand is a medicine's own item before a pending twin with more stock; auto-match never offers a pending brand", async () => {
    const twin = await createStockDrug(db, A, newDrug(fx.med.calpol, "Calpol Plus", { strength: "500 mg" }), MON);
    await stockIn(db, fx, { itemId: twin.itemId, batchNo: "T1", qtyBase: 300, mrpPaise: 3200, mrpUom: "strip" });
    await stockIn(db, fx, { itemId: fx.item.calpol, batchNo: "C1", qtyBase: 10 });
    expect((await shelfByMedicine(db)).get(fx.med.calpol)?.item.id).toBe(fx.item.calpol);

    const { itemId: only, medicineId } = await pendingDrug("Pyrigesic 650");
    await stockIn(db, fx, { itemId: only, batchNo: "P1", qtyBase: 30, mrpPaise: 3200, mrpUom: "strip" });
    const ix = await shelfIndex(db);
    expect(ix.candidates.map((c) => c.itemId)).not.toContain(only);
    expect(ix.candidates.map((c) => c.medicineId)).not.toContain(medicineId);
  });

  it("the doctor's stock view shows none of a pending item's stock", async () => {
    const { itemId, medicineId } = await pendingDrug();
    await stockIn(db, fx, { itemId, batchNo: "S1", qtyBase: 30, mrpPaise: 3200, mrpUom: "strip" });
    expect((await stockForDoctor(db, [medicineId], MON))[0]?.available).toBe(0);
  });

  it("purchase order: a pending item is refused on an order line; approved, it is ordered", async () => {
    const boss = await incharge();
    const vendorId = await aSupplier();
    const { itemId } = await pendingDrug();
    const order = (): Promise<unknown> => createPurchaseOrder(db, A, { vendorId, storeResourceId: fx.storeId, lines: [{ itemId, qtyPacks: 2, ratePaise: 2000 }] });
    expect(await codeOf(order())).toBe("item_pending_approval");
    await approveNewItems(db, boss.actor, [itemId], MON2);
    expect(await codeOf(order())).toBeUndefined();
  });

  it("the agent's drafts: a short-book row for a pending item stays off every draft", async () => {
    await aSupplier();
    const { itemId } = await pendingDrug();
    await addShortBookEntry(db, A, { itemId, drugName: "Dolo 650", qtyWanted: 30, source: "desk" }, MON);
    const plan = await planPurchaseDrafts(db, MON);
    const ids = [...plan.groups.flatMap((g) => g.lines.map((l) => l.itemId)), ...plan.unassigned.map((l) => l.itemId)];
    expect(ids).not.toContain(itemId);
  });

  it("the decision needs pharmacy.items.approve; the asker cannot reject or correct their own; a decided item is not decided twice", async () => {
    const boss = await incharge();
    const { itemId } = await pendingDrug();
    expect(await codeOf(approveNewItems(db, fx.incharge.actor, [itemId], MON))).toBe("permission_denied");
    expect(await codeOf(newItemsQueue(db, fx.incharge.actor, MON))).toBe("permission_denied");
    expect(await codeOf(catalogueQuality(db, fx.incharge.actor, {}, MON))).toBe("permission_denied");

    await grantPermissionToRole(db, fx.registry, "pharmacy", "pharmacy.items.approve");
    expect(await codeOf(rejectNewItem(db, A, itemId, "typed twice", MON))).toBe("item_approval_own_request");
    expect(await codeOf(correctNewItem(db, A, itemId, { hsnCode: "30049011" }, MON))).toBe("item_approval_own_request");

    await approveNewItems(db, boss.actor, [itemId], MON2);
    expect(await codeOf(approveNewItems(db, boss.actor, [itemId], MON2))).toBe("item_not_pending");
    const decided = await db.select({ payload: events.payload }).from(events).where(eq(events.name, "item.approval_decided"));
    expect(decided.map((e) => e.payload)).toEqual([{ itemId, decision: "approved", note: null, replacedBy: null }]);
  });

  it("corrections: the pack and the MRP are put right before approval; the schedule also needs formulary.manage", async () => {
    const boss = await incharge();
    const { itemId } = await pendingDrug();
    await correctNewItem(db, boss.actor, itemId, { pack: { uom: "strip", multiplier: 10 }, mrpPerPackPaise: 2100 }, MON);
    expect(((await uomsByItems(db, [itemId])).get(itemId) ?? []).filter((u) => u.toBaseMultiplier > 1).map((u) => u.toBaseMultiplier)).toEqual([10]);
    expect((await effectiveRegulation(db, itemId, MON))?.mrpDefaultPaise).toBe(2100);

    await grantPermissionToRole(db, fx.registry, "pharmacy", "formulary.manage");
    const head = await mkUser(db, "mat.head", ["materials_head"]);
    await grantPermissionToRole(db, fx.registry, "materials_head", "pharmacy.items.approve");
    expect(await codeOf(correctNewItem(db, head.actor, itemId, { schedule: "H" }, MON))).toBe("permission_denied");
    await correctNewItem(db, boss.actor, itemId, { schedule: "H" }, MON); // the in-charge holds the counter's formulary.manage
    expect((await newItemsQueue(db, boss.actor, MON)).rows[0]?.schedule).toBe("H");
  });

  it("the office's needs list: a new item waiting past 24 hours is one row for the approver, not before", async () => {
    const boss = await incharge();
    await pendingDrug();
    const kinds = async (at: Date): Promise<string[]> => (await officeNeeds(db, boss.actor, at)).rows.map((r) => r.kind);
    expect(await kinds(new Date(MON.getTime() + 2 * HOUR))).not.toContain("new_items_waiting");
    const late = await officeNeeds(db, boss.actor, new Date(MON.getTime() + 25 * HOUR));
    expect(late.rows.find((r) => r.kind === "new_items_waiting")).toMatchObject({ source: "STOCK", params: { count: 1 }, ref: { kind: "newItems" } });
  });

  it("a brand turned away may be added again, put right: the rejected row is not a duplicate", async () => {
    const boss = await incharge();
    const { itemId, medicineId } = await pendingDrug();
    await rejectNewItem(db, boss.actor, itemId, "pack typed as 15, the strip holds 10", MON);
    const [gone] = await db.select().from(items).where(eq(items.id, itemId));
    expect({ state: gone!.approvalState, active: gone!.active, note: gone!.approvalNote }).toEqual({ state: "rejected", active: false, note: "pack typed as 15, the strip holds 10" });
    const again = await createStockDrug(db, A, newDrug(medicineId, "Dolo 650", { packSize: 10 }), MON2);
    expect(again.itemId).not.toBe(itemId);
    expect(again.code).toBe("DOLO650-2");
  });

  it("the price-list import's items wait too, named by their door", async () => {
    const boss = await incharge();
    const medicineId = await medicine("Febrex 650");
    const [made] = await importPriceList(db, A, [{
      line: 1, medicineId, brand: "Febrex 650", packType: "tablet_strip", packSize: 10, gstRateBps: 1200, hsnCode: "30049099", mrpPerPackPaise: 2500, storage: "ambient",
    }], MON);
    if (made === undefined || !made.ok) throw new Error("not imported");
    const row = (await newItemsQueue(db, boss.actor, MON)).rows.find((r) => r.itemId === made.itemId);
    expect(row).toMatchObject({ source: "price_list", missing: [] });
  });
});
