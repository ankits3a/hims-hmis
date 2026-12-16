import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { formularyMedicines, formularyMedicineSalts, formularySalts, opdLasaPairs } from "../../../kernel/db/schema";
import { normalizeDrugName } from "../resolve";
import { searchMedicines } from "../search";
import { registerOpdLookAlikeCheck } from "../../opd/opd.module";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1213 — the medicine search finds a drug by the words doctors type: stored synonyms, one-letter words, form
 * words and misspellings. A small catalogue shaped like the real one: "Brand (salt) strength form" names, generics
 * with a D-code, a market size per salt.
 */
const AUDIT = { createdBy: "t", updatedBy: "t" };

type Salt = { id: string; name: string; productCount: number; aliases?: string[] };
const SALTS: Salt[] = [
  { id: "S-PARA", name: "Paracetamol", productCount: 4866, aliases: ["Acetaminophen", "Paracetamol"] },
  { id: "S-CET", name: "Cetirizine", productCount: 900 },
  { id: "S-CEFA", name: "Cefatrizine", productCount: 20 },
  { id: "S-CHL", name: "Chlorphenamine", productCount: 300, aliases: ["Chlorpheniramine", "Chlorphenamine (substance)"] },
  { id: "S-B12", name: "Cyanocobalamin", productCount: 200, aliases: ["Cyanocobalamin", "Vitamin B12"] },
  { id: "S-PAN", name: "Pantoprazole", productCount: 2000 },
  { id: "S-DOM", name: "Domperidone", productCount: 800 },
  { id: "S-AMB", name: "Amphotericin B", productCount: 50 },
  { id: "S-HYZ", name: "Hydroxyzine", productCount: 100 },
  { id: "S-HYL", name: "Hydralazine", productCount: 80 },
  { id: "S-ONDA", name: "Ondansetron", productCount: 900 },
  { id: "S-AMOX", name: "Amoxicillin", productCount: 3830 },
  { id: "S-CLAV", name: "Clavulanic acid", productCount: 900 },
  { id: "S-MONT", name: "Montelukast", productCount: 600 },
  { id: "S-LEVO", name: "Levocetirizine", productCount: 700 },
  { id: "S-OFLO", name: "Ofloxacin", productCount: 500 },
  { id: "S-ORNI", name: "Ornidazole", productCount: 400 },
];

