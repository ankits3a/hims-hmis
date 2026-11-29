# OPD dispense counter go-live runbook — Plan 16c

**Status, 2026-09-06: the module IS IN PRODUCTION and CANNOT DISPENSE ANYTHING.** That is not a
contradiction and it is the most important sentence here. `PharmacyModule` and all thirteen
`/pharmacy/*` routes have been serving since 12:35 UTC on 2026-09-06, and `deploy.sh` ran
`seed-pharmacy.js`, so the `PHARM-OPD` store and the `pharmacy_dispense` definition exist. **The
shelf is empty:** zero registered sale items, zero batches. Everything between "the routes answer"
and "a pharmacist hands medicine to a patient" is §2, and every row of it is a human act that no
deploy performs.

Read the phase doc's CLOSE (`docs/superpowers/plans/2026-09-02-phase1-16c-opd-dispense-counter.md`
§8) for what is proven by execution and what is not.

> **HOW THIS DOCUMENT TREATS NUMBERS.** Where a fact can be measured on the box, this runbook tells
> you to measure it rather than repeating a number that was true when it was written. A pinned count
> in a runbook is a diagnosis with a date on it, and this one has been wrong twice.

---

## 0. THE FOUR THINGS THAT WILL BITE YOU IF YOU SKIP THEM

**0.0 THIS IS NOT A PHARMACY-ONLY DEPLOY, AND THE THING IT BREAKS IS RADIOLOGY.**

Do not read "migration 0056 is additive and lands with the deploy" — the sentence this runbook
carried until 2026-09-06 — as one migration on a box that already has materials. **Read the count
first:**

```sql
select count(*) from drizzle.__drizzle_migrations;
```

A deploy that brings a pre-pharmacy box up to `0077` applies **0056 through 0077 — twenty-two
migrations** — and most are not pharmacy's:

| migrations | what they switch on |
|---|---|
| `0060`–`0065` | **AERB radiation safety.** `assertDeviceLicensed` begins REFUSING studies on any ionising machine with no filed licence. |
| `0057` | the UHID floor |
| `0066`–`0077` | lab plate maps; radiology contrast, bedside location, outside studies |

**File every ionising machine's AERB licence BEFORE this deploy, or radiology stops the next
morning** — see `docs/runbooks/radiation-safety-go-live.md`. The pharmacy is not the risk in this
deploy; the pharmacy is the reason someone runs it.

**0.1 Plan 14 (materials) must already be deployed.** The counter picks from `stock_batches` and
`stock_balances` and writes neither. Do not pin a migration number here — the `count(*)` above
answers it, and `standup:check pharmacy` names the row that fails if it is not true.

**0.2 GRANT THE ROLES, NOT ONLY THE PERMISSIONS** (the lab's §0 lesson). `queued → claimed` is a
workflow transition and the definition names ROLE KEYS `pharmacy` and `pharmacy_assistant`;
permissions are not consulted for it. A login with every `pharmacy.*` string and no role key reaches
every route and cannot claim.

**0.3 A registered pharmacist must hold `pharmacy`.** `pharmacy.dispense.scheduled` completes a
Schedule H/H1 dispense (Pharmacy Act 1948 §42) and `handOver` checks it in the database. The aide's
role (`pharmacy_assistant`) claims and picks and can complete an OTC-only dispense; it cannot verify
(that places the `medication` order, which needs `orders.place`) and cannot bill.

---

## 1. Preconditions (owner / administrator)

**The fastest instrument is the readiness census, and it already runs on every deploy:**

```bash
pnpm --filter @hmis/core standup:check pharmacy
```

It declares six pharmacy rows. Five are checkable; the sixth says itself that it is not.

| # | act | proof |
|---|---|---|
| 1 | Plan 14 deployed; `deploy.sh` ran `seed-materials.js` | `select count(*) from stock_batches` answers |
| 2 | `seed-pharmacy.js` ran (the `PHARM-OPD` store, the `pharmacy_dispense` definition) | census rows **`pharmacy_store_present`** and **`pharmacy_definition_active`** green |
| 3 | `seed-roles.js` ran: roles `pharmacy` and `pharmacy_assistant` exist | the census line in the deploy log |
| 4 | Assign `pharmacy` to the registered pharmacist(s) at `/admin/users`; `pharmacy_assistant` to the aide(s) | census row **`pharmacy_role_held`** green; the person can open `/pharmacy/desk` (`/pharmacy/counter` forwards there since parity P1) |
| 5 | **`materials_head` held by a human** — §2 rows 2 and 4 are theirs, not the pharmacist's | that person can open `/materials/items` |
| 6 | **`storekeeper` held by a human** — §2 row 5 is theirs | that person can open `/materials/grn` |
| 7 | **An ACTIVATED tariff version resolves today.** `previewDispenseBill` and `billDispense` both load a pricing context and throw `version_not_active` without one — and `seed-tariff` deliberately creates none | `select id, status, effective_from from tariff_versions where status = 'activated'` returns a row covering today |
| 8 | **The pharmacist can open a cashier drawer** (`billing.session.own`); billing refuses a tender with no open session | they can open a session at `/billing` |
| 9 | A CA has signed the GST rows | `select ca_signed from gst_settings where id = 'main'` → `true` |
| 10 | Every pharmacist who will verify or hand over Schedule H/H1 has a current state council registration on file (pharmacy P2) | census row **`pharmacist_council_number`**. The pharmacist in charge files each colleague's registration at `/pharmacy/pharmacists`; nobody files their own. **Without one, the counter's verify and every scheduled hand-over refuse with `pharmacist_not_registered`**, and the label prints the number. A login that holds `pharmacy` but is not a pharmacist (on this deployment `admin`) stays unregistered, and so cannot verify. That is the Act, not a fault. **Renewals (P15):** census row **`pharmacist_registration_not_lapsing`** is red while any registration ends within 60 days, and the register screen marks who ("renew within N days"). File the renewed certificate before the date, because the day after it, verify refuses that pharmacist. |
| 11 | **`antimicrobial_steward` held by a human** (pharmacy stage D5) — the infectious-disease physician; else the clinical microbiologist; else the AMSP lead the medical superintendent names. Held IN ADDITION to their clinical role. `seed-pharmacy.js` (every deploy) registers the `pharmacy_restricted_antimicrobial` approval type and NOTHING ELSE of D5. **After** the steward is appointed, run the go-live act once by hand: `compose run --rm api node dist/scripts/classify-aware.js` (`aware:classify`) classifies the catalogue by WHO AWaRe 2023 (Reserve and the carbapenems start restricted; a pharmacist edits either at `/formulary/admin`). It refuses while nobody holds the role. Until it runs, nothing is restricted and the gate is dormant | census row **`antimicrobial_steward_appointed`** green. **Without one, every restricted antimicrobial line refuses with `antimicrobial_steward_not_appointed`**, and the office's Law side shows it red. A steward may not approve their own prescription |

> **§1.9 WAS BLOCKED ON THE INCLUSIVE-VERSUS-EXCLUSIVE QUESTION. RESOLVED 2026-09-16 (pharmacy P1,
> `docs/superpowers/plans/2026-09-16-phase-pharmacy-p1-gst-inclusive-mrp.md`).**
> - The counter now prices every line **inclusive of GST**. The patient pays the printed MRP (or the
>   NPPA ceiling plus its GST, where that is lower), and the taxable value and CGST/SGST are carved
>   out of that amount.
> - Setting a real rate on a `pharmacy*` row no longer charges above the MRP; it only makes the
>   invoice report the tax that is inside the price.
> - **What remains for the CA is the rates themselves**: which slab each medicine is in, and the
>   `ca_signed` flag.
> - The treatment is the statute's (Legal Metrology: an MRP includes all taxes; DPCO: a ceiling is
>   notified before GST), taken under the owner's 2026-09-16 instruction to follow the Indian
>   standard.

## 2. Master data — and it is FOUR people, not one

The previous version of this table was headed "(chief pharmacist)". **Three of its five rows return
403 to that role.** Each row now names the role key that can actually perform it.

| # | act | who | where | proof |
|---|---|---|---|---|
| 1 | Every medicine the counter sells is a formulary medicine with its `schedule_flag` set (`OTC`/`H`/`H1`; `X` is refused at the counter in 16c) | `pharmacy` | `/formulary` | none unclassified among sale items |
| 2 | Each such medicine has a drug ITEM (class `drug`, base unit = the unit dispensed, a strip/pack UoM, HSN) | **`materials_head`** | `/materials/items` | the item lists its medicine |
| 3 | Register each item for sale — this creates its tariff service `RX-<code>` in the slab's category | `pharmacy` | `/pharmacy/items` | census row **`pharmacy_item_present`**; it moves to "Registered" |
| 4 | Where an NPPA ceiling applies, record it on the item (`ceiling_paise` per pack) | **`materials_head`** | materials price regulation | the bill preview shows the ceiling winning where MRP exceeds it |
| 5a | **Capture** the GRN | **`storekeeper`** | `/materials/grn` | the challan is captured |
| 5b | **QC** the lines (`grn.qc`) | **`storekeeper`** | `/materials/grn` | lines accepted, or rejected with a reason |
| 5c | **Post** it into `PHARM-OPD` with batch, expiry and the printed MRP per pack | **`storekeeper`** | `/materials/grn` | census row **`pharmacy_batch_in_stock`**; the counter shows "N available" |

