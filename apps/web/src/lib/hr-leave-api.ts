import { api } from "./api";
import type {
  HrBeyondBalanceReply, HrLeaveAdjustBody, HrLeaveOpeningReply, HrLeavePreviewReply, HrMyLeaveReply, HrStaffLeaveReply,
} from "../../../../packages/contracts/src/hr-leave";

/* #1180 HR-2 — leave balances (`apps/core/src/modules/hr/leave.controller.ts`). Every day count is in 0.5 steps. */

const staffPath = (id: string): string => `/hr/staff/${encodeURIComponent(id)}`;
export const hrStaffLeave = (id: string): Promise<HrStaffLeaveReply> => api("GET", `${staffPath(id)}/leave`);
export const adjustHrLeave = (id: string, body: HrLeaveAdjustBody): Promise<HrStaffLeaveReply> => api("POST", `${staffPath(id)}/leave/adjust`, body);
export const hrOpeningBalances = (body: { csv: string; dryRun: boolean }): Promise<HrLeaveOpeningReply> => api("POST", "/hr/leave/opening-balances", body);
export const myLeaveBalances = (): Promise<HrMyLeaveReply> => api("GET", "/hr/me/leave");
export const previewMyLeave = (body: { kind: string; from: string; to: string }): Promise<HrLeavePreviewReply> => api("POST", "/hr/me/leave/preview", body);
export const leaveBeyondBalance = (absenceIds: readonly string[]): Promise<HrBeyondBalanceReply> =>
  api("GET", `/hr/leave/beyond-balance?absenceIds=${absenceIds.map(encodeURIComponent).join(",")}`);

/** "+1.5", "-2", "0": a ledger movement. */
export const signedDays = (n: number): string => (n > 0 ? `+${String(n)}` : String(n));
