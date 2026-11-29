import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { openSessionFor } from "../../../test/helpers/billing";
import { MON, MON2, MON3, issueRx, line, seedPharmacyBase, stockIn } from "../../../test/helpers/pharmacy";
import { mkUser, testCfg } from "../../../test/helpers/opd";
import { grantPermissionToRole } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import { pharmacyBillCorrections, pharmacyDispenses } from "../../kernel/db/schema";
import { getInvoice } from "../billing";
import { createStore } from "../materials";
import { billDispense, previewDispenseBill } from "./bill";
import { billForCorrection, correctBill } from "./bill-correction";
import { claimDispense, findAtCounter } from "./claim";
import { RETAIL_PHARMACY_STORE_CODE } from "./config";
import { pharmacyExceptionsOn } from "./exceptions";
import { handOverDispense } from "./handover";
import { enterPaperPrescription } from "./paper-rx";
import { pickDispense } from "./pick";
import { confirmSlip } from "./queue";
import { h1Register } from "./registers";
import { previewRetailSale, recordRetailLicence, sellRetail } from "./retail";
import { verifyDispense } from "./verify";
import type { HandoverInput } from "./handover";
import type { PharmacyFixture } from "../../../test/helpers/pharmacy";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { DocumentStore } from "../../kernel/documents/store";

/**
 * SPEC #1070 — the desk's half of a bill correction (the walk-in half and the seven done-means are the acceptance
 * suite's): a paper ticket's prescriber, the collected-by attendant, a doctor's e-prescription left alone, the
 * corrections table that cannot be edited, and the owner's Exceptions row.
 */
const RIGHT = "pharmacy.bills.correct";
const HEAD: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };
const HOUR = 3_600_000;
const JPEG = { mimeType: "image/jpeg", bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]) };
const docs: DocumentStore = { put: async () => {}, get: async () => Buffer.alloc(0), remove: async () => {} };
const later = (at: Date, ms: number): Date => new Date(at.getTime() + ms);

