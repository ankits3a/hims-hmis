import { dateLocale } from "../lib/date-locale";
/**
 * #1178 HR-0 — the Staff screen's words and small pure helpers. The server filters (every chip is a
 * query parameter of `GET /hr/staff`); nothing here decides who is who.
 */
export const HR_TYPES = ["permanent", "fixed_term", "resident", "intern", "guest_consultant", "outsourced", "to_confirm"] as const;
export const HR_STATUSES = ["joining", "active", "on_notice", "left"] as const;
export const HR_GENDERS_WEB = ["male", "female", "other"] as const;
export const HR_NOTICE_REASONS = ["resigned", "retired", "contract_ended", "terminated"] as const;
export const HR_EXIT_NOW_REASONS = ["death", "dismissal", "absconded"] as const;
export const HR_GRADES = [
  "professor", "associate_professor", "assistant_professor", "senior_resident", "jr1", "jr2", "jr3", "intern", "medical_officer",
  "nursing_superintendent", "ward_sister", "staff_nurse", "technician", "pharmacist", "admin", "support",
] as const;
/**
 * The toggle chips, in the order the screen shows them. `probation` asks for the next 30 days. #1179 adds
 * `expired`, `expiring`, `missing` (one credential state at a time: the server takes one, so picking one
 * clears the other two) and `reviewDue` (privileges). #1181 adds `trainingOverdue` (any active course).
 */
export const HR_CHIPS = ["needsLogin", "noPin", "toConfirm", "probation", "expired", "expiring", "missing", "reviewDue", "trainingOverdue"] as const;
export type HrChip = (typeof HR_CHIPS)[number];
export const PROBATION_WINDOW_DAYS = 30;
export const CREDENTIAL_CHIPS = ["expired", "expiring", "missing"] as const satisfies readonly HrChip[];

export const CHIP_TEST_ID: Record<HrChip, string> = {
  needsLogin: "hr-chip-needs-login", noPin: "hr-chip-no-pin", toConfirm: "hr-chip-to-confirm", probation: "hr-chip-probation",
  expired: "hr-chip-expired", expiring: "hr-chip-expiring", missing: "hr-chip-missing", reviewDue: "hr-chip-review-due",
  trainingOverdue: "hr-chip-training-overdue",
};

/** #1179 — the credential keys the Add form offers (contracts `HR_CREDENTIAL_KEYS`), council registrations first. */
export const HR_CREDENTIAL_KEYS_WEB = [
  "nursing_council", "nmr", "smr", "pharmacy_council", "bls", "acls", "nrp", "ventilator", "chemo", "pcpndt_registered", "aerb_rso",
] as const;

/** Today as an IST calendar date (`YYYY-MM-DD`), for the date boxes' defaults. */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** "2 Jan 2026" from `2026-01-02`; empty for none. */
export function showDate(d: string | null | undefined): string {
  if (d === null || d === undefined || d === "") return "";
  return new Date(`${d}T00:00:00Z`).toLocaleDateString(dateLocale(undefined, "en-GB"), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase();
}
