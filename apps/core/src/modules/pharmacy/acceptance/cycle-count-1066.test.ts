import { and, eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { openSessionFor } from "../../../../test/helpers/billing";
import { MON, MON2, MON3, issueRx, line, seedPharmacyBase, stockIn } from "../../../../test/helpers/pharmacy";
import { ensureRole, mkUser, testCfg } from "../../../../test/helpers/opd";
import { approveRequest } from "../../../kernel/approvals/decisions";
import { istDayString, istDayWindow } from "../../../kernel/approvals/cumulative";
import { grantPermissionToRole } from "../../../kernel/auth/permissions";
import { seedSodPairs } from "../../../kernel/auth/sod";
import { withTx } from "../../../kernel/db/client";
import { approvals, stockAdjustments, stockBatches, stockCounts, users } from "../../../kernel/db/schema";
import { addMedicine, addSalt } from "../../formulary";
import {
  balances, countSheet, createStore, postAdjustments, postMovement, registerItem, registerMaterialsApprovalTypes, reserveStock,
  scheduleCount, setStoreCustodianRoles,
} from "../../materials";
import { billDispense, previewDispenseBill } from "../bill";
import { claimDispense, findAtCounter } from "../claim";
import { CONTROLLED_STORE_CODE, OPD_PHARMACY_STORE_CODE, RETAIL_PHARMACY_STORE_CODE } from "../config";
import { handOverDispense } from "../handover";
import { cycleCountSheet, cycleCountToday, cycleCountTracker, registerSaleItem, submitCycleCount } from "../index";
import { pickDispense } from "../pick";
import { verifyDispense } from "../verify";
import type { CycleCountDay } from "../index";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1066, spec docs/specs/1066-pharmacy-cycle-count.md (owner APPROVED 2026-11-29): every person
 * of the pharmacy who signs in on an IST day gets a few items of their own store to count blind; a mismatch is
 * recounted blind the same day by somebody else, and stock moves only through the medical superintendent's
 * existing adjustment approval. The tracker's screen half: apps/web/src/screens/acceptance/cycle-count-1066.test.tsx.
 *
 * Dates come from the real clock (today's IST day), never pinned; acts are stamped a few seconds apart from the
 * test's start, and a test that would straddle IST midnight waits it out first (#1056). The dispense in D7 keeps
 * the fixture's Monday clinic, which the cycle count never reads.
 */
const DAY_MS = 86_400_000;
const MIDNIGHT_GUARD_MS = 180_000;
const HEAD: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };
const KEEPERS = ["pharmacy", "pharmacy_assistant"];
/** Every key a blind sheet must not carry: a book figure under any name. */
const BOOK_KEY = /qty|quantity|onhand|expected|system|book|balance|reserved|held|variance|counted|stock/i;

async function clearOfIstMidnight(): Promise<void> {
  const left = istDayWindow(new Date()).end.getTime() - Date.now();
  if (left < MIDNIGHT_GUARD_MS) await new Promise((r) => setTimeout(r, left + 2_000));
}

/** Every key anywhere in a JSON value. */
function keysOf(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) { for (const x of v) keysOf(x, out); return out; }
  if (v !== null && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) { out.push(k); keysOf(x, out); }
  }
  return out;
}
/** Every number anywhere in a JSON value. */
function numbersOf(v: unknown, out: number[] = []): number[] {
  if (typeof v === "number") out.push(v);
  else if (Array.isArray(v)) for (const x of v) numbersOf(x, out);
  else if (v !== null && typeof v === "object") for (const x of Object.values(v)) numbersOf(x, out);
  return out;
}

