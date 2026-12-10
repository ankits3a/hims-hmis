---
issue: 1180
status: approved
approved: 2026-12-10
---
# SPEC — HR-2: leave balances by policy (#1180)

Status: APPROVED 2026-12-10 under the owner's authorization ("write all the HR spec and execute them"). Built on HR-0
(#1178). Coding runs on Opus at medium effort.

## What it is for

Staff can already ask for leave, and roster publishers decide it (decision 0069, `modules/roster/leave.ts`), but
nobody can see how much leave they have. HR Policy v1 sections 5 and 8 set the entitlements. HR-2 keeps a balance
for each person and each kind of leave.

## Decided (DECIDED; the numbers are settings HR can change, dated)

- **Entitlements by employment type** (`hr_leave_rules`, dated rows):
  - Permanent and fixed-term:
    - EL 18 a year, credited 1.5 on the 1st of each month for the month before, pro rata to the days employed.
      Usable once 6 months of service are complete.
    - CL 10 a year, credited on 1 January, or pro rata from the joining date in the joining year.
    - ML (shown as "Sick leave") 10 a year, credited the same way as CL.
  - Residents: CL 20 a year and academic 5 a year (PGMER 2023).
  - Interns, guest consultants, outsourced and "to confirm": no entitlement. HR may still adjust by hand.
- **Year end (1 January):**
  - EL carries forward up to 30 days. Anything above 30 goes on the "Encash in January" list for payroll; no money is
    computed in HMIS.
  - ML carries forward up to 30 days.
  - CL lapses.
  - Every movement is a ledger row.
- **Ledger** `hr_leave_ledger`: staff id, kind, the date it applies to, days (signed, in steps of 0.5), source (opening,
  accrual, year_credit, carry_forward, lapse, taken, returned, adjustment), the absence id if any, by, and reason
  (required for adjustment and opening). The balance is the sum of the rows. A row is never edited or deleted: a
  correction is a new row.
- **Counting a leave:** days from the first day to the last, minus `roster_holidays` dates and minus days the person
  is rostered off. When there is no roster for those dates, every day counts. Half days count 0.5.
- **Approval:** when roster approves a leave of kind CL, EL, ML or academic, the hr module writes a `taken` row by
  consuming roster's `rosterAbsenceApproved` event. Cancelling an approved leave writes a `returned` row: roster
  gains an event `roster.absence_cancelled` for that, raised only when the cancelled absence had been approved.
  One `taken` and one `returned` row at most per absence. Comp-off, maternity and the other kinds are not
  balance-tracked in HR-2.
- **Beyond the balance is allowed:**
  - Filing is never blocked.
  - The request preview and the decider's card both show "N days beyond balance: unpaid". Roster does not
    import hr, so both read it from hr: `POST /hr/me/leave/preview` for the filer, and
    `GET /hr/leave/beyond-balance?absenceIds=` for a decider, which answers only for absences the caller may
    decide.
  - The `taken` row lets the balance go negative.
  - The month's "unpaid leave days" list for payroll counts the days below zero.
- **Opening balances:** HR enters each person's opening balance once, with a reason. A CSV upload of opening balances
  (staff code, kind, days) is allowed, previewed before applying.

## What is built

- **API:**
  - `GET /hr/staff/:id/leave` (balances and ledger) and `POST /hr/staff/:id/leave/adjust`, both for HR.
  - `POST /hr/leave/opening-balances` (CSV, dry run first).
  - `GET /hr/leave/encash-list?year=` and `GET /hr/leave/unpaid?month=`.
  - `GET /hr/me/leave`: own balances, open to any signed-in person linked to a staff record.
  - `POST /hr/me/leave/preview {kind, from, to}` returns days, balance and `beyondBalanceDays`.
  - `GET /hr/leave/beyond-balance?absenceIds=` for deciders.
- **Jobs:** `hr.leave_accrual`, monthly on the 1st at 01:00 IST, and `hr.leave_year_end`, 1 January at 02:00 IST.
  Both are idempotent per period.
- **Web:** a "Leave" section in the HR drawer (balances, ledger, Adjust). The web My leave shows balances above the
  request form.
- **Phone:** My leave shows balances (short text) and the beyond-balance warning.

## Done means

- **D1** A permanent employee who joined on the 1st of a month gets 1.5 EL on the 1st of the next month. Running the
  accrual twice for the same month credits once.
- **D2** On 1 January the year-end job credits CL 10 and ML 10, carries EL forward up to 30, lists the excess on the
  encash list, and lapses CL. Each movement is a ledger row.
- **D3** When roster approves a 3-day CL with one holiday inside it, a `taken` row of −2 is written. Cancelling it
  writes a `returned` row of +2.
- **D4** Filing leave beyond the balance is accepted. The preview carries `beyondBalanceDays`. The unpaid list for
  the month counts the days below zero.
- **D5** An HR adjustment without a reason is refused. An adjustment with a reason is a ledger row naming its author.
  The opening-balance CSV dry run changes nothing, and applying it writes one opening row per line.
- **D6** `GET /hr/me/leave` returns only the caller's own balances. A login linked to no staff record gets an empty
  list, not an error.
- **D7** The web My leave and the HR drawer show balances (vitest). The phone My leave shows balances and the
  beyond-balance warning (mobile jest).
