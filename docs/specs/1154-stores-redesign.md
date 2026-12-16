---
issue: 1154
status: built
approved: 2026-12-10
---
# SPEC — Stores redesign: the OPD/Users look, a job-based Stores menu, and onboarding (#1154) — APPROVED by owner 2026-12-10

Owner, 2026-12-07: the UX team and the store manager found the Stores screens out of line with the live OPD UI, hard to
learn, and the navigation scattered. Audit: findings page NfB3KMg6wC33c5ahSVWL1v; board 5jFiBsZYYhVWHrxmhLYuAW
(8 artboards). Engine, rules and data stay as built (decisions 0099, 0101, 0102); this changes surfaces only, plus two
reads the screens need (central-store stock, Stores entries in F8).

Owner, 2026-12-10: "Go ahead and get the new design in production" (the board, 9 artboards incl. Add items in bulk,
and this spec). DECIDED (standard practice, owner did not rule): store counter = desktop at 1366/1920 with a USB barcode scanner that
types like a keyboard and an A4 printer for slips; walkthrough + "?" help + printed card first, practice store later
(own issue); each person's language choice applies as today (हिन्दी toggle), every new string in both.

1. **One Stores menu group** in the top bar (beside OPD and Pharmacy), filtered by role, first entry "what needs me now".
   As built and ruled (coordinator 2026-12-10, standard practice; the seeded roles' grants): manager Today·Requests·To
   pick·Stock·Receive goods·Counts·Buying·Assets·Gate passes·Setup (the seeded materials head issues stock, so To pick
   stays); storekeeper Today·To pick·Requests·Stock·Receive goods·Counts·Gate passes (To pick second: D2); department My
   shelf·Ask for stock·Arriving·Service to confirm·Buying ("Used today" and "Count" are on My shelf); HOD To approve·My
   shelf·Service to confirm·Buying (Ask to buy is in Buying); porter In my hands; guard Gate; the tower's other readers
   (owner, superintendent, duty manager, night store) also see Requests (oversight) beside the Control tower. Paying desk
   moves under Billing. No Stores row under Admin.
2. **Every Stores screen uses the house frame and the Users pattern**: `PaperScreen`, search first (`/`), chips with live
   counts, one compact list, one side drawer per record holding its actions, "+ New" drawer, `SubmitButton`, `AgentDock`.
3. **Today** (manager, storekeeper): one work list across requests, stuck, running low, arriving goods, counts due, holds,
   with the setup checklist until done.
4. **Stock**: every item with on hand at the central store, at departments and on the way; drawer = where it is, last
   moves (who gave, who got), usual stock min–max. New read: central-store stock by item.
5. **Requests**: one number format ("Request 0019") everywhere; drawer = courier-style timeline (asked, approved,
   picked, given to porter, on the way with minutes, received) + asked/sent lines + print slip.
6. **Receive goods and Counts inside Stores**, for the central store and Stores places only; pharmacy screens unchanged.
7. **Buying**: one screen, one line per purchase through 7 steps (asked → billed), drawer per purchase; the two buying
   menus become one.
8. **Plain words**: the glossary on the board replaces system words on every Stores screen, both languages.
8b. **The dock is named for the module**: on Stores screens the agent bar reads "STORES AGENT" (board), in both languages.
9. **Onboarding**: per-role walkthrough (4–6 steps, skip, replay from "?", remembered per user on the server); a "?" help
   panel on every Stores screen (purpose, 3 steps, words, ask the agent); empty states that name the next action; field
   labels above boxes with units; F8 finds items, requests, gate passes and asset tags; one-page printable card per role.
   The walkthrough and help panel are shared components any module can use.

## Done means
- D1 For each role, the menu contains exactly the Stores entries in item 1, in that order, and none under Admin.
- D2 A storekeeper with only Stores grants lands on Today and reaches To pick in one tap from any Stores screen.
- D3 Central-store stock by item returns on hand at the central store, at departments and in transit, and the sums
  match the ledger.
- D4 Receive goods and Counts offer the central store and never a pharmacy store; pharmacy GRN and counts behave as before.
- D5 F8 returns an item by name, a request by its 4 digits, a gate pass by number and an asset by tag.
- D6 One request number format appears on every Stores screen, slip and notice.
- D7 Every Stores route renders inside `PaperScreen` with a search box, at 1920, 1366 and 390 with no clipped text,
  no horizontal scroll, and touch targets ≥ 44 px on phone (browser walk evidence).
- D8 A first sign-in to a Stores screen starts that role's walkthrough once; skip or finish is remembered per user;
  "?" replays it.
- D9 No glossary "old word" appears in any Stores string, English or Hindi (locale scan).
- D10 The eight audit jobs each take no more screens than the board's target, asserted as route walks (see the
  findings page's job table); the store manager's before/after timing on staging is recorded on #1154 by the owner.

## Build slices (stacked PRs, one migration at most each, merged in order)
- R1 menu group + role filtering + Setup + Paying under Billing + STORES AGENT name + F8 Stores entities + one request
  number format (D5, D6); entries appear as their screens land. R2 Today + Stock + central-store stock read (D2, D3). R3 Requests drawer timeline +
  Receive goods and Counts inside Stores (D4). R4 Buying as one screen. R5 walkthrough + "?" help + empty states +
  plain words + every-route frame check + the full menu per role (D1, D7, D8, D9, D10); R5 sets `status: built`.

## As built (2026-12-10, stack R1–R5: #1171, #1172, #1173, #1174, #1176)
- D1 `apps/web/src/screens/acceptance/stores-redesign-r5-menus-frame-1154.test.tsx` (the menus above, seeded grants).
- D2/D3 R2 (`stores-redesign-r2-1154`, web and core); D4 R3 (`stores-redesign-d4-1154`); D5/D6 R1 (`stores-redesign-1154`).
- D7 the frame half in the same file as D1 (every Stores route: paper-and-pine frame, a search box, the Stores agent);
  the widths half is the browser walk at 1920/1366/390 (shots and metrics in the PR #1176 body).
- D8/D9 `stores-redesign-r5-1154` (web) and the server half (core): a walkthrough is a one-time notice in
  `copilot_notice_acks` (`GET`/`POST /copilot/notice?key=`, no migration). D9 keeps four English strings pinned word for
  word by approved acceptance tests (#1119, #1114 D20, #1115 D19), listed in the test.
- D10 `stores-redesign-d10-1154` (route walks of the eight jobs). The store manager's before/after timing on staging is
  the owner's to record on #1154.

## Out of scope
Engine rules, money rules, migrations beyond the two reads, the practice store, the native phone app screens.
