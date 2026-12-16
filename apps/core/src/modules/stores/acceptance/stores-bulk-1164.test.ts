import { and, eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { ensureRole, mkUser } from "../../../../test/helpers/opd";
import { grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { readCopilotGate } from "../../../kernel/copilot/halt";
import { recordAsk } from "../../../kernel/copilot/ledger";
import { alerts, copilotAsks, events, items, stockLedger, storesBulkBatches } from "../../../kernel/db/schema";
import { VisionReadError, visionCostMicroInr } from "../../../kernel/inference/vision";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../../kernel/modules/manifests";
import { MaterialsError, balances } from "../../materials";
import { storesManifest } from "../manifest";
import {
  STORES_ACT_EVENT, StoresError, addBulkPage, addBulkSheet, bulkPageImage, bulkSetup, getBulkBatch, listCategories, readBulkPages,
  registerStoresItem, saveBulkBatch, seedStoresMasters, signBulkOpening, startBulkBatch,
} from "../index";
import type { Actor, WireBulkBatch, WireBulkLine } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";
import type { DocumentStore } from "../../../kernel/documents/store";
import type { VisionReader } from "../../../kernel/inference/vision";
import type { BulkDeps } from "../index";

/**
 * ACCEPTANCE — issue #1164, spec docs/specs/1164-stores-bulk-items.md (owner APPROVED 2026-12-08, decision 0106):
 * Stores staff add items, and opening quantities, in bulk from register photos, supplier bills or any sheet. The agent
 * reads and matches; a person confirms; a second person signs the quantities. Server half: D2–D7 here (D6's photo
 * notice and D1, D8 are the web half, apps/web/src/screens/acceptance/stores-bulk-1164.test.tsx).
 *
 * The vision provider is a test double (no network). Every intent is handed the clock it runs on.
 */
describe("Stores: add items in bulk from photos or any sheet (spec #1164)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  type Who = { id: string; actor: Actor };
  let head: Who;
  let keeper: Who;
  let outsider: Who;
  let genMain: string;
  let gloves: string;
  let tube: string;
  let dustbin: string;
  let files: Map<string, Buffer>;
  let store: DocumentStore;

  /** 12:00 IST on 2026-12-08. */
  const NOW = new Date("2026-12-08T06:30:00.000Z");
  const MODEL = "gemini-2.5-flash";
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
  const JPEG2 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 9)]);

  /** A register page as the model returns it: two written lines, one smudged, and a field nobody asked for. */
  const PAGE = {
    pageKind: "register",
    supplier: "Acme Traders 98765 43210",
    lines: [
      { name: "Gloves L box 100", unit: "box", quantity: "36", rate: "210", batch: null, expiry: null, box: [100, 50, 140, 950], legible: "clear" },
      { name: "Phenyl 5 ltr can", unit: "can", quantity: "12", rate: "340.00", batch: null, expiry: null, box: [150, 50, 190, 950], legible: "clear" },
      { name: null, unit: null, quantity: null, rate: null, batch: null, expiry: null, box: [200, 50, 240, 950], legible: "unreadable" },
    ],
  };

  type Stub = VisionReader & { calls: number };
  function reader(reply: unknown, usage = { in: 1800, out: 900 }): Stub {
    const r: Stub = {
      provider: "gemini", model: MODEL, calls: 0,
      read: async () => {
        r.calls += 1;
        if (reply instanceof Error) throw reply;
        return { text: JSON.stringify(reply), tokensIn: usage.in, tokensOut: usage.out };
      },
    };
    return r;
  }
  const deps = (r: VisionReader | null, dailyCapInr = 5000): BulkDeps => ({ store, reader: r, dailyCapInr });

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });

  beforeEach(async () => {
    await truncateAll(db);
    const registry = new ModuleRegistry();
    for (const m of ALL_MANIFESTS.filter((x) => x.key !== "stores")) registry.install(m);
    registry.install(storesManifest);
    await syncPermissions(db, registry);
    const grants: Record<string, string[]> = {
      materials_head: ["stores.masters.manage", "stores.shelf.read", "materials.items.read", "materials.stock.read"],
      storekeeper: ["materials.stock.read", "materials.stock.issue", "materials.stock.receive"],
    };
    for (const [role, perms] of Object.entries(grants)) {
      await ensureRole(db, role);
      for (const p of perms) await grantPermissionToRole(db, registry, role, p);
    }
    head = await mkUser(db, "store.manager", ["materials_head"]);
    keeper = await mkUser(db, "store.keeper", ["storekeeper"]);
    outsider = await mkUser(db, "someone.else", []);
    ({ centralStoreId: genMain } = await seedStoresMasters(db, head.actor));
    const cat = new Map((await listCategories(db)).map((c) => [c.code, c.id]));
    gloves = (await registerStoresItem(db, head.actor, {
      code: "PCC-GLOV-0001", name: "Examination gloves (box of 100)", class: "consumable", baseUom: "box", categoryId: cat.get("PCC")!, trackMode: "shelf",
    }, NOW)).itemId;
    tube = (await registerStoresItem(db, head.actor, {
      code: "ELE-TUBE-0002", name: "LED tube light 20 W", class: "consumable", baseUom: "piece", categoryId: cat.get("ELE")!, trackMode: "shelf",
      searchAliases: ["tube light 20W"],
    }, NOW)).itemId;
    dustbin = (await registerStoresItem(db, head.actor, {
      code: "HSK-DUST-0003", name: "Dustbin 20 L, pedal", class: "asset", baseUom: "piece", categoryId: cat.get("HSK")!, trackMode: "durable",
    }, NOW)).itemId;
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
      throw e;
    }
    throw new Error("expected a refusal");
  }
  const itemCount = async (): Promise<number> => (await db.select({ id: items.id }).from(items)).length;
  const onHand = async (storeId: string, itemId: string): Promise<number> =>
    (await balances(db, { resourceId: storeId, itemId })).reduce((s, b) => s + b.qtyOnHand, 0);
  const acts = async (act: string) => (await db.select().from(events).where(eq(events.name, STORES_ACT_EVENT)).orderBy(events.seq))
    .filter((e) => (e.payload as { act: string }).act === act);
  const line = (b: WireBulkBatch, name: string): WireBulkLine => {
    const l = b.lines.find((x) => x.name === name);
    if (l === undefined) throw new Error(`no line ${name}`);
    return l;
  };
  const SHEET = (lines: { name: string; unit: string; qty: number | null; code?: string | null; ratePaise?: number | null }[]) => ({
    name: "old-stock-2025.xlsx", sha256: null, rows: lines.length, columns: { name: "Particulars", unit: "UOM", qty: "Bal." },
    lines: lines.map((l) => ({ name: l.name, unit: l.unit, qty: l.qty, ratePaise: l.ratePaise ?? null, code: l.code ?? null, category: null, batchNo: null, expiry: null })),
  });

  /* ─────────────────────────────── D2 ─────────────────────────────── */

  it("spec #1164 D2: a register photo returns one review line per written line, each with its source box; only the image is kept", async () => {
    const r = reader(PAGE);
    let b = await startBulkBatch(db, head.actor, NOW);
    b = await addBulkPage(db, deps(r), head.actor, b.id, { name: "Register page 1", mimeType: "image/jpeg", image: JPEG }, NOW);
    expect(b.sources).toHaveLength(1);
    expect(b.sources[0]!.status).toBe("waiting");
    expect(r.calls).toBe(0);

    b = await readBulkPages(db, deps(r), head.actor, b.id, NOW);
    expect(r.calls).toBe(1);
    const page = b.sources[0]!;
    expect(page).toMatchObject({ kind: "photo", status: "read", lines: 3 });
    expect(b.lines).toHaveLength(3);
    for (const l of b.lines) {
      expect(l.sourceId).toBe(page.id);
      expect(l.box).not.toBeNull();
    }
    expect(b.lines.map((l) => l.row)).toEqual([1, 2, 3]);
    const first = b.lines[0]!;
    expect(first.box!.x).toBeCloseTo(0.05, 5);
    expect(first.box!.y).toBeCloseTo(0.1, 5);
    expect(first.box!.w).toBeCloseTo(0.9, 5);
    expect(first.box!.h).toBeCloseTo(0.04, 5);
    expect(first).toMatchObject({ name: "Gloves L box 100", unit: "box", qty: 36, ratePaise: 21_000, legible: "clear" });
    expect(b.lines[1]).toMatchObject({ name: "Phenyl 5 ltr can", qty: 12, ratePaise: 34_000 });
    // The smudged line is a line too: shown red ("could not read"), never dropped.
    expect(b.lines[2]).toMatchObject({ legible: "unreadable", name: null });
    expect(b.lines[2]!.match.kind).toBe("unreadable");

    // The image is kept in the hospital's own storage, linked to the batch; nothing else about the page is.
    expect(files.size).toBe(1);
    const img = await bulkPageImage(db, store, head.actor, b.id, page.id);
    expect(img.mimeType).toBe("image/jpeg");
    expect(Buffer.compare(img.image, JPEG)).toBe(0);
    const [row] = await db.select().from(storesBulkBatches).where(eq(storesBulkBatches.id, b.id));
    expect(JSON.stringify(row)).not.toMatch(/Acme|98765/);
  });

  /* ─────────────────────────────── D3 ─────────────────────────────── */

  it("spec #1164 D3: a line naming an existing item (code, name, alias or near spelling) is matched and never created twice", async () => {
    let b = await startBulkBatch(db, head.actor, NOW);
    b = await addBulkSheet(db, head.actor, b.id, SHEET([
      { name: "Examination gloves (box of 100)", unit: "box", qty: 36 },
      { name: "Tube light 20W", unit: "piece", qty: 25 },
      { name: "Dustbin 20 L, pedel", unit: "piece", qty: 18 },
      { name: "Gloves, examination", unit: "box", qty: 4, code: "PCC-GLOV-0001" },
      { name: "Phenyl 5 L can", unit: "can", qty: 12 },
      { name: "Phenyl 5 L can", unit: "can", qty: 3 },
    ]), NOW);
    b = await getBulkBatch(db, head.actor, b.id);
    expect(b.lines).toHaveLength(6);
    expect(b.lines[0]!.match).toMatchObject({ kind: "matched", how: "name", itemId: gloves });
    expect(b.lines[1]!.match).toMatchObject({ kind: "matched", how: "alias", itemId: tube });
    expect(b.lines[2]!.match).toMatchObject({ kind: "likely", how: "near", itemId: dustbin });
    expect(b.lines[3]!.match).toMatchObject({ kind: "matched", how: "code", itemId: gloves });
    const phenyl = b.lines[4]!;
    expect(phenyl.match.kind).toBe("new");
    if (phenyl.match.kind !== "new") throw new Error("unreachable");
    expect(phenyl.match.suggest).toMatchObject({ category: "HSK", trackMode: "shelf" });
    expect(phenyl.match.suggest.code).not.toBe("");
    // The same new item twice in one batch: the second line points at the first, it is not a second item.
    expect(b.lines[5]!.sameAs).toBe(phenyl.id);

    // The near spelling, sent as a NEW item anyway, is refused by the import's own duplicate check: nothing is created.
    const before = await itemCount();
    const dust = b.lines[2]!;
    expect(await refusal(saveBulkBatch(db, head.actor, b.id, {
      storeId: null,
      lines: [{ lineId: dust.id, name: dust.name!, unit: "piece", qty: null, ratePaise: null, use: { kind: "new", code: "HSK-DUST-0099", class: "asset", category: "HSK", trackMode: "durable" } }],
    }, NOW))).toBe("lines_refused");
    expect(await itemCount()).toBe(before);

    // Saved as matched: the existing items are used, only the phenyl is created — once.
    const saved = await saveBulkBatch(db, head.actor, b.id, {
      storeId: null,
      lines: [
        { lineId: b.lines[0]!.id, name: "Examination gloves (box of 100)", unit: "box", qty: 36, ratePaise: null, use: { kind: "existing", itemId: gloves } },
        { lineId: b.lines[1]!.id, name: "Tube light 20W", unit: "piece", qty: 25, ratePaise: null, use: { kind: "existing", itemId: tube } },
        { lineId: dust.id, name: dust.name!, unit: "piece", qty: 18, ratePaise: null, use: { kind: "existing", itemId: dustbin } },
        { lineId: phenyl.id, name: "Phenyl 5 L can", unit: "can", qty: 12, ratePaise: null, use: { kind: "new", code: phenyl.match.suggest.code, class: phenyl.match.suggest.class, category: "HSK", trackMode: "shelf" } },
      ],
    }, NOW);
    expect(saved.status).toBe("done");
    expect(await itemCount()).toBe(before + 1);
    expect(saved.saved!.created).toHaveLength(1);

    // A later batch naming the phenyl again finds it: matched, not new.
    let again = await startBulkBatch(db, head.actor, NOW);
    again = await addBulkSheet(db, head.actor, again.id, SHEET([{ name: "phenyl 5 l can", unit: "can", qty: 2 }]), NOW);
    expect(again.lines[0]!.match).toMatchObject({ kind: "matched", itemId: saved.saved!.created[0]!.itemId });
  });

  /* ─────────────────────────────── D4 ─────────────────────────────── */

  it("spec #1164 D4: nothing is created before Save; Save creates exactly the ticked lines, through the import's checks", async () => {
    const before = await itemCount();
    let b = await startBulkBatch(db, head.actor, NOW);
    b = await addBulkPage(db, deps(reader(PAGE)), head.actor, b.id, { name: "Register page 1", mimeType: "image/jpeg", image: JPEG }, NOW);
    b = await readBulkPages(db, deps(reader(PAGE)), head.actor, b.id, NOW);
    b = await addBulkSheet(db, head.actor, b.id, SHEET([
      { name: "A4 paper ream", unit: "ream", qty: 40 },
      { name: "Floor wiper 18 inch", unit: "piece", qty: 10 },
      { name: "Examination gloves (box of 100)", unit: "box", qty: 36 },
    ]), NOW);
    expect(b.lines).toHaveLength(6);

    // Read, matched, reviewed: still nothing written.
    expect(await itemCount()).toBe(before);
    expect(await db.select().from(stockLedger)).toHaveLength(0);
    expect(await acts("import")).toHaveLength(0);
    expect(b.status).toBe("draft");

    // The same checks as the import: a refused line names itself and NOTHING is created, not even the clean lines.
    const paper = line(b, "A4 paper ream");
    const wiper = line(b, "Floor wiper 18 inch");
    const phenyl = line(b, "Phenyl 5 ltr can");
    let caught: unknown = null;
    try {
      await saveBulkBatch(db, head.actor, b.id, {
        storeId: null,
        lines: [
          { lineId: paper.id, name: "A4 paper ream", unit: "ream", qty: 40, ratePaise: null, use: { kind: "new", code: "STN-A4PA-0001", class: "stationery", category: "STN", trackMode: "expensed" } },
          { lineId: wiper.id, name: "Floor wiper 18 inch", unit: "piece", qty: 10, ratePaise: null, use: { kind: "new", code: "HSK-WIPE-0001", class: "implant", category: "HSK", trackMode: "shelf" } },
          { lineId: phenyl.id, name: "Phenyl 5 ltr can", unit: "can", qty: 12, ratePaise: null, use: { kind: "new", code: "HSK-PHEN-0001", class: "consumable", category: "XYZ", trackMode: "shelf" } },
        ],
      }, NOW);
    } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(StoresError);
    const refusals = ((caught as StoresError).detail as { refusals: { lineId: string; code: string }[] }).refusals;
    expect(refusals).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineId: wiper.id, code: "patient_billable_refused" }),
      expect.objectContaining({ lineId: phenyl.id, code: "unknown_category" }),
    ]));
    expect(refusals.find((r) => r.lineId === paper.id)).toBeUndefined();
    expect(await itemCount()).toBe(before);

    // Ticked: the paper and the phenyl. The wiper and the gloves line are unticked: they are not sent, and not made.
    const saved = await saveBulkBatch(db, head.actor, b.id, {
      storeId: null,
      lines: [
        { lineId: paper.id, name: "A4 paper ream", unit: "ream", qty: 40, ratePaise: null, use: { kind: "new", code: "STN-A4PA-0001", class: "stationery", category: "STN", trackMode: "expensed" } },
        { lineId: phenyl.id, name: "Phenyl 5 L can", unit: "can", qty: 12, ratePaise: 34_000, use: { kind: "new", code: "HSK-PHEN-0001", class: "consumable", category: "HSK", trackMode: "shelf", aliases: "phenyl;floor cleaner" } },
      ],
    }, NOW);
    expect(await itemCount()).toBe(before + 2);
    expect(saved.saved!.created.map((c) => c.code).sort()).toEqual(["HSK-PHEN-0001", "STN-A4PA-0001"]);
    const [made] = await db.select().from(items).where(eq(items.code, "HSK-PHEN-0001"));
    // The person's edit is what is written (they corrected the read "5 ltr" to "5 L"), with its aliases.
    expect(made).toMatchObject({ name: "Phenyl 5 L can", baseUom: "can", trackMode: "shelf", patientBillable: false });
    expect(made!.searchAliases).toEqual(["phenyl", "floor cleaner"]);
    expect(await db.select().from(items).where(eq(items.name, "Floor wiper 18 inch"))).toHaveLength(0);
    // Created through the import: its one `import` act names the rows it made.
    const imp = await acts("import");
    expect(imp).toHaveLength(1);
    expect((imp[0]!.payload as { lines: { code: string }[] }).lines.map((l) => l.code).sort()).toEqual(["HSK-PHEN-0001", "STN-A4PA-0001"]);
    // No store was chosen: no stock moved.
    expect(await db.select().from(stockLedger)).toHaveLength(0);
    // A saved batch is closed: a second save is refused.
    expect(await refusal(saveBulkBatch(db, head.actor, b.id, {
      storeId: null,
      lines: [{ lineId: wiper.id, name: "Floor wiper 18 inch", unit: "piece", qty: 10, ratePaise: null, use: { kind: "new", code: "HSK-WIPE-0001", class: "consumable", category: "HSK", trackMode: "shelf" } }],
    }, NOW))).toBe("batch_closed");
  });

  /* ─────────────────────────────── D5 ─────────────────────────────── */

  it("spec #1164 D5: opening quantities post only after a second person signs; the uploader cannot sign", async () => {
    let b = await startBulkBatch(db, head.actor, NOW);
    b = await addBulkPage(db, deps(reader(PAGE)), head.actor, b.id, { name: "Register page 1", mimeType: "image/jpeg", image: JPEG }, NOW);
    b = await readBulkPages(db, deps(reader(PAGE)), head.actor, b.id, NOW);
    b = await addBulkSheet(db, head.actor, b.id, SHEET([{ name: "Tube light 20W", unit: "piece", qty: 25 }]), NOW);
    const phenyl = line(b, "Phenyl 5 ltr can");
    const tubeLine = line(b, "Tube light 20W");
    b = await saveBulkBatch(db, head.actor, b.id, {
      storeId: genMain,
      lines: [
        { lineId: phenyl.id, name: "Phenyl 5 L can", unit: "can", qty: 12, ratePaise: 34_000, use: { kind: "new", code: "HSK-PHEN-0001", class: "consumable", category: "HSK", trackMode: "shelf" } },
        { lineId: tubeLine.id, name: "Tube light 20W", unit: "piece", qty: 25, ratePaise: 18_000, use: { kind: "existing", itemId: tube } },
      ],
    }, NOW);
    const phenylId = b.saved!.created[0]!.itemId;
    expect(b.status).toBe("to_sign");
    expect(b.saved!.opening.map((o) => [o.itemId, o.qty]).sort()).toEqual([[phenylId, 12], [tube, 25]].sort());

    // Saved, not signed: the items exist, the stock does not.
    expect(await onHand(genMain, phenylId)).toBe(0);
    expect(await onHand(genMain, tube)).toBe(0);
    expect(await db.select().from(stockLedger)).toHaveLength(0);
    // The storekeeper is told there is a count to sign.
    const told = await db.select().from(alerts).where(and(eq(alerts.userId, keeper.id), eq(alerts.refType, "stores_bulk_batch")));
    expect(told).toHaveLength(1);
    expect(told[0]!.refId).toBe(b.id);

    // The uploader (who also confirmed) cannot sign; nor can a person who neither keeps the store nor the masters.
    expect(await refusal(signBulkOpening(db, head.actor, b.id, NOW))).toBe("own_batch");
    expect(await refusal(signBulkOpening(db, outsider.actor, b.id, NOW))).toBe("not_permitted");
    expect(await db.select().from(stockLedger)).toHaveLength(0);

    // The storekeeper signs: the stock posts, as the store's opening, and the batch closes with ONE audit event.
    const signed = await signBulkOpening(db, keeper.actor, b.id, NOW);
    expect(signed.status).toBe("done");
    expect(signed.signedBy).toBe(keeper.id);
    expect(await onHand(genMain, phenylId)).toBe(12);
    expect(await onHand(genMain, tube)).toBe(25);
    const rows = await db.select().from(stockLedger).where(eq(stockLedger.resourceId, genMain));
    expect(rows.every((r) => r.refType === "opening_balance")).toBe(true);
    const batchActs = (await acts("bulk_batch")).filter((e) => (e.payload as { refId: string }).refId === b.id);
    expect(batchActs).toHaveLength(1);
    const after = (batchActs[0]!.payload as { after: { sources: string[]; confirmedBy: string; signedBy: string } }).after;
    expect(after.sources.sort()).toEqual(["Register page 1", "old-stock-2025.xlsx"]);
    expect(after.confirmedBy).toBe(head.id);
    expect(after.signedBy).toBe(keeper.id);
    // Signed once.
    expect(await refusal(signBulkOpening(db, keeper.actor, b.id, NOW))).toBe("batch_closed");
  });

  /* ─────────────────────────────── D6 ─────────────────────────────── */

  it("spec #1164 D6: with the vision provider down, a photo says so and sheets still work", async () => {
    // Down: the page is marked unread with its reason, and the batch goes on.
    const down = reader(new VisionReadError("provider_failed", "provider answered 503"));
    let b = await startBulkBatch(db, head.actor, NOW);
    b = await addBulkPage(db, deps(down), head.actor, b.id, { name: "Register page 1", mimeType: "image/jpeg", image: JPEG }, NOW);
    b = await readBulkPages(db, deps(down), head.actor, b.id, NOW);
    expect(down.calls).toBe(1);
    expect(b.sources[0]).toMatchObject({ status: "failed", failure: "provider_failed", lines: 0 });
    expect(b.lines).toHaveLength(0);
    b = await addBulkSheet(db, head.actor, b.id, SHEET([{ name: "Floor wiper 18 inch", unit: "piece", qty: 10 }]), NOW);
    const wiper = line(b, "Floor wiper 18 inch");
    const saved = await saveBulkBatch(db, head.actor, b.id, {
      storeId: null,
      lines: [{ lineId: wiper.id, name: "Floor wiper 18 inch", unit: "piece", qty: 10, ratePaise: null, use: { kind: "new", code: "HSK-WIPE-0001", class: "consumable", category: "HSK", trackMode: "shelf" } }],
    }, NOW);
    expect(saved.saved!.created).toHaveLength(1);

    // Not set up at all: the screen is told before anyone photographs, a read is refused, and a sheet still works.
    expect((await bulkSetup(db, deps(null), head.actor, NOW)).vision).toBe("off");
    expect((await bulkSetup(db, deps(reader(PAGE)), head.actor, NOW)).vision).toBe("on");
    let c = await startBulkBatch(db, head.actor, NOW);
    c = await addBulkPage(db, deps(null), head.actor, c.id, { name: "Register page 1", mimeType: "image/jpeg", image: JPEG }, NOW);
    expect(await refusal(readBulkPages(db, deps(null), head.actor, c.id, NOW))).toBe("vision_off");
    c = await addBulkSheet(db, head.actor, c.id, SHEET([{ name: "Mop bucket 15 L", unit: "piece", qty: 4 }]), NOW);
    expect(c.lines.map((l) => l.name)).toEqual(["Mop bucket 15 L"]);
  });

  /* ─────────────────────────────── D7 ─────────────────────────────── */

  it("spec #1164 D7: vision spend counts in the daily AI cap; a batch over the remaining cap is refused before any call", async () => {
    // Room: one page is read and its cost lands on the copilot ledger the cap is summed from.
    const r = reader(PAGE, { in: 1800, out: 900 });
    let b = await startBulkBatch(db, head.actor, NOW);
    b = await addBulkPage(db, deps(r), head.actor, b.id, { name: "Register page 1", mimeType: "image/jpeg", image: JPEG }, NOW);
    b = await readBulkPages(db, deps(r), head.actor, b.id, NOW);
    const cost = visionCostMicroInr(MODEL, 1800, 900);
    expect(cost).toBeGreaterThan(0);
    const asks = await db.select().from(copilotAsks).where(eq(copilotAsks.intent, "stores.bulk_read"));
    expect(asks).toHaveLength(1);
    expect(asks[0]!.costMicroInr).toBe(cost);
    expect((await readCopilotGate(db, NOW)).spentMicroInr).toBe(cost);

    // Nearly spent: ₹99.50 of a ₹100 cap gone. Two waiting pages cannot fit, so neither is sent — no call at all.
    await recordAsk(db, {
      actor: head.actor, outcome: "answered", route: "model", intent: "test.spend", answerKey: null, ms: 1, maskedQuestion: null, screen: null, at: NOW,
      modelCalls: [{ provider: "chat", model: "x", kind: "model", inTok: 1, outTok: 1, microInr: 99_500_000 - cost, ok: true, tokens: "usage" }],
    });
    const capped = reader(PAGE);
    let c = await startBulkBatch(db, head.actor, NOW);
    c = await addBulkPage(db, deps(capped, 100), head.actor, c.id, { name: "Bill 1", mimeType: "image/jpeg", image: JPEG }, NOW);
    c = await addBulkPage(db, deps(capped, 100), head.actor, c.id, { name: "Bill 2", mimeType: "image/jpeg", image: JPEG2 }, NOW);
    expect(await refusal(readBulkPages(db, deps(capped, 100), head.actor, c.id, NOW))).toBe("vision_cap");
    expect(capped.calls).toBe(0);
    c = await getBulkBatch(db, head.actor, c.id);
    expect(c.sources.map((s) => s.status)).toEqual(["waiting", "waiting"]);
    expect((await bulkSetup(db, deps(capped, 100), head.actor, NOW)).vision).toBe("capped");
  });
});
