/**
 * ═══ THE COVER RULE — SAFETY DAYS BY VED, COVER DAYS BY ABC (decision 0101 Q8; ruling 0103 Q4) ═══
 *
 * One table for every store that buys by it: the central Stores planner (`stores/planner-math.ts`, decision 0101) and
 * the pharmacy's weekly suggested levels (`pharmacy/levels.ts`, #1067, ruling 0103 Q4). Safety days on top of the
 * lead time — Vital 15, Essential 7, Desirable 3 — then the days of use an order covers — A 7, B 15, C 30. An item with
 * no class is Essential and B (the middle row). Changing a number here is a new ruling, not an edit.
 *
 * Pure, no imports: it lives in contracts so the two modules read ONE copy without either importing the other.
 */
export type SafetyDays = { V: number; E: number; D: number };
export type CoverDays = { A: number; B: number; C: number };

export const COVER_RULE_SAFETY_DAYS: Readonly<SafetyDays> = { V: 15, E: 7, D: 3 };
export const COVER_RULE_COVER_DAYS: Readonly<CoverDays> = { A: 7, B: 15, C: 30 };

/** The class letter a stored value stands for: `V` / `E` / `D`, unknown or blank = `E`. */
export function vedLetterOf(ved: string | null | undefined): "V" | "E" | "D" {
  const k = (ved ?? "").trim().toUpperCase().charAt(0);
  return k === "V" ? "V" : k === "D" ? "D" : "E";
}
/** `A` / `B` / `C`, unknown or blank = `B`. */
export function abcLetterOf(abc: string | null | undefined): "A" | "B" | "C" {
  const k = (abc ?? "").trim().toUpperCase().charAt(0);
  return k === "A" ? "A" : k === "C" ? "C" : "B";
}

export function safetyDaysOf(ved: string | null | undefined, t: SafetyDays = COVER_RULE_SAFETY_DAYS): number {
  return t[vedLetterOf(ved)];
}
export function coverDaysOf(abc: string | null | undefined, t: CoverDays = COVER_RULE_COVER_DAYS): number {
  return t[abcLetterOf(abc)];
}
