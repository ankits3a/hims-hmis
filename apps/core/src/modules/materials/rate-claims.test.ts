import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { seedPharmacyBase } from "../../../test/helpers/pharmacy";
import { grantPermissionToRole } from "../../kernel/auth/permissions";
import { seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { registerMaterialsApprovalTypes } from "./approval-types";
import { captureGrn, postGrn, runGateQc } from "./grn";
import { createPaymentRun, draftPaymentRun, planPaymentRun, submitPaymentRun } from "./payments";
import { contractValuePaise, dropRateClaim, getRateClaim, judgeClaimLine, listRateClaims, sendRateClaim } from "./rate-claims";
import { cancelStandaloneCredit, recordStandaloneCredit } from "./supplier-returns";
import { acceptSupplierBill, billDraftFromGrn, cancelSupplierBill, createSupplierBill, getSupplierBill, matchSupplierBill, vendorCredits } from "./supplier-bills";
import { setVendorRates } from "./vendor-rates";
import { activateVendor, addVendorDocument, registerVendor } from "./vendors";
import type { BillView } from "./supplier-bills";
import type { PharmacyFixture } from "../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1072 — the rate claim beyond its acceptance checks (`pharmacy/acceptance/supplier-rate-claim-1072.test.ts`): the
 * contract value's rounding, the contract of the bill's own date, never another supplier's price, and the money paths
 * around a claim — a drop releases the hold, a credit note is checked and can be cancelled, a cancelled bill takes its
 * claim with it, and a claim sent after a run already holds the bill refuses that run's submit.
 *
 * Crocin is a strip of 10 tablets at 12% GST; contract and bill rates are per strip, GRN costs per tablet. Dates are
 * today's IST day from the real clock; the payment run is read 31 days on (`later`).
 */
describe("contract value and the line judgement (pure)", () => {
  const plain = { ratePaise: 8_000, multiplier: 10, discountBps: 0, schemeBuy: null, schemeFree: null };

  it("is rate × (1 − discount) × buy ÷ (buy + free) ÷ pack, half up to the paisa", () => {
    expect(contractValuePaise(plain, 500)).toBe(400_000);
    expect(contractValuePaise({ ...plain, ratePaise: 10_000, discountBps: 1_000 }, 500)).toBe(450_000);
    // 10 + 1: 55 strips cost what 50 do.
    expect(contractValuePaise({ ...plain, schemeBuy: 10, schemeFree: 1 }, 550)).toBe(400_000);
    // ₹80 ÷ 11 × 10 for one strip = 7,272.7… paise → 7,273; one tablet of it = 727.27… → 727.
    expect(contractValuePaise({ ...plain, schemeBuy: 10, schemeFree: 1 }, 10)).toBe(7_273);
    expect(contractValuePaise({ ...plain, schemeBuy: 10, schemeFree: 1 }, 1)).toBe(727);
  });

  it("a line one paisa a base unit above the contract is rounding; more is an excess, with GST at the line's rate", () => {
    expect(judgeClaimLine({ billedPaise: 400_000, paidBase: 500, freeBase: 0, gstRateBps: 1200, terms: plain })).toBeNull();
    expect(judgeClaimLine({ billedPaise: 399_000, paidBase: 500, freeBase: 0, gstRateBps: 1200, terms: plain })).toBeNull();
    // 500 tablets at exactly one paisa each over the contract: the floor of a per-unit cost.
    expect(judgeClaimLine({ billedPaise: 400_500, paidBase: 500, freeBase: 0, gstRateBps: 1200, terms: plain })).toBeNull();
    expect(judgeClaimLine({ billedPaise: 400_501, paidBase: 500, freeBase: 0, gstRateBps: 1200, terms: plain }))
      .toEqual({ baseQty: 500, billedPaise: 400_501, contractPaise: 400_000, excessPaise: 501, gstPaise: 60 });
    // Free goods are received units: ₹84 a strip on 50 strips with 5 free is ₹76.36 a strip received, under ₹80.
    expect(judgeClaimLine({ billedPaise: 420_000, paidBase: 500, freeBase: 50, gstRateBps: 1200, terms: plain })).toBeNull();
  });
});

describe("supplier rate claims against the database (#1072)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let head: { id: string; actor: Actor };
  let serial = 0;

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
    await ensureRole(db, "materials_head");
    for (const p of ["materials.payments.prepare", "materials.payments.record", "materials.bills.manage"]) await grantPermissionToRole(db, fx.registry, "materials_head", p);
    head = await mkUser(db, "mat.head", ["materials_head"]);
  });
  afterEach(() => { fx.unregister(); });

  const DAY = 86_400_000;
  const istDay = (d: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const today = (): string => istDay(new Date());
  const later = (): Date => new Date(Date.now() + 31 * DAY);

  async function aSupplier(code: string): Promise<string> {
    const { vendorId } = await withTx(db, (tx) => registerVendor(tx, fx.incharge.actor, { code, legalName: `${code} Distributors Pvt Ltd` }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, fx.incharge.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, fx.incharge.actor, vendorId, new Date()));
    return vendorId;
  }
  const contract = (vendorId: string, ratePaise: number) =>
    setVendorRates(db, fx.incharge.actor, vendorId, [{ itemId: fx.item.crocin, uom: "strip", ratePaise, gstRateBps: 1200 }]);

  async function received(vendorId: string, costPerTablet: number, strips: number): Promise<string> {
    serial += 1;
    const { grnId } = await withTx(db, (tx) => captureGrn(tx, fx.incharge.actor, {
      vendorId, source: "challan", storeResourceId: fx.storeId, challanNo: `CH-U${String(serial)}`, challanDate: today(), invoiceNo: `INV-U${String(serial)}`,
      lines: [{
        itemId: fx.item.crocin, uom: "strip", qtyInUom: strips, batchNo: `U${String(serial)}`, expiryDate: `${String(new Date().getUTCFullYear() + 2)}-08-31`,
        mrpPaise: 12_000, mrpUom: "strip", unitCostPaise: costPerTablet, priceReason: { code: "other", text: "rate as billed" },
      }],
    }));
    await withTx(db, (tx) => runGateQc(tx, fx.pharmacist.actor, grnId));
    await withTx(db, (tx) => postGrn(tx, fx.pharmacist.actor, grnId, new Date()));
    return grnId;
  }

  async function billed(grnId: string, no: string, billDate = today()): Promise<BillView> {
    const d = await billDraftFromGrn(db, fx.incharge.actor, grnId);
    const b = await createSupplierBill(db, fx.incharge.actor, {
      vendorId: d.vendorId, vendorBillNo: no, billDate, interState: false,
      lines: d.lines.map((l) => ({ grnId: l.grnId, itemId: l.itemId, uom: l.uom, qtyPacks: l.qtyPacks, ratePaise: l.ratePaise, gstRateBps: l.gstRateBps })),
    });
    return matchSupplierBill(db, fx.incharge.actor, b.id);
  }

  /** ₹84 a strip against a ₹80 contract on 50 strips: a ₹224 claim (₹200 + 12% GST), accepted and sent. */
  async function sentClaim(vendorId: string, no: string): Promise<{ bill: BillView; claimId: string }> {
    const bill = await billed(await received(vendorId, 840, 50), no);
    await acceptSupplierBill(db, fx.incharge.actor, bill.id);
    const [c] = await listRateClaims(db, fx.incharge.actor, { billId: bill.id });
    await sendRateClaim(db, fx.incharge.actor, c!.id);
    return { bill, claimId: c!.id };
  }

  const credit = (vendorId: string, claimId: string | null, no: string, taxablePaise: number, gstPaise: number, kind: "rate_difference" | "scheme" = "rate_difference") =>
    recordStandaloneCredit(db, fx.incharge.actor, { vendorId, kind, claimId, vendorCreditNoteNo: no, creditNoteDate: today(), taxablePaise, gstPaise });

  it("judges the contract in force on the bill (invoice) date, and never another supplier's price", async () => {
    const a = await aSupplier("ALPHA");
    const b = await aSupplier("BRAVO");
    await contract(a, 8_000);
    // The contract starts today: a bill dated yesterday had none in force.
    const yesterday = await billed(await received(a, 840, 50), "INV-YDAY", istDay(new Date(Date.now() - DAY)));
    expect(await listRateClaims(db, fx.incharge.actor, { billId: yesterday.id })).toEqual([]);
    expect(await listRateClaims(db, fx.incharge.actor, { billId: (await billed(await received(a, 840, 50), "INV-TODAY")).id })).toHaveLength(1);
    // BRAVO has no contract of its own; ALPHA's cheaper rate is no promise of BRAVO's.
    expect(await listRateClaims(db, fx.incharge.actor, { billId: (await billed(await received(b, 840, 50), "INV-BRAVO")).id })).toEqual([]);
  });

  it("a sent claim dropped stops being withheld: the next run pays the bill whole", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    const { bill, claimId } = await sentClaim(a, "INV-DROP");
    const held = (await planPaymentRun(db, later())).groups.find((g) => g.vendorId === a)!.bills[0]!;
    expect([held.payablePaise, held.claimPaise]).toEqual([bill.totalPaise - 22_400, 22_400]);
    await dropRateClaim(db, fx.incharge.actor, claimId, { code: "supplier_disputes" });
    const freed = (await planPaymentRun(db, later())).groups.find((g) => g.vendorId === a)!.bills[0]!;
    expect([freed.payablePaise, freed.claimPaise]).toEqual([bill.totalPaise, undefined]);
    // A dropped claim is credited no more.
    expect((await codeOf(credit(a, claimId, "CN-LATE", 20_000, 2_400)))).toBe("claim_wrong_status");
  });

  it("a credit note against a claim is a rate difference, for a sent claim of this supplier, and no more than it still claims", async () => {
    const a = await aSupplier("ALPHA");
    const b = await aSupplier("BRAVO");
    await contract(a, 8_000);
    const draft = await billed(await received(a, 840, 50), "INV-DRAFT");
    const [d] = await listRateClaims(db, fx.incharge.actor, { billId: draft.id });
    expect(await codeOf(credit(a, d!.id, "CN-1", 20_000, 2_400))).toBe("claim_wrong_status");
    const { claimId } = await sentClaim(a, "INV-SENT");
    expect(await codeOf(credit(a, claimId, "CN-2", 20_000, 2_401))).toBe("credit_invalid");
    expect(await codeOf(credit(a, claimId, "CN-3", 20_000, 2_400, "scheme"))).toBe("credit_invalid");
    expect(await codeOf(credit(b, claimId, "CN-4", 20_000, 2_400))).toBe("credit_invalid");
    expect(await codeOf(credit(a, "01NOSUCHCLAIM0000000000000", "CN-5", 100, 0))).toBe("unknown_rate_claim");
    await credit(a, claimId, "CN-6", 20_000, 2_400);
    expect(await getRateClaim(db, fx.incharge.actor, claimId)).toMatchObject({ status: "credited", creditedPaise: 22_400, openPaise: 0 });
  });

  it("cancelling the claim's credit note re-opens the claim, and the bill owes the settled part again", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    const { bill, claimId } = await sentClaim(a, "INV-CANCEL");
    const { creditNoteId } = await credit(a, claimId, "CN-OOPS", 20_000, 2_400);
    // Nothing paid yet: the whole note settled the bill's withheld part, none of it is credit to spend.
    expect(await getSupplierBill(db, fx.incharge.actor, bill.id)).toMatchObject({ status: "part_paid", paidPaise: 22_400 });
    expect((await vendorCredits(db, [a])).get(a)?.availablePaise ?? 0).toBe(0);
    await cancelStandaloneCredit(db, fx.incharge.actor, creditNoteId, "typed against the wrong claim");
    expect(await getRateClaim(db, fx.incharge.actor, claimId)).toMatchObject({ status: "sent", creditedPaise: 0 });
    expect(await getSupplierBill(db, fx.incharge.actor, bill.id)).toMatchObject({ status: "accepted", paidPaise: 0 });
    const g = (await planPaymentRun(db, later())).groups.find((x) => x.vendorId === a)!;
    expect(g.bills.map((x) => [x.payablePaise, x.claimPaise])).toEqual([[bill.totalPaise - 22_400, 22_400]]);
  });

  it("a cancelled bill takes its draft claim with it, and a dropped claim stays listed", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    const bill = await billed(await received(a, 840, 50), "INV-GONE");
    await cancelSupplierBill(db, fx.incharge.actor, bill.id, "entered twice");
    expect((await listRateClaims(db, fx.incharge.actor, { billId: bill.id })).map((c) => [c.status, c.dropReasonCode, c.dropReason]))
      .toEqual([["dropped", "other", "the bill was cancelled"]]);
  });

  it("a claim sent after a run already holds the whole bill refuses that run's submit; the agent's next draft pays the contract rate", async () => {
    const a = await aSupplier("ALPHA");
    await contract(a, 8_000);
    const bill = await billed(await received(a, 840, 50), "INV-LATE");
    await acceptSupplierBill(db, fx.incharge.actor, bill.id);
    const run = await createPaymentRun(db, head.actor, { lines: [{ billId: bill.id, payPaise: bill.totalPaise }] }, { now: later() });
    const [c] = await listRateClaims(db, fx.incharge.actor, { billId: bill.id });
    await sendRateClaim(db, fx.incharge.actor, c!.id);
    await expect(submitPaymentRun(db, head.actor, run.id, later())).rejects.toMatchObject({ code: "run_invalid", detail: { claimPaise: 22_400 } });
    // That run withdrawn, a fresh draft pays the bill less the claim.
    const { cancelPaymentRun } = await import("./payments");
    await cancelPaymentRun(db, head.actor, run.id, "redraft at the contract rate", later());
    const next = await draftPaymentRun(db, head.actor, later());
    expect(next.vendors.find((v) => v.vendorId === a)!.lines.map((l) => l.payPaise)).toEqual([bill.totalPaise - 22_400]);
  });

  async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
    try {
      await p;
      return undefined;
    } catch (e) {
      return (e as { code?: string }).code ?? String(e);
    }
  }
});
