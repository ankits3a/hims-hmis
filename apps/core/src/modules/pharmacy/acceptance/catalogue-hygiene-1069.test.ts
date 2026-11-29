import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { openSessionFor } from "../../../../test/helpers/billing";
import { MON, MON2, MON3, issueRx, line, seedPharmacyBase, stockIn } from "../../../../test/helpers/pharmacy";
import { ensureRole, mkUser, testCfg } from "../../../../test/helpers/opd";
import { grantPermissionToRole } from "../../../kernel/auth/permissions";
import { seedSodPairs } from "../../../kernel/auth/sod";
import { withTx } from "../../../kernel/db/client";
import { items } from "../../../kernel/db/schema";
import { addMedicine, addSalt } from "../../formulary";
import {
  activateVendor, addVendorDocument, captureGrn, createStore, listItems, postGrn, registerItem, registerMaterialsApprovalTypes, registerVendor,
  runGateQc, updateItem,
} from "../../materials";
import * as pharmacy from "..";
import { addDispenseLine } from "../add-line";
import { claimDispense, findAtCounter } from "../claim";
import { RETAIL_PHARMACY_STORE_CODE } from "../config";
import { setItemGstSlab } from "../gst-slab";
import { previewRetailSale, recordRetailLicence, sellRetail } from "../retail";
import { registerSaleItem } from "../sale-items";
import { createStockDrug } from "../stock-drug";
import type { NewStockDrug } from "../stock-drug";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";
import type { DocumentStore } from "../../../kernel/documents/store";

/**
 * ACCEPTANCE — issue #1069, spec docs/specs/1069-pharmacy-catalogue-hygiene.md (owner APPROVED 2026-11-29, "Yes, build
 * all eight"). A drug made by the new-drug sheet, the price-list import or the invoice grid starts PENDING: it may be
 * received and shelved, but it is not sold, dispensed, added to a ticket or ordered until the pharmacy in-charge or the
 * materials head (never the person who asked) approves it. The items view counts missing data per store.
 *
 * The screen halves of D2 (the queue's "stock waiting") and D6 (the chip and its list) are the web's:
 * apps/web/src/screens/acceptance/catalogue-hygiene-1069.test.tsx.
 *
 * The new acts are read off the module's public surface (`import * as pharmacy from ".."`), so each test is red on its
 * own against a tree without them. Every act takes its time explicitly (the fixture's MON).
 */
const HEAD: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };
const docs: DocumentStore = { put: async () => {}, get: async () => Buffer.alloc(0), remove: async () => {} };

type Api = {
  newItemsQueue: (db: Db, actor: Actor, now: Date) => Promise<{ rows: { itemId: string; stockWaitingBase: number; baseUom: string; source: string; askedBy: { id: string } }[] }>;
  approveNewItems: (db: Db, actor: Actor, itemIds: string[], now: Date) => Promise<unknown>;
  correctNewItem: (db: Db, actor: Actor, itemId: string, patch: Record<string, unknown>, now: Date) => Promise<unknown>;
  rejectNewItem: (db: Db, actor: Actor, itemId: string, reason: string, now: Date) => Promise<unknown>;
  useExistingItem: (db: Db, actor: Actor, itemId: string, existingItemId: string, now: Date) => Promise<unknown>;
  catalogueQuality: (db: Db, actor: Actor, opts: { storeId?: string }, now: Date) => Promise<{ checks: { key: string; count: number; itemIds: string[] }[] }>;
};
const api = pharmacy as unknown as Api;

