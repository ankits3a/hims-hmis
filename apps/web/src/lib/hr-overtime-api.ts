import { ApiError, api, apiDownload } from "./api";
import type {
  HrMyOvertimeReply, HrOvertimeActReply, HrOvertimeAskBody, HrOvertimeEnterBody, HrOvertimeMonthReply, HrOvertimePeopleReply, HrOvertimeShow,
  HrOvertimeToDecideReply,
} from "../../../../packages/contracts/src/hr-overtime";

/* #1236 HR-9 — overtime and comp off (`apps/core/src/modules/hr/overtime.controller.ts`). Hours in 0.5 steps, never money. */

export const myOvertime = (): Promise<HrMyOvertimeReply> => api("GET", "/hr/me/overtime");
export const askOvertime = (body: HrOvertimeAskBody): Promise<HrOvertimeActReply> => api("POST", "/hr/me/overtime", body);
export const cancelMyOvertime = (id: string): Promise<HrOvertimeActReply> => api("POST", `/hr/me/overtime/${encodeURIComponent(id)}/cancel`, {});
export const overtimeToDecide = (): Promise<HrOvertimeToDecideReply> => api("GET", "/hr/overtime/to-decide");
export const overtimePeople = (): Promise<HrOvertimePeopleReply> => api("GET", "/hr/overtime/people");
export const enterOvertime = (body: HrOvertimeEnterBody): Promise<HrOvertimeActReply> => api("POST", "/hr/overtime", body);
export const decideOvertime = (id: string, approve: boolean, note?: string): Promise<HrOvertimeActReply> =>
  api("POST", `/hr/overtime/${encodeURIComponent(id)}/decide`, { approve, ...(note === undefined ? {} : { note }) });

export type OvertimeFilter = { month: string; q?: string; departmentId?: string; show?: HrOvertimeShow };
function qs(f: OvertimeFilter): string {
  const p = new URLSearchParams({ month: f.month });
  for (const k of ["q", "departmentId", "show"] as const) { const v = f[k]?.trim(); if (v !== undefined && v !== "") p.set(k, v); }
  return p.toString();
}
export const overtimeMonth = (f: OvertimeFilter): Promise<HrOvertimeMonthReply> => api("GET", `/hr/overtime?${qs(f)}`);
/** The same rows as the screen; the server names the file and writes the audit event. */
export const downloadOvertime = (f: OvertimeFilter): Promise<void> => apiDownload(`/hr/overtime/csv?${qs(f)}`, `overtime-${f.month}.csv`);

/** The server's refusal in plain words; anything unknown is one general sentence. */
export function overtimeErrorText(e: unknown, t: (k: string, o?: Record<string, unknown>) => string): string {
  const code = e instanceof ApiError ? (e.body as { code?: unknown } | null)?.code : undefined;
  return typeof code === "string" ? t(`hrOvertime.error.${code}`, { defaultValue: t("hrOvertime.error.other") }) : t("hrOvertime.error.other");
}
