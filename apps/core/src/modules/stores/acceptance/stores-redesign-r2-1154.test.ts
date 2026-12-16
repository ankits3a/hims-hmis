import { sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../../test/helpers/opd";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { seedSodPairs } from "../../../kernel/auth/sod";
import { withTx } from "../../../kernel/db/client";
import { orgDepartments } from "../../../kernel/db/schema";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../../kernel/modules/manifests";
import { KERNEL_RESOURCE_KINDS } from "../../../kernel/resources/kinds";
import { createResource } from "../../../kernel/resources/registry";
import { registerMaterialsApprovalTypes } from "../../materials";
import { storesManifest } from "../manifest";
import {
  approveTicket, centralStoreStock, createShelf, deliverTicket, issueTicket, listCategories, openStore, raiseTicket, recordShelfUse, registerStoresItem,
  seedStoresMasters,
} from "../index";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1154, spec docs/specs/1154-stores-redesign.md (owner APPROVED 2026-12-10), slice R2: D3.
 *
 * "Central-store stock by item returns on hand at the central store, at departments and in transit, and the sums
 * match the ledger." The fixture moves one item every way Stores moves stock: an opening count at the central store
 * and at the night store, a request issued and received at a ward, used there, and a second request issued and still
 * on its way. Each figure the read returns is checked against the ledger's own rows (`stock_ledger`, summed per
 * place), and the parts add up to everything the ledger holds for the item. The screens' half (D2, Today and To
 * pick): apps/web/src/screens/acceptance/stores-redesign-r2-1154.test.tsx.
 */
