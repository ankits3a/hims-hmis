---
issue: 1166
status: built
approved: 2026-12-16
---
# SPEC — Stores Receive goods: fill the lines from a photo of the bill or the supplier's sheet (#1166) — APPROVED by owner 2026-12-16

Owner, 2026-12-08 (#1166): receiving should read the supplier's bill instead of retyping it. Owner answers, 2026-12-11:
(a) "Counted" is never pre-filled from the bill; (b) the same photo also drafts the supplier bill for accounts
(decision 0110). Owner, 2026-12-16: "#1166 approved".
Builds on: the bill reader `stores/doc-reader.ts` (`readDocuments`, `matchDocumentLines`, `preferItemIds`), Receive goods
`stores/goods-in.ts` `receiveGoods` (materials `captureGrn`, second person QC/post), materials `createSupplierBill` (draft),
decision 0106 (supplier bills and delivery notes may be read by the lab-slip vision provider on 0082 terms, inside the
0064 daily AI cap). The board's Receive goods artboard already draws the "Fill from the bill" strip.

1. Receive goods gets **Fill from the bill**: take photos (several pages), or choose a photo, PDF or sheet (CSV/XLSX).
2. The reader returns lines and the bill's header (supplier, bill number, bill date, GST totals). Each line is matched to
   the chosen PO's items first, then the item master; nothing about the supplier goes to the model.
3. Each line fills item, billed quantity, unit, rate, batch and expiry. Green = matched, gold = "pick the item", red =
   unreadable, each with the crop of the page it came from. **"Counted" stays empty** (owner a).
4. The storekeeper confirms per line with **Same as bill** (counted = billed) or types the count; **All match the bill**
   first lists every line and quantity it will confirm. Short, excess and damaged work as today.
5. Nothing is saved before Save. Save is `receiveGoods` unchanged: the 2 % price check, the PO approver/receiver pair and
   the second person's QC and post all stand.
6. The photo and the header travel with the receipt (the hospital's own storage, as bulk add keeps its pages). **When the
   receipt posts**, one draft supplier bill is made from the photo's bill number, date, rates and GST for the receipt's
   accepted lines (owner b; materials bills only a posted receipt). It waits in the Paying desk's To book; accounts checks
   and books it. The draft is never booked, held or paid by the reader.
7. A delivery note, or a photo with no readable bill number, drafts no bill. A bill number already used for that
   supplier this year drafts none and tells accounts why (the existing duplicate check).
8. With the reader off, paused or over the daily cap, one line says so before any call; typed entry works as today.

DECIDED (standard practice, not money rules): the draft is made at post, not at capture; a bill rate that differs from
the PO is left to the existing three-way match on the Paying desk; who may use the strip = whoever may Receive goods.

## Done means
- D1 A bill photo against a PO fills one review line per billed line, matched to the PO's items where named, each with
  its source crop.
- D2 The reader never fills "Counted"; Same as bill fills one line; All match the bill shows every line and quantity
  before it confirms them.
- D3 Nothing is written before Save, and Save goes through `receiveGoods` with every existing check unchanged.
- D4 When that receipt posts, exactly one draft supplier bill exists for it, carrying the bill number, date and line
  rates read from the photo, listed in the Paying desk's To book; nothing is booked or paid by it.
- D5 A delivery note or an unreadable bill number makes no draft bill; a bill number already used for that supplier
  makes none and says why.
- D6 With the vision provider off or over the daily cap, one line says so before any call, and typed entry still saves.
- D7 The strip and review lines are usable at 1366 and 390, Hindi and English, touch targets ≥ 44 px.

## Build slices
One lane, one PR. A migration only if the receipt must carry the photo and header (a column or a side table; numbered
at merge). Acceptance tests `spec #1166 D1`..`D7` red first.

## As built
- Table `stores_bill_reads` (migration `0253_stores_bill_reads`, renumbered at merge): the reading's files (photos and PDFs
  in the document store under `stores-bill/YYYY/MM/<read>/<source>`), the bill's header and lines as read, the receipt it
  went with (`grn_id`, unique), and the draft bill and its outcome. Lines are matched on every read, the order's items first.
- Server: `apps/core/src/modules/stores/bill-read.ts` (+ `bill-read.controller.ts`); the reader asks each page for the
  bill's header (`doc-reader.ts`); `receiveGoods` takes `billReadId` (and each line's `billLineId`) and links the reading in
  its own transaction; `postStoresGrn` drafts the bill after the post commits (`draftBillFromRead`, never throws); the
  paying desk lists that draft in To book; booking it cancels the photo draft and enters the officer's own bill from
  the confirmed lines in one transaction, so the bill's booker is who booked it (`paying-reads.ts`, `paying-book.ts`).
- Routes: `GET /stores/bill-reads/setup`, `POST /stores/bill-reads`, `GET /stores/bill-reads/:id`,
  `POST /stores/bill-reads/:id/pages`, `POST /stores/bill-reads/:id/read`, `POST /stores/bill-reads/:id/sheet`,
  `GET /stores/bill-reads/:id/pages/:sourceId/image`. Ledger intent `stores.bill_read`.
- Web: `apps/web/src/screens/stores-goods-in.tsx`, `apps/web/src/screens/stores-goods-bill.tsx`, `apps/web/src/screens/stores-goods-bill-model.ts`,
  `apps/web/src/lib/stores-files.ts`; strings under `stores.goodsIn.bill.*` in English and Hindi.
- DECIDED in the build: the draft is made in the poster's name (materials asks `materials.bills.manage` of them; a poster
  without it gets no draft and accounts is told why); a PDF is read whole as one page, without crops; a bill rate is taken
  only where the bill's unit is the line's unit, else the order's rate stands for the three-way match.
