import { sql } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { approveRequest } from "../../kernel/approvals/decisions";
import { grantPermissionToRole, syncPermissions } from "../../kernel/auth/permissions";
import { seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { ModuleRegistry } from "../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../kernel/modules/manifests";
import {
  acceptBillDifference, acceptSupplierBill, activateVendor, addVendorDocument, applyBankChange, captureGrn, createPaymentRun, createPurchaseOrder, createSupplierBill,
  decidePurchaseOrder, matchSupplierBill, postGrn, registerItem, registerMaterialsApprovalTypes, registerVendor, requestBankChange, runGateQc, submitPurchaseOrder,
} from "../materials";
import { storesManifest } from "./manifest";
import { approveSupplierCategory, listCategories, registerStoresItem, seedStoresMasters } from "./index";
import { payingBill, payingDesk } from "./paying-reads";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1154 (Stores redesign R10, spec docs/specs/1154-stores-redesign.md: surfaces only, plus the reads a screen needs) — the
 * paying desk's two reads for the board's Paying artboard. The desk's list names where each delivery and bill belongs
 * (Stores, pharmacy) with its PO and the supplier's invoice number; `GET /stores/pay/bills/:id` is one bill as the drawer
 * shows it: amount, whether it matches its PO and receipt (each difference as numbers), GST, TDS, the MSME date, the bank
 * state, its holds and its run. Both are read-only: every number here is materials' own.
 */
describe("Stores redesign R10: the paying desk's list words and one bill's drawer read (#1154)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who;
  let head2: Who;
  let acct: Who;
  let keeper: Who;
  let owner: Who;
  let genMain: string;
  let mops: string;
  let gauze: string;

  /** 12:00 IST on 2026-11-10. */
  const NOW = new Date("2026-11-10T06:30:00.000Z");
  const DAY = 24 * 60 * 60_000;
  const at = (days: number): Date => new Date(NOW.getTime() + days * DAY);
  const dayAt = (days: number): string => at(days).toISOString().slice(0, 10);

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });

  beforeEach(async () => {
    await truncateAll(db);
    const registry = new ModuleRegistry();
    for (const m of ALL_MANIFESTS.filter((x) => x.key !== "stores")) registry.install(m);
    registry.install(storesManifest);
    await syncPermissions(db, registry);
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    const grants: Record<string, string[]> = {
      materials_head: [
        "stores.tower.read", "stores.masters.manage", "stores.holds.release", "materials.items.read", "materials.items.manage", "materials.stock.read", "materials.vendors.manage",
        "materials.po.raise", "materials.grn.capture", "materials.grn.qc", "materials.bills.manage", "materials.bills.accept_difference", "materials.payments.prepare",
        "approvals.requests.decide", "approvals.requests.read",
      ],
      accounts_officer: ["materials.bills.manage", "materials.payments.prepare", "materials.payments.record"],
      storekeeper: ["materials.stock.read", "materials.stock.issue", "materials.stock.receive", "materials.grn.capture", "materials.grn.qc"],
      owner: ["stores.holds.release", "approvals.requests.decide", "approvals.requests.read", "materials.payments.record"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    head = await mkUser(db, "stores.head", ["materials_head"]);
    head2 = await mkUser(db, "stores.head2", ["materials_head"]);
    acct = await mkUser(db, "accounts.a", ["accounts_officer"]);
    keeper = await mkUser(db, "keeper.a", ["storekeeper"]);
    owner = await mkUser(db, "the.owner", ["owner"]);
    ({ centralStoreId: genMain } = await seedStoresMasters(db, head.actor));
    const cats = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    mops = (await registerStoresItem(db, head.actor, { code: "HK-MOP-0001", name: "Wet mop refill", class: "consumable", baseUom: "piece", categoryId: cats.get("HSK")!, trackMode: "shelf", gstRateBps: 1800 })).itemId;
    // A plain materials item (no Stores tracking mode): the pharmacy side of the one book.
    gauze = (await withTx(db, (tx) => registerItem(tx, head.actor, { code: "GAUZE", name: "Gauze", class: "consumable", baseUom: "piece", batchTracked: false, gstRateBps: 500 }))).itemId;
  });

  /** A supplier with its papers, active, its bank past the change wait, approved for Housekeeping. */
  async function aVendor(code: string, msmeClass: string | null = null): Promise<string> {
    const pan = `${code.replace(/[^A-Z]/g, "").padEnd(3, "X").slice(0, 3)}CA1234A`;
    const { vendorId: v } = await withTx(db, (tx) => registerVendor(tx, head.actor, { code, legalName: `${code} Supplies`, pan, gstin: `10${pan}1Z5`, paymentTermsDays: 30, msmeClass }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, v, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, v, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, head.actor, v, at(-400)));
    const { changeId, approvalId } = await withTx(db, (tx) => requestBankChange(tx, head.actor, v, { accountNo: "123456789012", ifsc: "SBIN0000001" }));
    await approveRequest(db, owner.actor, { approvalId, note: "Verified by call-back" });
    await withTx(db, (tx) => applyBankChange(tx, head.actor, changeId, new Date()));
    await db.execute(sql`update vendors set first_payment_allowed_at = ${at(-300)} where id = ${v}`);
    await approveSupplierCategory(db, head.actor, v, (await listCategories(db)).find((c) => c.code === "HSK")!.id, at(-300));
    if (msmeClass !== null) {
      // An MSME supplier's KYC also needs its Udyam paper and activity (S5a's rule), else every bill is held "KYC incomplete".
      await withTx(db, (tx) => addVendorDocument(tx, head.actor, v, { type: "udyam", number: "UDYAM-BR-01-0000001" }));
      await db.execute(sql`update vendors set msme_activity = 'maker' where id = ${v}`);
    }
    return v;
  }

  /** An approved PO for `qty` × `rate`, `received` of them taken into the central store two days later, with the supplier's invoice no. */
  async function ordered(vendorId: string, itemId: string, qty: number, rate: number, received: number, invoiceNo: string): Promise<{ poNo: string; grnId: string }> {
    const po = await createPurchaseOrder(db, head2.actor, { vendorId, storeResourceId: genMain, lines: [{ itemId, qtyPacks: qty, ratePaise: rate }] }, { now: at(-12) });
    await submitPurchaseOrder(db, head2.actor, po.id, at(-12));
    await decidePurchaseOrder(db, head.actor, po.id, "approve", "ok", at(-12));
    const { grnId } = await withTx(db, (tx) => captureGrn(tx, keeper.actor, {
      vendorId, source: "challan", storeResourceId: genMain, purchaseOrderId: po.id, challanNo: `CH-${invoiceNo}`, challanDate: dayAt(-10), invoiceNo,
      lines: [{ itemId, uom: "piece", qtyInUom: received, unitCostPaise: rate, priceReason: { code: "other", text: "test rate" } }], now: at(-10),
    }));
    await withTx(db, (tx) => runGateQc(tx, keeper.actor, grnId));
    await withTx(db, (tx) => postGrn(tx, keeper.actor, grnId, at(-10)));
    return { poNo: po.poNo, grnId };
  }

  async function bill(vendorId: string, grnId: string, itemId: string, qty: number, rate: number, gstBps: number, no: string): Promise<string> {
    const b = await createSupplierBill(db, acct.actor, { vendorId, vendorBillNo: no, billDate: dayAt(-9), lines: [{ grnId, itemId, uom: "piece", qtyPacks: qty, ratePaise: rate, gstRateBps: gstBps }] }, { now: at(-9) });
    const m = await matchSupplierBill(db, acct.actor, b.id, at(-9));
    if (m.status === "matched") await acceptSupplierBill(db, acct.actor, b.id, at(-9));
    return b.id;
  }

  it("the desk names where each delivery and bill belongs, its PO and the supplier's invoice no.", async () => {
    const v = await aVendor("SANJIVANI");
    const stores = await ordered(v, mops, 10, 2_000, 10, "SH/2291");
    const pharmacy = await ordered(v, gauze, 20, 500, 20, "SH/2292");
    let desk = await payingDesk(db, acct.actor, NOW);
    expect(desk.toBook.map((d) => [d.no, d.source, d.invoiceNo])).toEqual([
      [desk.toBook.find((d) => d.id === stores.grnId)!.no, "stores", "SH/2291"],
      [desk.toBook.find((d) => d.id === pharmacy.grnId)!.no, "pharmacy", "SH/2292"],
    ]);

    await bill(v, stores.grnId, mops, 10, 2_000, 1800, "SH/2291");
    desk = await payingDesk(db, acct.actor, NOW);
    expect(desk.due).toHaveLength(1);
    expect(desk.due[0]).toMatchObject({ vendorBillNo: "SH/2291", source: "stores", poNo: stores.poNo, status: "accepted" });
  });

  it("one bill for the drawer: a match reads yes with its GST, no TDS table, bank checked; billed 60 for 50 received reads the difference, and a run carries it", async () => {
    const v = await aVendor("SANJIVANI", "micro");
    const fine = await ordered(v, mops, 10, 2_000, 10, "SH/2290");
    const fineId = await bill(v, fine.grnId, mops, 10, 2_000, 1800, "SH/2290");
    const a = await payingBill(db, acct.actor, fineId, NOW);
    expect(a).toMatchObject({
      vendorBillNo: "SH/2290", poNo: fine.poNo, source: "stores", status: "accepted", msme: true, totalPaise: 23_600, outstandingPaise: 23_600,
      match: { ok: true, differences: [], acceptedReason: null }, gst: { paise: 3_600, ratesBps: [1800], reverseChargeLines: 0 },
      tds: { paise: null, checked: false }, bank: { state: "checked", until: null }, holds: [], run: null,
    });
    expect(a.dueDate).not.toBeNull();

    // Billed 60 at the PO's rate for the 50 received: a difference the materials head accepts; the bill then pays after receipt.
    const short = await ordered(v, mops, 60, 2_000, 50, "SH/2291");
    const shortId = await bill(v, short.grnId, mops, 60, 2_000, 1800, "SH/2291");
    const b = await payingBill(db, acct.actor, shortId, NOW);
    expect(b.status).toBe("difference");
    expect(b.match.ok).toBe(false);
    expect(b.match.differences).toContainEqual({ item: "Wet mop refill", uom: "piece", kind: "qty_over", billed: 60, expected: 50 });
    await acceptBillDifference(db, head.actor, shortId, "Supplier's credit note for 10 is on its way", at(-8));
    const c = await payingBill(db, acct.actor, shortId, NOW);
    expect(c.match.acceptedReason).toBe("Supplier's credit note for 10 is on its way");
    expect(c.holds.map((h) => h.kind)).toContain("pay_after_grn");
    expect(c.status).toBe("on_hold");

    // The first bill on a run: in a run, and the drawer names it.
    const run = await createPaymentRun(db, acct.actor, { lines: [{ billId: fineId, payPaise: 23_600 }] }, { now: NOW });
    expect(await payingBill(db, acct.actor, fineId, NOW)).toMatchObject({ status: "in_run", run: { id: run.id, runNo: run.runNo, status: "draft" } });
  });

  it("a supplier whose bank changed a day ago reads 'cooling off' with the day the first payment is allowed", async () => {
    const v = await aVendor("BRIGHT");
    const p = await ordered(v, mops, 5, 2_000, 5, "BE/0871");
    const id = await bill(v, p.grnId, mops, 5, 2_000, 1800, "BE/0871");
    await db.execute(sql`update vendors set first_payment_allowed_at = ${at(2)} where id = ${v}`);
    expect((await payingBill(db, acct.actor, id, NOW)).bank).toEqual({ state: "cooling_off", until: at(2).toISOString() });
  });
});
