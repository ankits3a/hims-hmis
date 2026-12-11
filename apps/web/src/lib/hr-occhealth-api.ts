import { api } from "./api";
import type {
  HrExposureKind, HrExposureReportReply, HrExposureUpdateBody, HrHealthCheckBody, HrHepbDoseBody, HrOccHealthDue, HrOccHealthRegister, HrTitreBody,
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
 * It sends "now" and the kind the person pressed — the kind goes to the register only, never into the alert — and
 * nothing about the source; the staff health doctor records the rest.
 */
export const reportMyExposure = (kind: HrExposureKind, now: Date = new Date()): Promise<HrExposureReportReply> =>
  api("POST", "/hr/exposures/report", { occurredAt: now.toISOString(), kind });
