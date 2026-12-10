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
  approveTicket, claimPicking, createShelf, issueSlip, issueTicket, listCategories, openStore, raiseTicket, registerStoresItem, requestBoard,
  seedStoresMasters,
} from "./index";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/** #1154 (R3) — the Requests list is the tower's own read, and the slip prints from the browser once issued. */
describe("the Requests list and the issue slip (#1154 R3)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who;
  let keeper: Who;
  let inA: Who;
  let hodA: Who;
  let shelfA: string;
  let bags: string;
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
      materials_head: ["stores.masters.manage", "stores.shelf.read", "stores.tower.read", "materials.stock.read"],
      storekeeper: ["materials.stock.read", "materials.stock.issue", "stores.tower.read"],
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
    const deptId = newId();
    await db.insert(orgDepartments).values({ id: deptId, code: "MED4B", name: "Medicine ward 4B", kind: "clinical", opdDepartmentId: null, createdBy: "t", updatedBy: "t" });
    await assignRole(db, { userId: inA.id, roleKey: "department_store_incharge", scopeType: "department", scopeId: deptId });
    await assignRole(db, { userId: hodA.id, roleKey: "department_head", scopeType: "department", scopeId: deptId });
    const floor = (await withTx(db, (tx) => createResource(tx, head.actor, KERNEL_RESOURCE_KINDS, { kind: "floor", code: "F4", name: "Fourth floor" }))).resourceId;
    const { centralStoreId } = await seedStoresMasters(db, head.actor);
    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    bags = (await registerStoresItem(db, head.actor, {
      code: "HK-BAG-0007", name: "Biomedical waste bag, yellow", class: "consumable", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "shelf",
    })).itemId;
    await openStore(db, head.actor, "GEN-MAIN", [{ itemId: bags, qty: 30, unitCostPaise: 1300 }], at(-600));
    ({ shelfId: shelfA } = await createShelf(db, head.actor, { code: "MED4B-F4", name: "Ward 4B shelf", floorId: floor, departmentId: deptId, suppliedBy: centralStoreId }));
  });

  it("lists each open request with its lane, minutes and lines; a short issue shows as sent short; only the tower's readers see it", async () => {
    const t = await raiseTicket(db, inA.actor, { shelfId: shelfA, lines: [{ itemId: bags, qtyBase: 40 }], priority: "routine", channel: "phone" }, at(0));
    let board = await requestBoard(db, keeper.actor, at(5));
    expect(board.rows.map((r) => [r.ticket.id, r.lane, r.minutes, r.ticket.lines[0]!.itemName])).toEqual([[t.id, "requested", 5, "Biomedical waste bag, yellow"]]);
    await expect(requestBoard(db, inA.actor, at(5))).rejects.toMatchObject({ code: "not_permitted" });

    // Before the issue there is no slip; after it, the slip is the issue's own render, for whoever may read the request.
    expect(await issueSlip(db, head.actor, t.id)).toBeNull();
    await approveTicket(db, hodA.actor, t.id, {}, at(6));
    await claimPicking(db, keeper.actor, t.id, at(7));
    await issueTicket(db, keeper.actor, t.id, {}, at(8));
    board = await requestBoard(db, head.actor, at(10));
    const row = board.rows.find((r) => r.ticket.id === t.id)!;
    expect(row.under).toBe("in_transit");
    // The store held 30 of the 40 asked: the line reads 40 asked, 30 sent.
    expect(row.ticket.lines.map((l) => [l.qtyBase, l.qtyIssued])).toEqual([[40, 30]]);
    const slip = await issueSlip(db, keeper.actor, t.id);
    expect(slip?.title).toContain("Request");
  });
});
