import { api } from "./api";
import type {
  HrExposureReportReply, HrExposureUpdateBody, HrHealthCheckBody, HrHepbDoseBody, HrOccHealthDue, HrOccHealthRegister, HrTitreBody,
} from "../../../../packages/contracts/src/hr-occhealth";

/**
 * #1185 HR-7 — the occupational health register (`/hr/occhealth…`). Every route needs `hr.occhealth.manage`
 * (the staff health doctor alone); the server refuses every other caller. Each write answers the person's register.
 */
export const occHealthDue = (): Promise<HrOccHealthDue> => api("GET", "/hr/occhealth/due");
export const occHealthRegister = (staffId: string): Promise<HrOccHealthRegister> =>
  api("GET", `/hr/occhealth/staff/${encodeURIComponent(staffId)}`);
export const recordHepbDose = (staffId: string, body: HrHepbDoseBody): Promise<HrOccHealthRegister> =>
  api("POST", `/hr/occhealth/staff/${encodeURIComponent(staffId)}/hepb-doses`, body);
export const recordTitre = (staffId: string, body: HrTitreBody): Promise<HrOccHealthRegister> =>
  api("POST", `/hr/occhealth/staff/${encodeURIComponent(staffId)}/titres`, body);
export const recordHealthCheck = (staffId: string, body: HrHealthCheckBody): Promise<HrOccHealthRegister> =>
  api("POST", `/hr/occhealth/staff/${encodeURIComponent(staffId)}/checks`, body);
export const updateExposure = (exposureId: string, body: HrExposureUpdateBody): Promise<HrOccHealthRegister> =>
  api("POST", `/hr/occhealth/exposures/${encodeURIComponent(exposureId)}`, body);

/**
 * Any linked login reports its OWN exposure (`POST /hr/exposures/report`, no permission; unlinked → `not_linked`).
 * The route needs a time and a kind word: the page sends "now" and `other` — it never asks or sends the kind of
 * exposure or anything about the source; the staff health doctor records the rest.
 */
export const reportMyExposure = (now: Date = new Date()): Promise<HrExposureReportReply> =>
  api("POST", "/hr/exposures/report", { occurredAt: now.toISOString(), kind: "other" });
