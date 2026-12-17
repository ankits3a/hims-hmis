---
type: module-notes
title: "attendance — module notes"
description: "Why and traps of the staff-attendance copy: the bioattend client, the one sync job, the signed webhook, linking by mobile or Aadhaar, the read routes for three audiences, and meeting requests."
resource: apps/core/src/modules/attendance
tags: [attendance]
generated: { by: agent:claude, at: 2026-10-09 }
verified: []
stale_after: 2027-01-09
---
# attendance — module notes

Hand-written notes: the WHY and the traps. Signatures, routes and tables are generated in
`docs/architecture/modules/attendance.md`. Paths are relative to `apps/core/src/modules/attendance/` unless they
start with a module name, `kernel/`, `scripts/` or `apps/`. Citations name a file and a symbol, never a line number.
Update this file in the same PR when you change a flow, an invariant or a trap below.
The contract this module implements is bioattend's API guide of 2026-10-09 (kept outside the repository).

## 1. Purpose
HMIS keeps a COPY of the hospital's attendance system ("bioattend") and serves it to three audiences: every
signed-in person (their own days), unit heads and in-charges (their own team), and the owner, the Medical
Superintendent and the Attendance Committee (everyone, including machine-listed people with no login here).
Nothing in the `att_*` tables is typed by a person except a meeting request. The one other row a person
causes is an APP MARK (`att_app_marks`, decision 0062): a tap of "Mark attendance" in the staff app,
stored as a place word and metres — evidence beside the machine's record, never part of it.

## 2. Key files (owner of what)
- `client.ts` — `createBioattendClient`: eight GETs, named outcomes (`BioattendOutcome`), retry only 429 / 503 /
  network, its own per-minute budget. An error carries an outcome, a status and a path — never the key.
- `secrets.ts` — `secretFromFile`: the three secret FILES, re-read when they change. `describeAttendance` is the
  boot line.
- `sync.ts` — `syncAttendance`, the one job (`kernel/worker/jobs.ts`, every two minutes), staged by cadence.
  `storePunches` (insert-or-ignore on id) and `storeDays` (never overwrites a locked row).
- `linking.ts` — `decideLinks` (pure) and `linkPeople`: Aadhaar first, else a mobile exactly one active machine
  person and one active login share. `linkStates` is the Users screen's word per login.
- `links.ts` + `links.controller.ts` (#634) — linking BY HAND and the count to watch: `linkCounts`, `unlinkedPeople`
  (`GET /attendance/links`, `attendance.all.read`), `searchMachine`, `suggestions` (exact mobile matches only, `shared`
  when a number is not one-to-one), `candidatesFor` and `linkByHand` (`/admin/users/attendance-links…`,
  `auth.users.manage`). `matchOf` is the owner's two keys; a hand link with neither needs a `reason` (#1161,
  decision 0105) and is stored as source `hand`, else `no_match`. `unlinkByHand` (`POST …/:pin/unlink`, a short reason,
  no long number) frees both sides and writes `attendance.person_unlinked`. Web screen
  `apps/web/src/screens/attendance-links.tsx` (`/attendance/links`).
- The Users drawer's Map panel (#1161) — `peopleForLogin` (`GET /admin/users/attendance-links/for/:userId`): the
  machine people who match ONE login first (pure `matchOf` over the whole list, because stored machine mobiles are not
  normalised), then a search; each with joining date and the device of the newest stored punch (the "machine"; the
  staff list has none). Web: `apps/web/src/screens/admin-user-attendance-map.tsx` inside `apps/web/src/screens/admin-user-drawer.tsx`.
- `reads.ts` `todayByUser` — the Users list's ATTENDANCE column (`GET /admin/users/identity`, `today` per mapped
  login): only for a caller holding `attendance.all.read`, audited as `attendance.read` view `today`; times as `HH:MM`.
- `register.ts` (#1175, decision 0109) — the attendance REGISTER for HR & payroll: `registerOf` (everyone's days with
  check-in, check-out, hours, minutes late and early; at most `MAX_REGISTER_DAYS` = 31), `yearOf` (twelve register
  months folded to totals, so the year cannot drift from the register), `registerCsvRows` / `yearCsvRows` (the house
  CSV writer). Routes `GET /attendance/register`, `/attendance/year` and their `/csv` downloads in
  `attendance.controller.ts`, all `attendance.all.read`, all audited. Web `apps/web/src/screens/attendance-register.tsx`
  (`/attendance`); phone Year view in `apps/mobile/src/screens/attendance-person.tsx`. Role `hr_payroll` in
  `scripts/seed-roles.ts` holds only `attendance.all.read`.
