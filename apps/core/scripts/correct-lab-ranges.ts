import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { createDb, withTx } from "../src/kernel/db/client";
import { hasPermission } from "../src/kernel/auth/permissions";
import { istDayString } from "../src/kernel/approvals/cumulative";
import { labAnalytes, labCatalogueImports, labReferenceRanges, labResults, users } from "../src/kernel/db/schema";
import { LAB_RANGE_CORRECTIONS } from "./data/lab-range-corrections";
import type { LabRangeCorrection, LabRangeValues } from "./data/lab-range-corrections";
import type { Db, Tx } from "../src/kernel/db/client";

/**
 * `node dist/scripts/correct-lab-ranges.js --reviewed-by <username> [--apply]`
 *
 * ═══ CORRECTING A BAND THAT IS ALREADY IN THE RANGE BOOK (#1210) ═══
 *
 * `putReferenceRange` refuses a band that overlaps an existing one, and a band cannot be deleted
 * (`lab_results.ref_range_id` references it), so nothing else can correct a wrong range. This script
 * UPDATES the band named in `data/lab-range-corrections.ts` in place:
 *
 *   · the band must hold the listed `expected` values, or already the `corrected` ones (skipped and
 *     reported, so a second run writes nothing); anything else refuses the WHOLE run, naming the band;
 *   · a band missing from the book refuses the whole run too; every check runs before any write;
 *   · `source` names the reviewer and what the band held before; `effective_from` becomes today (IST);
 *     id, created_by and created_at are kept;
 *   · results already entered keep `ref_low` / `ref_high` / `ref_text` as snapshotted at entry (DD2) —
 *     nothing here touches `lab_results`. The unsigned ones still carrying the old range are COUNTED;
 *   · the reviewer must hold the pathologist's grant; one transaction and one `lab_catalogue_imports` row.
 *
 * Dry run by default.
 */
export type RangeChange = {
  analyteCode: string; band: string; rangeId: string; from: string; to: string;
  /** `verification_status = 'unverified'` results of this analyte still carrying this band's old values. */
  unsignedWithOldRange: number;
};

/** Postgres `numeric` reads back as "13.0000": compare as numbers, null only with null. */
function sameNumber(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return Number(a) === Number(b);
}

function holds(row: LabRangeValues, want: LabRangeValues): boolean {
  return sameNumber(row.low, want.low) && sameNumber(row.high, want.high) && (row.text ?? null) === (want.text ?? null);
}

function n(v: string): string { return String(Number(v)); }

/** "13–60", "≥ 5", "≤ 1.2", plus the text when there is one: what a reader of the book would see. */
export function describeRange(v: LabRangeValues): string {
  const nums = v.low !== null && v.high !== null ? `${n(v.low)}–${n(v.high)}`
    : v.low !== null ? `≥ ${n(v.low)}` : v.high !== null ? `≤ ${n(v.high)}` : "";
  const text = v.text ?? "";
  return nums !== "" && text !== "" ? `${nums} (${text})` : nums !== "" ? nums : text;
}

const bandName = (c: LabRangeCorrection): string => `${c.analyteCode} ${c.sex} ${c.ageMinDays}..${c.ageMaxDays} days`;

type Planned = { c: LabRangeCorrection; row: typeof labReferenceRanges.$inferSelect; change: RangeChange };

async function plan(exec: Db | Tx, list: readonly LabRangeCorrection[]): Promise<{ todo: Planned[]; alreadyCorrected: string[] }> {
  const todo: Planned[] = [];
  const alreadyCorrected: string[] = [];
  const problems: string[] = [];
  for (const c of list) {
    const rows = await (exec as Db).select({ r: labReferenceRanges }).from(labReferenceRanges)
      .innerJoin(labAnalytes, eq(labAnalytes.id, labReferenceRanges.analyteId))
      .where(and(
        eq(labAnalytes.code, c.analyteCode), eq(labReferenceRanges.sex, c.sex),
        eq(labReferenceRanges.ageMinDays, c.ageMinDays), eq(labReferenceRanges.ageMaxDays, c.ageMaxDays),
      ));
    if (rows.length === 0) { problems.push(`${bandName(c)}: no such band in the range book`); continue; }
    if (rows.length > 1) { problems.push(`${bandName(c)}: ${rows.length} bands match; correct it by hand`); continue; }
    const row = rows[0]!.r;
    if (holds(row, c.corrected)) { alreadyCorrected.push(bandName(c)); continue; }
    if (!holds(row, c.expected)) {
      problems.push(
        `${bandName(c)} holds ${describeRange(row)}, which is neither the expected ${describeRange(c.expected)} ` +
          `nor the corrected ${describeRange(c.corrected)}; it may be this lab's own edit and is not overwritten`,
      );
      continue;
    }
    const [unsigned] = await (exec as Db).select({ count: sql<number>`count(*)::int` }).from(labResults)
      .where(and(
        eq(labResults.analyteId, row.analyteId), eq(labResults.refRangeId, row.id),
        eq(labResults.verificationStatus, "unverified"),
        row.low === null ? sql`${labResults.refLow} is null` : eq(labResults.refLow, row.low),
        row.high === null ? sql`${labResults.refHigh} is null` : eq(labResults.refHigh, row.high),
      ));
    todo.push({
      c, row,
      change: {
        analyteCode: c.analyteCode, band: `${c.sex} ${c.ageMinDays}..${c.ageMaxDays} days`, rangeId: row.id,
        from: describeRange(row), to: describeRange(c.corrected), unsignedWithOldRange: unsigned?.count ?? 0,
      },
    });
  }
  if (problems.length > 0) throw new Error(`correct-lab-ranges refused, nothing written:\n  ${problems.join("\n  ")}`);
  return { todo, alreadyCorrected };
}

