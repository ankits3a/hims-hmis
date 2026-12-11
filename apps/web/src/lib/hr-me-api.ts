import { api } from "./api";
import type {
  HrCorrectionField, HrCorrectionStatus, HrCorrectionsReply, HrMeReply, HrMyCorrection, HrMyCorrectionsReply,
} from "../../../../packages/contracts/src/hr-me";
import type { HrMeHealthReply } from "../../../../packages/contracts/src/hr-occhealth";

/* #1182 HR-4 — My HR and the correction requests (`apps/core/src/modules/hr/me.controller.ts`). */

/** The fields a person may ask HR to correct, in the order the form lists them. */
export const CORRECTION_FIELDS: readonly HrCorrectionField[] = ["mobile", "email", "emergency_name", "emergency_phone", "date_of_birth", "full_name"];

export const fetchMyHr = (): Promise<HrMeReply> => api("GET", "/hr/me");
/** #1205 — the signed-in person's own health due dates (dates only). */
export const fetchMyHealth = (): Promise<HrMeHealthReply> => api("GET", "/hr/me/health");
export const fetchMyCorrections = (): Promise<HrMyCorrectionsReply> => api("GET", "/hr/me/corrections");
export const fileCorrection = (body: { field: HrCorrectionField; newValue: string; note?: string }): Promise<HrMyCorrection> =>
  api("POST", "/hr/me/corrections", body);
export const fetchCorrections = (status: HrCorrectionStatus = "open"): Promise<HrCorrectionsReply> => api("GET", `/hr/corrections?status=${status}`);
export const applyCorrection = (id: string): Promise<HrCorrectionsReply> => api("POST", `/hr/corrections/${encodeURIComponent(id)}/apply`);
export const declineCorrection = (id: string, note: string): Promise<HrCorrectionsReply> =>
  api("POST", `/hr/corrections/${encodeURIComponent(id)}/decline`, { note });
