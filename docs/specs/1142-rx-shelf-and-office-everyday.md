---
issue: 1142
status: built
approved: 2026-11-29
---
# SPEC — The OPD shelf first in the doctor's search; everyday pages first in the pharmacy office (#1142)

Status: APPROVED 2026-11-29. The owner asked for this spec and its build in one instruction ("write spec and then
build"), with the defaults below. BUILT 2026-11-29 as specified.

## What

**1. The doctor's medicine search knows the OPD pharmacy's shelf.** Doctors search one drug register, by brand or by
salt. Medicines the OPD pharmacy can sell today now come first in the list. Each row carries one mark: **In stock**,
**Low stock**, **Out of stock** or **Not stocked**. After a pick, the consult screen works as it does today: the line
shows its count, and at zero the "Use / Keep" card offers a stocked medicine with the same composition (owner ruling
2026-09-23).

**2. The pharmacy office opens on the everyday pages.** The header shows Today, then **Stock in**, **Item master**,
**Reorder** and **H1 register**, then **More**. More lists all 33 pages, the everyday four included, in their seven
groups.

## Decisions (DECIDED, standard practice; no money or law in them)

- The shelf is the OPD pharmacy store, the store the dispensing desk sells from. It holds that store's drug items that
  are on sale. A medicine's stock is what that store can sell now: on hand, minus held and frozen stock, from unexpired
  batches only. The rule is the one the line's count already uses (`stockForDoctor`).
- **Low stock** means sellable stock is above zero and at or below the reorder level set for that store. An item with no
  reorder level is never Low.
- The list shows the mark in words, in English and Hindi. It never shows a count or a price.
- Order: rows the shelf can sell (In stock, Low stock) come first, in the search's own order. All other rows follow in
  the same order as before. A shelf medicine whose name, strength or salt holds every typed word joins the list even when
  the catalogue's top rows missed it. Schedule X never joins. The list stays at 10 rows, and a nickname row is never
  cut.
- When the pharmacy is not open (no OPD pharmacy store, or no medicine on sale), there are no marks and the order is
  exactly as before. This is the same "unknown is not zero" rule the line's count uses.
- Nothing is picked for the doctor. Free typing, the safety checks and the nickname behaviour are unchanged. The
  pharmacy's and the formulary office's own searches do not change.
- The phone consult gets the new order now, from the same server search. Its marks come with the next app build
  (separate issue).
- Office: each page shows only to a person who holds its grant, as today. Grants, page addresses, old bookmarks and the
  Today list do not change. The side keys (B, Y, R, S, I, L, P) open More at that group. On a phone, the Menu lists the
  everyday pages first, then the groups.

## Done means

- **D1** For a prescribing search, the medicines the OPD shelf can sell come first. A shelf medicine that matches only by
  salt, and that the catalogue's own top rows missed, is in the list.
- **D2** Each row of a prescribing search carries its mark: In stock, Low stock (above zero, at or below the store's
  reorder level), Out of stock (on the shelf, none sellable) or Not stocked.
- **D3** The doctor's drug field shows each row's mark in words and shows no count and no price.
- **D4** When the pharmacy is not open, the prescribing search answers exactly as before, with no marks. A search without
  the prescribing flag never carries marks.
- **D5** The pharmacy office header shows Today and the everyday pages the person holds, then More. More lists every page
  the person holds, in its group. An old address such as `/materials/grn` still opens its page.
