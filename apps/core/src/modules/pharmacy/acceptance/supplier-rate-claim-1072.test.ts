import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../../test/helpers/opd";
import { seedPharmacyBase } from "../../../../test/helpers/pharmacy";
import { grantPermissionToRole } from "../../../kernel/auth/permissions";
import { seedSodPairs } from "../../../kernel/auth/sod";
import { withTx } from "../../../kernel/db/client";
import { supplierRateClaims } from "../../../kernel/db/schema";
import {
  acceptSupplierBill, activateVendor, addVendorDocument, billDraftFromGrn, captureGrn, createSupplierBill, decidePaymentRun,
  draftPaymentRun, dropRateClaim, getRateClaim, getSupplierBill, listRateClaims, matchSupplierBill, planPaymentRun, postGrn,
  recordStandaloneCredit, recordVendorPayment, registerMaterialsApprovalTypes, registerVendor, runGateQc, sendRateClaim,
  setVendorRates, submitPaymentRun, updateSupplierBill,
} from "../../materials";
import { pharmacyExceptionsOn } from "../exceptions";
import type { BillLineInput, BillView } from "../../materials";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1072, spec docs/specs/1072-supplier-rate-claim.md (owner APPROVED 2026-11-29, ruling 0103):
 * when a pharmacy supplier bill is matched, each line's effective cost per base unit (net of its discount, free goods
 * of the same item on the same GRN spread over the paid units) is set against this supplier's own contract in force
 * on the invoice date (rate × (1 − discount) × N ÷ (N + M) ÷ pack size). A bill whose total excess is ₹50 or more
 * drafts ONE claim: per line the excess × base quantity, plus GST at the line's rate. Once sent, the next payment run
 * pays the contract rate; the supplier's credit note against the claim closes it and is not set off again.
 *
 * Fixtures: Crocin is a strip of 10 tablets at 12% GST in PHARM-OPD; every contract and bill rate is per strip, every
 * GRN cost per tablet. Dates are today's IST day from the real clock; the payment run is read 31 days on (`later`).
 */
