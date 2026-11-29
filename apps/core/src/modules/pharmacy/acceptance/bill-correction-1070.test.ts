import { and, eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { openSessionFor } from "../../../../test/helpers/billing";
import { MON, MON2, MON3, issueRx, line, seedPharmacyBase, stockIn } from "../../../../test/helpers/pharmacy";
import { mkUser, testCfg } from "../../../../test/helpers/opd";
import { grantPermissionToRole } from "../../../kernel/auth/permissions";
import { withTx } from "../../../kernel/db/client";
import { notifications, pharmacyBillCorrections, pharmacyRegH1, pharmacyRetailSaleLines } from "../../../kernel/db/schema";
import { getInvoice } from "../../billing";
import { createStore } from "../../materials";
import { billDispense, previewDispenseBill } from "../bill";
import { claimDispense, findAtCounter } from "../claim";
import { PHARMACY_BILL_TEMPLATE, RETAIL_PHARMACY_STORE_CODE } from "../config";
import { handOverDispense } from "../handover";
import { correctBill, recordPharmacistRegistration } from "../index";
import { pickDispense } from "../pick";
import { dispensePaper } from "../print";
import { h1Register } from "../registers";
import { getRetailSale, previewRetailSale, recordRetailLicence, sellRetail } from "../retail";
import { verifyDispense } from "../verify";
import type { RetailSaleInput, RetailSaleView } from "../retail";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";
import type { DocumentStore } from "../../../kernel/documents/store";

/**
 * ACCEPTANCE — issue #1070, spec docs/specs/1070-pharmacy-bill-correction.md (owner APPROVED 2026-11-29): a posted
 * pharmacy bill's non-money details (the outside prescriber, the collector, a remark, the phone of its message) are
 * corrected without cancelling it. Money, lines, tax, tender and the patient never change; the registers stay as
 * written and a correction is an appended row. The screens' half (the register's mark, the reprint) is the web's:
 * apps/web/src/screens/acceptance/bill-correction-1070.test.tsx.
 *
 * Every act is stamped from the fixture's Monday (2026-08-17, IST) and every call is given its `now`, so the
 * 30-day window is measured between two pinned instants, never against the wall clock.
 */
const RIGHT = "pharmacy.bills.correct";
const HEAD: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };
const DAY_MS = 86_400_000;
const docs: DocumentStore = { put: async () => {}, get: async () => Buffer.alloc(0), remove: async () => {} };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const RX = {
  prescriberName: "Dr R. Joshi", prescriberRegNo: "MMC-2011-04417", prescriberAddress: "Joshi Clinic, FC Road, Pune",
  rxDate: "2026-08-16", photo: { mimeType: "image/jpeg", bytes: JPEG },
};
const LICENCE = {
  form20No: "RLF20-MH-PUN-1001", form21No: "RLF21-MH-PUN-1001", validFrom: "2026-01-01", validTo: "2030-12-31",
  pharmacistInCharge: "A. Kulkarni",
};
const after = (from: Date, ms: number): Date => new Date(from.getTime() + ms);

