---
issue: 1236
status: built
approved: 2026-12-22
---
# SPEC — HR-9: overtime approvals and comp off, as hours for the payroll team (#1236)

Status: APPROVED 2026-12-22 (owner answered the four money questions, then "you keep working"). Built on HR-2 (#1180).

## What it is for

The department head approves overtime in HMIS and payroll pays from that approval, matched against the machine's
punches. Work on a weekly off or a holiday earns a comp off. Payroll is outsourced: HMIS sends HOURS and DAYS, never
rupees.

## Owner rulings (money, 2026-12-22)

- Nurses, technicians, support and office staff earn overtime. Doctors, faculty, residents and managers do not.
- Work on a weekly off or a holiday earns comp off, taken within 60 days, not double pay.
- The head may approve up to 3 days after the shift. After that the overtime is not paid.
- Payable overtime counts in 30-minute steps, rounded down (29 minutes = 0; 50 minutes = 30 minutes).

## Decided (DECIDED)

- **Who earns overtime:** `earns_overtime` on the dated job row; empty means the default. Default yes for grades
  `staff_nurse`, `technician`, `pharmacist`, `admin`, `support` on a permanent or fixed-term job; no for every other
  grade (`ward_sister` and `nursing_superintendent` are managers), for an empty grade and for every other employment
  type. HR can set yes or no on the job.
- **Request:** one live request per person per date: hours in steps of 0.5, from 0.5 to 12, and a reason. A person asks
  for their own; their decider may enter one for them, which approves it in the same act. Deciders are exactly those
  who decide the person's leave (roster publishers of the department). Nobody approves their own. Declining needs a
  reason. The person may cancel a request still waiting.
- **Window:** a decision to approve is accepted until the end of the third IST calendar day after the shift date
  (shift on the 10th: through the 13th). Requests may be entered up to 30 days ahead and not after the window.
- **Payable hours** = min(approved, worked beyond the shift's length), rounded down to 0.5. The shift's length comes
  from the attendance roster's start and end (a night shift crosses midnight); with no times it is 8 hours. Payable is
  computed on read, so late punches correct it. No attendance PIN, no day, or no hours: 0 with the reason shown.
- **Comp off earned:** hours worked on a day that is rostered off or a hospital holiday: a full shift (the shift's
  length, or 8) earns 1 day, 4 hours or more earns 0.5. Only permanent, fixed-term, resident and intern staff earn it.
  A daily job reads the last 7 days that are over, so late punches are picked up; one `earned` row per person per
  date. Hours counted for comp off are not overtime: on such a day overtime starts after the full shift.
- **Lapse:** 60 days after the day worked is the last day to use it. On day 61 what is unused lapses. Leave taken uses
  the oldest earned day first. Approved comp-off leave writes a `taken` row and its cancelling a `returned` row, as
  for other kinds. Filing beyond the balance is allowed and shown, as in HR-2.
- **Access:** no new permission (two approved checks pin `hr_head` and `hr_payroll` exactly). The payroll list needs
  `attendance.all.read` AND the role `hr_head` or `hr_payroll`. Every read and download is audited.
- **Screens (web):** ask for overtime and see own requests beside My leave; waiting requests in the same "To decide"
  list as leave; HR → Overtime month list with CSV, showing comp off earned, taken, lapsed and adjusted beside
  overtime; the yes/no on the job form. The phone comes later.

## Done means

- **D1** A person's request reaches their department decider's "To decide" list. Approving and declining each write one
  audit row. A person cannot approve their own request.
- **D2** A person whose job does not earn overtime is refused with a reason; HR setting the job to yes allows it.
- **D3** Payable hours follow the rule above: min of approved and worked beyond the shift (or 8), 29 minutes = 0,
  50 minutes = 0.5. An approval on the 4th day after the shift is refused; on the 3rd it is accepted.
- **D4** A full shift worked on a rostered weekly off or a holiday writes one `earned` row of 1 day; 4 hours up to a
  full shift writes 0.5; under 4 writes nothing. Running the job twice writes nothing more.
- **D5** An unused comp-off day lapses on day 61, not on day 60. One already taken does not lapse.
- **D6** HR → Overtime lists the month and the CSV has the same rows. A login without role `hr_payroll` or `hr_head`
  gets 403. No field, column or label carries money.
- **D7** The web screens show the request form, the decider's row and the month list (vitest).
