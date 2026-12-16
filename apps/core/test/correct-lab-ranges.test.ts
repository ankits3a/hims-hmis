import { and, eq } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "./helpers/db";
import { ensureRole, mkUser } from "./helpers/opd";
import { grantLabResultPermissions, runLabOrder, seedLabDeskBase } from "./helpers/lab";
import { grantPermissionToRole, syncPermissions } from "../src/kernel/auth/permissions";
import { ModuleRegistry } from "../src/kernel/modules/loader";
import { labAnalytes, labCatalogueImports, labReferenceRanges, labResults, registrationConfig } from "../src/kernel/db/schema";
import { labManifest } from "../src/modules/lab/manifest";
import { correctLabRanges } from "../scripts/correct-lab-ranges";
import { LAB_RANGE_CORRECTIONS } from "../scripts/data/lab-range-corrections";
import { LAB_CATALOGUE_STANDARD_DATA } from "../scripts/data/lab-catalogue-standard";
import { seedLabCatalogue } from "../scripts/seed-lab-catalogue";
import type { LabRangeCorrection } from "../scripts/data/lab-range-corrections";
import type { Db } from "../src/kernel/db/client";

/**
 * #1210 — owner 2026-12-16: serum lipase reads 13–60 U/L; the lab's kit insert says 0–160. The band is
 * corrected IN PLACE by a reviewed, audited run; results already entered keep the range they were
 * entered against. The golden fixture (`test/fixtures/lab-catalogue.json`) still holds 13–60, which is
 * what production holds today.
 */
