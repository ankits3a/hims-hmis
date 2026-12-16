/**
 * ═══ REVIEWED CORRECTIONS TO REFERENCE BANDS ALREADY IN THE RANGE BOOK (#1210) ═══
 *
 * Read by `scripts/correct-lab-ranges.ts`. Each entry names ONE band exactly (analyte, sex, age band in
 * days), the values that band must hold NOW, and the values it is corrected to. A band holding anything
 * else is refused, so a hospital's own edit is never overwritten silently. Numbers are strings, as the
 * catalogue's are; they are compared as numbers.
 *
 * Append to this list; never edit an entry that has been applied (the band now holds `corrected`, and a
 * rerun skips it as already corrected).
 */
export type LabRangeValues = { low: string | null; high: string | null; text: string | null };

export type LabRangeCorrection = {
  analyteCode: string;
  sex: "male" | "female" | "other" | "any";
  ageMinDays: number;
  ageMaxDays: number;
  expected: LabRangeValues;
  corrected: LabRangeValues & { criticalLow?: string | null; criticalHigh?: string | null };
  reason: string;
};

export const LAB_RANGE_CORRECTIONS: readonly LabRangeCorrection[] = [
  {
    analyteCode: "LIP", sex: "any", ageMinDays: 0, ageMaxDays: 36500,
    expected: { low: "13", high: "60", text: null },
    corrected: { low: "0", high: "160", text: null },
    reason: "Lab's kit insert (owner 2026-12-16, #1210)",
  },
];
