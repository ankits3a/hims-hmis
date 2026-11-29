import { eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { seedPharmacyBase, stockIn } from "../../../test/helpers/pharmacy";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { approveRequest } from "../../kernel/approvals/decisions";
import { istDayString, istDayWindow } from "../../kernel/approvals/cumulative";
import { grantPermissionToRole } from "../../kernel/auth/permissions";
import { seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { approvals, stockAdjustments, stockCounts } from "../../kernel/db/schema";
import { listCounts, postAdjustments, postMovement, registerMaterialsApprovalTypes, setStoreCustodianRoles } from "../materials";
import { cycleCountSheet, cycleCountToday, setCycleCountItems, submitCycleCount } from "./cycle-count";
import { pharmacyExceptionsOn } from "./exceptions";
import { ensureLooseTray } from "./loose-trays";
import type { PharmacyFixture } from "../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1066 — the cycle count's edges the acceptance file does not walk: the 14c third look beyond the bounds, the loose
 * tray counted with its shelf, the setting, nobody else to recount, the same item two days running, a missed sheet.
 * Real clock, stamped from the test's start; a test that would straddle IST midnight waits it out.
 */
const DAY_MS = 86_400_000;
const HEAD: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };

describe("the cycle count's edges (#1066)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;
  let T0 = 0;
  let EXP = "";
  const at = (s: number): Date => new Date(T0 + s * 1000);

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => {
    const left = istDayWindow(new Date()).end.getTime() - Date.now();
    if (left < 180_000) await new Promise((r) => setTimeout(r, left + 2_000));
    T0 = Date.now();
    EXP = `${String(new Date(T0).getUTCFullYear() + 2)}-12-31`;
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    await withTx(db, (tx) => setStoreCustodianRoles(tx, HEAD, fx.storeId, ["pharmacy", "pharmacy_assistant"]));
  }, 240_000);
  afterEach(() => { fx.unregister(); });

  const stock = (itemId: string, batchNo: string, qtyBase: number, resourceId?: string): Promise<string> =>
    stockIn(db, fx, { itemId, batchNo, qtyBase, expiryDate: EXP, ...(resourceId === undefined ? {} : { resourceId }) });
  async function countAs(who: Actor, countId: string, n: number, when: Date) {
    const sheet = await cycleCountSheet(db, who, countId);
    return submitCycleCount(db, who, countId, { lines: sheet.lines.map((l) => ({ lineId: l.lineId, countedQty: n })) }, when);
  }
  async function actorOf(countId: string): Promise<Actor> {
    const [row] = await db.select({ c: stockCounts.counterUserId }).from(stockCounts).where(eq(stockCounts.id, countId));
    return { type: "user", id: row!.c };
  }

  it("a shortage beyond 10% confirmed by the recount goes to a non-custodian for a third look; the filed request names all three", async () => {
    await ensureRole(db, "storekeeper");
    await grantPermissionToRole(db, fx.registry, "storekeeper", "materials.counts.perform");
    const keeper = await mkUser(db, "store.keeper", ["storekeeper"]);
    await stock(fx.item.crocin, "CR-1", 50);
    const day = await cycleCountToday(db, A, at(1));
    const first = await countAs(A, day.items[0]!.countId, 40, at(2)); // 20% short
    expect(first.outcome).toBe("recount");
    const second = await countAs(await actorOf(first.recountId!), first.recountId!, 40, at(3));
    expect(second.outcome).toBe("check");
    expect(await actorOf(second.recountId!)).toEqual(keeper.actor);
    expect(await db.select().from(stockAdjustments)).toEqual([]);
    const third = await countAs(keeper.actor, second.recountId!, 40, at(4));
    expect(third.outcome).toBe("adjustment");
    const [req] = await db.select().from(approvals).where(eq(approvals.id, third.approvalId!));
    expect(req!.requestNote).toContain("counted by ph.mehta");
    expect(req!.requestNote).toContain("checked by store.keeper");
    const chain = await db.select({ id: stockCounts.id, status: stockCounts.status }).from(stockCounts).where(eq(stockCounts.kind, "cycle"));
    expect(chain.find((c) => c.id === day.items[0]!.countId)!.status).toBe("closed");
    expect(chain.find((c) => c.id === first.recountId)!.status).toBe("closed");
    expect(chain.find((c) => c.id === second.recountId)!.status).toBe("submitted");
  });

  it("a third look that agrees with the book makes both earlier counts miscounts, and files nothing", async () => {
    await ensureRole(db, "storekeeper");
    await grantPermissionToRole(db, fx.registry, "storekeeper", "materials.counts.perform");
    const keeper = await mkUser(db, "store.keeper", ["storekeeper"]);
    await stock(fx.item.crocin, "CR-1", 50);
    const day = await cycleCountToday(db, A, at(1));
    const first = await countAs(A, day.items[0]!.countId, 40, at(2));
    const second = await countAs(await actorOf(first.recountId!), first.recountId!, 41, at(3));
    expect(second.outcome).toBe("check");
    const third = await countAs(keeper.actor, second.recountId!, 50, at(4));
    expect(third).toMatchObject({ outcome: "miscount", approvalId: null });
    const rows = await db.select({ status: stockCounts.status }).from(stockCounts).where(eq(stockCounts.kind, "cycle"));
    expect(rows.map((r) => r.status)).toEqual(["closed", "closed", "closed"]);
    expect(await db.select().from(stockAdjustments)).toEqual([]);
  });

  it("the loose tray counts with its shelf, and a shortfall only the tray can bear is booked against the tray", async () => {
    const tray = await withTx(db, (tx) => ensureLooseTray(tx, HEAD, fx.storeId, "loose"));
    const toTray = (batchId: string, qty: number) => withTx(db, (tx) => postMovement(tx, HEAD, {
      resourceId: tray, batchId, qtyDelta: qty, reason: "return", refType: "test", refId: newId(), occurredAt: at(0),
    }));
    const crocin = await stock(fx.item.crocin, "CR-1", 30);
    await toTray(crocin, 6);
    // Calpol: the shelf sold out, six loose tablets in the tray.
    const calpol = await stock(fx.item.calpol, "CP-1", 10);
    await withTx(db, (tx) => postMovement(tx, A, { resourceId: fx.storeId, batchId: calpol, qtyDelta: -10, reason: "consume", refType: "test", refId: newId(), occurredAt: at(0) }));
    await toTray(calpol, 6);
    const day = await cycleCountToday(db, A, at(1));
    expect(day.items).toHaveLength(2);
    const of = (itemId: string): string => day.items.find((i) => i.itemId === itemId)!.countId;
    const sheet = await cycleCountSheet(db, A, of(fx.item.crocin));
    expect(sheet.lines).toHaveLength(1); // one line for the batch, shelf and tray together
    expect((await countAs(A, of(fx.item.crocin), 36, at(2))).outcome).toBe("match");

    const first = await countAs(A, of(fx.item.calpol), 4, at(3));
    expect(first.outcome).toBe("recount");
    const second = await countAs(await actorOf(first.recountId!), first.recountId!, 4, at(4));
    expect(second.outcome).toBe("adjustment"); // beyond the bounds, but nobody holds the perform grant to look a third time
    expect(await db.select({ resourceId: stockAdjustments.resourceId, qty: stockAdjustments.qtyDelta }).from(stockAdjustments))
      .toEqual([{ resourceId: tray, qty: -2 }]);
  });

  it("with nobody free to look a third time, a confirmed variance beyond the bounds is filed straight to the MS", async () => {
    await stock(fx.item.crocin, "CR-1", 50);
    const day = await cycleCountToday(db, A, at(1));
    const first = await countAs(A, day.items[0]!.countId, 40, at(2));
    const second = await countAs(await actorOf(first.recountId!), first.recountId!, 40, at(3));
    expect(second.outcome).toBe("adjustment");
    const adj = await db.select().from(stockAdjustments);
    expect(adj).toMatchObject([{ qtyDelta: -10, reasonCode: "shrinkage", resourceId: fx.storeId }]);
  });

  it("an approved cycle-count variance, once posted, reaches the owner's Exceptions page and links to the tracker", async () => {
    for (const role of ["materials_head", "medical_superintendent"]) await ensureRole(db, role);
    await grantPermissionToRole(db, fx.registry, "materials_head", "materials.counts.manage");
    for (const p of ["approvals.requests.decide", "approvals.requests.read"]) await grantPermissionToRole(db, fx.registry, "medical_superintendent", p);
    const head = await mkUser(db, "mat.head", ["materials_head"]);
    const ms = await mkUser(db, "ms.approver", ["medical_superintendent"]);
    await stock(fx.item.crocin, "CR-1", 50);
    const day = await cycleCountToday(db, A, at(1));
    const first = await countAs(A, day.items[0]!.countId, 48, at(2));
    const second = await countAs(await actorOf(first.recountId!), first.recountId!, 48, at(3));
    await approveRequest(db, ms.actor, { approvalId: second.approvalId!, note: "two lost" });
    await postAdjustments(db, head.actor, second.approvalId!, at(4));
    const page = await pharmacyExceptionsOn(db, istDayString(at(4)));
    expect(page.rows.filter((r) => r.kind === "stock_adjustment")).toEqual([expect.objectContaining({
      paise: 1000, who: "ms.approver", link: "/pharmacy/office?view=reports&page=cycle", ref: expect.stringMatching(/^cycle count /),
    })]);
  });

  it("a store kept by one person only: the mismatch stays a variance for the materials head", async () => {
    await withTx(db, (tx) => setStoreCustodianRoles(tx, HEAD, fx.storeId, []));
    await stock(fx.item.crocin, "CR-1", 50);
    const day = await cycleCountToday(db, A, at(1));
    const r = await countAs(A, day.items[0]!.countId, 48, at(2));
    expect(r).toMatchObject({ outcome: "variance", recountId: null, approvalId: null });
  });

  it("the setting: 0 gives nobody anything, and only the licences grant changes it", async () => {
    await stock(fx.item.crocin, "CR-1", 50);
    await expect(withTx(db, (tx) => setCycleCountItems(tx, A, 0, at(0)))).rejects.toMatchObject({ code: "permission_denied" });
    await grantPermissionToRole(db, fx.registry, "pharmacy", "pharmacy.licences.manage");
    await expect(withTx(db, (tx) => setCycleCountItems(tx, A, 31, at(0)))).rejects.toMatchObject({ code: "invalid_range" });
    expect(await withTx(db, (tx) => setCycleCountItems(tx, A, 0, at(0)))).toBe(0);
    const day = await cycleCountToday(db, A, at(1));
    expect(day).toMatchObject({ perDay: 0, total: 0, items: [] });
  });

  it("nobody gets the same item two days running, a missed sheet cannot be submitted, and the whole-store list leaves cycle counts out", async () => {
    await ensureRole(db, "materials_head");
    await grantPermissionToRole(db, fx.registry, "materials_head", "materials.counts.manage");
    const head = await mkUser(db, "mat.head", ["materials_head"]);
    await stock(fx.item.crocin, "CR-1", 50);
    await stock(fx.item.calpol, "CP-1", 50);
    await grantPermissionToRole(db, fx.registry, "pharmacy", "pharmacy.licences.manage");
    await withTx(db, (tx) => setCycleCountItems(tx, A, 1, at(0)));
    const d1 = new Date(T0 - 3 * DAY_MS);
    const first = await cycleCountToday(db, A, d1);
    expect(first.items).toHaveLength(1);
    await countAs(A, first.items[0]!.countId, 50, d1);
    const d2 = new Date(T0 - 2 * DAY_MS);
    const second = await cycleCountToday(db, A, d2);
    expect(second.items).toHaveLength(1);
    expect(second.items[0]!.itemId).not.toBe(first.items[0]!.itemId);
    // Not counted on its day nor the next: missed, and its sheet is closed to the counter.
    await expect(submitCycleCount(db, A, second.items[0]!.countId, { lines: [] }, at(1))).rejects.toMatchObject({ code: "count_not_open" });
    expect(await listCounts(db, head.actor)).toEqual([]);
  });
});
