import { api } from "./api";
import type {
  HrStaffTrainingReply, HrTrainingCourseBody, HrTrainingCoursePatch, HrTrainingCoursesReply, HrTrainingDueReply, HrTrainingSessionBody,
  HrTrainingSessionReply,
} from "../../../../packages/contracts/src/hr-training";

/**
 * #1181 HR-3 — the training register (`/hr/training…` and `/hr/staff/:id/training`; reads `hr.staff.read`,
 * acts `hr.staff.manage`). Every status is the server's, at today (IST) unless `asOf` is sent.
 */
export type HrTrainingDueFilters = { course?: string; departmentId?: string; status?: "due_soon" | "overdue" };

export function hrTrainingDueQueryString(f: HrTrainingDueFilters): string {
  const p = new URLSearchParams();
  if (f.course) p.set("course", f.course);
  if (f.departmentId) p.set("departmentId", f.departmentId);
  if (f.status) p.set("status", f.status);
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
}

export const hrTrainingCourses = (): Promise<HrTrainingCoursesReply> => api("GET", "/hr/training/courses");
export const addHrTrainingCourse = (body: HrTrainingCourseBody): Promise<HrTrainingCoursesReply> => api("POST", "/hr/training/courses", body);
export const changeHrTrainingCourse = (key: string, body: HrTrainingCoursePatch): Promise<HrTrainingCoursesReply> =>
  api("PATCH", `/hr/training/courses/${encodeURIComponent(key)}`, body);
export const hrTrainingDue = (f: HrTrainingDueFilters): Promise<HrTrainingDueReply> => api("GET", `/hr/training/due${hrTrainingDueQueryString(f)}`);
export const recordHrTrainingSession = (body: HrTrainingSessionBody): Promise<HrTrainingSessionReply> => api("POST", "/hr/training/sessions", body);
export const hrStaffTraining = (id: string): Promise<HrStaffTrainingReply> => api("GET", `/hr/staff/${encodeURIComponent(id)}/training`);
export const voidHrTrainingRecord = (recordId: string, reason: string): Promise<HrStaffTrainingReply> =>
  api("POST", `/hr/training/records/${encodeURIComponent(recordId)}/void`, { reason });