> **2.5 CHECK THE PER-TABLET PRICE BEFORE YOU POST, BECAUSE NOTHING ELSE WILL.** The counter bills
> per BASE unit — per tablet — and the GRN takes the MRP per PACK. QC compares one with the other, and
> **its only upper bound is a government ceiling that most items do not have** (`qc.ts` rule 7 fires
> only where `ceiling_paise` is on file, and nothing seeds one). Rule 6 catches an MRP *below* cost;
> there is no symmetric rule above it.
>
> **The error that costs a patient real money is entering the STRIP price against the TABLET unit.**
> ₹120 a strip of ten is ₹12.00 a tablet. Type `120` with the MRP unit set to `tablet` and every
> patient is billed **ten times** the right price — it passes QC, it posts, and the first person who
> notices is at the counter with a bill.
>
> So before posting, do the division yourself and say it out loud:
>
> ```
>   MRP per pack ÷ units per pack = the price ONE tablet will be billed at
>   ₹120.00 ÷ 10 = ₹12.00        <- is that what the strip's printed MRP implies?
> ```
>
> **An MRP that does not divide is NOT an error any more (owner's loose-MRP ruling, 2026-09-22).**
> ₹35.50 on a strip of 15 is 236.67 paise a tablet. Enter the MRP exactly as printed, per strip; QC
> compares it with cost exactly (no rounding), and the counter bills **a full strip at exactly ₹35.50
> and a loose tablet at ₹2.36** (the share rounded DOWN — never above MRP). 20 tablets = ₹35.50 +
> 5 × ₹2.36 = ₹47.30; the bill shows it as `20 × ₹2.36` plus a `1 × ₹0.10` line for the strip. Do
> NOT hand-divide or round the MRP yourself. QC's `mrp_unconvertible` now means only that the MRP's
> unit is missing or is not one of the item's units — fix the unit.

**2.2 THE GST SLAB (P16).** Since 22 September 2025, medicines (HSN 3003/3004) are **5%**, and the 36
drugs listed in Notification 9/2025-Central Tax (Rate), Lists 3 and 4, are **nil**. A combination is
nil only if every ingredient is on the list. Supplements sold as wellness products (HSN 2106) are
18% and are classified in the item master, not by this rule.

`/pharmacy/items` shows every drug item against that rule. It lists slabs that are blank, slabs
that differ, and sale items still billing at the rate they had when they were registered. **Apply**
fills the blanks and brings the sale items back to their slab; ticking the box also replaces the
slabs that differ. The same from a shell, dry run first:

```bash
node dist/scripts/set-drug-gst-slabs.js --as <a pharmacist login>            # prints the plan
node dist/scripts/set-drug-gst-slabs.js --as <a pharmacist login> --apply    # writes it
```

Census row **`pharmacy_gst_slab_set`** is red until every active drug item has a slab and every
sale item follows it. The bill carves the GST out of the MRP, so a slab never changes what the
patient pays; it changes what the invoice reports as tax. **Show the CA the list before go-live.**
A blank slab still bills as exempt.

> **"N available" is not a raw stock count.** It is what the pick will actually honour: recalled
> batches and batches whose printed expiry has PASSED are excluded, and reserved and frozen
> quantities are subtracted. So the counter's figure is legitimately SMALLER than
> `select sum(qty_on_hand)`, and the difference is expired or recalled stock still physically on the
> shelf. If the two disagree by a lot at go-live, look for expired batches to quarantine — not for a
> bug. `/pharmacy/reorder` lists them by batch under **"Expired, still on the shelf"**. Its
> near-expiry table lists the batches that will expire before the counter sells them (P8). **The census row `pharmacy_batch_in_stock` currently uses the RAW balance**, so it can read
> green on a box where the counter still refuses every line.

## 3. The seat drill (pharmacist + aide, 20 minutes, one real prescription)

1. A doctor issues an e-Rx with an OTC line, an H1 line, one brand you do not stock, **and one
   SOS / PRN line**.
2. Scan the slip's QR at `/pharmacy/desk` → the Rx appears QUEUED with the patient's allergies.
   Try the token (`T-n`) and the UHID: the same row.
3. **Take this Rx** (aide may). Quantities prefill from dose × frequency × days; edit one.
   **The SOS line's quantity starts BLANK and that is correct** — `prefillQtyBase` returns null for
   `sos`, `prn`, "as needed", "when required", for any non-integer duration and for any frequency
   outside its known list. The counter does not guess; the pharmacist types it. Left blank, the line
   is refused with `qty_required`.
4. Decline the unstocked line with a reason. Pick a generic equivalent for the OTC line and tick
   consent. **Verify & place order** (pharmacist): the `P` number appears; an allergy recorded after
   the Rx was issued blocks here — that is correct, send the patient back to the doctor.
5. **Pick from shelf** (aide may): FEFO's earliest batch **that is still IN DATE**. Try a quantity
   larger than that batch — the counter asks for a partial with a reason or a named batch.
   **Then prove the expiry guard, because it is the one that matters most and it is invisible from
   the screen:** GRN an EXPIRED batch of a stocked item and pick that item again. The expired batch
   must NOT be offered and must not be counted in "N available". Name it explicitly and the counter
   refuses with `batch_expired`, saying which date it died on.
6. The bill preview: MRP per unit, ceiling where lower, GST by slab. **Take payment & bill**
   (pharmacist; needs the open cashier session from §1.8).
7. **Hand over**: the aide is refused on the H1 line; the pharmacist must confirm the person by
   today's token or the phone's last four. **The Hand over button stays disabled until that box has
   a value** — the field states its requirement rather than refusing after the click. Then the ledger
   is debited, the H1 register row exists (`select * from pharmacy_reg_h1`), and the label prints
   (read §3.9 before promising anyone a roll).
8. Read back: `stock_balances` for the batch went down by exactly the dispensed quantity; the invoice
   lists the lines; `orders` carries a `medication` order with items `completed`.

> **3.9 THE BILL AND LABELS PRINT FROM THE DESK, ON THE 80 mm ROLL (parity P1, 2026-09-24).** The
> old `/pharmacy/counter` printed an A5 sheet by `window.print()`; it is retired and forwards to the
> desk. After a hand-over the desk sends the bill and one label per medicine to the logical
> destination **`pharmacy_thermal`** through the server's print relay (`kernel/printing`,
> 72 mm printable, continuous). Map that destination to the pharmacy's CUPS queue in the relay's
> config (`tools/print-relay/README.md`). Until a relay has claimed any job in the last 24 hours (or a
> `pharmacy_thermal` job in the last 7 days) the desk prints the SAME documents from the browser and
> says so once. `⋯ → Reprint` on the done screen sends a second copy.
>
> **Rack and strip labels (gap A6, 2026-09-29)** go to a separate destination, **`pharmacy_label`**:
> the barcode sticker printer, 50 × 25 mm. Map it in the relay config beside `pharmacy_thermal`. A
> strip label's QR scans at the desk's pick as that item and that batch.

> **A PICKED DISPENSE THAT IS ABANDONED FOR 30 MINUTES IS CANCELLED BY THE SERVER, AND THE STOCK
> GOES BACK ON THE SHELF.** `PICK_RESERVATION_MINUTES = 30`, swept every 60 seconds by the worker job
> `sweepExpiredPharmacyPicks`. This is deliberate — an abandoned pick used to hold `qty_reserved` for
> ever — but at go-live it WILL look like a dispense vanishing on its own. Tell the counter staff
> before day one: if the patient leaves to fetch money and comes back after half an hour, re-scan the
> same prescription and a fresh dispense is queued. Nothing is lost.
>
> **A BILLED dispense is never swept.** Once money has moved the medicine belongs to the patient and
> the stock stays held for them.

> **3.10 A BATCH CAN EXPIRE BETWEEN THE BILL AND THE COLLECTION, AND THE COUNTER NOW REFUSES IT.**
> Because a billed dispense is never swept, a patient who pays at 21:00 on a batch's last valid day
> and collects the next morning meets `batch_expired_before_collection`. The stock stays on the
> shelf and the dispense stays `billed`, **and the bill is already PAID.**
> - Quarantine the strip.
> - Then, since pharmacy P5, **cancel the dispense with a refund** from the billed dispense's red
>   panel: reason, and "genuine".
> - That one act frees the reserved stock, credits the invoice in full, and files the refund request.
> - The patient takes the credit-note number to billing, where an approver approves the refund and
>   the cashier pays the voucher.
> - If the patient still wants the medicine, scan the prescription again. That starts a fresh
>   dispense, which picks from a batch still in date.
> - Only a registered pharmacist (P2) holding `billing.credit_note.issue` and
>   `billing.refund.request` can do it.

> **3.11 A SEALED PACK COMES BACK (pharmacy P6, doc 16 O-7).**
> - Open the handed-over dispense.
> - Enter the quantity per line in base units: whole strips only.
> - Tick "sealed and intact" only after you have inspected the pack yourself.
> - Give the reason and press **Accept return**.
> - The pack goes back into `PHARM-OPD` on its own batch, and the invoice is credited for exactly
>   that quantity; tax and any discount are pro-rated.
> - The refund request goes to billing's approver, and the patient takes the credit-note number to
>   the billing desk.
> - Refused:
>   - after 7 days;
>   - a cut strip;
>   - a cold-chain, frozen or narcotic item;
>   - a batch with under 30 days to expiry, or recalled. Quarantine that one instead.
>   - more than was dispensed, net of earlier returns.

## 4. What refuses, and why — all 153 codes

`errors.ts` declares 153, and `modules/pharmacy/runbook-parity.test.ts` fails if this heading or the
table falls behind it. The table used to name 13, and the drill above provokes several of the
missing ones. Every code's patient-facing sentence is in `apps/web/src/locales/en.json` under
`pharmacyErrors.*`; that file and `errors.ts` are pinned against each other in BOTH directions by
`apps/web/src/lib/error-strings.test.ts`.

