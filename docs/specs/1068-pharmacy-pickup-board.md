---
issue: 1068
status: built
approved: 2026-11-29
---
# SPEC — Pickup board for the waiting area: being prepared, ready, by token (#1068)

Status: APPROVED 2026-11-29 by the owner ("Yes, build all eight"; money answers in ruling 0103).

## What

The patient's OPD token is known to the dispense (`claim.ts` finds `T-14`; `handover.ts` reads the visit's last
`queueEntries` token), but nothing in the waiting area shows it, so patients and attendants crowd the window to ask.
OPD (`apps/web/src/screens/opd-display.tsx`) and imaging (`apps/web/src/screens/radiology-display.tsx`) already have
TV boards whose wire shape carries no patient field. Source: P1 item 7 of the pharmacy software study of 2026-11-14.

## Decisions (DECIDED by the agent)

- **Page** `/pharmacy/display`, full screen, behind a new `pharmacy.display.read` held by the kiosk `display` role
  (`scripts/seed-roles.ts`, beside `opd.display.read`). Read-only; nobody types into it.
- **Two columns**, every caption in both languages at once: "Being prepared / दवा तैयार हो रही है" (claimed,
  verified) and "Ready, come to the counter / तैयार है, काउंटर पर आएँ" (picked, billed). Hand-over or cancel takes a
  token off. Queued tickets are not shown: the queue carries up to 3 days (`QUEUED_CARRY_DAYS`).
- **Token only.** Today's OPD token; a ticket with no token today (paper prescription, balance ticket) shows the last
  4 digits of its P-number. The response has no name, UHID, phone, medicine or amount, so a confidential patient and
  free medicines (0083) need no special case. A balance ticket in Ready is marked "Balance / बाकी दवा".
- **Voice.** A token turning Ready is spoken once, Hindi then English, behind the Start gate as on the OPD board.
- **Layout.** Oldest first in each column, at most 24 per column, then "+N more". Large digits readable at 5 m.
- **Refresh** every 15 s. A board that cannot reach the server says "Board offline / बोर्ड बंद" with the time of its
  last update and greys the tokens, never showing stale tokens as current.
- PHARM-OPD only: the walk-in counter sells in one step and has no queue. No migration.

## Done means

- **D1** A claimed ticket appears under Being prepared with its OPD token on the next poll; after the pick it is under
  Ready.
- **D2** Hand-over or cancel removes the token.
- **D3** The board's response schema has no patient, medicine or money field.
- **D4** A paper-prescription ticket with no token today shows the last 4 digits of its P-number.
- **D5** Without `pharmacy.display.read` the read is refused; the `display` role can read no other pharmacy route.
- **D6** A token turning Ready is announced once in Hindi then English, and not again on the next poll.
- **D7** With the server unreachable the board shows "Board offline" and the last update time.

## Out of scope

SMS or WhatsApp "ready" messages (need an approved DLT template); a public link for patients; the walk-in counter; IPD.

## Built (2026-11-29)

Where the build is more precise than the text above:

- **Read** `apps/core/src/modules/pharmacy/display.ts` `pickupBoard(db, now)`; route `GET /pharmacy/display`
  (`pharmacy-display.controller.ts`, `pharmacy.display.read`, hospital scope), which parses its own answer through the
  strict wire `@hmis/contracts` `pickupBoardSchema` before it leaves. No migration, no PHI access row (the OPD board's rule).
- **Today** means the IST day of the read: a ticket is under Being prepared if it was claimed today, under Ready if it
  was picked today. A ticket left open from an earlier day is the desk's to close and is not on the board. Each column
  is one query with `limit 24` and one count; the "+N more" is the count less the 24.
- **The token** is the visit's last `opd_queue_entries` token (as `handover.ts` reads it) when the visit's service date is
  today; otherwise `P` and the last four digits of the P-number (`source: "dispense_no"`). The balance mark is
  `balance_of` set; the screen shows it in Ready only.
- **Voice** speaks a token on the poll where it first appears in Ready ("Number 14, ..." / "नंबर 14, ..."); the first
  answer after Start is not spoken; a token that leaves Ready and returns is spoken again. A token beyond the 24 shown is
  spoken when it comes into view.
- **Offline**: any failed poll (no retry) shows "Board offline · बोर्ड बंद" and "Last update · अंतिम अपडेट HH:MM" (the last
  good answer) and greys the tokens.
- **Screen** `apps/web/src/screens/pharmacy-display.tsx`, route `/pharmacy/display` (full viewport, no shell), nav
  "Pickup board" for `pharmacy.display.read`; the idle sign-out exempts it like the OPD and imaging boards
  (`lib/auth.tsx` `DISPLAY_PATHS`). Digits about 80 px at 1366 px while a column holds up to 8 tokens, stepping down so 24
  fit one 1366 x 768 screen.
- **Who reads it**: `display` gains `pharmacy.display.read` (`scripts/seed-roles.ts`, README prose, seed-roles pins).
  Every other pharmacy route refuses the TV; `GET /pharmacy/office/needs`, authenticated-only by design, answers it
  with no sides.
