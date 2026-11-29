---
issue: 1069
status: built
approved: 2026-11-29
---
# SPEC — Catalogue hygiene: new-item approval and data-quality counts on the items screen (#1069)

Status: APPROVED 2026-11-29 by the owner ("Yes, build all eight"; money answers in ruling 0103).

## What

A new brand goes straight on sale: `stock-drug.ts` `createStockDrug` (the "+ New drug" sheet in the stock grid) makes
the item, its MRP and its sale registration in one transaction, and `price-list-import.ts` `importPriceList` adds many
at once; nobody else looks. Missing data shows only in the stand-up check (`scripts/standup-check.ts`
`pharmacy_gst_slab_set`) or by its effect: an item with no GST slab sells as exempt (`price.ts` `gstCategoryFor(null)`),
an unclassified narcotic slips into PHARM-OPD (`materials/controlled.ts` `planCustody`). The office's items view
(`apps/web/src/screens/pharmacy-office/items.tsx`) only merges duplicates. Source: P1 item 8 of the study.

## Decisions (DECIDED by the agent)

- **Pending.** A drug item made by the new-drug sheet, the price-list import or the invoice grid starts pending. It may
  be captured on a GRN and shelved (the goods are here), but it is not sold, dispensed, added to a ticket or put on a
  PO until approved: refusal `item_pending_approval`. Items that exist before the build stay approved.
- **Approver.** The pharmacy in-charge or the materials head, never the person who asked. Approve; Use existing item (a
  duplicate: retired when it has no stock, else the existing merge sheet); or Reject with a reason (only with no
  stock). The approver may first correct name, formulary medicine, pack, MRP, GST slab, HSN and schedule; approval
  needs the GST slab, HSN, counter pack, MRP and schedule set. Several green items may be approved together.
- **Queue** "New items / नए आइटम" at the top of the items view: oldest first, with who asked, the source, age, and
  "stock waiting: 30 tablets" once received. Pending over 24 h joins the office's needs list.
- **Data-quality counts**, over items on sale or with stock, per store: no GST slab; no HSN; no counter pack; schedule
  not set on the formulary medicine; NDPS class and storage class disagree; no MRP in force; no shelf location at this
  store; no min/max at this store; near-duplicate pairs (the merge finder). Each is a chip with its count; a tap opens
  the filtered list with the fix in the row. A zero chip is grey. Hindi and English labels; usable at 390 px.
- Migration: yes (`items` gains a pending flag, who asked and who approved, with times).

## Done means

- **D1** A drug made through the new-drug sheet is pending; selling it at the walk-in counter or adding it to a ticket
  answers `item_pending_approval`.
- **D2** A pending item can be captured on a supplier GRN, and the queue shows its stock waiting.
- **D3** The person who asked cannot approve it; the in-charge can, and it then sells.
- **D4** Approval is refused while the GST slab or the HSN is blank.
- **D5** Use existing item on a pending item with no stock retires it; Reject is refused once it has stock.
- **D6** With 3 sale items lacking a GST slab the chip reads 3 and its list holds exactly those 3; setting one slab
  makes it 2.
- **D7** An ambient-stored item whose formulary medicine carries an NDPS class is counted under "NDPS class and storage
  disagree".

## Out of scope

Supplier invoice CSV or e-invoice import with an unmapped queue (study P1 item 12); search prefixes; non-drug items.

## Built (2026-11-29)

Where the build is more precise than the text above:

- **Migration** `0251_catalogue_hygiene` (renumbered at merge): `items.approval_state` (`approved` | `pending` | `rejected`,
  default `approved`, so every existing row and every item made any other way stays approved), `approval_source`
  (`new_drug_sheet` | `price_list` | `invoice_grid`), `approval_asked_by/_at`, `approval_decided_by/_at`, `approval_note`;
  CHECKs `items_approval_*_ck` (a pending row names who asked; a rejected row is never active).
- **Pending** is written by `materials/items.ts` `registerItem` (`pendingApproval`), asked by `pharmacy/stock-drug.ts`
  `createStockDrug` (the sheet; `source: "invoice_grid"` when the grid is in invoice mode) and `price-list-import.ts`.
- **Gates** (`item_pending_approval`): `pharmacy/item-approval.ts` `refusePendingItem` in `retail.ts` `planLines` (walk-in
  sale, its preview, the downtime paper sheet), `verify.ts` (the settled line item), `add-line.ts`; materials
  `refusePendingItems` in `purchase-orders.ts` `resolveLines` (every order door). `auto-match.ts` never fills a line with a
  pending brand; `shelf.ts` ranks an approved twin first; `purchase-drafts.ts` keeps pending items off the agent's drafts;
  `doctor-stock.ts` shows none of their stock. Pick and bill follow verify, and an item never returns to pending.
- **Approver**: new right `pharmacy.items.approve` (`pharmacy_incharge`, `materials_head`). The asker is refused
  (`item_approval_own_request`) on approve, correct, reject and use-existing even when they hold the right. Approval is all
  or nothing over the ticked items; `item_approval_incomplete` names what is missing (GST slab, HSN, counter pack — only
  for a tablet or capsule base, a bottle is its own pack — MRP in force, schedule). A schedule correction also needs
  `formulary.manage`, as the new-drug sheet asks. "Stock" for Reject / Use existing is on hand in any store plus what an
  open GRN (draft, at QC, accepted, not posted) holds; with stock, Use existing answers `item_has_stock` with the pair
  for the merge sheet. Event `item.approval_decided`.
- **Routes** (`/pharmacy/office`): `GET new-items`, `POST new-items/approve`, `POST new-items/:id/correct`,
  `POST new-items/:id/reject`, `POST new-items/:id/use-existing`, `GET item-quality?storeId=`.
- **Needs list**: one STOCK row `new_items_waiting` (tier 3) once the oldest has waited 24 h, for holders of the right.
- **Data checks** (`pharmacy/catalogue-quality.ts`): items counted at a store are live drug items with stock there and, at
  `PHARM-OPD` / `PHARM-RETAIL`, every active sale item. `ndps_storage_mismatch` also flags the cabinet's storage class on a
  drug that is neither NDPS nor Schedule X. Near-duplicates (materials' merge finder) show only to a holder of
  `materials.items.merge`. Fixes in the row use each field's existing route and grant; pack and MRP link to the item master.
- **Screen**: `apps/web/src/screens/pharmacy-office/new-items.tsx` and `catalogue-quality.tsx`, on top of the items page
  (`?view=items&page=duplicates`, now also shown to `pharmacy.items.approve`).

