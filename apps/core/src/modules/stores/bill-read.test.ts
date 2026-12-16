import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { grantPermissionToRole, syncPermissions } from "../../kernel/auth/permissions";
import { seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { supplierBills } from "../../kernel/db/schema";
import { ModuleRegistry } from "../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../kernel/modules/manifests";
import { activateVendor, addVendorDocument, createPurchaseOrder, decidePurchaseOrder, registerMaterialsApprovalTypes, registerVendor, submitPurchaseOrder } from "../materials";
import { storesManifest } from "./manifest";
import {
  addBillPage, approveSupplierCategory, billDateOf, bookDraft, bookFromDesk, listCategories, mergeDocHeaders, parseDocumentPage, payingDesk, postStoresGrn,
  readBillPages, receiveGoods, registerStoresItem, seedStoresMasters, signStoresQc, startBillRead,
} from "./index";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { VisionReader } from "../../kernel/inference/vision";

/** #1166 (decision 0110): the bill's head as read, and booking the photo's draft from the paying desk. */
describe("the bill's head, read from the page", () => {
  it("reads a printed Indian bill date day first, and refuses a day that is not one", () => {
    expect(["07-12-2026", "7/12/26", "07.12.2026", "07-Dec-2026", "7 December 2026", "2026-12-07", "07 dec, 2026"].map(billDateOf)).toEqual(Array(7).fill("2026-12-07"));
    expect(["31-02-2026", "13/13/2026", "Dec 2026", "", "07-12-1999"].map(billDateOf)).toEqual([null, null, null, null, null]);
    expect(billDateOf(null)).toBeNull();
  });

  it("keeps the head of a bill and of a delivery note, never of a register page; each field from the first page that printed it", () => {
    const page = (pageKind: string, header: unknown) => JSON.stringify({ pageKind, header, lines: [] });
    const bill = parseDocumentPage(page("bill", { billNo: " SH/2291 ", billDate: "07-12-2026", supplier: "Sanjivani", taxable: "1,000.00", gst: "120", total: "₹ 1,120.00" }), "s1");
    expect(bill).toMatchObject({ pageKind: "bill", header: { vendorBillNo: "SH/2291", billDate: "2026-12-07", supplierName: "Sanjivani", taxablePaise: 100_000, gstPaise: 12_000, totalPaise: 112_000 } });
    const note = parseDocumentPage(page("delivery_note", { billNo: null, billDate: "8/12/26", supplier: "Sanjivani", taxable: null, gst: null, total: null }), "s2");
    expect(note).toMatchObject({ pageKind: "delivery_note", header: { vendorBillNo: null, billDate: "2026-12-08" } });
    expect(parseDocumentPage(page("register", { billNo: "X1", billDate: null, supplier: null, taxable: null, gst: null, total: null }), "s3")).toMatchObject({ header: null });
    // A reply without a header (as the bulk-add tests' pages are) reads as a page with none.
    expect(parseDocumentPage(JSON.stringify({ pageKind: "bill", lines: [] }), "s4")).toMatchObject({ header: null, lines: [] });
    const h = mergeDocHeaders([null, "header" in note ? note.header : null, "header" in bill ? bill.header : null]);
    expect(h).toEqual({ vendorBillNo: "SH/2291", billDate: "2026-12-08", supplierName: "Sanjivani", taxablePaise: 100_000, gstPaise: 12_000, totalPaise: 112_000 });
  });
});

describe("the photo's draft on the paying desk", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  const NOW = new Date("2026-12-08T06:30:00.000Z");
  const at = (m: number): Date => new Date(NOW.getTime() + m * 60_000);

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });

  it("booking a delivery whose bill was drafted from its photo books THAT draft (its number, date and rates), never a second bill", async () => {
    await truncateAll(db);
    const registry = new ModuleRegistry();
    for (const m of ALL_MANIFESTS.filter((x) => x.key !== "stores")) registry.install(m);
    registry.install(storesManifest);
    await syncPermissions(db, registry);
    await seedSodPairs(db);
    await registerMaterialsApprovalTypes(db, { type: "user", id: "seed-materials" });
    const grants: Record<string, string[]> = {
      materials_head: [
        "stores.masters.manage", "stores.grn.qc", "materials.items.read", "materials.stock.read", "materials.vendors.manage", "materials.vendors.read",
        "materials.po.raise", "materials.grn.capture", "materials.grn.qc", "materials.bills.manage", "approvals.requests.decide", "approvals.requests.read",
      ],
      storekeeper: ["materials.grn.capture", "materials.stock.read", "materials.vendors.read"],
      accounts_officer: ["materials.bills.manage", "materials.payments.prepare", "materials.payments.record", "stores.audit.read"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    const head: { actor: Actor } = await mkUser(db, "stores.head", ["materials_head"]);
    const head2: { actor: Actor } = await mkUser(db, "stores.head2", ["materials_head"]);
    const keeper: { actor: Actor } = await mkUser(db, "keeper.a", ["storekeeper"]);
    const acct: { actor: Actor } = await mkUser(db, "accounts.a", ["accounts_officer"]);
    const { centralStoreId: genMain } = await seedStoresMasters(db, head.actor);
    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    const bags = (await registerStoresItem(db, head.actor, {
      code: "HSK-BAG-0007", name: "Biomedical waste bag, yellow", class: "consumable", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "shelf", gstRateBps: 1200,
    }, at(-900))).itemId;
    const pan = "SANJH1234A";
    const { vendorId } = await withTx(db, (tx) => registerVendor(tx, head.actor, { code: "V-SANJ", legalName: "Sanjivani Hygiene Supplies", pan, gstin: `10${pan}1Z5`, paymentTermsDays: 7 }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, head.actor, vendorId, at(-800)));
    await approveSupplierCategory(db, head.actor, vendorId, cat.get("HSK")!, at(-700));
    const po = await createPurchaseOrder(db, head2.actor, { vendorId, storeResourceId: genMain, lines: [{ itemId: bags, qtyPacks: 500, ratePaise: 1300 }] }, { now: at(-600) });
    await submitPurchaseOrder(db, head2.actor, po.id, at(-599));
    await decidePurchaseOrder(db, head.actor, po.id, "approve", "ok", at(-598));

    const files = new Map<string, Buffer>();
    const reply = {
      pageKind: "bill", header: { billNo: "SH/2291", billDate: "07-12-2026", supplier: null, taxable: null, gst: null, total: null },
      lines: [{ name: "Biomedical waste bag, yellow", unit: "Nos", quantity: "500", rate: "13", gst: "12", batch: null, expiry: null, box: [300, 40, 330, 960], legible: "clear" }],
    };
    const reader: VisionReader = { provider: "gemini", model: "gemini-2.5-flash", read: async () => ({ text: JSON.stringify(reply), tokensIn: 100, tokensOut: 100 }) };
    const deps = { reader, dailyCapInr: 5000, store: { put: async (k: string, b: Buffer) => { files.set(k, b); }, get: async (k: string) => files.get(k)!, remove: async () => undefined } };
    let b = await startBillRead(db, keeper.actor, { storeId: genMain, purchaseOrderId: po.id }, at(0));
    b = await addBillPage(db, deps, keeper.actor, b.id, { name: "p1", mimeType: "image/jpeg", image: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]) }, at(1));
    b = await readBillPages(db, deps, keeper.actor, b.id, at(2));
    const r = await receiveGoods(db, keeper.actor, {
      storeId: genMain, vendorId, purchaseOrderId: po.id, challanNo: "DC/1", challanDate: "2026-12-08", billReadId: b.id,
      lines: [{ itemId: bags, uom: "piece", qtyInUom: 500, unitCostPaise: 1300, billLineId: b.lines[0]!.id }],
    }, at(3));
    await signStoresQc(db, head2.actor, r.grnId, at(4));
    await postStoresGrn(db, head2.actor, r.grnId, at(5));
    const [draft] = await db.select().from(supplierBills);

    // The desk offers the photo's number and date as the prefill.
    expect((await payingDesk(db, acct.actor, at(6))).toBook.map((x) => [x.id, x.invoiceNo, x.drafted?.billId])).toEqual([[r.grnId, "SH/2291", draft!.id]]);
    const pre = await bookDraft(db, acct.actor, "grn", r.grnId);
    expect(pre).toMatchObject({ vendorBillNo: "SH/2291", billDate: "2026-12-07", lines: [{ itemId: bags, qtyPacks: 500, ratePaise: 1300, gstRateBps: 1200 }] });
    // Booking it books that draft: still one bill, now past draft, and the delivery leaves To book.
    const booked = await bookFromDesk(db, acct.actor, { kind: "grn", id: r.grnId, vendorBillNo: "SH/2291", billDate: "2026-12-07" }, at(7));
    expect(booked.billId).toBe(draft!.id);
    const all = await db.select().from(supplierBills);
    expect(all).toHaveLength(1);
    expect((await db.select().from(supplierBills).where(eq(supplierBills.id, draft!.id)))[0]!.status).not.toBe("draft");
    expect((await payingDesk(db, acct.actor, at(8))).toBook).toEqual([]);
  });
});
