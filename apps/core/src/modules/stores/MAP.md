---
type: module-notes
title: "stores — module notes"
description: "Why and traps of the non-drug Stores module: one item master and one ledger shared with pharmacy, department shelves charged at receipt, department-scoped acts, append-only corrections."
resource: apps/core/src/modules/stores
tags: [stores, materials, procurement]
generated: { by: agent:claude, at: 2026-11-18 }
verified: []
stale_after: 2027-02-18
---
# stores — module notes

Hand-written notes: the WHY and the traps. Signatures, routes and tables are generated in
`docs/architecture/modules/stores.md`. Paths are relative to `apps/core/src/modules/stores/` unless they start
with a module name, `kernel/`, `packages/` or `apps/`. Citations name a file and a symbol, never a line number.
Owner rulings: `docs/decisions/` 0099 (Stores & Procurement), 0027 (materials core), 0081 (done-means tests).
Specs: `docs/specs/stores-programme.md`, `docs/specs/1111-stores-masters-shelves.md` (S1, built),
`docs/specs/1112-stores-tickets-custody.md` (S2, built: S2a and S2b), `docs/specs/1119-stores-gate-passes.md` (S2c, built),
`docs/specs/1113-stores-control-tower.md` (S3, built), `docs/specs/1114-stores-asset-passport.md` (S4, built: S4a and S4b),
`docs/specs/1115-stores-buying-desk.md` (S5, built: S5a, S5b, S5c),
`docs/specs/1116-stores-paying-desk.md` (S6, built: S6a, S6b, S6c), `docs/specs/1117-stores-stock-planner.md` (S7, built),
`docs/specs/1164-stores-bulk-items.md` (bulk add from photos or sheets, built).

## 1. Purpose
One master register for every non-drug item the hospital keeps ("even a dustbin"), the central store, and the
department shelves every department (housekeeping included) receives from. Pharmacy is separate.

## 2. The one-ledger rule (programme §3)
- Stores owns NO stock quantity and NO item table. An item is an `items` row (`materials.registerItem`) plus the
  S1 columns `category_id`, `track_mode`, `search_aliases`, `patient_billable` (`kernel/db/schema/materials.ts`).
  "A Stores item" = `track_mode is not null and class <> 'drug'` (`items.ts` `storesItemWhere`).
- Every quantity is a `stock_ledger` row posted through `materials` (`postMovements`, `receiveStock`,
  `postOpeningBalances`). Stores imports materials only through `materials/index.ts`.
- Materials changes are ADDITIVE only (pharmacy is live on the same functions): `receiveStock`'s optional
  `opts.costCenter` / `opts.throughStores`, `writeStockLevel` (the body of `setStockLevel` in the caller's tx),
  `materials/opening-balances.ts`, and the refusal `shelf_receives_through_stores`.

## 3. Places (decision 6)
- Every Stores place is a registry `store` resource with `attributes.domain = 'stores'` and `attributes.kind`
  (`central` | `sub` | `night` | `shelf`). `access.ts` `isStoresStore` is the one predicate; pharmacy stores carry
  no domain and are never listed here.
- The other way round: `materials/stores.ts` `listStores` leaves every `domain = 'stores'` row out unless the caller
  passes `includeStoresDomain: true` (only `shelves.ts` does), so pharmacy's pickers and lists never show a Stores
  place. `POST /materials/transfers` refuses a Stores place as source or destination (`moves_through_stores`,
  `materials/transfers.ts` `refuseStoresPlacesOnMaterialsRoute`); the Stores intents call the materials functions.
- `GEN-MAIN` (custodianRoles `storekeeper`) and `GEN-NIGHT` are seeded by `seedStoresMasters`, called from
  `scripts/seed-materials.ts` (runs on every deploy; idempotent).
- A shelf's parent is its FLOOR (kernel `floor` resource); it carries `departmentId`, `departmentCode` (the cost
  centre) and `suppliedBy` (a non-shelf Stores store).

## 4. Who may (decision 7) — the trap that shaped it
- `usersHoldingRole` (the materials keeper check) ignores scope, and `receiveStock` checks no permission. So a
  shelf names no keeper, and `materials/transfers.ts` `receiveStock` REFUSES a receipt into a shelf unless the
  caller passes `throughStores` — only `use.ts` `receiveAtShelf` does, after `requireShelfAct`.
- Shelf acts ask `stores.shelf.read` / `.work` AT the shelf's department (`access.ts` `requireShelfAct`, the
  roster precedent). A hospital-scoped holding passes any department; there is no second fallback call.
- Shelf routes carry no `@RequirePermission` (the department is a fact of the shelf); masters routes carry
  `stores.masters.manage` at hospital scope.

## 5. Money and use (decisions 8, 9, 13)
- Charge at issue: the receipt rows into a shelf carry the department's org code as `cost_center` (both legs).
  `reads.ts` `departmentChargeOn` = Σ qty × `stock_batches.landed_cost_paise` over receipt rows INTO shelves.
- `expensed` items are consumed in the receipt's transaction (`ref_type = 'expensed_on_receipt'`); balance 0.
- "Used" = `consume`, `ref_type = 'shelf_use'`. The check posts the shortfall as `consume`,
  `ref_type = 'shelf_check'`; a count above book posts nothing and is a card (the check event's
  `reason = 'more_than_book'`; `overBookCards` reads it). A durable item counted short is reported, not posted.
- Use rates are NET of reversals. Per OPD visit counts `opd_encounters` of the org department's clinic; per
  bed-day is null until IPD is on production (owner 2026-10-13).

## 6. Audit (decision 16, programme §0A)
- Every state-changing act appends ONE `stores.act_recorded` event (`events.ts`; `access.ts` `recordAct`) with
  act, store, item, before/after and reason. Many-line acts carry `lines`.
- `stock_ledger` is append-only IN THE DATABASE (migration 0237 trigger `stock_ledger_append_only`). A correction
  is `use.ts` `reverseShelfUse`: one `adjust` row, `ref_type = 'reversal'`, `ref_id` = the original; at most once
  (advisory lock + lookup). TRAP: a later migration that backfills ledger rows must drop and re-create the trigger
  in the same file. `truncateAll` (TRUNCATE) is unaffected.

## 7. Tickets (S2a #1112, `tickets.ts`)
- The ticket IS the materials indent (decision 1): `raiseTicket` → `materials.raiseIndentScoped` (caller-authorised,
  runs in OUR tx) + one `stores_ticket_details` row (department, shelf, priority, channel, needed-by, deliver-to,
  emergency reason, `night`, origin link, `clock_from`). Shelf = indent `from`; supplying store = indent `to`.
- Approval is the indent's own stamp (`store_indents.approval_*`, `store_indent_lines.qty_approved`), written by
  `materials.stampIndentApproval`. WRITE-ONCE in the database: migration 0238 REPLACES 0155's `store_indent_guard` /
  `store_indent_line_guard` (same refusals plus exactly the stamp transitions). A stamp is written WHOLE with its
  decision: a reason or note on its own is refused. `stores_ticket_details` is append-only (trigger
  `stores_ticket_details_append_only`); `stores_picking_claims` carries no trigger (rows are only ever inserted).
  The `/materials/indents` routes refuse a Stores ticket (`moves_through_stores`). A decline closes the indent as
  `rejected` with the approver as `decided_by` in the same update; stage `declined` = rejected + decision declined.
- `materials.issueIndent` refuses `indent_not_approved` when `approval_required` and no decision and not
  `issue_before_approval` (emergency). A pharmacy indent has `approval_required = false`, so it never refuses one.
  Issue up to `qty_approved ?? qty_base`.
- Who approves: `stores.indents.approve` AT the department (HOD); a hospital-scope holding (the MS) is the stand-in,
  `forHod = not assigned at the department`. Never the requester (`own_ticket`).
- Night (decision 5): an emergency raised outside the central store's `serviceHours` (IST, `withinServiceHours`) goes
  to the night store whose `suppliedBy` is that central store. Issuing from a night store with
  `stores.nightstore.issue` goes through `materials.issueIndentScoped`; anyone else goes through `issueIndent`
  (so a storekeeper is refused `not_store_keeper` by the custodian check).
- Picking claim: `stores_picking_claims` is insert-only; the live claim is the newest one younger than 30 min
  (`CLAIM_IDLE_MS`). A claim needs approval (or emergency); issue is refused while another keeper's claim is live.
- Every act appends one `stores.act_recorded` (refId = indent id) and raises its notices (`raiseNotice`, key
  `stores-ticket:<id>:<step>`) in the same tx. Approvers are told on raise (the department's; if none but the
  requester, the hospital-scope stand-ins). Requester: Approved / Not approved (never the reason) / On the way.

## 8. Reads, Now cards, timeline, audit pack
- `stage` is derived (`stageOf`), never stored. `ticketsToApprove` / `ticketsToPick` / `ticketsToReceive` are the one
  read behind both the desk card (`desk.ts` `load`, gated at hospital scope by the kernel) and the waiting line
  (`waiting`, `waitingSelfGated` — the only way a DEPARTMENT-scoped HOD sees it; roster-leave precedent). Waiting kinds
  `stores.indentsToApprove|toPick|toReceive` live in `packages/contracts/src/waiting.ts`.
- `ticketTimeline` (`timeline.ts`) derives raise, approve/decline ("for HOD"), claims, issue, review, reject, cancel,
  receive from rows; minutes = since the step before. S2b adds the chain (take, hand_over, take_over, return_accepted),
  deliver / collect ("Collected at store" = no carrier leg), send_back, return_undelivered and each short's resolution.
  A hand-off whose phone time and server time differ by more than 5 min carries both (`phoneAt`, `recordedAt`).
- `storesAuditPack` (`audit-pack.ts`) reads the events table only: `stores.act_recorded` + the `material.*` events
  whose source, destination or store is a Stores place (pharmacy's stay out), by window on `occurred_at` (and
  `recorded_at` ≥ from − 24 h, which prunes the monthly partitions), filters ANDed. At most `AUDIT_PACK_MAX_ROWS`
  (5000) per pack: past that it returns `truncated` + `nextAfterSeq` (query `afterSeq`) and the CSV's last line says
  so. CSV cells that start like a spreadsheet formula get a leading quote (`csvCell`). There is no index on
  `events.occurred_at`; `events_name_idx` and the partition pruning carry the query.
  Writes ONE `audit_export` act per call, after the read. TRAP: an event dated by the
  wall clock falls outside a stated window — `materials/transfers.ts` now dates `material.issued/received/
  discrepancy_flagged` by the movement's `occurredAt` (S2a).

## 9. The custody chain (S2b #1112, `custody.ts`, `chain.ts`)
- `stores_custody_handoffs` is APPEND-ONLY in the database (migration 0239 trigger). Kinds: `take` (issuer or a
  take-over holder → porter, the porter's scan), `hand_over` (porter → porter, the INCOMING porter's scan naming
  `fromUserId`, which must be the holder), `take_over` (source keeper or `stores.masters.manage`, reason required,
  names the holder it overrides), `return_accepted` (holder → source keeper). Holder = newest row's `to_user_id`,
  else the transfer's issuer (`chain.ts` `holderOf`). The LEDGER IS UNTOUCHED by hand-offs.
- The label QR carries the indent number only; the typed fallback is its last four digits, matched among tickets on
  their way that the act admits (`ticketByCode`): none = `unknown_ticket`, two = `ambiguous_code`.
- Scans: `stores_client_keys` (actor, key) records once; `scanClock` always keeps the phone time (`phone_at`) and
  dates the act by it ONLY when it is at most 12 h old and not before the floor (`scanFloor`: the transfer's issue or
  its newest hand-off); otherwise the act (hand-off, receipt, ledger rows, charge) is dated at the server's time and
  flagged `late` / `future`. A flagged hand-off or receipt tells the source keepers "Late scan to confirm"
  (`lateScansToConfirm`, `confirmLateScan`; a receipt's id there is its transfer's, `stores_delivery_lines.flag`).
  TRAP: a backdated receipt would otherwise land before its issue or in a closed month's department charge.
- Guards in the database (0239): `stores_custody_handoffs` and `stores_delivery_lines` append-only;
  `stores_transit_resolutions` takes one change, `pending` → `posted` (by/at) or `refused`, nothing else.
  `stores_scan_confirmations.handoff_id` has no foreign key (a hand-off id or a transfer id).
