import { api } from "./api";
import type { WireRenderedDocument } from "./print-api";

/**
 * MEDICAL CAMPS #1156 — the camp's wire shapes and calls (`apps/core/src/modules/camps/camps.controller.ts`).
 * Dates arrive as ISO strings.
 */
export type CampTheme = "general" | "diabetes_bp" | "eye" | "women" | "child" | "joint" | "dental" | "other";
export type CampRole = "registration" | "vitals" | "doctor" | "pharmacist" | "guide" | "coordinator";
export const CAMP_THEMES: readonly CampTheme[] = ["general", "diabetes_bp", "eye", "women", "child", "joint", "dental", "other"];
export const CAMP_ROLES: readonly CampRole[] = ["registration", "vitals", "doctor", "pharmacist", "guide", "coordinator"];

export type WireCamp = {
  id: string; title: string; campDate: string; place: string; theme: CampTheme;
  passValidityDays: number; testDiscountPercent: number; createdAt: string;
};
export type WireCampDetail = {
  camp: WireCamp;
  team: { userId: string; role: CampRole }[];
  doctors: { doctorId: string; displayName: string; departmentId: string }[];
};
export type WireCampOptions = {
  doctors: { id: string; displayName: string; departmentId: string }[];
  staff: { id: string; fullName: string; username: string }[];
};
export type WireMedicine = { name: string; dose: string; frequency: string; days: number; qty: number };
export type WireScreening = {
  bpSystolic: number | null; bpDiastolic: number | null; sugarMgdl: number | null; hbGdl: number | null; spo2: number | null;
  heightCm: number | null; weightKg: number | null; bmi: number | null; visionLeft: string | null; visionRight: string | null;
  flags: string[]; highRisk: boolean; recordedAt: string;
};
export type WireRosterRow = {
  registrationId: string; patientId: string; uhid: string; name: string; sex: string; dob: string | null; phone: string | null;
  village: string | null; registeredAt: string; consentWhatsapp: boolean; consentSms: boolean;
  screening: WireScreening | null;
  consult: { doctorId: string; doctorName: string; findings: string | null; advice: string | null; medicines: WireMedicine[] } | null;
  pass: { id: string; code: string; validTo: string; doctorId: string | null; slotStart: string | null } | null;
};
export type WireHouseholdMember = { patientId: string; uhid: string; name: string; sex: string; ageYears: number | null };
export type WireCallRow = {
  registrationId: string; campId: string; campTitle: string; patientId: string; uhid: string; name: string;
  phone: string | null; reason: "high_risk"; flags: string[]; dueBy: string;
};
export type WireSlot = { start: string; end: string; booked: boolean; past: boolean };
export type WirePassStanding = {
  state: "usable" | "used" | "expired" | "not_yet" | "none";
  code: string | null; validTo: string | null; usedOn: string | null; reason: string;
};

export type NewCampInput = {
  title: string; campDate: string; place: string; theme: CampTheme;
  team: { userId: string; role: CampRole }[]; doctorIds: string[];
  passValidityDays?: number; testDiscountPercent?: number;
};
export type RegisterInput = {
  patientId?: string; name: string; phone: string; ageYears: number; sex: "male" | "female" | "other";
  village?: string; consent: { whatsapp: boolean; sms: boolean };
};
export type ScreeningInput = {
  bpSystolic?: number | null; bpDiastolic?: number | null; sugarMgdl?: number | null; hbGdl?: number | null; spo2?: number | null;
  heightCm?: number | null; weightKg?: number | null; visionLeft?: string | null; visionRight?: string | null;
};

export const listCamps = () => api<WireCamp[]>("GET", "/camps");
export const campOptions = () => api<WireCampOptions>("GET", "/camps/options");
export const createCamp = (input: NewCampInput, key?: string) => api<WireCamp>("POST", "/camps", input, key);
export const getCamp = (campId: string) => api<WireCampDetail>("GET", `/camps/${encodeURIComponent(campId)}`);
export const campRoster = (campId: string) => api<WireRosterRow[]>("GET", `/camps/${encodeURIComponent(campId)}/roster`);
export const household = (phone: string) => api<WireHouseholdMember[]>("GET", `/camps/household?phone=${encodeURIComponent(phone)}`);
export const registerAtCamp = (campId: string, input: RegisterInput, key?: string) =>
  api<{ registration: { id: string }; patientId: string; uhid: string; returning: boolean }>(
    "POST", `/camps/${encodeURIComponent(campId)}/registrations`, input, key);
export const saveScreening = (registrationId: string, input: ScreeningInput) =>
  api<{ flags: string[]; highRisk: boolean }>("PUT", `/camps/registrations/${encodeURIComponent(registrationId)}/screening`, input);
export const saveConsult = (registrationId: string, input: { doctorId: string; findings?: string; advice?: string; medicines: WireMedicine[] }) =>
  api<unknown>("PUT", `/camps/registrations/${encodeURIComponent(registrationId)}/consult`, input);
export const issuePass = (registrationId: string, input: { doctorId?: string; slotStart?: string }, key?: string) =>
  api<{ pass: { code: string; validTo: string }; appointment: { slotStart: string } | null }>(
    "POST", `/camps/registrations/${encodeURIComponent(registrationId)}/pass`, input, key);
export const campCard = (registrationId: string, paper: "thermal" | "a4") =>
  api<WireRenderedDocument>("GET", `/camps/registrations/${encodeURIComponent(registrationId)}/card?paper=${paper}`);
export const doctorSlots = (doctorId: string, date: string) =>
  api<WireSlot[]>("GET", `/camps/doctors/${encodeURIComponent(doctorId)}/slots?date=${encodeURIComponent(date)}`);
export const campCalls = (campId?: string) =>
  api<WireCallRow[]>("GET", `/camps/calls${campId === undefined ? "" : `?campId=${encodeURIComponent(campId)}`}`);
export const passStanding = (patientId: string) =>
  api<WirePassStanding[]>("GET", `/camps/passes?patientId=${encodeURIComponent(patientId)}`);

/** `2026-08-17` → `17 Aug 2026`. */
export function dayWords(isoDay: string): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const [y, m, d] = isoDay.slice(0, 10).split("-");
  return `${Number(d)} ${months[Number(m) - 1]} ${y}`;
}

/** An instant on the hospital's clock: `{ day: "2026-08-17", time: "09:30" }`. */
export function istParts(iso: string): { day: string; time: string } {
  const t = new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString();
  return { day: t.slice(0, 10), time: t.slice(11, 16) };
}

/** Today and tomorrow on the hospital's clock, `YYYY-MM-DD`. */
export function istDayPlus(days: number, now: Date = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
}
