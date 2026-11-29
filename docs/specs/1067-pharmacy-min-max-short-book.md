---
issue: 1067
status: approved
approved: 2026-11-29
---
# SPEC — Suggested min/max each week with preview, and short-book closing rules (#1067)

Status: APPROVED 2026-11-29 by the owner ("Yes, build all eight"; money answers in ruling 0103).

## What

Levels (`item_stock_levels`: min ≤ reorder < max per item and store) are typed one at a time through
`materials/purchase-orders.ts` `setStockLevel`; most items have none, so `replenishment.ts` `reorderAdvice` falls back
to a fixed 7 days of cover from 30 days of use. A short-book entry (`short-book.ts`) stays open until a person taps
ordered, received or dismissed, and "ordered" closes it before the goods arrive. Source: P1 items 6 and 8 of the study.

## Decisions

- **Weekly run** Monday 06:00 IST and "Run now", per item at PHARM-OPD and PHARM-RETAIL (not PHARM-NDPS, whose buying
  follows the licence quota). The page shows last run, next run and items checked. (DECIDED)
- **Daily use** = 90 days of sales and issues at that store ÷ the days the item was in stock, so a stock-out does not
  lower it. Fewer than 5 sales in 90 days: "Too few sales, set by hand". Lead time = `items.lead_time_days`, else the
  median PO-to-GRN days of the last 3 POs, else `PURCHASE_DEFAULT_LEAD_DAYS` (3). (DECIDED)
- **Levels (RULED 0103, Q4).** decision 0101's rule: min = use × safety days (Vital 15, Essential 7,
  Desirable 3); reorder = use × (lead + safety); max = reorder + use × cover days (A 7, B 15, C 30); a drug with no
  class is Essential and B. Rounded up to the counter pack (strip); max never above what sells before the nearest
  batch's expiry less 30 days.
- **Preview.** Each row: current and suggested min, reorder, max; daily use, lead time, class; ₹ impact = change in
  stock held at the midpoint of min and max × latest cost per base unit; a total at the top. Accept (one, or all
  ticked) writes through `setStockLevel` (event `stock_level.set`). Reject needs a reason, keeps the level and hides the
  row for 4 weeks unless use moves more than 25%. Nothing is applied without a person. Right: who sets levels today.
- **Short-book closing (DECIDED).** A PO sent with the item for that store marks the entry "On order / ऑर्डर हुआ" with
  the PO linked; it stays open. A posted GRN at that store closes it as received when it covers the wanted quantity;
  a part receipt lowers what is wanted. A cancelled PO returns it to open. A supplier return of that item within 7
  days of the receipt (wrong or damaged goods) opens a new entry linked to the closed one; a closed row is never
  edited. Closing by hand stays. Builds on #1064's asked counts (PR #1095).
- Migration: yes (suggestions table; short-book PO link and source `reopen`).

## Done means

- **D1** Under the recommended rule, an item selling 20 tablets a day, lead 3 days, Essential and B, at strips of 10,
  is suggested min 140, reorder 200, max 500.
- **D2** An item with fewer than 5 sales in 90 days gets "Too few sales" and no suggestion.
- **D3** Accept writes the level with a `stock_level.set` event; Reject needs a reason and hides the row next week.
- **D4** Each row's ₹ impact and the total equal the midpoint change × cost per base unit.
- **D5** A run with nothing accepted changes no level.
- **D6** Sending a PO with the item marks its open entry on order; posting a GRN of the full quantity closes it as
  received; half the quantity leaves it open for the other half.
- **D7** Cancelling the PO returns the entry to open; a supplier return within 7 days opens a new linked entry.

## Out of scope

Drafting POs on a schedule; vendor ranking; seasonality; the purchase pack on the PO; IPD and ward stores.