- `/materials/transfers/:id/receive` refuses a Stores transfer (`moves_through_stores`): a department return is
  received by `receiveReturn`, which writes the department's credit.
- `deliverTicket` refuses the issuer (`you_issued_it`) and every carrier (`you_carried_it`) BEFORE the shelf grant;
  per ticket line accepted/short/wrong/damaged = issued, split over the batches (`planDelivery`). Only `accepted` goes
  through `receiveAtShelf` (charged). Wrong/damaged become `sent_back` rows in `stores_transit_resolutions`
  (wrong → source, damaged → materials `QUARANTINE`), moved by the source keeper's `acceptReturn`. Notice
  precedence: sent back, then short, then "Delivered".
- Shorts stay in IN-TRANSIT against the last custodian; `resolveShort` (materials head): found = materials
  `receiveLate` into the shelf (charged then), returned = `returnInTransit` (`authorisedBy: "stores"`), lost =
  `requestApproval(materials_stock_adjustment)` and NOTHING posts until `postTransitLoss` after the grant (one
  `adjust` row, `ref_type = 'transit_loss'`). DECIDED: a Stores row, not a `stock_adjustments` row (that table needs
  a count line).
- Undelivered: the holder's `returnUndelivered` (pending rows) → the keeper's `acceptReturn` → transfer `returned`
  (new value of `transfers_status_ck`, written by no pharmacy path). What is left in transit on a line is read off
  the ledger (`materials.inTransitByLine`), never stored.
