---
issue: 1073
status: built
approved: 2026-11-29
---
# SPEC — UPI QR for the exact bill amount, pending until the cashier confirms (#1073)

Status: APPROVED 2026-11-29 by the owner ("Yes, build all eight"; money answers in ruling 0103).

## What

At both counters UPI is typed by hand: the cashier picks UPI and types a reference
(`apps/web/src/screens/pharmacy-desk/bill.tsx` `tendersFor`; billing refuses a UPI tender without one,
`tender_ref_required`), and the patient keys the amount into their own app. There is no state between unpaid and paid
(MAP §6). Tele-call already shows a QR for the exact fee (`opd/tele.ts` `upiFor`: `billing/upi.ts` `upiPayUri` and
`kernel/printing/qr.ts` `encodeQr`; owner 2026-10-09: "the cashier confirms the money and marks it paid"), with no
payment company. Source: study gap "digital payment tied to the bill", P1.

## Decisions

- **Which UPI id (RULED 0103, Q1).** the hospital's UPI id already set in billing config for tele-call.
- **QR (DECIDED).** "UPI QR" on the desk's bill column and at the walk-in counter: `upi://pay` with the payee, the
  exact amount (UPI alone is to the paisa, 0019; in a split, the part left after the cash) and the note "Pharmacy
  P-…" or the walk-in hold number. Drawn by the server, so the counter PC and a 390 px phone show the same code. No QR
  when medicines are free (0083), the payable is zero, or no UPI id is set.
- **Pending (DECIDED).** Showing the QR records a pending payment for that amount. The desk ticket stays picked and its
  hold is renewed while pending (as `expiry.ts` spares a pending approval), for at most 15 minutes from the QR; a
  walk-in cart is held by materials reservations for the same 15 minutes. No invoice exists while pending, so nothing
  leaves on credit (0013).
- **Confirm (DECIDED).** The cashier sees the money in the hospital's UPI app or soundbox and taps "Received ₹X / ₹X
  मिले" with the UPI reference (still required); this bills through `billDispense` or `sellRetail` with one UPI tender.
  Any change to the bill (line, discount, credit) voids the QR. "Change mode / तरीका बदलें" voids it. At 15 minutes it
  lapses: "UPI not confirmed / UPI पक्का नहीं".
- **Shift (DECIDED).** A pending UPI must be confirmed or voided before the drawer closes; the shift summary lists QRs
  voided or lapsed, so the cashier checks the UPI app for money that came anyway.
- **Downtime (DECIDED).** No QR on paper; the downtime sheet takes the UPI reference as today.
- Migration: yes (pending UPI payments table).

## Done means

- **D1** With a UPI id set, a picked ticket's QR carries that id, `am` the exact UPI payable (for example 123.45),
  `cu=INR` and the P-number in the note.
- **D2** While the QR is pending the 30-minute pick sweep does not cancel the ticket, and no invoice exists for it.
- **D3** "Received" with a reference bills the ticket with one UPI tender of exactly that amount; without a reference
  it is refused.
- **D4** Changing the discount after the QR is shown voids it; confirming the old QR is refused.
- **D5** A walk-in cart shown a QR holds its batches so another sale cannot take the last strip; at 15 minutes the
  hold is released and the QR lapses.
- **D6** A split of ₹200 cash with the rest by UPI shows a QR for the rest only.
- **D7** The drawer close is refused while a UPI payment is pending; the shift summary lists voided and lapsed QRs.
- **D8** Free medicines, a zero payable or no UPI id set show no QR.

## Out of scope

A payment gateway or bank API; confirming from a soundbox or SMS automatically; card terminals; a QR printed on bills.

## Built (2026-11-29)

Where the build is more precise than the text above:

- **Code.** `apps/core/src/modules/pharmacy/upi-qr.ts` (show, received, void, read, the shift list, the drawer guard) and
  `upi-qr-store.ts` (the row writes the bill paths make inside their own transactions); table `pharmacy_upi_qrs`,
  migration `0251_pharmacy_upi_qr` (renumbered at merge). Routes: `POST /pharmacy/dispenses/:id/upi-qr`,
  `POST /pharmacy/dispenses/:id/upi-qr/:qrId/received`, `POST /pharmacy/retail/upi-qr`,
  `POST /pharmacy/retail/upi-qr/:qrId/received`, `GET /pharmacy/upi-qrs/:qrId`, `POST /pharmacy/upi-qrs/:qrId/void`.
- **The note.** `Pharmacy <P-number>` at the desk; a walk-in hold is `W-<n>`, a number of its own (`seq`).
- **Pending at the desk.** Drawing the QR renews the ticket's held strips to at least the QR's expiry; the pick sweep
  spares a ticket whose QR still waits, up to that expiry only. Each sweep tick first lapses QRs past 15 minutes and
  puts a walk-in hold back on the shelf.
- **Received.** The bill is priced again: another payable, line, discount (kind and value), pharmacy credit or cash
  part voids the QR and answers `upi_qr_void`; past 15 minutes it answers `upi_qr_lapsed`. Without a reference billing
  still answers `tender_ref_required`, and the QR keeps waiting. A retried "Received" answers the same bill.
- **Voided for you.** Billing the ticket another way (`billed_otherwise`), declining or adding a line
  (`bill_changed`), cancelling it (`ticket_cancelled`), or selling the walk-in cart another way (`sold_otherwise`)
  voids its waiting QR; the screens void it on a new mode or a changed bill.
- **Before the QR is shown.** The desk needs the slip confirmed (FD-31) and any discount covered; the walk-in counter
  judges the licence, stock, a fridge hold, a restricted antimicrobial, the named customer's allergies and severe
  interactions, and the discount's approval, before any batch is held.
- **Drawer.** Billing gained a seam, `registerDrawerCloseGuard`; `beginClose` refuses `drawer_close_held`, naming the
  bills still waiting. The pharmacy registers its guard at boot.
- **Shift.** `GET /pharmacy/summary/mine` carries `upiNotConfirmed` (name, voided or lapsed, time; no amounts, 0014);
  the desk's idle rail shows "UPI to check" with the names.
- **No QR.** Both previews carry `upiQr` (a UPI id is set and the bill is not free); the screens offer the key only
  then. Asked anyway, the server answers `reason: free | zero_payable | no_upi_id` and records nothing.
