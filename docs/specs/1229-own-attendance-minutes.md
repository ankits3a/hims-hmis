---
issue: 1229
status: built
approved: 2026-12-16
---
# SPEC — A person's own attendance screen shows minutes late or early, never "Partial" (#1229)

Status: APPROVED 2026-12-16 by the owner ("Yes go ahead with your recommendation", answering four questions); rulings 5 and 6 added the same day. BUILT 2026-12-17; rulings recorded as decision 0112.

## What the owner asked (2026-12-16)

"No staff should see 'Partial' on their attendance screen. Instead they should see minutes late and other things."
#1175 (decision 0109, ruling 4) removed "Partial" from the manager views only. The phone's own "My attendance" screen
still shows it, as a day's word and as a count tile.

## Rulings (owner, 2026-12-16; a new decision at merge, superseding decision 0060 ruling 1 in part and the last
sentence of decision 0109 ruling 4)

1. A person's own short day reads what a manager reads: "12 Min late", "1 hr 5 Min late", "40 Min early", both,
   "One punch", or "Short day" when none of those is known.
2. Check-in and check-out TIMES stay hidden on a person's own screens (decision 0060 ruling 1 still holds for times;
   `ATTENDANCE_SELF_SHOWS_TIMES` is unchanged). Only the minutes are new.
3. The "Partial" count tile on a person's own screen reads "Short days".
4. A Present day that was late reads "Present" with "12 Min late" on the person's own screen too.
5. (Owner, 2026-12-16, added to this issue.) When bioattend sends no `grace_minutes` for the shift (null, no
   matching shift row, or no shift name), HMIS uses a house grace of 10 minutes (`HOUSE_GRACE_MINUTES`). When
   bioattend sends a value (0 included), that value wins; once bioattend sends grace, the house rule is dropped.
   Late still counts from the rostered shift start: 09:11 against 09:00 reads "11 Min late" (not 1); 09:09 reads
   only "Present". Early is unchanged: no grace.
6. (Owner, 2026-12-16, enforcing decision 0060 ruling 3: "the day's rules do not apply to the owner, admin, the
   medical superintendent, unit heads or the attendance committee".) A person is EXEMPT when their linked login holds
   role `owner`, `admin`, `medical_superintendent` or `attendance_committee` (an assignment or an unexpired temporary
   grant), or is a CURRENT unit head (`roster_team_memberships`, `role_in_team = 'head'`, started and not ended). An
   exempt person's days carry no minutes late or early and are never counted late, everywhere (own screen, person
   view, register and its download, year, team reads); their check-in and check-out times stay visible to managers.
   DECIDED: in-charges who lead only through a supervising role are not exempt (ruling 3 names unit heads only); a
   machine person with no linked login cannot be identified, so is not exempt.

## Decided while specifying (DECIDED; the owner may change any)

- Minutes are the same numbers the manager's register gives for that person and day (`lateEarlyOf`: rostered shift
  start, the shift's grace minutes, day shifts only). Nothing is computed differently for the own screen.
- A past day with one punch still reads "Confirm" with its button and reason (decision 0060). That is a request to the
  person, not a "Partial".
- The web portal has no own-attendance screen; nothing changes there. The iPhone gets this with its next build (#628).

## Done means

- **D1** `GET /attendance/me` gives each of the person's own days `lateMinutes`, `earlyMinutes`, `late` and `onePunch`,
  equal to what `/attendance/register` gives for the same person and day. With `ATTENDANCE_SELF_SHOWS_TIMES` off, the
  reply still has no `firstIn`, `lastOut`, `hoursWorked` or punches. The person screen's own (`detail: "self"`) reply
  carries the same four keys.
- **D2** On the phone's My attendance, Week and Day views: a short day reads its minutes ("1 hr 5 Min late",
  "4 hr early"), "One punch", or "Short day". The word "Partial" (or Hindi "आंशिक") appears nowhere on the screen.
- **D3** On My attendance, a Present day 12 minutes late reads "Present" and "12 Min late"; an on-time Present day
  reads only "Present".
- **D4** On My attendance, the Week and Month count tile reads "Short days", not "Partial". A past one-punch day still
  reads "Confirm" with its button.
- **D5** On My attendance, no clock time (`HH:MM`) appears while the server says times are off.
- **D6** A person opening their own page through the person screen (`detail: "self"`) sees no "Partial" either: the day
  rows read the minutes as in D2 and the count tile reads "Short days".
- **D7** Rostered 09:00 with no grace from bioattend: check-in 09:11 reads "Present" and "11 Min late"; 09:09 reads
  only "Present". A shift where bioattend sends `grace_minutes` 5: 09:06 reads "6 Min late". This holds on the own
  screen (phone), the manager register (web) and the manager phone views, because they all use `lateEarly`.
- **D8** Within the grace, when HMIS can compute the minutes (roster start and first-in known, day shift), the day
  reads only "Present", with no "Late" tag, even if the machine's own status is `late` (`lateKnown` true, no
  minutes). The bare "Late" tag shows only when HMIS cannot compute the minutes; a reply without `lateKnown` keeps
  the old behaviour. Register and year "late days" count a day when it has minutes late, or when minutes cannot be
  computed and the machine says `late`.
- **D9** A login holding `medical_superintendent`, linked to a machine person who checked in 25 minutes late: their
  own `/attendance/me`, `/attendance/register`, its CSV and `/attendance/year` show no late minutes and no late day
  for them; the phone's own screen shows no "Min late". A current unit head is the same. The same day for an
  ordinary member of staff still reads "25 Min late".
