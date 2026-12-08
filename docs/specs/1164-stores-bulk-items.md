---
issue: 1164
status: built
approved: 2026-12-08
---
# SPEC — Stores: add items in bulk from photos or any spreadsheet, read by the agent, confirmed by a person (#1164) — APPROVED by owner 2026-12-08

Owner, 2026-12-08: "making the user able to upload bulk stock item either through photo or through spreadsheet. When
adding through pictures, we will have to use vision API … our operating system should be smart and agentic and it
should be user friendly."

Builds on: `importStoresItems` (stores/items.ts; row checks, duplicate check `similarNames`, dry run, refusals by row);
the lab slip reader (lab/slip-reader.ts; Gemini paid tier, OpenRouter fallback with data_collection deny, decision 0082).

Ruled 2026-12-08 ("Go ahead with your recommendations", decision 0106): Q1 photos are stock register pages and
supplier bills/delivery notes (item-label photos later, own issue); Q2 items and opening quantities into a chosen store;
Q3 Gemini paid tier as for lab slips (0082 terms), cost inside the 0064 daily AI cap; Q4 the store manager uploads, a
second person signs opening quantities; Q5 any sheet layout, plus a template to download.

1. One screen "Add items in bulk" (Stores › Setup and the Today setup checklist): phone camera (several pages), photo
   upload, or Excel/CSV drop.
2. Photos: one vision call per page returns lines (name, unit, quantity, rate, batch/expiry where printed) with a box
   per line; nothing else about the page is kept beyond the image in the hospital's own storage.
3. Sheets: the agent maps columns by header and sample values; asks only for columns it cannot place.
4. Every line is matched: existing item / likely duplicate (similarNames) / new with a suggested category and track mode.
5. Review table: green matched, gold new or unsure, red unreadable; source crop per line; edit in place; untick; Save.
6. Save creates items through `importStoresItems` (same checks) and, when quantities are present, an opening count for
   the chosen store that a second person signs before stock posts. One audit event per batch with the source files.
7. Agent never saves on its own; a failed or slow vision call leaves the sheet path and manual entry working.

## Done means
- D1 A sheet with unknown headers maps name/unit/quantity by itself, or asks for exactly the columns it cannot place.
- D2 A register photo returns one review line per written line, each with its source box.
- D3 A line naming an existing item (or an alias, or a near spelling) is shown as matched, never created twice.
- D4 Nothing is created before Save; Save creates exactly the ticked lines, through the same checks as the import.
- D5 Opening quantities post only after a second person signs; the uploader cannot sign.
- D6 With the vision provider down, photos say so in one line and sheets still work.
- D7 Vision spend is counted in the daily AI cap; a batch over the remaining cap is refused before any call.
- D8 Review table usable at 1366 and 390, Hindi and English, touch targets ≥ 44 px.

## As built (2026-12-08, PR for #1164)
- Screen `/stores/bulk` ("Add items in bulk"), reached from Stores › Items; the storekeeper signs on the same screen from
  the notice. Sheets are read in the browser (CSV, Excel .xlsx); photos are read on the server, one call per page.
- The store's opening stays once per store (the `openStore` rule): a batch can collect pages over several days and is
  saved once; a store already opened refuses the quantities ("receive more through a GRN").
- The signer is the store's keeper or the materials head, never the person who uploaded or confirmed the batch.
- Each batch ends with one audit event naming its files, who confirmed and who signed (or sent it back, or discarded it).
- Vision spend is written to the copilot's ledger, so the daily AI limit sees it; photo reading uses the lab slip's
  provider settings (no new configuration).
