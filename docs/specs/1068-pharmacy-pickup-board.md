---
issue: 1068
status: approved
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
