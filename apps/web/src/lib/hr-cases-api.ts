import { api } from "./api";
import type {
  HrCaseKind, HrCaseListReply, HrCaseOpenBody, HrCasePeopleReply, HrCaseStepBody, HrCaseView,
} from "../../../../packages/contracts/src/hr-cases";

/**
 * #1184 HR-6 — the case files (`/hr/cases…`). Each kind needs its own permission (`HR_CASE_PERMISSIONS`); the
 * server refuses every other caller. Opening one case is a READ the server records.
 */
export const hrCases = (kind: HrCaseKind, dueSoon: boolean): Promise<HrCaseListReply> =>
  api("GET", `/hr/cases?kind=${kind}${dueSoon ? "&dueSoon=true" : ""}`);
export const hrCase = (id: string): Promise<HrCaseView> => api("GET", `/hr/cases/${encodeURIComponent(id)}`);
export const hrCasePeople = (): Promise<HrCasePeopleReply> => api("GET", "/hr/cases/people");
export const openHrCase = (body: HrCaseOpenBody): Promise<HrCaseView> => api("POST", "/hr/cases", body);
export const addHrCaseStep = (id: string, body: HrCaseStepBody): Promise<HrCaseView> =>
  api("POST", `/hr/cases/${encodeURIComponent(id)}/steps`, body);
