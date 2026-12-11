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
  ],
  permissions: [HR_STAFF_READ, HR_STAFF_MANAGE, HR_OCCHEALTH_MANAGE],
  // HR-2 (#1180) — approved leave takes days from the ledger and a cancelled approval returns them. The
  // handler is `hrLeaveConsumer` (`leave-jobs.ts`), passed in `workerConsumers` — the one-edit rule.
  subscriptions: [
    { event: "roster.absence_approved", consumer: HR_LEAVE_CONSUMER },
    { event: "roster.absence_cancelled", consumer: HR_LEAVE_CONSUMER },
  ],
};