| refusal | meaning | act |
|---|---|---|
| `permission_denied` | the login lacks the permission the route names | check the ROLE, not only the permission (§0.2) |
| `unknown_item` · `not_found` · `unknown_dispense` · `unknown_line` · `unknown_prescription` | the id does not resolve | re-scan; the row may have been superseded |
| `not_a_drug` | the item's class is not `drug` | register the right item |
| `sale_item_exists` · `unknown_sale_item` · `sale_item_inactive` | already registered, not registered, or deactivated | §2.3 |
| `price_unknown` | the batch has no MRP (in one of the item's units) and no ceiling | record the GRN's MRP per pack, or fix its unit |
| `gst_slab_unknown` | `gst_rate_bps` is not nil / 5 / 12 / 18 % | correct the item (§2.2) |
| `prescription_superseded` | the doctor re-issued the Rx | take the new one |
| `dispense_not_in_state` · `line_not_open` | the act does not match the row's state | re-read the queue |
| `schedule_x_not_dispensed_here` | a Schedule X line with no current Form 20F licence on file (P6: with one, the line is a controlled line — §16); always at the walk-in and paper counters | §16 — the pharmacist in charge records the Form 20F; until then, back to the doctor |
| `unresolved_medicine` | the line names no medicine the formulary knows | back to the doctor |
| `substitution_not_allowed` | the prescriber marked `noSubstitution` | dispense as written, or call the doctor |
| `consent_required` | a generic substitution without the patient's consent ticked | ask, then tick |
| `substitution_needs_prescriber` | a brand swap on a Schedule H/H1 line the prescriber has not agreed to (0093; quick desk does not stand it down); on an outside doctor's paper nobody can agree | ⋯ → ask the doctor to agree, or give the brand written; an outside paper: the brand written, or the doctor changes the prescription |
| `no_balance_owed` | "rest tomorrow" asked of a ticket that owes nothing now: nothing was picked short, its balance is already open, or 30 days have passed since the first hand-over | open the existing balance ticket, or dispense from a new prescription |
| `unknown_upi_qr` · `upi_qr_void` · `upi_qr_lapsed` | "Received" on a UPI QR that is not on file; on one voided because the bill changed (a line, the discount, the credit, the cash part) or the mode was changed; on one that waited 15 minutes with no confirmation (spec #1073) | show a new QR for the bill as it is now, or change the mode; a voided or lapsed QR is listed on the shift — check the UPI app for money that came anyway |
| `allergy_block` · `interaction_block` | the re-check hit something the prescriber did not override | back to the doctor |
| `authorisation_not_needed` | the doctor was asked to authorise a refusal the check does not raise on that line | ask about the refusal the line actually shows |
| `authorisation_not_pending` · `unknown_authorisation` | the request was already decided, or does not exist | read the decision on the ticket |
| `invalid_short_book_entry` · `unknown_short_book_entry` · `short_book_resolved` | a short-book note with no real drug name or a zero quantity; a row that is gone; a row already ordered, received or dismissed | name the drug; re-read `/pharmacy/reorder` |
| `level_suggestion_closed` | a suggested level (#1067) already accepted or rejected, or one the next week's run replaced | re-read the suggested levels on the reorder list |
| `nothing_to_print` | the desk asked for the bill and labels before the ticket was billed | take the money first; the paper follows the hand-over |
| `gst_statement_unreadable` | the office's GSTR-2B reconciliation (parity P5) was given a file that is neither the portal's JSON nor a CSV with the supplier GSTIN, invoice number, date and taxable value | §14 — download the JSON from the GST portal, or save the Excel's B2B sheet as CSV |
| `tally_ledgers_unconfirmed` · `invalid_tally_ledgers` | the Tally export (parity P5) before the accountant confirmed the ledger names; a ledger name left empty or over 100 characters | §15 — Reports → 9 → L, type each name as TallyPrime has it, save |
| `tally_unbalanced` | a voucher in the Tally export would not balance, so nothing was exported | a defect, not a data-entry mistake — tell IT with the voucher number the message names |
| `ndps_not_dispensed_here` | a narcotic (NDPS) line with no current RMI recognition (Form 3G) on file; always at the walk-in and paper counters | §16 — record the Form 3G at Office → Controlled → L |
| `invalid_controlled_licence` · `controlled_store_missing` | a licence with a field or date missing (or recognition beyond three years); the cabinet `PHARM-NDPS` not seeded | §16 — enter it as printed; run `seed:pharmacy` |
| `controlled_item_not_in_cabinet` | a controlled medicine whose stock item is not stored as `narcotic` | §16 — run `classify:ndps --apply` and move its stock into the cabinet under two keys |
| `custody_not_permitted` · `witness_not_permitted` · `custody_same_person` | the holder lacks `pharmacy.ndps.custody`; the witness lacks `pharmacy.ndps.witness`; one person as both keys | §16 — a key-holder and a DIFFERENT witness |
| `witness_not_confirmed` · `witness_throttled` | the witness's username and PIN do not match; too many wrong PINs | the witness types their own; wait out the lock (the shared-terminal PIN counter) |
| `controlled_prescription_incomplete` · `controlled_qty_exceeds_prescribed` | the prescription lacks the prescriber's registration number or the patient's address; more than dose × frequency × days | fix the doctor's record / the patient's address; ask the prescriber to state the quantity |
| `retained_prescription_required` · `endorsement_required` · `collected_by_required` | no photo of the prescription on file; Schedule X not endorsed (r.65(11)(c)); who collected it not recorded | §16.3 — the hand-over's controlled step |
| `end_prescriber_not_trained` · `invalid_end_prescriber` · `unknown_end_prescriber` | the prescriber of a narcotic drug is not on the r.2(ib) list; the entry is out of shape or already there; no such entry | §16 — the pharmacist in charge records the doctor's training |
| `controlled_act_invalid` | an act at the cabinet that is not the cabinet's, or an NDPS destruction without the Controller's nominee, or a narcotic return without the Controller's approval | §16.4 |
| `item_merged` | the item was merged into another (a duplicate record retired by the office): it is not registered for sale again, switched back on or given a shelf | use the item it was merged into — §17 |
| `item_pending_approval` | a new drug item (the new-drug sheet, the price-list import, the invoice grid) still waits for approval: it may be received and shelved, but not sold, dispensed, added to a ticket or ordered | ask the pharmacy in-charge or the materials head to approve it: Office → Items, "New items" |
| `item_approval_own_request` · `item_approval_incomplete` · `item_has_stock` · `item_not_pending` | the person who added the item tried to decide it; approval asked before the GST slab, HSN, pack, MRP and schedule are set; a new item with stock received rejected or retired (approve it, or merge it); a decision on an item that no longer waits | another approver decides it; set what the row says is missing; use the merge sheet for stock; reload the queue |
| `messages_stopped` · `invalid_message_setting` | refill reminders asked for a patient who stopped all messages; the pharmacy's reminder phone is not 10–12 digits | ask the patient to resume messages first (§18.3); type the phone with its STD code |
| `opening_stock_unreadable` · `opening_stock_refused` | the opening-stock sheet is not the template (a column missing or misspelt, empty, over 2,000 rows); or a row was refused, so nothing was captured | download the template at `/materials/grn` → Opening stock; press Check, fix the rows it names, and capture again |
| `invoice_refused` · `invoice_already_captured` | a supplier invoice typed in the stock-entry grid (Supplier invoice mode) is missing its supplier, invoice number or date, or a store, or a row was refused; or this supplier's invoice number is already a GRN | fill the header and fix the rows the grid names; for a repeat, open the GRN it names (cancel it first if it was typed wrong) |
| `paper_rx_controlled` | a paper prescription at the desk names a Schedule X or narcotic/psychotropic medicine | back to the doctor for the e-prescription. (A patient with no visit that day no longer refuses: the desk opens a no-fee pharmacy visit itself; an outside doctor's paper is entered with the doctor's name, and for H/H1 the registration number and address — 2026-09-30, owner) |
| `invalid_shelf_location` | a rack label longer than 24 characters — the line cannot print it | shorten it ("R-12", "rack 3 · shelf 2") |
| `duplicate_block` · `drug_disease_block` | the medicine chosen for a line nobody could place repeats a moiety already prescribed; or a coded diagnosis forbids a line and no prescriber ruled on it (a reading, or a diagnosis coded after issue) | choose another, decline the line, or back to the doctor |
| `qty_required` | a line's quantity is blank — SOS/PRN and unknown frequencies do not prefill | type the quantity (§3.3) |
| `store_missing` | `seed-pharmacy` did not run | §1.2 |
| `scheduled_needs_pharmacist` | the aide tried to complete an H/H1 dispense | call the pharmacist |
| `identity_confirmation_required` · `identity_mismatch` | a scheduled hand-over without, or with a wrong, token / phone last-4, or "collected by" an attendant with no name or relation | ask the person; with no token and no phone, choose "collected by" and name who collects (spec #1046) |
| `pharmacist_not_registered` | verify, or a Schedule H/H1 hand-over, by a login with no current state council registration on file (P2) | the pharmacist in charge files it at `/pharmacy/pharmacists`; until then a registered pharmacist does the act |
| `self_registration` · `not_a_pharmacist_role` · `invalid_registration` · `registration_expired` · `registration_in_use` · `registration_ended` | filing or ending a registration: one's own, for someone without the `pharmacy` role, a blank or malformed field, a lapsed certificate, a number already on file for someone else, or a row already ended | a colleague files it; assign the role first; file the renewed certificate; end the wrong row first |
| `nothing_to_dispense` | every line is declined | cancel the dispense instead |
| `batch_not_saleable` | the named batch cannot be sold | pick again |
| `short_stock` | the earliest IN-DATE batch cannot cover the line; the message gives both numbers | partial with a reason, or name a batch that covers it |
| `batch_expired` | a batch was NAMED and its printed expiry has passed | quarantine it; pick again without naming a batch |
| **`batch_expired_before_collection`** | in date at the pick, expired before the patient collected | §3.10 — quarantine; cancel with a refund at the counter (P5), then scan the Rx again if the patient still wants it |
| `reason_required` | a paid dispense cancelled with no reason the refund approver can read | type the reason |
| `return_window_closed` · `return_not_sealed` · `return_cut_strip` · `return_not_accepted` · `return_short_expiry` · `return_exceeds_dispensed` | a sales return outside O-7: more than 7 days after the hand-over (or the walk-in sale), not attested sealed, loose tablets with no tray named, or the damage tray for the patient's own reason (owner 2026-10-03: loose tablets sealed in their pockets go to the loose tray for any reason; unfit ones to the damage tray for our mistake only), a cold-chain/frozen/narcotic item, a batch too near expiry or recalled, or more than was dispensed or sold | §3.11 (counter), §9 (walk-in) — refuse the return; quarantine a short-dated or recalled batch |
| `fefo_override_unavailable` | a named batch is the wrong item, is recalled, or cannot cover the quantity | check the carton, or let FEFO choose |
| `slip_not_confirmed` | the prescription was typed from the doctor's paper slip and nobody has checked it against the slip | check the lines against the slip (the photo on the visit, or the patient's paper), confirm, then bill |
| `credit_not_available` | the bill asked to use more pharmacy credit than the patient holds, or a return was to be kept as credit on a bill with no paid money free (unpaid, or a refund already claimed it) | use the credit the bill rail shows, or take the return as a refund request instead |
| `standing_discount_refused` | a standing discount on a sale item was set above 25% (the in-charge's limit), below zero, or with a fraction of a basis point | set it between 0% and 25%; a larger discount is the owner's and is asked on the bill |
| `invalid_day` · `invalid_range` | the counter's day (P7) or the H1 register's period (P9) is not a real date, runs backwards, or covers more than 31 days | choose the date or the month again |
| `scan_unknown` · `scan_wrong_item` · `scan_batch_unknown` · `scan_batch_mismatch` | a pack scanned at the pick (P13): a code no item carries, another medicine's pack, a batch the counter does not hold, or a printed expiry that disagrees with the books | register the barcode at `/materials/items`, or pick without scanning; put the wrong pack back; check the GRN |
| `invoice_not_settled` | the money moved BACK after billing — a reversed allocation or a credit note | send the patient to the billing desk; the drug does not leave unpaid |
| `retail_licence_missing` · `retail_licence_lapsed` · `invalid_retail_licence` | the walk-in counter (P19) has no Form 20/21 licence recorded, or none covering today; or the licence form was incomplete or its dates run backwards | §9 — the pharmacist in charge records the (renewed) licence |
| `retail_store_missing` | `seed-pharmacy` did not create `PHARM-RETAIL` | §1.2 |
| `prescription_required` · `invalid_prescription` | a walk-in Schedule H/H1 line with no outside prescription captured; or the prescriber's name, registration number or address is blank, or the date is after today | §9 — capture the prescription, or remove the line |
| `registration_not_permitted` · `duplicate_suspected` | registering a walk-in customer without `patients.register`; or someone already registered closely matches | find the customer by mobile or UHID; pick the match, or confirm they are someone new |
| `unknown_retail_sale` | the walk-in sale id, or the bill number typed to take a pack back, does not resolve | re-open it from the day's list, or read the number off the bill again (a counter dispense's bill is returned at the counter, §3.11) |
| `document_store_unavailable` | the prescription photo could not be written: the document store (`DOCUMENT_STORE_PATH`) is not writable. Nothing was sold | IT: in production the image owns `/var/lib/hmis/documents` and the `hmis_prod_documents` volume is mounted there; check the mount (the API logs a `DOCUMENT_STORE_PATH is not writable` warning at boot), then sell again |
| `sheet_invalid` · `sheet_already_entered` | a paper dispense (P20) scanned from something that is not a downtime kit's receipt sheet, or a sheet already entered | §10 — scan the QR on the receipt sheet; open the entry already made |
| `invalid_dispense_time` · `not_in_downtime` · `backfill_window_closed` | the time on the sheet is in the future, before the kit was printed, outside a declared outage, or more than 7 days ago | §10 — check the time written on the sheet; an older sheet is an incident for the pharmacist in charge |
| `batch_required` · `unknown_pharmacist` | a paper line without its batch, or a person named as handing it over who is not pharmacy staff | copy the batch from the sheet; name the pharmacist who was on duty |
| `invalid_adr` · `unknown_adr` · `adr_closed` | an ADR report is incomplete (no suspected medicine, a future date, a dispense of another patient), not on file, or already closed | fix the form; a closed report takes no further act — report again if it recurs |
| `invalid_incident` · `unknown_incident` · `incident_closed` | a medication incident whose kind contradicts its NCC MERP category (A–B near miss, C–I error), a dispense line of another patient, a review without its root cause and action, a close before review; one not on file; one already closed | fix the form; review before closing; a closed incident takes no further act — record a new one |
| `cold_chain_excursion_open` · `invalid_cold_chain` · `unknown_cold_unit` · `unknown_excursion` · `excursion_closed` | a batch held by a fridge's open temperature excursion (or written off after one) at the window or the walk-in counter; a fridge reading whose min, current and max are not low to high, a fridge with an empty range, a close that leaves a held batch undecided or releases one without its reason; a fridge or excursion not on file; an excursion already closed | call the pharmacy in-charge: they close the excursion from the fridge log, releasing each batch with its stability reason or writing it off; re-read the thermometer and enter it again |
| `antimicrobial_steward_approval_required` · `antimicrobial_steward_not_appointed` · `antimicrobial_self_approval` · `restricted_antimicrobial_walk_in` | a restricted antimicrobial (WHO AWaRe Reserve, a carbapenem, or one the hospital restricted at `/formulary/admin`) at verify or hand-over without the antimicrobial steward's granted approval for this dispense; nobody holds `antimicrobial_steward`; the only grant was given by the prescribing doctor; a restricted antimicrobial at the walk-in counter | ask the antimicrobial steward from the line's ⋯ menu (indication, culture sent, planned days) and wait for the decision in /approvals; appoint a steward (§1.11); ask again so another steward decides; sell it only against this hospital's prescription at the OPD counter |
| `invalid_tray` · `unknown_tray` · `unknown_tray_check` · `tray_already_restocked` | an emergency-tray check that leaves an item on the tray's list uncounted, a daily check without the seal number, an expiry that contradicts its count, a restock of a check that found the tray complete (or deficient on its seal alone, or superseded by a later check), a tray set up with no keeper; a tray or check not on file; a check already restocked | count every item on the list; a seal mismatch is answered by opening the tray for a full check; restock from the latest check; the tray's keeper receives the restock already sent |
| `invalid_label` | a rack or strip label the books cannot stand behind: a rack label for an item with no rack in that store, a strip label with no batch (or another item's batch, or a pack the item does not have), a batch with no MRP on the books, more than 500 labels in one print | set the item's rack first (Items → What the counter sells); pick the strip's batch from the list; enter the batch's MRP at GRN; split a big print |

**Six refusals the counter surfaces that are NOT pharmacy's**, and staff will meet them:
`version_not_active` (§1.7) · `no_open_session` (§1.8) · `billing_not_configured` ·
`unsettled_issue_refused` · `insufficient_stock` · `batch_frozen` (a recall — DD14 refuses the
movement itself, which is why the pharmacy layer never needed its own recall check).
| `discount_approval_required` | a sale discount above 10% (the in-charge) or above 25% / worth more than ₹25,000 (the owner) has no GRANTED approval yet — owner rulings 2026-09-30 | ask from the bill's ⋯ → Discount sheet; bill once it is granted |
| `free_bill_takes_no_money` | the pharmacy fee switch makes this bill free, so it takes no tender, discount or credit (spec #1023) |
| `discount_not_bound` | the approval does not cover THIS bill's discount: another dispense or cart, another %, another amount (the basket changed), or the cart was already sold | ask again for the bill as it stands |
| `discount_needs_customer` | a walk-in discount that needs an approval with no customer named — an approval of money binds a patient | find or register the customer, then ask |
| `correction_not_allowed` | a bill correction (spec #1070) asked to change money, a line, the tender, the patient, or a prescription the doctor signed on screen | cancel or return the bill instead (§ refunds) |
| `correction_window_closed` | the bill is more than 30 days old | cancel or return it |
| `correction_needs_incharge` | the prescriber on a bill with a Schedule H/H1 line is corrected by the pharmacy in-charge, and not by the one who sold it | call the in-charge, with the filed prescription |
| `nothing_to_correct` | the bill already reads that, or has no such detail (no outside prescription, no attendant recorded) | check the bill as printed |
| `invalid_correction` | a remark over 120 characters, a phone that is not a ten-digit mobile, a date after the sale, an empty name | correct the value |

## 5. The pilot window

Run the counter beside the existing process, not instead of it. The counter's own line
(P7, `GET /pharmacy/summary`) shows the day: handed over, waits, backlog, declines, refunds,
returns. The reorder list (P4, P8) is the stock-out and near-expiry view. Everything else below is
still a daily query.

| harvest | why it matters |
|---|---|
| `dispense.queued` vs `dispense.handed_over`, same day (the day strip's "not collected N of M", P14) | prescriptions that reached the counter and never left it |
| `dispense.line_declined` grouped by reason | what the shelf does not carry. The day strip names the top reason, and `/pharmacy/reorder` is the list |
| `dispense.cancelled` with an expiry reason | abandoned picks; if this is high, the 30-minute sweep is surprising people |
| `batch_expired_before_collection` refusals | paid-and-uncollected; each one is a credit note somebody must raise |
| `short_stock` refusals per item | the stock-out list |
| a **blind count** of `PHARM-OPD` each week (`/materials/counts`, scheduled by the materials head, counted by a storekeeper) | the ledger and the shelf agreeing, line by line, with sales during the count reconciled. A variance is booked only after the medical superintendent approves it (the head asks on the count's review; the MS decides in the approvals inbox; the head books it) |

**Close the window when the last three are empty for a week.**

## 6. Executed on UAT — **NOT YET RUN**

Nothing in this runbook has been performed anywhere. This section is where that is recorded, and it
is a GATE: the phase is not complete until every row carries a date and an initial.

| # | act | who | done (date / initials) | what you saw |
|---|---|---|---|---|
| 1 | migration count read BEFORE the deploy (§0.0) | | | count = |
| 2 | AERB licences filed for every ionising machine (§0.0) | | | |
| 3 | deploy reached 8/8 | | | |
| 4 | `standup:check pharmacy` — RED rows copied here verbatim | | | |
| 5 | `pharmacy` and `pharmacy_assistant` each held by a real human (§1.4) | | | |
| 6 | `materials_head` and `storekeeper` held (§1.5, §1.6) | | | |
| 7 | an activated tariff version resolves today (§1.7) | | | |
| 8 | pharmacist opened a cashier drawer (§1.8) | | | |
| 9 | formulary medicines classified (§2.1) | | | |
| 10 | drug items created (§2.2) | | | |
| 11 | `gst_rate_bps` set from the CA's slab list and READ BACK (§2.2) | | | |
| 12 | sale items registered (§2.3) | | | |
| 13 | NPPA ceilings recorded where they apply (§2.4) | | | |
| 14 | GRN captured / QC'd / posted (§2.5a–c) | | | |
| 14b | **per-tablet price checked by hand before posting (§2.5)** — record the figure | | | |
| 15 | drill 1–4: scan, take, decline, verify | | | |
| 16 | drill 5: FEFO pick **and the expired-batch proof** | | | |
| 17 | drill 5: the SOS line's blank quantity met and typed | | | |
| 18 | drill 6: billed at the previewed payable | | | |
| 19 | drill 7: aide refused, pharmacist confirmed identity, H1 row exists | | | |
| 20 | drill 8: ledger, invoice and order read back | | | |
| 21 | **deliberate 30-minute abandonment** — the pick self-cancelled and the stock returned | | | |
| 22 | label printed — record the PAPER SIZE it actually came out on (§3.9) | | | |

**Defects log** — anything seen here that this runbook does not predict:

| # | what happened | what was expected | raised as |
|---|---|---|---|

## 7. Rollback — taking the counter out of service

No migration is reversed and no table is dropped.

1. Remove `PharmacyModule` from `apps/core/src/app.module.ts` and `pharmacyManifest` from
   `kernel/modules/manifests.ts`, then deploy. Every `/pharmacy/*` route 404s and the nav links go
   with them.
2. **Do NOT drop `pharmacy_reg_h1`, `pharmacy_retail_sales`, `pharmacy_retail_sale_lines` or
   `pharmacy_retail_licences`.** The walk-in tables are sale records and the H1 register now holds
   walk-in rows too. **Do NOT drop `pharmacy_reg_h1`.** It is the Schedule H1 register — a statutory record under the
   Drugs and Cosmetics Rules that a Drugs Inspector may ask for years later. The same holds for
   `pharmacy_dispenses`, `pharmacy_dispense_lines` and every `stock_ledger` row the counter wrote:
   they are the medical and financial record of medicine that reached a patient.
3. Stock reserved by an in-flight pick is released by `sweepExpiredPharmacyPicks` within 30 minutes,
   or by cancelling each `picked` dispense. **A `billed` dispense is not swept** and must be settled
   by the billing desk.

## 8. Not in 16c (do not look for it)

IPD indents and ward stock; NDPS and Schedule X custody; returns of cold-chain, frozen and
narcotic items (sealed ambient packs come back since P6, §3.11, and at the walk-in counter since
P19b, §9; a billed dispense never collected is cancelled with a refund since P5, §3.10); cold chain;
antimicrobial stewardship; the doctor ping on a held line; repeat dispensing; home delivery; a Replenishment agent
that ORDERS (P4 and P8 give the reorder list, a read that proposes and moves nothing); realtime on
the counter (it polls every 10 s).

**The H1 register has a reader since P9.** `/pharmacy/registers/h1` shows a month of it, in the
order the entries were written, and prints it with the rule, the period, a line for the drug licence
number and the pharmacist's signature. It needs `pharmacy.register.read` (the `pharmacy` role, the
pharmacist in charge, the medical superintendent and the owner). Every patient it shows is logged as
a PHI access.

**Who prints the unredacted copy (P17).** A sealed patient's name and address print only for
holders of `pharmacy.register.read_sealed`:
- the pharmacist in charge (role `pharmacy_incharge`, held with `pharmacy`), who is named on the
  drug licence and produces the register to the inspector;
- the medical superintendent;
- the owner.
Every sealed row they read is logged as a sealed access. Other pharmacists see the alias, marked
"sealed record". To let the `admin` login print it, give `admin` the `owner` role at `/admin/users`.

**The patient's copy of the bill is printed at the counter since P10.** A billed or handed-over
dispense shows **Print bill**. It opens billing's own printed invoice (letterhead, lines, tax heads,
settlement, signed QR) with a batch table added (drug, batch, expiry, quantity) and "Dispensed by …
· Reg. …". The counter steps aside while the bill is on screen. `billing.invoice.read`, which
`pharmacy` already holds, is the grant it uses. For a patient who paid and could not collect (§3.10),
the same bill shows what was paid, and the credit note is billing's.

**Careful with "the Expiry Watchman":** the automation that WATCHES SHELF STOCK for approaching
expiry and raises ALERTS is not in 16c. The reorder screen READS it (P8): what will expire at the
counter before it sells, and expired stock still on the shelf. But three expiry behaviours ARE, and they are not it — FEFO
excludes already-expired batches from every pick (§3.5), `sweepExpiredPharmacyPicks` cancels
abandoned PICK RESERVATIONS after 30 minutes, and hand over refuses a batch that expired after it was
picked (§3.10). Do not read this line as "16c does nothing about expiry".

## 9. The walk-in retail counter (P19)

Doc 16 §3.1b and register row R-174. A walk-in sale is not a dispense: it has no visit and no doctor
in this hospital, so it places no order. It uses the same stock ledger, price rule, GST slab, billing,
register of pharmacists and H1 register as the counter. Phase doc
`docs/superpowers/plans/2026-09-17-phase-pharmacy-p19-retail-sales.md`.

| step | who | where | done when |
|---|---|---|---|
| 9.1 | `seed-pharmacy.js` (every deploy) creates the `PHARM-RETAIL` store, kept by `pharmacy` and `pharmacy_assistant` | deploy | census row **`pharmacy_retail_store_present`** green |
| 9.2 | **Record the retail licence**: the Form 20 and Form 21 numbers, valid from and to, and the pharmacist in charge named on it. A renewal is a new entry | **`pharmacy_incharge`**, the MS or the owner | `/pharmacy/retail-licence` | census row **`pharmacy_retail_licence`** green; the counter's banner goes away |
| 9.3 | Stock the shelf: post the goods receipt into `PHARM-RETAIL` as §2 step 5c does for `PHARM-OPD`, or send it from the main store at **Stock transfers** and have a pharmacist confirm what arrived there (the storekeeper who sent it cannot, and only pharmacy staff receive into a pharmacy store). The OPD counter's shelf is never sold from | **`storekeeper`** sends; **`pharmacy`** confirms | `/materials/grn` or `/materials/transfers` | the walk-in screen shows "N available" |
| 9.4 | Sell | **`pharmacy`** | `/pharmacy/retail` | a paid bill, printed from the sale |

**Until 9.2 is done every walk-in sale refuses** (`retail_licence_missing`), and the day after the
licence ends it refuses again (`retail_licence_lapsed`). Selling to the public without a Form 20/21
licence is an offence under the Drugs and Cosmetics Act 1940 §18(c). The OPD counter is unaffected.

**At the counter:**
- **Every bill names a registered person.** Find the customer by mobile or UHID, or register them
  there (name, sex, age, mobile). A close match is shown and never attached automatically: pick it,
  or confirm the customer is someone new. There is no anonymous sale, because the cash limit is
  counted per person per day.
- **Unscheduled and OTC medicines** sell without a prescription.
- **Schedule H and H1** sell only on a prescription the customer brings. Type the prescriber's name,
  registration number and address and the prescription's date, and photograph it; the photo is filed
  on the customer's record. Only a pharmacist with a current council registration completes such a
  sale. Stamp the paper prescription as dispensed. Every H1 line is written to the H1 register with
  the outside prescriber's name and address.
- **Schedule X** is not sold here.
- **A customer recorded allergic** to a line, or a severe interaction with their current medicines,
  refuses the sale: refer them to their prescriber. There is no override at this counter.
- Each line takes one batch, earliest in-date first. A quantity the first batch cannot cover is
  refused with what it holds: sell less, or add a second line.

**A sealed pack comes back (P19b).** At `/pharmacy/retail`, under "Take back a sealed pack", type the
bill number and find the sale. The rules are the counter's (§3.11), counted from the time of the sale:
- within **7 days**, sealed and intact (inspect it and tick the box), in whole strips;
- never a cold-chain, frozen or narcotic item, and never a batch recalled or under 30 days to expiry
  (quarantine it instead);
- never more than was sold on the line, less what already came back. The screen shows both numbers.

Say why, and whose reason it is: the customer no longer needs it, or the counter sold the wrong item.
Only a pharmacist with a current council registration accepts it. The pack goes back on the shelf it
was sold from, a credit note is raised for exactly that quantity, and the refund waits for billing's
approval; the cashier pays it by voucher. **A return does not need a current retail licence**: it
sells nothing, and a restocked pack cannot be sold again until the licence is current. The H1
register keeps its row, as at the counter; the return is recorded against the sale.

A paper dispense (§10) is returned the same way, by its bill number, into the counter it left from.

**The leakage report (P12) reads either counter** since P19b. At `/pharmacy/leakage`, choose
"Walk-in retail (PHARM-RETAIL)" to see a walk-in bill whose stock and money do not agree (it is named
by its bill number), and stock that left the walk-in shelf with no sale behind it. A paper dispense
is a sold line in its counter's report, not stock "consumed outside a dispense".

## 10. Paper dispenses after an outage (P20)

When the duty manager declares **downtime** at `/ops/mode`, the counters keep working on paper.
- **Before an outage.** Keep a downtime kit printed from `/ops/downtime-kit` at each counter, with
  **receipt** sheets for the desks `pharmacy-counter` and `pharmacy-retail`. Every sheet carries a
  serial and a signed QR.
- **During the outage.** Write each dispense on its own receipt sheet:
  - the patient's name and UHID (or name, age and mobile);
  - each medicine with its **batch** and quantity;
  - the time;
  - who handed it over;
  - the amount and how it was paid;
  - for Schedule H/H1, the prescriber's name, registration number and address, and the
    prescription's date.

  Keep the cash with the sheets.
- **After recovery**, at `/pharmacy/downtime` (**`pharmacy`**, permission `pharmacy.downtime.enter`),
  enter each sheet within **7 days**:
  1. Scan the sheet's QR. The screen says which desk it came from, or that it was already entered.
  2. Choose the counter the medicine left from, and type the time on the sheet.
  3. Name who handed it over.
  4. Find or register the customer.
  5. Add each line with the batch written on the sheet.
  6. For Schedule H/H1, add the prescription details and a photo of the sheet or prescription.
  7. Enter what was paid. Stamp the sheet "entered" and file it.

**What the entry does:**
- Stock leaves the named batch **at the time on the sheet**.
- The H1 register is written with that date and the handing-over pharmacist's registration number.
- The invoice is issued **at entry**, with a number from the day of entry. The sheet's serial is a
  reconciliation key, not an invoice number.

**What it refuses:**
- a sheet that is not a kit receipt;
- a sheet entered twice;
- a time outside the declared outage, before the kit was printed, or in the future;
- a batch that had expired by the time on the sheet;
- a Schedule H/H1 line without its prescription, or handed over by someone with no council
  registration that day;
- a walk-in counter sheet with no retail licence that day.

**What it only records:** an allergy or interaction the entry finds. The medicine has already been
taken, so the pharmacist in charge follows up with the patient.

**A queued OPD prescription that was dispensed on paper** stays in the counter's queue. Cancel it
there with the reason "dispensed on paper, sheet N", so it is not dispensed twice.

## 11. Buying — purchase orders (parity P2)

Everything here is at **`/pharmacy/office`** (permission `materials.po.raise`, held by
`materials_head` and `pharmacy`). `deploy.sh` runs `seed:materials`, which registers the two
approval types an order needs (`pharmacy_po_approval_registered`).

- **Assign an approver.** `materials_head` approves every order up to ₹50,000, GST included. The
  owner approves anything above. Both limits are defaults the owner may change
  (`materials/config.ts`). Nobody approves an order they drafted or submitted.
  `pharmacy_po_approver_held` stays RED until an active person holds `materials_head`.
- **Set levels.** On `/pharmacy/reorder`, give each regularly bought drug a min, reorder and max,
  in tablets or other base units. At or below the reorder level the list suggests
  `max − (on hand + on order)`.
- **Let the agent draft.** Say "order karo" at the desk (F2), or press **Make the drafts** in the
  office. The agent writes one draft order per supplier, from:
  - the reorder list;
  - the open short book.

  Each item is priced at its last goods-receipt rate and addressed to its last supplier. An item
  nobody has supplied is left for you to give a vendor. Check quantities and rates, then press
  **Submit**.
- **Approve, then send.** The approver presses **A** on the order, or decides it in `/approvals`.
  Rejecting it needs a reason and returns it to draft. Print the approved order (the page saves as
  PDF), send it to the supplier, and press **Send**.
- **Receive against it.** At `/materials/grn`, choose the vendor and then its order. The lines
  fill in with what is still owed. The gate refuses:
  - the person who approved the order;
  - more than 2% over the ordered quantity (free goods go on their own line);
  - an item the order does not carry.

  Less than ordered leaves the order part received, and the rest stays open.

## 12. Paying suppliers — bills, payables and the payment run (parity P3)

Everything here is at **`/pharmacy/office`, the Pay side** (the Buy | Pay switch at the top). Bills
need `materials.bills.manage` (`materials_head`, `pharmacy`); runs need `materials.payments.prepare`
and `materials.payments.record` (`materials_head`, `pharmacy_incharge`). `deploy.sh` runs
`seed:materials`, which registers `materials_payment_run_approval`
(`pharmacy_payment_run_approval_registered`).

- **Assign the people.** The owner authorises every payment run (`pharmacy_payment_authoriser_held`
  is RED until an active person holds `owner`). Somebody other than the owner records the run paid
  (`pharmacy_payment_recorder_held` is RED until an active person holds `materials_head` or
  `pharmacy_incharge`). Nobody authorises a run they prepared, and whoever authorised a run cannot
  record it paid.
- **Enter the bill.** Each posted goods receipt without a bill shows under *Bills to enter or match*.
  Open it: the agent has filled in what the gate accepted at the order's rate and GST. Type the
  vendor's bill number and date, change any line the vendor billed differently, and press ⏎.
- **The match.** A line's value may differ from received × order rate by 1% or ₹10, whichever is
  larger (a default the owner may change). Beyond that, or with a different GST rate, more billed
  than received, or a received item left off, the bill is *held for match*. The materials head
  opens it, sees why line by line, and accepts the difference with a reason — never on a bill they
  entered. A matched bill is booked with **A**.
- **Due dates.** An MSME vendor (`msme_class` set on the vendor) is due within 45 days of the goods'
  acceptance, sooner if their terms say so (MSMED Act s.15). Other vendors are due their payment
  terms after the bill date (30 days when none are recorded).
- **The payment run.** Press **D** (Make the draft), or say "payment run bana do" at the desk (F2).
  The agent lists every bill due within the week, overdue first, MSME vendors first. A vendor whose
  bank details changed in the last 7 days is left out until the cooling-off ends. Tick **Full** or
  type a part payment per bill, then **Submit for the owner**. The owner authorises it in
  `/approvals`.
- **Record it paid.** After paying through the bank, open the run and, per vendor, choose the mode,
  type the UTR or cheque number, and press **Mark paid**. Cash to one vendor in one day stops at
  ₹10,000 (Income-tax Act s.40A(3)); anything more goes by bank.
- **Payables.** Press **P** for ageing (0–30 / 31–60 / 61–90 / 90+ days) and the Supplier Summary;
  a supplier opens its ledger. Both export CSV.

## 13. Returns — expiry to the supplier, the credit, destruction and recalls (parity P4)

Everything here is at **`/pharmacy/office`, the Returns side** (Buy | Pay | Returns). Returns need
`materials.returns.manage` (`materials_head`, `pharmacy`) and the head's `materials.returns.approve`;
the vendor's credit note needs `materials.bills.manage`; write-offs need `materials.writeoffs.manage`
(`materials_head`, `pharmacy_incharge`); recalls need `materials.recall.manage` (`materials_head`,
`pharmacy_incharge`). `deploy.sh` runs `seed:materials`, which registers `materials_stock_adjustment`,
the write-off's approval (`pharmacy_writeoff_approval_registered`).

- **Assign the people.** The materials head approves every return (`pharmacy_return_approver_held` is
  RED until an active person holds `materials_head`); nobody approves a return they drafted, and
  whoever approved it does not dispatch it. The medical superintendent approves every destruction
  write-off (`pharmacy_writeoff_approver_held` is RED until an active person holds
  `medical_superintendent`).
- **The expiry report.** Press **E**. Presets: expired, next 30 / 60 / 90 days, or a custom range.
  *Item-wise* lists each store's batch with its quantity in packs and tablets, MRP, cost value, the
  supplier (the hospital's OPENING STOCK and TRIAL STOCK show as such), the last day it may go back,
  and the return or write-off already raised. *Supplier-wise* groups the same rows by supplier with
  what can still go back. Both export CSV.
- **The return window** (a default the owner may change): a vendor takes an expired batch back up to
  90 days after its expiry (`vendors.expiry_return_days` sets a vendor's own), and a batch within 90
  days of expiry any time. A recalled batch goes back whatever its date.
- **The agent's drafts.** Press **D** (or say "expiry return bana do" at the desk, F2). The agent
  lists one return per vendor at the GRN's cost and the purchase's GST, and apart from it what can
  only be destroyed. Untick a vendor to leave it out; **Make the drafts** writes DRAFTS only.
- **Approve, dispatch.** The head opens a draft and presses **A**. Somebody else presses **D**
  (*Dispatch and issue the debit note*) when the goods leave: the stock goes out of the store and our
  debit note (`MDN…`) is issued with the vendor's GSTIN and the CGST + SGST or IGST reversal. **P**
  prints it to go with the goods.
- **The vendor's credit note.** When it arrives, open the return, type the vendor's credit note
  number, date and amount, and record it. Less than our debit note needs the reason, and the materials
  head. The credit is set off on the next payment run (the run grid's Credit column; Payable = Total −
  Credit) and appears in the supplier's ledger. A return the vendor will never credit is closed by the
  head with the reason (⋯).
- **Destruction (BMW Rules 2016).** Press **W**: the agent's "cannot go back" list for a store. Tick
  and count what goes, and send it to the medical superintendent, who approves it in `/approvals`. When
  the common treatment facility collects it, open the write-off, type the agency, its manifest or
  challan number and the date, and press *Hand over and write off*. Print the manifest for the file.
- **Recall.** Press **R**, find the item, pick the batch, say which alert (CDSCO / manufacturer / our
  own) and why: the batch freezes in every store. Its sheet shows where it still sits and who it was
  dispensed to (names and phone numbers for the callback; reading the list is logged). *Return it to
  the supplier* drafts its return in one tap; a batch nobody can take back is destroyed with a
  write-off. Close the recall when no store holds any of it.

## 14. Knowing — the office's reports (parity P5)

Everything here is at **`/pharmacy/office`, the Reports side** (Buy | Pay | Returns | Reports), or
straight at **`/pharmacy/office/reports`** — the door for the owner and the billing office, who buy
nothing. Reading needs `pharmacy.reports.read` (`owner`, `materials_head`, `pharmacy_incharge`,
`billing_manager`); cost, profit and margin need `pharmacy.reports.margin` as well (`owner`,
`materials_head`, `pharmacy_incharge` — never the counter, never the billing office). Every report
only reads: nothing is changed from here, and no migration or seed is needed.

- **Moving around.** The list opens on a number per report: **1** sales register, **2** purchase
  register, **3** margin (only with the margin grant; the numbers after it shift up without it),
  then stock valuation, non-moving stock, HSN summary, GSTR-2B and activity. In a report, **T W M Y**
  set the range to today, this week (Monday on), this month, this financial year; *Custom* takes two
  dates (at most 366 days). **E** exports the table as you see it to CSV (Excel opens it), totals
  row included; **P** prints it on A4 (save as PDF from the dialog). **Esc** goes back to the list.
- **Sales register.** Every pharmacy bill (OPD dispense, walk-in, paper dispense) by its bill's day,
  and every credit note against one by the day it was issued — so its totals are the day book's and
  GSTR-1's for the same days. Group by bill, item, doctor, patient, pharmacist or how it was paid; a
  bill opens (▸) to its batches. Patients show by name and UHID (a sealed patient by alias); no phone.
- **Purchase register.** Supplier bills once booked as payable (accepted, part paid, paid — not
  drafts or held bills), our debit notes and the vendors' credit notes, each its own row, with input
  CGST / SGST / IGST, paid and due. The total line is purchases net of returns.
- **Margin.** Revenue (the taxable value; GST is not income) less each unit's GRN cost, by item,
  category (the dosage form) or doctor, net of refunds.
- **Stock valuation.** Any past day, from the stock ledger: each batch at its GRN cost (per-batch
  costing, which is FIFO) and at MRP, by batch, item or store. Consignment and loaner stock is the
  vendor's and is counted apart. Today's quantities are exactly `stock_balances`.
- **Non-moving stock.** Stock whose item has not left its store (a sale, a dispense or an issue) in
  30 / 60 / 90 / 180 days, with the agent's suggestion per batch — *return to supplier* (expired
  within the window, near expiry, or recalled: open Returns and press D), *write off* (expired and
  cannot go back: W), or *watch* (in date: transfer it, ask the supplier; a person decides).
- **HSN summary.** GSTR-1 table 12 for the pharmacy: HSN × rate × unit (tablets as TBS), quantity,
  taxable value and tax, net of credit notes, from the tax stored on each bill.
- **GSTR-2B.** Download the month's GSTR-2B JSON from the GST portal (or save the Excel's B2B sheet as
  CSV) and choose it. It is read here and never stored. Each supplier invoice lands in one bucket:
  *matched* (GSTIN, invoice number, date and every amount within ₹1), *amount or date differs*, *in
  2B, not in our books* (enter the bill, or ask the supplier), *in our books, not in 2B* (the supplier
  has not filed: the input credit is at risk). Credit and debit notes in the 2B are listed apart.
- **Activity.** The period's events on bills, credit notes, supplier bills, payment runs, returns,
  vendor credits and write-offs; type any document number (INV…, CN…, P…, MSB…, MPR…, MRT…, MDN…,
  MCN…, MWO…) to open its timeline. An edited supplier bill shows each field before and after; other
  steps show what moved (status, total, lines) from the step before.

## 15. The Tally export — TallyPrime XML (parity P5, owner ruling 2026-09-25)

Our app is the payables book of record; TallyPrime keeps the hospital's accounts. **Reports → 9 Tally
export** (at `/pharmacy/office/reports`) hands the accountant every pharmacy voucher of a period as a
TallyPrime import file. It needs `pharmacy.tally.export` (`owner`, `billing_manager`). Migration
`0131` adds its two tables; nothing else is seeded.

- **Confirm the ledger names once (L).** Type each ledger exactly as the TallyPrime company names it:
  the defaults are *Pharmacy Sales*, *Output CGST*, *Output SGST*, *Purchase — Medicines*, *Input
  CGST*, *Input SGST*, *Input IGST*, *Cash*, *Bank*, *Round Off*, *Purchase Return Shortfall* and
  *Pharmacy Counter Sales* (the one B2C party, below); the Tally company (empty = the one open in
  Tally). **Save and confirm.** Until then the export refuses
  (`tally_ledgers_unconfirmed`) and census row **`pharmacy_tally_ledgers_confirmed`** is RED.
- **Export (X).** Pick the range (M = this month). The screen shows how many of each voucher the file
  will carry, the total debited, the first vouchers as Tally will read them, and any earlier export of
  an overlapping range (who, when, checksum) — a re-export is seen before it is made. **X** records the
  export and offers two files.
- **Import in TallyPrime:** *Gateway of Tally → Import → Masters* with the **ledgers (masters) XML**
  first (choose *Combine* for ledgers that already exist), then *Import → Transactions* with the
  **vouchers XML**. Every voucher carries a stable `REMOTEID` (`hmis:<kind>:<our id>`), so importing the
  same file twice alters the vouchers rather than duplicating them.
- **Every export is recorded** (`pharmacy_tally_exports`: range, who, when, the count of each voucher,
  the SHA-256 of the vouchers file, the ledger names used, and both files). *Exports made* downloads
  any earlier file again, byte for byte.

**The party — no patient reaches the books.** A counter bill with no buyer GSTIN (B2C) posts to ONE
party ledger, *Pharmacy Counter Sales* (Sundry Debtors) — its Sales voucher, its Receipt, its Credit
Note and its refund Payment — so Tally holds no debtor per patient, and neither file carries a
patient's name, UHID or phone: `REFERENCE` and `NARRATION` carry only our invoice, receipt, credit-note
and dispense numbers, and `REMOTEID` our internal id. The counter ledger nets to nothing once the
day's bills are paid, and to the refunds still owed when a credit note has not yet been paid out. A
bill that carries the buyer's GSTIN (B2B) posts to the buyer's own ledger, *legal name (GSTIN)*, which
the masters file creates under Sundry Debtors with its GSTIN. The masters file creates the mapped
ledgers, the vendors and the B2B buyers — never a patient.

**What each voucher is.** Every one is on our own stable number and date, and balances (the amounts sum
to zero — a debit is `ISDEEMEDPOSITIVE Yes` with a negative `AMOUNT`); a voucher that would not balance
stops the whole file (`tally_unbalanced`, a defect to report, never a data-entry fix).

| Voucher | Our document | Debit | Credit |
|---|---|---|---|
| Sales | pharmacy bill `INV/…`, its service day | Pharmacy Counter Sales (B2C) or the buyer (B2B), the net payable | Pharmacy Sales (taxable), Output CGST, Output SGST, Round Off (the rupee rounding) |
| Receipt | the counter's receipt `RCP/…` for pharmacy bills | Cash (cash), Bank (UPI, card) | Pharmacy Counter Sales, or the B2B buyer, for what it settled |
| Credit Note | credit note `CN/…` against a pharmacy bill, its issue day | Sales returns (taxable), Output CGST, SGST | the bill's party |
| Payment | refund voucher `RFV/…` paid on a pharmacy credit note | the bill's party | Cash or Bank |
| Purchase | supplier bill booked as payable `MSB…` (bill date; the vendor's number as REFERENCE) | Purchase — Medicines (taxable), Input CGST + SGST or IGST, Round Off | the vendor |
| Debit Note | our debit note `MDN…` on a return | the vendor | Purchase returns (taxable), the input tax |
| Journal | a vendor credit short of our debit note `MCN…`, or a return closed without credit `MRT…` | Purchase Return Shortfall | the vendor |
| Payment | supplier payment `MPV…` (paid-on date) | the vendor | Cash (mode cash) or Bank (NEFT, RTGS, UPI, cheque) |

A vendor credit EQUAL to our debit note writes no voucher: the debit note already reduced the vendor
in Tally, and the payment run's credit offset is inside the payment the vendor is paid. So the
vendor's ledger in Tally equals what the office's payables owe (the test asserts it on a real day).

**A Sales voucher, as written** (`INV/26-27/000001`, 3 tablets of Azee 500 at ₹15 each, paid in cash):

```xml
<TALLYMESSAGE xmlns:UDF="TallyUDF">
 <VOUCHER REMOTEID="hmis:sale:01K5ZQ8X4MJ2A7" VCHTYPE="Sales" ACTION="Create" OBJVIEW="Accounting Voucher View">
  <DATE>20260925</DATE>
  <EFFECTIVEDATE>20260925</EFFECTIVEDATE>
  <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
  <VOUCHERNUMBER>INV/26-27/000001</VOUCHERNUMBER>
  <REFERENCE>P2609250001</REFERENCE>
  <PARTYLEDGERNAME>Pharmacy Counter Sales</PARTYLEDGERNAME>
  <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>
  <NARRATION>Pharmacy bill INV/26-27/000001 (dispense P2609250001)</NARRATION>
 <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>Pharmacy Counter Sales</LEDGERNAME>
  <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
  <ISPARTYLEDGER>Yes</ISPARTYLEDGER>
  <AMOUNT>-45.00</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
 <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>Pharmacy Sales</LEDGERNAME>
  <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
  <ISPARTYLEDGER>No</ISPARTYLEDGER>
  <AMOUNT>42.86</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
 <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>Output CGST</LEDGERNAME>
  <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
  <ISPARTYLEDGER>No</ISPARTYLEDGER>
  <AMOUNT>1.07</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
 <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>Output SGST</LEDGERNAME>
  <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
  <ISPARTYLEDGER>No</ISPARTYLEDGER>
  <AMOUNT>1.07</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
 </VOUCHER>
</TALLYMESSAGE>
```

## 16. Narcotic, psychotropic and Schedule X drugs — the cabinet under two keys (P6, owner ruling 2026-09-26)

The law, with sources, is in `docs/superpowers/plans/2026-09-26-pharmacy-p6-ndps-schedule-x-law.md`.
Migration `0135` adds the register (append-only by trigger), the licences, the trained doctors, and the
witness column on the ledger. `seed:pharmacy` creates the cabinet `PHARM-NDPS` (census
**`pharmacy_controlled_store_present`**).

**16.1 Before the first narcotic or Schedule X drug moves** (each a census row, RED until done):

1. **The licences** — at `/pharmacy/office` → **Controlled** → **L** (`pharmacy.licences.manage`: the
   pharmacist in charge, the owner, the MS). *RMI recognition*: the Form 3G number, the State Drugs
   Controller, the designated doctor, valid from / until (at most three years; the office warns 60 days
   ahead, the rule's renewal window) — **`pharmacy_ndps_rmi_licence`**. *Schedule X*: the Form 20F number,
   the licensing authority, the pharmacist named, and the date the **retention fee** falls due —
   **`pharmacy_schedule_x_licence`**. Without the first, every narcotic line is refused
   (`ndps_not_dispensed_here`); without the second, every Schedule X line (`schedule_x_not_dispensed_here`).
2. **The trained doctors** (NDPS Rules r.2(ib)) — same sheet: pick the doctor, type the course and year —
   **`pharmacy_end_prescriber_recorded`**. A narcotic line from anyone else is refused at the hand-over.
3. **Two people** — a key-holder (`pharmacy.ndps.custody`: `pharmacy`, `pharmacy_incharge`) and a
   DIFFERENT witness (`pharmacy.ndps.witness`: those two, the MS, the materials head), each with a **PIN**
   set at `/admin/users` — **`pharmacy_custodian_pair_held`**.
4. **Classify** — `pnpm --filter @hmis/core classify:ndps --as <in-charge>` (a dry run) lists the moieties the
   cited list classifies, every moiety that LOOKS controlled but is not on the list (a pharmacist rules on
   each — nothing is guessed), the drug items it will store as `narcotic`, and the controlled stock still
   outside the cabinet. Then `--apply`. Codeine and morphine products are all treated as controlled
   until a product exemption exists (the stricter reading).
5. **Move existing stock in** — issue it from the open shelf to `PHARM-NDPS` (a transfer), then receive it
   at **Controlled → waiting** under two keys. The ledger now refuses a narcotic-cabinet item entering any
   open store (`controlled_outside_custody`) and anything else entering the cabinet (`not_a_controlled_item`).

**16.2 Receiving** — a GRN for a controlled drug is captured into `PHARM-NDPS` as usual and gate-QC'd;
**posting** it is the cabinet's act: Controlled → waiting → the GRN → the witness's username and PIN. The
materials route refuses it (`custody_required`). The register copies the supplier, its drug licences, the
invoice and date.

**16.3 At the desk** — a controlled line shows its chip (NDPS narcotic / psychotropic / Schedule X), is
picked from the cabinet, and at hand-over the counter agent's card lists what the law asks: the licence,
the prescriber's registration number, the patient's address, the quantity against dose × frequency ×
days (and, for a narcotic drug, the trained doctor). Then the pharmacist: photographs the prescription
(the pharmacy's copy — Schedule X's duplicate), ticks the endorsement for Schedule X (the pharmacy's name,
address and date written on it), writes who took it with the relation and the ID shown, and the witness
types their username and PIN. One register row per line, both keys on it.

**16.4 The day's balance check, destruction, returns** — **C** counts every batch with a witness. A
difference files a `materials_stock_adjustment` request to the MS at once; once granted it is booked from
Controlled → waiting, under two keys. **Destruction** goes through Returns → W (the MS approves), then is
posted from Controlled → waiting with the **officer nominated by the Controller of Drugs** (name,
designation, order — r.52V(1)) for an NDPS drug. A narcotic drug returned to a supplier needs the
Controller's prior approval reference (r.52V(3)).

**16.5 The registers** — **R** prints **Form 3H** (NDPS, per drug per day: opening, received from /
against, dispensed with each patient's UHID × quantity, closing, signature) or the **Schedule X register**
(r.65(21)) for up to a month; **B** shows the balance per drug per batch (opening + received − issued −
destroyed ± adjusted = closing) beside the stock ledger's — a ✗ is a movement the register never saw, an
incident for IT. The register cannot be edited or deleted (the database refuses). Over a calendar year
the balance gives Form 3-I's figures (due 31 March); the Form 3J estimate (30 November) is the owner's.

## 17. Merging a duplicate item (P6, hygiene)

The same medicine registered twice, a typo'd brand, a second row from an opening-stock import — the
office's **Items** side (`/pharmacy/office?view=items`, `materials.items.merge`: the materials head) lists
the pairs the agent thinks are one thing twice (the same formulary medicine; or near-identical names over
the same composition, strength, form and route — never two strengths or two sizes). Migration `0137` adds
`items.merged_into_item_id` and `item_merges`.

1. **Open a pair** — the merge sheet shows the item that stays (A) and the duplicate (B) side by side,
   the stock that will move batch by batch, the open orders, levels, barcodes, packs, shelf label, short-book
   row and sale registration that move, and the history that stays (ledger rows, batches, receipts, bills,
   dispense lines, registers). **S** swaps which one stays. Every reason it cannot go ahead is listed:
   another medicine or composition, another base unit, a pack of the same name that holds a different
   number, one controlled and one not; or open work that names B — a held reservation, a dispense not
   handed over, a transfer in transit, an unposted receipt, a return or write-off in flight, an open count,
   a recall, consignment stock, controlled stock (moving cabinet stock between two records is not built —
   issue, return or destroy it first).
2. **Submit** with the reason — the approval goes to the **medical superintendent**
   (`materials_stock_adjustment`, the route a count's variance takes); never the head who raised it.
3. **Merge now** once granted — one transaction, every rule asked again. B's stock moves by an `adjust`
   pair per batch per store (`ref_type item_merge`) into A's batch of the same number, expiry, MRP and cost;
   B is retired for ever (`item_merged` refuses a new order, receipt, level, edit, sale registration or
   shelf). Every report reads B's history under A.

**A merge is not undone.** A wrong one is corrected by hand: register the item again and move the stock
back with a count adjustment — ask IT first.

## 18. Patient messages — the bill by SMS and the opt-in refill reminder (P6, 2026-09-26)

**What exists.** Two messages through the notify kernel's one outbox (quiet hours, the channel ladder, the
deceased stop, the patient's STOP all live there), **neither naming a drug**:

| message | when | who gets it | says (English) |
|---|---|---|---|
| `pharmacy_bill_ready` | after a hand-over at the desk, or a walk-in sale — once per invoice | any patient with a phone who has not stopped messages; not a zero bill, not a paper dispense | *"<hospital> pharmacy: bill <no> for Rs <amount> is paid (<date>). Keep this message; the counter gives a printed copy on request."* |
| `pharmacy_refill_due` | a daily job at 10:00 IST, 3 days before a chronic line (≥ 20 days' supply, from dose × frequency) runs out — once per dispense | **only patients who opted in**, and never for a Schedule X or NDPS line | *"<hospital>: your medicines from <date> may be running low. Please visit the hospital pharmacy or call <phone>. To stop these reminders, tell the pharmacy."* |

Both are held between 21:00 and 08:00 IST. Neither raises a "call the patient" task when it cannot be
delivered. Every log line carries the phone's last four digits only.

**18.1 The provider — procurement, the owner's.** Until it exists, `NOTIFY_PROVIDER=console` and every
message is a masked log line: the office's Messages side says **"console only — not sending"**, and the
census row **`pharmacy_messaging_provider_live`** is RED. To switch on:

1. **SMS** — contract a DLT-registered Indian gateway. Register the hospital as a Principal Entity and a
   six-character sender header on the DLT portal. Then set, for the API **and** the worker:
   `NOTIFY_PROVIDER=live`, `SMS_GATEWAY_URL`, `SMS_GATEWAY_API_KEY`, `SMS_DLT_ENTITY_ID`, `SMS_DLT_SENDER_ID`.
   The adapter posts JSON (`to`, `sender`, `entity_id`, `template_id`, `body`, `unicode`); if the contracted
   gateway names those fields differently, `kernel/notify/providers.ts` `dltSmsAdapter` is the one function
   to map.
2. **WhatsApp** (optional) — a WhatsApp Business Cloud API number: `WHATSAPP_PHONE_NUMBER_ID`,
   `WHATSAPP_ACCESS_TOKEN` (`WHATSAPP_API_VERSION` defaults to `v21.0`).
3. A channel with only some of its keys is **refused at boot** — set all of them or none.

**18.2 The templates — the office's Messages side** (`/pharmacy/office?view=messages`, the pharmacist in
charge or the owner). It shows each message's exact text in English and Hindi with `{#var#}` in each
variable's place — register those texts on the DLT portal (as *service* templates: the bill is
service-implicit, the reminder **service-explicit**, which needs the patient's consent) and, for WhatsApp,
submit them to Meta. Then record here each **DLT content-template id** and each **approved WhatsApp template
name**, and the **pharmacy's phone** the reminder names. Census row **`pharmacy_dlt_template_ids_recorded`**
turns green when both DLT ids are in. A live SMS gateway **refuses** a message whose template has no DLT id
(the operator's DLT scrubbing would drop it silently anyway); without the pharmacy's phone the daily job
holds every reminder.

**18.3 Consent — at the desk, one tap, after asking.** With a patient in hand the desk's left rail shows
**"SMS reminders: off · turn on"** and the language (हिंदी / English). The bill needs no consent (it is the
receipt of what they just paid); **the reminder needs the patient's yes**, recorded with who asked, when and
at which desk. **Stop messages** stops everything, reminders included, for every department. After a stop,
reminders cannot be turned on until the patient resumes messages (two separate things they say), and
resuming does not bring reminders back. Replies to an SMS are not read by anything yet — a patient who
wants to stop tells the counter, which is what the reminder itself says.

**18.4 Checking it.** The hand-over's "what closed" shows the bill message quietly: queued, held for the
morning, sent by SMS, **logged only (no provider yet)**, or not sent and why (no phone, messages stopped).
The Messages side counts the last 30 days: sent, logged only, queued, failed, suppressed, expired — and how
many patients have reminders on and how many stopped.
