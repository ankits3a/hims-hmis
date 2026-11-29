---
issue: 1072
status: built
approved: 2026-11-29
---
# SPEC — Draft a rate claim when a supplier bill is above the rate contract (#1072)

Status: APPROVED 2026-11-29 by the owner ("Yes, build all eight"; money answers in ruling 0103).

## What

A supplier's contract (`vendor_item_rates`: rate per pack, GST, MRP, valid from and to) is checked at GRN capture
(#1061, `materials/price-check.ts`): a line more than 2% above it needs a reason, then posts at the higher rate. Nobody
then asks the supplier for the difference; a rate-difference credit is typed only once the supplier sends one
(`materials/supplier-returns.ts` `recordStandaloneCredit`, kind `rate_difference`). The contract cannot hold a promised
trade discount or scheme (10+1). Source: study gap "contract-rate dispute", P1.

## Decisions

- **Contract terms (DECIDED).** A contract rate may also carry a trade discount % and a scheme (buy N, get M free).
  Effective contract cost per base unit = rate × (1 − discount) × N ÷ (N + M) ÷ pack size.
- **Check (DECIDED).** When a supplier bill for a pharmacy store is matched (`materials/supplier-bills.ts`), each line's
  effective cost per base unit (net of its discount, free goods of the same item on the same GRN spread over the paid
  units) is set against this supplier's contract in force on the invoice date. Another supplier's price is not a
  promise and never drafts a claim. A price-check reason given at the GRN does not stop the draft.
- **Threshold (RULED 0103, Q2).** any excess above rounding (1 paisa per base unit), drafted when the bill's
  total excess is ₹50 or more.
- **The claim (DECIDED).** One per bill: per line billed and contract cost, base quantity, excess, GST at the line's
  rate, total. Printable "Rate difference claim / दर अंतर दावा" with bill and GRN numbers. A person sends it (print, or
  share from their phone) and marks it sent, or drops it with a reason; "contract out of date" opens the contract to
  update. Right: the existing returns right (`materials.returns.manage`).
- **Settling (DECIDED).** A supplier credit note recorded as `rate_difference` against the claim closes it; a smaller
  one leaves it part-credited and puts the gap on #1065's Exceptions page. A claim sent 30 days ago with no credit note
  joins the office's needs list.
- **Paying (RULED 0103, Q3).** once sent, the next payment run pays the bill less the claim (the contract rate);
  the supplier's credit note then closes the claim and is not set off again; a dropped claim is paid in the next run.
- Migration: yes (contract discount and scheme columns; claims table).

## Done means

- **D1** A line billed 5% above the contract drafts one claim for the excess × base quantity, plus GST.
- **D2** A line at or below the contract, or a bill whose total excess is under ₹50, drafts nothing.
- **D3** A 10+1 contract billed with no free goods drafts a claim for 1/11 of that line's paid value.
- **D4** A contract at 10% discount billed at 5% drafts a claim for 5% of the list rate × packs.
- **D5** Matching the same bill again still leaves one claim.
- **D6** A credit note for the whole claim closes it; one for half leaves it part-credited, with the gap on the
  Exceptions page.
- **D7** (Q3 yes) After the claim is sent the next payment run sets it off once; recording the supplier's credit note
  against it adds no second set-off.
- **D8** Dropping a claim needs a reason, and the claim stays listed as dropped.

## Out of scope

E-mailing suppliers from the app; expiry and return terms of trade; Stores (non-drug) bills; the 0096 price check.

## Built (2026-11-29)

- **Where:** `apps/core/src/modules/materials/rate-claims.ts` (the judgement, the draft at `supplier-bills.ts`
  `matchSupplierBill`, send, drop, the reads, `claimHoldsByBill`). The credit note against a claim is
  `supplier-returns.ts` `recordStandaloneCredit` with `claimId`; the run's hold is `payments.ts` (`planPaymentRun`,
  `resolveLines`). Migration `0251_supplier_rate_claims` (renumbered at merge): `vendor_item_rates.discount_bps`,
  `scheme_buy`, `scheme_free`; tables `supplier_rate_claims` (unique per bill) and `supplier_rate_claim_lines`;
  `supplier_credit_notes.claim_id`, `settled_bill_paise`.
- **Threshold:** the ₹50 is the excess before GST (`RATE_CLAIM_MIN_EXCESS_PAISE`); a line counts when it is more than
  1 paisa a base unit above its contract. The base quantity is the paid units plus accepted free goods of the item on
  the same GRN; the contract value is rounded half up to the paisa.
- **The contract on the invoice date:** this supplier's rate valid on the bill date and not ended (IST day) on or
  before it; the newest such rate wins; the vendor's status is not read. Only GRNs into a pharmacy store and pharmacy
  items are judged (a Stores place or a Stores item never).
- **Matching again:** a draft is re-judged in place; a draft that falls under ₹50 is withdrawn (event
  `rate_claim.withdrawn`). A sent, credited or dropped claim is never touched. Cancelling a bill drops its draft (or a
  sent claim nothing was credited on) with the words "the bill was cancelled".
- **Drop reasons:** `contract_out_of_date`, `supplier_disputes`, `other` (words required); from draft, sent or
  part-credited. "Contract out of date" opens Buy → Vendor rates on that vendor, where a rate's discount and scheme
  are edited.
- **Paying:** what a sent or part-credited claim still claims is withheld from its bill by the plan, and no run line may
  pay into it (`run_invalid`, `detail.claimPaise`), so a run drafted before the claim was sent is refused at submit
  and redrafted. A credit note against the claim (`rate_difference`, at most what it still claims, the claim sent or
  part-credited) first settles what the accepted bill still owes outside open runs (`settled_bill_paise`, the bill's
  paid goes up); only the rest (a bill already paid in full) joins `vendorCredits`. Cancelling that note reverses both.
- **Exceptions page:** kind `rate_claim`, one row per claim a day's credit notes left part-credited, rupees = the gap at
  the day's end, linked to the Rate claims page for `materials.returns.manage`.
- **Needs list:** `rate_claim_unanswered` on the Returns side (tier 5): sent 30 days ago or more
  (`RATE_CLAIM_UNANSWERED_DAYS`) with nothing credited.
- **Routes:** `GET /materials/rate-claims`, `GET /materials/rate-claims/:id`, `POST /materials/rate-claims/:id/send`,
  `POST /materials/rate-claims/:id/drop`; `POST /materials/supplier-credits` takes `claimId`;
  `POST /materials/vendors/:id/rates` takes `discountBps`, `schemeBuy`, `schemeFree`. New errors `unknown_rate_claim`
  (404) and `claim_wrong_status` (409).
- **Screens:** Returns → Rate claims (`apps/web/src/screens/pharmacy-office/claims.tsx`, page key `claims`): the list,
  the claim as it prints (A4 through `printReport`), Share (the phone's share sheet, else copy), Mark sent, Drop. The
  credit-note sheet (`pay-credits.tsx`) picks the claim a note answers. An order from the rates page carries the
  contract's discount (`pharmacy/purchase-drafts.ts` `orderFromRates`); the price check (#1061) still reads the rate
  alone.
