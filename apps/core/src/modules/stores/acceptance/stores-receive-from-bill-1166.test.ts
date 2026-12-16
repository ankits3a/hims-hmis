import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../../test/helpers/opd";
import { grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { SodViolationError, seedSodPairs } from "../../../kernel/auth/sod";
import { setHalt } from "../../../kernel/copilot/halt";
import { withTx } from "../../../kernel/db/client";
import { alerts, copilotAsks, events, grns, stockLedger, storesBillReads, supplierBills } from "../../../kernel/db/schema";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../../kernel/modules/manifests";
import {
  MaterialsError, activateVendor, addVendorDocument, balances, billDraftFromGrn, createPurchaseOrder, createSupplierBill, decidePurchaseOrder,
  getSupplierBill, registerMaterialsApprovalTypes, registerVendor, submitPurchaseOrder,
} from "../../materials";
import { storesManifest } from "../manifest";
import {
  StoresError, addBillPage, approveSupplierCategory, billPageImage, billReadSetup, getBillRead, listCategories, payingDesk, postStoresGrn,
  readBillPages, receiveGoods, registerStoresItem, seedStoresMasters, signStoresQc, startBillRead,
} from "../index";
import type { Actor, WireBillRead } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";
import type { DocumentStore } from "../../../kernel/documents/store";
import type { VisionReader } from "../../../kernel/inference/vision";
import type { BillReadDeps, GoodsInInput } from "../index";

/**
 * ACCEPTANCE — issue #1166, spec docs/specs/1166-stores-receive-from-bill.md (owner APPROVED 2026-12-16, decision 0110):
 * Receive goods fills its lines from a photo of the supplier's bill; the counted quantity is never filled by the reader;
 * when the receipt posts, the same reading drafts one supplier bill for accounts. The server halves of D1–D6 are here;
 * the screen's halves of D2, D6 and D7: apps/web/src/screens/acceptance/stores-receive-from-bill-1166.test.tsx.
 *
 * The vision provider is a test double (no network). Every intent is handed the clock it runs on.
 */
describe("Stores: Receive goods filled from the bill's photo (spec #1166)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who; // approves the orders
  let head2: Who; // raises the orders, checks and posts the receipts (may book bills)
  let keeper: Who; // receives
  let acct: Who; // books bills
  let genMain: string;
  let bags: string;
  let sanitiser: string;
  let mopOther: string;
  let mop: string;
  let vendorId: string;
  let files: Map<string, Buffer>;
  let store: DocumentStore;

  /** 12:00 IST on 2026-12-08. */
  const NOW = new Date("2026-12-08T06:30:00.000Z");
  const at = (m: number): Date => new Date(NOW.getTime() + m * 60_000);
  const MODEL = "gemini-2.5-flash";
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
  const JPEG2 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 9)]);

  /** The supplier's bill as the model reads it: three lines and the head. */
  const BILL = (billNo: string | null = "SH/2291", pageKind = "bill") => ({
    pageKind,
    header: { billNo, billDate: "07-12-2026", supplier: "Sanjivani Hygiene Supplies", taxable: "20,520.00", gst: "2,822.40", total: "23,342.40" },
    lines: [
      { name: "Biomedical waste bag, yellow", unit: "Nos", quantity: "500", rate: "13.00", gst: "12", batch: null, expiry: null, box: [300, 40, 330, 960], legible: "clear" },
      { name: "Hand sanitiser 500 ml", unit: "bottles", quantity: "60", rate: "168.00", gst: "18", batch: "B2231", expiry: "03/2028", box: [340, 40, 370, 960], legible: "clear" },
      { name: "Wet mop refil", unit: "Nos", quantity: "40", rate: "45", gst: "12", batch: null, expiry: null, box: [380, 40, 410, 960], legible: "unsure" },
    ],
  });

  type Stub = VisionReader & { calls: number };
  function reader(reply: unknown): Stub {
    const r: Stub = {
      provider: "gemini", model: MODEL, calls: 0,
      read: async () => { r.calls += 1; return { text: JSON.stringify(reply), tokensIn: 1800, tokensOut: 900 }; },
    };
    return r;
  }
  const deps = (r: VisionReader | null, dailyCapInr = 5000): BillReadDeps => ({ store, reader: r, dailyCapInr });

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
        "stores.masters.manage", "stores.grn.qc", "stores.audit.read", "materials.items.read", "materials.stock.read", "materials.vendors.manage",
        "materials.vendors.read", "materials.po.raise", "materials.grn.capture", "materials.grn.qc", "materials.bills.manage", "approvals.requests.decide",
        "approvals.requests.read",
      ],
      storekeeper: ["materials.grn.capture", "materials.stock.read", "materials.vendors.read"],
      accounts_officer: ["materials.bills.manage", "materials.payments.prepare", "materials.payments.record", "stores.audit.read"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    head = await mkUser(db, "stores.head", ["materials_head"]);
    head2 = await mkUser(db, "stores.head2", ["materials_head"]);
    keeper = await mkUser(db, "keeper.a", ["storekeeper"]);
    acct = await mkUser(db, "accounts.a", ["accounts_officer"]);
    ({ centralStoreId: genMain } = await seedStoresMasters(db, head.actor));
    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    const item = async (code: string, name: string, baseUom: string, gst: number): Promise<string> =>
      (await registerStoresItem(db, head.actor, { code, name, class: "consumable", baseUom, categoryId: cat.get("HSK")!, trackMode: "shelf", gstRateBps: gst }, at(-900))).itemId;
    bags = await item("HSK-BAG-0007", "Biomedical waste bag, yellow", "piece", 1200);
    sanitiser = await item("HSK-SAN-0003", "Hand sanitiser 500 ml", "bottle", 1800);
    // Two mops a near spelling could be: the order carries the second, so the bill's "Wet mop refil" is that one.
    mopOther = await item("HSK-MOP-0001", "Wet mop refills", "piece", 1200);
    mop = await item("HSK-MOP-0009", "Wet mop refill", "piece", 1200);
    const pan = "SANJH1234A";
    ({ vendorId } = await withTx(db, (tx) => registerVendor(tx, head.actor, { code: "V-SANJ", legalName: "Sanjivani Hygiene Supplies", pan, gstin: `10${pan}1Z5`, paymentTermsDays: 7 })));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, vendorId, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, head.actor, vendorId, at(-800)));
    await approveSupplierCategory(db, head.actor, vendorId, cat.get("HSK")!, at(-700));
    files = new Map();
    store = {
      put: async (k, b) => { files.set(k, b); },
      get: async (k) => { const b = files.get(k); if (b === undefined) throw new Error(`no ${k}`); return b; },
      remove: async (k) => { files.delete(k); },
    };
  });

  /* ─────────────────────────────── helpers ─────────────────────────────── */

  async function refusal(p: Promise<unknown>): Promise<string> {
    try { await p; } catch (e) {
      if (e instanceof StoresError || e instanceof MaterialsError) return e.code;
      if (e instanceof SodViolationError) return `sod:${e.pairKey}`;
      throw e;
    }
    throw new Error("expected a refusal");
  }
  /** An approved order (raised by head2, approved by head) for the three items, into the central store. */
  async function anOrder(): Promise<string> {
    const po = await createPurchaseOrder(db, head2.actor, {
      vendorId, storeResourceId: genMain,
      lines: [{ itemId: bags, qtyPacks: 500, ratePaise: 1300 }, { itemId: sanitiser, qtyPacks: 60, ratePaise: 16_000 }, { itemId: mop, qtyPacks: 40, ratePaise: 4500 }],
    }, { now: at(-600) });
    await submitPurchaseOrder(db, head2.actor, po.id, at(-599));
    await decidePurchaseOrder(db, head.actor, po.id, "approve", "ok", at(-598));
    return po.id;
  }
  /** The keeper photographs the bill against the order and the reader reads it. */
  async function readBill(poId: string, reply: unknown, image = JPEG): Promise<WireBillRead> {
    const r = reader(reply);
    let b = await startBillRead(db, keeper.actor, { storeId: genMain, purchaseOrderId: poId }, at(0));
    b = await addBillPage(db, deps(r), keeper.actor, b.id, { name: "Bill page 1", mimeType: "image/jpeg", image }, at(1));
    return readBillPages(db, deps(r), keeper.actor, b.id, at(2));
  }
  const lineOf = (b: WireBillRead, name: string) => {
    const l = b.lines.find((x) => x.name === name);
    if (l === undefined) throw new Error(`no line ${name}`);
    return l;
  };
  /** What the keeper saves: the counts they typed (the bill's figures are never the count), each line named by its bill line. */
  const save = (poId: string, b: WireBillRead | null, counts: { bags: number; sanitiser: number; mop: number }, reason = true): GoodsInInput => ({
    storeId: genMain, vendorId, purchaseOrderId: poId, challanNo: `DC/${String(Math.random()).slice(2, 8)}`, challanDate: "2026-12-08", invoiceNo: b?.header.vendorBillNo ?? null,
    billReadId: b?.id ?? null,
    lines: [
      { itemId: bags, uom: "piece", qtyInUom: counts.bags, unitCostPaise: 1300, billLineId: b === null ? null : lineOf(b, "Biomedical waste bag, yellow").id },
      {
        itemId: sanitiser, uom: "bottle", qtyInUom: counts.sanitiser, unitCostPaise: 16_800, billLineId: b === null ? null : lineOf(b, "Hand sanitiser 500 ml").id,
        priceReason: reason ? { code: "mrp_revised", text: null } : null,
      },
      { itemId: mop, uom: "piece", qtyInUom: counts.mop, unitCostPaise: 4500, billLineId: b === null ? null : lineOf(b, "Wet mop refil").id },
    ],
  });
  /** The second person checks and posts. */
  async function checkAndPost(grnId: string, m = 10): Promise<void> {
    await signStoresQc(db, head2.actor, grnId, at(m));
    await postStoresGrn(db, head2.actor, grnId, at(m + 1));
  }
  const billsOf = async (grnId: string) => {
    const all = await db.select().from(supplierBills);
    const out = [];
    for (const b of all) { const v = await getSupplierBill(db, acct.actor, b.id); if (v.lines.some((l) => l.grnId === grnId)) out.push(v); }
    return out;
  };
  const noticesTo = async (userId: string) => (await db.select().from(alerts).where(eq(alerts.userId, userId))).filter((a) => a.kind === "stores.bill_not_drafted");

  /* ─────────────────────────────── D1 ─────────────────────────────── */

  it("spec #1166 D1: a bill photo against a PO fills one review line per billed line, matched to the PO's items where named, each with its source crop", async () => {
    const poId = await anOrder();
    const b = await readBill(poId, BILL());
    expect(b.purchaseOrderId).toBe(poId);
    // One line per billed line, in the bill's order, each with the quantity the bill says was sent.
    expect(b.lines.map((l) => [l.name, l.qty, l.ratePaise, l.gstRateBps])).toEqual([
      ["Biomedical waste bag, yellow", 500, 1300, 1200], ["Hand sanitiser 500 ml", 60, 16_800, 1800], ["Wet mop refil", 40, 4500, 1200],
    ]);
    // Matched to the order's items: a name, a name, and the near spelling to the mop THE ORDER carries (not the other).
    const ids = b.lines.map((l) => (l.match.kind === "matched" || l.match.kind === "likely" ? l.match.itemId : null));
    expect(ids).toEqual([bags, sanitiser, mop]);
    expect(ids).not.toContain(mopOther);
    expect(lineOf(b, "Wet mop refil").match.kind).toBe("likely");
    expect(lineOf(b, "Hand sanitiser 500 ml")).toMatchObject({ batchNo: "B2231", expiry: "03/2028", unit: "bottles" });
    // Each line carries its crop: the page it came from and its box on that page; the page is kept and served back.
    const page = b.sources.find((s) => s.kind === "photo")!;
    expect(page).toMatchObject({ status: "read", pageKind: "bill", lines: 3 });
    for (const l of b.lines) {
      expect(l.sourceId).toBe(page.id);
      expect(l.box).not.toBeNull();
    }
    expect(lineOf(b, "Biomedical waste bag, yellow").box).toEqual({ x: 0.04, y: 0.3, w: 0.92, h: 0.03 });
    const img = await billPageImage(db, store, keeper.actor, b.id, page.id);
    expect(img.image.equals(JPEG)).toBe(true);
    expect([...files.keys()]).toEqual([expect.stringMatching(new RegExp(`^stores-bill/2026/12/${b.id}/${page.id}\\.jpg$`))]);
    // The bill's head, as read.
    expect(b.header).toEqual({
      vendorBillNo: "SH/2291", billDate: "2026-12-07", supplierName: "Sanjivani Hygiene Supplies", taxablePaise: 2_052_000, gstPaise: 282_240, totalPaise: 2_334_240,
    });
    // One page, one metered call under the reader's own intent.
    expect((await db.select().from(copilotAsks).where(eq(copilotAsks.intent, "stores.bill_read")))).toHaveLength(1);
  });

  /* ─────────────────────────────── D2 ─────────────────────────────── */

  it("spec #1166 D2: the reader never fills Counted — the reading carries the bill's quantity only, and the receipt takes the person's count", async () => {
    const poId = await anOrder();
    const b = await readBill(poId, BILL());
    // Nothing in the reading is a count: the bill's quantity is `qty` (what was sent), and there is no counted field.
    for (const l of b.lines) expect(Object.keys(l).filter((k) => /count/i.test(k))).toEqual([]);
    expect(Object.keys(b).filter((k) => /count/i.test(k))).toEqual([]);
    // The keeper counted 50 sanitisers where the bill says 60: the receipt holds 50, never the bill's 60.
    const r = await receiveGoods(db, keeper.actor, save(poId, b, { bags: 500, sanitiser: 50, mop: 40 }), at(5));
    const [g] = await db.select().from(grns).where(eq(grns.id, r.grnId));
    expect(g!.status).toBe("gate_qc");
    const view = await getBillRead(db, keeper.actor, b.id);
    expect(lineOf(view, "Hand sanitiser 500 ml").qty).toBe(60);
    await checkAndPost(r.grnId);
    const on = async (itemId: string): Promise<number> => (await balances(db, { resourceId: genMain, itemId })).reduce((s, x) => s + Number(x.qtyOnHand), 0);
    expect(await on(sanitiser)).toBe(50);
  });

  /* ─────────────────────────────── D3 ─────────────────────────────── */

  it("spec #1166 D3: nothing is written before Save, and Save goes through receiveGoods with every existing check unchanged", async () => {
    // Last month's sanitiser came at ₹160 (typed, no bill read): the 2 % rule compares today's ₹168 with it.
    const before = await anOrder();
    const last = await receiveGoods(db, keeper.actor, {
      storeId: genMain, vendorId, purchaseOrderId: before, challanNo: "DC/0900", challanDate: "2026-11-08",
      lines: [{ itemId: sanitiser, uom: "bottle", qtyInUom: 10, unitCostPaise: 16_000 }],
    }, at(-500));
    await checkAndPost(last.grnId, -490);
    const lastNo = (await db.select().from(grns)).map((g) => g.id);
    const ledgerBefore = (await db.select().from(stockLedger)).length;
    const poId = await anOrder();
    const b = await readBill(poId, BILL());
    // Read and reviewed: no receipt, no stock, no bill, no capture act.
    const captureActs = async () => (await db.select().from(events).where(eq(events.name, "stores.act_recorded")))
      .filter((e) => (e.payload as { act: string }).act === "grn_capture");
    const fresh = async () => (await db.select().from(grns)).filter((g) => !lastNo.includes(g.id));
    expect(await fresh()).toEqual([]);
    expect(await db.select().from(stockLedger)).toHaveLength(ledgerBefore);
    expect(await db.select().from(supplierBills)).toEqual([]);
    expect(await captureActs()).toHaveLength(1);
    expect((await getBillRead(db, keeper.actor, b.id)).grnId).toBeNull();

    // The 2 % price check stands: the sanitiser's 168 against last month's 160 needs a reason, and the refusal writes
    // nothing — the reading is not taken either.
    expect(await refusal(receiveGoods(db, keeper.actor, save(poId, b, { bags: 500, sanitiser: 60, mop: 40 }, false), at(5)))).toBe("price_reason_required");
    expect(await fresh()).toEqual([]);
    expect((await getBillRead(db, keeper.actor, b.id)).grnId).toBeNull();
    // The order's approver does not receive it, bill or no bill.
    expect(await refusal(receiveGoods(db, head.actor, save(poId, b, { bags: 500, sanitiser: 60, mop: 40 }), at(5)))).toBe("sod:po_approver_grn_receiver");
    expect(await fresh()).toEqual([]);

    // Saved: one receipt at the gate, the reading goes with it, one capture act; nothing in stock until the second person.
    const r = await receiveGoods(db, keeper.actor, save(poId, b, { bags: 500, sanitiser: 60, mop: 40 }), at(6));
    expect((await fresh()).map((g) => [g.id, g.status, g.capturedBy])).toEqual([[r.grnId, "gate_qc", keeper.id]]);
    expect((await getBillRead(db, keeper.actor, b.id)).grnId).toBe(r.grnId);
    expect(await captureActs()).toHaveLength(2);
    expect(await db.select().from(stockLedger)).toHaveLength(ledgerBefore);
    // One reading feeds one receipt: a second Save naming it is refused and makes nothing.
    expect(await refusal(receiveGoods(db, keeper.actor, save(await anOrder(), b, { bags: 1, sanitiser: 1, mop: 1 }), at(7)))).toBe("bill_read_used");
    expect(await fresh()).toHaveLength(1);
    // The second person's check stays theirs: the keeper who saved it holds no QC grant, bill or no bill.
    expect(await refusal(signStoresQc(db, keeper.actor, r.grnId, at(8)))).toBe("not_permitted");
  });

  /* ─────────────────────────────── D4 ─────────────────────────────── */

  it("spec #1166 D4: when that receipt posts, exactly one draft supplier bill exists for it with the photo's number, date and rates, listed in To book; nothing booked or paid", async () => {
    const poId = await anOrder();
    const b = await readBill(poId, BILL());
    const r = await receiveGoods(db, keeper.actor, save(poId, b, { bags: 500, sanitiser: 60, mop: 40 }), at(5));
    // Before the post: no bill (materials bills only a posted receipt).
    await signStoresQc(db, head2.actor, r.grnId, at(10));
    expect(await db.select().from(supplierBills)).toEqual([]);
    await postStoresGrn(db, head2.actor, r.grnId, at(11));

    const bills = await billsOf(r.grnId);
    expect(bills).toHaveLength(1);
    const bill = bills[0]!;
    expect(bill).toMatchObject({ status: "draft", vendorId, vendorBillNo: "SH/2291", billDate: "2026-12-07", paidPaise: 0, acceptedBy: null, acceptedAt: null });
    expect(bill.note).toContain(`Drafted from the bill photo at receipt ${(await db.select().from(grns).where(eq(grns.id, r.grnId)))[0]!.grnNo}`);
    // The receipt's accepted lines at the rates and GST read from the bill (the sanitiser at 168, not the order's 160).
    expect(bill.lines.map((l) => [l.itemId, l.qtyPacks * l.multiplier, l.ratePaise / l.multiplier, l.gstRateBps]).sort()).toEqual([
      [bags, 500, 1300, 1200], [mop, 40, 4500, 1200], [sanitiser, 60, 16_800, 1800],
    ].sort());
    const read = await getBillRead(db, head2.actor, b.id);
    expect(read.draft).toEqual({ billId: bill.id, outcome: "made", code: null });

    // Listed in the paying desk's To book for accounts, with the photo's draft named on the row.
    const desk = await payingDesk(db, acct.actor, at(20));
    expect(desk.toBook.filter((t) => t.id === r.grnId)).toEqual([expect.objectContaining({ kind: "grn", invoiceNo: "SH/2291", drafted: { billId: bill.id, billNo: bill.billNo } })]);
    // Nothing booked, held or paid by the reader: still one draft, and no payment anywhere.
    expect((await db.select().from(supplierBills)).map((x) => x.status)).toEqual(["draft"]);
    expect(await noticesTo(acct.id)).toEqual([]);
    // Posting is once: asking again drafts nothing more.
    expect(await billsOf(r.grnId)).toHaveLength(1);
  });

  /* ─────────────────────────────── D5 ─────────────────────────────── */

  it("spec #1166 D5: a delivery note or an unreadable bill number makes no draft bill; a bill number already used for that supplier makes none and says why", async () => {
    // A delivery note: no bill number on it — the receipt posts, no bill is drafted, accounts is told.
    const po1 = await anOrder();
    const note = await readBill(po1, BILL(null, "delivery_note"));
    expect(note.header.vendorBillNo).toBeNull();
    const r1 = await receiveGoods(db, keeper.actor, save(po1, note, { bags: 500, sanitiser: 60, mop: 40 }), at(5));
    await checkAndPost(r1.grnId);
    expect(await billsOf(r1.grnId)).toEqual([]);
    expect((await getBillRead(db, head2.actor, note.id)).draft).toEqual({ billId: null, outcome: "not_a_bill", code: null });
    expect((await db.select().from(grns).where(eq(grns.id, r1.grnId)))[0]!.status).toBe("posted");

    // A bill whose number could not be read.
    const po2 = await anOrder();
    const smudged = await readBill(po2, BILL(null), JPEG2);
    const r2 = await receiveGoods(db, keeper.actor, save(po2, smudged, { bags: 500, sanitiser: 60, mop: 40 }), at(20));
    await checkAndPost(r2.grnId, 30);
    expect(await billsOf(r2.grnId)).toEqual([]);
    expect((await getBillRead(db, head2.actor, smudged.id)).draft?.outcome).toBe("no_bill_number");

    // A bill number this supplier already used this year: accounts booked SH/2291 against an earlier delivery by hand.
    const po3 = await anOrder();
    const earlier = await receiveGoods(db, keeper.actor, save(po3, null, { bags: 100, sanitiser: 10, mop: 10 }), at(40));
    await checkAndPost(earlier.grnId, 41);
    const d = await billDraftFromGrn(db, acct.actor, earlier.grnId);
    await createSupplierBill(db, acct.actor, {
      vendorId, vendorBillNo: "SH/2291", billDate: "2026-12-07", interState: d.interState,
      lines: d.lines.map((l) => ({ grnId: l.grnId, itemId: l.itemId, uom: l.uom, qtyPacks: l.qtyPacks, ratePaise: l.ratePaise, gstRateBps: l.gstRateBps })),
    }, { now: at(45) });
    const po4 = await anOrder();
    const again = await readBill(po4, BILL("SH/2291"), Buffer.concat([JPEG2, Buffer.alloc(10, 1)]));
    const r4 = await receiveGoods(db, keeper.actor, save(po4, again, { bags: 400, sanitiser: 50, mop: 30 }), at(50));
    await checkAndPost(r4.grnId, 60);
    expect(await billsOf(r4.grnId)).toEqual([]);
    expect((await getBillRead(db, head2.actor, again.id)).draft).toEqual({ billId: null, outcome: "duplicate_bill", code: "duplicate_bill" });
    expect((await db.select().from(grns).where(eq(grns.id, r4.grnId)))[0]!.status).toBe("posted");

    // Each refusal told the people who book bills, once, saying why.
    const told = await noticesTo(acct.id);
    expect(told).toHaveLength(3);
    expect(told.map((n) => n.body).join("\n")).toMatch(/delivery note/);
    expect(told.map((n) => n.body).join("\n")).toMatch(/no bill number/);
    expect(told.map((n) => n.body).join("\n")).toMatch(/already entered for this supplier/);
    expect(told.every((n) => n.refType === "stores_bill_read")).toBe(true);
  });

  /* ─────────────────────────────── D6 ─────────────────────────────── */

  it("spec #1166 D6: with the vision provider off, paused or over the daily cap, the reading is refused before any call, and typed entry still saves", async () => {
    const poId = await anOrder();
    // Off: no provider on this server.
    expect((await billReadSetup(db, deps(null), keeper.actor, NOW)).vision).toBe("off");
    let b = await startBillRead(db, keeper.actor, { storeId: genMain, purchaseOrderId: poId }, at(0));
    b = await addBillPage(db, deps(null), keeper.actor, b.id, { name: "Bill page 1", mimeType: "image/jpeg", image: JPEG }, at(1));
    expect(await refusal(readBillPages(db, deps(null), keeper.actor, b.id, at(2)))).toBe("vision_off");

    // Over the cap: refused whole, before any call.
    const capped = reader(BILL());
    expect((await billReadSetup(db, deps(capped, 0.001), keeper.actor, NOW)).vision).toBe("capped");
    expect(await refusal(readBillPages(db, deps(capped, 0.001), keeper.actor, b.id, at(3)))).toBe("vision_cap");
    expect(capped.calls).toBe(0);

    // Paused: the copilot's draft halt.
    await setHalt(db, head.actor, "draft", "test");
    const paused = reader(BILL());
    expect((await billReadSetup(db, deps(paused), keeper.actor, NOW)).vision).toBe("paused");
    expect(await refusal(readBillPages(db, deps(paused), keeper.actor, b.id, at(4)))).toBe("agent_paused");
    expect(paused.calls).toBe(0);
    expect(await db.select().from(copilotAsks).where(eq(copilotAsks.intent, "stores.bill_read"))).toEqual([]);
    expect((await getBillRead(db, keeper.actor, b.id)).sources.map((s) => s.status)).toEqual(["waiting"]);

    // Typed entry, as today: the delivery saves with no reading at all.
    const r = await receiveGoods(db, keeper.actor, save(poId, null, { bags: 500, sanitiser: 60, mop: 40 }), at(5));
    expect((await db.select().from(grns).where(eq(grns.id, r.grnId)))[0]!.status).toBe("gate_qc");
    expect((await db.select().from(storesBillReads))[0]!.grnId).toBeNull();
  });
});
