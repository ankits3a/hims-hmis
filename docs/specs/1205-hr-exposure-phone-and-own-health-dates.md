---
issue: 1205
status: approved
approved: 2026-12-11
---
# SPEC — Exposure report on the phone, and a person's own health due dates (#1205)

Status: APPROVED 2026-12-11 under the owner's authorization ("write all the HR spec and execute them"; "keep moving
ahead"). Follow-up to HR-7 (#1185). Coding runs on Opus at medium effort.

## What it is for

Staff carry phones, not desks: a needle-stick must be reportable from the staff app. A person should also see when
their own next hepatitis B dose, titre, exposure follow-up or health check is due, without seeing any result.

## Decided (DECIDED)

- **Phone:** the staff app's My HR screen gets the same card as the web: "Needle-stick or splash? Report it now" with
  Needle-stick / Splash / Other. One confirm, then `POST /hr/exposures/report` with `{ occurredAt: now, kind }`, then
  "Reported. Go to Emergency now; post-exposure treatment works best within 2 hours." Ships with the next app release.
- **Own due dates:** a new route `GET /hr/me/health` returns only the caller's own due dates: next hepatitis B dose
  due, titre due, exposure follow-ups due (dates only), next health check due. Never a result, a titre value, a status
  word that reveals a result, the kind or source of an exposure, or anyone else's data. `GET /hr/me` stays unchanged
  (spec #1185 D5).
- Web My HR and phone My HR show these dates as a "Health" card with plain lines ("Next hepatitis B dose due 12 Jan").
  Nothing shows when nothing is due.

## Done means

- **D1** On the phone, My HR shows the three report buttons; confirming one posts once to `/hr/exposures/report` with
  that kind, and the success text shows (jest).
- **D2** `GET /hr/me/health` returns the caller's own due dates and nothing else: no titre value, no result, no
  exposure kind or source, and no other person's dates. A login with no staff record gets `{linked:false}`.
- **D3** Web My HR shows the Health card lines from `GET /hr/me/health`, and shows no card when nothing is due (vitest).
- **D4** Phone My HR shows the same Health card lines (jest).
