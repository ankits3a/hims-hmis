---
issue: 1067
status: built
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

## Built (2026-11-29)

Where the build is more precise than the text above:

- **Files.** `apps/core/src/modules/pharmacy/levels.ts` (the run, the preview, Accept and Reject),
  `short-book-close.ts` (the closing consumer), the cover rule moved to `packages/contracts/src/cover-rule.ts` and
  re-exported by `stores/planner-math.ts` (one copy for both modules, no import between them). Web:
  `apps/web/src/screens/pharmacy-reorder.tsx` (the "Suggested levels" section and the short book's marks).
- **Routes** (all `materials.po.raise`): `GET /pharmacy/reorder/levels`, `POST /pharmacy/reorder/levels/run`,
  `POST /pharmacy/reorder/levels/accept` `{ids}`, `POST /pharmacy/reorder/levels/:id/reject` `{reason}`. Refusal
  `level_suggestion_closed` for a row already decided or replaced by a newer run.
- **Migration** `0252_min_max_short_book` (stacked on #1064's 0251; renumbered at merge): `pharmacy_level_runs`,
  `pharmacy_level_suggestions` (every input of each figure kept on the row), and on `pharmacy_short_book`
  `purchase_order_id`, `on_order_at`, `received_base`, `reopened_from`, source `reopen`.
- **The weekly run.** Worker job `runLevelSuggestions`, daily at 06:00 IST; it runs when no weekly run exists since
  the latest Monday 06:00 IST, so a missed Monday is caught up the next morning. Only active sale items are checked.
- **Use and sales.** Sales are the ledger's `consume` rows at that store (counter sales and patient issues); a sale is
  one document (`ref_type` + `ref_id`). A day is in stock when it opened with stock or any of its rows left stock.
  Window: the 90 whole IST days before today.
- **Lead time** from history: the median of the item's last 3 POs, each from sent (else approved, else drafted) to the
  first posted receipt against it, at least 1 day.
- **Rounding.** Each figure up to the counter pack (`counterPackOf`); max kept at least one pack above the reorder
  level. When the expiry cap leaves no room above the reorder level, no suggestion: "Expiry too near, set by hand".
- **₹ impact.** An item with no level today counts as holding 0 at a midpoint. The cost is the last paid receipt per
  base unit, else the newest batch's landed cost; with neither, the row shows no ₹ and adds nothing to the total.
- **Preview.** Shows the latest run's open suggestions that differ from the level now; "Set by hand" lists too-few-
  sales and expiry-near items that sold at least once or carry a level. A hidden (recently rejected) row is still
  written, status `hidden`. A rejection older than 28 days no longer hides.
- **Short book.** Closing is the worker consumer `pharmacy.short_book` on `purchase_order.sent`,
  `purchase_order.cancelled`, `grn.received` (posted) and `supplier_return.dispatched`. What is wanted = the larger of
  the noted quantity and the asked quantity; with neither, the first receipt closes the row. Any posted GRN at that
  store counts. A return reopens for any reason but `expired` / `near_expiry` (materials has no "wrong goods" reason;
  wrong goods go back as `damaged`); when an entry for the item is already open, that one stands.