- `reads.ts` `shiftGrace`, `rosterSlots`, `lateEarlyOf` — minutes late and early on every manager day (`DayView`)
  and, since #1229, on every OWN day (`selfDays`), by `lateEarly` in `packages/contracts/src/attendance-view.ts`.
  `lateEarlyOf` takes the exempt set.
- `reads.ts` `planOf` (#1230, decision 0113) — the day's plan for minutes: the roster row, else (or when it has no
  start or end) the named DAY shift's own `checkin_time` / `checkout_time` (department first, like `shiftGrace`, whose
  lookup also has `.plan`). A present but unreadable roster time is never replaced. Night shifts: none yet (#1231).
- `reads.ts` `selfShifts`, `MY_SHIFTS_DAYS_AHEAD` — `GET /attendance/me/shifts` (own pin only, today … today+7); phone
  "My shifts" on My attendance. Schedule times, not punch times.
- Today lists: `TodayRow` carries `late` and `lateMinutes` (the register's judgement: grace, exemption, `isLateDay`);
  contracts `todayLate` reads them, falling back to the machine's status for an older server.
- `exempt.ts` (#1229, decision 0112) — `EXEMPT_ROLES`, `exemptPins` (one query per read), `EXEMPT_LATE_EARLY`: decision
  0060 ruling 3's people (owner, admin, medical superintendent, attendance committee, current unit heads) are never late.
- `aadhaar.ts` — `aadhaarHash`: bioattend's keyed hash, key HEX-DECODED. `webhook.ts` —
  `verifyBioattendWebhook`: secret used AS TEXT. Both are pinned by the guide's test vectors.
- `reads.ts` — every read view, `dayWord` / `selfWord` (the words a person sees of their own day), `readRange`.
- `requests.ts` — meeting requests about a `confirm` day; `closeCorrected` is the sync's half.
- `marks.ts` — "Mark attendance" (decision 0062): `placeOf` (pure: a reading or none against the site →
  inside / outside / not_shared / doubtful + whole metres), `markAttendance` (In/Out by today's count,
  advisory lock per person, double-tap window, daily cap), and the reads `selfMarks` (words),
  `marksOfPins` and `latestMarks` (time, place, metres for managers).
- `attendance.controller.ts`, `users-identity.controller.ts`, `webhook.controller.ts` — the routes.
- `scripts/bioattend-stub.ts` — the test double: the eight endpoints, a signed webhook, a fixed fixture.

## 3. Invariants
- OFF means zero outbound calls: no readable API key file, or `ATTENDANCE_SYNC_ENABLED` not true, and
  `syncAttendance` returns before a client exists.
- Dates and times are IST strings end to end (`ist.ts`). A date is never a JS `Date`; "now" becomes an IST date once.
- The plain Aadhaar number is stored nowhere: not a column, an event, a log line or an error. `users` holds the
  hash and the last four digits.
- No read route returns a mobile number or an Aadhaar hash: `reads.ts` selects neither column.
- A link (`att_staff.user_id`) is 1:1 and is never re-pointed by code; a staff refresh cannot unlink.
- UNLINK is the only undo and it is by hand: app marks keep the login and pin they were made under. Re-point = unlink,
  then link again (by a key, or by hand with a reason). A still-matching pair may be re-linked by the next sync
  (`relinksOnSync`).
- A HAND link needs a match OR a reason (owner 2026-12-08, decision 0105, replacing "a hand link still needs a match"):
  `linkByHand` refuses a pair whose mobile and Aadhaar hash both differ unless the administrator wrote a reason (10–200
  characters, no long number); then the source is `hand` and the event carries the reason. A name alone never links.
  Its event is `attendance.person_linked` with the ADMINISTRATOR as actor; the job's is `attendance-linking`. The
  automatic rule (`linkPeople`) is unchanged and never touches a linked row, so a `hand` link survives every sync.
  A suggestion or a Map-panel row carries the matching mobile's last four digits only.
- The Users list's today word goes only to `attendance.all.read` holders: for anyone else the `today` key is absent from
  `GET /admin/users/identity`, not hidden by the screen.
- MINUTES LATE AND EARLY (decisions 0109, 0112): late counts from the rostered start and shows only past the shift's
  grace (`att_shifts.grace_minutes`, by the roster's shift name, the person's department first; none sent =
  `HOUSE_GRACE_MINUTES` 10, any value bioattend sends wins); early is before the rostered end, no grace. None for an
  overnight shift, off, leave, holiday, no roster, or an exempt person (`exempt.ts`). `lateKnown` says HMIS could judge:
  within the grace reads only "Present", even when the machine says `late`; the bare "Late" tag and a late-day count
  from the machine's status only when it could not (`isLateDay`). Nobody reads "Partial", own screens included
  (#1229): `dayNotes` / phone `ownNotes` give the minutes, "One punch" or "Short day". The self shape carries the
  minutes, `late`, `onePunch`, `lateKnown` — never a time (a minutes key is ABSENT when there is none; the locked
  `spec #1175 D6` asserts no "lateMinutes" text for an on-time self day).
- READ LENGTHS: 92 days for one's own pages and a team; 366 for a manager reading one person (`MAX_PERSON_DAYS`,
  decided AFTER the who-may check); 31 for the register. The year route reads twelve 31-day registers.
- The pull's cursor (`att_sync_state`, stage `punches`) is moved only by the pull. The webhook never moves it.
- A person's own attendance is words, not times, unless `ATTENDANCE_SELF_SHOWS_TIMES` is true — the times are
  absent from the payload, not hidden by the app. `/attendance/person/<own pin>` answers the same self shape
  unless the caller holds `attendance.all.read`.
- A notice about a meeting request carries fixed wording and nobody's attendance.
- NO COORDINATES ARE KEPT. `POST /attendance/me/marks` reduces the reading in `placeOf` before any
  write; `att_app_marks` has no latitude/longitude column and `attendance.app_marked` carries the place
  and metres only. A refused body answers `bad_body` and echoes nothing. The centre and radius are the
  `ATTENDANCE_SITE_*` settings.
- AN APP MARK NEVER CHANGES THE MACHINE'S RECORD (Option B, a money ruling): nothing in `marks.ts`
  touches `att_punches` or `att_days`, and no day word reads `att_app_marks`. Self routes return marks
  as words (no time, no metres), like the rest of the self shape.

## 4. Traps
- The two secrets are keyed OPPOSITE ways: the Aadhaar key is hex-decoded, the webhook secret is not.
- The webhook's signature is over the RAW body. `app.bootstrap.ts` keeps the raw bytes for that one path
  (`SIGNED_WEBHOOK_PATHS`); an e2e app built without `configureApp` has no raw body and answers 401.
- Leaves, roster and holidays are REPLACED for the window read, not upserted: a leave cancelled upstream must go.
- `teamOf` (`kernel/desk/home.controller.ts`) never puts a person on their own team.
- Today's three states are by COUNT of the day's punches (the guide says direction is unreliable). A night shift's
  out-punch is the first punch of its calendar date, so that morning reads "checked in" until the evening punch.
- One unparseable row in a bioattend page fails that stage with `bad_response` and the cursor stays put — visible in
  `/attendance/sync-state`, by design, rather than a silent skip.
- The double-tap window (`REPEAT_WINDOW_MS`) is why the kind is the SERVER's: a client that chose
  In/Out could send two Ins. Tests move `marked_at` back to make the next tap a new mark.
- A regenerated lane migration needs the lane's test databases dropped (drizzle skips on timestamp alone).
- The roster is synced for today−31 … today+14 (#1230, `REFERENCE_DAYS_BACK` 31), so a late swap reaches HMIS for a
  month; older days keep what the sync last saw. `sync.ts` `replaceRoster`: a (pin, date) whose `att_days.locked` is
  true is FROZEN (not deleted, nothing inserted); a `/roster` answer of ZERO rows while HMIS holds rows in the window
  deletes nothing and records `roster_empty`; `rosterBadTimes` (working rows whose start or end `minutesOfClock`
  cannot read) is kept in the `att_sync_state` row `ROSTER_STATE` ("roster"), left out of `stages`.
