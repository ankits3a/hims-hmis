---
issue: 1156
status: approved
approved: 2026-12-07
---
# SPEC — Medical camps v1 (#1156)

Status: APPROVED 2026-12-07 by the owner. First camp: 26 December 2026. Milestone "Medical camps". Decision 0103
records the owner's answers.

## What

The hospital runs free medical camps in villages, two per month. At each camp, staff register, screen and treat
patients and hand out free medicine. Every patient leaves with a printed card that carries a booked hospital slot and a
one-time pass (free consult, valid 15 days). WhatsApp and SMS bring them to the hospital; a follow-up coordinator and
the front desk call anyone who does not come. A per-camp report shows what each camp produced.

Camp equipment: phones and a laptop on 5G mobile internet, a 3-inch thermal printer and an A4 printer.

## Decisions

Owner, 2026-12-07 (decision 0103): two camps a month; 5G at the camp; 3-inch thermal and A4 printers; the one-time pass
covers the consult and is valid 15 days; the test discount % is not decided yet; SMS through the hospital's existing
SMS vendor; a dedicated follow-up coordinator and the front desk both make the calls. The hospital is not empanelled
under PM-JAY, so v1 has no Ayushman card path.

DECIDED by the agent (standard practice; not money or law):

- **A new leaf module, `camps`.** It owns the camp, the registration at a camp, the screening and the call log. It reaches
  patients, OPD appointments and notify only through their public `index.ts`.
- **The pass is an OPD concept, `opd_visit_passes`.** OPD owns the free visit it grants, the same way it owns the
  referral window. `camps` issues a pass through OPD's index, so the dependency runs one way (camps → opd).
- **A pass makes the visit a free `revisit`**, the internal-referral precedent (owner ruling 2026-09-24). The desk shows
  "camp pass — free till <date>" where it shows "referral free till" today. A pass covers one consult in any OPD
  department (owner confirmed 2026-12-08). Billing never charges a pass visit, even if a revisit fee is priced later.
- **One use, derived.** The visit records the pass it used. A unique index allows one live visit per pass; a visit that
  ends `abandoned` gives the pass back. Nothing is updated in place.
- **Camp screens are web pages** that work on a phone and on the laptop (not the Expo app). The card prints through the
  browser's print dialog on the laptop, in a 72 mm thermal layout or an A4 layout. The card's QR is the patient's existing
  signed QR, which the desk scanner already reads.
- **Consent is recorded per camp registration** (who, when, which channels). The kernel's existing STOP
  (`patient_message_preferences`) silences every message, camp ones included; a STOP reply on WhatsApp sets it.
- **Risk flags use standard thresholds:** BP ≥ 180 systolic or ≥ 110 diastolic, random sugar ≥ 300 mg/dL or < 70,
  Hb < 7 g/dL, SpO2 < 92 %.
- **Test discount %:** a per-camp setting printed on the card, default 0 %. Applying it at the lab bill waits for the
  owner's number (a later issue).

## Done means

- **D1** An admin creates a camp with date, place, theme, team, pass validity (default 15 days) and test discount %.
- **D2** At the camp, staff register a patient by phone, name, age, sex and village; several family members can share one
  phone. The patient gets a UHID tagged to that camp. A returning patient is found, not duplicated.
- **D3** Registration records WhatsApp/SMS consent with the time and the staff member. No camp message goes out without
  consent. A STOP reply ends all camp messages.
- **D4** Screening captures BP, sugar, Hb, SpO2, BMI and vision. A high-risk result puts the patient on the coordinator's
  "call within 2 hours" list.
- **D5** The doctor's prescription is recorded. Free medicine is dispensed from camp stock with batch numbers and the
  pharmacist's name. Leftover stock is reconciled when it returns to the hospital.
- **D6** The health guide books a slot with the same doctor and issues the pass. The card prints on 3-inch thermal and A4
  with the findings, slot, doctor, pass code, QR and hospital address.
- **D7** Messages: WhatsApp on camp day (SMS as fallback), a reminder the day before the slot, and a missed slot puts the
  patient on the call list the next day. Every message stops once the patient visits.
- **D8** The front desk recognises the pass by QR or phone number and the consult bills ₹0. An expired or already-used
  pass is refused, and the screen shows why.
- **D9** The coordinator and the front desk see one call list (high-risk, booked but not visited, no-shows). Each call is
  logged with an outcome, and staff can rebook from the list.
- **D10** The per-camp report shows registered, high-risk, booked, visited within 15 days, and revenue from camp patients
  at 30 and 90 days, against the camp's cost.

## Build order

First PR (`Refs #1156`), live before 26 December: D1, D2, D3 (consent capture), D4 (screening and flags), D6, D8, each
with its acceptance test. Second PR (`Closes #1156`, sets `status: built`): D5, D7 (with the WhatsApp STOP reply), D9,
D10 and the rest of D3 (no message without consent, STOP).

## Not in v1

IVR calls, a family health card, transport booking, A/B message variants, review requests, long-term refill and
seasonal messages, applying the test discount at the lab bill.
