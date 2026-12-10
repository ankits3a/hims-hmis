import { HttpException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../../test/helpers/opd";
import { grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { seedSodPairs } from "../../../kernel/auth/sod";
import { withTx } from "../../../kernel/db/client";
import { events, grns, orgDepartments } from "../../../kernel/db/schema";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../../kernel/modules/manifests";
import { KERNEL_RESOURCE_KINDS } from "../../../kernel/resources/kinds";
import { createResource } from "../../../kernel/resources/registry";
import {
  activateVendor, addVendorDocument, balances, createStore, listCounts, listStores, registerItem, registerMaterialsApprovalTypes, registerVendor,
} from "../../materials";
import { MaterialsController } from "../../materials/materials.controller";
import { storesManifest } from "../manifest";
import {
  createShelf, goodsInView, listCategories, openStore, postStoresGrn, receiveGoods, registerStoresItem, seedStoresMasters, signStoresQc,
  startStoresCount, storesCounts,
} from "../index";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1154, spec docs/specs/1154-stores-redesign.md (owner APPROVED 2026-12-10), slice R3: D4.
 * "Receive goods and Counts offer the central store and never a pharmacy store; pharmacy GRN and counts behave as
 * before." The screens' half: apps/web/src/screens/acceptance/stores-redesign-d4-1154.test.tsx.
 */
describe("Stores redesign R3: Receive goods and Counts inside Stores (spec #1154)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who;
  let keeper: Who;
  let counter: Who;
  let genMain: string;
  let genNight: string;
  let pharmMain: string;
  let pharmCounter: string;
  let shelfId: string;
  let bags: string;
  let tablets: string;
  let vendorId: string;

  const NOW = new Date("2026-12-08T06:30:00.000Z");
  const at = (m: number): Date => new Date(NOW.getTime() + m * 60_000);

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });

  beforeEach(async () => {
    await truncateAll(db);
    const registry = new ModuleRegistry();
    for (const m of ALL_MANIFESTS.filter((x) => x.key !== "stores")) registry.install(m);
    registry.install(storesManifest);
    await syncPermissions(db, registry);
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    const grants: Record<string, string[]> = {
      materials_head: [
        "stores.masters.manage", "stores.grn.qc", "materials.grn.capture", "materials.grn.qc", "materials.counts.manage", "materials.counts.perform",
        "materials.stock.read", "materials.items.read", "materials.vendors.read",
      ],
      storekeeper: ["materials.grn.capture", "materials.counts.perform", "materials.stock.read", "materials.stock.issue", "materials.vendors.read"],
      stock_auditor: ["materials.counts.perform"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    head = await mkUser(db, "stores.head", ["materials_head"]);
    keeper = await mkUser(db, "keeper.a", ["storekeeper"]);
    counter = await mkUser(db, "counter.a", ["stock_auditor"]);

    // The pharmacy's two stores, and the Stores places: GEN-MAIN (central), GEN-NIGHT (night), a ward shelf.
    pharmMain = (await withTx(db, (tx) => createStore(tx, head.actor, { code: "MAIN", name: "Pharmacy main store" }))).resourceId;
    pharmCounter = (await withTx(db, (tx) => createStore(tx, head.actor, { code: "PHARM", name: "Pharmacy counter" }))).resourceId;
    ({ centralStoreId: genMain } = await seedStoresMasters(db, head.actor));
    genNight = (await listStores(db, { includeStoresDomain: true })).find((s) => s.code === "GEN-NIGHT")!.id;
    const deptId = newId();
    await db.insert(orgDepartments).values({ id: deptId, code: "MED4B", name: "Medicine ward 4B", kind: "clinical", opdDepartmentId: null, createdBy: "t", updatedBy: "t" });
    const floor = (await withTx(db, (tx) => createResource(tx, head.actor, KERNEL_RESOURCE_KINDS, { kind: "floor", code: "F4", name: "Fourth floor" }))).resourceId;
    ({ shelfId } = await createShelf(db, head.actor, { code: "MED4B-F4", name: "Ward 4B shelf", floorId: floor, departmentId: deptId, suppliedBy: genMain }));

    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    bags = (await registerStoresItem(db, head.actor, {
      code: "HK-BAG-0007", name: "Biomedical waste bag, yellow", class: "consumable", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "shelf",
    })).itemId;
    // A pharmacy item: no Stores track mode.
    tablets = (await withTx(db, (tx) => registerItem(tx, head.actor, { code: "PCM500", name: "Paracetamol 500", class: "consumable", baseUom: "tablet", batchTracked: true }))).itemId;
    await openStore(db, head.actor, "GEN-MAIN", [{ itemId: bags, qty: 100, unitCostPaise: 1300 }], at(-600));
    ({ vendorId } = await withTx(db, (tx) => registerVendor(tx, head.actor, { code: "V-SANJ", legalName: "Sanjivani Hygiene Supplies" })));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, head.actor, vendorId, at(-500)));
  });

  const codeOf = async (p: Promise<unknown>): Promise<string> => {
    try { await p; return "ok"; } catch (e) {
      if (e instanceof HttpException) return ((e.getResponse() as { code?: string }).code) ?? String(e);
      return (e as { code?: string }).code ?? String(e);
    }
  };
  const onHand = async (store: string, itemId: string): Promise<number> =>
    (await balances(db, { resourceId: store, itemId })).reduce((s, b) => s + Number(b.qtyOnHand), 0);
  const delivery = (storeId: string, itemId = bags) => ({
    storeId, vendorId, challanNo: "DC/1187", challanDate: "2026-12-08", invoiceNo: "SH/2291",
    lines: [{ itemId, uom: itemId === bags ? "piece" : "tablet", qtyInUom: 500, unitCostPaise: 1300 }],
  });

  it("spec #1154 D4: Receive goods and Counts offer the central store and never a pharmacy store; pharmacy GRN and counts behave as before", async () => {
    // ── Receive goods: the places offered are the central store (sub-stores too); never a pharmacy store, the night
    // store or a ward's shelf.
    const view = await goodsInView(db, keeper.actor, at(0));
    expect(view.places.map((p) => p.code)).toEqual(["GEN-MAIN"]);
    expect(view.places[0]).toMatchObject({ id: genMain, kind: "central" });
    expect(view.may).toEqual({ capture: true, sign: false });
    expect(view.suppliers.map((s) => s.name)).toEqual(["Sanjivani Hygiene Supplies"]);

    // A delivery aimed anywhere else is refused, and so is a pharmacy line.
    for (const place of [pharmMain, pharmCounter, shelfId, genNight]) {
      expect(await codeOf(receiveGoods(db, keeper.actor, delivery(place), at(1)))).toBe("not_stores_place");
    }
    expect(await codeOf(receiveGoods(db, keeper.actor, delivery(genMain, tablets), at(1)))).toBe("not_stores_line");

    // Into the central store: captured at the gate, nothing moved until the second person checks and adds it.
    const r = await receiveGoods(db, keeper.actor, delivery(genMain), at(2));
    const [grn] = await db.select().from(grns).where(eq(grns.id, r.grnId));
    expect(grn).toMatchObject({ storeResourceId: genMain, status: "gate_qc", capturedBy: keeper.id, challanNo: "DC/1187", invoiceNo: "SH/2291", source: "challan" });
    expect(await onHand(genMain, bags)).toBe(100);
    const acts = await db.select().from(events).where(eq(events.name, "stores.act_recorded"));
    expect(acts.map((a) => a.payload as { act: string; refId: string; storeId: string }).filter((p) => p.act === "grn_capture"))
      .toEqual([expect.objectContaining({ refId: r.grnId, storeId: genMain })]);
    expect((await goodsInView(db, head.actor, at(3))).grns.map((g) => [g.grnNo, g.status, g.storeName, g.capturedBy.name]))
      .toEqual([[r.grnNo, "gate_qc", "Central store (non-drug)", expect.any(String)]]);
    await signStoresQc(db, head.actor, r.grnId, at(4));
    await postStoresGrn(db, head.actor, r.grnId, at(5));
    expect(await onHand(genMain, bags)).toBe(600);

    // ── Counts: the central store and the night store; never a pharmacy store or a ward's shelf.
    const counts = await storesCounts(db, head.actor);
    expect(counts.places.map((p) => p.code)).toEqual(["GEN-MAIN", "GEN-NIGHT"]);
    expect(counts.may).toEqual({ start: true, count: true });
    for (const place of [pharmMain, pharmCounter, shelfId]) expect(await codeOf(startStoresCount(db, head.actor, place, at(6)))).toBe("not_stores_place");
    const c = await startStoresCount(db, head.actor, genMain, at(7));
    // Materials picks the counter: never the scheduler, never the store's own keepers.
    expect(c).toMatchObject({ storeId: genMain, status: "counting", counter: { id: counter.id } });
    expect((await storesCounts(db, head.actor)).counts.map((x) => x.id)).toEqual([c.id]);
    expect((await storesCounts(db, counter.actor)).mine.map((x) => x.id)).toEqual([c.id]);
    expect((await storesCounts(db, keeper.actor)).mine).toEqual([]);

    // ── Pharmacy, as before: its pickers list its own stores only, its GRN gate and its counts take a pharmacy store
    // through the materials routes exactly as they did, and a pharmacy count stays off the Stores list.
    expect((await listStores(db)).map((s) => s.code)).toEqual(["MAIN", "PHARM"]);
    const ctl = new MaterialsController(db);
    const pg = await ctl.capture(keeper.actor, {
      vendorId, source: "challan", storeResourceId: pharmMain, challanNo: "PH-1", challanDate: "2026-12-08",
      lines: [{ itemId: tablets, uom: "tablet", qtyInUom: 100, unitCostPaise: 200, batchNo: "B1", expiryDate: "2028-03-31" }],
    });
    expect((await db.select().from(grns).where(eq(grns.id, pg.grnId)))[0]).toMatchObject({ storeResourceId: pharmMain, status: "gate_qc" });
    expect((await goodsInView(db, head.actor, at(8))).grns.map((g) => g.id)).not.toContain(pg.grnId);
    const pc = await ctl.scheduleCount(head.actor, { storeResourceId: pharmMain });
    expect(pc).toMatchObject({ storeResourceId: pharmMain, status: "counting" });
    expect((await listCounts(db, head.actor)).map((x) => x.id).sort()).toEqual([c.id, pc.id].sort());
    expect((await storesCounts(db, head.actor)).counts.map((x) => x.id)).toEqual([c.id]);
  });
});
