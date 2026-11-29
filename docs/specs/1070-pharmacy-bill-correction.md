---
issue: 1070
status: approved
approved: 2026-11-29
---
# SPEC — Correct a posted bill's non-money details without cancelling it (#1070)

Status: APPROVED 2026-11-29 by the owner ("Yes, build all eight"; money answers in ruling 0103).

## What

Once a pharmacy bill is issued the only fix is a cancel or a return (`refund.ts` `cancelBilledDispense`,
`retail-returns.ts`), even for a misspelt prescriber on a walk-in sale (`pharmacy_retail_sales.rx_prescriber_*`), a
wrong attendant name at hand-over (`pharmacy_dispenses.collector_*`) or a wrong number for the bill message
(`messages.ts` `enqueueBillMessage`). Each cancel is a refund, a GST credit note and a row on #1065's Exceptions
page. Source: P1 item 8 of the pharmacy software study of 2026-11-14.

## Decisions (DECIDED by the agent)

- **May change:** on a walk-in or downtime sale, the outside prescription's prescriber name, registration number,
  address and date; on a paper-prescription ticket (`paper-rx.ts`), the prescriber chosen; the collected-by name and
  relation; a bill remark (new, up to 120 characters, printed); the phone this bill's message goes to.
- **Never:** amounts, lines, batches, quantities, tax, tender, discount, the patient, the invoice number or date, the
  pharmacist, or a prescription the doctor signed on screen. The patient's own record is changed at the registration
  desk, not here.
- **Registers stay as written.** `pharmacy_reg_h1` and the controlled register keep refusing UPDATE by trigger. A
  correction is an appended row (field, old, new, reason, who, when); the H1 register read and print show the new
  value beside the original with "corrected on <date> by <name>", as a struck-through paper entry would.
- **Right** `pharmacy.bills.correct`, for the pharmacy in-charge and pharmacists. A prescriber correction on a bill
  with a Schedule H/H1 line needs the in-charge, who may not be the seller, and shows the filed prescription photo
  beside the form.
- **Window** 30 days from the bill, then `correction_window_closed`. A reason is always required.
- A reprint says "Corrected copy / संशोधित प्रति" with the date. A changed phone sends this bill's message once to
  the new number. A prescriber correction on a scheduled line is listed on #1065's Exceptions page (₹0, kind
  `bill_correction`).
- Migration: yes (corrections table; bill remark).

## Done means

- **D1** Correcting a walk-in sale's prescriber registration number leaves the invoice, its lines, totals and tax
  unchanged and writes one correction row with old, new, reason and who.
- **D2** Changing an amount, a line, the patient or the tender through the correction route is refused.
- **D3** On a Schedule H1 sale the `pharmacy_reg_h1` row is unchanged, and the register read shows the corrected
  prescriber with the correction mark.
- **D4** The seller of an H1 sale cannot correct its prescriber; the in-charge can.
- **D5** A correction 31 days after the bill answers `correction_window_closed`.
- **D6** The reprint carries the corrected value and "Corrected copy".
- **D7** Changing the phone queues exactly one bill message to the new number.

## Out of scope

Changing the buyer; correcting an e-prescription; any money change (still cancel or return); the patient record.
