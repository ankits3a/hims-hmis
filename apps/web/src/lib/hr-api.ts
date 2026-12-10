import { api } from "./api";
import type {
  HrChangeBody, HrChecklist, HrChecklistStatus, HrDetailsBody, HrHistoryItem, HrImportReply, HrJoinBody, HrStaffList, HrStaffRecord,
  HrWaitingForLogin,
} from "../../../../packages/contracts/src/hr-staff";

/**
 * #1178 HR-0 — the staff records (`/hr/staff…`, `hr.staff.read` / `hr.staff.manage`) and the
 * administrator's "Waiting for a login" (`/admin/users/waiting-for-login`, `auth.users.manage`).
 * Every act answers the record as it now reads, so a drawer redraws from one reply.
 */
export type HrListFilters = {
  q?: string; type?: string; departmentId?: string; status?: string;
  needsLogin?: boolean; noPin?: boolean; toConfirm?: boolean; probationDueDays?: number;
};

export function hrListQueryString(f: HrListFilters): string {
  const p = new URLSearchParams();
  if (f.q !== undefined && f.q.trim() !== "") p.set("q", f.q.trim());
  if (f.type) p.set("type", f.type);
  if (f.departmentId) p.set("departmentId", f.departmentId);
  if (f.status) p.set("status", f.status);
  if (f.needsLogin) p.set("needsLogin", "true");
  if (f.noPin) p.set("noPin", "true");
  if (f.toConfirm) p.set("toConfirm", "true");
  if (f.probationDueDays !== undefined) p.set("probationDueDays", String(f.probationDueDays));
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
}

export const listHrStaff = (f: HrListFilters): Promise<HrStaffList> => api("GET", `/hr/staff${hrListQueryString(f)}`);
export const getHrStaff = (id: string): Promise<HrStaffRecord> => api("GET", `/hr/staff/${encodeURIComponent(id)}`);
export const hrHistory = (id: string): Promise<{ items: HrHistoryItem[] }> => api("GET", `/hr/staff/${encodeURIComponent(id)}/history`);
export const joinHrStaff = (body: HrJoinBody): Promise<HrStaffRecord> => api("POST", "/hr/staff", body);
export const changeHrDetails = (id: string, body: HrDetailsBody): Promise<HrStaffRecord> => api("PATCH", `/hr/staff/${encodeURIComponent(id)}`, body);
export const changeHrJob = (id: string, body: HrChangeBody): Promise<HrStaffRecord> => api("POST", `/hr/staff/${encodeURIComponent(id)}/changes`, body);
export const confirmHrStaff = (id: string, confirmedOn: string): Promise<HrStaffRecord> => api("POST", `/hr/staff/${encodeURIComponent(id)}/confirm`, { confirmedOn });
export const setHrPin = (id: string, pin: string): Promise<HrStaffRecord> => api("PUT", `/hr/staff/${encodeURIComponent(id)}/attendance-pin`, { pin });
export const recordHrNotice = (id: string, body: { lastWorkingDay: string; exitReason: string }): Promise<HrStaffRecord> =>
  api("POST", `/hr/staff/${encodeURIComponent(id)}/notice`, body);
export const hrExitNow = (id: string, body: { lastWorkingDay: string; exitReason: string }): Promise<HrStaffRecord> =>
  api("POST", `/hr/staff/${encodeURIComponent(id)}/exit-now`, body);
export const setHrChecklistItem = (id: string, list: HrChecklist, itemKey: string, body: { status: HrChecklistStatus; note?: string }): Promise<HrStaffRecord> =>
  api("PATCH", `/hr/staff/${encodeURIComponent(id)}/checklist/${list}/${encodeURIComponent(itemKey)}`, body);
export const importHrStaff = (dryRun: boolean): Promise<HrImportReply> => api("POST", "/hr/staff/import", { dryRun });
export const waitingForLogin = (): Promise<{ rows: HrWaitingForLogin[] }> => api("GET", "/admin/users/waiting-for-login");
