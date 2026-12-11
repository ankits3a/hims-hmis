---
issue: 1184
status: built
approved: 2026-12-10
---
# SPEC — HR-6: staff relations case files: grievances, POSH Internal Committee, discipline (#1184)

Status: APPROVED 2026-12-10 under the owner's authorization ("write all the HR spec and execute them"). Built on HR-0
(#1178). Coding runs on Opus at medium effort.

## What it is for

HR Policy v1 sections 11 and 12 set the processes. The law sets the clocks: grievances within one year, aiming to
decide in 30 days (Industrial Relations Code); POSH complaints within 3 months, inquiry within 90 days, the employer
acting within 60 days (POSH Act 2013). These files are the most sensitive in HR.

## Decided (DECIDED)

- **Three case kinds,** each with its own permission and its own readers:

| Kind | Who opens and reads it | Permission |
| --- | --- | --- |
| Grievance | Holders of role `grievance_committee` (the Grievance Committee; the HR head is given this role) | `hr.grievance.manage` |
| POSH complaint | Internal Committee members only. Not HR, not the owner, unless they are members. | `hr.posh.manage` |
| Discipline | Holders of role `disciplinary_authority` (the HR head is given this role) and the owner | `hr.discipline.manage` |

- **Roles:** new roles `grievance_committee` (`hr.grievance.manage`), `posh_internal_committee` (`hr.posh.manage`) and
  `disciplinary_authority` (`hr.discipline.manage`). `hr_head` gets none of the three. The HR head reaches grievance
  and discipline files by being given the `grievance_committee` and `disciplinary_authority` roles in Admin → Users
  (a login can hold several roles). The owner gets `hr.discipline.manage` only.
  AMENDED 2026-12-11 before push: spec #1178 D1 pins hr_head's exact permissions, so HR head reaches these files through the two roles.
- **Case table** `hr_cases`: kind, subject staff id (and complainant staff id for grievance and POSH), opened on,
  status per kind, and the clock dates computed at opening (grievance decide-by = opened + 30 days; POSH inquiry-by =
  opened + 90 days). A step log `hr_case_steps` (step, date, by, text) is never edited.
- **Steps:**
  - Grievance: received → acknowledged (within 2 working days) → decided → closed or referred to the conciliation
    officer.
  - POSH: received → inquiry → report → employer action (within 60 days of the report) → closed.
  - Discipline: charge issued → reply due (7 days) → reply received or none → inquiry → findings → decision →
    appeal window (15 days) → closed.
- **Late complaints:** a grievance filed more than 1 year after its cause, or a POSH complaint more than 3 months
  after the last incident, is accepted only with a recorded reason (the committee may extend the POSH window by 3
  months).
- **Privacy:** a case never appears in the subject's HR drawer, in notifications, in exports or in search. Each read
  of a case is audited. Notifications to committee members say "A case needs you" and nothing more.
- **Retaliation:** the policy marks it as major misconduct. HMIS only records it as a discipline case.

## Done means

- **D1** Each kind's routes refuse a login without that kind's permission. An HR head without `hr.posh.manage` cannot
  list or open POSH cases.
- **D2** Opening a grievance sets decide-by to 30 days later. Opening a POSH complaint sets inquiry-by to 90 days
  later. Both appear in their "due soon" list 7 days ahead.
- **D3** A POSH complaint dated more than 3 months after the incident is refused with `late_needs_reason` unless a
  reason is given.
- **D4** A discipline case's steps follow the order. A decision before the reply window has closed (and no reply
  recorded) is refused with `reply_window_open`.
- **D5** No case data appears in `GET /hr/staff/:id`, in the history or in notifications. Every case read writes an
  audit event.
- **D6** The web case screens for each kind render, open a case, and add a step (vitest).
