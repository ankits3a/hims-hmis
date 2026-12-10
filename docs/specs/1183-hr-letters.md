---
issue: 1183
status: approved
approved: 2026-12-10
---
# SPEC — HR-5: HR letters from the staff record (#1183)

Status: APPROVED 2026-12-10 under the owner's authorization ("write all the HR spec and execute them"). Built on HR-0
(#1178). Coding runs on Opus at medium effort.

## What it is for

The Labour Codes require an appointment letter for every employee, and HR Policy v1 (sections 2 and 15) asks HMIS to
print letters from the record so the letter and the record always match.

## Decided (DECIDED)

- **Four letters:**
  - appointment letter
  - confirmation of probation
  - relieving letter
  - experience certificate
  
  Each is rendered through the house printing kit (`kernel/printing/document-kit.ts`), on the hospital's letterhead
  crest, as print and as PDF.
- **Letter register** `hr_letters`: number (`HR/<kind code>/<yyyy>/<seq>`, the sequence per kind per year), kind,
  staff id, issued on, issued by, the fields used (a JSON snapshot), and superseded by. Re-issuing makes a new number
  and marks the old one superseded. Every issue is audited.
- **Appointment letter fields:**
  - name, staff code, designation, grade, department, employment type
  - joining date, probation, contract end (fixed-term), working hours, the policy's leave summary, notice period by
    category, place of work
  - monthly gross pay, typed by HR at issue time, because payroll is outsourced. The figure is stored only in the
    letter snapshot, readable only by `hr.staff.manage` holders.
  - an acknowledgement line for the employee's signature
- **Relieving letter and experience certificate:** issued only for a record that is "Left" or "On notice", and dated
  the last working day. The experience certificate shows only designation, department and dates; no reason for
  leaving is ever printed.
- **Wording:** plain standard Indian corporate-hospital text in English. Hindi is a follow-up. The signatory is the
  issuing HR head's name and title.

## Done means

- **D1** Issuing an appointment letter writes a register row numbered `HR/APT/<yyyy>/<seq>` with a snapshot, and the
  next one takes the next number.
- **D2** The appointment letter's text contains the record's designation, department, joining date, notice period and
  the typed monthly gross.
- **D3** A relieving letter for an Active record is refused with `not_leaving`. For a Left record it is dated the last
  working day.
- **D4** No reason for leaving appears in the relieving letter or the experience certificate.
- **D5** Re-issuing marks the earlier letter superseded and gives a new number. The audit shows both issues.
- **D6** The staff drawer shows a "Letters" section with Issue and the register list (vitest).
