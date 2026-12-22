---
issue: 1230
status: built
approved: 2026-12-16
---
# SPEC — The real roster from bioattend: fallback times, late edits, careful sync, "My shifts" (#1230)

Status: APPROVED 2026-12-16 by the owner ("Go ahead with your recommendations"). BUILT 2026-12-17; rulings recorded as
decision 0113. Ruling 1 changed the approved check `spec #1229 D8` (its no-roster day now reads the shift's minutes);
the owner approved that change on 2026-12-17 ("Change that one check and then proceed further"). Night shifts are split out to #1231
(waiting on bioattend). The exempt roles (decision 0060 ruling 3) are built in #1229.

## What the owner asked (2026-12-16)

"Bio attend will soon send the roster, the shift timings of each staff and so we need hmis to act accordingly and
mindfully."

## Rulings (owner, 2026-12-16)

1. **No roster row, known shift:** when a day has no roster row (or the row has no start or end), but the day names a
   shift that `/shifts` describes as a day shift, minutes late and early use that shift's `checkin_time` and
   `checkout_time`.
2. **Late roster edits reach HMIS:** leaves, roster and holidays are re-read for the last 31 days (was 1) through 14 days
   ahead. A day bioattend marks `locked` keeps the roster row HMIS already holds.
3. **Staff see their own shifts** for today and the next 7 days in the staff app: day, shift name, start–end, or Off,
   Leave, Holiday. These are schedule times, not punch times; decision 0060 ruling 1 (no punch times) still holds.

## Decided while specifying (DECIDED; the owner may change any)

- **Never wipe on an empty answer:** if `/roster` answers with zero rows while HMIS holds roster rows in the window,
  HMIS deletes nothing and the sync state records the warning `roster_empty`. Leaves and holidays are unchanged (an
  empty list is normal for them).
- **Never guess a time:** a roster row whose start or end is missing or unreadable gives no minutes (rule 1's fallback
  applies only when the shift itself is readable). `/attendance/sync-state` reports how many roster rows in the window
  have no usable time, so HR can fix them in bioattend.
- An overnight shift still gives no minutes until #1231.
- "My shifts" is read from `GET /attendance/me/shifts`: only the caller's own machine person; no other pin can be asked.

## Done means

- **D1** A day with no roster row whose shift is "General" 09:00–17:00 (no grace from bioattend): check-in 09:11 reads
  11 minutes late in `/attendance/register` and `/attendance/me`; check-in 09:09 reads none.
- **D2** One sync reads `/roster`, `/leaves` and `/holidays` from today−31 to today+14. A roster change for a day 10
  days back replaces HMIS's row for that day. A day whose `att_days.locked` is true keeps its old roster row.
- **D3** A `/roster` answer with zero rows, while HMIS holds rows in the window, deletes nothing, and
  `/attendance/sync-state` shows `roster_empty`.
- **D4** A roster row with an unreadable start gives no minutes, and `/attendance/sync-state` counts it among the roster
  rows with no usable time.
- **D5** `GET /attendance/me/shifts` gives the caller's own roster for today through today+7 (date, shift name, start,
  end, off, leave, holiday) and nothing for anyone else. A login with no linked machine person gets `linked: false`.
- **D6** The phone's My attendance shows "My shifts": today and the next 7 days, each with its day, shift name and
  start–end, or Off / Leave / Holiday. No punch time appears.
- **D7** The manager "today" lists (`/attendance/today`, `/attendance/team/today`, phone and web) tag a person "Late"
  and count them late by the same rule as the register (decision 0112): past the grace from the rostered start, never
  for an exempt person, and the machine's own `late` only when HMIS cannot judge.
