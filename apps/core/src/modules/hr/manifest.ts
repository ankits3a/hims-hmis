import type { ModuleManifest } from "../../kernel/modules/manifest";
import { HR_LEAVE_CONSUMER } from "./leave-jobs";

/**
 * HR-0 (#1178, owner 2026-12-10) — one staff record per person; joining and leaving in one step.
 *
 * TWO permissions. `hr.staff.read` opens the records (contact fields included); `hr.staff.manage`
 * joins, changes, confirms, links a pin, records notice, exits and imports. Role `hr_head` holds both
 * and `attendance.all.read`; the owner and the Medical Superintendent read (`scripts/seed-roles.ts`).
 * The administrator's "Waiting for a login" list is under `auth.users.manage`, not here.
 *
 * One menu entry, the `/hr/staff` screen (`apps/web/src/screens/hr-staff.tsx`); no subscription. The exit job
 * (`closeAccessDue`) is the worker's (`kernel/worker/jobs.ts`) and needs no permission.
 */
export const HR_STAFF_READ = "hr.staff.read";
export const HR_STAFF_MANAGE = "hr.staff.manage";
/**
 * HR-6 (#1184) — THE CASE FILES, one permission per kind and no other way in: `hr.grievance.manage` (role
 * `grievance_committee`), `hr.posh.manage` (role `posh_internal_committee` ONLY — not HR, not the owner, unless
 * they are members), `hr.discipline.manage` (role `disciplinary_authority`, and the owner). `hr_head` holds none:
 * the HR head is given the two roles in Admin → Users. Each opens, reads and steps its own kind.
 */
export const HR_GRIEVANCE_MANAGE = "hr.grievance.manage";
export const HR_POSH_MANAGE = "hr.posh.manage";
export const HR_DISCIPLINE_MANAGE = "hr.discipline.manage";
/**
 * #1185 HR-7 — the occupational health register (hepatitis B, exposures with PEP, health checks). Held by
 * role `staff_health_doctor` ALONE: not the HR head, not the owner, not the administrator. The exposure
 * report (`POST /hr/exposures/report`) needs no permission — any linked login reports about themselves.
 */
export const HR_OCCHEALTH_MANAGE = "hr.occhealth.manage";

export const hrManifest: ModuleManifest = {
  key: "hr",
  title: "HR",
  menu: [
    { label: "Staff", path: "/hr/staff", permission: HR_STAFF_READ },
    // #1181 HR-3 — the training register.
    { label: "Training", path: "/hr/training", permission: HR_STAFF_READ },
    // #1184 HR-6 — the case files. The web's row also admits the POSH and discipline holders (`anyOf`).
    { label: "Cases", path: "/hr/cases", permission: HR_GRIEVANCE_MANAGE },
    // #1185 HR-7 — the occupational health register: the staff health doctor alone.
    { label: "Occupational health", path: "/hr/occhealth", permission: HR_OCCHEALTH_MANAGE },
  ],
  permissions: [HR_STAFF_READ, HR_STAFF_MANAGE, HR_GRIEVANCE_MANAGE, HR_POSH_MANAGE, HR_DISCIPLINE_MANAGE, HR_OCCHEALTH_MANAGE],
  // HR-2 (#1180) — approved leave takes days from the ledger and a cancelled approval returns them. The
  // handler is `hrLeaveConsumer` (`leave-jobs.ts`), passed in `workerConsumers` — the one-edit rule.
  subscriptions: [
    { event: "roster.absence_approved", consumer: HR_LEAVE_CONSUMER },
    { event: "roster.absence_cancelled", consumer: HR_LEAVE_CONSUMER },
  ],
};
