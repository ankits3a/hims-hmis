import { and, eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { approveRequest, rejectRequest } from "../../kernel/approvals/decisions";
import { grantPermissionToRole, syncPermissions } from "../../kernel/auth/permissions";
import { SodViolationError, seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { events, items, stockBalances, stockBatches, stockLedger, supplierPaymentRunLines, supplierReturnLines, supplierReturns } from "../../kernel/db/schema";
import { ModuleRegistry } from "../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../kernel/modules/manifests";
import { registerMaterialsApprovalTypes } from "./approval-types";
import { EXPIRY_RETURN_WINDOW_DAYS } from "./config";
import { captureGrn, postGrn, runGateQc } from "./grn";
import { registerItem } from "./items";
import { postMovement, reserveStock } from "./ledger";
import {
  cancelPaymentRun, createPaymentRun, decidePaymentRun, draftPaymentRun, planPaymentRun, recordVendorPayment, submitPaymentRun,
} from "./payments";
import { closeRecall, getRecall, raiseRecall } from "./recalls";
import { createStore } from "./stores";
import { acceptSupplierBill, billDraftFromGrn, createSupplierBill, matchSupplierBill, payables, supplierLedger, vendorCredits } from "./supplier-bills";
import {
  approveSupplierReturn, cancelVendorCredit, createSupplierReturn, dispatchSupplierReturn, draftReturnFromRecall, draftSupplierReturns,
  expiryReport, getSupplierReturn, planSupplierReturns, recordVendorCredit, returnVerdict, returnableStock, returnableVendors, updateSupplierReturn,
} from "./supplier-returns";
import { ledgerItems, stockLedgerView } from "./stock-ledger-view";
import { activateVendor, addVendorDocument, registerVendor } from "./vendors";
import { getWriteOff, postWriteOff, raiseWriteOff } from "./write-offs";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * ═══ PHARMACY PARITY P4 — RETURNS TO THE SUPPLIER, THE DEBIT NOTE, THE CREDIT OFFSET, DESTRUCTION, RECALL ═══
 *
 * Every refusal guards a DEFAULT recorded in the plan doc (the owner has not ruled) or a rule of the
 * ledger: an expired batch goes back until 90 days after expiry and not a day later; a near-expiry one
 * any time; never more than on hand less reserved (and frozen unless recalled) less what other live
 * documents hold; the drafter never approves and the approver never dispatches; the debit note carries
 * its GST split; a credit short of it needs a reason and the head; an accepted credit is spent by the
 * next payment run and the ledger's balance is bills − payments − credits; a write-off destroys nothing
 * before the medical superintendent grants it; a recalled batch leaves only for its supplier or the
 * incinerator.
 *
 * Fixtures: a strip is 10 tablets; the GRN records ₹2.50 a tablet (₹25 a strip); batches expire
 * 2027-06-30, so 2027-04-01 … 2027-06-30 is near expiry and 2027-09-28 is the last returnable day.
 */
const T0 = new Date("2026-09-24T04:30:00.000Z"); // 10:00 IST, 24 Sep 2026
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);
/** Noon IST on an IST calendar date. */
const ist = (day: string): Date => new Date(`${day}T06:30:00.000Z`);
const EXPIRY = "2027-06-30";
const NEAR = ist("2027-05-15");
const EXPIRED = ist("2027-08-01");
const EDGE = ist("2027-09-28"); // expiry + 90
const PAST = ist("2027-09-29");

describe("returns to the supplier, credit notes, write-offs and recalls (parity P4)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let head: { id: string; actor: Actor };
  let pharmacist: { id: string; actor: Actor };
  let keeper: { id: string; actor: Actor };
  let owner: { id: string; actor: Actor };
  let ms: { id: string; actor: Actor };
  let incharge: { id: string; actor: Actor };
  let store: string;
  let main: string;
  let vendor: string;
  let outOfState: string;
  let opening: string;
  let taxed: string; // GST 12%

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  beforeEach(async () => {
    await truncateAll(db);
    const registry = new ModuleRegistry();
    for (const m of ALL_MANIFESTS) registry.install(m);
    await syncPermissions(db, registry);
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    for (const role of ["materials_head", "pharmacy", "storekeeper", "owner", "medical_superintendent", "pharmacy_incharge"]) await ensureRole(db, role);
    const grants: Record<string, string[]> = {
      materials_head: [
        "materials.po.raise", "materials.stock.read", "materials.grn.capture", "materials.grn.qc", "materials.items.manage", "materials.vendors.manage",
        "approvals.requests.decide", "approvals.requests.read", "materials.bills.manage", "materials.bills.accept_difference",
        "materials.payments.prepare", "materials.payments.record", "materials.returns.manage", "materials.returns.approve",
        "materials.writeoffs.manage", "materials.recall.manage",
      ],
      pharmacy: ["materials.stock.read", "materials.grn.qc", "materials.bills.manage", "materials.returns.manage"],
      storekeeper: ["materials.stock.read", "materials.grn.capture"],
      owner: ["approvals.requests.decide", "approvals.requests.read"],
      medical_superintendent: ["approvals.requests.decide", "approvals.requests.read"],
      pharmacy_incharge: ["materials.writeoffs.manage", "materials.recall.manage", "materials.stock.read"],
    };
    for (const [role, perms] of Object.entries(grants)) for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    head = await mkUser(db, "mat.head", ["materials_head"]);
    pharmacist = await mkUser(db, "pharm.one", ["pharmacy"]);
    keeper = await mkUser(db, "store.keeper", ["storekeeper"]);
    owner = await mkUser(db, "the.owner", ["owner"]);
    ms = await mkUser(db, "the.ms", ["medical_superintendent"]);
    incharge = await mkUser(db, "pharm.incharge", ["pharmacy_incharge"]);
    ({ resourceId: store } = await withTx(db, (tx) => createStore(tx, head.actor, { code: "PHARM-OPD", name: "OPD pharmacy" })));
    ({ resourceId: main } = await withTx(db, (tx) => createStore(tx, head.actor, { code: "MAIN", name: "Main store" })));
    vendor = await aVendor("ACME", "10AAACA1234A1Z5");
    outOfState = await aVendor("DELHI", "07AAACD1234A1Z5");
    opening = await aVendor("OPENING-STOCK", null, "OPENING STOCK");
    taxed = await anItem("CROC", 1200);
  });

  async function aVendor(code: string, gstin: string | null, tradeName?: string): Promise<string> {
    const { vendorId } = await withTx(db, (tx) => registerVendor(tx, head.actor, { code, legalName: `${code} Pharma Pvt Ltd`, gstin, ...(tradeName === undefined ? {} : { tradeName }) }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, head.actor, vendorId, T0));
    return vendorId;
  }

  async function anItem(code: string, gstRateBps: number): Promise<string> {
    const { itemId } = await withTx(db, (tx) => registerItem(tx, head.actor, {
      code, name: `Item ${code}`, class: "consumable", baseUom: "tablet", batchTracked: true, gstRateBps, hsnCode: "30049099",
      uoms: [{ uom: "strip", toBaseMultiplier: 10, isPurchaseUom: true }],
    }));
    return itemId;
  }

  /** A posted GRN of `strips` strips at ₹25 a strip into `into`; returns the GRN and the batch. */
  async function received(v: string, strips: number, opts: { batchNo?: string; into?: string; expiry?: string } = {}): Promise<{ grnId: string; batchId: string }> {
    const batchNo = opts.batchNo ?? `B-${String(Math.random()).slice(2, 7)}`;
    const { grnId } = await withTx(db, (tx) => captureGrn(tx, keeper.actor, {
      vendorId: v, source: "challan", storeResourceId: opts.into ?? store, challanNo: `CH-${String(Math.random()).slice(2, 8)}`, challanDate: "2026-09-24",
      invoiceNo: `INV-${String(Math.random()).slice(2, 6)}`,
      lines: [{ itemId: taxed, uom: "strip", qtyInUom: strips, batchNo, expiryDate: opts.expiry ?? EXPIRY, unitCostPaise: 250 }],
      now: at(10),
    }));
    await withTx(db, (tx) => runGateQc(tx, pharmacist.actor, grnId));
    await withTx(db, (tx) => postGrn(tx, pharmacist.actor, grnId, at(20)));
    const [batch] = await db.select().from(stockBatches).where(and(eq(stockBatches.itemId, taxed), eq(stockBatches.batchNo, batchNo)));
    return { grnId, batchId: batch!.id };
  }

  const onHand = async (resourceId: string, batchId: string): Promise<{ onHand: number; frozen: number }> => {
    const [b] = await db.select().from(stockBalances).where(and(eq(stockBalances.resourceId, resourceId), eq(stockBalances.batchId, batchId)));
    return { onHand: b?.qtyOnHand ?? 0, frozen: b?.qtyFrozen ?? 0 };
  };

  /** A draft return of `qty` of the batch at the OPD store, by the pharmacist. */
  const draft = (batchId: string, qty: number, reason: "expired" | "near_expiry" | "damaged" | "recalled", now: Date, v = vendor, opts: { hospitalStateCode?: string } = {}) =>
    createSupplierReturn(db, pharmacist.actor, { vendorId: v, lines: [{ batchId, storeResourceId: store, qtyBase: qty, reason }] }, { now, ...opts });

  // ─────────────────────────────── the window, pure ───────────────────────────────

  it("the return window: near expiry any time; expired until expiry + 90 days, inclusive; recalled whatever the date", () => {
    const v = (today: string, recalled = false, windowDays = EXPIRY_RETURN_WINDOW_DAYS) => returnVerdict({ expiryDate: EXPIRY, windowDays, recalled, today });
    expect(v("2027-03-31")).toMatchObject({ reason: null, returnable: false }); // 91 days out: sold, not returned
    expect(v("2027-04-01")).toMatchObject({ reason: "near_expiry", returnable: true });
    expect(v("2027-06-30")).toMatchObject({ reason: "near_expiry", returnable: true }); // the expiry date is the last day of use
    expect(v("2027-07-01")).toMatchObject({ reason: "expired", returnable: true, until: "2027-09-28" });
    expect(v("2027-09-28")).toMatchObject({ reason: "expired", returnable: true, pastWindow: false });
    expect(v("2027-09-29")).toMatchObject({ reason: "expired", returnable: false, pastWindow: true });
    expect(v("2029-01-01", true)).toMatchObject({ reason: "recalled", returnable: true });
    // A vendor's own window overrides the default.
    expect(v("2027-07-30", false, 30)).toMatchObject({ returnable: true, until: "2027-07-30" });
    expect(v("2027-07-31", false, 30)).toMatchObject({ returnable: false, pastWindow: true });
  });

  // ─────────────────────────────── the expiry report ───────────────────────────────

  it("the expiry report: presets, the supplier-wise sums, OPENING STOCK as such, the return window and the 'return raised' flag", async () => {
    const { batchId } = await received(vendor, 10);
    await received(opening, 5, { batchNo: "OPEN-1" });
    await received(vendor, 3, { batchNo: "LATER-1", expiry: "2028-12-31" });
    const r90 = await expiryReport(db, pharmacist.actor, { preset: "90" }, NEAR);
    expect(r90.rows.map((r) => [r.batchNo === "OPEN-1" ? "OPEN-1" : "ACME", r.qtyBase, r.packs, r.loose, r.costValuePaise, r.supplierKind]).sort()).toEqual([
      ["ACME", 100, 10, 0, 25_000, "supplier"], ["OPEN-1", 50, 5, 0, 12_500, "opening"],
    ]);
    expect(r90.rows).toHaveLength(2); // the 2028 batch is outside 90 days
    const acme = r90.rows.find((r) => r.batchId === batchId)!;
    expect([acme.returnable, acme.returnableUntil, acme.daysToExpiry, acme.returnRaised]).toEqual([true, "2027-09-28", 46, null]);
    const own = r90.rows.find((r) => r.batchNo === "OPEN-1")!;
    expect([own.returnable, own.returnableUntil, own.supplierName]).toEqual([false, null, "OPENING STOCK"]);
    // Supplier-wise: the supplier first, the hospital's own stock after it.
    expect(r90.suppliers.map((s) => [s.supplierKind, s.rows, s.costValuePaise, s.returnableValuePaise])).toEqual([
      ["supplier", 1, 25_000, 25_000], ["opening", 1, 12_500, 0],
    ]);
    expect((await expiryReport(db, pharmacist.actor, { preset: "expired" }, NEAR)).rows).toHaveLength(0);
    expect((await expiryReport(db, pharmacist.actor, { preset: "expired" }, EXPIRED)).rows).toHaveLength(2);
    expect((await expiryReport(db, pharmacist.actor, { preset: "custom", from: "2028-01-01", to: "2028-12-31" }, NEAR)).rows.map((r) => r.batchNo)).toEqual(["LATER-1"]);
    await expect(expiryReport(db, pharmacist.actor, { preset: "custom", from: "2028-12-31", to: "2028-01-01" }, NEAR)).rejects.toMatchObject({ code: "return_invalid" });
    // The flag Healthray calls "Credit Note Created".
    const ret = await draft(batchId, 40, "near_expiry", NEAR);
    const after = (await expiryReport(db, pharmacist.actor, { preset: "90" }, NEAR)).rows.find((r) => r.batchId === batchId)!;
    expect(after.returnRaised).toEqual({ returnId: ret.id, returnNo: ret.returnNo, status: "draft" });
  });

  // ─────────────────────────────── the agent's drafts ───────────────────────────────

  it("the agent drafts one return per vendor — expired within the window and near expiry — and lists the rest to destroy", async () => {
    await received(vendor, 10, { batchNo: "ACME-EXP" });
    await received(outOfState, 4, { batchNo: "DEL-EXP" });
    await received(opening, 5, { batchNo: "OPEN-1" });
    const plan = await planSupplierReturns(db, EXPIRED);
    expect(plan.groups.map((g) => [g.vendorCode, g.lines.map((l) => [l.batchNo, l.reason, l.qtyBase, l.ratePaise, l.gstRateBps, l.returnableUntil])])).toEqual([
      ["ACME", [["ACME-EXP", "expired", 100, 250, 1200, "2027-09-28"]]],
      ["DELHI", [["DEL-EXP", "expired", 40, 250, 1200, "2027-09-28"]]],
    ]);
    expect(plan.toDestroy.map((d) => [d.batchNo, d.why])).toEqual([["OPEN-1", "no_supplier"]]);
    // Past the window, the vendor's stock moves to the destroy list too.
    expect((await planSupplierReturns(db, PAST)).toDestroy.map((d) => d.why).sort()).toEqual(["no_supplier", "past_window", "past_window"]);
    const { drafts: made, extended } = await draftSupplierReturns(db, pharmacist.actor, EXPIRED, { hospitalStateCode: "10" });
    expect(extended).toEqual([]);
    expect(made.map((r) => [r.vendorCode, r.status, r.source, r.interState, r.returnNo.slice(0, 3)])).toEqual([
      ["ACME", "draft", "agent", false, "MRT"], ["DELHI", "draft", "agent", true, "MRT"],
    ]);
    // ₹2.50 × 100 = ₹250.00 taxable; 12% = ₹30.00 → CGST ₹15 + SGST ₹15 (intra-state); the Delhi vendor's ₹12 is IGST.
    expect([made[0]!.taxablePaise, made[0]!.cgstPaise, made[0]!.sgstPaise, made[0]!.igstPaise, made[0]!.totalPaise]).toEqual([25_000, 1_500, 1_500, 0, 28_000]);
    expect([made[1]!.taxablePaise, made[1]!.cgstPaise, made[1]!.sgstPaise, made[1]!.igstPaise, made[1]!.totalPaise]).toEqual([10_000, 0, 0, 1_200, 11_200]);
    // Nothing is drafted twice: the plan now holds nothing.
    const again = await planSupplierReturns(db, EXPIRED);
    expect([again.groups.length, again.alreadyHeld]).toEqual([0, 2]);
    await expect(draftSupplierReturns(db, pharmacist.actor, EXPIRED)).rejects.toMatchObject({ code: "return_invalid" });
    expect((await db.select().from(events).where(eq(events.name, "supplier_return.drafted"))).length).toBe(2);
  });

  // #1074 — "Make the drafts" goes the weekly expiry run's way: one open agent draft per vendor, NDPS left out.
  const vendorReturns = async (v: string) => db.select().from(supplierReturns).where(eq(supplierReturns.vendorId, v));
  const qtysOn = async (returnId: string): Promise<number[]> =>
    (await db.select({ qty: supplierReturnLines.qtyBase }).from(supplierReturnLines).where(eq(supplierReturnLines.returnId, returnId))).map((l) => l.qty).sort((a, b) => a - b);

  it("#1074: a second press adds new stock to the vendor's open agent draft, never a second draft; with nothing new it changes nothing", async () => {
    await received(vendor, 10, { batchNo: "ACME-1" });
    await draftSupplierReturns(db, pharmacist.actor, EXPIRED, { hospitalStateCode: "10" });
    // Stock of the same vendor that is due arrives after the first press.
    await received(vendor, 4, { batchNo: "ACME-2" });
    await draftSupplierReturns(db, pharmacist.actor, EXPIRED, { hospitalStateCode: "10" });
    const mine = await vendorReturns(vendor);
    expect(mine.map((r) => [r.status, r.source])).toEqual([["draft", "agent"]]);
    expect(await qtysOn(mine[0]!.id)).toEqual([40, 100]);
    expect([mine[0]!.taxablePaise, mine[0]!.cgstPaise, mine[0]!.sgstPaise]).toEqual([35_000, 2_100, 2_100]);
    // A third press with nothing new: refused, nothing written.
    await expect(draftSupplierReturns(db, pharmacist.actor, EXPIRED)).rejects.toMatchObject({ code: "return_invalid" });
    expect((await vendorReturns(vendor)).map((r) => r.id)).toEqual([mine[0]!.id]);
    expect(await qtysOn(mine[0]!.id)).toEqual([40, 100]);
  });

  it("#1074: a batch on the open agent draft stays as the draft says — the plan does not offer the rest again, and a press adds nothing", async () => {
    const { batchId } = await received(vendor, 10, { batchNo: "ACME-1" });
    await draftSupplierReturns(db, pharmacist.actor, EXPIRED, { hospitalStateCode: "10" });
    const [open] = await vendorReturns(vendor);
    // A person keeps 60 tablets back to sell before they expire.
    await updateSupplierReturn(db, pharmacist.actor, open!.id, { lines: [{ batchId, storeResourceId: store, qtyBase: 40, reason: "expired" }] }, EXPIRED);
    const plan = await planSupplierReturns(db, EXPIRED);
    expect([plan.groups.length, plan.alreadyHeld]).toEqual([0, 1]);
    await expect(draftSupplierReturns(db, pharmacist.actor, EXPIRED)).rejects.toMatchObject({ code: "return_invalid" });
    expect((await vendorReturns(vendor)).map((r) => r.id)).toEqual([open!.id]);
    expect(await qtysOn(open!.id)).toEqual([40]);
  });

  it("#1074: an NDPS batch is never drafted — the cabinet's, or a narcotic-class item's wherever it sits", async () => {
    const { resourceId: cabinet } = await withTx(db, (tx) => createStore(tx, head.actor, { code: "PHARM-NDPS", name: "Narcotics cabinet", attributes: { controlled: true } }));
    const { itemId: morphine } = await withTx(db, (tx) => registerItem(tx, head.actor, {
      code: "MORPH10", name: "Morphine 10 mg tablet", class: "consumable", baseUom: "tablet", batchTracked: true, gstRateBps: 1200, hsnCode: "30049099",
      storageClass: "narcotic", uoms: [{ uom: "strip", toBaseMultiplier: 10, isPurchaseUom: true }],
    }));
    /** 30 tablets of a batch from ACME, expiring with the others, on `into`'s shelf. */
    const shelved = async (into: string, itemId: string, batchNo: string, custody?: { witnessId: string }): Promise<string> => {
      const batchId = newId();
      await db.insert(stockBatches).values({
        id: batchId, itemId, batchNo, expiryDate: EXPIRY, mrpPaise: 3_500, mrpUom: "strip", landedCostPaise: 250, ownership: "owned", vendorId: vendor, createdBy: head.id,
      });
      await withTx(db, (tx) => postMovement(tx, head.actor, {
        resourceId: into, batchId, qtyDelta: 30, reason: "grn", refType: "test", refId: batchId, occurredAt: at(30), ...(custody === undefined ? {} : { custody }),
      }));
      return batchId;
    };
    const locked = await shelved(cabinet, morphine, "MO-1", { witnessId: pharmacist.id });
    // An item classified narcotic after its stock reached the OPD shelf.
    const tramadol = await anItem("TRAMA", 1200);
    const slipped = await shelved(store, tramadol, "TR-1");
    await db.update(items).set({ storageClass: "narcotic" }).where(eq(items.id, tramadol));
    const { batchId: ordinary } = await received(vendor, 10, { batchNo: "ACME-EXP" });

    expect((await planSupplierReturns(db, EXPIRED)).groups.flatMap((g) => g.lines.map((l) => l.batchId))).toEqual([ordinary]);
    await draftSupplierReturns(db, pharmacist.actor, EXPIRED, { hospitalStateCode: "10" });
    const drafted = (await db.select({ batchId: supplierReturnLines.batchId }).from(supplierReturnLines)).map((l) => l.batchId);
    expect(drafted).toEqual([ordinary]);
    expect(drafted.filter((b) => b === locked || b === slipped)).toEqual([]);
  });

  // ─────────────────────────────── the edges ───────────────────────────────

  it("an expired batch goes back on the window's last day and is refused the day after; near expiry is refused before 90 days", async () => {
    const { batchId } = await received(vendor, 10);
    const edge = await draft(batchId, 10, "expired", EDGE);
    expect(edge.status).toBe("draft");
    await expect(draft(batchId, 10, "expired", PAST)).rejects.toMatchObject({ code: "return_window_passed", detail: { returnableUntil: "2027-09-28" } });
    await expect(draft(batchId, 10, "expired", NEAR)).rejects.toMatchObject({ code: "return_invalid" }); // not expired yet
    await expect(draft(batchId, 10, "near_expiry", ist("2027-03-31"))).rejects.toMatchObject({ code: "return_invalid" });
    // Approving a day late re-asks the window.
    await expect(approveSupplierReturn(db, head.actor, edge.id, PAST)).rejects.toMatchObject({ code: "return_window_passed" });
    // The hospital's own opening stock has nobody to go back to.
    const own = await received(opening, 1, { batchNo: "OPEN-2" });
    await expect(draft(own.batchId, 5, "expired", EXPIRED, opening)).rejects.toMatchObject({ code: "not_returnable" });
    // Another vendor's batch is refused on this vendor's return.
    await expect(draft(batchId, 5, "expired", EXPIRED, outOfState)).rejects.toMatchObject({ code: "return_invalid" });
  });

  it("never more than on hand, less what is reserved, less what another live return holds", async () => {
    const { batchId } = await received(vendor, 10);
    await expect(draft(batchId, 101, "expired", EXPIRED)).rejects.toMatchObject({ code: "insufficient_stock", detail: { available: 100 } });
    await withTx(db, (tx) => reserveStock(tx, pharmacist.actor, { resourceId: store, batchId, qty: 30, refType: "test_pick", refId: "pick-1" }));
    await expect(draft(batchId, 71, "expired", EXPIRED)).rejects.toMatchObject({ code: "insufficient_stock", detail: { reserved: 30, available: 70 } });
    await draft(batchId, 50, "expired", EXPIRED);
    await expect(draft(batchId, 21, "expired", EXPIRED)).rejects.toMatchObject({ code: "insufficient_stock", detail: { onOtherDocuments: 50, available: 20 } });
    expect((await draft(batchId, 20, "damaged", EXPIRED)).lines[0]!.qtyBase).toBe(20);
  });

  // ─────────────────────────────── approve, dispatch, the debit note ───────────────────────────────

  it("the drafter never approves, the approver never dispatches; dispatch moves the stock out and issues the debit note", async () => {
    const { batchId } = await received(vendor, 10);
    const r = await draft(batchId, 40, "expired", EXPIRED);
    await expect(approveSupplierReturn(db, pharmacist.actor, r.id, EXPIRED)).rejects.toMatchObject({ code: "permission_denied" });
    const byHead = await createSupplierReturn(db, head.actor, { vendorId: vendor, lines: [{ batchId, storeResourceId: store, qtyBase: 10, reason: "expired" }] }, { now: EXPIRED });
    await expect(approveSupplierReturn(db, head.actor, byHead.id, EXPIRED)).rejects.toBeInstanceOf(SodViolationError);
    const approved = await approveSupplierReturn(db, head.actor, r.id, EXPIRED);
    expect([approved.status, approved.approvedBy]).toEqual(["approved", head.id]);
    await expect(dispatchSupplierReturn(db, head.actor, r.id, EXPIRED)).rejects.toBeInstanceOf(SodViolationError);
    const blocked = await db.select().from(events).where(eq(events.name, "sod.violation_blocked"));
    expect(blocked.map((e) => (e.payload as { pairKey: string }).pairKey).sort()).toEqual(["requester_approver", "return_approver_dispatcher"]);
    expect((await onHand(store, batchId)).onHand).toBe(100); // nothing moved on a refusal
    const sent = await dispatchSupplierReturn(db, pharmacist.actor, r.id, EXPIRED);
    expect([sent.status, sent.debitNoteNo?.slice(0, 9), sent.debitNoteDate, sent.vendorGstin]).toEqual(["dispatched", "MDN270801", "2027-08-01", "10AAACA1234A1Z5"]);
    // 40 × ₹2.50 = ₹100.00; 12% = ₹12.00, CGST ₹6 + SGST ₹6: the input-GST reversal.
    expect([sent.taxablePaise, sent.cgstPaise, sent.sgstPaise, sent.igstPaise, sent.totalPaise]).toEqual([10_000, 600, 600, 0, 11_200]);
    expect(sent.lines.map((l) => [l.qtyBase, l.ratePaise, l.gstRateBps, l.hsnCode, l.ledgerEntryId !== null])).toEqual([[40, 250, 1200, "30049099", true]]);
    expect((await onHand(store, batchId)).onHand).toBe(60);
    const rows = await db.select().from(stockLedger).where(and(eq(stockLedger.refType, "supplier_return"), eq(stockLedger.batchId, batchId)));
    expect(rows.map((x) => [x.reason, x.qtyDelta])).toEqual([["return", -40]]);
    await expect(dispatchSupplierReturn(db, pharmacist.actor, r.id, EXPIRED)).rejects.toMatchObject({ code: "return_wrong_status" });
  });

  // ─────────────────────────────── the vendor's credit ───────────────────────────────

  async function dispatched(qty: number, now = EXPIRED): Promise<{ returnId: string; batchId: string; total: number }> {
    const { batchId } = await received(vendor, 10);
    const r = await draft(batchId, qty, "expired", now);
    await approveSupplierReturn(db, head.actor, r.id, now);
    const sent = await dispatchSupplierReturn(db, pharmacist.actor, r.id, now);
    return { returnId: r.id, batchId, total: sent.totalPaise };
  }

  it("a credit may not pass the debit note; a short one needs its reason and the head", async () => {
    const { returnId, total } = await dispatched(40);
    const base = { vendorCreditNoteNo: "CN/27/118", creditNoteDate: "2027-08-01" };
    await expect(recordVendorCredit(db, pharmacist.actor, returnId, { ...base, amountPaise: total + 1 }, EXPIRED)).rejects.toMatchObject({ code: "credit_invalid" });
    await expect(recordVendorCredit(db, pharmacist.actor, returnId, { ...base, amountPaise: total - 1_000 }, EXPIRED)).rejects.toMatchObject({ code: "credit_invalid" });
    await expect(recordVendorCredit(db, pharmacist.actor, returnId, { ...base, amountPaise: total - 1_000, differenceReason: "10% handling" }, EXPIRED))
      .rejects.toMatchObject({ code: "permission_denied" });
    await expect(recordVendorCredit(db, pharmacist.actor, returnId, { ...base, creditNoteDate: "2027-08-02", amountPaise: total }, EXPIRED)).rejects.toMatchObject({ code: "credit_invalid" });
    const short = await recordVendorCredit(db, head.actor, returnId, { ...base, amountPaise: total - 1_000, differenceReason: "10% handling" }, EXPIRED);
    expect([short.status, short.creditedPaise, short.credit?.differencePaise, short.credit?.differenceReason, short.credit?.creditNo.slice(0, 3)])
      .toEqual(["credited", total - 1_000, 1_000, "10% handling", "MCN"]);
    // The full credit, by the pharmacist, needs no reason.
    const full = await dispatched(20);
    expect((await recordVendorCredit(db, pharmacist.actor, full.returnId, { ...base, vendorCreditNoteNo: "CN/27/119", amountPaise: full.total }, EXPIRED)).credit?.differencePaise).toBe(0);
    expect((await vendorCredits(db, [vendor])).get(vendor)).toEqual({ acceptedPaise: total - 1_000 + full.total, appliedPaise: 0, reservedPaise: 0, availablePaise: total - 1_000 + full.total });
  });

  it("the accepted credit offsets the next payment run (Payable = Total − Credit), and the ledger's balance is bills − payments − credits", async () => {
    // A payable of ₹280: the GRN billed at ₹25 a strip + 12%, due 30 days after 24 Sep 2026.
    const { grnId, batchId } = await received(vendor, 10);
    const d = await billDraftFromGrn(db, pharmacist.actor, grnId);
    const bill = await createSupplierBill(db, pharmacist.actor, {
      vendorId: vendor, vendorBillNo: "INV-900", billDate: "2026-09-24", interState: d.interState,
      lines: d.lines.map((l) => ({ grnId: l.grnId, itemId: l.itemId, uom: l.uom, qtyPacks: l.qtyPacks, ratePaise: l.ratePaise, gstRateBps: l.gstRateBps })),
    }, { source: "agent", now: at(60) });
    await matchSupplierBill(db, pharmacist.actor, bill.id, at(61));
    await acceptSupplierBill(db, pharmacist.actor, bill.id, at(62));
    // 40 tablets of that batch go back; the vendor credits ₹112 in full.
    const r = await draft(batchId, 40, "expired", EXPIRED);
    await approveSupplierReturn(db, head.actor, r.id, EXPIRED);
    const sent = await dispatchSupplierReturn(db, pharmacist.actor, r.id, EXPIRED);
    await recordVendorCredit(db, pharmacist.actor, r.id, { vendorCreditNoteNo: "CN-1", creditNoteDate: "2027-08-01", amountPaise: sent.totalPaise }, EXPIRED);
    const credit = sent.totalPaise; // 11,200

    // Before any payment: the ledger nets the credit; the Supplier Summary says the same.
    const before = await supplierLedger(db, head.actor, vendor);
    expect(before.entries.map((e) => [e.kind, e.creditPaise, e.debitPaise, e.memoPaise])).toEqual([
      ["bill", 28_000, 0, 0], ["debit_note", 0, 0, credit], ["credit_note", 0, credit, 0],
    ]);
    expect(before.closingPaise).toBe(28_000 - credit);
    const sum0 = (await payables(db, head.actor, EXPIRED)).suppliers.find((s) => s.vendorId === vendor)!;
    expect([sum0.remainingPaise, sum0.creditPaise, sum0.netPaise]).toEqual([28_000, credit, before.closingPaise]);

    // The agent's run sets the credit against the bill: pay ₹168, credit ₹112.
    const plan = await planPaymentRun(db, EXPIRED);
    expect(plan.groups.map((g) => [g.vendorCode, g.totalPaise, g.creditPaise, g.bills.map((b) => [b.owedPaise, b.creditPaise, b.payablePaise])])).toEqual([
      ["ACME", 28_000 - credit, credit, [[28_000, credit, 28_000 - credit]]],
    ]);
    const run = await draftPaymentRun(db, head.actor, EXPIRED);
    expect(run.vendors.map((v) => [v.payPaise, v.creditPaise, v.lines.map((l) => [l.payPaise, l.creditPaise, l.remainingPaise])])).toEqual([
      [28_000 - credit, credit, [[28_000 - credit, credit, 0]]],
    ]);
    expect(run.totalPaise).toBe(28_000 - credit); // the money that leaves
    expect((await vendorCredits(db, [vendor])).get(vendor)).toMatchObject({ reservedPaise: credit, availablePaise: 0 });
    // A second run cannot spend the same credit.
    await expect(createPaymentRun(db, head.actor, { lines: [{ billId: bill.id, payPaise: 1, creditPaise: 1 }] }, { now: EXPIRED })).rejects.toMatchObject({ code: "run_invalid" });
    // …and the credit note cannot be cancelled while a run holds it.
    await expect(cancelVendorCredit(db, pharmacist.actor, r.id, "typed wrong", EXPIRED)).rejects.toMatchObject({ code: "credit_spent" });

    await submitPaymentRun(db, head.actor, run.id, EXPIRED);
    await decidePaymentRun(db, owner.actor, run.id, "approve", "pay", EXPIRED);
    const paid = await recordVendorPayment(db, head.actor, run.id, vendor, { mode: "neft", reference: "UTR1000000000001", paidOn: "2027-08-01" }, EXPIRED);
    expect(paid.status).toBe("completed");
    const line = (await db.select().from(supplierPaymentRunLines).where(eq(supplierPaymentRunLines.runId, run.id)))[0]!;
    expect([line.payPaise, line.creditPaise, line.paymentId !== null]).toEqual([28_000 - credit, credit, true]);

    const after = await supplierLedger(db, head.actor, vendor);
    expect([after.billedPaise, after.paidPaise, after.creditedPaise, after.closingPaise]).toEqual([28_000, 28_000 - credit, credit, 0]);
    expect(after.closingPaise).toBe(after.billedPaise - after.paidPaise - after.creditedPaise);
    const book = await payables(db, head.actor, EXPIRED);
    expect(book.bills.filter((b) => b.vendorId === vendor)).toEqual([]); // paid in full: pay + credit
    const sum1 = book.suppliers.find((s) => s.vendorId === vendor)!;
    expect([sum1.remainingPaise, sum1.creditPaise, sum1.netPaise]).toEqual([0, 0, 0]);
    expect((await vendorCredits(db, [vendor])).get(vendor)).toMatchObject({ appliedPaise: credit, availablePaise: 0 });
  });

  it("a vendor whose credit covers all it is owed is left off the run; a cancelled run releases the credit", async () => {
    // A ₹280 bill and a ₹280 credit: nothing to pay.
    const { grnId } = await received(vendor, 1);
    const d = await billDraftFromGrn(db, pharmacist.actor, grnId);
    const bill = await createSupplierBill(db, pharmacist.actor, {
      vendorId: vendor, vendorBillNo: "INV-901", billDate: "2026-09-24", interState: false,
      lines: d.lines.map((l) => ({ grnId: l.grnId, itemId: l.itemId, uom: l.uom, qtyPacks: l.qtyPacks, ratePaise: l.ratePaise, gstRateBps: l.gstRateBps })),
    }, { now: at(60) });
    await matchSupplierBill(db, pharmacist.actor, bill.id, at(61));
    await acceptSupplierBill(db, pharmacist.actor, bill.id, at(62));
    const more = await received(vendor, 10);
    const r = await draft(more.batchId, 100, "expired", EXPIRED);
    await approveSupplierReturn(db, head.actor, r.id, EXPIRED);
    const sent = await dispatchSupplierReturn(db, pharmacist.actor, r.id, EXPIRED);
    await recordVendorCredit(db, pharmacist.actor, r.id, { vendorCreditNoteNo: "CN-2", creditNoteDate: "2027-08-01", amountPaise: sent.totalPaise }, EXPIRED);
    const plan = await planPaymentRun(db, EXPIRED);
    expect(plan.groups).toEqual([]);
    expect(plan.coveredByCredit.map((g) => [g.vendorCode, g.totalPaise, g.creditPaise])).toEqual([["ACME", 0, 2_800]]);
    await expect(createPaymentRun(db, head.actor, { lines: [{ billId: bill.id, payPaise: 0, creditPaise: 2_800 }] }, { now: EXPIRED })).rejects.toMatchObject({ code: "run_invalid" });
    // Part of the credit on a paid run: reserved, then released by the cancel.
    const run = await createPaymentRun(db, head.actor, { lines: [{ billId: bill.id, payPaise: 1_000, creditPaise: 1_800 }] }, { now: EXPIRED });
    expect((await vendorCredits(db, [vendor])).get(vendor)?.availablePaise).toBe(sent.totalPaise - 1_800);
    await cancelPaymentRun(db, head.actor, run.id, "wrong split", EXPIRED);
    expect((await vendorCredits(db, [vendor])).get(vendor)?.availablePaise).toBe(sent.totalPaise);
    // Now nothing holds it: the credit note can be cancelled, and the return is back to dispatched.
    const back = await cancelVendorCredit(db, pharmacist.actor, r.id, "typed the wrong amount", EXPIRED);
    expect([back.status, back.creditedPaise, back.credit]).toEqual(["dispatched", 0, null]);
  });

  // ─────────────────────────────── destruction ───────────────────────────────

  it("a write-off destroys nothing before the medical superintendent grants it, and posts an adjust out with its BMW manifest", async () => {
    const { batchId } = await received(vendor, 10);
    await expect(raiseWriteOff(db, incharge.actor, { storeResourceId: store, reason: "expiry", lines: [{ batchId, qtyBase: 10 }] }, NEAR))
      .rejects.toMatchObject({ code: "writeoff_invalid" }); // not expired yet
    await expect(raiseWriteOff(db, pharmacist.actor, { storeResourceId: store, reason: "expiry", lines: [{ batchId, qtyBase: 10 }] }, PAST))
      .rejects.toMatchObject({ code: "permission_denied" });
    await expect(raiseWriteOff(db, incharge.actor, { storeResourceId: store, reason: "expiry", lines: [{ batchId, qtyBase: 101 }] }, PAST))
      .rejects.toMatchObject({ code: "insufficient_stock" });
    const w = await raiseWriteOff(db, incharge.actor, { storeResourceId: store, reason: "expiry", lines: [{ batchId, qtyBase: 60 }] }, PAST);
    expect([w.status, w.writeOffNo.slice(0, 3), w.totalValuePaise, w.approvalStatus, w.approval?.approverRole]).toEqual(["requested", "MWO", 15_000, "pending", "medical_superintendent"]);
    // A write-off holds its stock against a return, as a return holds it against a write-off.
    await expect(draft(batchId, 41, "damaged", PAST)).rejects.toMatchObject({ code: "insufficient_stock", detail: { onOtherDocuments: 60 } });
    await expect(postWriteOff(db, incharge.actor, w.id, { disposalAgency: "BioCare CBWTF", manifestNo: "M-77", disposalDate: "2027-09-29" }, PAST))
      .rejects.toMatchObject({ code: "writeoff_unapproved" });
    expect((await onHand(store, batchId)).onHand).toBe(100);
    await approveRequest(db, ms.actor, { approvalId: w.approvalId, note: "condemned" });
    await expect(postWriteOff(db, incharge.actor, w.id, {}, PAST)).rejects.toMatchObject({ code: "disposal_required" });
    const posted = await postWriteOff(db, incharge.actor, w.id, { disposalAgency: "BioCare CBWTF", manifestNo: "M-77", disposalDate: "2027-09-29" }, PAST);
    expect([posted.status, posted.disposalAgency, posted.manifestNo, posted.disposalDate, posted.lines[0]!.ledgerEntryId !== null]).toEqual(["posted", "BioCare CBWTF", "M-77", "2027-09-29", true]);
    expect((await onHand(store, batchId)).onHand).toBe(40);
    const rows = await db.select().from(stockLedger).where(eq(stockLedger.refType, "stock_write_off"));
    expect(rows.map((x) => [x.reason, x.qtyDelta])).toEqual([["adjust", -60]]);
    // A refused one moves nothing and says so.
    const w2 = await raiseWriteOff(db, incharge.actor, { storeResourceId: store, reason: "expiry", lines: [{ batchId, qtyBase: 40 }] }, PAST);
    await rejectRequest(db, ms.actor, { approvalId: w2.approvalId, note: "return it instead" });
    expect((await getWriteOff(db, incharge.actor, w2.id, PAST)).status).toBe("refused");
    expect((await onHand(store, batchId)).onHand).toBe(40);
    expect((await db.select().from(events).where(eq(events.name, "stock_write_off.refused"))).length).toBe(1);
  });

  // ─────────────────────────────── recall ───────────────────────────────

  it("a recall freezes the batch everywhere; one tap drafts its return; only the return (or destruction) takes the frozen stock out", async () => {
    const { batchId } = await received(vendor, 10, { batchNo: "RC-1" });
    await received(vendor, 5, { batchNo: "RC-1", into: main });
    // Five tablets were dispensed to a patient before the alert.
    await withTx(db, (tx) => postMovement(tx, pharmacist.actor, {
      resourceId: store, batchId, qtyDelta: -5, reason: "consume", patientId: "patient-1", encounterId: "V2610010001", occurredAt: at(100),
    }));
    const { recall, locations } = await raiseRecall(db, incharge.actor, { batchId, source: "cdsco", reference: "CDSCO/NSQ/2027/08", reason: "not of standard quality" }, EXPIRED);
    expect([recall.recallNo.slice(0, 3), recall.source, recall.status, recall.onHand]).toEqual(["MRC", "cdsco", "open", 145]);
    expect(locations.map((l) => l.qtyFrozen).sort((a, b) => a - b)).toEqual([50, 95]);
    expect(recall.dispensed.map((d) => [d.patientId, d.encounterId, d.qtyBase])).toEqual([["patient-1", "V2610010001", 5]]);
    await expect(raiseRecall(db, incharge.actor, { batchId, reason: "again" }, EXPIRED)).rejects.toMatchObject({ code: "recall_open" });
    // The guard is not weakened: an issue, or a flagged exit that is not a return or destruction, still refuses.
    await expect(withTx(db, (tx) => postMovement(tx, pharmacist.actor, { resourceId: store, batchId, qtyDelta: -1, reason: "consume", occurredAt: EXPIRED, recallExit: true })))
      .rejects.toMatchObject({ code: "batch_frozen" });
    const r = await draftReturnFromRecall(db, pharmacist.actor, recall.id, EXPIRED);
    expect([r.source, r.recallId, r.recallNo, r.lines.map((l) => [l.storeCode, l.reason, l.qtyBase]).sort()]).toEqual([
      "recall", recall.id, recall.recallNo, [["MAIN", "recalled", 50], ["PHARM-OPD", "recalled", 95]],
    ]);
    await expect(closeRecall(db, incharge.actor, recall.id, "done", EXPIRED)).rejects.toMatchObject({ code: "recall_stock_remaining" });
    await approveSupplierReturn(db, head.actor, r.id, EXPIRED);
    await dispatchSupplierReturn(db, pharmacist.actor, r.id, EXPIRED);
    expect(await onHand(store, batchId)).toEqual({ onHand: 0, frozen: 0 });
    expect(await onHand(main, batchId)).toEqual({ onHand: 0, frozen: 0 });
    const closed = await closeRecall(db, incharge.actor, recall.id, "all 145 back to ACME", EXPIRED);
    expect([closed.status, closed.returns.map((x) => [x.returnNo, x.status, x.qtyBase])]).toEqual(["closed", [[r.returnNo, "dispatched", 145]]]);
    expect((await getRecall(db, pharmacist.actor, recall.id)).closeNote).toBe("all 145 back to ACME");
  });

  // ─────────────────────────────── A5 — the manual return from the office screen ───────────────────────────────

  it("A5: a manual return — damaged, with the line's note — its draft lines edited until approval, the stock it may carry", async () => {
    const { batchId: b1 } = await received(vendor, 10, { batchNo: "DMG-1" });
    const { batchId: b2 } = await received(vendor, 4, { batchNo: "WRONG-1" });
    const { batchId: b3 } = await received(vendor, 2, { batchNo: "ODD-1" });
    await received(opening, 5, { batchNo: "OPEN-1" });
    // Who stock can go back to: the supplier, never the hospital's own opening stock.
    expect((await returnableVendors(db, pharmacist.actor)).map((v) => [v.vendorCode, v.batches])).toEqual([["ACME", 3]]);
    const held = await returnableStock(db, pharmacist.actor, { vendorId: vendor, search: "dmg" }, at(60));
    expect(held.map((b) => [b.batchNo, b.storeCode, b.available, b.reasons])).toEqual([["DMG-1", "PHARM-OPD", 100, ["damaged"]]]);
    // Near expiry, the batch also fits "near expiry"; expired within the window, "expired".
    expect((await returnableStock(db, pharmacist.actor, { vendorId: vendor, search: "dmg" }, NEAR))[0]!.reasons).toEqual(["near_expiry", "damaged"]);
    expect((await returnableStock(db, pharmacist.actor, { vendorId: vendor, search: "dmg" }, EXPIRED))[0]!.reasons).toEqual(["expired", "damaged"]);
    // Past the window it is destroyed, not sent back under another name.
    expect((await returnableStock(db, pharmacist.actor, { vendorId: vendor, search: "dmg" }, PAST))[0]!).toMatchObject({ reasons: [], pastWindow: true });
    await expect(returnableStock(db, pharmacist.actor, { vendorId: opening }, at(60))).rejects.toMatchObject({ code: "not_returnable" });
    await expect(returnableStock(db, keeper.actor, { vendorId: vendor }, at(60))).rejects.toMatchObject({ code: "permission_denied" });
    // A reason the batch's date does not fit is refused, naming its case for the screen.
    await expect(createSupplierReturn(db, pharmacist.actor, { vendorId: vendor, lines: [{ batchId: b1, storeResourceId: store, qtyBase: 5, reason: "near_expiry" }] }, { now: at(60) }))
      .rejects.toMatchObject({ code: "return_invalid", detail: { batchNo: "DMG-1", why: "not_near_expiry" } });
    await expect(createSupplierReturn(db, pharmacist.actor, { vendorId: vendor, lines: [
      { batchId: b1, storeResourceId: store, qtyBase: 5, reason: "damaged" }, { batchId: b1, storeResourceId: store, qtyBase: 5, reason: "damaged" },
    ] }, { now: at(60) })).rejects.toMatchObject({ code: "return_invalid", detail: { why: "duplicate_line" } });
    const made = await createSupplierReturn(db, pharmacist.actor, { vendorId: vendor, note: "found at the counter", lines: [
      { batchId: b1, storeResourceId: store, qtyBase: 20, reason: "damaged", note: "crushed carton" },
      { batchId: b3, storeResourceId: store, qtyBase: 5, reason: "damaged", note: "leaking caps" },
    ] }, { now: at(60) });
    expect([made.source, made.status, made.lines.map((l) => [l.batchNo, l.reason, l.qtyBase, l.note]).sort()]).toEqual([
      "manual", "draft", [["DMG-1", "damaged", 20, "crushed carton"], ["ODD-1", "damaged", 5, "leaking caps"]],
    ]);
    // What the draft holds is not free for another document — except for the draft itself, being edited.
    expect((await returnableStock(db, pharmacist.actor, { vendorId: vendor, search: "DMG" }, at(61)))[0]!.available).toBe(80);
    expect((await returnableStock(db, pharmacist.actor, { vendorId: vendor, search: "DMG", exceptReturnId: made.id }, at(61)))[0]!.available).toBe(100);
    // The draft's lines are edited: a quantity changed and a line added.
    const edited = await updateSupplierReturn(db, pharmacist.actor, made.id, { lines: [
      { batchId: b1, storeResourceId: store, qtyBase: 30, reason: "damaged", note: "crushed carton" },
      { batchId: b3, storeResourceId: store, qtyBase: 5, reason: "damaged", note: "leaking caps" },
      { batchId: b2, storeResourceId: store, qtyBase: 40, reason: "damaged", note: "wrong strength supplied" },
    ] }, at(62));
    expect(edited.lines.map((l) => [l.batchNo, l.qtyBase, l.note]).sort()).toEqual([["DMG-1", 30, "crushed carton"], ["ODD-1", 5, "leaking caps"], ["WRONG-1", 40, "wrong strength supplied"]]);
    expect(edited.taxablePaise).toBe(75 * 250);
    // A line removed; more than is free refused with the numbers.
    const trimmed = await updateSupplierReturn(db, pharmacist.actor, made.id, { lines: [
      { batchId: b1, storeResourceId: store, qtyBase: 30, reason: "damaged" }, { batchId: b3, storeResourceId: store, qtyBase: 5, reason: "damaged", note: "leaking caps" },
    ] }, at(63));
    expect(trimmed.lines.map((l) => [l.batchNo, l.note]).sort()).toEqual([["DMG-1", null], ["ODD-1", "leaking caps"]]);
    await expect(updateSupplierReturn(db, pharmacist.actor, made.id, { lines: [{ batchId: b3, storeResourceId: store, qtyBase: 21, reason: "damaged" }] }, at(63)))
      .rejects.toMatchObject({ code: "insufficient_stock", detail: { batchNo: "ODD-1", available: 20, required: 21 } });
    // Approval re-checks the lines, the note travels with them, and editing ends.
    const approved = await approveSupplierReturn(db, head.actor, made.id, at(64));
    expect(approved.status).toBe("approved");
    await expect(updateSupplierReturn(db, pharmacist.actor, made.id, { lines: [{ batchId: b1, storeResourceId: store, qtyBase: 1, reason: "damaged" }] }, at(65)))
      .rejects.toMatchObject({ code: "return_wrong_status" });
    expect((await getSupplierReturn(db, pharmacist.actor, made.id)).lines.find((l) => l.batchNo === "ODD-1")!.note).toBe("leaking caps");
  });

  // ─────────────────────────────── A5 — the stock ledger statement ───────────────────────────────

  it("A5: the stock ledger statement — opening, each movement's running balance, closing, who and the document", async () => {
    const { batchId } = await received(vendor, 10, { batchNo: "LED-1" });
    await withTx(db, (tx) => postMovement(tx, pharmacist.actor, {
      resourceId: store, batchId, qtyDelta: -5, reason: "consume", patientId: "patient-1", occurredAt: at(100),
    }));
    const r = await createSupplierReturn(db, pharmacist.actor, { vendorId: vendor, lines: [{ batchId, storeResourceId: store, qtyBase: 20, reason: "damaged" }] }, { now: NEAR });
    await approveSupplierReturn(db, head.actor, r.id, NEAR);
    const sent = await dispatchSupplierReturn(db, pharmacist.actor, r.id, NEAR);
    const all = await stockLedgerView(db, keeper.actor, { itemId: taxed });
    expect([all.opening, all.totalIn, all.totalOut, all.closing, all.truncated]).toEqual([0, 100, 25, 75, false]);
    expect(all.rows.map((x) => [x.kind, x.qtyIn, x.qtyOut, x.balance, x.storeCode, x.batchNo])).toEqual([
      ["grn", 100, 0, 100, "PHARM-OPD", "LED-1"], ["consume", 0, 5, 95, "PHARM-OPD", "LED-1"], ["supplier_return", 0, 20, 75, "PHARM-OPD", "LED-1"],
    ]);
    expect(all.rows[0]!.docNo).toMatch(/\S/);
    expect(all.rows[0]!.link).toEqual({ kind: "grn" });
    expect([all.rows[2]!.docNo, all.rows[2]!.link]).toEqual([sent.debitNoteNo, { kind: "return", id: r.id }]);
    expect(all.rows.every((x) => typeof x.actorName === "string" && x.actorName !== "")).toBe(true);
    expect(all.batches.map((b) => b.batchNo)).toEqual(["LED-1"]);
    // A range: what happened before it is the opening balance; opening + in − out = closing.
    const later = await stockLedgerView(db, keeper.actor, { itemId: taxed, from: "2026-10-01", to: "2027-12-31" });
    expect([later.opening, later.rows.length, later.rows[0]!.balance, later.closing]).toEqual([95, 1, 75, 75]);
    const before = await stockLedgerView(db, keeper.actor, { itemId: taxed, to: "2026-09-24", storeResourceId: store, batchId });
    expect([before.opening, before.rows.map((x) => x.kind), before.closing]).toEqual([0, ["grn", "consume"], 95]);
    await expect(stockLedgerView(db, keeper.actor, { itemId: taxed, from: "2027-01-02", to: "2027-01-01" })).rejects.toMatchObject({ code: "ledger_invalid" });
    await expect(stockLedgerView(db, owner.actor, { itemId: taxed })).rejects.toMatchObject({ code: "permission_denied" });
    expect((await ledgerItems(db, keeper.actor, "croc")).map((i) => i.code)).toEqual(["CROC"]);
  });
});
