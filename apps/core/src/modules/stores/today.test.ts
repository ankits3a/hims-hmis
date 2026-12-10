import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../kernel/auth/permissions";
import { seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { orgDepartments } from "../../kernel/db/schema";
import { ModuleRegistry } from "../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../kernel/modules/manifests";
import { KERNEL_RESOURCE_KINDS } from "../../kernel/resources/kinds";
import { createResource } from "../../kernel/resources/registry";
import { registerMaterialsApprovalTypes } from "../materials";
import { storesManifest } from "./manifest";
import {
  approveTicket, createShelf, deliverTicket, issueTicket, listCategories, openStore, raiseTicket, registerStoresItem, seedStoresMasters, setShelfPar,
  stockItem, stockList, storesToday,
} from "./index";
import type { Actor, WireTodayJob } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1154 (slice R2) — Today's one work list and the Stock reads, on one fixture: a request waiting for its HOD, one
 * approved and waiting to be picked, one on its way, the central store's waste bags at "order when below", and a
 * department with no shelf yet (so the setup card is still owed).
 */
describe("Stores Today and Stock (#1154 R2)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who;
  let keeper: Who;
  let inA: Who;
  let hodA: Who;
  let genMain: string;
  let shelfA: string;
  let bags: string;
  let mop: string;

  const NOW = new Date("2026-12-08T06:30:00.000Z");
  const MIN = 60_000;
  const at = (m: number): Date => new Date(NOW.getTime() + m * MIN);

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
      materials_head: ["stores.masters.manage", "stores.shelf.read", "stores.tower.read", "stores.buying.manage", "materials.items.read", "materials.stock.read"],
      storekeeper: ["materials.stock.read", "materials.stock.issue", "materials.stock.receive", "stores.tower.read"],
      department_store_incharge: ["stores.shelf.read", "stores.shelf.work"],
      department_head: ["stores.shelf.read", "stores.indents.approve"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    head = await mkUser(db, "stores.head", ["materials_head"]);
    keeper = await mkUser(db, "keeper.a", ["storekeeper"]);
    inA = await mkUser(db, "incharge.a", []);
    hodA = await mkUser(db, "hod.a", []);
    const deptA = newId();
    await db.insert(orgDepartments).values([
      { id: deptA, code: "MED4B", name: "Medicine ward 4B", kind: "clinical", opdDepartmentId: null, createdBy: "t", updatedBy: "t" },
      { id: newId(), code: "OT", name: "Operation theatre", kind: "clinical", opdDepartmentId: null, createdBy: "t", updatedBy: "t" },
    ]);
    await assignRole(db, { userId: inA.id, roleKey: "department_store_incharge", scopeType: "department", scopeId: deptA });
    await assignRole(db, { userId: hodA.id, roleKey: "department_head", scopeType: "department", scopeId: deptA });
    const floor4 = (await withTx(db, (tx) => createResource(tx, head.actor, KERNEL_RESOURCE_KINDS, { kind: "floor", code: "F4", name: "Fourth floor" }))).resourceId;
    ({ centralStoreId: genMain } = await seedStoresMasters(db, head.actor));
    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    bags = (await registerStoresItem(db, head.actor, {
      code: "HK-BAG-0007", name: "Biomedical waste bag, yellow", class: "consumable", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "shelf",
    })).itemId;
    mop = (await registerStoresItem(db, head.actor, {
      code: "HK-MOP-0002", name: "Wet mop refill", class: "consumable", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "shelf",
    })).itemId;
    await openStore(db, head.actor, "GEN-MAIN", [{ itemId: bags, qty: 200, unitCostPaise: 1300 }, { itemId: mop, qty: 60, unitCostPaise: 250 }], at(-6000));
    ({ shelfId: shelfA } = await createShelf(db, head.actor, { code: "MED4B-F4", name: "Ward 4B shelf", floorId: floor4, departmentId: deptA, suppliedBy: genMain }));
    await setShelfPar(db, head.actor, { shelfId: genMain, itemId: bags, minBase: 100, reorderBase: 150, maxBase: 400 }, at(-5000));
  });

  const raise = (qty: number, m: number, itemId = bags) =>
    raiseTicket(db, inA.actor, { shelfId: shelfA, lines: [{ itemId, qtyBase: qty }], priority: "routine", channel: "phone" }, at(m));

  async function fixture(): Promise<{ waiting: string; toPick: string; moving: string }> {
    // Delivered three days ago: four weeks of issues behind "lasts n days".
    const old = await raise(56, -4320);
    await approveTicket(db, hodA.actor, old.id, {}, at(-4319));
    await issueTicket(db, keeper.actor, old.id, {}, at(-4318));
    await deliverTicket(db, inA.actor, old.id, {}, at(-4300));
    const moving = await raise(4, -30, mop);
    await approveTicket(db, hodA.actor, moving.id, {}, at(-29));
    await issueTicket(db, keeper.actor, moving.id, {}, at(-28));
    const toPick = await raise(10, -20);
    await approveTicket(db, hodA.actor, toPick.id, {}, at(-18));
    const waiting = await raise(6, -9, mop);
    return { waiting: waiting.id, toPick: toPick.id, moving: moving.id };
  }

  const ofKind = (jobs: WireTodayJob[], kind: WireTodayJob["kind"]): WireTodayJob[] => jobs.filter((j) => j.kind === kind);

  it("the storekeeper's Today: one list, stuck first, each request with its lines; running low with how long it lasts; no setup card, no holds chip", async () => {
    const f = await fixture();
    const today = await storesToday(db, keeper.actor, NOW);
    expect(today.store?.code).toBe("GEN-MAIN");
    expect(today.kinds).toEqual(["stuck", "to_pick", "to_approve", "on_the_way", "running_low", "arriving", "count_due"]);
    expect(today.setup).toBeNull();

    const pick = ofKind(today.jobs, "to_pick");
    expect(pick).toEqual([expect.objectContaining({ refId: f.toPick, minutes: 18 })]);
    expect(pick[0]!.kind === "to_pick" && pick[0]!.ticket).toMatchObject({ department: "Medicine ward 4B", lines: [{ name: "Biomedical waste bag, yellow", qty: 10, uom: "piece" }] });
    expect(ofKind(today.jobs, "to_approve").map((j) => j.refId)).toEqual([f.waiting]);
    expect(ofKind(today.jobs, "on_the_way").map((j) => j.refId)).toEqual([f.moving]);

    // 200 opened, 56 given: 144 is under "order when below" 150. 56 issued in four weeks = 2 a day: 72 days.
    const low = ofKind(today.jobs, "running_low");
    expect(low).toHaveLength(1);
    expect(low[0]!.kind === "running_low" && low[0]!.item).toMatchObject({ name: "Biomedical waste bag, yellow", onHand: 144, reorderBase: 150, maxBase: 400, lastsDays: 72, out: false });
    expect(today.tiles.runningLow).toBe(1);

    // The order of kinds is the list's order.
    const order = today.jobs.map((j) => j.kind);
    expect(order).toEqual([...order].sort((a, b) => today.kinds.indexOf(a) - today.kinds.indexOf(b)));
  });

  it("the materials head's Today carries the setup card while a department has no shelf; a ward's in-charge is refused", async () => {
    await fixture();
    const today = await storesToday(db, head.actor, NOW);
    expect(today.setup).toMatchObject({ centralStore: true, items: 2, shelves: { done: 1, of: 2 }, staff: { storekeepers: 1, shelfKeepers: 1 } });
    expect(today.setup!.categories).toBeGreaterThan(0);
    await expect(storesToday(db, inA.actor, NOW)).rejects.toMatchObject({ code: "not_permitted" });
  });

  it("Stock: the list's state against the usual stock, and what each reader may do; the drawer: places, on its way under its request, the last moves", async () => {
    const f = await fixture();
    const list = await stockList(db, head.actor, {}, NOW);
    expect(list.store?.code).toBe("GEN-MAIN");
    const row = list.items.find((r) => r.itemId === bags)!;
    expect(row).toMatchObject({ inStore: 144, central: 144, departments: 56, inTransit: 0, state: "low", usual: { reorderBase: 150, maxBase: 400 } });
    expect(list.items.find((r) => r.itemId === mop)).toMatchObject({ inStore: 56, inTransit: 4, usual: null, state: "ok" });
    expect(list.may).toEqual({ setUsual: true, editItem: true, askToBuy: true, give: false });
    expect((await stockList(db, keeper.actor, {}, NOW)).may).toEqual({ setUsual: false, editItem: false, askToBuy: false, give: true });

    const drawer = await stockItem(db, keeper.actor, mop, {}, NOW);
    expect(drawer.places.map((p) => [p.kind, p.qty])).toEqual([["central", 56]]);
    expect(drawer.transit).toEqual([{ indentId: f.moving, indentNo: expect.stringMatching(/^MIN/), qty: 4 }]);
    expect(drawer.moves[0]).toMatchObject({ kind: "given", qty: -4, by: { id: keeper.id }, other: "Medicine ward 4B" });
    expect(drawer.moves.at(-1)).toMatchObject({ kind: "opening", qty: 60, by: { id: head.id } });

    const bagDrawer = await stockItem(db, head.actor, bags, {}, NOW);
    expect(bagDrawer.places.map((p) => p.qty)).toEqual([144, 56]);
    expect(bagDrawer.moves.map((m) => m.kind)).toEqual(["received", "given", "opening"]);
    expect(bagDrawer.moves[0]).toMatchObject({ place: "Medicine ward 4B", qty: 56, by: { id: inA.id } });
    expect(bagDrawer.lastsDays).toBe(72);
  });
});