describe("catalogue hygiene: new-item approval and data-quality counts (spec #1069)", () => {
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
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    for (const p of ["materials.items.manage", "materials.vendors.manage", "materials.grn.capture", "materials.grn.qc", "formulary.manage"]) {
      await grantPermissionToRole(db, fx.registry, "pharmacy", p);
    }
    await openSessionFor(db, { id: fx.pharmacist.id }, 0);
  });
  afterEach(() => { fx.unregister(); });

  /** The refusal's code, or undefined when it did not refuse. */
  async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
    try {
      await p;
      return undefined;
    } catch (e) {
      return (e as { code?: string }).code ?? String(e);
    }
  }

  /** The pharmacist in charge: holds the counter's role and the in-charge's, with the approval right. */
  async function incharge(): Promise<{ id: string; actor: Actor }> {
    await ensureRole(db, "pharmacy_incharge");
    for (const p of ["pharmacy.items.approve", "pharmacy.retail.manage"]) await grantPermissionToRole(db, fx.registry, "pharmacy_incharge", p);
    return mkUser(db, "ph.boss", ["pharmacy", "pharmacy_incharge"]);
  }

  /** A formulary medicine of its own salt, as the new-drug sheet picks one. */
  async function medicine(brandName: string, scheduleFlag: string, opts: { ndps?: "narcotic" } = {}): Promise<string> {
    return withTx(db, async (tx) => {
      const s = await addSalt(tx, A, { name: `${brandName} salt`, drugClass: `${brandName} class`, ...(opts.ndps === undefined ? {} : { ndpsClass: opts.ndps }) });
      const { medicineId } = await addMedicine(tx, A, {
        brandName, form: "tablet", routeClass: "systemic", strengthLabel: "650 mg", scheduleFlag, salts: [{ saltId: s.saltId, strength: "650 mg" }],
      });
      return medicineId;
    });
  }

  const newDrug = (medicineId: string, brandName: string, over: Partial<NewStockDrug> = {}): NewStockDrug => ({
    brandName, strength: "650 mg", medicineId, form: "tablet", packType: "tablet_strip", packSize: 15,
    hsnCode: "30049099", gstRateBps: 1200, schedule: null, mrpPerPackPaise: 3200, storage: "ambient", ...over,
  });

  async function itemRow(itemId: string): Promise<typeof items.$inferSelect> {
    const [row] = await db.select().from(items).where(eq(items.id, itemId));
    return row!;
  }

  async function ticket(): Promise<string> {
    const { issued } = await issueRx(db, fx, [line({ drug: "Crocin 500", medicineId: fx.med.crocin })], { at: MON });
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, MON2);
    if (found.kind !== "dispense") throw new Error("no dispense");
    await claimDispense(db, A, { dispenseId: found.dispense.id, door: "rx_qr" }, MON2);
    return found.dispense.id;
  }

  async function retailCounter(manager: Actor): Promise<string> {
    const { resourceId } = await withTx(db, (tx) => createStore(tx, HEAD, { code: RETAIL_PHARMACY_STORE_CODE, name: "Walk-in retail pharmacy" }));
    await recordRetailLicence(db, manager, {
      form20No: "RLF20-MH-PUN-1069", form21No: "RLF21-MH-PUN-1069", validFrom: "2026-01-01", validTo: "2030-12-31", pharmacistInCharge: "In-charge",
    }, MON);
    return resourceId;
  }

  async function aSupplier(): Promise<string> {
    const { vendorId } = await withTx(db, (tx) => registerVendor(tx, fx.incharge.actor, { code: "MEDPLUS", legalName: "MEDPLUS Distributors Pvt Ltd" }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, fx.incharge.actor, vendorId, MON));
    return vendorId;
  }

  it("spec #1069 D1: a drug made through the new-drug sheet is pending; selling it at the walk-in counter or adding it to a ticket answers item_pending_approval", async () => {
    const boss = await incharge();
    const med = await medicine("Dolo 650", "OTC");
    const made = await createStockDrug(db, A, newDrug(med, "Dolo 650"), MON);
    const row = await itemRow(made.itemId);
    expect({ state: row.approvalState, askedBy: row.approvalAskedBy, source: row.approvalSource })
      .toEqual({ state: "pending", askedBy: fx.pharmacist.id, source: "new_drug_sheet" });

    const retailId = await retailCounter(boss.actor);
    await stockIn(db, fx, { itemId: made.itemId, batchNo: "DL-R", qtyBase: 60, resourceId: retailId, mrpPaise: 3200, mrpUom: "strip" });
    await stockIn(db, fx, { itemId: made.itemId, batchNo: "DL-O", qtyBase: 60, mrpPaise: 3200, mrpUom: "strip" });

    // The walk-in counter: named or picked off the shelf, it is not sold.
    expect(await codeOf(previewRetailSale(db, A, { lines: [{ medicineId: med, itemId: made.itemId, qtyBase: 15 }] }, MON))).toBe("item_pending_approval");
    expect(await codeOf(previewRetailSale(db, A, { lines: [{ medicineId: med, qtyBase: 15 }] }, MON))).toBe("item_pending_approval");

    // A ticket: it is not added by hand.
    const id = await ticket();
    expect(await codeOf(addDispenseLine(db, docs, A, fx.decls, id, { itemId: made.itemId, reason: "not_prescribed", qtyBase: 15 }, MON2)))
      .toBe("item_pending_approval");
  });

  it("spec #1069 D2: a pending item can be captured on a supplier GRN, and the queue shows its stock waiting", async () => {
    const boss = await incharge();
    const vendorId = await aSupplier();
    const med = await medicine("Pacimol 650", "OTC");
    const made = await createStockDrug(db, A, newDrug(med, "Pacimol 650", { packSize: 10 }), MON);
    expect((await itemRow(made.itemId)).approvalState).toBe("pending");

    // The goods are here: captured, checked at the gate and shelved — two strips of ten.
    const { grnId } = await withTx(db, (tx) => captureGrn(tx, fx.incharge.actor, {
      vendorId, source: "challan", storeResourceId: fx.storeId, challanNo: "CH/1069", challanDate: "2026-08-17", now: MON,
      lines: [{
        itemId: made.itemId, uom: "strip", qtyInUom: 2, batchNo: "PC-1", expiryDate: "2028-08-31", mrpPaise: 3200, mrpUom: "strip", unitCostPaise: 200,
      }],
    }));
    await withTx(db, (tx) => runGateQc(tx, A, grnId));
    await withTx(db, (tx) => postGrn(tx, A, grnId, MON));

    const queue = await api.newItemsQueue(db, boss.actor, MON2);
    const mine = queue.rows.find((r) => r.itemId === made.itemId);
    expect(mine).toMatchObject({ stockWaitingBase: 20, baseUom: "tablet", source: "new_drug_sheet", askedBy: { id: fx.pharmacist.id } });
  });

  it("spec #1069 D3: the person who asked cannot approve it; the in-charge can, and it then sells", async () => {
    const boss = await incharge();
    // The asker HOLDS the approval right (the materials head does): the refusal is the four-eyes rule, not a missing grant.
    const head = await mkUser(db, "mat.head", ["materials_head"]);
    for (const p of ["pharmacy.sale_items.manage", "pharmacy.items.approve"]) await grantPermissionToRole(db, fx.registry, "materials_head", p);
    const med = await medicine("Calpol 650", "OTC");
    const made = await createStockDrug(db, head.actor, newDrug(med, "Calpol 650"), MON);

    expect(await codeOf(api.approveNewItems(db, head.actor, [made.itemId], MON))).toBe("item_approval_own_request");
    expect((await itemRow(made.itemId)).approvalState).toBe("pending");

    await api.approveNewItems(db, boss.actor, [made.itemId], MON2);
    const row = await itemRow(made.itemId);
    expect({ state: row.approvalState, by: row.approvalDecidedBy }).toEqual({ state: "approved", by: boss.id });

    // … and it sells at the walk-in counter.
    const retailId = await retailCounter(boss.actor);
    await stockIn(db, fx, { itemId: made.itemId, batchNo: "CP-1", qtyBase: 45, resourceId: retailId, mrpPaise: 3200, mrpUom: "strip" });
    const lines = [{ medicineId: med, itemId: made.itemId, qtyBase: 15 }];
    const preview = await previewRetailSale(db, A, { lines }, MON3);
    const sale = await sellRetail(db, docs, A, {
      customer: { register: { name: "Ramesh Patil", sex: "male", ageYears: 52, phone: "9822001122" } }, lines,
      tenders: [{ mode: "cash", amountPaise: preview.byTender!.cash.netPayablePaise }],
    }, undefined, MON3);
    expect(sale.lines[0]).toMatchObject({ batchNo: "CP-1" });
  });

  it("spec #1069 D4: approval is refused while the GST slab or the HSN is blank", async () => {
    const boss = await incharge();
    const med = await medicine("Febrinil 650", "OTC");
    const made = await createStockDrug(db, A, newDrug(med, "Febrinil 650"), MON);
    await withTx(db, (tx) => updateItem(tx, HEAD, made.itemId, { gstRateBps: null, hsnCode: null }));

    expect(await codeOf(api.approveNewItems(db, boss.actor, [made.itemId], MON))).toBe("item_approval_incomplete");
    await api.correctNewItem(db, boss.actor, made.itemId, { gstRateBps: 1200 }, MON);
    expect(await codeOf(api.approveNewItems(db, boss.actor, [made.itemId], MON))).toBe("item_approval_incomplete");
    expect((await itemRow(made.itemId)).approvalState).toBe("pending");

    await api.correctNewItem(db, boss.actor, made.itemId, { hsnCode: "30049099" }, MON);
    await api.approveNewItems(db, boss.actor, [made.itemId], MON2);
    expect((await itemRow(made.itemId)).approvalState).toBe("approved");
  });

  it("spec #1069 D5: Use existing item on a pending item with no stock retires it; Reject is refused once it has stock", async () => {
    const boss = await incharge();
    // A second "Crocin" typed as new: nothing received yet, so it is retired in favour of the item that exists.
    const twin = await createStockDrug(db, A, newDrug(fx.med.crocin, "Crocin Advance", { strength: "500 mg" }), MON);
    await api.useExistingItem(db, boss.actor, twin.itemId, fx.item.crocin, MON);
    const retired = await itemRow(twin.itemId);
    expect({ active: retired.active, pending: retired.approvalState === "pending" }).toEqual({ active: false, pending: false });
    expect((await listItems(db, { class: "drug", active: true })).map((i) => i.id)).not.toContain(twin.itemId);
    expect((await api.newItemsQueue(db, boss.actor, MON)).rows.map((r) => r.itemId)).not.toContain(twin.itemId);

    // A new brand with stock on the shelf: rejecting it would orphan the stock.
    const med = await medicine("Pyrigesic 650", "OTC");
    const stocked = await createStockDrug(db, A, newDrug(med, "Pyrigesic 650"), MON);
    await stockIn(db, fx, { itemId: stocked.itemId, batchNo: "PY-1", qtyBase: 30, mrpPaise: 3200, mrpUom: "strip" });
    expect(await codeOf(api.rejectNewItem(db, boss.actor, stocked.itemId, "not a brand we buy", MON))).toBe("item_has_stock");
    expect((await itemRow(stocked.itemId)).approvalState).toBe("pending");
  });

  it("spec #1069 D6: with 3 sale items lacking a GST slab the chip reads 3 and its list holds exactly those 3; setting one slab makes it 2", async () => {
    const boss = await incharge();
    const three = [fx.item.crocin, fx.item.calpol, fx.item.azithro];
    for (const itemId of three) await withTx(db, (tx) => updateItem(tx, HEAD, itemId, { gstRateBps: null }));

    const chip = async (): Promise<{ count: number; itemIds: string[] } | undefined> =>
      (await api.catalogueQuality(db, boss.actor, { storeId: fx.storeId }, MON)).checks.find((c) => c.key === "no_gst_slab");
    const before = await chip();
    expect(before?.count).toBe(3);
    expect([...(before?.itemIds ?? [])].sort()).toEqual([...three].sort());

    await withTx(db, (tx) => setItemGstSlab(tx, HEAD, fx.item.calpol, 1200));
    const after = await chip();
    expect(after?.count).toBe(2);
    expect([...(after?.itemIds ?? [])].sort()).toEqual([fx.item.crocin, fx.item.azithro].sort());
  });

  it("spec #1069 D7: an ambient-stored item whose formulary medicine carries an NDPS class is counted under 'NDPS class and storage disagree'", async () => {
    const boss = await incharge();
    const med = await medicine("Tramazac 50", "H", { ndps: "narcotic" });
    const itemId = await withTx(db, async (tx) => {
      const { itemId: id } = await registerItem(tx, HEAD, {
        code: "TRAM50", name: "Tramazac 50 tablet", class: "drug", baseUom: "tablet", batchTracked: true, formularyMedicineId: med, gstRateBps: 1200,
        storageClass: "ambient", uoms: [{ uom: "strip", toBaseMultiplier: 10, isPurchaseUom: true, isIssueUom: true }],
      });
      await registerSaleItem(tx, A, id);
      return id;
    });

    const q = await api.catalogueQuality(db, boss.actor, { storeId: fx.storeId }, MON);
    const ndps = q.checks.find((c) => c.key === "ndps_storage_mismatch");
    expect(ndps?.itemIds).toContain(itemId);
    // An ambient paracetamol is not a mismatch.
    expect(ndps?.itemIds).not.toContain(fx.item.crocin);
    expect(ndps?.count).toBe(ndps?.itemIds.length);
  });
});