describe("correct-lab-ranges", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  const NOW = new Date("2026-12-16T05:00:00Z");

  async function lipBand(): Promise<typeof labReferenceRanges.$inferSelect> {
    const rows = await db.select({ r: labReferenceRanges }).from(labReferenceRanges)
      .innerJoin(labAnalytes, eq(labAnalytes.id, labReferenceRanges.analyteId))
      .where(and(eq(labAnalytes.code, "LIP"), eq(labReferenceRanges.sex, "any")));
    expect(rows).toHaveLength(1);
    return rows[0]!.r;
  }

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });

  describe("against the range book", () => {
    beforeEach(async () => {
      await truncateAll(db);
      await db.insert(registrationConfig).values({ id: "main", uhidPrefix: "HMS", updatedBy: "t" }).onConflictDoNothing();
      const registry = new ModuleRegistry();
      registry.install(labManifest);
      await syncPermissions(db, registry);
      await ensureRole(db, "pathologist");
      for (const p of ["lab.catalogue.manage", "lab.results.verify"]) await grantPermissionToRole(db, registry, "pathologist", p);
      const { actor } = await mkUser(db, "admin", ["pathologist"]);
      await mkUser(db, "lab.desk", ["lab_reception"]);
      await seedLabCatalogue(db, actor);
    });

    it("the reviewed list is the one lipase correction, and the standard catalogue now says 0–160", () => {
      expect(LAB_RANGE_CORRECTIONS).toEqual([{
        analyteCode: "LIP", sex: "any", ageMinDays: 0, ageMaxDays: 36500,
        expected: { low: "13", high: "60", text: null },
        corrected: { low: "0", high: "160", text: null },
        reason: "Lab's kit insert (owner 2026-12-16, #1210)",
      }]);
      const lip = LAB_CATALOGUE_STANDARD_DATA.referenceRanges.filter((r) => r.analyteCode === "LIP");
      expect(lip.map((r) => [r.low, r.high])).toEqual([["0", "160"]]);
    });

    it("refuses a reviewer who is not a pathologist", async () => {
      await expect(correctLabRanges(db, "lab.desk", true, NOW)).rejects.toThrow(/pathologist's grant/);
      expect(Number((await lipBand()).high)).toBe(60);
    });

    it("dry run reports the change and writes nothing", async () => {
      const before = await lipBand();
      const dry = await correctLabRanges(db, "admin", false, NOW);
      expect(dry.applied).toBe(false);
      expect(dry.changes).toEqual([{
        analyteCode: "LIP", band: "any 0..36500 days", rangeId: before.id, from: "13–60", to: "0–160", unsignedWithOldRange: 0,
      }]);
      expect(dry.alreadyCorrected).toEqual([]);
      expect(await lipBand()).toEqual(before);
      expect(await db.select().from(labCatalogueImports)).toHaveLength(0);
    });

    it("--apply corrects the band in place and writes one import row; a second run writes nothing", async () => {
      const before = await lipBand();
      const done = await correctLabRanges(db, "admin", true, NOW);
      expect([done.applied, done.changes.length]).toEqual([true, 1]);

      const after = await lipBand();
      expect([after.id, after.createdBy, after.createdAt]).toEqual([before.id, before.createdBy, before.createdAt]);
      expect([Number(after.low), Number(after.high), after.text]).toEqual([0, 160, null]);
      expect(after.source).toBe("Corrected to this lab's kit insert by admin (admin), 2026-12-16: was 13–60");
      expect(after.effectiveFrom).toBe("2026-12-16");

      const imports = await db.select().from(labCatalogueImports);
      expect(imports).toHaveLength(1);
      expect([imports[0]!.fileNames, imports[0]!.rangesWritten, imports[0]!.analytesWritten, imports[0]!.orderablesWritten])
        .toEqual(["scripts/data/lab-range-corrections.ts", 1, 0, 0]);
      expect(imports[0]!.fileHash).toMatch(/^[0-9a-f]{64}$/);
      expect(imports[0]!.finishedAt).not.toBeNull();

      const again = await correctLabRanges(db, "admin", true, NOW);
      expect([again.applied, again.changes, again.alreadyCorrected]).toEqual([false, [], ["LIP any 0..36500 days"]]);
      expect(await lipBand()).toEqual(after);
      expect(await db.select().from(labCatalogueImports)).toHaveLength(1);
    });

    it("a band holding values that are neither expected nor corrected refuses the WHOLE run and writes nothing", async () => {
      const band = await lipBand();
      await db.update(labReferenceRanges).set({ low: "10", high: "70" }).where(eq(labReferenceRanges.id, band.id));
      // A correction that WOULD apply on its own, listed first: the refusal of the second must keep it unwritten.
      const list: LabRangeCorrection[] = [
        { analyteCode: "AMY", sex: "any", ageMinDays: 0, ageMaxDays: 36500,
          expected: { low: "28", high: "100", text: null }, corrected: { low: "1", high: "200", text: null }, reason: "t" },
        ...LAB_RANGE_CORRECTIONS,
      ];
      const amyBefore = (await db.select({ r: labReferenceRanges }).from(labReferenceRanges)
        .innerJoin(labAnalytes, eq(labAnalytes.id, labReferenceRanges.analyteId)).where(eq(labAnalytes.code, "AMY")));
      await expect(correctLabRanges(db, "admin", true, NOW, list)).rejects.toThrow(/LIP any 0\.\.36500 days holds 10–70/);
      const amyAfter = (await db.select({ r: labReferenceRanges }).from(labReferenceRanges)
        .innerJoin(labAnalytes, eq(labAnalytes.id, labReferenceRanges.analyteId)).where(eq(labAnalytes.code, "AMY")));
      expect(amyAfter).toEqual(amyBefore);
      expect([Number((await lipBand()).low), Number((await lipBand()).high)]).toEqual([10, 70]);
      expect(await db.select().from(labCatalogueImports)).toHaveLength(0);
    });

    it("a band that is not in the book refuses the whole run", async () => {
      const list: LabRangeCorrection[] = [
        ...LAB_RANGE_CORRECTIONS,
        { analyteCode: "LIP", sex: "male", ageMinDays: 0, ageMaxDays: 36500,
          expected: { low: "13", high: "60", text: null }, corrected: { low: "0", high: "160", text: null }, reason: "t" },
      ];
      await expect(correctLabRanges(db, "admin", false, NOW, list)).rejects.toThrow(/LIP male 0\.\.36500 days: no such band/);
      await expect(correctLabRanges(db, "admin", true, NOW, list)).rejects.toThrow(/no such band/);
      expect(Number((await lipBand()).high)).toBe(60);
      expect(await db.select().from(labCatalogueImports)).toHaveLength(0);
    });
  });

  describe("results already entered", () => {
    let unregister: (() => void) | undefined;
    afterEach(() => { unregister?.(); unregister = undefined; });

    it("a result entered before the correction keeps ref 13–60; the unsigned ones are counted, not touched", async () => {
      await truncateAll(db);
      const fx = await seedLabDeskBase(db);
      unregister = fx.unregister;
      await grantLabResultPermissions(db, fx);
      const band = await lipBand();
      const [lip] = await db.select().from(labAnalytes).where(eq(labAnalytes.code, "LIP"));

      /**
       * LIPASE is not priced in the desk fixture's tariff, so the order item is an AMYLASE one and the LIP
       * rows are written as `enterResult` writes them: the band's id and its values snapshotted at entry.
       */
      const run = await runLabOrder(db, fx, ["AMYLASE"], { verify: false });
      const itemId = run.itemIds[0]!;
      const base = {
        orderItemId: itemId, analyteId: lip!.id, valueNumeric: "65", unit: "U/L", flag: "H",
        refLow: band.low, refHigh: band.high, refText: band.text, refRangeId: band.id,
        enteredByType: "user", enteredById: fx.bench.id, entryMode: "manual",
      };
      const unsignedId = newId();
      const signedId = newId();
      await db.insert(labResults).values([
        { ...base, id: unsignedId },
        { ...base, id: signedId, verificationStatus: "verified", verifiedBy: fx.pathologist.id, verifiedAt: NOW },
      ]);

      const dry = await correctLabRanges(db, "dr.iyer", false, NOW);
      expect(dry.changes.map((c) => c.unsignedWithOldRange)).toEqual([1]);
      await correctLabRanges(db, "dr.iyer", true, NOW);

      expect(Number((await lipBand()).high)).toBe(160);
      const rows = await db.select().from(labResults).where(eq(labResults.analyteId, lip!.id));
      expect(rows.map((r) => [r.id === signedId ? "signed" : "unsigned", Number(r.refLow), Number(r.refHigh), r.refRangeId, r.flag]).sort())
        .toEqual([["signed", 13, 60, band.id, "H"], ["unsigned", 13, 60, band.id, "H"]]);
    });
  });
});
