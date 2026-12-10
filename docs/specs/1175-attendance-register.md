---
issue: 1175
status: built
approved: 2026-12-10
---
# SPEC — Attendance register: day, week, month and year with check-in/out times, for HR & payroll (#1175)

Status: APPROVED 2026-12-10 by the owner ("yes execute the spec file"), with ruling 4 added at approval. BUILT
2026-12-10; rulings recorded as decision 0109. D1–D9 were red against `main` before the build. Changed against the
text below: the downloads are `/attendance/register/csv` and `/attendance/year/csv` (the house path, as the OPD
reports), not `register.csv`; D8's test was corrected before the first push (the month opens on the 1st, so the 12th
is two weeks forward). The web person panel offers Week, Month and Year (Day is the register's own tab).

## What the owner asked (2026-12-10)

Let the admin, HR, the payroll manager or anyone else with access see staff attendance by day, week, month and year,
with check-in and check-out times, on the web portal and in the staff app.

## Rulings (owner, 2026-12-10; recorded as a new decision at merge, extending decision 0060 ruling 7)

1. **A new role, "HR & payroll"** (`hr_payroll`), that holds only `attendance.all.read`. An admin gives it from
   Admin → Users. The admin role does not get it automatically. Meeting-request notices stay with the Attendance Committee.
2. **Download for Excel, audited.** The month register and the year totals download. Every download is one audit event:
   who, when, which range, how many people.
3. **Minutes late** show beside check-in, measured against the person's rostered shift start. The day's word stays
   Present (decision 0060, ruling 2 is unchanged).
4. **No "Partial" on the manager views; show the minutes instead** (owner at approval: "Instead of showing
   'Partial', show hour minutes late. for example '12 Min late'"). A short day reads what happened:
   "12 Min late", "1 hr 5 Min late", "40 Min early", both, or "One punch"; "Short day" only when none of those is
   known. The year totals carry late days and short days, and no Partial column. A person's OWN screens are unchanged
   (decision 0060, ruling 1).

## Decided while specifying (DECIDED; the owner may change any)

- The file is a CSV that opens in Excel. It uses the house writer (`kernel/report/csv.ts`): a BOM, and formula cells
  neutralised. There is no new library.
- "Late" is counted in minutes from the rostered shift start, and shown only past that shift's grace minutes (the
  machine's own shift list, `att_shifts.grace_minutes`), so it agrees with the machine's own "late". No grace known
  means any minute counts. "Early" is the minutes before the shift end at the last punch. Both are computed only for a
  day shift (start before end) with the punch present. An overnight shift, a day with no roster start, off, leave and
  holidays show neither, because the morning punch of a night shift is its check-OUT (MAP.md trap).
- The register reads at most 31 days at a time (a week or a month). The year view is per-person monthly totals, not
  365 columns. One person's own page reads up to 366 days for a manager.
- Hours = the machine's `hoursWorked`. Nothing is recomputed.
- A person's OWN screens are unchanged: words only, no times, no late mark (decision 0060, ruling 1).
- The web screen is for `attendance.all.read` holders. Unit heads keep their team on the phone; a web team view is a
  follow-up issue.

## What is built

- **Server** (`apps/core/src/modules/attendance/`):
  - `GET /attendance/register?from&to&dept&q` gives one row per machine person (name, pin, department, post, has login)
    with each day's word, status, check-in, check-out, hours and minutes late, plus totals per person.
  - `GET /attendance/year?year&dept&q` gives per person, per month: present, absent, leave, off and short days,
    late days and late minutes, and hours.
  - Both also come as a download: `…/register.csv`, `…/year.csv`.
  - All four require `attendance.all.read` and are audited (`attendance.read`, views `register` and `year`; downloads
    with `format: "csv"`). No mobile number or Aadhaar is in any of them.
  - `/attendance/person/:pin` (full detail) accepts up to 366 days and adds `lateMinutes` and `earlyMinutes` per day.
  - Role `hr_payroll` in `scripts/seed-roles.ts`.
- **Web**: a new screen `/attendance` ("Attendance", admin group, `attendance.all.read`). It has tabs **Day | Week |
  Month | Year**, a date or period picker, a department filter and a name or pin search.
  - Day: everyone for the date, with word, in, out, hours and late.
  - Week and Month: a grid of staff by day, each cell showing in/out and late, with totals per person.
  - Year: twelve months of totals per person.
  - A row opens the person: day, week, month and year with times.
  - **Download** on Week, Month and Year. Today's live list stays as it is.
- **Phone**:
  - The person screen gets **Year** (twelve monthly totals; tap a month to open it), and late minutes on manager day rows.
  - An HR & payroll holder sees the manage screen (Today, Requests) like the committee does.

## Done means

- **D1** Role `hr_payroll` exists and holds exactly `attendance.all.read`. A login given only that role gets 200 from
  `/attendance/register`, `/attendance/year` and both downloads. A login without the permission gets 403 from all four.
  A meeting request notifies the Attendance Committee, not `hr_payroll`.
- **D2** `/attendance/register` for a 7-day range lists every machine person with each day's word, check-in, check-out
  and hours, filters by department and by name or pin, refuses a range longer than 31 days with `range_too_long`, and
  writes one `attendance.read` event (view `register`, people and rows counted). No mobile number or Aadhaar hash is in
  the reply.
- **D3** Minutes late: a check-in at 09:12 against a rostered 09:00 day shift with 10 grace minutes gives
  `lateMinutes: 12` and the word stays `present`. A check-in at 09:05 (inside the grace) gives none. A last punch at
  16:20 against a 17:00 end gives `earlyMinutes: 40`. An overnight shift (20:00–08:00), a day with no rostered start,
  and off or leave days give neither.
- **D4** `/attendance/year?year=<this year>` gives, per person, twelve months of present, absent, leave, off and short
  days, late days, late minutes and hours, and matches the register's totals for the same month.
- **D5** `register.csv` and `year.csv` answer `text/csv` as an attachment, start with a BOM, carry the same people and
  values as the JSON, neutralise a name beginning with `=`, and each writes one audit event with `format: "csv"`.
- **D6** `/attendance/person/:pin` gives a manager 366 days with times and `lateMinutes`. A person reading their own pin
  without `attendance.all.read` still gets the self shape: words only, no times, no `lateMinutes`.
- **D7** Web `/attendance`: the nav entry shows only with `attendance.all.read`. The Day, Week, Month and Year tabs draw
  from the server with in/out, hours and late. A row opens the person. Download asks for the CSV route for the period
  on screen.
- **D8** Phone person screen: the Year view shows twelve monthly totals counted from that person's year (`/attendance/person/:pin`, 366 days). A manager
  day row shows "late 12 min". The phone's own-attendance screen shows no time and no late mark.
- **D9** No "Partial" on a manager's view (ruling 4). A web register cell and a person row for a short day read
  "12 Min late", "1 hr 5 Min late", "40 Min early" or "One punch", never "Partial"; the year table has no Partial
  column.
