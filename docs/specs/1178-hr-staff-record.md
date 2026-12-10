---
issue: 1178
status: approved
approved: 2026-12-10
---
# SPEC — HR-0: staff record, joining and leaving in one step (#1178)

Status: APPROVED 2026-12-10 by the owner ("approved. go ahead"). Moved here from the draft; the build runs
on Opus at medium effort (owner, 2026-12-10).

## What the owner asked (2026-12-10)

Build a full HR module. Payroll is outsourced: HMIS reads it from the attendance system's API later and calculates
nothing. HR-0 is the base everything else stands on: one record per person, joining in one step and leaving in one
step. The owner's HR Policy v1 draft (kept outside the repo) gives the rules: sections 2, 15 and 16.

## Decided while specifying (DECIDED; the owner may change any)

- **A person can be in HR without a login.** College staff on the attendance machine and outsourced workers are
  people too. The login stays optional.
- **The administrator keeps login creation.** HR creates the staff record. When the person needs a login, the
  administrator sees a ready-filled "Waiting for a login" task on Admin → Users and creates it with one tap. HR can
  close a login on exit, because removing access is always safe and adding access is not.
- **Job details are dated rows**, not overwritten fields. A transfer, promotion or change of type has an "effective
  from" date and a reason. The screen shows the row in force today, and a change dated 1 January applies on 1 January
  with no job needed.
- **Access closes at the end of the last working day** (23:59 IST), by a worker job, so a forgotten exit cannot leave
  a leaver signed in. For a death, dismissal or absconding, HR closes access at once.
- **Exit never waits for the checklist.** The law makes the final settlement independent of clearance (policy section
  15). Open checklist items stay with HR.
- **Attendance history stays linked after exit**, because payroll needs it for the final settlement.
- **Future duties after the last working day** are listed to the department's roster publishers to cover. They are
  not deleted silently.
- **Fields kept** (DPDP Act: only what employment needs): name, staff code, gender, date of birth (retirement and
  health-check dates), mobile, email, emergency contact, employment type, department, grade, designation, manager,
  joining date, probation end, confirmation date, contract end, last working day and exit reason. No PAN, bank or
  Aadhaar here: payroll holds those.
- **Import codes:** a machine-only person gets the staff code `M-<pin>` and the type "to confirm", until HR corrects them.
- **New role "HR head"** (`hr_head`): `hr.staff.read`, `hr.staff.manage` and `attendance.all.read`. The owner and the
  Medical Superintendent get `hr.staff.read`. The `hr_payroll` role (decision 0109) is unchanged.
- **No phone screens in HR-0.** "My record" in the staff app comes in HR-1.

## What is built

- **Server**, a new leaf module `apps/core/src/modules/hr/`:
  - Tables `hr_staff`, `hr_staff_jobs` (dated job rows) and `hr_checklist_items`. One additive migration.
  - Acts: join, change job, confirm probation, link attendance pin, give notice, exit at end of day, exit now, import
    existing staff. Every act is audited.
  - The exit job lives in `kernel/worker/jobs.ts`.
  - Login creation accepts an `hrStaffId` (`kernel/auth/users-admin.controller.ts`, a shared file).
- **Web**: a new screen `/hr/staff` ("Staff", admin group), in the Admin → Users pattern.
  - Search with filter chips: type, department, status, needs login, no attendance pin, to confirm, probation ending
    within 30 days.
  - A drawer per person with Job, Contact, Links, Checklist and History, and the actions.
  - A "New staff" drawer that suggests machine people by mobile.
- **Shared files touched:** `seed-roles.ts` (+2 permissions, +1 role), `router.tsx`, the locale files, the Caddyfile
  route-parity count, `schema/index.ts`, `jobs.ts` and `users-admin.controller.ts`.

## Edge cases designed in

- Same person twice: matched by mobile, with a "possible duplicate" check before saving.
- Rejoining: the old spell stays in history.
- Death in service and absconding.
- A back-dated exit.
- A machine-only person who gets a login later.
- A pin already linked to someone else.
- A future promotion.
- An exit on a day with published night duties.
- An import run twice.

## Against the owner's five priorities

- **Accuracy:** one record per person, linked to their login and pin.
- **Speed:** a join in under 2 minutes.
- **Auditable:** every act is an audit event, and history is dated.
- **Compliant:** appointment and probation dates are tracked; the DPDP field list is minimal; the final settlement is
  never blocked.
- **UX:** the screen the owner already approved (Users).

**Autonomy:** HMIS suggests machine matches and fills fields; HR confirms. Rules close access; no AI decides anything.

## Done means

- **D1** Permissions `hr.staff.read` and `hr.staff.manage` exist. Role `hr_head` holds both plus
  `attendance.all.read`, and `hr_payroll` is unchanged. A login without `hr.staff.read` gets 403 from `GET /hr/staff`.
  A login without `hr.staff.manage` gets 403 from `POST /hr/staff`.
- **D2** `POST /hr/staff` (join):
  - It creates one record, a job row effective from the joining date, and a joining checklist of 7 items, and writes
    an `hr.staff_joined` audit event.
  - The person reads "Joining" before the joining date and "Active" from it.
  - A taken staff code is refused with `staff_code_taken`.
  - A mobile already on a record or a login returns 409 `possible_duplicate` with the matches, unless the request
    carries `confirmDistinct: true`.
- **D3** A record marked "needs login" appears in `GET /admin/users/waiting-for-login` for `auth.users.manage` holders.
  `POST /admin/users` with `hrStaffId` creates the login with the record's staff code and links the two, and the record
  leaves the list. Linking a second login to the same record is refused with `already_linked`.
- **D4** `PUT /hr/staff/:id/attendance-pin` links a machine pin. `GET /hr/staff/:id` lists machine people whose mobile
  matches as suggestions. A pin already linked to another record is refused with `pin_taken`. The link is audited.
- **D5** Job change and probation:
  - `POST /hr/staff/:id/changes` with an `effectiveFrom` date and a reason: the record read for a date before
    `effectiveFrom` shows the old values, and on or after it shows the new ones.
  - `GET /hr/staff/:id/history` lists every change newest first, with who, when and why.
  - `POST /hr/staff/:id/confirm` sets the confirmation date.
  - The filter "probation ends within 30 days" lists exactly the records whose probation ends in that window.
- **D6** `POST /hr/staff/:id/notice` with a last working day and a reason category:
  - The record moves to "On notice" and gets an exit checklist of 7 items.
  - The department's roster publishers get one notification listing the dates of the person's published duties after
    the last working day. The notification carries no reason text.
- **D7** Exit at the end of the last working day:
  - The exit job, run after the last working day (IST), sets "Left", deactivates the login, revokes its sessions and
    phone registrations, ends roster memberships from the next day, and writes an `hr.staff_left` audit event.
  - A password sign-in then fails.
  - `POST /hr/staff/:id/exit-now` (reason death, dismissal or absconded) does the same at once.
  - Neither waits for open checklist items.
- **D8** Import of existing staff:
  - `POST /hr/staff/import` with `dryRun: true` proposes one record per active login and per active machine person. A
    login and pin already linked to each other count once.
  - Applying it creates those records with type "to confirm".
  - Applying it a second time creates 0 records.
- **D9** Privacy:
  - No reply contains an Aadhaar hash.
  - Mobile, email, date of birth and the emergency contact appear only for `hr.staff.read` holders.
- **D10** The web screen `/hr/staff` renders the list from the API, filters by search and by each chip, opens a
  person's drawer with its five sections, and opens the New staff drawer (a vitest screen test against a stub API).
