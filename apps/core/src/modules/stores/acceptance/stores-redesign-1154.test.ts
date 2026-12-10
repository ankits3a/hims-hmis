import { eq, sql } from "drizzle-orm";
import { newId, parseSearchQuery } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../../test/helpers/opd";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { seedSodPairs } from "../../../kernel/auth/sod";
import { withTx } from "../../../kernel/db/client";
import { alerts, orgDepartments } from "../../../kernel/db/schema";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../../kernel/modules/manifests";
import { renderDocument } from "../../../kernel/printing/render";
import { KERNEL_RESOURCE_KINDS } from "../../../kernel/resources/kinds";
import { createResource } from "../../../kernel/resources/registry";
import { searchAll } from "../../../kernel/search/registry";
import { activateVendor, addVendorDocument, captureGrn, postGrn, registerMaterialsApprovalTypes, registerVendor, runGateQc } from "../../materials";
import { storesManifest } from "../manifest";
import {
  approveTicket, claimPicking, createShelf, issueTicket, listCategories, openStore, raiseGatePass, raiseTicket, registerStoresItem, registerStoresPrinting,
  seedStoresMasters, storesPickDesk, storesStuckDesk, tagUnits, ticketTimeline,
} from "../index";
import type { Actor, SearchResponse } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";

/**
 * #1154 — the Stores redesign, slice R1 (spec `docs/specs/1154-stores-redesign.md`): F8 finds Stores things (D5) and
 * one request number format on every Stores screen, slip and notice (D6). The screens' half of D6 is
 * `apps/web/src/screens/acceptance/stores-redesign-1154.test.tsx`.
 */