describe("supplier rate claim (spec #1072)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let head: { id: string; actor: Actor };
  let owner: { id: string; actor: Actor };

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    for (const p of [
      "materials.items.manage", "materials.vendors.manage", "materials.vendors.read", "materials.grn.capture", "materials.grn.qc",
      "materials.po.raise", "materials.bills.manage", "materials.returns.manage",
    ]) await grantPermissionToRole(db, fx.registry, "pharmacy", p);
    for (const role of ["materials_head", "owner"]) await ensureRole(db, role);
    for (const p of ["materials.payments.prepare", "materials.payments.record", "materials.bills.manage"]) await grantPermissionToRole(db, fx.registry, "materials_head", p);
    for (const p of ["approvals.requests.decide", "approvals.requests.read"]) await grantPermissionToRole(db, fx.registry, "owner", p);
    head = await mkUser(db, "mat.head", ["materials_head"]);
    owner = await mkUser(db, "the.owner", ["owner"]);
  });
  afterEach(() => { fx.unregister(); });

  const DAY = 86_400_000;
  const today = (): string =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const expiry = (): string => `${String(new Date().getUTCFullYear() + 2)}-08-31`;
  let serial = 0;

  async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
    try {
      await p;
      return undefined;
    } catch (e) {
      return (e as { code?: string }).code ?? String(e);
    }
  }

  async function aSupplier(code: string): Promise<string> {
    const { vendorId } = await withTx(db, (tx) => registerVendor(tx, fx.incharge.actor, { code, legalName: `${code} Distributors Pvt Ltd` }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, fx.incharge.actor, vendorId, new Date()));
    return vendorId;
  }

  /** This supplier's contract for Crocin: `ratePaise` a strip before GST, with a trade discount and a scheme (buy N, get M). */
  async function contract(vendorId: string, ratePaise: number, terms: { discountBps?: number; schemeBuy?: number; schemeFree?: number } = {}): Promise<void> {
    const [r] = await setVendorRates(db, fx.incharge.actor, vendorId, [{ itemId: fx.item.crocin, uom: "strip", ratePaise, gstRateBps: 1200, ...terms }]);
    expect(r).toMatchObject({ ok: true });
  }

  /** A posted challan from this supplier: `strips` paid strips at `costPerTablet`, and `freeStrips` free on the same GRN. */
  async function received(vendorId: string, costPerTablet: number, strips: number, freeStrips = 0): Promise<string> {
    serial += 1;
    const lines = [
      {
        itemId: fx.item.crocin, uom: "strip", qtyInUom: strips, batchNo: `B${String(serial)}`, expiryDate: expiry(), mrpPaise: 12_000, mrpUom: "strip",
        unitCostPaise: costPerTablet, priceReason: { code: "other" as const, text: "rate as billed" },
      },
      ...(freeStrips === 0 ? [] : [{
        itemId: fx.item.crocin, uom: "strip", qtyInUom: freeStrips, batchNo: `B${String(serial)}`, expiryDate: expiry(), mrpPaise: 12_000, mrpUom: "strip",
        unitCostPaise: 0, freeGoods: true,
      }]),
    ];
    const { grnId } = await withTx(db, (tx) => captureGrn(tx, fx.incharge.actor, {
      vendorId, source: "challan", storeResourceId: fx.storeId, challanNo: `CH-${String(serial)}`, challanDate: today(), invoiceNo: `INV-${String(serial)}`,
      invoiceDate: today(), lines,
    }));
    await withTx(db, (tx) => runGateQc(tx, fx.pharmacist.actor, grnId));
    await withTx(db, (tx) => postGrn(tx, fx.pharmacist.actor, grnId, new Date()));
    return grnId;
  }

  /** The supplier's bill for that GRN, entered from the prefill (the line overridden as given) and matched. */
  async function billed(grnId: string, vendorBillNo: string, over: Partial<BillLineInput> = {}): Promise<BillView> {
    const d = await billDraftFromGrn(db, fx.incharge.actor, grnId);
    const b = await createSupplierBill(db, fx.incharge.actor, {
      vendorId: d.vendorId, vendorBillNo, billDate: today(), interState: false,
      lines: d.lines.map((l) => ({ grnId: l.grnId, itemId: l.itemId, uom: l.uom, qtyPacks: l.qtyPacks, ratePaise: l.ratePaise, gstRateBps: l.gstRateBps, ...over })),
    });
    return matchSupplierBill(db, fx.incharge.actor, b.id);
  }

  const claimsOf = (billId: string) => listRateClaims(db, fx.incharge.actor, { billId });

  it("spec #1072 D1: a line billed 5% above the contract drafts one claim for the excess × base quantity, plus GST", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    // ₹84 a strip against ₹80: 40 paise a tablet over, on 50 strips (500 tablets).
    const bill = await billed(await received(a, 840, 50), "INV-D1");
    expect(bill.status).toBe("matched");
    const claims = await claimsOf(bill.id);
    expect(claims).toHaveLength(1);
    const claim = await getRateClaim(db, fx.incharge.actor, claims[0]!.id);
    expect(claim).toMatchObject({ billId: bill.id, vendorId: a, status: "draft", excessPaise: 20_000, gstPaise: 2_400, totalPaise: 22_400 });
    expect(claim.lines).toHaveLength(1);
    expect(claim.lines[0]).toMatchObject({
      itemId: fx.item.crocin, baseQty: 500, billedPaise: 420_000, contractPaise: 400_000, excessPaise: 20_000, gstRateBps: 1200, gstPaise: 2_400,
    });
  });

  it("spec #1072 D2: a line at or below the contract, or a bill whose total excess is under ₹50, drafts nothing", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    const atContract = await billed(await received(a, 800, 50), "INV-D2-AT");
    const below = await billed(await received(a, 790, 50), "INV-D2-BELOW");
    // ₹81 a strip on 40 strips: ₹40 over in all.
    const under50 = await billed(await received(a, 810, 40), "INV-D2-40");
    // The same rate on 50 strips: ₹50 over, which is "at least ₹50" — the one that drafts.
    const at50 = await billed(await received(a, 810, 50), "INV-D2-50");
    expect(await claimsOf(atContract.id)).toEqual([]);
    expect(await claimsOf(below.id)).toEqual([]);
    expect(await claimsOf(under50.id)).toEqual([]);
    const drafted = await claimsOf(at50.id);
    expect(drafted).toHaveLength(1);
    expect(drafted[0]).toMatchObject({ excessPaise: 5_000 });
  });

  it("spec #1072 D3: a 10+1 contract billed with no free goods drafts a claim for 1/11 of that line's paid value", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000, { schemeBuy: 10, schemeFree: 1 });
    // 55 strips at ₹80 = ₹4,400 paid, no free strip: 1/11 of it is ₹400.
    const noFree = await billed(await received(a, 800, 55), "INV-D3");
    const [c] = await claimsOf(noFree.id);
    expect(c).toBeDefined();
    const claim = await getRateClaim(db, fx.incharge.actor, c!.id);
    expect(claim).toMatchObject({ excessPaise: 40_000, gstPaise: 4_800, totalPaise: 44_800 });
    expect(claim.lines[0]).toMatchObject({ baseQty: 550, billedPaise: 440_000, excessPaise: 40_000 });
    // The scheme honoured (50 paid + 5 free on the same GRN): the free strips spread over the paid ones, nothing to claim.
    const honoured = await billed(await received(a, 800, 50, 5), "INV-D3-FREE");
    expect(await claimsOf(honoured.id)).toEqual([]);
  });

  it("spec #1072 D4: a contract at 10% discount billed at 5% drafts a claim for 5% of the list rate × packs", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 10_000, { discountBps: 1_000 });
    // List ₹100 a strip, billed at 5% off (₹95) against the contract's 10% off (₹90), 50 strips: 5% × ₹100 × 50 = ₹250.
    const bill = await billed(await received(a, 950, 50), "INV-D4", { listRatePaise: 10_000, discountBps: 500, ratePaise: 9_500 });
    expect(bill.status).toBe("matched");
    const [c] = await claimsOf(bill.id);
    expect(c).toBeDefined();
    const claim = await getRateClaim(db, fx.incharge.actor, c!.id);
    expect(claim).toMatchObject({ excessPaise: 25_000, gstPaise: 3_000, totalPaise: 28_000 });
    expect(claim.lines[0]).toMatchObject({ billedPaise: 475_000, contractPaise: 450_000, excessPaise: 25_000 });
  });

  it("spec #1072 D5: matching the same bill again still leaves one claim", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    const bill = await billed(await received(a, 840, 50), "INV-D5");
    expect(await claimsOf(bill.id)).toHaveLength(1);
    // An edit sends the bill back to draft; matching it again re-judges the same lines.
    const back = await updateSupplierBill(db, fx.incharge.actor, bill.id, { note: "rechecked" });
    expect(back.status).toBe("draft");
    await matchSupplierBill(db, fx.incharge.actor, bill.id);
    const claims = await claimsOf(bill.id);
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ status: "draft", totalPaise: 22_400 });
    expect(await db.select({ id: supplierRateClaims.id }).from(supplierRateClaims).where(eq(supplierRateClaims.billId, bill.id))).toHaveLength(1);
  });

  it("spec #1072 D6: a credit note for the whole claim closes it; one for half leaves it part-credited, with the gap on the Exceptions page", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    const whole = await billed(await received(a, 840, 50), "INV-D6-A");
    const half = await billed(await received(a, 840, 50), "INV-D6-B");
    for (const b of [whole, half]) await acceptSupplierBill(db, fx.incharge.actor, b.id);
    const [cw] = await claimsOf(whole.id);
    const [ch] = await claimsOf(half.id);
    for (const c of [cw!, ch!]) await sendRateClaim(db, fx.incharge.actor, c.id);

    await recordStandaloneCredit(db, fx.incharge.actor, {
      vendorId: a, kind: "rate_difference", claimId: cw!.id, vendorCreditNoteNo: "CN-WHOLE", creditNoteDate: today(), taxablePaise: 20_000, gstPaise: 2_400,
    });
    expect(await getRateClaim(db, fx.incharge.actor, cw!.id)).toMatchObject({ status: "credited", creditedPaise: 22_400 });

    await recordStandaloneCredit(db, fx.incharge.actor, {
      vendorId: a, kind: "rate_difference", claimId: ch!.id, vendorCreditNoteNo: "CN-HALF", creditNoteDate: today(), taxablePaise: 10_000, gstPaise: 1_200,
    });
    expect(await getRateClaim(db, fx.incharge.actor, ch!.id)).toMatchObject({ status: "part_credited", creditedPaise: 11_200 });

    const page = await pharmacyExceptionsOn(db, today());
    const gaps = page.rows.filter((r) => r.kind === "rate_claim");
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ paise: 11_200, ref: half.billNo, sameMoneyAs: null });
    expect(page.totals.find((t) => t.kind === "rate_claim")).toMatchObject({ count: 1, paise: 11_200 });
  });

  it("spec #1072 D7: after the claim is sent the next payment run sets it off once; recording the supplier's credit note against it adds no second set-off", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    const bill = await billed(await received(a, 840, 50), "INV-D7");
    await acceptSupplierBill(db, fx.incharge.actor, bill.id);
    const [c] = await claimsOf(bill.id);
    await sendRateClaim(db, fx.incharge.actor, c!.id);

    // The bill falls due in 30 days; the run is drafted after that. It pays the contract rate: the bill less the claim.
    const later = new Date(Date.now() + 31 * DAY);
    const run = await draftPaymentRun(db, head.actor, later);
    const line = run.vendors.find((v) => v.vendorId === a)!.lines.find((l) => l.billId === bill.id)!;
    expect(line.payPaise).toBe(bill.totalPaise - 22_400);
    expect(line.creditPaise).toBe(0);
    await submitPaymentRun(db, head.actor, run.id, later);
    await decidePaymentRun(db, owner.actor, run.id, "approve", "pay at the contract rate", later);
    await recordVendorPayment(db, head.actor, run.id, a, { mode: "neft", reference: "NEFT00000000D7AB" }, later);

    // The supplier's credit note for the claim closes it and settles the bill; it is not credit for another bill.
    await recordStandaloneCredit(db, fx.incharge.actor, {
      vendorId: a, kind: "rate_difference", claimId: c!.id, vendorCreditNoteNo: "CN-D7", creditNoteDate: today(), taxablePaise: 20_000, gstPaise: 2_400,
    }, later);
    expect(await getRateClaim(db, fx.incharge.actor, c!.id)).toMatchObject({ status: "credited" });
    expect(await getSupplierBill(db, fx.incharge.actor, bill.id)).toMatchObject({ status: "paid", outstandingPaise: 0 });

    // Another bill of the same supplier, at the contract: the next run pays it whole, with no credit set against it.
    const next = await billed(await received(a, 800, 10), "INV-D7-NEXT");
    await acceptSupplierBill(db, fx.incharge.actor, next.id);
    const plan = await planPaymentRun(db, later);
    const g = plan.groups.find((x) => x.vendorId === a);
    expect(g?.bills.map((b) => [b.billId, b.creditPaise, b.payablePaise])).toEqual([[next.id, 0, next.totalPaise]]);
    expect(plan.creditPaise).toBe(0);
  });

  it("spec #1072 D8: dropping a claim needs a reason, and the claim stays listed as dropped", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    const bill = await billed(await received(a, 840, 50), "INV-D8");
    const [c] = await claimsOf(bill.id);
    expect(await codeOf(dropRateClaim(db, fx.incharge.actor, c!.id, { code: "other", text: "  " }))).toBe("reason_required");
    expect(await codeOf(dropRateClaim(db, fx.incharge.actor, c!.id, { code: "" as never }))).toBe("reason_required");
    await dropRateClaim(db, fx.incharge.actor, c!.id, { code: "contract_out_of_date" });
    const listed = await listRateClaims(db, fx.incharge.actor, { vendorId: a });
    expect(listed.map((x) => [x.id, x.status, x.dropReasonCode])).toEqual([[c!.id, "dropped", "contract_out_of_date"]]);
  });
});
