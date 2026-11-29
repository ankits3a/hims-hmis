---
issue: 1066
status: built
approved: 2026-11-29
---
# SPEC — Rolling daily cycle count: a few items per person per day, blind (#1066)

Status: APPROVED 2026-11-29 by the owner ("Yes, build all eight"; money answers in ruling 0103).

## What

Stock is counted only as a whole store (`materials/counts.ts` `scheduleCount`): every batch frozen at once, one count
per store at a time (`stock_counts_one_counting_uq`), by a random person who keeps nothing in that store, so pharmacy
staff never count their own shelves. A wrong batch picked or a strip miscounted at receipt is found weeks later, if at
all. Source: P1 item 5 of the pharmacy software study of 2026-11-14.

## Decisions (DECIDED by the agent)

- **Who, how many.** Each person with role `pharmacy` or `pharmacy_assistant` who signs in on an IST day gets 10 items
  (setting 0–30; 0 is off) at the store where they posted most movements in 7 days (PHARM-OPD or PHARM-RETAIL).
  PHARM-NDPS is left out: its witnessed daily check (`materials/controlled-check.ts`) already counts every batch.
- **Which items, first that applies:** an item with a confirmed variance in the last 90 days (again within 7 days);
  Schedule H/H1 items and the top 20% by 90-day sales value, due every 30 days; every other item with stock, due
  every 90 days; oldest count first. Nobody gets the same item two days running.
- **Blind.** The sheet shows item, shelf location and each batch with expiry, never the book quantity. Counted in base
  units with a strip helper (strips × pack + loose); the loose tray counts with its parent. Stock held for a picked
  ticket is outside the count and outside the expected figure.
- **Never blocks the counter.** A line on the desk, "Count 3 of 10 / गिनती 10 में 3". Not done by day end rolls over
  once, then shows as missed.
- **Mismatch** (any difference; expected as `counts.ts`: frozen when the item is opened, plus the ledger's movements
  until submit). A different person recounts it blind the same day. Recount agrees with the book: closed, the first
  count is a miscount. Recount confirms: the existing `requestCountAdjustment` to the MS (`materials_stock_adjustment`),
  naming both counters; above 10% or ₹2,000 (the 14c recount bounds) a 14c random non-custodian recounts first.
  Nothing posts without the MS, as today; an approved adjustment reaches #1065's Exceptions page as any other.
- **Built on `stock_counts`** as kind `cycle`: item-scoped lines, the system as scheduler, the custodian allowed as
  counter for this kind only; the one-counting index then covers `blind` and `controlled_check` only. Migration: yes.
- **Tracker** in the pharmacy office: per store this month, items with stock, counted at least once (%), mismatches,
  confirmed variance in ₹ (net and absolute); per person assigned, counted, missed, miscounts. The pharmacy in-charge
  sees the team (0042) and the owner sees all; everyone else sees their own row. Hindi and English labels.

## Done means

- **D1** A pharmacist signing in gets 10 items at their store, Schedule H/H1 and fast movers first, none in PHARM-NDPS.
- **D2** The count sheet's response carries no book quantity for any batch.
- **D3** A count equal to expected, with a sale posted during the count, closes as a match.
- **D4** A short count creates a same-day blind recount for a different person; a recount that agrees with the book
  closes it as a miscount and files no adjustment request.
- **D5** A recount that confirms the shortage files one `materials_stock_adjustment` request; the stock balance is
  unchanged until the MS approves.
- **D6** A whole-store blind count can be scheduled while cycle counts are open at the same store.
- **D7** Items not counted by day end roll over once, then show as missed; no sale or hand-over is refused for them.
- **D8** The tracker shows % of items counted this month and variance by person; an assistant sees only their own row.

## Out of scope

Adjusting stock without the MS; a count due before sign-in; the NDPS cabinet; annual audit; IPD and ward stores.

## Built (2026-11-29)

Where the build is more precise than the text above:

