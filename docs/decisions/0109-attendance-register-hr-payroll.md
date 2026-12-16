---
type: decision
id: "0109"
title: "HR & payroll read everyone's attendance with check-in and check-out times by day, week, month and year; downloads are audited; minutes late are shown; a manager never reads 'Partial'"
description: "Owner rulings of 2026-12-10 (#1175): a new role hr_payroll holds attendance.all.read and nothing else; the register and the year totals download for Excel, each download audited; minutes late show beside check-in against the rostered shift start; on every manager view a short day reads its minutes or 'One punch' instead of 'Partial'."
generated: { by: agent:claude, at: 2026-12-10 }
verified: []
status: stable
ruling: ruled
tags: [attendance, staff, users, privacy, payroll]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1175, resource: "docs/specs/1175-attendance-register.md", title: "Spec: attendance register for HR & payroll" }
  - { id: d0060, resource: "docs/decisions/0060-staff-attendance.md", title: "Staff attendance from the attendance machine" }
---
# 0109 — The attendance register for HR & payroll

- **Date:** 2026-12-10   **Status:** Ruled
- **Area:** attendance, users, payroll (#1175)

## What is ruled (owner, 2026-12-10)

1. **A new role, "HR & payroll" (`hr_payroll`).** It holds `attendance.all.read` and nothing else, so its
   holders read everyone's attendance with check-in and check-out times. An administrator assigns it from
   Admin → Users. The admin role does not get it automatically. This extends decision 0060 ruling 7 (who
   sees everyone); the owner, the Medical Superintendent and the Attendance Committee keep it.
2. **Downloads for Excel, audited.** The register (a week or a month) and the year totals download. Every
   download is one `attendance.read` event with `format: "csv"`: who, when, the range and how many people.
3. **Minutes late.** Beside check-in, the minutes late against the person's rostered shift start. The
   day's word stays Present (decision 0060 ruling 2 is unchanged).
4. **No "Partial" on a manager's view.** Asked at approval: "Instead of showing 'Partial', show hour
   minutes late. for example '12 Min late'". A short day reads what happened: "12 Min late",
   "1 hr 5 Min late", "40 Min early", or "One punch"; "Short day" only when nothing else is known. The
   year totals count short days, with no Partial column. A person's OWN screens are unchanged (decision
   0060 ruling 1: words, no times).

## Decided while building (DECIDED; the owner may change any)

- Late counts from the shift start but shows only PAST the shift's grace minutes (the machine's own shift
  list), so it agrees with the machine's "late". Early is the minutes before the shift end, no grace.
  Neither is computed for an overnight shift (its morning punch is the check-out), nor on off, leave or
  holiday days, nor without a roster.
- The file is a CSV that opens in Excel (the house writer: BOM, formula cells neutralised).
- The register reads at most 31 days at a time; the year is built from the register month by month; a
  manager may read one person's 366 days. One's own pages stay at 92 days.
- Unit heads keep their team on the phone; a web team view is later work.

## How it is enforced

- `GET /attendance/register`, `/attendance/year` and their `/csv` downloads require `attendance.all.read`
  and are audited (`apps/core/src/modules/attendance/attendance.controller.ts`, `register.ts`).
- `lateEarly` and `dayNotes` (`packages/contracts/src/attendance-view.ts`) are the one rule the server,
  the web register (`apps/web/src/screens/attendance-register.tsx`) and the phone
  (`apps/mobile/src/screens/attendance-person.tsx`) share.
- Role `hr_payroll` in `apps/core/scripts/seed-roles.ts`; meeting requests still go to the
  `attendance_committee` ROLE only (`requests.ts`).
