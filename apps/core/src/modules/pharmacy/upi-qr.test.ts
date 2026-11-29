import { and, eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { openSessionFor, submitCountFor } from "../../../test/helpers/billing";
import { MON, MON2, issueRx, line, seedPharmacyBase, stockIn } from "../../../test/helpers/pharmacy";
import { ensureRole, mkUser, testCfg } from "../../../test/helpers/opd";
import { grantPermissionToRole } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import { billingConfig, pharmacyUpiQrs, receiptTenders, stockReservations } from "../../kernel/db/schema";
import { balances, createStore } from "../materials";
import { billDispense, previewDispenseBill } from "./bill";
import { claimDispense, findAtCounter } from "./claim";
import { RETAIL_PHARMACY_STORE_CODE, UPI_HOLD_REF_TYPE } from "./config";
import { sweepExpiredPicks } from "./expiry";
import { pickDispense } from "./pick";
import { getDispense } from "./queue";
import { previewRetailSale, recordRetailLicence } from "./retail";
import { confirmDispenseUpi, confirmRetailUpi, getUpiQr, registerUpiDrawerGuard, showDispenseUpiQr, showRetailUpiQr, voidUpiQr } from "./upi-qr";
import { cancelDispense, declineLine, verifyDispense } from "./verify";
import type { Actor } from "@hmis/contracts";
import type { PharmacyFixture } from "../../../test/helpers/pharmacy";
import type { Db } from "../../kernel/db/client";
import type { DocumentStore } from "../../kernel/documents/store";

/**
 * Spec #1073 — the UPI QR's edges beyond the done-means checks (`acceptance/upi-qr-1073.test.ts`): the walk-in
 * "Received", a cart changed under its QR, a ticket billed or changed another way, and the window a QR spares a pick.
 */
const MIN = 60_000;
const HEAD: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };
const VPA = "demo.hospital@okaxis";
const UTR = "425512345678";
const docs: DocumentStore = { put: async () => {}, get: async () => Buffer.alloc(0), remove: async () => {} };
const at = (minutes: number): Date => new Date(MON2.getTime() + minutes * MIN);

