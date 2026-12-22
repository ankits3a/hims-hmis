import { HR_COMP_OFF, HR_COMP_OFF_DAYS } from "@hmis/contracts";
import { addDays } from "./dates";
import type { Entry } from "./leave";

/**
 * HR-9 (#1236) — COMP OFF, DAY BY DAY. Pure arithmetic over one person's `comp_off` ledger rows.
 *
 * Each day earned (or added by HR) is good through its 60th day. A leave uses the OLDEST day still good on
 * the leave's first date; what no day covers is short, and the next day earned makes it up. A leave that
 * was cancelled (a `taken` with its `returned`) never was, so its day is free again. Lapse rows are the
 * RESULT of this walk and are never an input to it.
 */
export type CompOffLot = { date: string; unused: number };
const half = (n: number): number => Math.round(n * 2) / 2;
export const lastDayToUse = (worked: string): string => addDays(worked, HR_COMP_OFF_DAYS);

export function compOffWalk(entries: readonly Entry[]): { lots: CompOffLot[]; short: Map<string, number> } {
  const returned = new Set(entries.filter((e) => e.source === "returned").map((e) => e.absenceId));
  const rows = entries.filter((e) => e.kind === HR_COMP_OFF && e.source !== "lapse" && !(e.absenceId !== null && returned.has(e.absenceId)))
    .sort((a, b) => (a.onDate !== b.onDate ? (a.onDate < b.onDate ? -1 : 1) : b.days - a.days || a.createdAt.getTime() - b.createdAt.getTime()));
  const lots: CompOffLot[] = [];
  const short = new Map<string, number>();
  let owed = 0;
  for (const e of rows) {
    if (e.days >= 0) {
      const paid = Math.min(owed, e.days);
      owed = half(owed - paid);
      const lot = lots.find((l) => l.date === e.onDate);
      if (lot === undefined) lots.push({ date: e.onDate, unused: half(e.days - paid) });
      else lot.unused = half(lot.unused + e.days - paid);
      continue;
    }
    let need = -e.days;
    for (const lot of lots) {
      if (need <= 0) break;
      if (lastDayToUse(lot.date) < e.onDate) continue;
      const used = Math.min(lot.unused, need);
      lot.unused = half(lot.unused - used);
      need = half(need - used);
    }
    short.set(e.id, need);
    owed = half(owed + need);
  }
  return { lots, short };
}

/** The days a leave starting on `date` could still use: every approved leave ahead already counted. */
export function compOffFree(entries: readonly Entry[], date: string): number {
  return half(compOffWalk(entries).lots.filter((l) => l.date <= date && date <= lastDayToUse(l.date)).reduce((n, l) => n + l.unused, 0));
}

export type CompOffLapse = { onDate: string; days: number; period: string; back: boolean };
/**
 * THE LAPSE ROWS OWED ON `today`: for each day whose 60 days have passed, what is unused less what has
 * already lapsed. Writing them makes the next call empty. The first row's period is the day worked; a later
 * correction (a leave cancelled after the 60 days, or one approved late for a date inside them, which takes a
 * lapse BACK) is the same day with `#2`, `#3`….
 */
export function lapsesDue(entries: readonly Entry[], today: string): CompOffLapse[] {
  return compOffWalk(entries).lots.flatMap((l): CompOffLapse[] => {
    const onDate = addDays(lastDayToUse(l.date), 1);
    if (onDate > today) return [];
    const written = entries.filter((e) => e.kind === HR_COMP_OFF && e.source === "lapse" && (e.period === l.date || e.period?.startsWith(`${l.date}#`) === true));
    const due = half(l.unused + written.reduce((n, e) => n + e.days, 0));
    if (due === 0) return [];
    return [{ onDate, days: -due, period: written.length === 0 ? l.date : `${l.date}#${String(written.length + 1)}`, back: due < 0 }];
  });
}