describe("Stores redesign R2: central-store stock by item (spec #1154)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who;
  let keeper: Who;
  let inA: Who;
  let hodA: Who;
  let inB: Who;
  let hodB: Who;
  let genMain: string;
  let genNight: string;
  let shelfA: string;
  let shelfB: string;
  let bags: string;
  let mop: string;

  /** 12:00 IST on 2026-12-08 — inside GEN-MAIN's 09:00–17:00. */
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
      materials_head: ["stores.masters.manage", "stores.shelf.read", "stores.tower.read", "materials.items.read", "materials.stock.read"],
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
    inB = await mkUser(db, "incharge.b", []);
    hodB = await mkUser(db, "hod.b", []);

    const deptA = newId();
    const deptB = newId();
    await db.insert(orgDepartments).values([
      { id: deptA, code: "MED4B", name: "Medicine ward 4B", kind: "clinical", opdDepartmentId: null, createdBy: "t", updatedBy: "t" },
      { id: deptB, code: "ICU", name: "Intensive care unit", kind: "clinical", opdDepartmentId: null, createdBy: "t", updatedBy: "t" },
    ]);
    await assignRole(db, { userId: inA.id, roleKey: "department_store_incharge", scopeType: "department", scopeId: deptA });
    await assignRole(db, { userId: hodA.id, roleKey: "department_head", scopeType: "department", scopeId: deptA });
    await assignRole(db, { userId: inB.id, roleKey: "department_store_incharge", scopeType: "department", scopeId: deptB });
    await assignRole(db, { userId: hodB.id, roleKey: "department_head", scopeType: "department", scopeId: deptB });

    const floor4 = (await withTx(db, (tx) => createResource(tx, head.actor, KERNEL_RESOURCE_KINDS, { kind: "floor", code: "F4", name: "Fourth floor" }))).resourceId;
    ({ centralStoreId: genMain, nightStoreId: genNight } = await seedStoresMasters(db, head.actor));
    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    bags = (await registerStoresItem(db, head.actor, {
      code: "HK-BAG-0007", name: "Biomedical waste bag, yellow", class: "consumable", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "shelf",
    })).itemId;
    mop = (await registerStoresItem(db, head.actor, {
      code: "HK-MOP-0002", name: "Wet mop refill", class: "consumable", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "shelf",
    })).itemId;
    await openStore(db, head.actor, "GEN-MAIN", [{ itemId: bags, qty: 500, unitCostPaise: 1300 }, { itemId: mop, qty: 60, unitCostPaise: 250 }], at(-600));
    await openStore(db, head.actor, "GEN-NIGHT", [{ itemId: bags, qty: 20, unitCostPaise: 1300 }], at(-590));
    ({ shelfId: shelfA } = await createShelf(db, head.actor, { code: "MED4B-F4", name: "Ward 4B shelf", floorId: floor4, departmentId: deptA, suppliedBy: genMain }));
    ({ shelfId: shelfB } = await createShelf(db, head.actor, { code: "ICU-F4", name: "ICU shelf", floorId: floor4, departmentId: deptB, suppliedBy: genMain }));
  });

  /** Raise, approve and issue one request; the porter leg is not needed for the ledger. */
  async function issued(by: Who, hod: Who, shelfId: string, itemId: string, qty: number, m: number): Promise<string> {
    const t = await raiseTicket(db, by.actor, { shelfId, lines: [{ itemId, qtyBase: qty }], priority: "routine", channel: "phone" }, at(m));
    await approveTicket(db, hod.actor, t.id, {}, at(m + 1));
    await issueTicket(db, keeper.actor, t.id, {}, at(m + 2));
    return t.id;
  }

  /** The ledger's own sum of an item, per place. */
  async function ledgerByPlace(itemId: string): Promise<Map<string, number>> {
    const rows = (await db.execute(sql`select resource_id, sum(qty_delta)::int as q from stock_ledger where item_id = ${itemId} group by resource_id`)).rows as { resource_id: string; q: number }[];
    return new Map(rows.map((r) => [r.resource_id, Number(r.q)]));
  }
  async function transitStoreId(): Promise<string> {
    const [r] = (await db.execute(sql`select id from resources where kind = 'store' and lower(code) = 'in-transit'`)).rows as { id: string }[];
    return r!.id;
  }

  it("spec #1154 D3: central-store stock by item returns on hand at the central store, at departments (in all and per shelf) and in transit, and the sums match the ledger", async () => {
    // A request for ward 4B: issued, received, and 5 used there.
    const first = await issued(inA, hodA, shelfA, bags, 40, -300);
    await deliverTicket(db, inA.actor, first, {}, at(-290));
    await recordShelfUse(db, inA.actor, { shelfId: shelfA, itemId: bags, qty: 5 }, at(-280));
    // A request for the ICU: issued and received. Mop to ward 4B: issued and received.
    const icu = await issued(inB, hodB, shelfB, bags, 25, -200);
    await deliverTicket(db, inB.actor, icu, {}, at(-190));
    const mops = await issued(inA, hodA, shelfA, mop, 12, -150);
    await deliverTicket(db, inA.actor, mops, {}, at(-140));
    // A second request for ward 4B: issued, still on its way.
    await issued(inA, hodA, shelfA, bags, 30, -60);

    const stock = await centralStoreStock(db, head.actor);
    const row = stock.find((r) => r.itemId === bags)!;
    expect(row).toBeDefined();

    // The figures, as the store would count them.
    expect(row.central).toBe(500 - 40 - 25 - 30);
    expect(row.departments).toBe(35 + 25);
    expect(new Map(row.departmentPlaces.map((p) => [p.placeId, p.qty]))).toEqual(new Map([[shelfA, 35], [shelfB, 25]]));
    expect(row.otherStores).toBe(20);
    expect(row.inTransit).toBe(30);

    // Each one is the ledger's own sum at that place.
    const ledger = await ledgerByPlace(bags);
    expect(row.central).toBe(ledger.get(genMain));
    expect(row.otherStores).toBe(ledger.get(genNight));
    expect(row.inTransit).toBe(ledger.get(await transitStoreId()));
    for (const p of row.departmentPlaces) expect(p.qty).toBe(ledger.get(p.placeId));
    expect(row.departments).toBe(row.departmentPlaces.reduce((n, p) => n + p.qty, 0));

    // And the parts add up to everything the ledger holds for the item (the 5 used are gone from both).
    const all = [...ledger.values()].reduce((n, q) => n + q, 0);
    expect(row.central + row.departments + row.otherStores + row.inTransit).toBe(all);
    expect(all).toBe(500 + 20 - 5);

    // A second item answers on its own row, the same way.
    const mopRow = stock.find((r) => r.itemId === mop)!;
    expect([mopRow.central, mopRow.departments, mopRow.inTransit]).toEqual([48, 12, 0]);
    expect(mopRow.central + mopRow.departments + mopRow.otherStores + mopRow.inTransit).toBe([...(await ledgerByPlace(mop)).values()].reduce((n, q) => n + q, 0));

    // The storekeeper reads the same figures; a ward's in-charge (no stock read across the hospital) is refused.
    expect((await centralStoreStock(db, keeper.actor)).find((r) => r.itemId === bags)).toEqual(row);
    await expect(centralStoreStock(db, inA.actor)).rejects.toMatchObject({ code: "not_permitted" });
  });
});
