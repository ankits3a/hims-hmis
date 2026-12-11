import type { HrEmploymentType, HrLifecycle, HrStatusWord } from "@hmis/contracts";
import { IST_UTC_OFFSET_MINUTES } from "../../kernel/approvals/cumulative";

/**
 * HR dates are IST CALENDAR DATES as `YYYY-MM-DD` strings, end to end. "Now" becomes an IST date once
 * (`istDate`), and every comparison after that is between strings of one shape.
 */
const IST_OFFSET_MS = IST_UTC_OFFSET_MINUTES * 60_000;

export function istDate(now: Date): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Calendar months; a day past the target month's end lands on its last day (31 Aug + 6 months = 28/29 Feb). */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/** 00:00 IST of `date`, as an instant. */
export function istMidnight(date: string): Date {
  return new Date(`${date}T00:00:00+05:30`);
}

/** "13 Dec" — the bell's short date. */
export function shortDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** "13 Dec 2026" — the credential reminder's date (#1179). */
export function longDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The house default probation (DECIDED, policy section 2): permanent six months from joining; a fixed
 * term of twelve months or more three months; a shorter fixed term, and every other type, none.
 */
export function defaultProbationEnd(type: HrEmploymentType, joiningDate: string, contractEndsOn: string | null): string | null {
  if (type === "permanent") return addMonths(joiningDate, 6);
  if (type === "fixed_term" && contractEndsOn !== null && contractEndsOn >= addMonths(joiningDate, 12)) return addMonths(joiningDate, 3);
  return null;
}

/** The word a person reads on `asOf`: an active record whose joining date is still ahead is `joining`. */
export function statusWord(lifecycle: HrLifecycle, joiningDate: string, asOf: string): HrStatusWord {
  if (lifecycle === "active" && joiningDate > asOf) return "joining";
  return lifecycle;
}

/** The last ten digits of an Indian mobile (`+91 98…`, `098…`, spaces and dashes), or null when it is not one. */
export function normaliseMobile(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  let d = raw.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}