type Med = { id: string; name: string; form: string; strength?: string; code?: string; salts: string[] };
const MEDS: Med[] = [
  { id: "M-PAND", name: "Pan-D (domperidone and pantoprazole) 30 mg/40 mg oral capsule", form: "Prolonged-release oral capsule", salts: ["S-PAN", "S-DOM"] },
  { id: "M-PAN40", name: "Pan (pantoprazole sodium) 40 mg oral tablet", form: "Gastro-resistant oral tablet", strength: "40 mg", salts: ["S-PAN"] },
  { id: "M-PANG", name: "Pantoprazole 40 mg gastro-resistant oral tablet", form: "Gastro-resistant oral tablet", strength: "40 mg", code: "D1001", salts: ["S-PAN"] },
  { id: "M-AMPH", name: "Amphotin Lip (amphotericin b lipid complex) 50 mg powder for solution for infusion", form: "Powder for solution for infusion", strength: "50 mg", salts: ["S-AMB"] },
  { id: "M-CALT", name: "Calpol (paracetamol) 500 mg oral tablet", form: "Oral tablet", strength: "500 mg", salts: ["S-PARA"] },
  { id: "M-CALS", name: "Calpol (paracetamol) 250 mg/5 mL oral suspension", form: "Oral suspension", strength: "250 mg/5 mL", salts: ["S-PARA"] },
  { id: "M-CALY", name: "Calpol (paracetamol) 120 mg/5 mL oral syrup", form: "Oral syrup", strength: "120 mg/5 mL", salts: ["S-PARA"] },
  { id: "M-DOLT", name: "Dolo (paracetamol) 650 mg oral tablet", form: "Oral tablet", strength: "650 mg", salts: ["S-PARA"] },
  { id: "M-DOLD", name: "Dolo (paracetamol) 100 mg/mL oral drops", form: "Oral drops", strength: "100 mg/mL", salts: ["S-PARA"] },
  { id: "M-PARAG", name: "Paracetamol 500 mg oral tablet", form: "Oral tablet", strength: "500 mg", code: "D0230", salts: ["S-PARA"] },
  { id: "M-CETRZ", name: "Cetrizine (cetirizine hydrochloride) 10 mg oral tablet", form: "Oral tablet", strength: "10 mg", salts: ["S-CET"] },
  { id: "M-CETZ", name: "Cetzine (cetirizine) 10 mg oral tablet", form: "Oral tablet", strength: "10 mg", salts: ["S-CET"] },
  { id: "M-CETG", name: "Cetirizine 10 mg oral tablet", form: "Oral tablet", strength: "10 mg", code: "D0500", salts: ["S-CET"] },
  { id: "M-CEFA", name: "Cefatrizine 500 mg oral capsule", form: "Oral capsule", strength: "500 mg", code: "D0900", salts: ["S-CEFA"] },
  { id: "M-PIRI", name: "Piriton (chlorphenamine maleate) 4 mg oral tablet", form: "Oral tablet", strength: "4 mg", salts: ["S-CHL"] },
  { id: "M-COBA", name: "Cobadex (cyanocobalamin) 1 mg/mL solution for injection", form: "Solution for injection", strength: "1 mg/mL", salts: ["S-B12"] },
  { id: "M-ATAR", name: "Atarax (hydroxyzine hydrochloride) 25 mg oral tablet", form: "Oral tablet", strength: "25 mg", salts: ["S-HYZ"] },
  { id: "M-APRE", name: "Apresoline (hydralazine hydrochloride) 25 mg oral tablet", form: "Oral tablet", strength: "25 mg", salts: ["S-HYL"] },
  { id: "M-ONDEM", name: "Ondem (ondansetron hydrochloride) 4 mg oral tablet", form: "Oral tablet", strength: "4 mg", salts: ["S-ONDA"] },
  { id: "M-AUG", name: "Augmentin 625 (amoxicillin and clavulanic acid) 500 mg/125 mg oral tablet", form: "Film-coated oral tablet", strength: "500 mg", salts: ["S-AMOX", "S-CLAV"] },
  { id: "M-MONLC", name: "Montair LC (levocetirizine and montelukast) 5 mg/10 mg oral tablet", form: "Oral tablet", strength: "5 mg", salts: ["S-LEVO", "S-MONT"] },
  { id: "M-OFOZ", name: "Oflox OZ (ofloxacin and ornidazole) 200 mg/500 mg oral tablet", form: "Oral tablet", strength: "200 mg", salts: ["S-OFLO", "S-ORNI"] },
];

async function seed(db: Db): Promise<void> {
  const rank = new Map(SALTS.map((s) => [s.id, s.productCount]));
  await db.insert(formularySalts).values(SALTS.map((s) => ({ id: s.id, name: s.name, productCount: s.productCount, aliases: s.aliases ?? [], ...AUDIT })));
  await db.insert(formularyMedicines).values(MEDS.map((m) => ({
    id: m.id, brandName: m.name, nameNormalized: normalizeDrugName(m.name), form: m.form, routeClass: "systemic",
    strengthLabel: m.strength ?? null, code: m.code ?? null, saltRank: Math.max(...m.salts.map((s) => rank.get(s) ?? 0)), ...AUDIT,
  })));
  await db.insert(formularyMedicineSalts).values(MEDS.flatMap((m) => m.salts.map((saltId) => ({ medicineId: m.id, saltId, source: "curated" }))));
  await db.insert(opdLasaPairs).values({ id: "L-1", nameA: "hydralazine", nameB: "hydroxyzine" });
}

const ids = (hits: readonly { id: string }[]): string[] => hits.map((h) => h.id);

