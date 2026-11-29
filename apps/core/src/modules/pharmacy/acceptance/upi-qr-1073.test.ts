import { eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { openSessionFor } from "../../../../test/helpers/billing";
import { MON, MON2, MON3, issueRx, line, seedPharmacyBase, stockIn } from "../../../../test/helpers/pharmacy";
import { ensureRole, mkUser, testCfg } from "../../../../test/helpers/opd";
import { grantPermissionToRole } from "../../../kernel/auth/permissions";
import { withTx } from "../../../kernel/db/client";
import { invoices, receiptTenders } from "../../../kernel/db/schema";
import { setFeeSwitch } from "../../billing";
import { beginClose } from "../../billing/sessions";
import { setUpiPayee } from "../../billing/upi";
import { balances, createStore } from "../../materials";
import { confirmDispenseUpi, confirmRetailUpi, getUpiQr, registerUpiDrawerGuard, showDispenseUpiQr, showRetailUpiQr, voidUpiQr } from "..";
import { previewDispenseBill } from "../bill";
import { claimDispense, findAtCounter } from "../claim";
import { RETAIL_PHARMACY_STORE_CODE } from "../config";
import { sweepExpiredPicks } from "../expiry";
import { pickDispense } from "../pick";
import { getDispense } from "../queue";
import { recordRetailLicence, sellRetail } from "../retail";
import { myShift } from "../shift";
import { verifyDispense } from "../verify";
import type { Actor } from "@hmis/contracts";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";
import type { Db } from "../../../kernel/db/client";
import type { DocumentStore } from "../../../kernel/documents/store";

/**
 * ACCEPTANCE — issue #1073, spec docs/specs/1073-pharmacy-upi-qr.md (owner APPROVED 2026-11-29, ruling 0103).
 * The counter shows a UPI QR for the bill's exact amount and holds the bill as pending until the cashier confirms.
 *
 * Crocin is ₹123.45 a strip of ten here, so UPI alone (to the paisa) and cash (to the rupee, 0019) differ.
 */
const MIN = 60_000;
const HEAD: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };
const VPA = "demo.hospital@okaxis";
const PAYEE = "Demo Hospital";
const UTR = "425512345678";
const docs: DocumentStore = { put: async () => {}, get: async () => Buffer.alloc(0), remove: async () => {} };
/** Minutes after the pick (MON2): every act in a scenario is timed, none reads the wall clock. */
const at = (minutes: number): Date => new Date(MON2.getTime() + minutes * MIN);

