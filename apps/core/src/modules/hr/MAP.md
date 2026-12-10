---
type: module-notes
title: "hr — module notes"
description: "Why and traps of HR-0: one staff record per person, dated job rows, joining and exit in one step, the administrator's login task, and the import of existing staff."
resource: apps/core/src/modules/hr
tags: [hr]
generated: { by: agent:claude, at: 2026-12-10 }
verified: []
stale_after: 2027-03-10
---
# hr — module notes

Hand-written notes: the WHY and the traps. Signatures, routes and tables are generated in
`docs/architecture/modules/hr.md`. Paths are relative to `apps/core/src/modules/hr/` unless they start with a
module name, `kernel/`, `scripts/` or `apps/`. Citations name a file and a symbol, never a line number.
Update this file in the same PR when you change a flow, an invariant or a trap below.
The spec this module implements: `docs/specs/1178-hr-staff-record.md` (D1..D10).
Web: `apps/web/src/screens/hr-staff.tsx` (`HrStaff`, route `/hr/staff`) with `apps/web/src/screens/hr-staff-drawer.tsx`,
`apps/web/src/screens/hr-staff-new.tsx`, `apps/web/src/screens/hr-staff-model.ts` and `apps/web/src/lib/hr-api.ts`; every chip and the search are query parameters of `GET /hr/staff`,
so the list's filtering lives only in `staff.ts`. Admin → Users shows "Waiting for a login" (`apps/web/src/screens/admin-users.tsx`) and
sends `hrStaffId` with `POST /admin/users`. The list reply's `departments` are the ACTIVE org departments (for the
filter and the New staff picker), not only the ones in use.

## 1. Purpose
One record per person who works here, with or without a login and with or without an attendance pin: college
staff on the machine and outsourced workers are people too. Joining in one step, leaving in one step. Payroll is
outsourced: HR holds no PAN, bank or Aadhaar, and calculates nothing.

## 2. Key files (owner of what)
- `kernel/db/schema/hr.ts` — `hr_staff`, `hr_staff_jobs` (dated job rows), `hr_checklist_items`.
- `packages/contracts/src/hr-staff.ts` — every body, query and reply shape; the enums and the two checklists.
- `dates.ts` — IST dates as strings; `statusWord` (Joining before the joining date), `defaultProbationEnd`.
- `staff.ts` — `joinStaff`, `changeJob`, `changeDetails`, `confirmStaff`, `linkPin`, `updateChecklistItem`; reads
  `listStaff`, `recordOf`, `historyOf`; `jobsOf` (row in force) and `jobsForReading` (or the first row, for a
  person still joining); `duplicatesOf`, `staffCodeTaken`, `machineSuggestions`.
- `exit.ts` — `recordNotice`, `exitNow`, `closeAccessDue` (the worker job, `kernel/worker/jobs.ts`, every 2 minutes),
  `tellPublishers` / `dutyDatesAfter` (the "Duties to cover" bell, kind `hr_duties_to_cover`).
- `import.ts` — `proposeFrom` (pure pairing) and `importStaff` (dry run or apply).
- `login.ts` — `hrUserCreateHook` (registered by `HrModule.onModuleInit` through
  `kernel/auth/user-create-hooks.ts`) and `waitingForLogin`.
- `hr.controller.ts` (`/hr/staff…`) and `waiting.controller.ts` (`GET /admin/users/waiting-for-login`).

## 3. Invariants
- Job details are never overwritten: a change is a new `hr_staff_jobs` row with `effective_from` and a reason,
  copying the fields it does not name from the row then in force. Every read resolves the row on its `asOf`.
- One login per record, one pin per record (unique indexes). HR never writes `att_staff`: the machine's copy and
  its own login link (`att_staff.user_id`) stay the attendance module's.
- The administrator creates logins; HR only marks `needs_login`. `POST /admin/users` with `hrStaffId` takes the
  record's staff code and links both in ONE transaction (`UsersAdminController.create` → hook `prepare`/`link`).
- Exit never waits for the checklist (policy section 15). The attendance link stays after exit (final settlement).
- Access closes through the administrator's own deactivate (`deactivateLogin`, `kernel/auth/users-admin.controller.ts`):
  the lockout rule applies, so the last full administrator cannot be exited; the job counts that as `refused` and
  leaves the person on notice for the next run.
- Roster places end at 00:00 IST of the day after the last working day, by roster's `endPlacesOfLeaver` under the
  system actor `HR_EXIT_ACTOR` (roster act `close_leaver_places`). A place that begins after that is left and counted.
- Privacy: no reply or event carries an Aadhaar hash. Contact fields (mobile, email, date of birth, emergency
  contact) go only to `hr.staff.read` holders; the administrator's waiting list carries five fields, the mobile as
  its last four digits. Events carry ids, codes and dates; a notice's event and bell carry no reason at all.

## 4. Traps
- `alerts.yml` (leg 1a, 300 s) and `test/alerts-parity.test.ts` census every worker job: `closeAccessDue` needs its
  name in `docker/prod/prometheus/alerts.yml` (interval leg and an `absent()` term) — the reason it runs every
  2 minutes rather than 15.
- The publishers are told only when the person has a login AND a published (`effective`) duty starting after the
  last working day; a night that starts ON the last working day is theirs to work and is not listed.
- `closeAccessDue` compares `last_working_day < today(IST at now)`: on the last working day itself nothing closes.
- Import skips by login OR pin already in HR, so a second apply creates nothing; a staff code already taken is
  skipped and counted (`codeClashes`), never overwritten.
