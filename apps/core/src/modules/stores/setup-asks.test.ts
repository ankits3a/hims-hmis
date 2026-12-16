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
import { createShelf, listNewItemRequests, requestNewItem, seedStoresMasters } from "./index";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1154 (R8, Setup) — "New item asks" names who asked and from which department: the list read carries the asker's name
 * and the department's name beside the ids it always carried, so the store manager reads a person, not a user id.
 */
describe("the new item asks read (#1154 R8)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let head: { id: string; actor: Actor };
  let inA: { id: string; actor: Actor };
  let shelfA: string;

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
      materials_head: ["stores.masters.manage"],
      department_store_incharge: ["stores.shelf.read", "stores.shelf.work"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    head = await mkUser(db, "stores.head", ["materials_head"]);
    inA = await mkUser(db, "incharge.4b", []);
    const deptId = newId();
    await db.insert(orgDepartments).values({ id: deptId, code: "MED4B", name: "Medicine ward 4B", kind: "clinical", opdDepartmentId: null, createdBy: "t", updatedBy: "t" });
    await assignRole(db, { userId: inA.id, roleKey: "department_store_incharge", scopeType: "department", scopeId: deptId });
    const floor = (await withTx(db, (tx) => createResource(tx, head.actor, KERNEL_RESOURCE_KINDS, { kind: "floor", code: "F4", name: "Fourth floor" }))).resourceId;
    const { centralStoreId } = await seedStoresMasters(db, head.actor);
    ({ shelfId: shelfA } = await createShelf(db, head.actor, { code: "MED4B-F4", name: "Ward 4B shelf", floorId: floor, departmentId: deptId, suppliedBy: centralStoreId }));
  });

  it("each ask carries the asker's name and the department's name", async () => {
    await requestNewItem(db, inA.actor, { name: "Toilet brush long handle", note: "for the ward toilets", shelfId: shelfA });
    const [ask] = await listNewItemRequests(db, head.actor, { status: "open" });
    expect(ask).toMatchObject({ name: "Toilet brush long handle", requestedBy: inA.id, requestedByName: "incharge.4b", departmentName: "Medicine ward 4B" });
  });
});
