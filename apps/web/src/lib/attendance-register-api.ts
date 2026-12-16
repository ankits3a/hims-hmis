import { api, apiDownload } from "./api";
import type { DayWord } from "@hmis/contracts";

/**
 * #1175 — the wire contract of the register routes in `modules/attendance/attendance.controller.ts`,
 * transcribed. Everyone's days with check-in, check-out, hours and minutes late and early, for holders
 * of `attendance.all.read` (HR & payroll, the owner, the MS, the committee). No mobile, no Aadhaar.
 */
export type WireRegisterDay = {
  date: string; word: DayWord; status: string; firstIn: string | null; lastOut: string | null; hours: number | null;
  lateMinutes: number | null; earlyMinutes: number | null; onePunch: boolean;
  /** #1229 D8 — HMIS could judge late: a null `lateMinutes` is "within the grace". Absent from an older server. */
  lateKnown?: boolean;
};
export type WireTotals = {
  present: number; absent: number; leave: number; off: number; short: number; unknown: number;
  lateDays: number; lateMinutes: number; earlyMinutes: number; hours: number;
};
export type WirePerson = { pin: string; name: string; dept: string | null; post: string | null };
export type WireRegisterPerson = WirePerson & { hasLogin: boolean; days: WireRegisterDay[]; totals: WireTotals };
export type WireRegister = { from: string; to: string; depts: string[]; people: WireRegisterPerson[] };
export type WireYearPerson = WirePerson & { hasLogin: boolean; months: (WireTotals & { month: string })[]; totals: WireTotals };
export type WireYear = { year: number; depts: string[]; people: WireYearPerson[] };
/** One person's page, the manager's shape (`detail: "full"`). */
export type WirePersonDay = {
  date: string; firstIn: string | null; lastOut: string | null; hoursWorked: number | null; status: string; known: boolean;
  shiftName: string | null; locked: boolean; lateMinutes: number | null; earlyMinutes: number | null; lateKnown?: boolean;
};
export type WirePersonRange = { detail: "full"; person: WirePerson; from: string; to: string; days: WirePersonDay[] };

export type RegisterFilter = { dept?: string; q?: string };

function qs(params: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
}
const filterParams = (f: RegisterFilter) => ({ dept: f.dept, q: f.q?.trim() === "" ? undefined : f.q?.trim() });

export function readRegister(from: string, to: string, f: RegisterFilter): Promise<WireRegister> {
  return api("GET", `/attendance/register${qs({ from, to, ...filterParams(f) })}`);
}
export function readYear(year: number, f: RegisterFilter): Promise<WireYear> {
  return api("GET", `/attendance/year${qs({ year, ...filterParams(f) })}`);
}
export function readPerson(pin: string, from: string, to: string): Promise<WirePersonRange> {
  return api("GET", `/attendance/person/${encodeURIComponent(pin)}${qs({ from, to })}`);
}
/** The server names the file and writes the audit event; the browser only saves it. */
export function downloadRegister(from: string, to: string, f: RegisterFilter): Promise<void> {
  return apiDownload(`/attendance/register/csv${qs({ from, to, ...filterParams(f) })}`, `attendance-register-${from}-to-${to}.csv`);
}
export function downloadYear(year: number, f: RegisterFilter): Promise<void> {
  return apiDownload(`/attendance/year/csv${qs({ year, ...filterParams(f) })}`, `attendance-year-${String(year)}.csv`);
}
