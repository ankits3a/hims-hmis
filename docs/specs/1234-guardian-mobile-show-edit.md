---
issue: 1234
status: built
approved: 2026-12-22
---
# SPEC — Patient profile: see and correct a guardian's mobile (#1234)

Status: APPROVED 2026-12-22 by the owner ("Yes go ahead"), with the defaults below.

Built 2026-12-22: the masked list, the logged Show in the lane and in Edit details, and the mobile box in the guardian's edit panel.

## What

The guardian's (representative's) mobile on the patient profile is drawn as its last 4 digits, with no Show and no way
to correct it. The patient's own mobile has had a logged Show since #657. The owner, signed in as admin, could neither
read nor fix a guardian's number.

## Decisions

- **Show** on the guardian's number, for the seats that can use Show on the patient's mobile: `patients.register` or
  `billing.receipt.record` (admin holds both). The server checks this too. Each look writes one access-log row.
- **Edit** the number inside the guardian's edit panel, for `patients.update`, as the rest of that panel.
- DECIDED: the number box starts empty and says which number is on file by its last 4 digits; empty means "keep".
  Removing a number is its own tick, so nobody wipes one by accident.
- DECIDED: 10-digit Indian mobile only, the same rule as everywhere. Spaces, `+91` and a leading 0 are accepted and dropped.
- DECIDED: the change writes its own event, `guardian.mobile_changed`, with the old and new number, as
  `patient.updated` already does for the patient's own mobile. Saving the same number writes nothing.
- DECIDED: the guardian list answers the masked number; the full number comes only from Show.
- DECIDED: the left lane's Representative line also shows the masked mobile with Show, so nobody opens Edit to call.
- Not in this change: editing the guardian's name or relationship; the patient's own mobile.

## Done means

- D1: the guardian list answers the mobile as its last 4 digits only; the full number is nowhere in the answer.
- D2: Show answers the full number to a front-desk seat and to a cashier who can read patients, and writes one access-log row; a seat with
  `patients.read` alone is refused and nothing is logged.
- D3: Show for a guardian of another patient, or of a restricted record the reader may not open, answers 404 and logs nothing.
- D4: changing the mobile stores it and writes one `guardian.mobile_changed` event with who, old and new number; the
  same number again writes no event; a phone-only change writes no `guardian.authority_changed`.
- D5: on the profile, Show beside the guardian's number reveals it, in the left lane and in Edit details; a seat without the right sees no Show.
- D6: in Edit details, a new number typed in the guardian's edit panel is saved and the card then shows its last 4 digits.
- D7: an invalid number is refused in plain words beside the box and nothing is sent; an empty box leaves the number unchanged.
