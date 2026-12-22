---
type: module-notes
title: "hr — module notes"
description: "The HR module at a glance (HR-0..HR-7, HR-9 + follow-ups #1200 #1205), then the why and traps per slice: staff record, credentials, leave, training, My HR, letters, case files, occupational health, overtime and comp off."
resource: apps/core/src/modules/hr
tags: [hr]
generated: { by: agent:claude, at: 2026-12-22 }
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

## 0. At a glance — every slice (as of 2026-12-22)

Start here. Section numbers below are the per-slice WHY and traps. Payroll is NOT here: it is outsourced and HMIS will
only read it from the bioattend API (owner 2026-12-10, decision 0110; HR-8 spec #1186, blocked on the vendor's API).
The programme state (PRs, lanes, staging, what the owner still owes) is NOT in this file — it goes stale; read
`/opt/hmis-context/hr/HANDOFF-hr-programme.md` (outside git) and `gh issue list --milestone "Attendance & HR"`.

| Slice | Spec | Tables | API (under `/api/hr`) | Web | Section |
| --- | --- | --- | --- | --- | --- |
| HR-0 staff record | #1178 | `hr_staff`, `hr_staff_jobs`, `hr_checklist_items` | `staff` list/join, `staff/:id` (+ `history`, `changes`, `confirm`, `attendance-pin`, `notice`, `exit-now`, `checklist`), `staff/import`; `admin/users/waiting-for-login` | `/hr/staff` + drawer | 1–4 |
| HR-1 credentials | #1179 | `hr_privileges`, `hr_credential_reminders` (credentials themselves are roster's `staff_credentials`) | `staff/:id/credentials` (+ `verify`), `staff/:id/privileges` (+ `withdraw`) | drawer sections | 5 |
| HR-2 leave | #1180 | `hr_leave_rules`, `hr_leave_ledger` | `staff/:id/leave` (+ `adjust`), `leave/rules`, `leave/opening-balances`, `leave/encash-list`, `leave/unpaid`, `leave/beyond-balance`, `me/leave` (+ `preview`) | drawer Leave; phone My leave | 6 |
| HR-3 training | #1181 | `hr_training_courses`, `hr_training_sessions`, `hr_training_records` | `training/courses`, `training/sessions`, `training/due`, `training/records/:id/void`, `staff/:id/training` | `/hr/training` | 7 |
| HR-4 My HR | #1182 | `hr_correction_requests` | `me`, `me/corrections`, `corrections` (+ `apply`, `decline`) | `/me/hr`, `/hr/requests`; phone My HR | 8 |
| HR-5 letters | #1183 | `hr_letters` | `staff/:id/letters`, `letters/:id/print` | drawer Letters | 9 |
| HR-6 case files | #1184 | `hr_cases`, `hr_case_steps`, `hr_case_reads` | `cases` (+ `:id`, `:id/steps`, `people`) | `/hr/cases` | 10 |
| HR-7 occupational health | #1185 | `hr_hepb_doses`, `hr_hepb_titres`, `hr_exposures`, `hr_health_checks` | `occhealth/due`, `occhealth/staff/:id` (+ `hepb-doses`, `titres`, `checks`), `occhealth/exposures/:id`, `exposures/report` | `/hr/occhealth`; My HR report card | 11 |
| Follow-ups | #1200, #1205 | — | `me/health` (own due dates only) | My HR Health card; phone report + Health cards | 12 |
| HR-9 overtime, comp off | #1236 | `hr_overtime_requests`; `hr_staff_jobs.earns_overtime`; ledger kind `comp_off`, source `earned` | `me/overtime` (+ `:id/cancel`), `overtime` (+ `csv`, `to-decide`, `people`, `:id/decide`) | `/hr/overtime`; My leave; job forms | 13 |

- **Permissions → roles** (`scripts/seed-roles.ts`): `hr.staff.read` + `hr.staff.manage` → `hr_head` (exactly these
  plus `attendance.all.read`; spec #1178 D1 pins it). `hr.grievance.manage` → `grievance_committee`;
  `hr.discipline.manage` → `disciplinary_authority` and `owner`; `hr.posh.manage` → `posh_internal_committee` only;
  `hr.occhealth.manage` → `staff_health_doctor` only. The HR head gets case files by ALSO holding the two committee
  roles (a login holds several roles). `hr_payroll` reads attendance only. Salary is never stored here.
- **Worker jobs** (`kernel/worker/jobs.ts`): `closeAccessDue` (closes logins at 23:59 IST on the last working day),
  `sendCredentialReminders` (daily; also runs the case-file clock reminders), `accrueLeave` (1st of the month),
  `closeLeaveYear` (1 January), `runCompOff` (daily 02:30: comp off earned and lapsed). Each has an `alerts.yml` liveness term (alerts-parity).
- **Notice kinds** (`kernel/notify/reach.ts`, `kernel/push/phone-push.ts`): `hr_duties_to_cover`,
  `hr_credential_expiring`, `hr_correction_request`, `hr_correction_decided`, `hr_case_needs_you` (empty body),
  `hr_exposure_reported` (name + call-back only; `now` lane).
- **Privacy walls that tests pin:** case files never reach the staff record, history, exports or notices (#1184 D5);
  nothing from the health register reaches `GET /hr/staff/:id` or `GET /hr/me` (#1185 D5) — own due dates live on
  `GET /hr/me/health`, dates only; pay is typed into the appointment-letter snapshot only, readable by
  `hr.staff.manage` holders (#1183).
- **Cross-module seams:** roster owns credentials and duties (`recordCredentialForHr`, `verifyCredentialForHr`,
  `holdsCredential`, `onDutyNow` through roster's `index.ts`); attendance owns the machine PIN feed; roster owns leave requests and approvals —
  ROSTER → HR: `roster.absence_approved` writes a `taken` ledger row and `roster.absence_cancelled` a `returned` one,
  consumed by `hrLeaveConsumer` (`leave-jobs.ts`). HR reads who decides leave (`mayDecideLeave`, `homeDepartmentsOf`)
  from roster and the worked day (`workedDays`) from attendance, for overtime and comp off.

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

## 5. HR-1 (#1179) — credentials, privileges, reminders
Spec: `docs/specs/1179-hr-credentials.md` (D1..D6).
- `credentials.ts` — the drawer's reads (`credentialsReply`, `privilegesReply`), the acts (`addCredential`,
  `verifyCredentialOf`, `grantPrivilege`, `withdrawPrivilege`) and the list filters (`credentialFilterIds`,
  `privilegeReviewDueIds`, used by `listStaff`). `reminders.ts` — `sendCredentialReminders`, the worker's daily
  07:00 IST job. Clinical groups and credential names: `packages/contracts/src/hr-credentials.ts`.
- Credentials stay roster's (`staff_credentials`, keyed by login). HR writes through roster's
  `recordCredentialForHr` / `verifyCredentialForHr`, which skip `requireRosterAct` (the HR head holds no roster
  publish) and refuse `verifier_conflict` for the adder or the holder. A record with no login holds none
  (`needsLogin`, POST refused `needs_login`).
- Wire dates are IST dates; the table holds 00:00 IST instants, so `validTo` is the date it EXPIRES (on that
  date: Expired). Status: Expired, else Not verified, else Expires in N days (N ≤ 90), else Valid. Filters read
  only the newest credential of each key (`current`); `missing` reads any credential inside its window,
  verified or not. Left staff never match a credential or review filter.
- Privileges (`hr_privileges`) are keyed by the HR record; review due = granted on + 36 calendar months;
  "Review due" = not withdrawn and due within 60 days or past. A withdrawal's reason is on the row, never in
  the event.
- Reminders: thresholds 90/60/30 are spent in ONE insert into `hr_credential_reminders` (unique per credential
  and threshold) and ONE notice goes for the smallest newly spent one. Kind `hr_credential_expiring` is a
  notice (`kernel/notify/reach.ts` NOTICE_KINDS), never relayed. Recipients: holder + `leaveDeciders` of the HR
  job's department. A notice raised after the spend commits; a crash between the two loses that reminder.
- Trap: `sendCredentialReminders` needs its name in `docker/prod/prometheus/alerts.yml` (daily leg 1b and an
  `absent()` term); until then `test/alerts-parity.test.ts` is red on that file alone.

## 6. HR-2 (#1180) — leave balances
Spec: `docs/specs/1180-hr-leave-balances.md` (D1..D7).
- `kernel/db/schema/hr-leave.ts` — `hr_leave_rules` (dated; HR adds a row, never edits) and `hr_leave_ledger`
  (signed days in 0.5 steps; never updated or deleted; balance = sum of rows). Contracts: `packages/contracts/src/hr-leave.ts`.
- `leave.ts` — `DEFAULT_LEAVE_RULES` / `seedLeaveRules` (idempotent; run by `HrModule.onModuleInit` and by each job),
  `ruleFor` (greatest `effective_from` ≤ date), `writeEntry` (the ONLY writer: insert on conflict do nothing + one
  `hr.leave_entry_written`), `countLeaveDays`, `balancesOf`, `belowZeroByTaken`, `beyondFor`.
- `leave-jobs.ts` — `accrueLeave` (dailyIst 01:00, works on the 1st; period 'YYYY-MM'), `closeLeaveYear` (dailyIst
  02:00, works on 1 Jan; close rows period = the closed year, credits period = the new year), `creditOnJoin`
  (called from `joinStaff` and from `changeJob` when the type changes), and `hrLeaveConsumer` (`hr.leave`).
- `leave-desk.ts` + `leave.controller.ts` — the routes (`/hr/staff/:id/leave…`, `/hr/leave/…`, `/hr/me/leave…`).
- Web: `apps/web/src/screens/hr-leave.tsx` (drawer Leave section, Opening balances modal, My leave balances and
  the beyond-balance line) over `apps/web/src/lib/hr-leave-api.ts`; phone: `apps/mobile/src/screens/my-leave.tsx`.
- Invariants: one `taken` and one `returned` per absence (unique `(absence_id, source)`); one row per person, kind,
  source and period (unique, period not null); one `opening` per person and kind (period `'opening'`).
- Counting: calendar days − `roster_holidays` (not `restricted`, only those with empty `applies_to`; the table has no
  department) − days rostered `off` in EFFECTIVE assignments (roster's `dutiesOf`). Counted when the approval is
  consumed, not when filed.
- Year end: a capped kind lapses the excess (EL also gets an `encash_list` row of 0 days; the encash list reads the
  EL `lapse` row beside it); an uncapped kind lapses all; a NEGATIVE balance is cleared by a positive `lapse`
  (its days were already on that month's unpaid list). Kinds with no rule for the type are left alone.
- Join credits only for a joining year ≥ the current year; earlier joiners come in through opening balances.
- Unpaid: per `taken` row dated in the month, the days it pushed below zero (credits before leave on one date;
  returned leave left out; EL before 6 months of service draws on at most zero).
- Traps: roster cannot import hr, so every "beyond balance" figure is hr's (`/hr/me/leave/preview`,
  `/hr/leave/beyond-balance`). `accrueLeave` and `closeLeaveYear` need their names in
  `docker/prod/prometheus/alerts.yml` (leg 1b and `absent()`); until then `test/alerts-parity.test.ts` is red there.
  The worker now installs `hrManifest` (the consumer); its cursor is seeded at `max(seq)`.

## 7. HR-3 (#1181) — mandatory training register
Spec: `docs/specs/1181-hr-training.md` (D1..D6).
- `kernel/db/schema/hr-training.ts` — `hr_training_courses` (key pk; audience, validity months or null = once,
  due-after-joining days, active), `hr_training_sessions`, `hr_training_records` (never updated except one void with a
  reason; a check makes the three void columns all-or-none). Contracts: `packages/contracts/src/hr-training.ts`.
- `training.ts` — `DEFAULT_TRAINING_COURSES` / `seedTrainingCourses` (idempotent on the key; run by
  `HrModule.onModuleInit` only — there is no training job), `inAudience`, `trainingStatus` (the ONE status rule),
  `recordSession`, `voidRecord`, `staffTraining`, `dueList`, `trainingOverdueIds` (the `/hr/staff?training=overdue` chip).
  `training.controller.ts` — `/hr/training/…` and `GET /hr/staff/:id/training`.
- Audience: "everyone" = not left (outsourced included); "clinical" = any `clinicalGroupOf` group; "nurses" = `nurse`.
  A session reads each person's job on the session date; anyone outside → `not_in_audience` and nothing is written.
- Status at `asOf` from the newest non-void record done on or before `asOf`: `valid_until` is the LAST valid day
  (held on + validity months). Done when null or > asOf + 30; due soon within 30 (inclusive); overdue once past. No
  record: due on joining + window; due soon until then (a person still joining reads due soon). Statuses are never stored.
- A switched-off course is in no status, due list, count or chip; its records stay.
- Events: `hr.training_course_saved` (field names), `hr.training_session_recorded`, one `hr.training_recorded` per
  person (so the staff history lists it), `hr.training_record_voided` (no reason). Future-dated sessions → `bad_dates`.
- Web: `apps/web/src/screens/hr-training.tsx` (`HrTraining`, `/hr/training`; `HrTabs` links it with `/hr/staff`;
  the session picker greys out people outside the audience with `clinicalGroupOf`, the same rule as the server),
  `apps/web/src/screens/hr-staff-training.tsx` (the drawer section, Void), `apps/web/src/lib/hr-training-api.ts`; chip `trainingOverdue`.
- A BLS session also records roster's `bls` credential: see section 12 (#1200).

## 8. HR-4 (#1182) — My HR and correction requests
Spec: `docs/specs/1182-hr-my-hr.md` (D1..D5).
- `my-hr.ts` — `meReply` (`GET /hr/me`), `warningsOf`, `fileCorrection` / `tellHrOfRequest`, `myCorrections`,
  `correctionsList`, `applyCorrection`, `declineCorrection` / `tellPersonOfDecision`. `me.controller.ts` — the routes.
  Table: `kernel/db/schema/hr-requests.ts` (`hr_correction_requests`). Contracts: `packages/contracts/src/hr-me.ts`.
- "Me" = the record whose `user_id` is the caller's login (as `/hr/me/leave`); none → `{ linked: false }`.
  The reply is built field by field, never from `recordOf`: no checklist, exit, notice or HR note can reach it.
  Credentials are the CURRENT row of each key (`credentialsReply`), training is `staffTraining` minus `not_needed`,
  leave is `myLeaveReply`. Warnings: a credential expired, or with ≤ 90 days left even when not verified;
  a course overdue or due soon ("Induction overdue", "Induction due"; a course name is cut at " (").
- Corrections: one open per person and field (partial unique index; a second → `request_open`). The value passes
  `hrDetailsBody`'s rule for that field in the contract, then phones are normalised to ten digits (`bad_mobile`).
  Apply goes through `changeDetails` — the `PATCH /hr/staff/:id` path — so `hr.staff_changed` (kind details) and
  the history are the same; a value the record already holds is refused `no_change` (HR declines instead).
  Decline needs a note (1–200); it is on the row and in the person's own list, never in an event or a notice.
- Notices (`kernel/notify/reach.ts` NOTICE_KINDS, phone link `home`): `hr_correction_request` to every
  hospital-scope `hr.staff.manage` holder but the asker, no field or value; `hr_correction_decided` to the
  record's login, "applied" / "not applied". Both raised after the act commits.
- Events: `hr.correction_requested`, `hr.correction_applied`, `hr.correction_declined` (field name only).

## 9. HR-5 (#1183) — HR letters
Spec: `docs/specs/1183-hr-letters.md` (D1..D6).
- `kernel/db/schema/hr-letters.ts` — `hr_letters` (number unique, kind, staff, issued on/by, `fields` jsonb snapshot,
  `superseded_by` → another letter). Its own file so the migration can be renumbered alone. Contracts:
  `packages/contracts/src/hr-letters.ts` (kinds, codes APT/CNF/REL/EXP, bodies, reply shapes, `HrLetterFields`).
- `letters.ts` — `issueLetter` (checks, snapshot, number, supersede, one `hr.letter_issued`), `lettersOf` (the register,
  newest first), `renderLetter` / `letterHtml` (pure: the A4 letter from the snapshot), `leaveSummary` (HR-2's `ruleFor`).
  `letters.controller.ts` — `POST /hr/staff/:id/letters`, `GET /hr/staff/:id/letters`, `GET /hr/letters/:id/print`.
- Number `HR/<code>/<yyyy>/<seq>`: seq per kind per IST year of ISSUE (`issued_on` = today), from the max existing
  number under `pg_advisory_xact_lock(hashtext('hr_letters:<kind>'))`; the same lock serialises superseding.
- The printed date (`fields.letterDate`) is today, except relieving and experience: the last working day. `issued_on`
  stays the real day of issue, so the register is honest about when HR pressed the button.
- Refusals: appointment without `monthlyGross` → `monthly_gross_required` (400); any other kind WITH it →
  `monthly_gross_not_for_kind` (400); appointment for outsourced / to_confirm → `letter_not_for_type`; confirmation
  before `confirmedOn` → `not_confirmed`; relieving / experience unless on_notice or left → `not_leaving`.
- Privacy: the pay figure lives ONLY in an appointment letter's `fields`. `GET …/letters` adds `fields` only when the
  caller also holds `hr.staff.manage` (checked in the handler with `hasPermission`); printing needs manage. The event
  carries number, kind, ids. No field holds the exit reason, and the wording never names one (D4 reads the text).
- Print: the house shape `{html, title, page}` plus `format`. The core has no PDF engine: `pdf` returns the same
  document, which the browser saves as PDF. Not queued to the relay (no `PrintDocument` registration).
- Web: `apps/web/src/screens/hr-staff-letters.tsx` (`LettersSection`, `allowedKinds` mirrors the server's refusals) over
  `apps/web/src/lib/hr-letters-api.ts`. The print window is opened IN THE CLICK, before the POST, then the letter's HTML
  is written into it (`openReportPdf` pattern), so a pop-up blocker does not eat it. History shows `letter_issued`
  (label only). Migration is `0258_hr_letters` (stacked on HR-4's 0257).

## 10. HR-6 (#1184) — staff-relations case files
Spec: `docs/specs/1184-hr-staff-relations.md` (D1..D6).
- `kernel/db/schema/hr-relations.ts` — `hr_cases` (number unique, kind, subject/complainant staff, clock dates, status =
  last step), `hr_case_steps` (never updated or deleted), `hr_case_reads` (one row per read of one case). Migration
  `0259_hr_relations`. Contracts: `packages/contracts/src/hr-cases.ts` — kinds, codes GR/IC/DC, `HR_CASE_PERMISSIONS`,
  and `nextCaseSteps`, the ONE order table (the server's `step_out_of_order` and the web's "Add step" list).
- `cases.ts` — `openCase`, `addCaseStep`, `listCases`, `readCase` (the read row and `hr.case_read` in the read's own
  transaction), `nextDueOf` (the clock that runs at a status), `casePeople`, `tellOfNewCase`, `sendCaseReminders`.
  `cases.controller.ts` — `/hr/cases…`.
- Permissions: one per kind (`hr.grievance.manage`, `hr.posh.manage`, `hr.discipline.manage`). The route guard admits
  any of the three (`alsoAdmits`); each handler then asks the kind's own (query, body or the stored case) and answers
  403 before reading anything else, so a refused read writes no read row. POSH is held ONLY by `posh_internal_committee`.
  Grievance by `grievance_committee`, discipline by `disciplinary_authority` and `owner`. `hr_head` holds NONE of the
  three (spec #1178 D1 pins its exact list): the HR head is given the two roles in Admin → Users.
- Clocks (IST dates, set only by the server): grievance `decide_by` = opened + 30 (runs at received/acknowledged);
  POSH `inquiry_by` = opened + 90 (received/inquiry), `action_by` = report + 60 (report); discipline `reply_due` =
  opened + 7 (charge_issued), `appeal_until` = decision + 15 (decision). Due soon = the running clock ≤ asOf + 7.
  `GET /hr/cases` takes `asOf` so tests never pin a date. A case opens on today; a step is dated today or earlier and
  never before the last step (`bad_dates`).
- Discipline: a decision dated ON or before `reply_due` with no `reply_received` step → `reply_window_open`; `closed`
  only after `appeal_until`, or at once after an `appeal_decided` step (`appeal_window_open`).
- Late: grievance incident more than 12 calendar months before opening, POSH more than 3 → `late_needs_reason` (400)
  unless `lateReason` is given.
- Privacy: events carry the case id only (`hr.case_opened`, `hr.case_step_recorded`, `hr.case_read`) — no staff id, so
  `historyOf` never finds one. Notice `hr_case_needs_you`: title "A case needs you", empty body, refType `hr_case`; to
  the kind's other hospital-scope holders on opening, and to every holder when the running clock is ≤ 2 days away or
  past (once per clock date: the source key). The reminder rides `sendCredentialReminders`' daily 07:00 IST run (no
  new job, so no alerts.yml change); its failure is logged and never stops the credential reminders.
- `GET /hr/cases/people` — name and code of every record not left, for the New case form: a committee member need not
  hold `hr.staff.read`.
- Web: `apps/web/src/screens/hr-cases.tsx` (`HrCases`, `/hr/cases`; the "Cases" tab in `HrTabs` and a nav row with
  `anyOf`, both for holders of any case permission; Staff and Training tabs now show only to `hr.staff.read`) over
  `apps/web/src/lib/hr-cases-api.ts`.

## 11. HR-7 (#1185) — occupational health register
Spec: `docs/specs/1185-hr-occupational-health.md` (D1..D6).
- `kernel/db/schema/hr-occhealth.ts` — `hr_hepb_doses` (unique per person and dose), `hr_hepb_titres`, `hr_exposures`,
  `hr_health_checks` (no notes column). Its own file so the migration renumbers alone (0260, stacked on HR-6's 0259).
  Contracts: `packages/contracts/src/hr-occhealth.ts`.
- `occhealth.ts` — pure rules `hepbView`, `pepBandOf`, `exposureView`, `checksView`; reads `occHealthRegister`,
  `occHealthDue`; acts `recordDose`, `recordTitre`, `recordCheck`, `updateExposure`, `reportExposure`; the alert
  `exposureRecipients` / `alertExposure`. `occhealth.controller.ts` — `/hr/occhealth/…` and `POST /hr/exposures/report`.
- Permission `hr.occhealth.manage`, role `staff_health_doctor` ALONE (not hr_head, owner or admin). The report route has
  no permission: the caller's login must be some `hr_staff.user_id` (else `not_linked`); reply `{id, reportedAt}` only.
- Hepatitis B: doses dated after `asOf` do not count. Schedule 0/1/6 months from dose 1; after dose 3 (or a later booster)
  `titre_due` a month on; the newest titre on/after that last shot decides immune (≥ 10) or titre low. Doses in order
  (2 after 1, 3 after 2, booster after 3) else `dose_out_of_order`; a second of the same → `dose_recorded`.
- Exposure: PEP delay in whole minutes, bands ≤ 120 / ≤ 4320 / over; follow-ups from the IST DATE of `occurred_at`
  (+42 days, +3 and +6 months). Health check: newest ≤ asOf + 12 months, else joining + 30 days; overdue only after.
- Due lists: everyone not left; dose, titre and follow-ups due within 14 days (`OCC_DUE_AHEAD_DAYS`) or past; checks only
  once overdue. Hepatitis B lists only people whose series began (contact is the doctor's call, not a field).
- Alert `hr_exposure_reported` (reach lane `now`, like `lab_critical`; phone category `alert`, its own lock-screen line with
  no name): roster `onDutyNow(CAS)` when its source is `published` and names someone, else `dutyManagersAt`. A `static`
  answer is never used (it is every doctor). The reporter is never an addressee. Text: "Exposure reported — <name>,
  <mobile or 'no number'>". Raised after commit.
- Privacy: `recordOf`, `historyOf`, `meReply` and the list never read these tables. Events are one name,
  `hr.occhealth_recorded {personId, recordId, act}` — `personId`, not `staffId`, so `historyOf` never matches it.
- Trap: HR-0's joining checklist has an item KEYED `health_check`; it is HR's tick box, not this register.
- Due reply also carries `people` (everyone not left, name/code/department) so the doctor can open anyone's register.
- Web: `apps/web/src/screens/hr-occhealth.tsx` (`HrOccHealth`, `/hr/occhealth`) over `apps/web/src/lib/hr-occhealth-api.ts`;
  `HrTabs` shows the tab only to `hr.occhealth.manage`; a login without it sees one sentence and nothing is fetched.
  PEP time is typed as IST wall-clock (`datetime-local`) and sent as `<local>:00+05:30`. Nav row and manifest menu
  entry "Occupational health". My HR (`apps/web/src/screens/my-hr.tsx`, `ReportExposure`) has Needle-stick / Splash /
  Other report buttons for linked logins: one confirm, then `{occurredAt: now, kind}`; the kind goes to the register,
  never the alert; nothing about the source. The phone has the same card since #1205 (section 12).

## 12. Follow-ups #1200 and #1205
Specs: `docs/specs/1200-hr-bls-training-credential.md`, `docs/specs/1205-hr-exposure-phone-and-own-health-dates.md`.
- #1200: `training.ts` `recordSession` → `recordTrainingCredentials`: a course whose key is in `HR_CREDENTIAL_KEYS`
  (today only `bls`) gives each attendee with a login that credential through roster's `recordCredentialForHr`, in the
  session's transaction: validFrom = held on, validTo = the record's `valid_until` + 1 day (both 00:00 IST; null for a
  course with no validity), reference `Training session <id>`, created by the recorder, NOT verified, plus one
  `hr.credential_recorded`. No login, or a switched-off login (`unknown_user`): the training record only. Voiding the
  record leaves the credential alone. Maker and checker: the recorder is the adder, so `verifier_conflict` holds.
- Trap: training's `valid_until` is the LAST valid day, a credential's `validTo` is the day it EXPIRES (held while
  `valid_to > at`). Hence the + 1 day: the credential and the training lapse on the same day.
- #1205: `occhealth.ts` `myHealthDue` behind `GET /hr/me/health` (`me.controller.ts`; no permission, own record only,
  `{linked:false}` without one). Same rules and 14-day window as `occHealthDue`, but the health check shows from 14 days
  ahead (not only once overdue). Dates only: contract `hrMeHealthReply` in `packages/contracts/src/hr-occhealth.ts`.
  `GET /hr/me` is unchanged (spec #1185 D5). A person who has left reads linked with nothing due.
- Web: `Health` in `apps/web/src/screens/my-hr.tsx` (keys `myHr.health.*`). Phone: `ReportExposure`, `HealthCard` and
  `healthLines` in `apps/mobile/src/screens/my-hr.tsx`; both reads happen on the My HR screen only, never on home, so
  the home's pinned sign-in reads (`apps/mobile/__tests__/flow.test.tsx`) are unchanged.

## 13. HR-9 (#1236) — overtime and comp off, in hours and days
Spec: `docs/specs/1236-hr-overtime-comp-off.md` (D1..D7). Contracts: `packages/contracts/src/hr-overtime.ts`. No money anywhere.
- `overtime.ts` — ask, enter, decide, cancel, the reads and the month. `overtime-hours.ts` — shift length and payable
  hours in whole MINUTES (the machine's 8.83 h is 8 h 50 min; decimal arithmetic loses the exact half hour).
  `comp-off-lots.ts` — pure walk of the `comp_off` rows, day by day. `comp-off.ts` — the job `runCompOff`.
- Who earns: `earnsOvertime(job)` (contracts): HR's yes/no on the job row, else the grade default. Checked on the job in
  force on the SHIFT date, when asked and again when approved.
- Who decides: roster's `mayDecideLeave` on `department_id`, fixed on the request when filed (`homeDepartmentOf`; a
  person with no login: the HR job's department). No permission guards these routes; the function is the guard.
- The month list needs `attendance.all.read` AND the role (`readsOvertimeMonth`): locked checks pin those roles'
  permissions, so none could be added. The web cannot see roles: the owner, the MS and the committee see the nav row and
  get one sentence.
- The month's comp-off rows are the ledger's movements by `on_date`, in its sign (earned, taken, lapsed, lapse taken
  back, adjusted). A leave taken back drops out of its month, also when it is taken back after that month was sent.
- Payable hours are never stored; a late punch corrects them. `why` says why a row pays 0.
- Off or holiday: the attendance roster's `off`/`holiday`, the machine's day status, the attendance holiday list, or
  `roster_holidays` (everyone's, not `restricted`). HMIS's own duty roster is not asked.
- Comp off is a LEDGER kind (`HR_LEDGER_KINDS`), not an entitlement (`HR_LEAVE_KINDS`): no rule, no opening balance, no
  year end. HR may adjust it; an added day has its own 60 days.
- One `earned` row per date, never corrected, so a half day waits until the day is closed or two days old: a night
  shift's row is only part-filled on the next morning. A wrong day after that is an HR adjustment.
- Lapse: `lapsesDue` compares what the walk says is unused with what has lapsed and writes the difference (period = the
  day worked, then `#2`…), so a leave returned after day 60 lapses once and a leave approved late takes the lapse back.
- Trap: comp-off absences approved before this went live have no `taken` row (the consumer had passed them); cancelling
  one returns nothing.
- Web: `apps/web/src/screens/hr-overtime.tsx`, `apps/web/src/screens/overtime-requests.tsx` (inside `apps/web/src/screens/my-leave.tsx`) over
  `apps/web/src/lib/hr-overtime-api.ts`. "To decide" merges two calls, because roster cannot read hr. No phone screen (only the balance's
  name, `myLeave.balanceKind.comp_off`), no notices.
