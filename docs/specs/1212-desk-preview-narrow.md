---
issue: 1212
status: built
approved: 2026-12-16
---
# SPEC — Desk One: search preview on narrow screens, and guardian relation wording (#1212)

Status: APPROVED 2026-12-16 by the owner ("do the needful" for the open items of #1208), with the defaults below.
Built 2026-12-16: `InlinePreview` under a tapped row on the narrow desk (one data hook shared with the rail preview) and `guardianRelationLabel` for every relation; D1, D2 and D6 were red first, D3, D4 and D5 already held.

## What

#1208 put a preview of the selected search row in Desk One's left column. On the narrow (phone-width) layout that
column appears only once someone is held, so the preview never shows there. Separately, a guardian relation with
no translation prints raw and in lowercase ("son") in the search rows, the preview and the opened file.

## Decisions

- DECIDED: on the narrow layout the preview opens **directly under the selected row**, inside the result list. It
  shows the same data as the wide preview and nothing else. Only one row is open at a time.
- DECIDED: on the narrow layout no row is opened by default. A tap on a row opens its preview; a tap on the open
  row closes it. "this is them" stays on every row and still opens the file in one tap.
- DECIDED: the open preview does not repeat what the row already says (name, UHID, age, gender, phone, guardian).
  It adds address, last 3 visits, next appointment, dues and credit. Screen space on a phone is the constraint.
- DECIDED: the wide layout is unchanged.
- DECIDED: every guardian relation the registration form offers has an English and a Hindi label. A value outside
  that list is shown with its first letter capitalised, never raw.
- No new route, permission, audit event or migration.

## Done means

- D1: on the narrow layout, a tap on a result row shows that patient's address, last visits, next appointment,
  and dues and credit directly under that row.
- D2: a tap on a second row closes the first preview and opens the second; a tap on the open row closes it.
- D3: on the narrow layout no preview is open when results arrive.
- D4: on the narrow layout "this is them" on any row opens that patient without opening a preview first.
- D5: on the wide layout the preview stays in the left column and no preview renders inside the result list.
- D6: a guardian with relation "son" reads "Son" in the search row, the preview and the opened file, and has a
  Hindi label.
