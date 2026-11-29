---
issue: 1070
status: built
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

## Built (2026-11-29)

- Code: `apps/core/src/modules/pharmacy/bill-correction.ts` (`correctBill`, `billForCorrection`); routes
  `GET /pharmacy/bills/correction?no=<bill no.>` and `POST /pharmacy/bills/:invoiceId/corrections`
  (`pharmacy-bills.controller.ts`). Body keys other than reason, prescriber, collector, remark and phone are refused
  whole as `correction_not_allowed`; a bad value is `invalid_correction`; the same value again is
  `nothing_to_correct`. A cancelled desk ticket answers `dispense_not_in_state`.
- Migration `0251_pharmacy_bill_corrections`: the corrections table (one row per field changed, `act_id` per
  submission, UPDATE/DELETE refused by trigger), `bill_remark` on `pharmacy_dispenses` and `pharmacy_retail_sales`,
  and `notifications.to_phone`.
- The window is 30 × 24 h from the invoice's `issued_at`. "The seller" is the walk-in `sold_by`; at the desk it is
  whoever issued the invoice and whoever handed over. The in-charge is the `pharmacy_incharge` role.
- A walk-in sale's own record is updated; a paper ticket's prescription row stays as typed and the correction rows
  carry the new prescriber (read by the register and the sheet). The rx date is corrected on walk-in sales only. The
  sheet edits an outside prescriber's words; choosing another hospital doctor is API-only (`prescriber.doctorId`).
- The H1 register read returns `corrected` (the prescriber now, `on`, `by`); the screen strikes the entry through.
- The reprint mark is "Corrected copy / संशोधित प्रति · <day of the last correction>" on the desk bill (server print)
  and the walk-in bill (`WalkInBillAnnex`); the remark prints as "Remark: …".
- Phone: an Indian mobile (ten digits, 6–9 first). The bill message is queued once with dedupe key
  `pharmacy_bill_ready:<invoice>:to:<act>` and `to_phone`; the pump sends to it, and every other row still reads
  the patient's phone at send time. A zero bill or a STOPped patient records the correction and queues nothing.
- Exceptions page: kind `bill_correction`, one row per submission that changed a prescriber field on a scheduled
  bill, ₹0, linking the desk ticket or the walk-in counter.
- Screens: "Correct a bill" on the walk-in counter's day list and on the desk's closed ticket.