describe("Stores redesign R1: F8 finds Stores things, one request number (spec #1154)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who;
  let keeper: Who;
  let inA: Who;
  let hodA: Who;
  let guard: Who;
  let registry: ModuleRegistry;
  let genMain: string;
  let shelfA: string;
  let bags: string;
  let drill: string;
  let monitor: string;
  let vendorId: string;

  /** 12:00 IST on 2026-12-08 — inside GEN-MAIN's 09:00–17:00. */
  const NOW = new Date("2026-12-08T06:30:00.000Z");
  const MIN = 60_000;
  const at = (m: number): Date => new Date(NOW.getTime() + m * MIN);

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });

  beforeEach(async () => {
    await truncateAll(db);
    registry = new ModuleRegistry();
    for (const m of ALL_MANIFESTS.filter((x) => x.key !== "stores")) registry.install(m);
    registry.install(storesManifest);
    await syncPermissions(db, registry);
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    const grants: Record<string, string[]> = {
      materials_head: [
        "stores.masters.manage", "stores.shelf.read", "stores.assets.manage", "stores.assets.read", "stores.tower.read", "stores.gatepass.raise",
        "materials.items.read", "materials.stock.read",
      ],
      storekeeper: ["materials.stock.read", "materials.stock.issue", "materials.stock.receive", "stores.gatepass.raise"],
      security_guard: ["stores.gatepass.scan"],
      department_store_incharge: ["stores.shelf.read", "stores.shelf.work"],
      department_head: ["stores.shelf.read", "stores.indents.approve"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    head = await mkUser(db, "stores.head", ["materials_head"]);
    keeper = await mkUser(db, "keeper.a", ["storekeeper"]);
    guard = await mkUser(db, "guard.a", ["security_guard"]);
    inA = await mkUser(db, "incharge.a", []);
    hodA = await mkUser(db, "hod.a", []);

    const deptId = newId();
    await db.insert(orgDepartments).values({ id: deptId, code: "MED4B", name: "Medicine ward 4B", kind: "clinical", opdDepartmentId: null, createdBy: "t", updatedBy: "t" });
    await assignRole(db, { userId: inA.id, roleKey: "department_store_incharge", scopeType: "department", scopeId: deptId });
    await assignRole(db, { userId: hodA.id, roleKey: "department_head", scopeType: "department", scopeId: deptId });

    const floor4 = (await withTx(db, (tx) => createResource(tx, head.actor, KERNEL_RESOURCE_KINDS, { kind: "floor", code: "F4", name: "Fourth floor" }))).resourceId;
    ({ centralStoreId: genMain } = await seedStoresMasters(db, head.actor));
    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    bags = (await registerStoresItem(db, head.actor, {
      code: "HK-BAG-0007", name: "Biomedical waste bag, yellow", class: "consumable", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "shelf",
      searchAliases: ["peeli thaili"],
    })).itemId;
    drill = (await registerStoresItem(db, head.actor, { code: "EL-DRL-0001", name: "Electric drill", class: "asset", baseUom: "piece", categoryId: cat.get("ELE")!, trackMode: "durable" })).itemId;
    monitor = (await registerStoresItem(db, head.actor, {
      code: "ME-MON-0001", name: "Patient monitor", class: "asset", baseUom: "piece", categoryId: cat.get("MEQ")!, trackMode: "tagged", gstRateBps: 1200,
    })).itemId;
    await openStore(db, head.actor, "GEN-MAIN", [{ itemId: bags, qty: 500, unitCostPaise: 1300 }, { itemId: drill, qty: 3, unitCostPaise: 450_000 }], at(-600));
    ({ shelfId: shelfA } = await createShelf(db, head.actor, { code: "MED4B-F4", name: "Ward 4B shelf", floorId: floor4, departmentId: deptId, suppliedBy: genMain }));
    ({ vendorId } = await withTx(db, (tx) => registerVendor(tx, head.actor, { code: "V-MEDEQ", legalName: "Medequip Pvt Ltd" })));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, head.actor, vendorId, at(-500)));
  });

  /* ─────────────────────────────── fixtures ─────────────────────────────── */

  const raise = (m = 0) => raiseTicket(db, inA.actor, { shelfId: shelfA, lines: [{ itemId: bags, qtyBase: 40 }], priority: "routine", channel: "phone" }, at(m));
  /** One monitor received at GEN-MAIN on a posted GRN and tagged: its tag is `AST` + yymm + 6 digits. */
  async function aTaggedMonitor(): Promise<{ unitId: string; tagNo: string }> {
    const { grnId } = await withTx(db, (tx) => captureGrn(tx, keeper.actor, {
      vendorId, source: "challan", storeResourceId: genMain, challanNo: "CH-1", challanDate: "2026-12-07", invoiceNo: "INV-1", invoiceDate: "2026-12-07",
      lines: [{ itemId: monitor, uom: "piece", qtyInUom: 1, unitCostPaise: 5_000_000 }], now: at(-300),
    }));
    await withTx(db, (tx) => runGateQc(tx, keeper.actor, grnId));
    await withTx(db, (tx) => postGrn(tx, keeper.actor, grnId, at(-290)));
    const [line] = (await db.execute(sql`select id from grn_lines where grn_id = ${grnId}`)).rows as { id: string }[];
    const r = await tagUnits(db, keeper.actor, { grnLineId: line!.id, units: [{ serial: "SN-001" }] }, at(-280));
    return { unitId: r.units[0]!.id, tagNo: r.units[0]!.tagNo };
  }
  const f8 = (who: Who, text: string): Promise<SearchResponse> => searchAll(db, registry, who.actor, parseSearchQuery(text, 10, { now: NOW }));
  /** The hits of the Stores provider `key` ("stores.item", "stores.request", "stores.gate_pass", "stores.asset"). */
  const hitsOf = (r: SearchResponse, key: string) => r.groups.find((g) => g.provider === key)?.hits ?? [];
  const tail = (no: string): string => no.slice(-4);

  /* ─────────────────────────────── D5 ─────────────────────────────── */

  it("spec #1154 D5: F8 returns an item by name, a request by its 4 digits, a gate pass by number and an asset by tag, each opening its Stores screen", async () => {
    const ticket = await raise();
    const pass = await raiseGatePass(db, keeper.actor, {
      kind: "returnable", storeId: genMain, purpose: "repair", party: "Sharma Electricals", dueBack: "2026-12-12", lines: [{ itemId: drill, qty: 1 }],
    }, at(1));
    const unit = await aTaggedMonitor();

    // An item by its name, its code and its other name; it opens the Items list in Setup, filtered to it.
    for (const text of ["waste bag", "HK-BAG", "peeli thaili"]) {
      const items = hitsOf(await f8(head, text), "stores.item");
      expect(items.map((h) => h.id)).toContain(bags);
      const hit = items.find((h) => h.id === bags)!;
      expect(hit.title).toBe("Biomedical waste bag, yellow");
      expect(hit.href).toBe(`/stores/setup?tab=items&q=${encodeURIComponent("HK-BAG-0007")}`);
    }

    // A request by its four digits, and by its full number; it opens the request's timeline.
    for (const text of [tail(ticket.indentNo), ticket.indentNo, `Request ${tail(ticket.indentNo)}`]) {
      const requests = hitsOf(await f8(head, text), "stores.request");
      expect(requests).toEqual([expect.objectContaining({ id: ticket.id, title: `Request ${tail(ticket.indentNo)}`, href: `/stores/tickets/${ticket.id}` })]);
      expect(requests[0]!.subtitle).toContain("Medicine ward 4B");
    }

    // A gate pass by its number: the four digits, the board's "GP-0007" form and the full number.
    for (const text of [tail(pass.passNo), `GP-${tail(pass.passNo)}`, pass.passNo]) {
      const passes = hitsOf(await f8(keeper, text), "stores.gate_pass");
      expect(passes).toEqual([expect.objectContaining({ id: pass.id, href: `/stores/passes?pass=${pass.id}` })]);
      expect(passes[0]!.title).toContain(tail(pass.passNo));
      expect(passes[0]!.subtitle).toContain("Sharma Electricals");
    }

    // An asset by its tag, full or the last four digits; it opens the asset passport.
    for (const text of [unit.tagNo, tail(unit.tagNo)]) {
      const assets = hitsOf(await f8(head, text), "stores.asset");
      expect(assets).toEqual([expect.objectContaining({ id: unit.unitId, title: "Patient monitor", href: `/stores/asset?unit=${unit.unitId}` })]);
      expect(assets[0]!.subtitle).toContain(unit.tagNo);
    }

    // A person sees only what they may open: the guard (gate scan only) and a department's in-charge (no hospital
    // grant) get none of the four; the storekeeper may open passes and requests but not the Items list or a passport.
    for (const who of [guard, inA]) {
      const r = await f8(who, tail(ticket.indentNo));
      for (const key of ["stores.item", "stores.request", "stores.gate_pass", "stores.asset"]) expect(hitsOf(r, key)).toEqual([]);
    }
    const kept = await f8(keeper, "waste bag");
    expect(kept.skipped).toEqual(expect.arrayContaining(["stores.item", "stores.asset"]));
    expect(hitsOf(await f8(keeper, tail(ticket.indentNo)), "stores.request").map((h) => h.id)).toEqual([ticket.id]);
  });

  /* ─────────────────────────────── D6 ─────────────────────────────── */

  it("spec #1154 D6: notices, Now cards and the issue slip name a request as \"Request 0019\"; the full number stays on its timeline", async () => {
    const off = registerStoresPrinting();
    try {
      const t = await raise();
      const four = tail(t.indentNo);
      expect(t.indentNo).toMatch(/^MIN\d{10}$/);

      // The Now cards: the storekeeper's To pick card and the manager's Stuck card (the HOD has not answered in 2 hours).
      const stuck = await storesStuckDesk.load({ db, actor: head.actor, now: at(240) } as Parameters<typeof storesStuckDesk.load>[0]);
      expect(stuck.flatMap((c) => (c.rows ?? []).map((r) => r.title))).toEqual([`Request ${four}`]);
      await approveTicket(db, hodA.actor, t.id, {}, at(241));
      const toPick = await storesPickDesk.load({ db, actor: keeper.actor, now: at(242) } as Parameters<typeof storesPickDesk.load>[0]);
      expect(toPick.flatMap((c) => (c.rows ?? []).map((r) => r.title))).toEqual([`Request ${four}`]);

      await claimPicking(db, keeper.actor, t.id, at(243));
      await issueTicket(db, keeper.actor, t.id, {}, at(244));

      // Every notice the request raised (to approve, approved, on the way) names it the one way, never by the full number.
      const notices = await db.select({ title: alerts.title, body: alerts.body, userId: alerts.userId }).from(alerts).where(eq(alerts.refId, t.id));
      expect(notices.length).toBeGreaterThanOrEqual(3);
      for (const n of notices) {
        expect(`${n.title} ${n.body ?? ""}`).not.toContain(t.indentNo);
        expect(n.body ?? "").toMatch(new RegExp(`(Request|अनुरोध) ${four}$`));
      }

      // The issue slip: "Request 0019" in words, the big four digits for the porter, the QR still carrying the full number.
      const slip = await renderDocument(db, "stores_issue_voucher", { indentId: t.id }, at(245), null);
      expect(slip!.html).toContain(`Request ${four}`);
      expect(slip!.html).toContain(`>${four}<`);
      expect(slip!.html).toContain("<svg");
      expect(slip!.html).not.toContain(t.indentNo);
      expect(slip!.title).toContain(`Request ${four}`);

      // The full number is still there for whoever needs it: on the request's timeline.
      expect((await ticketTimeline(db, head.actor, t.id)).indentNo).toBe(t.indentNo);
    } finally { off(); }
  });
});
