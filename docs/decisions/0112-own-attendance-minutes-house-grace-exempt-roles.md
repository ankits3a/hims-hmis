---
type: decision
id: "0112"
title: "Nobody reads 'Partial': a person's own attendance shows minutes late or early; a 10-minute house grace until bioattend sends one; senior roles and unit heads are never late"
description: "Owner rulings of 2026-12-16 (#1229): a person's own short day reads its minutes late or early, 'One punch' or 'Short day'; a late Present day reads 'Present' with its minutes; times stay hidden; when bioattend sends no grace for a shift HMIS allows 10 minutes, counted from the shift start; the owner, admin, medical superintendent, attendance committee and current unit heads never get minutes late or early (decision 0060 ruling 3, now enforced)."
generated: { by: agent:claude, at: 2026-12-16 }
verified: []
status: stable
ruling: ruled
tags: [attendance, staff, privacy, payroll]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1229, resource: "docs/specs/1229-own-attendance-minutes.md", title: "Spec: own attendance shows minutes, never Partial" }
  - { id: d0060, resource: "docs/decisions/0060-staff-attendance.md", title: "Staff attendance from the attendance machine" }
  - { id: d0109, resource: "docs/decisions/0109-attendance-register-hr-payroll.md", title: "The attendance register for HR & payroll" }
---

# 0112 — Nobody reads "Partial"; the house grace; who is never late

- **Date:** 2026-12-16
- **Area:** attendance, staff app (#1229)
- **Amends:** decision 0060 ruling 1 (a person's own screens now show minutes late and early, still no times) and the
  last sentence of decision 0109 ruling 4 ("a person's OWN screens are unchanged").

## What is ruled (owner, 2026-12-16)

1. **No "Partial" on a person's own screens.** "No staff should see 'Partial' on their attendance screen. Instead they
   should see minutes late and other things." A short day reads "12 Min late", "1 hr 5 Min late", "40 Min early",
   both, "One punch", or "Short day" when none of those is known. The count tile reads "Short days".
2. **A late Present day reads "Present" with its minutes**, as a manager sees it. Late is still Present (decision 0060
   ruling 2).
3. **Times stay hidden** on a person's own screens. Only the minutes are new (`ATTENDANCE_SELF_SHOWS_TIMES` unchanged).
4. **The house grace.** "Add 10 minutes as grace. So anybody who has to be present by 9am checks in at 9:11am then
   the hmis should show him Present - 11 minutes late. However if the person checks in at 9:09am then hmis app should
   show Present. If bio attend API isn't sending it then lets make the rule our own. Once bio attend api send it then
   we would drop ours and use the data rule sent from API." When bioattend sends no `grace_minutes` for the shift,
   HMIS allows 10 minutes (`HOUSE_GRACE_MINUTES`); any value bioattend sends, 0 included, wins. Late counts from the
   rostered start. Within the grace a day reads only "Present", even when the machine's own status says `late`.
5. **Senior roles and unit heads are never late** (decision 0060 ruling 3, enforced from now): a machine person whose
   linked login holds `owner`, `admin`, `medical_superintendent` or `attendance_committee` (assigned, or an unexpired
   temporary grant), or who is a current unit head, has no minutes late or early and no late days on any screen,
   download or total. Managers still see their check-in and check-out.

## Decided while building (DECIDED — the owner may change any of these)

- An in-charge who leads only through a supervising role is not exempt: ruling 3 names unit heads only.
- A machine person with no linked login cannot be identified, so is not exempt.
- A past day with one punch still reads "Confirm" with its reason (decision 0060 ruling 4).
- Early has no grace.
- The manager "today" list still tags "Late" from the machine's own status; it has no roster read. Its grace and
  exemption follow in #1230.

## How it is enforced

- `packages/contracts/src/attendance-view.ts`: `HOUSE_GRACE_MINUTES`, `lateEarly` (returns `lateKnown`), `dayNotes`,
  `isLateDay`.
- `apps/core/src/modules/attendance/exempt.ts`: `EXEMPT_ROLES`, `exemptPins` (one query per read).
- `reads.ts` `selfDays` sends `late`, `onePunch`, `lateKnown` and the minutes with every own day; `register.ts`
  counts late days by `isLateDay`.
- Phone: `apps/mobile/src/attendance/views.tsx` `ownNotes`, `ownCell`, `wordText` ("Short day", never "Partial").
- Acceptance: `spec #1229 D1`–`D9`.