- Back-order: `reAskShort` raises a linked `re_ask` ticket with NO approval stamp (`approval_required = false`, it
  rides on the first's approval) on the first's clock; `ticketsToPick` lists it only when the store holds every line.
- Department returns (`raiseReturn` / `receiveReturn`): a transfer shelf → supplier (defective → quarantine), note
  `stores return …`; the store's receipt carries the department's cost centre, so `departmentChargeOn` nets it
  (receipts into shelves +, into any other store −).
- "Add to open ticket?": `openTicketFor` + `addToOpenTicket` (materials `addIndentLinesScoped`); an item already on
  the ticket is left off (an item is once per indent; 0155's line guard forbids raising a quantity).
- UX pass: `custodyLookup` (`GET custody/lookup?code=`, carriers only) names the ticket AND its holder before any
  write, so the porter card is Scan → "Taking from <name>" → Take, and posts `fromUserId` itself; `already_yours`
  when it is the reader's. `ticketsComingBack` (`GET tickets/coming-back`, declared before `tickets/:indentId`)
  lists pending sent_back / undelivered for the keeper's one-tap `acceptReturn`. Now card `stores.back` ("To take
  back") counts those + department returns + late scans and opens `/stores/pick`, where each is one tap.
- The issue voucher (`voucher.ts`, document `stores_issue_voucher`, destination `stores_a4`) is queued in
  `issueTicket`'s transaction; renderer registered in `StoresModule.onModuleInit`.

## 9a. UX pass from the browser walk (2026-11-19)
- `shelfTickets` (`GET shelves/:shelfId/tickets`, the shelf's read grant) backs the shelf's "My tickets"; newest 20.
- `whoToAsk` (`GET who-to-ask?shelfId=|indentId=`) names the department's approvers (else shelf in-charges, else the
  hospital stand-ins) for a refused reader; any signed-in user may read it (names only), so a refusal is never a dead end.
- Web: every Stores root wears `stores-ui` (`apps/web/src/screens/stores.css`: bordered fields, focus ring, faded
  disabled buttons). The `/stores` nav row also shows for a grant held at ANY scope (`heldAnywhere`, `anyScope`).
  Notices with `refType = store_indent` open the timeline (alerts-bell `DEEP_LINKS`).

## 10. Gate passes (S2c #1119, `gate-pass.ts`, `gate-pass-print.ts`)
- The pass (`stores_gate_passes` + `stores_gate_pass_lines`) is written ONCE at raise; its life is the gate log
  `stores_gate_pass_scans` (kinds `exit`, `entry`, `close`). All three tables are append-only in the database
  (migration 0240 triggers). Status (raised / out / overdue / back / closed) is DERIVED from the log and the ledger,
  never stored.
- Returnable (repair, calibration, refill, loan): the guard's exit scan FEFO-picks at the source store and posts
  source − / `OUT-ON-PASS` + (`reason = 'issue'`, `ref_type = 'gate_pass'`, `ref_id` = pass); an entry scan posts the
  reverse (`reason = 'receive'`) for what came back, per batch in the order it went out. What is still out is READ OFF
  THE LEDGER at OUT-ON-PASS (`outstanding`), never stored. `OUT-ON-PASS` is materials `ensureOutOnPassStore`
  (additive, the quarantine store's shape; no keepers; not a Stores store, so no Stores picker lists it). It is a
  Stores system store (`materials/stores.ts` `STORES_SYSTEM_STORE_CODES`): out of pharmacy's `listStores` and refused
  on `/materials/transfers`, like QUARANTINE.
- Non-returnable: only against a supplier return that is dispatched (or later: credited, closed) or a posted
  write-off; its lines and party are COPIED from that record; one live (unclosed) pass per record (advisory lock).
  The exit scan posts no ledger row. S4's scrap sale joins `ref_type` later (a new CHECK value).
- Who: `stores.gatepass.raise` (storekeeper, materials head) raises, prints, closes; `stores.gatepass.scan`
  (`security_guard`, the IPD train's key and title) looks up and scans. The raiser is refused as scanner (`own_pass`)
  even when they also hold the scan grant. Close is only before the exit (`already_out` after).
- Scan: the QR carries `MGP…` only; typed = last four digits among passes still in play (`ambiguous_code` on two).
  Idempotency is the scan row itself: unique `(actor_id, client_key)`; a key seen before answers `duplicate: true`.
  `scanClock` (custody.ts) keeps the phone time and dates the crossing (ledger rows included) by it only within 12 h
  and not before the pass's raise or its last scan (an entry after its exit); otherwise server time, flagged
  `late` / `future`; the view's scan carries `phoneAt`. A late gate scan is NOT sent to a keeper
  to confirm (no "Late scan to confirm" for passes: the guard's log is the record).
- Audit: each act is one `stores.act_recorded` (`raise_gate_pass`, `gate_pass_out`, `gate_pass_in`, `close_gate_pass`)
  with `storeId` = OUT-ON-PASS, `refId` = pass, and the SOURCE store on every line; `storesAuditPack`'s store filter
  also matches `lines @> [{storeId}]`, so a pass is found by either store.
- Overdue: `overdueGatePasses` (returnable, out, due-back day < today IST). The raiser's "Pass overdue" notice is sent
  by `notifyOverdueGatePasses` (idempotent source key), called from the Passes list read; S3's sweep should call it
  on a schedule. TRAP: until S3, nobody is told unless someone opens the Passes tab.
- Print: `stores_gate_pass` → `stores_a4`, queued in the raise's transaction; the store's browser prints the same
  render from `GET gate-passes/:id/print` (the kernel `print/jobs/:id/document` route needs `opd.paper.reprint`,
  which a storekeeper does not hold). If a relay is ever installed at the store, "Print pass" on a counter set to
  `relay` mode prints nothing in the browser.
- Web: `/stores/gate` (guard, opens on the camera, typed last four beside it, one primary Let out / Let in, partial
  return by lowering a line) and `/stores/passes` (rows overdue first; New pass is one screen; then Print pass).

## 10a. The control tower, the chaser and the concierge (S3 #1113)
- `tower.ts` `boardCards(db, now, indentIds?)` is THE read: every open ticket's card (lane, holder, minutes, the
  broken clock), derived each time from the indent, stamp, claims, transfer, hand-off log, delivery and resolutions.
  The tower (`towerView`), the owner's line (`towerSummary`), the Stuck Now card (`desk.ts` `storesStuckDesk`), the
  chaser and the concierge all call it, so none can disagree. Inner join on `stores_ticket_details`: no pharmacy indent.
- Lanes: an emergency issued-first waits on Approved/Picking (its pick clock is 10 min from raise), never Requested.
  Delivered = received TODAY (IST); an older delivered ticket is on the board only while a clock runs (open short
  24 h, emergency review 24 h). `CLOCKS` holds decision 2; stuck = elapsed >= the clock; Stuck wins.
- Custody clock (2 h) runs when the last hand-off is a carrier kind; else the 30-min leg. Minutes use
  `Math.round`, as `myCustody` does (D2 pins them equal).
- Floor map / Out: only items with a par AT the shelf count (an expensed item always reads 0). A department on
  several floors shows under each. Red cards: stuck, short (not yet stuck), out shelves, overdue passes (from the
  end of the due-back day), "More than book" checks of the last 24 h; oldest first, the strip takes 8.
- Spend (`departmentSpendByMonth`): `departmentChargeOn`'s rule by IST month, grouped by cost centre; the `spend`
  key is ABSENT (not null) without `stores.spend.read`.
- `chaser.ts` `runStoresChaser` rides the worker's every-minute `sweepStaffNotices` job (no new job name in the
  census). `stores_nudges` (migration 0241) PK (ticket, step) is the "one nudge per step" guarantee: insert first
  `on conflict do nothing`, bells only for the won row, same tx. Steps `approval`, `pick`, `leg:<n>`. It also calls
  S2c's `notifyOverdueGatePasses`, so "Pass overdue" no longer waits for someone to open the Passes list.
  Each ticket's nudge runs in its own try/catch (pre-merge review S4): a failure is logged (`stores-chaser`) and
  counted in `run.failed`, writes no `stores_nudges` row (so the next minute retries it), and never stops later
  tickets or the overdue-pass notices.
- Concierge: `copilot-intents.ts` (cue-routed only, no menu), `copilot-tools.ts` (six reads), `copilot-acts.ts`
  (`stores.reorder`). Department-scoped grants: the tools declare `scopedGate` (`kernel/copilot/catalog.ts` admits a holder at
  ANY scope; each tool narrows to `myShelves` / `holds(…, dept)` or everything for `stores.tower.read`).
- The masker keeps `MIN` and masks the digits (`MIN<<P1>>`); the cue `min<<` is what routes a ticket question. The
  slot holds digits only: `indentNoOf` puts the prefix back. A bare `<<P1>> kahan hai` (a UHID) does NOT route here.
- Reorder: recheck = an open (`requested`) ticket at the shelf, or a changed draft → "State changed". apply = 
  `raiseTicket` (channel `copilot`) + one `copilot_reorder` act whose `after.confirmId` is the `copilot_acts` row's
  `confirm_id` (kernel `CopilotActCtx.confirmId`, added for this).
- TRAP: kernel cues "shelf", "wait", "order", "khatam", "kam pad" (pharmacy short book) and radiology's "stuck" sit
  inside natural Stores questions; every Stores phrase must out-score them by 2. Run the eval set after any cue change.
- Not built: the porter's end-of-shift red card (no shift-end source yet: attendance does not publish one).

## 10b. The asset passport (S4a #1114, `asset-rules.ts`, `assets.ts`, `asset-reads.ts`, `verification.ts`, `asset-label.ts`)
- What gets a tag (decision 1): `item_categories.tag_rule` `always` (seeded `MEQ` "Medical equipment", items
  `track_mode = 'tagged'`; `checkStoresItem` refuses any other pairing), `from_value` (ITP, FUR: a `durable` item's GRN
  line at ≥ ₹5,000 per unit before GST is tagged, else counted), `never`. A sub-category takes the stronger of its own and
  its top's rule (`categoryRules`); `needs_calibration` the same way. Migration 0242 sets ITP/FUR on existing rows.
- CONFIRMED in code before building: a GRN line with an empty batch number already minted its own batch
  (`findOrCreateBatch`); a typed one was reused. `materials/grn.ts` `opensOwnBatch` (additive) now mints one per line for
  a `tagged` item and a `durable` item under a rule, typed number or not, so a counted and a tagged chair never share a pile.
- The per-line decision is a row (`stores_tag_decisions`, append-only, threshold frozen) written by `tagDecisionFor` the
  first time Stores reads the line (tagging screen, `tagUnits` — before its own transaction, so a refusal still leaves
  "counted" on file). TRAP: nothing writes it at `postGrn` (materials cannot import stores); a decision read later is
  judged against the threshold of that day.
- Units: `stores_asset_units` written once (tag `AST`+yymm+6 digits from `episode_series` key `asset_tag`, one row per IST
  month; serial unique per item; cost ex-GST from the GRN line, null = "Cost unknown" for an opening unit). Every later
  fact is a `stores_asset_unit_events` row (append-only); a tag number is bound once in the house (unique index on
  `data->>'tagNo'` over `tagged`/`retagged`). Place = the latest row with `store_id` (`PLACE_KINDS`); status, holder,
  dues and put-to-use are derived (`derive`, `statusOf`, `duesOf`), never stored.
- Units ride the ledger (decision 5): `tickets.ts` `planUnitIssue` turns scanned units into named batches (materials
  `IssueIndentInput.lines[].batches`, additive) and keeps counted lines off tagged batches; a tagged item without its
  units is `units_required`. Issue → `moved` to IN-TRANSIT (ref transfer); `custody.ts` `alignPlanToUnits` makes a tagged
  line received by unit (`unitIds`; none = the whole line), `followTransit` places / moves units with every quantity that
  leaves IN-TRANSIT (receipt, accepted send-back, short found / returned). A lost short carrying a unit is refused
  `unit_loss_needs_committee` (S4b's loss path). Gate passes name `unit_ids` per line (new column); exit / entry write
  `out_on_pass` / `back`; counted lines use `countedPick`.
- `assetLedgerCheck`: per FULLY tagged batch (units ≥ what entered by GRN or opening) and store, live units vs
  `stock_balances`. Read only. Tower red card `units_ledger`; also `calibration`, `amc`, `missing` (`assetRedCards`, called
  inside `redCards`). TRAP: both read every unit's events on each tower read; fine at hundreds of units, index it before thousands.
- Transfer (decision 17): `proposeUnitTransfer` (holding dept's `stores.shelf.work`) → `acceptUnitTransfer` (receiving
  dept, never the proposer: `own_transfer`): materials `issueStock` with the PROPOSER as issuer (materials refuses the
  issuer as receiver) + `receiveAtShelf` by the acceptor, so ledger and cost centre move together.
- Spend: `departmentChargeOn` and `departmentSpendByMonth` leave out every batch that carries a unit (decision 19);
  `equipmentReceivedByMonth` lists them; the tower shows it as `equipment` beside `spend`.
- Reminders ride `runStoresChaser` (`runAssetReminders`): AMC/warranty ≤ 30 days, calibration ≤ 15 days (and past), one
  notice per unit/kind/date (source key) to `stores.assets.manage` + `stores.masters.manage` holders. "Replace?" = 3
  faults inside 30 days, one notice keyed on the window's first fault.
- Access: `seesUnit` = assets read/manage/masters, the home department's shelf grants, the receiving department of an
  open transfer, the keeper of the store it sits in. Anyone else with a shelf grant gets the foreign view (name, tag,
  "Belongs to", Found here); cost only with `stores.assets.read`.
- Verification: `stores_asset_verifications` start/close rows; scans are `verified_seen` events (shelf in `data`); close
  stores Not seen / Wrong place on its row; "Missing" = not seen by the latest closed round and nothing since.
- Exports: `assetAdditions(month)` (GRN units put to use in the IST month; installed date else first shelf day; GST =
  cost × item GST rate; input credit blank until S6), one `asset_export` act per call.

## 10c. Condemnation, loss and disposal (S4b #1114, `condemnation.ts`; ruling 0101 Q5)
- Tables (migration 0243, all append-only by the 0242 trigger function): `stores_condemnations` (one proposal, written
  once: kind `condemn` | `loss`, reason, the SEATS frozen on the row, cost judged on, `needs_owner`, `holds_data`,
  `replaces_id`, `round_id`), `stores_condemnation_signatures` (one row per seat, one per person: `sign` | `object`),
  `stores_condemnation_steps` (`raised` | `approved` | `rejected` | `posted`, one each), `stores_scrap_sales` (the
  disposal: scrap sale, buy-back or e-waste, bids, wipe certificate, the write-off). Status is DERIVED (`statusOfFull`).
- Seats are filled BY ROLE (`SEAT_ROLE`: `department_head` AT the unit's department, `accounts_officer`,
  `materials_head`, `biomedical_engineer` for `tag_rule = always`), and the role must hold `stores.assets.condemn`
  (`seatHolders`). No user department (a unit in a store) = no HOD seat. A seat with no holder refuses the proposal
  (`committee_seat_empty`, `detail.seat`). One act per person per proposal (`already_signed`).
- The last signature (`raiseAfterSeats`, in the signature's tx and its ONE act): the books move to the materials
  `CONDEMNED` hold (`ensureCondemnedStore`, a Stores system store; two ledger rows, the transit leg keeps `ref_type =
  'transfer'` so `inTransitByLine` sees it leave), a `moved` unit event with `data.hold` (`condemned` → "Withdrawn",
  `loss` → "Missing"), then materials `raiseWriteOff` (reason `condemned`, raised AS the materials-head seat's signer:
  it holds `materials.writeoffs.manage`; the requester of `materials_stock_adjustment`), and when `needs_owner` the new
  approval type `stores_condemnation_owner` (approver owner; in `MATERIALS_APPROVAL_TYPES`, so the seed registers it).
- `settleCondemnations` reads the two approvals back (chaser minute sweep, every condemnation read, the passport's
  read): both granted → step `approved` + unit event `condemned` (a loss: none, it stays Missing); either rejected →
  step `rejected`, `condemn_objected`, and the books go back to where they stood (the `raised` step's `data`). It is NOT
  an act (D17: one act per person's act); the unit events carry the approver as actor. TRAP: a write-off the MS granted
  whose owner then rejected stays "requested, granted" in materials; its CONDEMNED stock is gone back, so it cannot post.
- Disposal (`disposeUnit`, `stores.masters.manage`): refuses `regulator_paper_needed` (item `regulated_by` without a
  `regulator_paper` event), `wipe_certificate_needed` (`holds_data`; default true for a top category `ITP`),
  `bids_required` (scrap sale above ₹25,000: three distinct bidders, the buyer the highest), `not_approved` above ₹5
  lakh without the owner's grant. One tx: `postWriteOff` (buyer = agency, invoice or recycler certificate = manifest,
  today), the sale row, step `posted`, and the non-returnable pass (`raiseGatePassInTx(..., { quiet: true })`, ref
  `scrap_sale` for a sale/buy-back, `write_off` for e-waste) when the actor holds `stores.gatepass.raise`; the act is
  `dispose_unit` and names the pass. The guard's exit scan writes `disposed` for the line's `unit_ids`.
- Ledger check: a sold unit is off the books from its sale row until the exit scan (`stores_scrap_sales` excluded from
  `live`); an opening row whose `ref_id` is a write-off (`markFound`) is not a new unit (excluded from `entered`).
- Loss: `runLossProposals` (chaser) proposes each unit a closed round did not see, 30 days on, with nothing placing or
  seeing it since and no open proposal (actor `system:stores-loss-sweep`); S4a's lost short of a tagged unit routes to
  `proposeLossInTx` (one per unit, no transit resolution row). `writeOffLoss` posts with agency "lost" and the inquiry
  note's number, writes `written_off`; no pass (gate sources leave loss write-offs out). `markFound` = `found` + one
  `opening_balance` row on the unit's own batch naming the write-off; the write-off row is untouched.
- Withdrawn (decision 7): `withdrawUnit` / `returnToUse` are `moved` events AT the same shelf with `data.hold`, no
  ledger row; the HOD (condemn + indents.approve at the department), the in-charge or biomedical.
- Audit pack `{unitId}`: the unit's own acts (refId = the unit) plus every record its events name (GRN line, transfers
  and their tickets, passes, condemnations). Removals export: `assetRemovals(month)` by the `posted` step's IST day.
- Now cards: "Faults to see" (`stores.faults`, newest fault after the last repair act) and "Condemnation to sign"
  (`stores.condemn`, also the waiting kind `stores.condemnToSign`: the HOD's seat is department-scoped). Web
  `/stores/condemn` (the signer's phone), the Condemnation tab (Propose, dispose, write off), Removals in Exports.
- A refusal of the passport carries `detail.ask` (the home department's in-charges, else the materials head); the
  phone shows "Not your department: ask <names>". A fault may carry a photo (document store key on the event).
- Receive: a ticket line's `units` (still in transit) let the receiver scan what arrived; `unitIds` go with the line.

## 10c+. Assets in the board's look (#1154 phase 2, slice R9; Assets.dc.html, Shelf.dc.html; surfaces + three additive reads)
- Web files: `apps/web/src/screens/stores-assets-list.tsx` (`/stores/assets`: search, chips All · Service due · Not seen in a round ·
  Under repair · Scrap to sign (· Scrap to finish when > 0) · Exports (only `stores.assets.export`), rows TAG · ITEM · WHERE · WHO HAS
  IT · STATE, the passport drawer, Start a verification round drawer, Exports view), `apps/web/src/screens/stores-asset-passport.tsx` (the passport: the
  drawer and the phone page share it; acts only as `can` allows: Move to another place, Log a repair, Ask to scrap, Report fault,
  Accept; quiet: Add details, Print label, Withdraw / Back in use, Regulator paper; the open scrap's panel with Dispose / Write off),
  `apps/web/src/screens/stores-assets-phone.tsx` (`/stores/asset`, `/stores/assets/round`, `/stores/assets/tag`, `/stores/condemn` = Scrap),
  `apps/web/src/screens/stores-assets-kit.tsx` (words, tones, `ScanBox`, every act's sheet), `apps/web/src/screens/stores-assets.css` (`.pp.sw.sa` list on R3's `.sw`; `.pp.sap`
  phone pages, 760 px column on a desk). `apps/web/src/screens/stores-assets.tsx` re-exports them for the router (`StoresAssetList` is the route).
- LOCKED: #1114 D20 renders `StoresAssets` and reads the tabs Register · Due · Verification · Condemnation · Exports: that old desk
  is `apps/web/src/screens/stores-assets-desk.tsx` (`AssetDeskTabs`), framed as `StoresAssets`, and reachable from the list's foot ("Desk by tab"), as R4
  kept the buying desk by step. "Condemnation" survives only as that tab's English word (`stores.assets.tab.condemnation`); the
  screen is "Scrap". #1114 D19 reads the phone page: root `stores-asset` with inline `overflowX: hidden`, the card `asset-passport`
  (the last four in bold is the only "0001"; Where and Who has it are the only "ICU shelf" / "ICU"), `asset-name` inline nowrap,
  and `asset-next` now sits on the fact the next due date belongs to (warranty, service contract or calibration).
- Reads added (additive, optional on the wire): passport `life` (every event, newest first, at most 100; `events` stays the last
  five) and `boughtOn` (the delivery's invoice date, else challan date; null for an opening unit); register `serial` (search);
  `WireTagLine.place` (the GRN's store); round `seenUnits` (scanned units, first scan first, open or closed). Test: `assets.test.ts`
  "#1154 R9". No intent, grant or audit write changed. Not surfaced: `openUnit` (opening units already in the wards) — still no UI.
- Rules on the surface: a row's state = open scrap ("Scrap: n of m signed", objected red, approved gold) › Missing? › what falls due
  (short words) › the status word. "Last seen" = the newest `verified_seen` in `life`. The round without `?roundId=` lists open
  rounds (Carry on), lets whoever `verificationRounds` returns departments for start one, and the last five finished; Finish asks
  once and then explains Not seen (nothing changes on the books; 30 days unseen → the loss proposal, §10c).
- `data-tour` ids: `assets-list`, `asset-scan`, `round-title`, `tag-title`, `scrap-title` (no role's tour points at them yet).

## 10d. The buying desk's front (S5a #1115; ruling 0099 Q4, decision 0101)
- Purchase request (`purchase-requests.ts`, migration 0244): `stores_purchase_requests` + `_lines` written once; the
  decision is ONE `stores_purchase_request_stamps` row (unique per request: approved / declined / cancelled), so the stamp
  is write-once by the unique index and the append-only trigger. Status is derived. Number `MPR`+yymmdd+4 from
  `episode_series` key `stores_purchase_request` (no kernel series entry). Lines name an `items` row (`item_required`);
  a department never asks for a stock item (`stock_item` = a level at a central/sub Stores store). The estimate per base
  unit is frozen at raise: open rate contract (`contractRatesFor`, cheapest) > last paid receipt > the requester's figure
  (`estimate_required`). "Medical equipment" = category tag rule `always`; a department line needs the three answers.
- Approval: department = the S2 rule (`stores.indents.approve` AT the department; hospital scope = the MS stand-in) or
  a live delegation (`forRole` hod / ms / delegate / materials); central = `stores.masters.manage`. Never the requester
  (`own_request`), nor a delegate acting for the requester. Bulk (`bulkApprovePurchaseRequests`): materials head or the
  owner role, all-or-none in one tx, each its own stamp and act.
- Bands (`bands.ts`): A ≤ ₹25,000 < B ≤ ₹5 lakh < C; any equipment line = C. Contract lines order as A and stay out of
  every sum. Split check is computed ON READ over the 30 days before `now` (declined/cancelled out): department = same
  department + same category; central/planner = same item. `setPurchaseRequestBand` lifts only (`band_lowered`).
- Budgets (`budgets.ts`): newest `stores_department_budgets` row per (department, month); annual = 12 equal months, the
  paise remainder on the last. Spent = S3's spend rule, MOVED unchanged to `spend.ts` (tickets.ts reads budgets and
  tower.ts imports tickets.ts: a cycle with tower's top-level `CLOCKS`). S5b adds PO value. Warnings via the notice source
  key `stores-budget:<dept>:<month>:80|100` (HODs else the stand-in, and `accounts_officer` holders), from approvals and
  the chaser's minute sweep. Never refused: a PR stamp carries `over_budget` when spent + its value > budget (equipment
  adds 0); a ticket gets a `stores_over_budget_marks` row when the month is used up (`approval.overBudget`, absent else).
- Delegation (`delegations.ts`): `stores_delegations` scope `hod_approval` only (S5b adds committee seats), ≤ 30 days
  (DB CHECK too), by an HOD assigned AT the department; refused to the buyer (`delegate_is_buyer`) or to anyone with an
  open request/ticket of that department (`delegate_is_requester`); any other scope `not_delegable`. A delegate whose
  window has passed is `delegation_ended`. `ticketsToApprove` and `requireApprover` (tickets) honour it too.
- Non-drug QC (`grn-qc.ts`): `stores.grn.qc` (hospital scope for now) runs materials `runGateQc` / `postGrn` in its own
  tx for a GRN whose EVERY line is a Stores item; any pharmacy line = `not_stores_line`. The 2 % price check is
  materials' capture rule, unchanged. TRAP: the department nominee's scope waits for S5b's GRN → PR link.
- KYC (`suppliers.ts`): levels derived from rows (`supplierKyc`): can quote = PAN + (GSTIN or unregistered reason) +
  not suspended/blacklisted; complete adds GST/PAN paper, bank past `first_payment_allowed_at`, a
  `stores_vendor_category_approvals` row (own category or its top), and for an MSME the Udyam paper, class, activity.
  New nullable `vendors` columns go through materials `updateVendor` (three named fields, additive).
- Web `/stores/buy` (`apps/web/src/screens/stores-buy.tsx`): tabs by grant (Ask, To approve, My requests, Hand over, Budgets, Suppliers, QC);
  notices `stores_purchase_request` open it with `?pr=`.

## 10e. The buying desk by hand (S5b #1115; ruling 0101 Q3, Q4, Q7)
- Groups (`buy-groups.ts`, migration 0245): `stores_buy_groups` + `stores_buy_group_moves` (newest move per request line =
  its group; null = out). The band is DERIVED: highest of its requests' `bandOf` (split check, lifts) and of its own sum;
  FROZEN on the RFQ. A group with an RFQ or an award is locked (`group_locked`). "Buy now" = approved urgent/emergency
  requests not yet ordered, a read (no job).
- Money (`buying-common.ts` `lineMoney`): materials' own rounding (`netRatePaise`, `lineGstPaise`), so a PO made from an
  award prices to the paisa what the comparative showed. Freight/other spread over a supplier's lines by value (`apportion`).
- RFQ (`rfq.ts`): `RFQ`+yymmdd+4 (`episode_series` `stores_rfq`), lines summed by item, one RFQ per group. Invitees "can
  quote" (`cannot_quote` + `detail.missing`). `sendRfq` is the ONLY send: a `sent` step (who, channel, vendorIds) and one
  `stores_rfq` print job per invitee not sent before (`stores_a4`; HMIS mails nothing). Reply-by moves once (`stores_rfq_steps`).
- Quotes (`quotes.ts`): append-only versions per (group, supplier); `late` when entered after the reply-by; the materials
  head's admission row lets it rank. Unsealed + an earlier version = negotiation: L1 only (`only_l1_negotiates`), lower
  landed only (`negotiation_upward`). Technical marks (equipment): `hod` (indents.approve at a group department) and
  `biomedical` (role `biomedical_engineer`); both Yes to rank, any No (with reason) out.
- Comparative (`comparative.ts` `computeComparative`): recomputed every read; sealed = before reply-by AND fewer quoted than
  invited. Ties: delivery days, then supplier code (scorecard joins in S5c).
- Awards (`awards.ts`): one live award per RFQ (`already_proposed`); band A awards are made by `makePoFromGroup` (contract
  lines need no quote; the 2 % rule via materials `judgePrice`). Band C seats are FROZEN on the row (`freezeSeats`): rows in
  `stores_committee_seats` for materials head / accounts head / MS / biomedical (equipment), and the user HOD = the group's
  departments' HODs (one seat, any one of them; DECIDED). Delegation scope `committee_seat` (`delegations.ts`
  `seatDelegationFor`): the giver must still sit in the seat. Owner signs last (`awaiting_seats`). Status derived from
  `stores_award_signatures` (unique per seat; object = sent back; a fresh proposal names `replaces_id`).
- PO from award: materials `createPurchaseOrder(..., { awardId })` with "Pay after GRN" terms; the award check is
  REGISTERED with materials at import (`registerAwardPoGuard`): submit refuses `po_differs_from_award`, send refuses
  `award_not_approved`; a PO with no award never asks it, and one with an award and no check loaded is refused (fail
  closed; `materials/stores-s5b-no-change.test.ts`). `approveAwardAndPo` writes the award stamp, then the PO approval only
  when the person holds its tier (head ≤ ₹50,000, owner above). Bulk: POs and requests only (`bulk_not_allowed`).
- Delivery (`purchase-delivery.ts`): `postStoresGrn` → accepted qty shared over the group's department lines, oldest first,
  up to what each lacks (`stores_pr_deliveries`) → `tickets.ts` `raiseDeliveryTicketInTx` (no stamp, channel `agent`, the
  act's `after.prId`) + "In store". The department nominee's non-drug QC follows the same GRN → PO → award link.
- Audit pack `{prId}`: request, groups, RFQs, quotes, awards, POs (+ `purchase_order.*`), GRNs (+ `grn.*`), delivery tickets.
- Web `/stores/buying` (`apps/web/src/screens/stores-buying.tsx`): the desk's one read `GET buying/desk`; notices
  `stores_award` / `stores_po` open the phone sheet (`?award=`, `?po=`).

## 10f. The buyer agent, the scorecard and the rest of the desk (S5c #1115; ruling 0101 Q4, Q7)
- Drafts (`buyer-agent.ts`, migration 0246): `stores_agent_proposals` (kind `grouping` | `rfq_draft` | `quote_read` |
  `po_draft`, payload, `department_ids` for the cap) + `stores_agent_proposal_steps` (`confirmed` | `dismissed` |
  `superseded`, one per draft by a partial unique index; `line_confirmed` | `line_dropped`, one per line). Status derived.
  A confirm locks the draft row (`for update`; the trigger allows SELECT FOR UPDATE), re-reads the state (`state_changed`),
  writes the record through the S5b intent AS THE PERSON (`groupRequests`, `createRfq` unsent, `makePoFromGroup` with
  `source: agent`, `enterQuote`) and `recordConfirm`: a `copilot_acts` row (`confirm_id` = `sa_<draft>`, so the unique index
  refuses a second act) + the closing step + one act. Nothing an agent writes sends, orders, awards or signs.
- The night (`runBuyerNight`, 22:00 IST via `runBuyerNightIfDue` on the chaser's minute; S3 precedent, no new job name;
  advisory xact lock; `nightOf` uses `istDayWindow`, never a hand-rolled offset — `test/ist-clock-parity`): the owner's
  over-budget notice for last month (`sendOwnerOverBudgetList`, source key), then unless the copilot's `draft`/`global`
  halt is set: the central shortfall (`raiseCentralShortfall`: Stores items at GEN-MAIN at or under reorder, less on order,
  drafts and open central asks → ONE central PR raised by the agent actor via `raisePurchaseRequest(..., { agent: true })`;
  items with no price are left out), stale drafts superseded, the grouping preview (routine approved lines, not grouped,
  not in an open draft; bucket = category + likely supplier; ≤ 3 open per department, `central` counted as one), and one
  `agent_night` act ALWAYS (the minute sweep's "ran" marker, `after.night`).
- PDF (`pdf-text.ts`, no dependency: objects, object streams, Flate, Tj/TJ/'/" text, page order; encrypted/scan = no
  text) → `quote-reader.ts`: model (kernel `openAiCompatibleClient(cfg.copilot)` via `SpendMeter`, masked by `maskQuestion`,
  rehydrated) only when configured, not halted, under the ₹ cap; else and on any failure the rules. Each read = one
  `copilot_asks` row (intent `stores.quote_read`, no text). TRAP: the API JSON body is 1 MB (`app.bootstrap.ts`), so the
  base64 upload caps a PDF at ~700 KB.
- Scorecard (`scorecard.ts`, read only, from rows): challan date in the calendar quarter; fill over POs expected in it;
  drift = GRN cost vs PO net rate per base, accepted paid lines; RFQ response from `sent` steps. `scoreOf` orders
  suggestions and breaks comparative ties (after delivery days); never shown as a grade.
- Exceptions (`buy-exceptions.ts`): `stores_buy_exceptions` + steps (`certified` | `approved` | `confirmed` | `refused`,
  one each). Approved → `approvedExceptionFor` lets `enterQuote` take the named supplier's quote without an RFQ and
  `makePoFromGroup` buy a B/C group; the award's only seat is the buyer's, and `statusOf` now treats ANY buyer-only award
  as band A does (approved by the buyer's stamp). Who may: `capacity` (HOD at a group department / materials head for a
  central group; materials head ≤ ₹5 lakh, owner above, central or equipment; MS approves an emergency, owner confirms).
- Advances (`advances.ts`): Stores PO (award) for equipment only, ≤ 30 %, guarantee ≥ amount and valid; owner decides.
  `payTermsOf` is derived (`after_grn` unless an approved row); the PO sheet shows it. Paying is S6's.
- Budgets: `departmentBudget.spentPaise` now includes `committedPaise` (`committedByPo`); `overBudgetList`/`overBudgetMonth`.
- Now cards: `stores.purchase` ("Purchase to approve", waiting kind `stores.purchaseToApprove`) and `stores.award`
  ("Award to sign", `stores.awardToSign`), both `waitingSelfGated` (department-scoped HOD).
- TRAP (locked check): S3's acceptance D7 pins the Stores copilot intents at seven; a buyer intent in this manifest fails
  it. Chat access to the drafts waits for the owner's `owner-approved-checks` label on a PR that moves that pin (#1133).
- Web: `/stores/buying` Grouping (Agent's groups), RFQs (Read PDF, Quotes to confirm → Quote entry: PDF left, lines right,
  Confirm line), "Draft by agent" on RFQ/PO, One supplier, Advance; sheets `?exception=`, `?po=` (advance). `/stores/buy`
  Budgets: On order, the over-budget list (`?tab=budgets&month=` from the owner's notice).

## 10g. The paying desk (S6a #1116; decision 0099 Q4, ruling 0101 Q6, Q7)
- One book: Stores bills ARE materials `supplier_bills`; every pharmacy number stays as before with the switches off
  (`materials/stores-s6a-no-change.test.ts` + its golden JSON, captured on the lane below — rerun it after any change to
  `materials/supplier-bills.ts` or `materials/payments.ts`).
- Service entry sheets (`service-entries.ts`, migration 0247): `stores_service_entries` + `_lines`, append-only. One per PO
  and period (`ses_exists`, advisory lock; a reversal names the first: `reverses_id`, the reversing act is NOT built).
  Confirmer: `stores.ses.confirm` AT the department. Lines carry the PO line's rate, multiplier and GST (what the bill is
  matched against). "Term started" (`period_kind = term_start`) is a prepaid contract's acceptance on its start day.
- Bill lines from an SES: `supplier_bill_lines.ses_id` (plain text; `grn_id` nullable; CHECK exactly one). Materials reads
  the sheet through `registerServiceEntrySource` (registered at import of `service-entries.ts`; a line naming an SES with
  no reader is refused, fail closed). TRAP: `grn_id` can now be null — any `not in (select grn_id …)` needs
  `grn_id is not null` (`unbilledGrns` does). A bill view's SES line has `grnId: null`, `grnNo: ""`, and `sesId`/`sesNo`
  keys only when set (a GRN line's view is byte-identical).
- Holds (`holds.ts`): rules, never the agent; placed on booking (materials `book()` → `registerBillHoldHooks.onBooked`, same
  tx) and re-checked before a run is drafted or submitted (own tx, so a hold found at submit survives the refusal). Scope:
  a bill with a Stores item line or a service line; pharmacy-only only when `holds_cover_pharmacy` is on. A kind open on
  the bill is not placed again; a kind a person RELEASED is never placed again (else every re-check re-holds it); a
  cooling-off hold returns only for a new `ends_at`. Open holds keep a bill out of `planPaymentRun`, refuse
  create/update/submit (`line_on_hold`) and the payment. Release: a reason; ≤ ₹50,000 the materials head, above only
  the owner (role); never the booker (`created_by`), the PO's `approved_by`, or the authoriser of a run carrying the bill;
  `bank_cooling_off` never (`ends_by_itself`). Keep: reason + review ≤ 30 days; stays open.
- `pay_after_grn` (DECIDED reading): a line billed `not_received`/`qty_over` on a PO whose `payTermsOf` is after_grn (or
  no PO). `above_po`: all live bills on the PO above its total + the match tolerance. `out_of_pattern`: > 2 × p90 (nearest
  rank) of the supplier's accepted bills in the 12 months before the bill date, or a first bill > ₹1,00,000.
- UTR (materials `recordVendorPayment`, decision 9): NEFT 16 / RTGS 22 letters-digits, UPI 12 digits, upper-cased without
  spaces, checked AFTER the earlier refusals (so their order is unchanged); reuse per mode over all rows
  (`utr_reused`), backed by a partial unique index over `reference_checked` rows only (old rows stay false).
- Switches (`paying-settings.ts`): versioned, owner's role; switching ON needs a dry run ≤ 1 day old (`holdsDryRun`, writes
  nothing). `msme_rule` is stored but only S6b wires it.
- Reads (`paying-reads.ts`): `payablesByGroup` apportions each bill's outstanding over its lines by value (item group = top
  category, drugs one group; cost centre = SES department, else the receiving shelf's department, else the store code).
  The owner's phone line (`runToAuthorise`); `submitRunFromDesk` raises "Run to authorise" (`stores_pay_run`).
- Audit pack `{ billId }`: PO, GRN/SES, `supplier_bill.*`, holds and their steps, `payment_run.*`, `supplier_payment.*`
  (the payment row's `after` carries mode and reference). TRAP: `grn.received` is dated by the wall clock.
- Web: `/stores/pay` (`apps/web/src/screens/stores-paying.tsx`; `?run=` the owner's sheet, `?bill=` a bill's hold cards), `/stores/services`.

## 10h. Tax on the bill, the MSME clock, the Tally split (S6b #1116; ruling 0101 Q1, Q2)
- Rules a CA signs, not advice. Pharmacy safety: `pharmacy/stores-s6b-no-change.test.ts` + `pharmacy/__golden__/stores-s6b-no-change.json`
  (bills from plain/micro/medium/no-terms suppliers, payables, plan, run, NEFT, ledger, AND the drug-only Tally files byte for
  byte), captured on S6a. Rerun it after any change to `materials/supplier-bills.ts` or `pharmacy/tally.ts`.
- Hooks Stores registers with materials at import (`registerBillTaxHooks` in `tax-on-bill.ts`, `registerPurchaseSplitSource`
  in `tally-split.ts`); each returns null / leaves a bill out when its switch is off or no table is signed.
- Marks (migration 0248, all nullable on `supplier_bill_lines`): `gst_credit`, `reverse_charge` ride `BillLineInput` and are
  refused on a pharmacy line (`bill_invalid`). Reverse charge = the line's GST columns 0 and the expected total leaves that
  line's GST out (so the match holds). A Stores line booked unmarked takes the proposal (signed `gst_credit` table: own
  category before top, named supplier type before `any`; else `not_available`).
- TDS: tables `stores_tax_tables` (+ `_signs`, one per version; newest SIGNED wins), shipped EMPTY. Nature = the row whose
  `categoryCodes` hold the line's category (own or top), else `goods`. The goods row needs the owner's `tds_goods` too.
  DECIDED: the threshold compares the supplier's booked value of that nature (bill / calendar month / FY) PLUS this bill;
  when crossed the whole bill's base is taxed. Payee = PAN's 4th letter (P/H individual). Certificate (`stores_tds_certificates`,
  a Stores table — `vendor_documents` has no rate column) valid on the bill date wins, then PAN missing. A pharmacy-only bill
  no switched-on row reaches stays `tds_paise` null (as before). Booking writes the lines' TDS and `supplier_bills.tds_paise`
  and ADDS it to `paid_paise` (a deduction is a settlement), so payables, runs and payments (`materials/payments.ts` untouched) see total −
  TDS; the supplier ledger shows a `tds` debit. `setBillTds` (reason) writes `tds_reason`; booking keeps it; an edit or
  re-match drops it (lines are re-inserted).
- IRN: `supplier_bills.irn`; hold `irn_missing` when the supplier's `einvoice_applicable` and a line is eligible OR shared
  (DECIDED: shared claims credit too) and no IRN.
- MSME (`msme.ts`): `msme_rule = act` → micro/small only (trader per `msme_traders_on_clock`, default on); start = delivery
  (materials' `acceptanceDayOf`) or the latest close of an objection raised within 15 days (`stores_msme_objections` + `_closes`;
  an open objection moves nothing); 15 days, or the vendor's terms (≤ 45) when a `payment_terms_agreement` document is valid
  on the start day (DECIDED: the agreed days are the terms on file). Medium = bill date + terms. Written once at booking.
- Switches (`paying-settings.ts`): every field optional; turning ON (holds, act, tds_goods, traders off) needs a dry run ≤ 1 day.
- Tally (`tally-split.ts`): ledger keys `purchase:<TOP>`, `asset:<TOP>` (a GRN line whose batch has a tagged unit),
  `tds:<nature>`, `rcm_liability`; names in `stores_tally_ledgers` (newest per key; `pharmacy.tally.export` holders). Missing
  names → `invalid_tally_ledgers` with `detail.missing`, before writing. Cost centre = the `payablesByGroup` rule (SES dept,
  shelf dept, else store code); the masters file adds the ledgers and COSTCENTRE masters only when used.
- "GST not credited" (`gstNotCreditedOn`): derived on read from shelf receipts × the billed line's GST rate where the mark is
  `not_available` (unbilled: the category default). Not yet on the spend/budget screens.

## 10i. The auditor agent, the notices, the desk's tax screens (S6c #1116; decision 11)
- Flags (`auditor-agent.ts`, migration 0249): `stores_audit_flags` (kind, `key` unique = kind + cited rows, `department_ids`,
  text, cites, night) + `stores_audit_flag_reviews` (one per flag), both append-only. T1 only: rules over rows, no model, never
  a hold/release/payment/supplier message. Rules: split POs (vendor + TOP category, Stores lines, each < `PO_HEAD_APPROVAL_LIMIT_PAISE`,
  ≥ 2 within 7 days, sum above); both ends (bill created/accepted by the payment's recorder; PO `approved_by` = bill booker; PR
  `raised_by` = GRN `qc_by` via award → group → PR); price drift (GRN cost/base > live contract rate/base + 2 %); more than book
  (≥ 3 `check` acts with `more_than_book` per shelf per calendar quarter, `quarterOf`); use out of pattern (last 7 IST days vs
  the 12 weeks before, per OPD visit when every week has visits, else at cost; ≥ 6 weeks with use; > 1.5 × median).
  DECIDED: per bed-day waits for IPD on production. Text names departments, documents, item and category names — never a
  person; a supplier is not named either (a proprietor is a person).
- Night: `runAuditorNightIfDue` on the chaser's minute after the buyer's night (marker act `auditor_night`, advisory lock, no
  new job name); halted by the copilot `draft`/`global` halt (writes nothing); cap 50 new flags a night; one "Flags to review"
  notice per reviewer per night (`refType stores_audit_flags`).
- Review (`reviewFlag`): role `materials_head` or `stores_auditor` (no new permission: the role is the seat, as for release);
  never `department_head` AT a department the flag names (`hod_reviews_own`); one per flag (`flag_reviewed`; the
  `copilot_acts` row's `confirm_id` = `af_<flag>` is unique too). Reads (`auditFlags`, `ownerMonthlyList`) also for the owner.
  "Unreviewed 7 days is a tower card" → DECIDED a hot Now card (`storesFlagsDesk`): S3 locks the tower's key set.
- Notices (`paying-notices.ts`, minute sweep, source keys checked before any write): "Service to confirm" to the confirmers
  AT the department that confirmed the PO's last sheet (DECIDED: a service PO names no department, so a first month is not
  announced); "MSME bill due soon" (MSME, accepted, unpaid, due within 5 days) to `materials.payments.prepare` holders and
  accounts officers, plus a kept hold's keeper and the owner (edge 11). Waiting kinds `stores.servicesToConfirm`,
  `stores.flagsToReview` (web + mobile words); MSME due soon is a Now card only (a payment is never a waiting kind: me-waiting done-means 5).
- Reversing SES (`reverseServiceEntry`): header-only row naming the first (`reverses_id`), reason in `note`; refused on a billed
  sheet (`ses_already_billed`: the supplier's credit note corrects it), on a reversal (`not_reversible`), twice (`already_reversed`).
- MSME dues report (`msmeDuesReport`, FY halves `YYYY-H1` Apr–Sep / `YYYY-H2` Oct–Mar): micro/small bills accepted > 45 days
  before the half's end (or today), outstanding then (payments dated after it added back).
- "GST not credited" (`gstNotCreditedBetween`) on the tower's spend tile (`spend.departments[].gstNotCreditedPaise`, optional on
  the wire) and the budgets month / `budgetView` — never inside `chargePaise` / `spentPaise`; `departmentBudget` (the approval's
  hot path) does not compute it.
- Web: `/stores/pay` Tax button beside the six tabs (`apps/web/src/screens/stores-paying-tax.tsx`: tables in force/drafts, Record signature, certificates), Exports →
  Tally ledger names, Due → objections + MSME report, `?flags=1` the flags; `/stores/services` → confirmed sheets + Reverse.

## 10j. The stock planner (S7 #1117; decision 0101 Q8)
- Files: `planner-math.ts` (pure arithmetic), `planner-core.ts` (forecast/warning/draft rows, the proposal limit, the day's
  `recheckShelfItem`), `planner.ts` (the in-charge's top-up: read, Send, Not now, slow-stock Return; trail; settings; T3),
  `planner-night.ts` (the 02:00 IST night), `planner-central.ts` (`planner` PRs), `par-suggestions.ts`, `planner-score.ts`
  (`stockOutsWithoutWarning`, `plannerScore`, the monthly line). Migration 0250: five tables, all append-only (0242's trigger fn).
- TRAP (import cycle): `use.ts` calls `planner-core.ts` `recheckShelfItem` in the SAME tx as each "Used" and each receipt
  (decision 5). `planner-core.ts` must never import `use.ts`, `tickets.ts`, `custody.ts` or `assets.ts` (they import `use.ts`).
- Use per day: 8 weeks net of reversals, weighted 2:1 (`weightedUsePerDay`); < 8 weeks of history (from the first ledger row
  at the place) = "Learning, n of 8 weeks" and S1's par rule (warn at reorder only). Workload form (OPD visits) only when its
  last-28-day error beat plain; season factor only with 365 days of history. Both stored in `inputs` with the error.
- Warn: (on hand + on its way) ≤ 48 h of use, or ≤ reorder. On its way = open tickets (requested: approved ?? asked; issued:
  in transit). One live warning (newest row `warn`) until RECOVERED, judged on ON HAND only (a ticket sent never ends it).
  A use-time check writes a forecast row (copy of the stored use per day, today's stock) only when it acts.
- Drafts: one open top-up draft per shelf (advisory lock); a warning is drafted at most once (so Not now closes the card
  until the item recovers and is warned again). Qty = max − on hand − on way, rounded UP to the issue pack only when that
  stays within max, else down to whole packs (DECIDED). Only `track_mode = 'shelf'` items (never expensed/durable/tagged).
- Limit: open proposals per department = top-up (all shelves = 1) + slow-stock (1) + each quarter's open par set; a 4th is
  refused and "Planner paused: 3 open" goes to `stores.planner.manage` holders once per blocking set (source key = hash).
- Halts: `draft` or `global` stop drafts (warnings still run); `read` (asks, model text) does not — nothing uses a model
  and the "why" is a template from the forecast row (D10). DECIDED reading of decision 12.
- Send = `raiseTicket` (channel `agent`, the person as requester) + `sent` row (`data.lines` planner vs person) +
  `copilot_acts` (`confirm_id` `sp_<draft>`) + `planner_send`. Over 100 % of budget: a `stores_over_budget_marks` row at
  send (decision 10), never a refusal. T3 auto-send (`raisePlannerTicketInTx`, HOD still approves) only when the
  department's switch is on; switching on needs `plannerScore` over 8 weeks to pass (≥ 4 weeks, ≥ 95 % unchanged, 0
  stock-outs without warning) and an `owner_t3` row by the owner role. OFF by default.
- Central: only items with 8 weeks of issues at a central store; learning ones stay with the buyer's par-rule shortfall
  (each subtracts the other's open central/planner asks). Lead = `lead_time_days` ?? median last 3 PO→GRN ?? 7; unknown
  VED = Essential, unknown ABC = B (DECIDED). Estimate = last paid receipt else newest batch cost. One PR per category.
- Par: quarterly (IST calendar quarter), 90 days of use; supply interval = median days between receipt days (180-day
  look-back), 7 with fewer than two. Only `stores.masters.manage` accepts; accept writes S1's `par` act + `planner_par_accept`.
- Metric: `stockOutsWithoutWarning` = ledger rows taking a shelf item's running balance to 0 with no live warning ≥ 24 h
  before. Tower red card `no_warning` (7 days); not a new tower key. TRAP: it windows the whole shelf ledger; index or
  snapshot before shelves reach ~10⁶ rows.
- Night: `runPlannerNightIfDue` on the chaser's minute (02:00–07:00 IST, marker act `planner_night`, advisory lock).
- Not built: chat intents (S3 D7 locks seven); "Buy now" urgency from a store-short shelf (edge 5: the draft shows "Store is
  short" only); per bed-day workload (IPD off production); item-substitution history transfer beyond S1 merge.

## 10k. Add items in bulk (#1164, decision 0106; `bulk.ts`, `bulk.controller.ts`, `doc-reader.ts`, `kernel/inference/vision.ts`)
- THE READER IS CALLER-NEUTRAL (`doc-reader.ts`; the GRN's "fill from the supplier's bill or sheet" is the next caller):
  `readDocuments(db, deps, actor, { pages, sheets, context: { kind, preferItemIds }, intent, screen })` → matched lines
  (`WireDocLine`: item match, qty, unit, rate, GST %, batch, expiry, box, `legible`, `confidence` high/check/low).
  Pieces: `assertDocumentReadRoom` (vision_off / agent_paused / vision_cap, before any call), `readDocumentPages` (one
  metered call per page under the caller's intent), `parseDocumentPage`, `sheetGridToDocLines` / `sheetLinesToDocLines`,
  `matchDocumentLines` / `matchDocumentNames`, `docReadState`. It writes nothing; storing images and lines is the
  caller's. `preferItemIds` (a supplier's or PO's items) only breaks a near-spelling tie; nothing about the supplier
  goes to the model. The sheet rules are shared with the web: `packages/contracts/src/stores-sheet.ts` (`storesSheetMap`).
- One table, `stores_bulk_batches` (migration 0252 in the lane; renumbered at merge): `sources` (name, kind, state; a
  photo's bytes in the document store under `stores-bulk/YYYY/MM/<batch>/<source>.jpg`), `lines` (what was read: name,
  unit, qty, rate, batch, expiry, `box` as page fractions), `saved` (created items, opening lines). Matching is NOT stored:
  `viewOf` matches on every read (`matchDocumentLines`: code → name → alias → `similarNames` near → new with a suggested
  category, track mode, class and code), so a line saved yesterday reads as matched today. `sameAs` marks a later line naming the same item.
- Vision: kernel `visionReaderFromConfig(cfg.labSlip)` — the lab slip's provider, key and terms (0082), not lab's code
  (lab-private). The model's reply is judged by `pageReply` (zod), which keeps the line fields and drops everything else.
  Cap (0064): each page read is one `copilot_asks` row (intent `stores.bulk_read`, cost from the provider's tokens), so
  `readCopilotGate` sums it; `readBulkPages` refuses `vision_cap` when pages × `pageCeiling` (4,000 in, 8,192 out)
  exceed what is left, BEFORE any call. Copilot `draft`/`global` halt → `agent_paused`. No reader → `vision_off`.
- Save: new lines → `importStoresItems` dry run (any refusal → `lines_refused`, detail names each `lineId`, nothing made)
  then the real run (its own `import` act); ids found by code. Quantities with a store → `saved.opening`, status
  `to_sign`, a notice (`stores.bulk_to_sign`, refType `stores_bulk_batch`) to the store's custodian-role holders.
  Opening is ONCE per store (`hasOpeningBalance`, the `openStore` rule, D19 of #1111): a store already opened refuses
  `already_opened` at Save, and again under the row lock at sign. TRAP: a batch can grow over days (more pages) as one
  draft, precisely so the once-per-store opening is not hit by the second day's pages.
- Sign: `requireSigner` — not `madeBy`/`confirmedBy` (`own_batch`), and the store's keeper (`tickets.ts` `keepsStore`)
  or `stores.masters.manage`; posts through `shelves.ts` `postStoreOpening` (the S1 `open`, exported). Every batch ends
  with ONE `bulk_batch` act (`after`: sources, madeBy, confirmedBy, signedBy, counts) — at Save when nothing waits, at
  sign, decline or discard. Routes: building is `stores.masters.manage`; read, image, list, sign, decline are unguarded
  at the route and asked inside (`mayRead`, `requireSigner`), the shelf-route posture.
- Web `/stores/bulk` (`apps/web/src/screens/stores-bulk.tsx`, `apps/web/src/screens/stores-bulk-model.ts`): sheets are read in
  the browser (CSV, .xlsx via `apps/web/src/lib/sheet-read.ts`); `mapColumns` places columns by heading (whole headings before prefixes) then by values, and asks
  only about the rest (the pine bar). Photos are shrunk to ≤ 690 KB (the API's JSON body is 1 MB) and sent one page per
  request, then read in one call. Reached from Setup (`/stores/setup`); the signer arrives by the notice (`?batch=`).

## 10l. The redesign, slice R1 (#1154, spec `docs/specs/1154-stores-redesign.md`; surfaces only)
- Menu: `apps/web/src/router.tsx` NAV group `stores` (after Pharmacy). Rows keep their grants (`apps/core/test/nav-parity.test.ts`); the shell's
  dedup keeps the FIRST row a person may see per path, so `/stores` reads Home (materials head, storekeeper) or My shelf
  (shelf grants at a department), and To approve sits above My shelf so an HOD meets it first. Paying desk is under
  Billing; no Stores row under Admin or Desk. One Buying row (`/stores/buy`; R4 made it the one Buying screen).
- `/stores` is the home (each person's links, `apps/web/src/lib/stores-links.ts`); the six masters tabs are Setup,
  `/stores/setup` (`?tab=`, `?q=` filters Items), with Add items in bulk in its header.
- F8 (`search-providers.ts`, on `storesManifest.search`): `stores.item` (`stores.masters.manage`, `searchStoresItems`),
  `stores.request` (`materials.stock.read`, which `timeline.ts` `mayRead` admits everywhere), `stores.gate_pass`
  (`stores.gatepass.raise`), `stores.asset` (`stores.assets.read`, tags from unit events incl. retags). Numbers match
  at their END from 4 digits; a chip-scoped query returns nothing. Entities `stores_item|stores_request|gate_pass|asset`.
- One request number: `packages/contracts/src/stores-request-no.ts` (`storesRequestLabel` → "Request 0019" / "अनुरोध 0019")
  on notices (`tickets.ts` `notify`, the Hindi line; the English title stays the act's word, locked by S2a's acceptance
  test), Now card rows (`desk.ts`), the issue slip (`voucher.ts`; the QR still carries the full number) and every web
  screen (`apps/web/src/lib/stores-request.ts`). TRAP: copilot answer params keep the FULL number (it routes by it; S3's
  acceptance pins it); the web formats `ticket` in `apps/web/src/lib/use-copilot.tsx` `storesParams`. The full number shows on the timeline only.
- The dock: `AgentDockTitle` context (`apps/web/src/components/agent-dock.tsx`), provided once by `StoresDock` → "STORES AGENT".
- R4, Buying as one screen (spec item 7): `/stores/buy` (`apps/web/src/screens/stores-buy.tsx`) is the only Buying screen;
  `/stores/buying` is a forwarding route (`?award=`, `?po=`, `?exception=` carried; a desk `?tab=` becomes a chip). One
  line per purchase through 7 steps; the purchase is DERIVED on the web (`apps/web/src/screens/stores-buy-model.ts`): an ask until Start buying
  (`groupRequests`), then its group (RFQ → award → POs → bills). Drawer (`apps/web/src/screens/stores-buy-drawer.tsx`) = the step's S5 act,
  offered from the server's own answers (to-approve list, `can.buy`, award `mine.canSign`, PO row `mayApprove`). The desk
  read (`buying-desk.ts`) adds, read-only: group `asks` (no, priority, source, department) and line `estimateSource`; PO
  `expectedDate`, `billedOn` (newest bill not draft/cancelled) and `mayApprove` (`awards.ts` `holdsTier`, now exported).
  "Late from supplier" = a sent PO past its expected date (IST). Budgets, Suppliers, QC, Hand over and the old six tabs
  ("Buying desk by step", `BuyingDeskTabs`; spec #1115 D19/D20 render `StoresBuying` directly) sit under More.

## 10m. The redesign, slice R2 (#1154: Today, Stock, the central-store stock read; D2, D3)
- `stock.ts` `centralStoreStock` is D3's read: per Stores item, the central store, the department shelves (in all and per
  shelf), the other Stores places (sub, night) and in transit, each a sum of `stock_balances` (materials writes it in the
  ledger row's tx), so the parts add up to the item's ledger. In transit = the item's balance at `IN-TRANSIT`: a Stores
  item only travels between Stores places, so all of it there is a request on its way, a return, or an open short.
  `stockList` / `stockItem` are the screen's reads on top (state against the usual stock AT the store looked at; expiring in
  60 days; not moved in 90; the drawer's open transfers per request and the last 8 ledger rows with who). Gate:
  `materials.stock.read` (or the masters) at hospital scope; the route asks `materials.stock.read`.
- `today.ts` `storesToday` composes, never stores: the tower's `boardCards` (stuck, requested → to approve, approved/picking →
  to pick, in transit → on the way; delivered is not a job), the central store's `item_stock_levels` at or under "order when
  below", open POs to a Stores store due within 2 days / late / undated (DECIDED), counts counting or submitted at a Stores
  place, and `holdsToClear` (its `not_permitted` means no "Bills on hold" chip). Tiles reuse `tower.ts` `numbersOf` (now
  exported); "Delivered same shift" has no source (no shift end), so it is not on the wire. The setup card is the masters
  holder's, null once all five steps are done (shelves = active org departments with a shelf).
- Web: `/stores` is `StoresHome` (Today when `mayToday`, else `StoresDesk`); `/stores/stock` (`?item=` opens the drawer).
  `apps/web/src/components/stores/stores-landing.tsx` sends a Stores-only person (`apps/web/src/lib/stores-links.ts` `storesOnly`) from `/` to Today once
  per session (the doctor's Tower precedent). NAV: Today replaces Home for the masters/keeper; the Control tower row carries
  `notWith` (hidden from whoever has Today); the night store and the auditor keep a Home row. `/stores/buy?item=` fills Ask to buy.
- Joined with R3: Today draws "+ Receive goods" (`/stores/receive-goods`) and "Count the store" (`/stores/counts`) for the
  grants of those menu rows; a request row opens its drawer (`/stores/requests?r=<indentId>`) for `stores.tower.read`
  holders, else the pick list / the timeline as before. Menu: Today, To pick, Requests, Stock, Receive goods, Counts.

## 10n. The redesign, slice R3: Requests, Receive goods, Counts (#1154 items 5–6, D4; `request-board.ts`, `goods-in.ts`)
- Requests (`GET request-board`, `stores.tower.read`) is NOT a new ticket read: it maps `tower.ts` `boardCards` (ticket +
  lane, `under`, minutes, holder), so the list, the tower, Stuck and the chaser agree. The drawer reads `GET tickets/:id`
  (ticket + timeline); the web builds the courier steps (`apps/web/src/screens/stores-requests-model.ts` `courierSteps`).
  "Packed" vs "On the way" = `custody.legs` (0 = still with the issuer). `GET tickets/:id/slip` = `renderIssueVoucher`
  behind the timeline's read rule (null before issue).
- Places (DECIDED): receive into kinds `central`/`sub`; count at `central`/`sub`/`night`; never a shelf (receipt into a
  shelf is only `receiveAtShelf`, decision 7) and never a pharmacy store: `not_stores_place`. A drug or non-Stores item
  on a delivery: `not_stores_line`.
- `receiveGoods` = materials `captureGrn` (source `challan`, base unit, cost per base) in OUR tx + one `grn_capture` act;
  nothing moves until the second person's `signStoresQc` / `postStoresGrn` (`grn-qc.ts`), so the 2 % price check
  (`price_reason_required`, detail `lines[].index`), the PO approver/receiver pair and the two-person setting are unchanged.
  "Save and finish later" is a browser draft per user (localStorage), never a GRN.
- Counts: `startStoresCount` = materials `scheduleCount` at a Stores place (it picks the counter: never the scheduler or the
  store's keepers — GEN-MAIN's `storekeeper` role holders never count it). Sheet, submit, review, adjustment request and
  post stay on `/materials/counts/*`. `storesCounts` filters materials' lists to Stores places; pharmacy's lists are
  untouched (a pharmacist assigned a GEN-MAIN sheet still sees it in the office, as the engine always allowed).
- Controller `goods-in.controller.ts` is its own class so R2–R4 can add theirs beside it. Web: `/stores/requests` (`?r=`),
  `/stores/receive-goods`, `/stores/counts` (`stores-work.css`, `.pp.sw` on ONE element: write `.pp.sw x`, not `.pp .sw x`;
  inputs carry `.in` or desk-one's `.pp input:not(.in)…` rule out-ranks the screen's).

## 10o. The redesign, slice R5 (#1154: onboarding and plain words; D8, D9)
- Shared, module-agnostic: `apps/web/src/components/walkthrough/` — `GuideFrame` (wraps a screen's work: the "?" help
  beside it on a desktop, a sheet at ≤ 900 px; hosts the walkthrough), `HelpButton` / `HelpTitleRow`, `EmptyState`,
  `Walkthrough` (spotlight on a `data-tour` element, coach card, dots, Skip/Back/Next, side list), `types.ts` (a tour
  and a help entry are i18n keys), `apps/web/src/components/walkthrough/notice-memory.ts`. Chrome strings: top-level `guide.*`.
- Memory ON THE SERVER, no new table: a walkthrough is a one-time notice in the copilot's `copilot_notice_acks`
  (`GET`/`POST /copilot/notice?key=`; no key = the staff notice). Keys and numbers: `packages/contracts/src/one-time-notices.ts`
  `ONE_TIME_NOTICES` (1001+; never reuse a number); any other key is a 400. Skip and Finish are the same fact. A failed or
  odd read starts nothing (only `seen: false` does).
- Start rule: once per page load, when the server says unseen AND the tour's FIRST step's element is on the screen
  (each role's first Stores screen), after the page has settled (450 ms without DOM change: the data is in). It plays the
  steps whose elements are present. "Show me the walkthrough again" replays here, or navigates to the tour's `home`.
- Stores registry: `apps/web/src/components/stores/stores-guide-data.ts` (tours per role: manager, storekeeper (the board's
  five), ward, hod, porter, guard; help per screen id) + `apps/web/src/components/stores/stores-guide.tsx` (`storesTourRole` from grants, first match:
  masters, stock.issue, indents.approve, shelf.*, carry, gatepass.scan; `StoresGuideFrame`, `StoresHelp`, `StoresTitleRow`).
  Strings `stores.guide.tour.<role>.<step>` and `stores.guide.help.<screen>` (w1–w4 drawn English · Hindi).
  `StoresScreen` wraps every docked screen; Today, Stock and the tower's wall wrap themselves. The bulk screen keeps its
  own "?" (#1165). The buying desks (R4) and R3's screens get their "?" in pass 2.
- `data-tour` ids: `today-list`, `today-chip-<kind>`, `today-row-<kind>` (first of each kind), `today-setup`,
  `stores-dock`, `help-button`, `stores-links`, `stores-link-<last path part>`, `stores-my-shelves`, `approve-list`,
  `approve-card`, `porter-list`, `porter-scan`, `porter-type`, `gate-title`, `gate-scan`, `gate-type`, `stock-list`.
  R3 adds `stores-receive-goods` (the storekeeper's step 5 already prefers it).
- Plain words (D9): the board's glossary in every `stores.*` / `nav.stores*` string, both languages; the scan is the
  acceptance test. Four English strings stay, pinned by approved tests: `stores.gate.typeLast4` (#1119, #1114),
  `stores.assets.tab.condemnation` (#1114 D20), `stores.buying.tab.rfqs` / `tab.awards` (#1115 D19); their Hindi follows
  the glossary. Home links (`apps/web/src/lib/stores-links.ts`) read as the menu rows. Server notice titles (S2a's locked "Indent to
  approve") are outside the locale scan.
- Pass 2 (after R3/R4 joined): help, empty states and ids on Requests (`requests-list`), Receive goods (`goods-lines`),
  Counts (`counts-list`) and Buying (`buy-list`, `buy-new`); Today's "+ Receive goods" is `stores-receive-goods`. The
  Requests drawer's "Start picking" (state toPick + `materials.stock.issue`) claims and opens `/stores/pick?ticket=`.
  Today: goods-arriving rows open `/stores/receive-goods?po=` (the order filled once, never over another saved draft);
  count-due rows open `/stores/counts`. Menu (D1, coordinator's ruling): the To pick row before Requests carries
  `notWith: stores.masters.manage`, a second To pick row after Requests is the manager's (the shell keeps the first per path).
- D7: `StoresScreen` stamps `.pp stores-frame` + `data-lang` (paper-and-pine for every docked screen; the wall wears `.pp`
  too). `apps/web/src/components/stores/stores-find.tsx` `StoresFind` = the search box on screens with no list search of
  their own (in `StoresTitleRow` by default; typing or `/` opens F8's Stores finder). `stores-frame.css`: 44 px phone
  targets with !important (older screens set min-height inline). TRAP: R4's `.pp:has(> .bu)` rules now go through
  `> .gd-frame > .gd-work >`; any new `.pp:has(> x)` rule on a framed screen must too.

## 10p. The redesign, phase 2 slice R6: the ward and department screens (#1154; surfaces only, no server change)
- My shelf (`/stores/shelf/$shelfId`, and a department person's `/stores`: one shelf opens it, several list first,
  `apps/web/src/screens/stores-shelf.tsx` `MyShelfHome`), Arriving (`/stores/receive`, `apps/web/src/screens/stores-arriving.tsx`), Ask for stock (`/stores/topup` and My
  shelf's pinned button, `apps/web/src/screens/stores-topup.tsx` `AskForStock`), Service to confirm (`apps/web/src/screens/stores-services.tsx`), To approve
  (`apps/web/src/screens/stores-approve.tsx`) — the board's Shelf.dc.html in `stores-ward.css` (`.pp.swd` on the root) with the shared pieces in
  `apps/web/src/screens/stores-ward-kit.tsx`. `apps/web/src/screens/stores-tickets.tsx` re-exports `StoresApprove` / `StoresReceive` (their old import path).
- Reads beside the old ones, all existing: My shelf names the arriving request and porter from `tickets/to-receive` (matched by
  transfer) and "Out · asked" from `shelves/:id/tickets`; Arriving's minutes come from each of my shelves' `arriving[].issuedAt`.
- DECIDED: "Count due" = not counted at that shelf in 30 days (a shelf check's `lastCheckAt`), never-counted included.
  Ask for stock: the planner's draft for the shelf, else the shelf's reorder draft; sent as the planner's Send only when the
  draft goes exactly as drawn (every line ticked, nothing added, Routine; quantities may change), otherwise as the shelf's
  own `raiseTicket` (the planner's draft stays until the night withdraws it). "Add to it" for a request waiting for the HOD
  is offered on the reorder path only (as before). To approve shows no money (no read carries it); "Over budget" is a word.
  Service to confirm: "Less was done" is the engine's short (quantity + one-line why); there is no query act.
- Locked words kept (approved tests read them): Arriving's primary "Confirm", "Accept" / "Short" / "Wrong", the row on one
  line inline (#1112 D24, #1154 D10 job 5); Ask's "Send" / "Sent" (#1117 D14); the shelf row's inline nowrap and "Used"
  (#1111 D20). The rows keep the inline style; `stores-ward.css` lets the name wrap inside it.
- Tours: ward `shelf-list` / `shelf-ask` / `shelf-arriving` (old ids as fallbacks), HOD `approve-list` / `approve-title`.

## 10q. The redesign, phase 2 slice R7: the store floor (#1154; `floor.ts`, `floor.controller.ts`; surfaces + two reads)
- Two READS, no write, no migration (`floor.ts`, controller `floor.controller.ts`, its own class like `goods-in.controller.ts`):
  `GET tickets/:indentId/pick` = `pickList` (per line what the supplying store can issue now — materials' `sellableBatchesByItem`,
  the same "available" and FEFO order `issueIndent` takes — at most 3 batches + `batchCount`; gate = `keepsStore`, as the claim);
  `GET custody/done-today` = `porterDoneToday` (the reader's own carrier legs whose next hand-off or receipt is since IST midnight:
  delivered / handed_on / taken_over / brought_back, with who and minutes carried; legs looked up one day back). Wire types
  `packages/contracts/src/stores-floor.ts`; web client `apps/web/src/lib/stores-floor-api.ts`. Every act is the S2a/S2b/S2c intent it was.
- Web (each screen its own file; `apps/web/src/screens/stores-tickets.tsx` re-exports `StoresPick`, `StoresTicketTimeline`, `StoresPorter` because the
  routes and the locked D6 test import them from there): `apps/web/src/screens/stores-pick.tsx` (To pick = Pick.dc.html: chips To pick ·
  Urgent · I am picking · Packed, waiting for porter (request board, `stores.tower.read`) · Night store; rows emergency → urgent →
  routine, oldest first; the pick drawer: lines by item code (no bin master exists: DECIDED, the code orders the walk), the oldest
  batch named when there are two or more, a send box capped at min(approved, available), one sentence per short line, "Issue" (the
  locked D10 name; " and print slip" is aria-hidden) prints the slip as before, then "Hand to porter (scan)" shows the request's QR
  (the slip's own payload, the indent number) + its last 4 on screen, "Stop picking" only closes: there is NO release intent, the
  claim lapses at `lapsesAt` (said in a sentence); To take back and Late scans below the list, one tap each),
  `apps/web/src/screens/stores-porter.tsx` (In my hands, phone-first like Shelf.dc.html: Scan to take — the lookup says take or hand_over; "Hand over"
  shows the bag's QR for the next porter; Done today), `apps/web/src/screens/stores-gate.tsx` (Gate: opens on the camera (#1119 D6), the typed number in
  its own card with a hint, a failed camera is a red LINE there and the Scan button retries; the pass card names to whom / from /
  raised by / due back. Gate passes: search, chips All · Out now · Due back today · Overdue · Returned · Non-returnable, column heads,
  drawer per pass (items, the gate's scans, Print pass, Close pass before it leaves), New pass as a drawer with labels above),
  `apps/web/src/screens/stores-request-page.tsx` (`/stores/tickets/$indentId`: the Requests drawer's courier timeline and lines from
  `apps/web/src/screens/stores-courier.tsx` (shared with `apps/web/src/screens/stores-requests.tsx`), then every step in full; times IST 24 h as the drawer's; no h1 while
  loading — the locked D6 test reads the first h1). Pure half: `apps/web/src/screens/stores-floor-model.ts`; styles `apps/web/src/screens/stores-floor.css` (`.pk-*`, `.flr`,
  `.gp-*`, `.rq-*`; `.flrw` sticks a drawer's foot 46 px above the Stores agent on a desk).
- `data-tour` ids added: `pick-list`, `pick-row`, `pick-drawer`, `pick-porter`, `pick-chip-packed`, `passes-list` (storekeeper steps 3–4
  also stand on To pick). Locale: `stores.floor.*` (one line after `stores.gate`, en/hi); `stores.guide.help.porter.s1b` names "Scan to take".

## 10r. The redesign, phase 2 slice R8: Setup (#1154; board `Setup.dc.html`; surfaces only)
- Web `/stores/setup` is `apps/web/src/screens/stores-setup.tsx` (+ `apps/web/src/screens/stores-setup-drawers.tsx`, `apps/web/src/screens/stores-setup-model.ts`, `apps/web/src/screens/stores-setup.css`);
  `apps/web/src/screens/stores-desk.tsx` re-exports `StoresSetup` so `apps/web/src/router.tsx` did not move. Lists are Stock's `.stw` (search, chips, rows); drawers
  are the Users screen's `.au-drawer wide` (`apps/web/src/screens/admin-users.css`, `CloseIcon`). Tabs keep R1's `?tab=` keys (`items`, `categories`,
  `stores`, `shelves`, `par`, `requests`); `?q=` opens Items filtered. Default tab is Items (the board's).
- Items chips: "No usual stock" = kept as counted stock with no usual stock at the CENTRAL store (`GET stores/stock`, as Stock
  reads it; refused ⇒ the chip and column are left out). "Possible duplicates" = the merge agent's own pairs (`GET
  pharmacy/office/items`, `materials.items.merge`; without it, no chip). Tab "Usual stock N" counts the central store's lines.
- Item drawer: group / how it is kept / other names → `POST stores/items/:id` (`updateStoresItem`, an act each); name and
  "Stop using" / "Use again" → materials `PATCH /materials/items/:id` (`materials.items.manage`); usual stock per store →
  `POST stores/par`; "Merge into another item" → the existing item merge (preview, raise for the MS's approval, Merge now).
- "+ New item": the name goes to `POST stores/bulk/match` (`matchDocumentNames`: matched / near `similarNames` ⇒ the gold
  "looks like" card; new ⇒ group, unit, kept-as, type, code filled into boxes nobody typed in). Save = `POST stores/items`;
  from an ask it also answers it `created`. "Type" (class) is shown though the board omits it: `class` is required.
- Usual stock: ONE table per store or shelf (`GET stores/stock?store=` or `GET stores/shelves/:id`), edited in place, saved
  together as one `POST stores/par` per changed line (a refused line keeps its typing and shows the server's reason).
  "Suggestions" embeds `apps/web/src/screens/stores-par.tsx` `ParSuggestionsList`; `/stores/par` still renders it in its own page.
- New item asks read `requestedByName` and `departmentName` (added to `listNewItemRequests`, a read). "Decline" is NOT
  built: `stores_item_requests` CHECKs status in (open, created, use_existing) with a resolved item, so it owes a migration.
- Help: `setup` (Items) + `setupGroups|Stores|Shelves|Usual|Asks`; the "?" follows the open tab. Tour ids `setup-tabs`,
  `setup-new`, `setup-bulk`, `setup-list`, `setup-usual`; the manager tour's `setup` step also points at `setup-tabs` and a new
  `items` step at `setup-new` (both skipped on Today).

## 10s. The redesign, slice R10: the paying desk and the control tower (#1154 phase 2; surfaces only)
- `/stores/pay` is the board's Paying artboard: `apps/web/src/screens/stores-pay.tsx` (+ `-drawer`, `-model`, `-parts`, `.css`;
  `apps/web/src/router.tsx` points the route at `StoresPayDesk`). One list (no chip = the open book: bills, then deliveries to book), chips To
  book · On hold · Due in 5 days (daysLeft ≤ 5, overdue too) · Ready to pay · Payment runs · Paid this month (IST month), "Show"
  Stores / pharmacy, a drawer per record. Runs and payments are records in the list; Exports, MSME, tax tables and settings,
  flags and the desk BY STEP are views (header button and More). `?bill=` opens that bill, `?run=` the owner's sheet, `?tab=`
  the chip or view it was, `?flags=1` the flags.
- The old desk stays as the "by step" view: `apps/web/src/screens/stores-paying.tsx` `PayingBySteps` (spec #1116's locked D9 reads its six tabs;
  `StoresPaying` frames it alone, as D9/D10 render it). Both draw `apps/web/src/screens/stores-pay-parts.tsx` (AuthoriseSheet, RecordPayment,
  BookBill), so neither can drift.
- Reads (read-only, R10): the desk's `toBook[]` and `due[]` carry `source` (Stores / pharmacy / both: a Stores line is a
  service or a tracked non-drug item, `holds.ts`'s rule) plus `invoiceNo` / `poNo` (optional on the wire for S6a's fixtures).
  `GET /stores/pay/bills/:billId` = `paying-reads.ts` `payingBill`: materials' bill view (each line mismatch as numbers, received
  not billed), GST total and rates, TDS (booked, or "no signed table"), the bank state (`vendors.bank` + `first_payment_allowed_at`,
  the facts the KYC and cooling-off rules read), the S6a hold view, the open run carrying it.
- "Add to a run" = materials' own run acts: the open draft's lines plus this bill at what it owes (`PATCH /materials/payment-runs/:id`),
  else a new draft (`POST /materials/payment-runs`); materials refuses a held bill. TRAP fixed: `apps/web/src/lib/paying-api.ts` `runVendors` read
  `.vendors` off `{ run }` (Record payment found no suppliers).
- Tower (`apps/web/src/screens/stores-tower.tsx`, `stores.css` `.stores-tower`): the house look (paper, white panels, pills: gold attention, red out,
  pine done); every request card and a request's red card open `/stores/requests?r=`; a lane draws only the cards that fit
  (measured after drawing, the "+N more" room kept). Clock and number words are plain (`stores.tower.clock.*`, `n.*`).

## 10t. Receive goods, filled from the bill (#1166, decision 0110; `bill-read.ts`, `bill-read.controller.ts`)
- One table, `stores_bill_reads` (migration 0253 in the lane; renumbered at merge): `sources` (name, kind photo/pdf/sheet,
  sha, state, failure, `pageKind`, the page's own header; a photo's or PDF's bytes in the document store under
  `stores-bill/YYYY/MM/<read>/<source>.<jpg|png|pdf>`), `header` (bill no., bill date, supplier as printed, taxable, GST,
  total; each nullable; each field from the first page that printed it, `doc-reader.ts` `mergeDocHeaders`), `lines` (as
  read; `pickedItemId` set at Save), `grn_id` (unique: one reading, one receipt), `draft_bill_id`, `draft_outcome`
  (`made` / `no_bill_number` / `duplicate_bill` / `bill_invalid` / `not_a_bill`), `draft_code`. Matching is NOT stored:
  `viewOf` matches on every read, `preferItemIds` = the PO's items. The view adds `items` (dated, last cost) for the form.
- The reader (`doc-reader.ts`) now asks each page for its `header` too (JSON schema + `pageReply` zod; a reply without one
  reads as none, so bulk add is unchanged); `billDateOf` reads Indian day-first dates. A register page's header is dropped.
- Routes `/stores/bill-reads`: `setup`, start (with an optional sheet), `:id/pages`, `:id/read`, `:id/sheet` carry
  `materials.grn.capture` (Receive goods' own grant); `GET :id` and the page image are unguarded at the route and asked
  inside (`mayRead`: the maker, or `stores.grn.qc`). Only the maker adds to a reading (`not_your_read`), and only until it
  feeds a receipt (`bill_read_used`). Refusals before any call: `vision_off` / `agent_paused` / `vision_cap` (ledger intent
  `stores.bill_read`, one `copilot_asks` row per page). A PDF (≤ 700 KB) is read whole as one page; its lines carry no box.
- Save: `receiveGoods` input gains `billReadId` and per line `billLineId`; `linkBillRead` runs in receiveGoods' own tx after
  the capture act (a refusal anywhere rolls the link back). Nothing else in receiveGoods changed.
- Post: `postStoresGrn` calls `draftBillFromRead` AFTER its tx commits. It never throws (logs and returns null). No bill no.
  → `not_a_bill` when the pages were delivery notes, else `no_bill_number`; no date → `bill_invalid`/`no_bill_date`; else
  materials `billDraftFromGrn` (the accepted lines) with the read's rate where the bill's unit is the line's unit
  (`normalUnit`), the read's GST, then `createSupplierBill` (draft, `source: "agent"`, note "Drafted from the bill photo at
  receipt <no>") AS THE POSTER. TRAP: both materials calls ask `materials.bills.manage` of the poster; a poster without it
  (biomedical, a department nominee) gets `bill_invalid`/`permission_denied` and accounts is told (the materials head, the
  usual poster, holds it). The draft is never the booked bill (see the desk below), so the poster never becomes a
  bill's booker for S6a's "never the booker" release rule. Not `made` → one notice per `materials.bills.manage` holder, kind `stores.bill_not_drafted`,
  refType `stores_bill_read` (bell → `/stores/pay`).
- Paying desk: a draft bill hides its GRN from materials `unbilledGrns`, so `paying-reads.ts` adds `draftedBillsToBook`
  rows to `toBook` (kind `grn`, `invoiceNo` = the photo's number, `drafted: { billId, billNo }`), and `paying-book.ts`
  `deskDraft` prefills from that draft. Booking CANCELS the photo draft ("replaced by the bill booked from it at <GRN no>")
  and creates the officer's own bill in ONE tx (materials' acts take the tx as their db and nest as savepoints), then
  match/accept as before: the booked bill's `created_by` is the officer, so `holds.ts` `own_bill` bars the officer, not
  the poster. `draftedBillOf` / `draftedBillsToBook` read only a bill still `draft`; `draft_bill_id` keeps naming the
  cancelled photo draft as history.
- Web: `apps/web/src/screens/stores-goods-in.tsx` (the strip, fill, Same as bill, All match, loose lines), `apps/web/src/screens/stores-goods-bill.tsx`
  (strip, crop, confirm list, page URLs), `apps/web/src/screens/stores-goods-bill-model.ts` (`fillFromBill`: counted is never touched),
  `apps/web/src/lib/stores-files.ts` (sheet/photo/PDF reading in the browser, copied from bulk add). Photo reading off/paused/
  capped: the photo button is disabled and a photo or PDF chosen anyway is not sent; sheets still work.

## 11. Not built here
The end-of-shift red card (needs a shift end from attendance); an offline scan queue (native
staff app); choosing which porter to send; purchasing (S5). S4 leaves: a regulated unit's transfer to another
SITE (no sites yet), PDF/print of the removals export (CSV + screen only). S5 leaves: splitting one request line
across groups; the buyer's chat intents (locked S3 D7 pin). S6 leaves: PAYING an equipment advance (a bill-less payable
needs `supplier_payments.run_id` and run lines' `bill_id` nullable in materials' pharmacy-live payment run — outside S6c,
which touches no pharmacy file); auditor chat intents (locked S3 D7 pin); a document UPLOAD for the CA's tables and
certificates (a reference is typed; there is no document store on this path); per bed-day use (IPD not on production).
