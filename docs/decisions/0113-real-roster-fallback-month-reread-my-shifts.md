---
type: decision
id: "0113"
title: "The real roster from bioattend: a day with no roster row uses its shift's own times; the roster is re-read for a month, final days frozen; staff see their own shifts for a week; the today lists judge late like the register"
description: "Owner rulings of 2026-12-16/17 (#1230): a day with no roster row (or one with no start or end) takes the named day shift's check-in and check-out times for minutes late and early; roster, leaves and holidays are re-read from today−31 to today+14, and a day bioattend marks locked keeps its roster; staff see their own shifts for today and the next 7 days; the manager today lists apply the grace and exemption of decision 0112."
generated: { by: agent:claude, at: 2026-12-17 }
verified: []
status: stable
ruling: ruled
tags: [attendance, staff, roster, payroll]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1230, resource: "docs/specs/1230-real-roster.md", title: "Spec: the real roster from bioattend" }
  - { id: d0112, resource: "docs/decisions/0112-own-attendance-minutes-house-grace-exempt-roles.md", title: "Nobody reads Partial; the house grace; who is never late" }
  - { id: d0060, resource: "docs/decisions/0060-staff-attendance.md", title: "Staff attendance from the attendance machine" }
---

# 0113 — The real roster from bioattend

- **Date:** 2026-12-16 (rulings), 2026-12-17 (the changed check)
- **Area:** attendance, staff app (#1230)

## What is ruled (owner)

The owner said: "Bio attend will soon send the roster, the shift timings of each staff and so we need hmis to act
accordingly and mindfully." The owner then approved the recommendations ("Go ahead with your recommendations").

1. **No roster row, known shift.** A day with no roster row, or one whose row has no start or end, takes the named
   day shift's own check-in and check-out times from `/shifts` for minutes late and early. An off, leave or holiday
   row still wins.
2. **Late roster edits reach HMIS.** Roster, leaves and holidays are re-read from today−31 to today+14 (was from
   yesterday). A day bioattend marks `locked` keeps the roster HMIS already holds.
3. **Staff see their own shifts** for today and the next 7 days in the staff app: day, shift name, start–end, or Off,
   Leave, Holiday. These are schedule times; decision 0060 ruling 1 (no punch times) still holds.
4. **The today lists judge late like the register** (decision 0112): past the grace from the rostered start, never for
   an exempt person, and the machine's own `late` only when HMIS cannot judge.
5. **The changed check** (2026-12-17, "Change that one check and then proceed further"): `spec #1229 D8`'s no-roster
   day (09:00–17:00 shift, check-in 09:20) now reads 20 minutes late. Before ruling 1, HMIS could not judge that day.

## Decided while building (DECIDED — the owner may change any of these)

- If `/roster` answers zero rows while HMIS holds rows in the window, HMIS deletes nothing and records `roster_empty`.
- A roster time that is present but unreadable is never replaced by the shift's time. It gives no minutes, and
  `/attendance/sync-state` counts such rows (`rosterBadTimes`) so HR can fix them in bioattend.
- A locked day is frozen completely: nothing is deleted and nothing is inserted for it.
- Night shifts still give no minutes (#1231, waiting on bioattend).

## How it is enforced

- `apps/core/src/modules/attendance/reads.ts`: `planOf` (inside `lateEarlyOf`), `selfShifts`.
- `apps/core/src/modules/attendance/sync.ts`: `REFERENCE_DAYS_BACK` 31, `replaceRoster`, `ROSTER_STATE`.
- Contracts `todayLate`. Phone "My shifts" on My attendance; the today list reads the server's `late`.
- Acceptance: `spec #1230 D1`–`D7`.