export async function correctLabRanges(
  db: Db, reviewer: string, apply: boolean, now: Date = new Date(),
  list: readonly LabRangeCorrection[] = LAB_RANGE_CORRECTIONS,
): Promise<{ applied: boolean; changes: RangeChange[]; alreadyCorrected: string[] }> {
  const [u] = await db.select({ id: users.id, fullName: users.fullName, username: users.username }).from(users)
    .where(eq(users.username, reviewer));
  if (!u) throw new Error(`no user ${reviewer}`);
  if (!(await hasPermission(db, u.id, "lab.results.verify", "hospital"))) {
    throw new Error(`${reviewer} does not hold the pathologist's grant (lab.results.verify); the review is a pathologist's act`);
  }

  if (!apply) {
    const p = await plan(db, list);
    return { applied: false, changes: p.todo.map((t) => t.change), alreadyCorrected: p.alreadyCorrected };
  }

  const day = istDayString(now);
  return withTx(db, async (tx: Tx) => {
    const p = await plan(tx, list);
    const changes = p.todo.map((t) => t.change);
    if (p.todo.length === 0) return { applied: false, changes, alreadyCorrected: p.alreadyCorrected };

    const importId = newId();
    const applied = p.todo.map((t) => ({
      rangeId: t.row.id, analyteCode: t.c.analyteCode, sex: t.c.sex, ageMinDays: t.c.ageMinDays, ageMaxDays: t.c.ageMaxDays,
      was: { low: t.row.low, high: t.row.high, text: t.row.text }, corrected: t.c.corrected, reason: t.c.reason,
    }));
    await tx.insert(labCatalogueImports).values({
      id: importId, fileNames: "scripts/data/lab-range-corrections.ts",
      fileHash: createHash("sha256").update(JSON.stringify(applied)).digest("hex"),
      importedBy: u.id, startedAt: now,
    });
    for (const t of p.todo) {
      const k = t.c.corrected;
      await tx.update(labReferenceRanges).set({
        low: k.low, high: k.high, text: k.text,
        ...(k.criticalLow !== undefined ? { criticalLow: k.criticalLow } : {}),
        ...(k.criticalHigh !== undefined ? { criticalHigh: k.criticalHigh } : {}),
        source: `Corrected to this lab's kit insert by ${u.fullName} (${u.username}), ${day}: was ${describeRange(t.row)}`,
        effectiveFrom: day,
      }).where(eq(labReferenceRanges.id, t.row.id));
    }
    await tx.update(labCatalogueImports).set({ rangesWritten: p.todo.length, finishedAt: new Date() })
      .where(eq(labCatalogueImports.id, importId));
    return { applied: true, changes, alreadyCorrected: p.alreadyCorrected };
  });
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (url === undefined) throw new Error("correct-lab-ranges: DATABASE_URL is not set");
  const args = process.argv.slice(2);
  const at = args.indexOf("--reviewed-by");
  const reviewer = at >= 0 ? args[at + 1] : undefined;
  if (reviewer === undefined || reviewer.startsWith("--")) throw new Error("usage: --reviewed-by <username> [--apply]");
  const { db, pool } = createDb(url);
  try {
    const r = await correctLabRanges(db, reviewer, args.includes("--apply"));
    for (const c of r.changes) {
      console.log(`  ${c.analyteCode} ${c.band}: ${c.from} -> ${c.to}` +
        ` (${c.unsignedWithOldRange} unsigned result(s) keep ${c.from}, as entered)`);
    }
    for (const b of r.alreadyCorrected) console.log(`  ${b}: already corrected`);
    const verb = r.applied ? "corrected" : r.changes.length === 0 ? "nothing to correct" : "would correct (dry run: add --apply to write)";
    console.log(`correct-lab-ranges — ${r.changes.length} band(s) ${verb}`);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((e: unknown) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