describe("a UPI QR for the exact bill, pending until the cashier confirms (spec #1073)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    await openSessionFor(db, { id: fx.pharmacist.id }, 0);
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-1", qtyBase: 100, expiryDate: "2027-12-31", mrpPaise: 12345 });
    // Ruling 0103 — the hospital UPI id billing already holds for tele-call.
    await setUpiPayee(db, { vpa: VPA, payeeName: PAYEE });
  });
  afterEach(() => { fx.unregister(); });

  /** A Crocin ticket prescribed at `rxAt`, claimed, checked and picked (at MON2, or `rxAt` when later): ready to bill. */
  async function picked(qtyBase = 10, rxAt: Date = MON): Promise<string> {
    const when = rxAt > MON2 ? rxAt : MON2;
    const { issued } = await issueRx(db, fx, [line({ drug: "Crocin 500", medicineId: fx.med.crocin })], { at: rxAt });
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, when);
    if (found.kind !== "dispense") throw new Error("no dispense");
    const id = found.dispense.id;
    await claimDispense(db, A, { dispenseId: id, door: "rx_qr" }, when);
    await verifyDispense(db, A, fx.decls, id, { lines: [{ lineIdx: 0, qtyBase }] }, when);
    await pickDispense(db, A, fx.decls, id, {}, when);
    return id;
  }

  const reservedAt = async (resourceId: string): Promise<number> =>
    (await balances(db, { resourceId, itemId: fx.item.crocin })).reduce((n, b) => n + b.qtyReserved, 0);

  it("spec #1073 D1: with a UPI id set, a picked ticket's QR carries that id, `am` the exact UPI payable (123.45), cu=INR and the P-number in the note", async () => {
    const id = await picked();
    const ticket = await getDispense(db, A, id, at(1));
    expect((await previewDispenseBill(db, A, id, at(1))).byTender.digital.netPayablePaise).toBe(12345);

    const shown = await showDispenseUpiQr(db, A, id, {}, at(1));
    expect(shown.reason).toBeNull();
    const qr = shown.qr!;
    expect(qr.status).toBe("pending");
    expect(qr.amountPaise).toBe(12345);
    const uri = new URL(qr.uri);
    expect(uri.protocol).toBe("upi:");
    expect(uri.searchParams.get("pa")).toBe(VPA);
    expect(uri.searchParams.get("am")).toBe("123.45");
    expect(uri.searchParams.get("cu")).toBe("INR");
    expect(ticket.dispenseNo).not.toBeNull();
    expect(uri.searchParams.get("tn")).toContain(ticket.dispenseNo!);
    // Drawn by the server: the rows of the square, the same on the counter PC and the phone.
    expect(qr.qr.length).toBeGreaterThan(20);
    expect(qr.qr.every((row) => /^[01]+$/.test(row) && row.length === qr.qr.length)).toBe(true);
  });

  it("spec #1073 D2: while the QR is pending the 30-minute pick sweep does not cancel the ticket, and no invoice exists for it", async () => {
    const id = await picked();
    await showDispenseUpiQr(db, A, id, {}, at(25));
    // The pick alone would have run out at 30 minutes.
    const swept = await sweepExpiredPicks(db, fx.decls, at(31));
    expect(swept.cancelled).not.toContain(id);
    const ticket = await getDispense(db, A, id, at(31));
    expect(ticket.status).toBe("picked");
    expect(ticket.invoiceId).toBeNull();
    expect(await db.select().from(invoices).where(eq(invoices.patientId, fx.patient.id))).toEqual([]);
    expect(await reservedAt(fx.storeId)).toBe(10);
  });

  it("spec #1073 D3: \"Received\" with a reference bills the ticket with one UPI tender of exactly that amount; without a reference it is refused", async () => {
    const id = await picked();
    const { qr } = await showDispenseUpiQr(db, A, id, {}, at(1));

    await expect(confirmDispenseUpi(db, A, qr!.id, { refText: "" }, at(2))).rejects.toMatchObject({ code: "tender_ref_required" });
    expect((await getDispense(db, A, id, at(2))).status).toBe("picked");
    expect((await getUpiQr(db, A, qr!.id, at(2))).status).toBe("pending");

    const billed = await confirmDispenseUpi(db, A, qr!.id, { refText: UTR }, at(3));
    expect(billed.status).toBe("billed");
    expect(await db.select({ mode: receiptTenders.mode, amountPaise: receiptTenders.amountPaise, refText: receiptTenders.refText }).from(receiptTenders))
      .toEqual([{ mode: "upi", amountPaise: 12345, refText: UTR }]);
    const [invoice] = await db.select().from(invoices).where(eq(invoices.id, billed.invoiceId!));
    expect(invoice!.netPayablePaise).toBe(12345);
    expect((await getUpiQr(db, A, qr!.id, at(3))).status).toBe("confirmed");
  });

  it("spec #1073 D4: changing the discount after the QR is shown voids it; confirming the old QR is refused", async () => {
    const id = await picked();
    const { qr } = await showDispenseUpiQr(db, A, id, {}, at(1));
    const fivePercent = { kind: "percent_bps" as const, value: 500, reason: "senior citizen" };

    // The desk now holds the bill with a 5% discount: the QR drawn for the old amount is voided, and refused.
    await expect(confirmDispenseUpi(db, A, qr!.id, { refText: UTR, discount: fivePercent }, at(2))).rejects.toMatchObject({ code: "upi_qr_void" });
    expect((await getUpiQr(db, A, qr!.id, at(2))).status).toBe("voided");
    // ...and it stays refused, even sent back as it was.
    await expect(confirmDispenseUpi(db, A, qr!.id, { refText: UTR }, at(3))).rejects.toMatchObject({ code: "upi_qr_void" });

    const ticket = await getDispense(db, A, id, at(3));
    expect(ticket.status).toBe("picked");
    expect(ticket.invoiceId).toBeNull();
    // The bill as it is now gets a QR of its own.
    const again = await showDispenseUpiQr(db, A, id, { discount: fivePercent }, at(4));
    expect(again.qr!.amountPaise).toBeLessThan(12345);
  });

  it("spec #1073 D5: a walk-in cart shown a QR holds its batches so another sale cannot take the last strip; at 15 minutes the hold is released and the QR lapses", async () => {
    const { resourceId: retailId } = await withTx(db, (tx) => createStore(tx, HEAD, { code: RETAIL_PHARMACY_STORE_CODE, name: "Walk-in retail pharmacy" }));
    await ensureRole(db, "pharmacy_incharge");
    await grantPermissionToRole(db, fx.registry, "pharmacy_incharge", "pharmacy.retail.manage");
    const manager = await mkUser(db, "ph.licensee", ["pharmacy_incharge"]);
    await recordRetailLicence(db, manager.actor, {
      form20No: "RLF20-MH-PUN-1001", form21No: "RLF21-MH-PUN-1001", validFrom: "2026-01-01", validTo: "2030-12-31", pharmacistInCharge: "A. Kulkarni",
    }, MON);
    // The last strip on the walk-in shelf.
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "R-7", qtyBase: 10, resourceId: retailId, expiryDate: "2028-03-31", mrpPaise: 12345 });
    const lines = [{ medicineId: fx.med.crocin, qtyBase: 10 }];
    const customer = { existingId: fx.patient.id };

    const { qr } = await showRetailUpiQr(db, A, { draftId: newId(), patientId: fx.patient.id, lines }, at(1));
    expect(qr!.status).toBe("pending");
    expect(qr!.amountPaise).toBe(12345);
    expect(await reservedAt(retailId)).toBe(10);

    // Another sale at the counter cannot take it while the patient pays.
    await expect(sellRetail(db, docs, A, { customer, lines, tenders: [{ mode: "cash", amountPaise: 12300 }] }, undefined, at(2)))
      .rejects.toMatchObject({ code: "short_stock" });

    // Fifteen minutes on, the counter's sweep lapses the QR and puts the strip back.
    await sweepExpiredPicks(db, fx.decls, at(16));
    expect((await getUpiQr(db, A, qr!.id, at(16))).status).toBe("lapsed");
    expect(await reservedAt(retailId)).toBe(0);
    await expect(confirmRetailUpi(db, docs, A, qr!.id, { customer, lines, refText: UTR }, undefined, at(17)))
      .rejects.toMatchObject({ code: "upi_qr_lapsed" });
    const sold = await sellRetail(db, docs, A, { customer, lines, tenders: [{ mode: "cash", amountPaise: 12300 }] }, undefined, at(17));
    expect(sold.lines[0]).toMatchObject({ batchNo: "R-7", qtyBase: 10 });
  });

  it("spec #1073 D6: a split of ₹200 cash with the rest by UPI shows a QR for the rest only", async () => {
    // Two strips: ₹246.90 of medicine, ₹247.00 once cash is in the tender (0019).
    const id = await picked(20);
    const { qr } = await showDispenseUpiQr(db, A, id, { cashPaise: 20000 }, at(1));
    expect(qr!.cashPaise).toBe(20000);
    expect(qr!.amountPaise).toBe(4700);
    expect(new URL(qr!.uri).searchParams.get("am")).toBe("47.00");

    const billed = await confirmDispenseUpi(db, A, qr!.id, { refText: UTR, cashPaise: 20000 }, at(2));
    expect(billed.status).toBe("billed");
    const tenders = await db.select({ mode: receiptTenders.mode, amountPaise: receiptTenders.amountPaise }).from(receiptTenders);
    expect([...tenders].sort((a, b) => a.mode.localeCompare(b.mode))).toEqual([{ mode: "cash", amountPaise: 20000 }, { mode: "upi", amountPaise: 4700 }]);
  });

  it("spec #1073 D7: the drawer close is refused while a UPI payment is pending; the shift summary lists voided and lapsed QRs", async () => {
    const off = registerUpiDrawerGuard();
    try {
      const id = await picked();
      const ticket = await getDispense(db, A, id, at(1));
      const first = await showDispenseUpiQr(db, A, id, {}, at(1));
      await expect(beginClose(db, A, { denominations: {} }, at(2))).rejects.toMatchObject({ code: "drawer_close_held" });

      // "Change mode": voided. A second QR nobody confirms: lapsed after 15 minutes.
      await voidUpiQr(db, A, first.qr!.id, "mode_changed", at(3));
      await showDispenseUpiQr(db, A, id, {}, at(4));
      await sweepExpiredPicks(db, fx.decls, at(20));

      const shift = await myShift(db, A, at(21));
      expect(shift.upiNotConfirmed.map((q) => [q.label, q.status])).toEqual([[ticket.dispenseNo, "voided"], [ticket.dispenseNo, "lapsed"]]);
      const closed = await beginClose(db, A, { denominations: {} }, at(22));
      expect(closed.status).toBe("closed");
    } finally {
      off();
    }
  });

  it("spec #1073 D8: free medicines, a zero payable or no UPI id set show no QR", async () => {
    const id = await picked();
    // The cash part covers the whole bill: nothing is left to pay by UPI.
    expect(await showDispenseUpiQr(db, A, id, { cashPaise: 12300 }, at(1))).toEqual({ qr: null, reason: "zero_payable" });
    // No UPI id set.
    await setUpiPayee(db, { vpa: null });
    expect(await showDispenseUpiQr(db, A, id, {}, at(1))).toEqual({ qr: null, reason: "no_upi_id" });
    // Free medicines (0083): a ticket made while the pharmacy fee switch is off takes no money at all.
    await setUpiPayee(db, { vpa: VPA, payeeName: PAYEE });
    await setFeeSwitch(db, A, "pharmacy", true, MON3);
    const later = new Date(MON3.getTime() + MIN);
    const free = await picked(10, later);
    expect(await showDispenseUpiQr(db, A, free, {}, later)).toEqual({ qr: null, reason: "free" });
    // Nothing was recorded: no QR holds the drawer.
    const off = registerUpiDrawerGuard();
    try {
      expect((await beginClose(db, A, { denominations: {} }, later)).status).toBe("closed");
    } finally {
      off();
    }
  });
});
