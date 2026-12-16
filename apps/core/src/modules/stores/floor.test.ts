import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../kernel/auth/permissions";
import { seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { orgDepartments, stockBatches } from "../../kernel/db/schema";
import { ModuleRegistry } from "../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../kernel/modules/manifests";
import { KERNEL_RESOURCE_KINDS } from "../../kernel/resources/kinds";
import { createResource } from "../../kernel/resources/registry";
import { postMovements, registerMaterialsApprovalTypes } from "../materials";
import { pickList, porterDoneToday } from "./floor";
import { storesManifest } from "./manifest";
import {
  StoresError, approveTicket, claimPicking, createShelf, deliverTicket, handOver, issueTicket, listCategories, openStore, raiseTicket,
  registerStoresItem, seedStoresMasters, takeCustody,
} from "./index";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { TicketView } from "./types";

/**
 * #1154 (phase 2, slice R7) — the store floor's two reads (`floor.ts`): the pick drawer's lines (what the supplying store
 * can issue now, oldest expiry first) and the porter's "Done today". Reads only; the acts are the S2a/S2b intents.
 * Every call is handed the clock it runs on.
 */
describe("Stores R7: the pick list and the porter's Done today", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who;
  let keeper: Who;
  let inA: Who;
  let hodA: Who;
  let porterA: Who;
  let porterB: Who;
  let genMain: string;
  let shelfA: string;
  let mop: string;
  let gloves: string;

  /** 12:00 IST on 2026-11-10 — inside GEN-MAIN's 09:00–17:00. */
  const NOW = new Date("2026-11-10T06:30:00.000Z");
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
      materials_head: ["stores.masters.manage", "stores.shelf.read", "materials.items.read", "materials.stock.read"],
      storekeeper: ["materials.stock.read", "materials.stock.issue", "materials.stock.receive"],
      department_store_incharge: ["stores.shelf.read", "stores.shelf.work"],
      department_head: ["stores.shelf.read", "stores.indents.approve"],
      support_staff: ["stores.carry"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    head = await mkUser(db, "stores.head", ["materials_head"]);
    keeper = await mkUser(db, "keeper.a", ["storekeeper"]);
    porterA = await mkUser(db, "porter.a", ["support_staff"]);
    porterB = await mkUser(db, "porter.b", ["support_staff"]);
    inA = await mkUser(db, "incharge.a", []);
    hodA = await mkUser(db, "hod.a", []);
    const deptId = newId();
    await db.insert(orgDepartments).values({ id: deptId, code: "HSK", name: "Housekeeping", kind: "support", opdDepartmentId: null, createdBy: "t", updatedBy: "t" });
    await assignRole(db, { userId: inA.id, roleKey: "department_store_incharge", scopeType: "department", scopeId: deptId });
    await assignRole(db, { userId: hodA.id, roleKey: "department_head", scopeType: "department", scopeId: deptId });
    const floor = (await withTx(db, (tx) => createResource(tx, head.actor, KERNEL_RESOURCE_KINDS, { kind: "floor", code: "F1", name: "First floor" }))).resourceId;
    ({ centralStoreId: genMain } = await seedStoresMasters(db, head.actor));
    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    mop = (await registerStoresItem(db, head.actor, { code: "HK-MOP-0001", name: "Wet mop refill", class: "consumable", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "shelf" })).itemId;
    gloves = (await registerStoresItem(db, head.actor, { code: "HK-GLV-0002", name: "Household gloves", class: "consumable", baseUom: "pair", categoryId: cat.get("HSK")!, trackMode: "shelf" })).itemId;
    await openStore(db, head.actor, "GEN-MAIN", [{ itemId: gloves, qty: 8, unitCostPaise: 40 }], at(-60));
    ({ shelfId: shelfA } = await createShelf(db, head.actor, { code: "HSK-F1", name: "Housekeeping F1", floorId: floor, departmentId: deptId, suppliedBy: genMain }));
  });

  /** A mop batch with its expiry, received at GEN-MAIN. */
  async function mopBatch(batchNo: string, qty: number, expiryDate: string): Promise<void> {
    const batchId = newId();
    await db.insert(stockBatches).values({ id: batchId, itemId: mop, batchNo, expiryDate, landedCostPaise: 250, ownership: "owned", createdBy: "t" });
    await withTx(db, (tx) => postMovements(tx, keeper.actor, [{ resourceId: genMain, batchId, qtyDelta: qty, reason: "grn", occurredAt: at(-30) }]));
  }
  async function approved(lines = [{ itemId: mop, qtyBase: 20 }, { itemId: gloves, qtyBase: 12 }]): Promise<TicketView> {
    const t = await raiseTicket(db, inA.actor, { shelfId: shelfA, lines, priority: "routine", channel: "phone" }, NOW);
    await approveTicket(db, hodA.actor, t.id, {}, at(1));
    return t;
  }
  async function refusal(p: Promise<unknown>): Promise<string> {
    try { await p; } catch (e) { if (e instanceof StoresError) return e.code; throw e; }
    throw new Error("expected a refusal");
  }

  it("the pick list reads each line at the supplying store: what can go now, and its batches oldest expiry first", async () => {
    await mopBatch("M-LATE", 15, "2028-06-30");
    await mopBatch("M-SOON", 10, "2027-01-31");
    const t = await approved();
    const list = await pickList(db, keeper.actor, t.id, at(2));
    expect(list.store).toMatchObject({ id: genMain, code: "GEN-MAIN" });
    const [m, g] = list.lines;
    expect(m).toMatchObject({ lineIdx: 0, itemId: mop, itemCode: "HK-MOP-0001", available: 25, batchCount: 2 });
    expect(m!.batches.map((b) => b.batchNo)).toEqual(["M-SOON", "M-LATE"]);
    expect(g).toMatchObject({ lineIdx: 1, itemCode: "HK-GLV-0002", available: 8, batchCount: 1 });
  });

  it("the pick list is the supplying store's keepers' own: a porter or a ward is refused, as the claim refuses them", async () => {
    const t = await approved();
    expect(await refusal(pickList(db, porterA.actor, t.id, at(2)))).toBe("not_permitted");
    expect(await refusal(pickList(db, inA.actor, t.id, at(2)))).toBe("not_permitted");
  });

  it("Done today lists what left the porter's hands since midnight IST — received at the ward, or handed to another porter — never what is still carried", async () => {
    await mopBatch("M-1", 100, "2028-01-31");
    const delivered = await approved([{ itemId: mop, qtyBase: 5 }]);
    const handed = await approved([{ itemId: mop, qtyBase: 3 }]);
    const carried = await approved([{ itemId: mop, qtyBase: 2 }]);
    for (const t of [delivered, handed, carried]) {
      await claimPicking(db, keeper.actor, t.id, at(2));
      await issueTicket(db, keeper.actor, t.id, {}, at(3));
    }
    await takeCustody(db, porterA.actor, { code: delivered.indentNo }, at(5));
    await takeCustody(db, porterA.actor, { code: handed.indentNo }, at(6));
    await takeCustody(db, porterA.actor, { code: carried.indentNo }, at(7));
    await deliverTicket(db, inA.actor, delivered.id, {}, at(20));
    await handOver(db, porterB.actor, { code: handed.indentNo, fromUserId: porterA.id }, at(25));

    const rows = await porterDoneToday(db, porterA.actor, at(30));
    expect(rows.map((r) => [r.ticket.id, r.how, r.by?.id])).toEqual([[handed.id, "handed_on", porterB.id], [delivered.id, "delivered", inA.id]]);
    expect(rows[1]).toMatchObject({ from: { id: genMain }, to: { id: shelfA, name: "Housekeeping F1" }, items: 1, minutes: 15 });
    // Porter B still carries the handed one: nothing is done for them yet. Tomorrow, today's list starts empty.
    expect(await porterDoneToday(db, porterB.actor, at(30))).toEqual([]);
    expect(await porterDoneToday(db, porterA.actor, new Date("2026-11-11T05:00:00.000Z"))).toEqual([]);
  });
});
