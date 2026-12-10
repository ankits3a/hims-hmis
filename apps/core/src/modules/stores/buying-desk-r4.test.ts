import { sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { approveRequest } from "../../kernel/approvals/decisions";
import { grantPermissionToRole, syncPermissions } from "../../kernel/auth/permissions";
import { seedSodPairs } from "../../kernel/auth/sod";
import { withTx } from "../../kernel/db/client";
import { ModuleRegistry } from "../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../kernel/modules/manifests";
import { activateVendor, addVendorDocument, applyBankChange, registerMaterialsApprovalTypes, registerVendor, requestBankChange } from "../materials";
import { storesManifest } from "./manifest";
import {
  approveAward, approvePurchaseRequest, approveSupplierCategory, buyingDesk, createRfq, enterQuote, groupRequests, listCategories, makePoFromAward,
  makePoFromGroup, proposeAward, raisePurchaseRequest, registerStoresItem, seedStoresMasters, sendRfq, submitStoresPo,
} from "./index";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * #1154 (R4, spec item 7) — the one Buying screen draws a purchase as one line through seven steps (asked → billed), so
 * the desk's one read also says, beside the rows it already returned: each group's asks (number, priority, who asked)
 * and where each line's estimate came from; each PO's delivery date, the bill booked against it (a draft or a cancelled
 * bill is no bill) and whether the reader holds its tier (the drafter never does). Nothing is written by the read.
 */
describe("the buying desk read carries what the one Buying screen draws (#1154 R4)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who;
  let buyer: Who;
  let owner: Who;
  let chair: string;
  let table: string;
  let cats: Map<string, string>;
  let vs: string[];

  const NOW = new Date("2026-11-10T06:30:00.000Z");
  const MIN = 60_000;
  const DAY = 24 * 60;
  const at = (m: number): Date => new Date(NOW.getTime() + m * MIN);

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
        "stores.masters.manage", "stores.buying.manage", "stores.award.sign", "materials.items.read", "materials.stock.read", "materials.vendors.manage",
        "materials.po.raise", "approvals.requests.decide", "approvals.requests.read",
      ],
      purchase_officer: ["stores.buying.manage", "materials.po.raise", "materials.stock.read"],
      owner: ["stores.budget.manage", "approvals.requests.decide", "approvals.requests.read", "materials.stock.read"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    head = await mkUser(db, "stores.head", ["materials_head"]);
    buyer = await mkUser(db, "buyer.a", ["purchase_officer"]);
    owner = await mkUser(db, "the.owner", ["owner"]);
    await seedStoresMasters(db, head.actor);
    cats = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    chair = (await registerStoresItem(db, head.actor, { code: "FU-CHR-0001", name: "Visitor chair", class: "asset", baseUom: "piece", categoryId: cats.get("FUR")!, trackMode: "durable", gstRateBps: 1800 })).itemId;
    table = (await registerStoresItem(db, head.actor, { code: "FU-TBL-0001", name: "Office table", class: "asset", baseUom: "piece", categoryId: cats.get("FUR")!, trackMode: "durable", gstRateBps: 1800 })).itemId;
    vs = [];
    for (const [code, name, pan] of [["V-ONE", "Supplier One", "AAAAA1111A"], ["V-TWO", "Supplier Two", "BBBBB2222B"], ["V-THREE", "Supplier Three", "CCCCC3333C"]] as const) {
      vs.push(await kycComplete(await aVendor(code, name, pan)));
    }
  });

  async function aVendor(code: string, legalName: string, pan: string): Promise<string> {
    const { vendorId: v } = await withTx(db, (tx) => registerVendor(tx, head.actor, { code, legalName, pan, gstin: `10${pan}1Z5` }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, v, { type: "gst_certificate", number: "g" }));
    await withTx(db, (tx) => addVendorDocument(tx, head.actor, v, { type: "pan", number: "p" }));
    await withTx(db, (tx) => activateVendor(tx, head.actor, v, at(-200 * DAY)));
    return v;
  }
  async function kycComplete(v: string): Promise<string> {
    const { changeId, approvalId } = await withTx(db, (tx) => requestBankChange(tx, head.actor, v, { accountNo: "123456789012", ifsc: "SBIN0000001" }));
    await approveRequest(db, owner.actor, { approvalId, note: "Verified by call-back" });
    await withTx(db, (tx) => applyBankChange(tx, head.actor, changeId, new Date()));
    await db.execute(sql`update vendors set first_payment_allowed_at = ${at(-30 * DAY)} where id = ${v}`);
    await approveSupplierCategory(db, head.actor, v, cats.get("FUR")!, at(-30 * DAY));
    return v;
  }
  async function centralPr(itemId: string, qtyBase: number, estimatePaise: number, when: number, priority: "routine" | "urgent" = "routine") {
    const pr = await raisePurchaseRequest(db, buyer.actor, { source: "central", priority, lines: [{ itemId, qtyBase, estimatePaise }] }, at(when));
    return approvePurchaseRequest(db, head.actor, pr.id, at(when + 1));
  }
  async function bill(poId: string, vendorId: string, day: string, status: "matched" | "draft" | "cancelled"): Promise<void> {
    const cancelled = status === "cancelled";
    await db.execute(sql`insert into supplier_bills (id, bill_no, vendor_id, vendor_bill_no, vendor_bill_key, bill_date, fy, purchase_order_id, status,
      cancelled_by, cancelled_at, cancel_reason, created_by, updated_by)
      values (${newId()}, ${`SB-${day}-${status}`}, ${vendorId}, ${`INV-${day}`}, ${`inv-${day}-${status}`}, ${day}, '2026-27', ${poId}, ${status},
      ${cancelled ? head.id : null}, ${cancelled ? at(0) : null}, ${cancelled ? "Typed twice" : null}, ${head.id}, ${head.id})`);
  }

  it("a PO row says its delivery date, its bill (not a cancelled one) and whether the reader holds its tier; the drafter never does", async () => {
    // Band A: one quote, the buyer's own order, sent for the materials head's approval.
    const a = await centralPr(chair, 2, 800_000, 0, "urgent");
    const ga = await groupRequests(db, buyer.actor, { lines: [{ prId: a.id, lineIdx: 0 }] }, at(2));
    await enterQuote(db, buyer.actor, { groupId: ga.id, vendorId: vs[0]!, supplierRef: "Q-1", lines: [{ itemId: chair, ratePaise: 800_000 }] }, at(3));
    const bandA = (await makePoFromGroup(db, buyer.actor, ga.id, {}, at(4))).pos[0]!;
    await submitStoresPo(db, buyer.actor, bandA.id, at(5));

    // Band B: three quotes against a quote request with a delivery date, the head's approval, the order made from it.
    const b = await centralPr(table, 2, 2_000_000, 10);
    const gb = await groupRequests(db, buyer.actor, { lines: [{ prId: b.id, lineIdx: 0 }] }, at(12));
    const rfq = await createRfq(db, buyer.actor, { groupId: gb.id, replyBy: at(DAY), deliveryDate: "2026-11-30", vendorIds: vs }, at(13));
    await sendRfq(db, buyer.actor, rfq.id, { channel: "email" }, at(14));
    for (const [i, v] of vs.entries()) await enterQuote(db, buyer.actor, { rfqId: rfq.id, vendorId: v, lines: [{ itemId: table, ratePaise: 1_900_000 + i * 10_000 }] }, at(20 + i));
    const award = await proposeAward(db, buyer.actor, { rfqId: rfq.id, vendorId: vs[0]! }, at(DAY + 10));
    await approveAward(db, head.actor, award.id, at(DAY + 11));
    const bandB = (await makePoFromAward(db, buyer.actor, award.id, {}, at(DAY + 12))).pos[0]!;
    await bill(bandB.id, vs[0]!, "2026-11-20", "matched");
    await bill(bandB.id, vs[0]!, "2026-11-25", "cancelled");
    await bill(bandB.id, vs[0]!, "2026-11-26", "draft");

    const asHead = await buyingDesk(db, head.actor, at(DAY + 20));
    const rowA = asHead.pos.find((p) => p.id === bandA.id)!;
    const rowB = asHead.pos.find((p) => p.id === bandB.id)!;
    expect(rowA).toMatchObject({ status: "pending_approval", tier: "head", expectedDate: null, billedOn: null, mayApprove: true });
    expect(rowB).toMatchObject({ status: "draft", expectedDate: "2026-11-30", billedOn: "2026-11-20", mayApprove: false });

    // The buyer drafted the band A order: never theirs to approve.
    const asBuyer = await buyingDesk(db, buyer.actor, at(DAY + 20));
    expect(asBuyer.pos.find((p) => p.id === bandA.id)).toMatchObject({ mayApprove: false });
  });

  it("a group says its asks (number, priority, who asked) and where each line's estimate came from", async () => {
    const a = await centralPr(chair, 2, 800_000, 0, "urgent");
    const g = await groupRequests(db, buyer.actor, { lines: [{ prId: a.id, lineIdx: 0 }] }, at(2));
    const desk = await buyingDesk(db, buyer.actor, at(3));
    const row = desk.groups.find((x) => x.id === g.id)!;
    expect(row.asks).toEqual([{ prId: a.id, prNo: a.prNo, priority: "urgent", source: "central", department: null }]);
    expect(row.lines.map((l) => l.estimateSource)).toEqual(["requester"]);
  });
});
