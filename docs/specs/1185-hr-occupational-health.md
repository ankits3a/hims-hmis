---
issue: 1185
status: built
approved: 2026-12-10
---
# SPEC — HR-7: occupational health register (#1185)

Status: APPROVED 2026-12-10 under the owner's authorization ("write all the HR spec and execute them"). Built on HR-0
(#1178). Coding runs on Opus at medium effort.

## What it is for

HR Policy v1 section 14: free hepatitis B vaccination for staff with patient, sample or waste contact; a needle-stick
and splash register with post-exposure prophylaxis (PEP) within 2 hours and never later than 72 hours, followed up
for 6 months; and a yearly health check for everyone. NABH asks for all three. Health records are seen only by the
staff health doctor.

## Decided (DECIDED)

- **Permission:** `hr.occhealth.manage`, for a new role `staff_health_doctor`. Nobody else reads these records, HR and
  the owner included. The person sees their own due dates (not their results) on My HR in a later change.
- **Hepatitis B** (`hr_hepb`): the doses (1, 2, 3 and booster) with dates and the antibody titre (number and date).
  Status words: Not started, In progress (next dose due on date), Complete, Titre low (re-vaccinate), Immune.
  Schedule: 0, 1 and 6 months. The titre is due 1–2 months after dose 3. A titre of 10 mIU/mL or more means Immune.
- **Exposure register** (`hr_exposures`): date and time, kind (needle-stick, splash or other), source known or
  unknown, PEP started at (time), and follow-up tests due at 6 weeks, 3 months and 6 months, each with a done date.
  - The PEP delay is computed in minutes and shown as within 2 h, 2–72 h, or over 72 h.
  - An exposure can be reported by anyone through `POST /hr/exposures/report`, which records only who, when and
    what kind, and alerts the duty doctor in Emergency (the existing alert path). Only the staff health doctor sees
    the full record.
- **Annual health check** (`hr_health_checks`): done on, next due (done + 12 months), and fit, fit with advice, or
  referred. No clinical details are stored here; they stay in the person's patient record if they were treated as a
  patient.
- **Due lists:** next hepatitis B dose due, titre due, exposure follow-ups due, and health checks overdue.
- My HR on the web has Needle-stick / Splash / Other report buttons that call the exposure report route; the kind goes to the register only, never the alert. The phone button is a follow-up (#1205).

## Done means

- **D1** Every occupational-health route refuses a login without `hr.occhealth.manage`, an HR head included, except
  the exposure report route, which any signed-in person may call.
- **D2** Recording dose 1 on a date makes dose 2 due 1 month later and dose 3 due 6 months later. A titre of 9 reads
  "Titre low" and a titre of 12 reads "Immune".
- **D3** An exposure reported at 10:00 with PEP started at 11:30 shows "within 2 h", and follow-ups are due at 6
  weeks, 3 months and 6 months. The report raises one alert to the Emergency duty doctor.
- **D4** A health check done on a date is next due 12 months later, and appears on the overdue list after that.
- **D5** Nothing from the register appears in `GET /hr/staff/:id` or `GET /hr/me`. The exposure alert says only
  "Exposure reported", the person's name and a call-back number, so the duty doctor can start PEP. It never
  carries the source, the kind of exposure or any test detail.
- **D6** The web register screen shows the due lists and records a dose, an exposure and a check (vitest).
