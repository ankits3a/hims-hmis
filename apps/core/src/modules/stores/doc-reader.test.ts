import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../test/helpers/opd";
import { grantPermissionToRole, syncPermissions } from "../../kernel/auth/permissions";
import { copilotAsks, items } from "../../kernel/db/schema";
import { ModuleRegistry } from "../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../kernel/modules/manifests";
import { storesManifest } from "./manifest";
import { StoresError, listCategories, matchDocumentLines, readDocuments, registerStoresItem, seedStoresMasters, sheetGridToDocLines } from "./index";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { VisionReader, VisionReadInput } from "../../kernel/inference/vision";

/**
 * #1164 — the caller-neutral document reader: files and context in, matched lines out, nothing written. The bulk-add
 * batch is one caller (its acceptance file covers it end to end); this pins what the next caller (the GRN's "fill from
 * the supplier's bill") relies on: a bill's GST %, a supplier's expected items preferred, a confidence per line, the
 * cap refused before any call, and no row of the master touched.
 */
describe("stores document reader (#1164)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let head: { id: string; actor: Actor };
  let rollA: string;
  let rollB: string;
  let gloves: string;
  const NOW = new Date("2026-12-08T06:30:00.000Z");
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 3)]);
  const BILL = {
    pageKind: "bill",
    lines: [
      { name: "Coton roll 500 g", unit: "roll", quantity: "20", rate: "95.00", gst: "6+6", batch: "CR11", expiry: "10/27", box: [300, 40, 330, 960], legible: "clear" },
      { name: "Examination gloves (box of 100)", unit: "box", quantity: "10", rate: "210", gst: "12%", batch: null, expiry: null, box: [340, 40, 370, 960], legible: "clear" },
      { name: "Floor squeegee 18 inch", unit: "pcs", quantity: "4", rate: "1,45O", gst: "18", batch: null, expiry: null, box: [380, 40, 410, 960], legible: "clear" },
    ],
  };
  type Stub = VisionReader & { calls: VisionReadInput[] };
  const reader = (reply: unknown): Stub => {
    const r: Stub = {
      provider: "gemini", model: "gemini-2.5-flash", calls: [],
      read: async (input) => { r.calls.push(input); return { text: JSON.stringify(reply), tokensIn: 1500, tokensOut: 600 }; },
    };
    return r;
  };

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => {
    await truncateAll(db);
    const registry = new ModuleRegistry();
    for (const m of ALL_MANIFESTS.filter((x) => x.key !== "stores")) registry.install(m);
    registry.install(storesManifest);
    await syncPermissions(db, registry);
    await ensureRole(db, "materials_head");
    for (const p of ["stores.masters.manage", "materials.items.read"]) await grantPermissionToRole(db, registry, "materials_head", p);
    head = await mkUser(db, "store.manager", ["materials_head"]);
    await seedStoresMasters(db, head.actor);
    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    const add = async (code: string, name: string): Promise<string> => (await registerStoresItem(db, head.actor, {
      code, name, class: "consumable", baseUom: "roll", categoryId: cat.get("PCC")!, trackMode: "shelf",
    }, NOW)).itemId;
    rollA = await add("PCC-COTT-0001", "Cotton roll 500 g");
    rollB = await add("PCC-COTT-0002", "Cotton rol 500 g");
    gloves = await add("PCC-GLOV-0003", "Examination gloves (box of 100)");
  });

  it("reads a supplier's bill: GST %, batch, expiry, box and a confidence per line; the PO's item wins a near tie; nothing written", async () => {
    const before = (await db.select({ id: items.id }).from(items)).length;
    const r = reader(BILL);
    const out = await readDocuments(db, { reader: r, dailyCapInr: 5000 }, head.actor, {
      pages: [{ sourceId: "bill-1", mimeType: "image/jpeg", image: JPEG }], context: { kind: "bill", preferItemIds: [rollB] },
      intent: "stores.grn_read", screen: "stores.grn",
    }, NOW);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.text).toMatch(/bill/);
    expect(out.pages).toEqual([{ sourceId: "bill-1", failure: null, lines: 3 }]);
    const [cotton, glv, squeegee] = out.lines;
    expect(cotton).toMatchObject({ sourceId: "bill-1", qty: 20, ratePaise: 9_500, gstRateBps: 1_200, batchNo: "CR11", expiry: "10/27", confidence: "check" });
    expect(cotton!.match).toMatchObject({ kind: "likely", itemId: rollB });
    expect(cotton!.box).toEqual({ x: 0.04, y: 0.3, w: 0.92, h: expect.closeTo(0.03, 5) as number });
    expect(glv).toMatchObject({ gstRateBps: 1_200, confidence: "high", match: { kind: "matched", how: "name", itemId: gloves } });
    // "1,45O" (a letter O for a zero) is not taken as a number: no rate, and the line is marked for a person to check.
    expect(squeegee).toMatchObject({ ratePaise: null, gstRateBps: 1_800, legible: "unsure", confidence: "check", match: { kind: "new" } });
    // Metered under the caller's intent; nothing on the master.
    expect(await db.select().from(copilotAsks).where(eq(copilotAsks.intent, "stores.grn_read"))).toHaveLength(1);
    expect((await db.select({ id: items.id }).from(items)).length).toBe(before);

    // Without the supplier's context the same near spelling goes to the first candidate.
    const plain = await matchDocumentLines(db, [cotton!]);
    expect(plain[0]!.match).toMatchObject({ kind: "likely", itemId: rollA });
  });

  it("places a supplier's sheet by rules and matches it; a page that cannot fit the cap is refused before any call", async () => {
    const grid = [["Description of Goods", "Qty", "UOM", "Rate", "GST %", "Amount"], ["Examination gloves (box of 100)", "5", "box", "210.00", "12", "1050"]];
    const { map, lines } = sheetGridToDocLines("sheet-1", grid);
    expect(map.ask).toEqual([]);
    expect(lines[0]).toMatchObject({ name: "Examination gloves (box of 100)", qty: 5, unit: "box", ratePaise: 21_000, gstRateBps: 1_200 });
    const r = reader(BILL);
    const out = await readDocuments(db, { reader: r, dailyCapInr: 5000 }, head.actor, { sheets: [{ sourceId: "sheet-1", grid }], intent: "x", screen: "x" }, NOW);
    expect(out.lines[0]).toMatchObject({ confidence: "high", match: { kind: "matched", itemId: gloves } });
    expect(r.calls).toHaveLength(0);

    let caught: unknown = null;
    try {
      await readDocuments(db, { reader: r, dailyCapInr: 1 }, head.actor, {
        pages: [{ sourceId: "p1", mimeType: "image/jpeg", image: JPEG }, { sourceId: "p2", mimeType: "image/jpeg", image: JPEG }], intent: "x", screen: "x",
      }, NOW);
    } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(StoresError);
    expect((caught as StoresError).code).toBe("vision_cap");
    expect(r.calls).toHaveLength(0);
  });
});