describe("correct a posted pharmacy bill without cancelling it (spec #1070)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;
  /** The pharmacist in charge: holds `pharmacy` and `pharmacy_incharge`, and sold nothing. */
  let inCharge: { id: string; actor: Actor };

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    await openSessionFor(db, { id: fx.pharmacist.id }, 0);
    const { resourceId: retailId } = await withTx(db, (tx) => createStore(tx, HEAD, { code: RETAIL_PHARMACY_STORE_CODE, name: "Walk-in retail pharmacy" }));
    for (const role of ["pharmacy", "pharmacy_incharge"]) await grantPermissionToRole(db, fx.registry, role, RIGHT);
    await grantPermissionToRole(db, fx.registry, "pharmacy_incharge", "pharmacy.retail.manage");
    inCharge = await mkUser(db, "ph.incharge.rao", ["pharmacy", "pharmacy_incharge"]);
    await recordRetailLicence(db, inCharge.actor, LICENCE, MON);
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-R", qtyBase: 200, resourceId: retailId, expiryDate: "2027-12-31" });
    await stockIn(db, fx, { itemId: fx.item.azithro, batchNo: "AZ-R", qtyBase: 60, resourceId: retailId, expiryDate: "2027-12-31" });
  });
  afterEach(() => { fx.unregister(); });

  /** A walk-in sale at `at`, paid in cash: Crocin (OTC) unless `h1`, with the outside prescription when given. */
  async function sold(seller: Actor, opts: { h1?: boolean; rx?: boolean; at?: Date } = {}): Promise<RetailSaleView> {
    const at = opts.at ?? MON;
    const lines: RetailSaleInput["lines"] = [{ medicineId: opts.h1 === true ? fx.med.azithro : fx.med.crocin, qtyBase: opts.h1 === true ? 3 : 10 }];
    const p = await previewRetailSale(db, seller, { patientId: fx.patient.id, lines }, at);
    return sellRetail(db, docs, seller, {
      customer: { existingId: fx.patient.id }, lines, tenders: [{ mode: "cash", amountPaise: p.byTender!.cash.netPayablePaise }],
      ...(opts.rx === true || opts.h1 === true ? { prescription: RX } : {}),
    }, undefined, at);
  }

  const correctionsOf = (invoiceId: string) =>
    db.select().from(pharmacyBillCorrections).where(eq(pharmacyBillCorrections.invoiceId, invoiceId));

  it("spec #1070 D1: correcting a walk-in sale's prescriber registration number leaves the invoice, its lines, totals and tax unchanged and writes one correction row with old, new, reason and who", async () => {
    const sale = await sold(A, { rx: true });
    const invoiceBefore = await getInvoice(db, sale.invoiceId);
    const linesBefore = await db.select().from(pharmacyRetailSaleLines).where(eq(pharmacyRetailSaleLines.saleId, sale.id));

    await correctBill(db, A, sale.invoiceId, { reason: "registration number misread from the slip", prescriber: { regNo: "MMC-2011-04471" } }, after(MON, 3_600_000));

    expect(await getInvoice(db, sale.invoiceId)).toEqual(invoiceBefore);
    expect(await db.select().from(pharmacyRetailSaleLines).where(eq(pharmacyRetailSaleLines.saleId, sale.id))).toEqual(linesBefore);
    const rows = await correctionsOf(sale.invoiceId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      field: "prescriber_reg_no", oldValue: "MMC-2011-04417", newValue: "MMC-2011-04471",
      reason: "registration number misread from the slip", correctedBy: fx.pharmacist.id,
    });
    expect((await getRetailSale(db, A, sale.id)).prescription?.prescriberRegNo).toBe("MMC-2011-04471");
  });

  it("spec #1070 D2: changing an amount, a line, the patient or the tender through the correction route is refused", async () => {
    const sale = await sold(A, { rx: true });
    const invoiceBefore = await getInvoice(db, sale.invoiceId);
    const other = await mkUser(db, "someone.else", []);
    const asks: Record<string, unknown>[] = [
      { reason: "wrong amount", amountPaise: 100 },
      { reason: "wrong line", lines: [{ lineIdx: 0, qtyBase: 5 }] },
      { reason: "wrong patient", patientId: other.id },
      { reason: "paid by UPI", tenders: [{ mode: "upi", amountPaise: sale.netPaise }] },
    ];
    for (const ask of asks) {
      await expect(correctBill(db, A, sale.invoiceId, ask as never, after(MON, 3_600_000))).rejects.toMatchObject({ code: "correction_not_allowed" });
    }
    expect(await getInvoice(db, sale.invoiceId)).toEqual(invoiceBefore);
    expect(await correctionsOf(sale.invoiceId)).toHaveLength(0);
  });

  it("spec #1070 D3: on a Schedule H1 sale the pharmacy_reg_h1 row is unchanged, and the register read shows the corrected prescriber with the correction mark", async () => {
    const sale = await sold(A, { h1: true });
    const registerBefore = await db.select().from(pharmacyRegH1);
    expect(registerBefore).toHaveLength(1);

    await correctBill(db, inCharge.actor, sale.invoiceId, { reason: "registration number misread from the slip", prescriber: { regNo: "MMC-2011-04471" } }, after(MON, DAY_MS));

    expect(await db.select().from(pharmacyRegH1)).toEqual(registerBefore);
    const reg = await h1Register(db, A, { from: "2026-08-17", to: "2026-08-17" });
    expect(reg.rows).toHaveLength(1);
    const row = reg.rows[0]!;
    // The entry as written, and the correction beside it: the new value, when and by whom.
    expect(row.prescriberRegNo).toBe("MMC-2011-04417");
    expect(row.corrected).toMatchObject({
      prescriberName: "Dr R. Joshi", prescriberRegNo: "MMC-2011-04471", prescriberAddress: "Joshi Clinic, FC Road, Pune",
      on: after(MON, DAY_MS).toISOString(), by: "ph.incharge.rao",
    });
  });

  it("spec #1070 D4: the seller of an H1 sale cannot correct its prescriber; the in-charge can", async () => {
    const sale = await sold(A, { h1: true });
    const fix = { reason: "registration number misread from the slip", prescriber: { regNo: "MMC-2011-04471" } };
    await expect(correctBill(db, A, sale.invoiceId, fix, after(MON, 3_600_000))).rejects.toMatchObject({ code: "correction_needs_incharge" });
    expect(await correctionsOf(sale.invoiceId)).toHaveLength(0);

    // An in-charge who sold it may not correct it either: a second in-charge does.
    await withTx(db, (tx) => recordPharmacistRegistration(tx, fx.incharge.actor, {
      userId: inCharge.id, council: "Maharashtra State Pharmacy Council", registrationNo: "MSPC-654321", validUntil: null,
    }, MON));
    await openSessionFor(db, { id: inCharge.id }, 0);
    const ownSale = await sold(inCharge.actor, { h1: true, at: MON2 });
    await expect(correctBill(db, inCharge.actor, ownSale.invoiceId, fix, after(MON2, 3_600_000))).rejects.toMatchObject({ code: "correction_needs_incharge" });

    await correctBill(db, inCharge.actor, sale.invoiceId, fix, after(MON, 3_600_000));
    expect(await correctionsOf(sale.invoiceId)).toHaveLength(1);
    const second = await mkUser(db, "ph.incharge.two", ["pharmacy", "pharmacy_incharge"]);
    await correctBill(db, second.actor, ownSale.invoiceId, fix, after(MON2, 3_600_000));
    expect(await correctionsOf(ownSale.invoiceId)).toHaveLength(1);
  });

  it("spec #1070 D5: a correction 31 days after the bill answers correction_window_closed", async () => {
    const sale = await sold(A, { rx: true });
    await expect(correctBill(db, A, sale.invoiceId, { reason: "the patient asked for a note", remark: "Paid by son" }, after(MON, 31 * DAY_MS)))
      .rejects.toMatchObject({ code: "correction_window_closed" });
    expect(await correctionsOf(sale.invoiceId)).toHaveLength(0);
    // Inside the 30 days it is taken.
    await correctBill(db, A, sale.invoiceId, { reason: "the patient asked for a note", remark: "Paid by son" }, after(MON, 29 * DAY_MS));
    expect(await correctionsOf(sale.invoiceId)).toHaveLength(1);
  });

  it("spec #1070 D6: the reprint carries the corrected value and \"Corrected copy\"", async () => {
    // The OPD desk's bill, printed by the server.
    const { issued } = await issueRx(db, fx, [line({ drug: "Crocin 500", medicineId: fx.med.crocin })]);
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-1", qtyBase: 100, expiryDate: "2027-12-31", at: MON });
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, MON2);
    if (found.kind !== "dispense") throw new Error("no dispense");
    const id = found.dispense.id;
    await claimDispense(db, A, { dispenseId: id, door: "rx_qr" }, MON2);
    await verifyDispense(db, A, fx.decls, id, { lines: [{ lineIdx: 0, qtyBase: 10 }] }, MON2);
    await pickDispense(db, A, fx.decls, id, {}, MON2);
    const preview = await previewDispenseBill(db, A, id, MON2);
    const billed = await billDispense(db, A, id, { tenders: [{ mode: "cash", amountPaise: preview.totals.netPayablePaise }] }, MON2);
    await handOverDispense(db, A, fx.decls, id, {}, MON3);
    const first = (await dispensePaper(db, A, id, MON3, ["pharmacy_bill"])).html;
    expect(first).not.toContain("Corrected copy");

    await correctBill(db, A, billed.invoiceId!, { reason: "the patient asked for a note", remark: "Collected for Asha by her son" }, after(MON3, 3_600_000));
    const reprint = (await dispensePaper(db, A, id, after(MON3, 7_200_000), ["pharmacy_bill"])).html;
    expect(reprint).toContain("Collected for Asha by her son");
    expect(reprint).toContain("Corrected copy / संशोधित प्रति");
    expect(reprint).toContain("17 Aug 2026");

    // The walk-in bill, printed by the counter from the sale: the corrected prescriber and the correction's date.
    const sale = await sold(A, { rx: true });
    await correctBill(db, A, sale.invoiceId, { reason: "registration number misread from the slip", prescriber: { regNo: "MMC-2011-04471" } }, after(MON, DAY_MS));
    const view = await getRetailSale(db, A, sale.id);
    expect(view.prescription?.prescriberRegNo).toBe("MMC-2011-04471");
    expect(view.correctedAt).toBe(after(MON, DAY_MS).toISOString());
  });

  it("spec #1070 D7: changing the phone queues exactly one bill message to the new number", async () => {
    const sale = await sold(A);
    const toBill = and(eq(notifications.refType, "invoice"), eq(notifications.refId, sale.invoiceId));
    const before = await db.select().from(notifications).where(toBill);

    await correctBill(db, A, sale.invoiceId, { reason: "the patient gave a new number", phone: "9822012345" }, after(MON, 3_600_000));
    const queued = (await db.select().from(notifications).where(toBill)).filter((n) => !before.some((b) => b.id === n.id));
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ templateKey: PHARMACY_BILL_TEMPLATE, toPhone: "9822012345", patientId: fx.patient.id });

    // The same number again is nothing to correct, and sends nothing more.
    await expect(correctBill(db, A, sale.invoiceId, { reason: "the patient gave a new number", phone: "9822012345" }, after(MON, 7_200_000)))
      .rejects.toMatchObject({ code: "nothing_to_correct" });
    expect((await db.select().from(notifications).where(toBill)).filter((n) => !before.some((b) => b.id === n.id))).toHaveLength(1);
  });
});