describe("the UPI QR (spec #1073)", () => {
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
    await stockIn(db, fx, { itemId: fx.item.azithro, batchNo: "AZ-1", qtyBase: 100, expiryDate: "2027-12-31", mrpPaise: 9000 });
    await setUpiId(VPA);
  });
  afterEach(() => { fx.unregister(); });

  /** The hospital UPI id tele-call uses (0103), as billing's settings hold it; null clears it. */
  const setUpiId = async (vpa: string | null): Promise<void> => {
    await db.update(billingConfig).set({ upiVpa: vpa, upiPayeeName: vpa === null ? null : "Demo Hospital" }).where(eq(billingConfig.id, "main"));
  };

  async function picked(lines = [line({ drug: "Crocin 500", medicineId: fx.med.crocin })], qty = [10]): Promise<string> {
    const { issued } = await issueRx(db, fx, lines, { at: MON });
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, MON2);
    if (found.kind !== "dispense") throw new Error("no dispense");
    const id = found.dispense.id;
    await claimDispense(db, A, { dispenseId: id, door: "rx_qr" }, MON2);
    await verifyDispense(db, A, fx.decls, id, { lines: qty.map((q, lineIdx) => ({ lineIdx, qtyBase: q })) }, MON2);
    await pickDispense(db, A, fx.decls, id, {}, MON2);
    return id;
  }

  async function retailCounter(qtyBase = 10): Promise<string> {
    const { resourceId } = await withTx(db, (tx) => createStore(tx, HEAD, { code: RETAIL_PHARMACY_STORE_CODE, name: "Walk-in retail pharmacy" }));
    await ensureRole(db, "pharmacy_incharge");
    await grantPermissionToRole(db, fx.registry, "pharmacy_incharge", "pharmacy.retail.manage");
    const manager = await mkUser(db, "ph.licensee", ["pharmacy_incharge"]);
    await recordRetailLicence(db, manager.actor, {
      form20No: "RLF20-MH-PUN-1001", form21No: "RLF21-MH-PUN-1001", validFrom: "2026-01-01", validTo: "2030-12-31", pharmacistInCharge: "A. Kulkarni",
    }, MON);
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "R-7", qtyBase, resourceId, expiryDate: "2028-03-31", mrpPaise: 12345 });
    return resourceId;
  }

  const stockAt = async (resourceId: string): Promise<{ onHand: number; reserved: number }> => {
    const rows = await balances(db, { resourceId, itemId: fx.item.crocin });
    return { onHand: rows.reduce((n, b) => n + b.qtyOnHand, 0), reserved: rows.reduce((n, b) => n + b.qtyReserved, 0) };
  };

  it("the previews say whether a QR can be drawn: a UPI id set and a bill that is not free", async () => {
    const id = await picked();
    expect((await previewDispenseBill(db, A, id, at(1))).upiQr).toBe(true);
    await setUpiId(null);
    expect((await previewDispenseBill(db, A, id, at(1))).upiQr).toBe(false);
    await retailCounter();
    expect((await previewRetailSale(db, A, { lines: [{ medicineId: fx.med.crocin, qtyBase: 10 }] }, at(1))).upiQr).toBe(false);
  });

  it("walk-in \"Received\" sells the held cart with one UPI tender, releases the hold into the sale, and answers a retry with the same sale", async () => {
    const retailId = await retailCounter(10);
    const draftId = newId();
    const lines = [{ medicineId: fx.med.crocin, qtyBase: 10 }];
    const customer = { existingId: fx.patient.id };
    const { qr } = await showRetailUpiQr(db, A, { draftId, patientId: fx.patient.id, lines }, at(1));
    expect(qr!.label).toMatch(/^W-\d+$/);
    expect(new URL(qr!.uri).searchParams.get("tn")).toBe(`Pharmacy ${qr!.label}`);
    expect(await stockAt(retailId)).toEqual({ onHand: 10, reserved: 10 });

    const sale = await confirmRetailUpi(db, docs, A, qr!.id, { customer, lines, refText: UTR }, undefined, at(3));
    expect(sale.id).toBe(draftId);
    expect(sale.lines[0]).toMatchObject({ batchNo: "R-7", qtyBase: 10 });
    expect(await stockAt(retailId)).toEqual({ onHand: 0, reserved: 0 });
    expect(await db.select({ mode: receiptTenders.mode, amountPaise: receiptTenders.amountPaise, refText: receiptTenders.refText }).from(receiptTenders))
      .toEqual([{ mode: "upi", amountPaise: 12345, refText: UTR }]);
    expect((await getUpiQr(db, A, qr!.id, at(3))).status).toBe("confirmed");
    expect((await confirmRetailUpi(db, docs, A, qr!.id, { customer, lines, refText: UTR }, undefined, at(4))).id).toBe(draftId);
  });

  it("a walk-in cart changed under its QR is refused, the QR voided and its hold put back", async () => {
    const retailId = await retailCounter(20);
    const { qr } = await showRetailUpiQr(db, A, { draftId: newId(), lines: [{ medicineId: fx.med.crocin, qtyBase: 10 }] }, at(1));
    expect((await stockAt(retailId)).reserved).toBe(10);
    await expect(confirmRetailUpi(db, docs, A, qr!.id, {
      customer: { existingId: fx.patient.id }, lines: [{ medicineId: fx.med.crocin, qtyBase: 20 }], refText: UTR,
    }, undefined, at(2))).rejects.toMatchObject({ code: "upi_qr_void" });
    expect((await getUpiQr(db, A, qr!.id, at(2))).status).toBe("voided");
    expect((await stockAt(retailId)).reserved).toBe(0);
    expect(await db.select().from(receiptTenders)).toEqual([]);
  });

  it("showing the cart's QR again voids the first and holds the cart once", async () => {
    const retailId = await retailCounter(20);
    const draftId = newId();
    const lines = [{ medicineId: fx.med.crocin, qtyBase: 10 }];
    const first = await showRetailUpiQr(db, A, { draftId, lines }, at(1));
    const second = await showRetailUpiQr(db, A, { draftId, lines }, at(2));
    expect((await getUpiQr(db, A, first.qr!.id, at(2))).status).toBe("voided");
    expect(second.qr!.status).toBe("pending");
    expect((await stockAt(retailId)).reserved).toBe(10);
    expect(await db.select().from(stockReservations).where(and(eq(stockReservations.refType, UPI_HOLD_REF_TYPE), eq(stockReservations.status, "held"))))
      .toHaveLength(1);
  });

  it("a ticket billed another way voids its waiting QR, and the drawer may close", async () => {
    const off = registerUpiDrawerGuard();
    try {
      const id = await picked();
      const ticket = await getDispense(db, A, id, at(1));
      const { qr } = await showDispenseUpiQr(db, A, id, {}, at(1));
      await expect(submitCountFor(db, { id: A.id }, {}, at(2))).rejects.toMatchObject({
        code: "drawer_close_held", message: expect.stringContaining(ticket.dispenseNo!),
      });
      const p = await previewDispenseBill(db, A, id, at(2), { tender: "cash" });
      await billDispense(db, A, id, { tenders: [{ mode: "cash", amountPaise: p.byTender.cash.netPayablePaise }] }, at(2));
      const view = await getUpiQr(db, A, qr!.id, at(2));
      expect(view).toMatchObject({ status: "voided", closeReason: "billed_otherwise", qr: [] });
      await expect(confirmDispenseUpi(db, A, qr!.id, { refText: UTR }, at(3))).rejects.toMatchObject({ code: "upi_qr_void" });
      // The ₹123 taken is counted in the drawer: nothing holds the close now.
      expect((await submitCountFor(db, { id: A.id }, { "10000": 1, "2000": 1, "200": 1, "100": 1 }, at(4))).status).toBe("closed");
    } finally {
      off();
    }
  });

  it("a line declined, or the ticket cancelled, voids the QR drawn for the old bill", async () => {
    const two = await picked([line({ drug: "Crocin 500", medicineId: fx.med.crocin }), line({ drug: "Azee 500", medicineId: fx.med.azithro })], [10, 3]);
    const first = await showDispenseUpiQr(db, A, two, {}, at(1));
    await declineLine(db, A, fx.decls, two, 1, "the patient has it at home", at(2));
    expect((await getUpiQr(db, A, first.qr!.id, at(2))).closeReason).toBe("bill_changed");
    const second = await showDispenseUpiQr(db, A, two, {}, at(3));
    expect(second.qr!.amountPaise).toBe(12345);
    await cancelDispense(db, A, fx.decls, two, "the patient left", at(4));
    expect((await getUpiQr(db, A, second.qr!.id, at(4))).closeReason).toBe("ticket_cancelled");
  });

  it("a QR spares the pick for 15 minutes from the QR and no longer: then it lapses and the ticket is swept", async () => {
    const id = await picked();
    const { qr } = await showDispenseUpiQr(db, A, id, {}, at(25));
    expect((await sweepExpiredPicks(db, fx.decls, at(39))).cancelled).toEqual([]);
    expect((await sweepExpiredPicks(db, fx.decls, at(41))).cancelled).toEqual([id]);
    expect((await getUpiQr(db, A, qr!.id, at(41))).status).toBe("lapsed");
    await expect(confirmDispenseUpi(db, A, qr!.id, { refText: UTR }, at(42))).rejects.toMatchObject({ code: "upi_qr_lapsed" });
  });

  it("\"Change mode\" voids a waiting QR; voiding it again changes nothing", async () => {
    const id = await picked();
    const { qr } = await showDispenseUpiQr(db, A, id, {}, at(1));
    expect((await voidUpiQr(db, A, qr!.id, "mode_changed", at(2))).status).toBe("voided");
    const again = await voidUpiQr(db, A, qr!.id, "bill_changed", at(3));
    expect(again.closeReason).toBe("mode_changed");
    const [row] = await db.select().from(pharmacyUpiQrs).where(eq(pharmacyUpiQrs.id, qr!.id));
    expect(row!.closedBy).toBe(A.id);
  });
});
