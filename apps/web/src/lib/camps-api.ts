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
  dispensed: { itemName: string; batchNo: string; qty: number; dispensedAt: string }[];
  messagesStopped: boolean;
};
export type WireHouseholdMember = { patientId: string; uhid: string; name: string; sex: string; ageYears: number | null };
export type CallReason = "high_risk" | "no_show" | "booked_not_visited";
export type CallOutcome = "coming" | "rebooked" | "not_coming" | "no_answer" | "call_later" | "wrong_number" | "stop_messages";
export type WireCallRow = {
  registrationId: string; campId: string; campTitle: string; patientId: string; uhid: string; name: string;
  phone: string | null; reason: CallReason; reasons: CallReason[]; flags: string[]; dueBy: string;
  attempts: number; lastOutcome: CallOutcome | null; lastNote: string | null;
  slotStart: string | null; passCode: string | null; passValidTo: string | null;
};
export type WireReconLine = {
  itemId: string; itemName: string; batchId: string; batchNo: string;
  issued: number; dispensed: number; returned: number; onHand: number; missing: number;
};
export type WireCampStock = {
  reconciliation: { campStoreId: string | null; lines: WireReconLine[] };
  inTransit: { in: number; back: number };
  onHand: { itemId: string; itemName: string; onHand: number }[];
  stores: { id: string; code: string; name: string }[];
};
export type WireStockItem = { itemId: string; itemName: string; available: number };
export type WireCampReport = {
  campId: string; registered: number; highRisk: number; booked: number; passes: number; visitedWithinPass: number;
  revenue30Paise: number; revenue90Paise: number; revenue30Final: boolean; revenue90Final: boolean;
  medicinesCostPaise: number; otherCostsPaise: number;
  costs: { id: string; label: string; amountPaise: number; addedAt: string }[];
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

// ── PART 2 (#1156): stock (D5), the call log and rebook (D9), the report (D10) ──
const C = (campId: string) => `/camps/${encodeURIComponent(campId)}`;
const R = (registrationId: string) => `/camps/registrations/${encodeURIComponent(registrationId)}`;
export const campStock = (campId: string) => api<WireCampStock>("GET", `${C(campId)}/stock`);
export const stockItems = (campId: string, storeId: string, q: string) =>
  api<WireStockItem[]>("GET", `${C(campId)}/stock/items?storeId=${encodeURIComponent(storeId)}&q=${encodeURIComponent(q)}`);
export const issueStock = (campId: string, input: { fromStoreId: string; lines: { itemId: string; qty: number }[] }, key?: string) =>
  api<unknown>("POST", `${C(campId)}/stock/issue`, input, key);
export const receiveStock = (campId: string, direction: "in" | "back", key?: string) =>
  api<{ received: number }>("POST", `${C(campId)}/stock/receive`, { direction }, key);
export const returnStock = (campId: string, toStoreId: string, key?: string) =>
  api<unknown>("POST", `${C(campId)}/stock/return`, { toStoreId }, key);
export const dispense = (registrationId: string, lines: { itemId: string; qty: number }[], key?: string) =>
  api<unknown>("POST", `${R(registrationId)}/dispense`, { lines }, key);
export const logCall = (registrationId: string, input: { outcome: CallOutcome; note?: string; nextCallAt?: string }, key?: string) =>
  api<unknown>("POST", `${R(registrationId)}/calls`, input, key);
export const rebook = (registrationId: string, input: { slotStart: string; doctorId?: string }, key?: string) =>
  api<unknown>("POST", `${R(registrationId)}/rebook`, input, key);
export const campReport = (campId: string) => api<WireCampReport>("GET", `${C(campId)}/report`);
export const addCost = (campId: string, input: { label: string; amountPaise: number }, key?: string) =>
  api<unknown>("POST", `${C(campId)}/costs`, input, key);

/** Paise → "₹1,23,456" (Indian grouping, no paise for a camp's round sums). */
export function rupees(paise: number): string {
  return `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
}