- **Files.** The count is materials': `apps/core/src/modules/materials/cycle-counts.ts` (`openCycleCount`,
  `settleCycleCount`, `missCycleCounts`) and `materials/count-pool.ts` (`eligibleCounters`, `storeKeepers`);
  `materials/counts.ts` `submitCount` hands a `cycle` count to `settleCycleCount`, `scheduleCount` ignores open cycle
  counts and `listCounts` leaves them out. Who counts what, and the tracker, are the pharmacy's:
  `apps/core/src/modules/pharmacy/cycle-count.ts` (`cycleCountToday`, `cycleCountSheet`, `submitCycleCount`,
  `cycleCountTracker`, `setCycleCountItems`).
- **Routes.** `GET /pharmacy/cycle-counts/today`, `GET /pharmacy/cycle-counts/:id/sheet`,
  `POST /pharmacy/cycle-counts/:id/submit`, `GET /pharmacy/cycle-counts/tracker?month=YYYY-MM` (desk read grant, or
  the reports grant), `PUT /pharmacy/cycle-counts/settings` (`pharmacy.licences.manage`). No new right.
- **Migration `0251_cycle_count`.** `stock_counts.item_id` and `cycle_day` (both set exactly on kind `cycle`,
  `stock_counts_cycle_ck`), kind `cycle` added to `stock_counts_kind_ck`, `stock_counts_one_counting_uq` now covers
  every kind but `cycle`; `stock_count_lines.held_qty`; `pharmacy_settings.cycle_count_items` (default 10, 0–30).
- **Signing in** is the first read of the desk on an IST day (the desk asks on load); there is no login hook.
- **How many.** Today's list is yesterday's carried items plus new ones up to the setting; recounts come on top.
  "Nobody gets the same item two days running" is kept as: nobody is given an item they had in the last two days
  (a carried item is one they had yesterday). An item open or counted at the store today goes to nobody else.
- **Sales value** is 90 days of `consume` movements at landed cost (the ledger has no MRP per base unit); the top
  20% is of the items with stock at the store.
- **Expected** is read from the balances at submission: on hand now (frozen + moved) less reserved now (held, kept
  on the line as `held_qty`). The counter submits when they finish; a cycle count has no paper time.
- **The recount** goes to another keeper of the store (its custodian roles' holders and its 30-day movers),
  preferring one with a cycle count today; failing that a 14c non-custodian; failing that the count stays
  `variance` for the materials head. A confirmed variance within the bounds is filed by the recounter through
  `fileCountAdjustment` (the path `requestCountAdjustment` and the controlled check use), the note naming every
  counter; beyond the bounds a 14c non-custodian looks a third time (also kind `cycle`) and their variance is filed.
  The medical superintendent approves and the materials head posts with `postAdjustments`, as before.
- **Loose tray.** One line per batch for the shelf and `<STORE>-LOOSE` together; a shortfall only the tray can bear
  is booked against the tray (`fileCountAdjustment` takes a store per line).
- **Missed** is swept on every read (`missCycleCounts`: `cancelled`, reason `missed`); no scheduler job.
- **Screens.** Desk: the pill "Count 3 of 10" in the top bar (in the Menu on a phone) opens the list and a blind
  sheet with the strip helper (`apps/web/src/screens/pharmacy-desk/cycle-count.tsx`). Office: Stock → Cycle count
  (desk read grant) and Reports → Cycle count (reports grant), `?month=YYYY-MM`
  (`apps/web/src/screens/pharmacy-office/cycle-count.tsx`); the items-a-day setting sits under it for the licences
  grant. Who sees which rows: the owner role everybody, `pharmacy_incharge` the pharmacy team (`TEAM_ROLES`),
  anybody else their own row.
- **Exceptions (#1065).** A posted cycle-count adjustment is a `stock_adjustment` row like any other, referenced
  "cycle count <date>" and linked to the tracker.