describe("bill correction at the OPD desk (spec #1070)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;
  let inCharge: { id: string; actor: Actor };

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    await openSessionFor(db, { id: fx.pharmacist.id }, 0);
    for (const role of ["pharmacy", "pharmacy_incharge"]) await grantPermissionToRole(db, fx.registry, role, RIGHT);
    inCharge = await mkUser(db, "ph.incharge.rao", ["pharmacy", "pharmacy_incharge"]);
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-1", qtyBase: 100, expiryDate: "2027-12-31" });
    await stockIn(db, fx, { itemId: fx.item.azithro, batchNo: "AZ-1", qtyBase: 30, expiryDate: "2027-12-31" });
  });
  afterEach(() => { fx.unregister(); });

  /** verify → pick → (slip) → bill → hand over a claimed ticket; returns its invoice. */
  async function through(id: string, qtyBase: number, handover: HandoverInput, slip: boolean): Promise<string> {
    await verifyDispense(db, A, fx.decls, id, { lines: [{ lineIdx: 0, qtyBase }] }, MON2);
    await pickDispense(db, A, fx.decls, id, {}, MON2);
    if (slip) await confirmSlip(db, A, id, MON2);
    const preview = await previewDispenseBill(db, A, id, MON2);
    const billed = await billDispense(db, A, id, { tenders: [{ mode: "cash", amountPaise: preview.totals.netPayablePaise }] }, MON2);
    await handOverDispense(db, A, fx.decls, id, handover, MON3);
    return billed.invoiceId!;
  }

  /** An outside doctor's paper, H1, at the desk: the no-fee pharmacy visit, the photo, the register row. */
  async function paperH1(): Promise<{ id: string; invoiceId: string }> {
    const d = await enterPaperPrescription(db, testCfg, docs, A, {
      patientId: fx.patient.id, rxDate: "2026-08-17", photo: JPEG,
      outside: { name: "Dr K. Iyer", registrationNo: "KMC-2009-1188", address: "Iyer Clinic, Camp, Pune" },
      lines: [{ itemId: fx.item.azithro, qtyBase: 3 }],
    }, MON2);
    return { id: d.id, invoiceId: await through(d.id, 3, { identity: { via: "phone_last4", value: "3210" } }, true) };
  }

  it("a paper ticket's outside prescriber is corrected by the in-charge: the register keeps the entry and shows the correction; the owner's Exceptions page lists it at ₹0", async () => {
    const { id, invoiceId } = await paperH1();
    const fix = { reason: "registration number misread", prescriber: { regNo: "KMC-2009-1183" } };
    await expect(correctBill(db, A, invoiceId, fix, later(MON3, HOUR))).rejects.toMatchObject({ code: "correction_needs_incharge" });
    const done = await correctBill(db, inCharge.actor, invoiceId, fix, later(MON3, HOUR));
    expect(done.corrections).toEqual([expect.objectContaining({ field: "prescriber_reg_no", oldValue: "KMC-2009-1188", newValue: "KMC-2009-1183", correctedByName: "ph.incharge.rao" })]);

    const [row] = (await h1Register(db, A, { from: "2026-08-17", to: "2026-08-17" })).rows;
    expect(row).toMatchObject({ prescriberRegNo: "KMC-2009-1188", corrected: { prescriberName: "Dr K. Iyer", prescriberRegNo: "KMC-2009-1183", prescriberAddress: "Iyer Clinic, Camp, Pune", by: "ph.incharge.rao" } });

    const view = await billForCorrection(db, A, (await getInvoice(db, invoiceId))!.invoice.invoiceNo, later(MON3, HOUR));
    expect(view).toMatchObject({ kind: "counter", dispenseId: id, prescriberEditable: "paper", prescriberNeedsInCharge: true, prescriber: { regNo: "KMC-2009-1183" } });
    expect(view.documentId).not.toBeNull();

    const day = await pharmacyExceptionsOn(db, "2026-08-17");
    const listed = day.rows.filter((r) => r.kind === "bill_correction");
    expect(listed).toEqual([expect.objectContaining({ paise: 0, who: "ph.incharge.rao", link: `/pharmacy/desk/${id}` })]);
    expect(listed[0]!.what).toContain("reg. no KMC-2009-1188 → KMC-2009-1183");
  });

  it("a doctor's e-prescription keeps its prescriber; the collected-by attendant's name and relation are corrected on the ticket", async () => {
    const { issued } = await issueRx(db, fx, [line({ drug: "Azee 500", medicineId: fx.med.azithro })]);
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, MON2);
    if (found.kind !== "dispense") throw new Error("no dispense");
    await claimDispense(db, A, { dispenseId: found.dispense.id, door: "rx_qr" }, MON2);
    const invoiceId = await through(found.dispense.id, 3, { identity: { via: "collected_by", who: "attendant", name: "Ravi", relation: "son" } }, false);

    await expect(correctBill(db, inCharge.actor, invoiceId, { reason: "wrong doctor", prescriber: { name: "Dr Other" } }, later(MON3, HOUR)))
      .rejects.toMatchObject({ code: "correction_not_allowed" });
    await correctBill(db, A, invoiceId, { reason: "the attendant spelt it", collector: { name: "Ravi Kumar", relation: "brother" } }, later(MON3, HOUR));
    const [d] = await db.select().from(pharmacyDispenses).where(eq(pharmacyDispenses.id, found.dispense.id));
    expect(d).toMatchObject({ collectedBy: "attendant", collectorName: "Ravi Kumar", collectorRelation: "brother" });
    const rows = await db.select().from(pharmacyBillCorrections);
    expect(rows.map((r) => [r.field, r.oldValue, r.newValue]).sort()).toEqual([["collector_name", "Ravi", "Ravi Kumar"], ["collector_relation", "son", "brother"]]);
    // One act, two fields: the same act id.
    expect(new Set(rows.map((r) => r.actId)).size).toBe(1);
    // Not a scheduled-prescriber correction: nothing for the owner.
    expect((await pharmacyExceptionsOn(db, "2026-08-17")).rows.filter((r) => r.kind === "bill_correction")).toEqual([]);
  });

  it("refuses what a correction cannot carry, and the corrections table refuses an edit or a delete", async () => {
    const { resourceId: retailId } = await withTx(db, (tx) => createStore(tx, HEAD, { code: RETAIL_PHARMACY_STORE_CODE, name: "Walk-in retail pharmacy" }));
    await grantPermissionToRole(db, fx.registry, "pharmacy_incharge", "pharmacy.retail.manage");
    await recordRetailLicence(db, inCharge.actor, { form20No: "F20-1", form21No: "F21-1", validFrom: "2026-01-01", validTo: "2030-12-31", pharmacistInCharge: "A. Rao" }, MON);
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-R", qtyBase: 50, resourceId: retailId, expiryDate: "2027-12-31" });
    const lines = [{ medicineId: fx.med.crocin, qtyBase: 10 }];
    const p = await previewRetailSale(db, A, { patientId: fx.patient.id, lines }, MON);
    const sale = await sellRetail(db, docs, A, { customer: { existingId: fx.patient.id }, lines, tenders: [{ mode: "cash", amountPaise: p.byTender!.cash.netPayablePaise }] }, undefined, MON);
    const at = later(MON, HOUR);

    await expect(correctBill(db, fx.aide.actor, sale.invoiceId, { reason: "x", remark: "y" }, at)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(correctBill(db, A, sale.invoiceId, { reason: "  ", remark: "y" }, at)).rejects.toMatchObject({ code: "reason_required" });
    await expect(correctBill(db, A, sale.invoiceId, { reason: "note", remark: "x".repeat(121) }, at)).rejects.toMatchObject({ code: "invalid_correction" });
    await expect(correctBill(db, A, sale.invoiceId, { reason: "number", phone: "12345" }, at)).rejects.toMatchObject({ code: "invalid_correction" });
    await expect(correctBill(db, A, sale.invoiceId, { reason: "no rx", prescriber: { regNo: "MMC-1" } }, at)).rejects.toMatchObject({ code: "nothing_to_correct" });
    await expect(correctBill(db, A, sale.invoiceId, { reason: "none", collector: { name: "Ravi" } }, at)).rejects.toMatchObject({ code: "nothing_to_correct" });
    await expect(correctBill(db, A, sale.invoiceId, { reason: "free", discount: { kind: "flat_paise", value: 100 } }, at)).rejects.toMatchObject({ code: "correction_not_allowed", detail: { fields: ["discount"] } });

    await correctBill(db, A, sale.invoiceId, { reason: "the patient asked", remark: "Paid by son" }, at);
    await expect(db.update(pharmacyBillCorrections).set({ newValue: "Paid by daughter" })).rejects.toThrow(/pharmacy_bill_corrections_immutable/);
    await expect(db.delete(pharmacyBillCorrections)).rejects.toThrow(/pharmacy_bill_corrections_immutable/);
    // Clearing the remark is a correction too, with the old remark kept on its row.
    await correctBill(db, A, sale.invoiceId, { reason: "not needed", remark: "" }, later(at, HOUR));
    const rows = await db.select().from(pharmacyBillCorrections);
    expect(rows.map((r) => [r.field, r.oldValue, r.newValue])).toEqual([["remark", null, "Paid by son"], ["remark", "Paid by son", null]]);
  });
});
