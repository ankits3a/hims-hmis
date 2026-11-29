import { sql } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedPharmacyBase, stockIn } from "../../../../test/helpers/pharmacy";
import { withTx } from "../../../kernel/db/client";
import { addMedicine, searchMedicines, searchMedicinesForPrescribing } from "../../formulary";
import { writeStockLevel } from "../../materials";
import { registerPrescribingShelf } from "../pharmacy.module";
import type { Db } from "../../../kernel/db/client";
import type { Actor } from "@hmis/contracts";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";

/**
 * SPEC #1142 — the doctor's medicine search knows the OPD pharmacy's shelf.
 *
 * The fixture's shelf (PHARM-OPD, every item on sale): Crocin 500 and Calpol 500 (paracetamol 500 mg),
 * Azee 500 (azithromycin). Brufen 400 is in the catalogue and NOT on the shelf.
 *
 * The search reads the real clock, so every batch here expires two years from today: a fixed expiry date
 * would turn this suite red on that date.
 */
const HEAD: Actor = { type: "user", id: "01HMATERIALSHEAD00000000001" };
const farExpiry = (): string => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() + 2); return d.toISOString().slice(0, 10); };

type Marked = { id: string; shelf?: unknown };
const markOf = (hits: readonly Marked[], id: string): unknown => hits.find((h) => h.id === id)?.shelf;

describe("spec #1142 — the OPD shelf in the doctor's search", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let off: (() => void) | null = null;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { off?.(); fx?.unregister(); await teardown(); });

  beforeEach(async () => {
    off?.(); off = null;
    fx?.unregister();
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
  });

  it("spec #1142 D1: the medicines the shelf can sell come first, and a salt-only shelf match the catalogue missed is in the list", async () => {
    // Twelve paracetamol products whose NAMES start with what the doctor types: the catalogue's own top ten.
    const [salt] = (await db.execute<{ id: string }>(sql`select id from formulary_salts where name = 'Paracetamol'`)).rows;
    await withTx(db, async (tx) => {
      for (let i = 1; i <= 12; i++) {
        await addMedicine(tx, fx.pharmacist.actor, {
          brandName: `Paracetamol Brand ${String(i).padStart(2, "0")} 500 mg tablet`, form: "tablet", routeClass: "systemic",
          strengthLabel: "500 mg", scheduleFlag: "OTC", salts: [{ saltId: salt!.id, strength: "500 mg" }],
        });
      }
    });
    await stockIn(db, fx, { itemId: fx.item.calpol, batchNo: "C1", qtyBase: 100, expiryDate: farExpiry() });

    const catalogue = await searchMedicines(db, "paracetamol", 10);
    expect(catalogue.map((h) => h.id)).not.toContain(fx.med.calpol);

    off = registerPrescribingShelf();
    const hits = await searchMedicinesForPrescribing(db, "paracetamol", 10);
    expect(hits.length).toBeLessThanOrEqual(10);
    expect(hits[0]!.id).toBe(fx.med.calpol);
    expect(markOf(hits, fx.med.calpol)).toBe("in_stock");
  });

  it("spec #1142 D2: each row carries its mark — in stock, low (at or below the reorder level), out of stock, not stocked", async () => {
    await stockIn(db, fx, { itemId: fx.item.azithro, batchNo: "A1", qtyBase: 30, expiryDate: farExpiry() });
    await stockIn(db, fx, { itemId: fx.item.calpol, batchNo: "C1", qtyBase: 20, expiryDate: farExpiry() });
    await withTx(db, (tx) => writeStockLevel(tx, HEAD, { itemId: fx.item.calpol, storeResourceId: fx.storeId, minBase: 10, reorderBase: 50, maxBase: 200 }));
    // Crocin is on the shelf with nothing sellable: an expired batch is not something the pharmacy can hand over.
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "OLD", qtyBase: 40, expiryDate: "2020-01-31" });
    off = registerPrescribingShelf();

    const five = await searchMedicinesForPrescribing(db, "500", 10);
    expect(markOf(five, fx.med.azithro)).toBe("in_stock");
    expect(markOf(five, fx.med.calpol)).toBe("low");
    expect(markOf(five, fx.med.crocin)).toBe("out");
    // The two the shelf can sell come before the one it cannot.
    const at = (id: string): number => five.findIndex((h) => h.id === id);
    expect(Math.max(at(fx.med.azithro), at(fx.med.calpol))).toBeLessThan(at(fx.med.crocin));

    const brufen = await searchMedicinesForPrescribing(db, "brufen", 10);
    expect(markOf(brufen, fx.med.ibuprofen)).toBe("not_stocked");
  });

  it("spec #1142 D4: with the pharmacy not open the answer is exactly as before; a search without the prescribing flag never carries marks", async () => {
    await stockIn(db, fx, { itemId: fx.item.calpol, batchNo: "C1", qtyBase: 100, expiryDate: farExpiry() });

    // Marks never ride on the catalogue's plain search, even with the shelf registered and stocked.
    off = registerPrescribingShelf();
    for (const h of await searchMedicines(db, "500", 10)) expect(h).not.toHaveProperty("shelf");

    // Nothing on sale: the pharmacy is not open, so the prescribing answer is the one it gave before the shelf existed.
    await db.execute(sql`update pharmacy_sale_items set active = false`);
    off(); off = null;
    const before = await searchMedicinesForPrescribing(db, "500", 10);
    off = registerPrescribingShelf();
    const after = await searchMedicinesForPrescribing(db, "500", 10);
    expect(after).toEqual(before);
    for (const h of after) expect(h).not.toHaveProperty("shelf");
  });
});