describe("the pharmacy's rolling daily cycle count (spec #1066)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;
  let T0 = 0;
  let today = "";
  let EXP = "";
  let retailId = "";
  const at = (seconds: number): Date => new Date(T0 + seconds * 1000);
  const ACTORS = new Map<string, Actor>();

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => {
    await clearOfIstMidnight();
    T0 = Date.now();
    today = istDayString(new Date(T0));
    EXP = `${String(new Date(T0).getUTCFullYear() + 2)}-12-31`;
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    // `seed:pharmacy` names the counter's keepers on every pharmacy store; the fixture's store is made bare.
    await withTx(db, (tx) => setStoreCustodianRoles(tx, HEAD, fx.storeId, KEEPERS));
    ({ resourceId: retailId } = await withTx(db, (tx) => createStore(tx, HEAD, { code: RETAIL_PHARMACY_STORE_CODE, name: "Walk-in retail pharmacy" })));
    await withTx(db, (tx) => setStoreCustodianRoles(tx, HEAD, retailId, KEEPERS));
    ACTORS.clear();
    for (const u of [fx.pharmacist, fx.incharge, fx.aide]) ACTORS.set(u.id, u.actor);
  }, MIDNIGHT_GUARD_MS + 60_000);
  afterEach(() => { fx.unregister(); });

  /** A drug item of its own medicine (`flag` its schedule), bridged to a sale item. */
  async function drug(code: string, flag: "OTC" | "H" | "H1" = "OTC"): Promise<string> {
    return withTx(db, async (tx) => {
      const salt = await addSalt(tx, A, { name: `Salt ${code}`, drugClass: "analgesic" });
      const { medicineId } = await addMedicine(tx, A, {
        brandName: `Brand ${code}`, form: "tablet", routeClass: "systemic", strengthLabel: "10 mg", scheduleFlag: flag,
        salts: [{ saltId: salt.saltId, strength: "10 mg" }],
      });
      const { itemId } = await registerItem(tx, HEAD, {
        code, name: `Brand ${code} tablet`, class: "drug", baseUom: "tablet", batchTracked: true, formularyMedicineId: medicineId, gstRateBps: 1200,
        uoms: [{ uom: "strip", toBaseMultiplier: 10, isPurchaseUom: true, isIssueUom: true }],
      });
      await registerSaleItem(tx, A, itemId);
      return itemId;
    });
  }
  async function brufen(): Promise<string> {
    return withTx(db, async (tx) => {
      const { itemId } = await registerItem(tx, HEAD, {
        code: "BRUF400", name: "Brufen 400 tablet", class: "drug", baseUom: "tablet", batchTracked: true, formularyMedicineId: fx.med.ibuprofen,
        gstRateBps: 1200, uoms: [{ uom: "strip", toBaseMultiplier: 10, isPurchaseUom: true, isIssueUom: true }],
      });
      await registerSaleItem(tx, A, itemId);
      return itemId;
    });
  }
  const stock = (itemId: string, batchNo: string, qtyBase: number, resourceId?: string): Promise<string> =>
    stockIn(db, fx, { itemId, batchNo, qtyBase, expiryDate: EXP, ...(resourceId === undefined ? {} : { resourceId }) });
  /** `qty` sold off the shelf by `who` (what every sale path writes to the ledger). */
  const sell = (who: Actor, resourceId: string, batchId: string, qty: number, when: Date): Promise<unknown> =>
    withTx(db, (tx) => postMovement(tx, who, { resourceId, batchId, qtyDelta: -qty, reason: "consume", refType: "test", refId: newId(), occurredAt: when }));
  const onHand = async (resourceId: string, batchId: string): Promise<number> =>
    (await balances(db, { resourceId, batchId }))[0]?.qtyOnHand ?? 0;
  async function batchNoOf(batchId: string): Promise<string> {
    return (await db.select({ no: stockBatches.batchNo }).from(stockBatches).where(eq(stockBatches.id, batchId)))[0]!.no;
  }
  /** The person a count is assigned to, as an actor of the fixture. */
  async function counterOf(countId: string): Promise<{ id: string; actor: Actor }> {
    const [row] = await db.select({ counter: stockCounts.counterUserId }).from(stockCounts).where(eq(stockCounts.id, countId));
    const actor = ACTORS.get(row!.counter);
    if (actor === undefined) throw new Error(`count ${countId} went to ${row!.counter}, not a fixture user`);
    return { id: row!.counter, actor };
  }
  /** `who` counts their sheet of `countId`: each batch at `counts[batchNo]`. */
  async function count(who: Actor, countId: string, counts: Record<string, number>, when: Date): Promise<Awaited<ReturnType<typeof submitCycleCount>>> {
    const sheet = await cycleCountSheet(db, who, countId);
    return submitCycleCount(db, who, countId, {
      lines: sheet.lines.map((l) => {
        const n = counts[l.batchNo];
        if (n === undefined) throw new Error(`no count given for batch ${l.batchNo}`);
        return { lineId: l.lineId, countedQty: n };
      }),
    }, when);
  }
  const itemOf = (day: CycleCountDay, itemId: string) => {
    const found = day.items.find((i) => i.itemId === itemId);
    if (found === undefined) throw new Error(`item ${itemId} is not on the list`);
    return found;
  };

  async function approvers(): Promise<{ head: Actor; ms: Actor; keeper: Actor }> {
    for (const role of ["materials_head", "storekeeper", "medical_superintendent"]) await ensureRole(db, role);
    await grantPermissionToRole(db, fx.registry, "materials_head", "materials.counts.manage");
    await grantPermissionToRole(db, fx.registry, "storekeeper", "materials.counts.perform");
    for (const p of ["approvals.requests.decide", "approvals.requests.read"]) await grantPermissionToRole(db, fx.registry, "medical_superintendent", p);
    const head = await mkUser(db, "mat.head", ["materials_head"]);
    const keeper = await mkUser(db, "store.keeper", ["storekeeper"]);
    const ms = await mkUser(db, "ms.approver", ["medical_superintendent"]);
    return { head: head.actor, ms: ms.actor, keeper: keeper.actor };
  }

  it("spec #1066 D1: a pharmacist signing in gets 10 items at their store, Schedule H/H1 and fast movers first, none in PHARM-NDPS", async () => {
    const azee = fx.item.azithro; // H1
    const bru = await brufen(); // H
    const others: string[] = [];
    for (let i = 1; i <= 12; i += 1) others.push(await drug(`OTC${String(i).padStart(2, "0")}`));
    const fast = others[0]!;
    for (const itemId of [azee, bru, ...others]) await stock(itemId, `B-${itemId.slice(-4)}`, 200);
    const fastBatch = (await balances(db, { resourceId: fx.storeId, itemId: fast }))[0]!.batchId;
    await sell(A, fx.storeId, fastBatch, 120, at(1)); // the fast mover, and the pharmacist's own movement at the counter

    // The controlled cabinet: the pharmacist posts MORE movements there than at the counter, and it is still left out.
    for (const p of ["pharmacy.ndps.custody", "pharmacy.ndps.witness"]) await grantPermissionToRole(db, fx.registry, "pharmacy", p);
    const { resourceId: cabinet } = await withTx(db, (tx) => createStore(tx, HEAD, { code: CONTROLLED_STORE_CODE, name: "Controlled-drug cabinet", attributes: { controlled: true } }));
    await withTx(db, (tx) => setStoreCustodianRoles(tx, HEAD, cabinet, KEEPERS));
    const alprax = await withTx(db, async (tx) => {
      const { itemId } = await registerItem(tx, HEAD, {
        code: "ALPRAX05", name: "Alprax 0.5 tablet", class: "drug", baseUom: "tablet", batchTracked: true, formularyMedicineId: fx.med.alprax,
        gstRateBps: 1200, storageClass: "narcotic", uoms: [{ uom: "strip", toBaseMultiplier: 10, isPurchaseUom: true, isIssueUom: true }],
      });
      return itemId;
    });
    for (const batchNo of ["AX-1", "AX-2", "AX-3"]) {
      const batchId = newId();
      await db.insert(stockBatches).values({ id: batchId, itemId: alprax, batchNo, expiryDate: EXP, mrpPaise: 5000, mrpUom: "strip", landedCostPaise: 300, ownership: "owned", createdBy: HEAD.id });
      await withTx(db, (tx) => postMovement(tx, A, {
        resourceId: cabinet, batchId, qtyDelta: 60, reason: "grn", refType: "test", refId: batchId, occurredAt: at(2),
        custody: { witnessId: fx.incharge.id, counterparty: "ACME Pharma", documentRef: "INV-77" },
      }));
    }

    // The assistant works the walk-in shelf.
    const retailItem = await drug("RET01");
    const retailBatch = await stock(retailItem, "RT-1", 80, retailId);
    await sell(fx.aide.actor, retailId, retailBatch, 5, at(3));

    const mine = await cycleCountToday(db, A, at(10));
    expect(mine.day).toBe(today);
    expect(mine.storeCode).toBe(OPD_PHARMACY_STORE_CODE);
    expect(mine.perDay).toBe(10);
    expect(mine.items).toHaveLength(10);
    expect(mine.total).toBe(10);
    expect(mine.done).toBe(0);
    const ids = mine.items.map((i) => i.itemId);
    expect(new Set(ids).size).toBe(10);
    // Schedule H/H1 and the fast mover are chosen before the twelve ordinary items.
    expect(ids).toEqual(expect.arrayContaining([azee, bru, fast]));
    for (const i of mine.items) {
      expect(i.storeCode).toBe(OPD_PHARMACY_STORE_CODE);
      expect(i.kind).toBe("count");
      expect(i.done).toBe(false);
      expect(i.carried).toBe(false);
    }
    expect(ids).not.toContain(alprax);
    // Signing in again the same day hands out nothing new.
    const again = await cycleCountToday(db, A, at(20));
    expect(again.items.map((i) => i.countId).sort()).toEqual(mine.items.map((i) => i.countId).sort());

    const aides = await cycleCountToday(db, fx.aide.actor, at(30));
    expect(aides.storeCode).toBe(RETAIL_PHARMACY_STORE_CODE);
    expect(aides.items.map((i) => i.itemId)).toEqual([retailItem]);
    const cabinetCounts = await db.select({ id: stockCounts.id }).from(stockCounts).where(eq(stockCounts.resourceId, cabinet));
    expect(cabinetCounts).toEqual([]);
  });

  it("spec #1066 D2: the count sheet's response carries no book quantity for any batch", async () => {
    await stock(fx.item.crocin, "CR-1", 37);
    await stock(fx.item.crocin, "CR-2", 23);
    const day = await cycleCountToday(db, A, at(1));
    const it1 = itemOf(day, fx.item.crocin);
    const sheet = await cycleCountSheet(db, A, it1.countId);
    expect(sheet.itemName).toBe("Crocin 500 tablet");
    expect(sheet.lines.map((l) => l.batchNo).sort()).toEqual(["CR-1", "CR-2"]);
    for (const l of sheet.lines) expect(l.expiryDate).toBe(EXP);
    // The strip helper's pack is on the sheet; no book figure is, under any name or as any number.
    expect(sheet.pack).toEqual({ uom: "strip", size: 10 });
    for (const doc of [sheet, day, await countSheet(db, A, it1.countId)]) {
      expect(keysOf(doc).filter((k) => BOOK_KEY.test(k))).toEqual([]);
      for (const n of [37, 23, 60]) expect(numbersOf(doc)).not.toContain(n);
    }
    // The sheet is its counter's alone.
    await expect(cycleCountSheet(db, fx.incharge.actor, it1.countId)).rejects.toMatchObject({ code: "count_not_assigned" });
  });

  it("spec #1066 D3: a count equal to expected, with a sale posted during the count, closes as a match", async () => {
    const cr = await stock(fx.item.crocin, "CR-1", 50);
    const day = await cycleCountToday(db, A, at(1));
    const it1 = itemOf(day, fx.item.crocin);
    // While the item is open: 7 tablets sold off the shelf, and 4 held in a picked ticket's basket.
    await sell(fx.incharge.actor, fx.storeId, cr, 7, at(2));
    await withTx(db, (tx) => reserveStock(tx, fx.incharge.actor, { resourceId: fx.storeId, batchId: cr, qty: 4, refType: "test", refId: newId() }));
    // The shelf now holds 50 − 7 − 4 = 39: the held strips are outside the count and outside the expected figure.
    const r = await count(A, it1.countId, { "CR-1": 39 }, at(3));
    expect(r.outcome).toBe("match");
    expect(r.recountId).toBeNull();
    expect(r.approvalId).toBeNull();
    const [row] = await db.select({ status: stockCounts.status }).from(stockCounts).where(eq(stockCounts.id, it1.countId));
    expect(row!.status).toBe("closed");
    const after = await cycleCountToday(db, A, at(4));
    expect(itemOf(after, fx.item.crocin).done).toBe(true);
    expect(after.done).toBe(1);
    expect(await onHand(fx.storeId, cr)).toBe(43);
  });

  it("spec #1066 D4: a short count creates a same-day blind recount for a different person; a recount that agrees with the book closes it as a miscount and files no adjustment request", async () => {
    const cr = await stock(fx.item.crocin, "CR-1", 50);
    const day = await cycleCountToday(db, A, at(1));
    const first = itemOf(day, fx.item.crocin);
    const r = await count(A, first.countId, { "CR-1": 48 }, at(2));
    expect(r.outcome).toBe("recount");
    expect(r.recountId).not.toBeNull();
    expect(r.approvalId).toBeNull();

    const recounter = await counterOf(r.recountId!);
    expect(recounter.id).not.toBe(fx.pharmacist.id);
    const theirs = await cycleCountToday(db, recounter.actor, at(3));
    expect(theirs.day).toBe(today);
    const recount = theirs.items.find((i) => i.countId === r.recountId)!;
    expect(recount).toMatchObject({ itemId: fx.item.crocin, kind: "recount", done: false });
    // Blind too: neither the book nor the first count's figure.
    const sheet = await cycleCountSheet(db, recounter.actor, r.recountId!);
    expect(keysOf(sheet).filter((k) => BOOK_KEY.test(k))).toEqual([]);
    for (const n of [48, 50]) expect(numbersOf(sheet)).not.toContain(n);
    // The first counter cannot recount their own count.
    await expect(cycleCountSheet(db, A, r.recountId!)).rejects.toMatchObject({ code: "count_not_assigned" });

    const second = await count(recounter.actor, r.recountId!, { "CR-1": 50 }, at(4));
    expect(second.outcome).toBe("miscount");
    expect(second.approvalId).toBeNull();
    const rows = await db.select({ id: stockCounts.id, status: stockCounts.status }).from(stockCounts)
      .where(eq(stockCounts.resourceId, fx.storeId));
    expect(rows.find((x) => x.id === first.countId)!.status).toBe("closed");
    expect(rows.find((x) => x.id === r.recountId)!.status).toBe("closed");
    expect(await db.select().from(stockAdjustments)).toEqual([]);
    expect(await db.select().from(approvals).where(eq(approvals.typeKey, "materials_stock_adjustment"))).toEqual([]);
    expect(await onHand(fx.storeId, cr)).toBe(50);
    expect(await batchNoOf(cr)).toBe("CR-1");
  });

  it("spec #1066 D5: a recount that confirms the shortage files one materials_stock_adjustment request; the stock balance is unchanged until the MS approves", async () => {
    const { head, ms } = await approvers();
    const cr = await stock(fx.item.crocin, "CR-1", 50);
    const day = await cycleCountToday(db, A, at(1));
    const first = itemOf(day, fx.item.crocin);
    const r = await count(A, first.countId, { "CR-1": 48 }, at(2));
    expect(r.outcome).toBe("recount");
    const recounter = await counterOf(r.recountId!);
    const second = await count(recounter.actor, r.recountId!, { "CR-1": 48 }, at(3));
    expect(second.outcome).toBe("adjustment");
    expect(second.approvalId).not.toBeNull();

    const asked = await db.select().from(approvals).where(eq(approvals.typeKey, "materials_stock_adjustment"));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.id).toBe(second.approvalId);
    expect(asked[0]!.status).toBe("pending");
    // The request names both counters.
    const names = await db.select({ id: users.id, fullName: users.fullName }).from(users);
    const nameOf = (id: string): string => names.find((n) => n.id === id)!.fullName;
    expect(asked[0]!.requestNote).toContain(nameOf(fx.pharmacist.id));
    expect(asked[0]!.requestNote).toContain(nameOf(recounter.id));
    const adj = await db.select().from(stockAdjustments).where(eq(stockAdjustments.approvalId, second.approvalId!));
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ qtyDelta: -2, status: "requested", batchId: cr });

    // Nothing moves before the medical superintendent decides.
    expect(await onHand(fx.storeId, cr)).toBe(50);
    await expect(postAdjustments(db, head, second.approvalId!, at(4))).rejects.toMatchObject({ code: "adjustment_unapproved" });
    expect(await onHand(fx.storeId, cr)).toBe(50);
    await approveRequest(db, ms, { approvalId: second.approvalId!, note: "two tablets lost" });
    await postAdjustments(db, head, second.approvalId!, at(5));
    expect(await onHand(fx.storeId, cr)).toBe(48);
  });

  it("spec #1066 D6: a whole-store blind count can be scheduled while cycle counts are open at the same store", async () => {
    const { head } = await approvers();
    await stock(fx.item.crocin, "CR-1", 50);
    await stock(fx.item.calpol, "CP-1", 30);
    const day = await cycleCountToday(db, A, at(1));
    expect(day.items.length).toBeGreaterThan(0);
    const whole = await scheduleCount(db, head, { storeResourceId: fx.storeId }, at(2));
    expect(whole.status).toBe("counting");
    // One whole-store count at a time still holds.
    await expect(scheduleCount(db, head, { storeResourceId: fx.storeId }, at(3))).rejects.toMatchObject({ code: "count_already_open" });
    // And the open cycle count is still counted and closed.
    const r = await count(A, itemOf(day, fx.item.crocin).countId, { "CR-1": 50 }, at(4));
    expect(r.outcome).toBe("match");
  });

  it("spec #1066 D7: items not counted by day end roll over once, then show as missed; no sale or hand-over is refused for them", async () => {
    await stock(fx.item.crocin, "CR-1", 100);
    await stock(fx.item.calpol, "CP-1", 100);
    const dayBefore = new Date(T0 - 2 * DAY_MS);
    const yesterday = new Date(T0 - DAY_MS);
    const first = await cycleCountToday(db, A, dayBefore);
    expect(first.day).toBe(istDayString(dayBefore));
    expect(first.items.map((i) => i.itemId).sort()).toEqual([fx.item.calpol, fx.item.crocin].sort());

    // The next day: the same items, carried over once.
    const next = await cycleCountToday(db, A, yesterday);
    expect(next.day).toBe(istDayString(yesterday));
    expect(next.items.map((i) => i.countId).sort()).toEqual(first.items.map((i) => i.countId).sort());
    for (const i of next.items) expect(i.carried).toBe(true);

    // While crocin is uncounted, a prescription for it is sold and handed over like any other.
    await openSessionFor(db, { id: fx.pharmacist.id }, 0);
    const { issued } = await issueRx(db, fx, [line({ drug: "Crocin 500", medicineId: fx.med.crocin })], { at: MON });
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, MON2);
    if (found.kind !== "dispense") throw new Error("no dispense");
    const id = found.dispense.id;
    await claimDispense(db, A, { dispenseId: id, door: "rx_qr" }, MON2);
    await verifyDispense(db, A, fx.decls, id, { lines: [{ lineIdx: 0, qtyBase: 10 }] }, MON2);
    await pickDispense(db, A, fx.decls, id, {}, MON2);
    const p = await previewDispenseBill(db, A, id, MON2, { tender: "cash" });
    await billDispense(db, A, id, { tenders: [{ mode: "cash", amountPaise: p.byTender.cash.netPayablePaise }] }, MON2);
    const done = await handOverDispense(db, A, fx.decls, id, {}, MON3);
    expect(done.status).toBe("handed_over");

    // Today: not counted by the end of the day after, so missed — off the list, and on the tracker as missed.
    const now = await cycleCountToday(db, A, at(1));
    expect(now.day).toBe(today);
    for (const i of first.items) expect(now.items.map((x) => x.countId)).not.toContain(i.countId);
    const missed = await db.select({ status: stockCounts.status, reason: stockCounts.cancelReason }).from(stockCounts)
      .where(and(eq(stockCounts.counterUserId, fx.pharmacist.id), eq(stockCounts.kind, "cycle")));
    expect(missed.filter((m) => m.status === "cancelled")).toHaveLength(2);
    const month = istDayString(dayBefore).slice(0, 7);
    const tracker = await cycleCountTracker(db, A, { month }, at(2));
    const me = tracker.people.find((x) => x.userId === fx.pharmacist.id)!;
    expect(me).toMatchObject({ assigned: 2, counted: 0, missed: 2 });
    // And a sale of the missed item still goes through.
    const cr = (await balances(db, { resourceId: fx.storeId, itemId: fx.item.crocin }))[0]!;
    await sell(A, fx.storeId, cr.batchId, 5, at(3));
    expect(await onHand(fx.storeId, cr.batchId)).toBe(cr.qtyOnHand - 5);
  });

  it("spec #1066 D8: the tracker shows % of items counted this month and variance by person; an assistant sees only their own row", async () => {
    await stock(fx.item.crocin, "CR-1", 50);
    await stock(fx.item.calpol, "CP-1", 40);
    await stock(fx.item.azithro, "AZ-1", 30);
    const bru = await brufen();
    await stock(bru, "BR-1", 20);
    const day = await cycleCountToday(db, A, at(1));
    expect(day.items).toHaveLength(4);
    // Two of the four counted: crocin matches; calpol is 2 short, and the recount confirms it.
    expect((await count(A, itemOf(day, fx.item.crocin).countId, { "CR-1": 50 }, at(2))).outcome).toBe("match");
    const short = await count(A, itemOf(day, fx.item.calpol).countId, { "CP-1": 38 }, at(3));
    expect(short.outcome).toBe("recount");
    const recounter = await counterOf(short.recountId!);
    expect((await count(recounter.actor, short.recountId!, { "CP-1": 38 }, at(4))).outcome).toBe("adjustment");

    const chief = await mkUser(db, "ph.chief", ["pharmacy", "pharmacy_incharge"]);
    const month = today.slice(0, 7);
    const team = await cycleCountTracker(db, chief.actor, { month }, at(5));
    expect(team.month).toBe(month);
    expect(team.scope).toBe("team");
    const opd = team.stores.find((s) => s.storeCode === OPD_PHARMACY_STORE_CODE)!;
    expect(opd).toMatchObject({ itemsWithStock: 4, itemsCounted: 2, countedPct: 50, mismatches: 1 });
    // Calpol landed at ₹5 a tablet: two short is ₹10.
    expect(opd).toMatchObject({ confirmedNetPaise: -1000, confirmedAbsPaise: 1000 });
    const ph = team.people.find((x) => x.userId === fx.pharmacist.id)!;
    expect(ph).toMatchObject({ assigned: 4, counted: 2, missed: 0, miscounts: 0, mismatches: 1, varianceNetPaise: -1000, varianceAbsPaise: 1000 });
    expect(team.people.map((x) => x.userId)).toEqual(expect.arrayContaining([fx.pharmacist.id, recounter.id]));

    // The owner sees everybody; the assistant only their own row.
    const all = await cycleCountTracker(db, fx.base.owner, { month }, at(6));
    expect(all.scope).toBe("all");
    expect(all.people.map((x) => x.userId)).toEqual(expect.arrayContaining([fx.pharmacist.id]));
    const aide = await cycleCountTracker(db, fx.aide.actor, { month }, at(7));
    expect(aide.scope).toBe("own");
    expect(aide.people.map((x) => x.userId)).toEqual([fx.aide.id]);
    const own = await cycleCountTracker(db, A, { month }, at(8));
    expect(own.scope).toBe("own");
    expect(own.people.map((x) => x.userId)).toEqual([fx.pharmacist.id]);
  });
});
