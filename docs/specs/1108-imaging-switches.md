---
issue: 1108
status: approved
approved: 2026-12-16
---
# SPEC — Imaging switches for the department and for each person (#1108)

Status: APPROVED 2026-12-16 by the owner ("Yes ok to build"), after the owner asked for more control to the user:
"Let the user enable/disable functionality or let the user switch on/off". Follow-up of #1084 and #1085 (imaging
programme #1075). Rulings: 0098.

## What

- The head of department's switch list (`imaging_automation_settings`, #1085) covers the four morning-sweep
  automations only. The three aids #1084 added cannot be switched off: the readiness forecast at booking, the
  protocol suggestion on the scan-room console and the follow-up prompt in the doctor's waiting items.
- Nobody can hide an aid for themselves.

## Decisions

- Seven automations on the department list. The three new ones default ON (they are live today). Switching one
  keeps the #1085 rules: a person, a reason of at least 3 characters, `radiology.definitions.manage`, and an
  `imaging.automation_switched` event naming who.
- A person can hide the protocol suggestion and the follow-up prompt for themselves, beside the aid, with no
  reason. The hide is recorded as an event naming who. It changes nothing for anyone else.
- DECIDED: the readiness forecast has a department switch only. A doctor who mutes it alone leaves a patient to
  arrive fasting and be turned away.
- DECIDED: department OFF always wins. A personal switch can only hide an aid, never force one on.
- DECIDED: safety gates, the critical-result ladder, the access log and the signing rules are never switches. A
  switch request for anything outside the list is refused.
- DECIDED: new aids (for example normal templates or dictation) join the same two lists when they are built.

## Done means

- **D1** The department switch list shows 7 automations. Switching one needs a reason and appends
  `imaging.automation_switched` naming who.
- **D2** Readiness forecast OFF: a booking appends no `imaging.readiness_forecast` event and rings no bell. The
  check-in gates still block exactly as before.
- **D3** Protocol suggestion OFF (department, or hidden by me): the scan-room console shows no suggested protocol.
  The chosen protocol is still recorded at acquisition.
- **D4** Follow-up prompt OFF (department, or hidden by me): my waiting items show no follow-ups-due count. The
  follow-up records are kept.
- **D5** A personal hide changes only that person's view. Another user still sees the aid.
- **D6** Department OFF beats a personal show.
- **D7** A switch request for a kind outside the list (for example an identity gate) is refused.

## Out of scope

- normal templates, dictation, an image viewer (later specs); any other module's switches.

## Build notes

- **Files.** radiology `automation.ts`, `readiness-forecast.ts`, `schedule.ts`, `room.ts`, `waiting.ts`,
  `events.ts`, a supervisor or `me` controller route · `kernel/db/schema/radiology.ts` (SHARED) · web
  `radiology-hod.tsx`, room console, the follow-up surface · locales (SHARED).
- **Migration** one, additive: widen the two kind CHECKs, add the per-person table. **Permissions** none new.
  **Size** S–M.