describe("spec #1213 — the words doctors type", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let off: (() => void) | null = null;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { off?.(); await teardown(); });
  beforeEach(async () => { await truncateAll(db); await seed(db); });

  it("spec #1213 D1: a salt's stored other names find its products — vitamin b12, chlorpheniramine", async () => {
    expect(ids(await searchMedicines(db, "vitamin b12", 10))).toContain("M-COBA");
    expect(ids(await searchMedicines(db, "chlorpheniramine", 10))).toContain("M-PIRI");
    // The strength stays with the synonym.
    expect(ids(await searchMedicines(db, "chlorpheniramine 4", 10))).toContain("M-PIRI");
  });

  it("spec #1213 D2: a one-letter word sticks to its neighbour — pan d is Pan-D, b complex is not amphotericin", async () => {
    expect((await searchMedicines(db, "pan d", 10))[0]?.id).toBe("M-PAND");
    expect((await searchMedicines(db, "pan-d", 10))[0]?.id).toBe("M-PAND");
    expect(ids(await searchMedicines(db, "b complex", 10))).not.toContain("M-AMPH");
    // The letter still reaches the product whose name carries it next to that word.
    expect(ids(await searchMedicines(db, "amphotericin b", 10))).toContain("M-AMPH");
  });

  it("spec #1213 D3: form words narrow by form, and fall back when nothing of that form matches", async () => {
    expect(ids(await searchMedicines(db, "syp calpol", 10)).sort()).toEqual(["M-CALS", "M-CALY"]);
    expect(ids(await searchMedicines(db, "tab dolo", 10))).toEqual(["M-DOLT"]);
    expect(ids(await searchMedicines(db, "drops dolo", 10))).toEqual(["M-DOLD"]);
    // Dolo has no syrup: the search runs without the form word.
    expect(ids(await searchMedicines(db, "syp dolo", 10)).sort()).toEqual(["M-DOLD", "M-DOLT"]);
  });

  it("spec #1213 D4: a misspelt salt shows the nearest salt's products under its own line; a look-alike is never corrected", async () => {
    off = registerOpdLookAlikeCheck();
    const hits = await searchMedicines(db, "cetrizine", 10);
    // The product truly named so comes first, untouched.
    expect(hits[0]?.id).toBe("M-CETRZ");
    expect(hits[0]).not.toHaveProperty("respelled");
    const corrected = hits.filter((h) => h.respelled !== undefined);
    expect(corrected.length).toBeGreaterThan(0);
    // Nearest first: cetirizine's products before any other spelling.
    expect(corrected[0]?.respelled).toBe("Cetirizine");
    expect(ids(corrected)).toEqual(expect.arrayContaining(["M-CETZ", "M-CETG"]));
    const firstOther = corrected.findIndex((h) => h.respelled !== "Cetirizine");
    if (firstOther !== -1) expect(corrected.slice(firstOther).every((h) => h.respelled !== "Cetirizine")).toBe(true);

    // "hydroxizine" is one letter from hydroxyzine, which is on the look-alike list: nothing is corrected.
    const lasa = await searchMedicines(db, "hydroxizine", 10);
    expect(lasa.filter((h) => h.respelled !== undefined)).toEqual([]);

    // A brand name has no salt that close and is never corrected.
    expect((await searchMedicines(db, "calpol", 10)).filter((h) => h.respelled !== undefined)).toEqual([]);
  });

  it("spec #1213 D5: searches that work today keep their first row", async () => {
    const first = async (q: string): Promise<string | undefined> => (await searchMedicines(db, q, 10))[0]?.id;
    expect(await first("paracetamol")).toBe("M-PARAG");
    expect(await first("dolo")).toBe("M-DOLT");
    expect(await first("augmentin")).toBe("M-AUG");
    expect(await first("amox clav")).toBe("M-AUG");
    expect(await first("montelukast levocetirizine")).toBe("M-MONLC");
    expect(await first("oflox oz")).toBe("M-OFOZ");
    expect(await first("ondem")).toBe("M-ONDEM");
  });
});
