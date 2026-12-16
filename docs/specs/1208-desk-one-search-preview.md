---
issue: 1208
status: built
approved: 2026-12-16
---
# SPEC — Desk One: preview a patient before "this is them" (#1208)

Status: APPROVED 2026-12-16 by the owner, with the defaults below.
Built 2026-12-16: `desk-one/search-preview.tsx` in the left rail, row selection and ↑ ↓ ⏎ in the find stage, and Esc back from an only-opened file restores the search; D1–D8 were all red first.

## What

On Desk One, a search that returns several people with the same name shows too little on each row to tell them
apart. Today the only way to see more is "this is them", which opens the file; a wrong pick means going back and
typing the search again. The owner saw this at the front desk on 2026-12-16, where it had already led to a second
record for a person who was on file.

The selected result row now shows a **preview in the left column** before anything is opened or held. The preview
shows: name, age, gender, phone number, guardian name, address, the last 3 visits (date, department, doctor), the
upcoming appointment, and dues and credit.

## Decisions

- The top match previews on its own when results arrive. A click on any other row moves the preview to that row.
- DECIDED: the Up and Down arrow keys move the selection and the preview. Enter means "this is them" for the
  selected row (today it always means the first row).
- DECIDED: going back from an opened file restores the typed search and its result list, with no retyping.
- DECIDED: a visit line shows date, department and doctor only. No diagnosis or complaint in the desk preview.
- DECIDED: no new permission and no new audit event. The preview reads through the same server routes, with the
  same permission checks, that the opened file's left rail already uses.
- DECIDED: dues and credit follow the opened file's rule: shown on seats that take money, absent on the others.
- REVISED by the owner 2026-12-16: while a preview shows, the left column shows only the selected patient's data — no 'Your day', 'To collect', keys or 'Nobody in hand' text. They return when the preview goes.
- Not in this change: merging duplicate records. That exists at `/merge` and stays as it is.

## Done means

- D1: a search with two or more matches shows, in the left column, a preview of the top match with name, age,
  gender, phone number, guardian name, address, last visits, upcoming appointment, and dues and credit.
- D2: a click on the third row switches the preview to the third patient, and nobody is held (the left column shows only that preview).
- D3: the Down arrow moves the preview to the next row, and Enter opens that row's patient.
- D4: the preview lists at most 3 visits, newest first, each with date, department and doctor.
- D5: missing data shows plain words ("no guardian on file", "no visits yet", "none booked"), never a blank.
- D6: after "this is them" and then back, the search box holds the same text and the same result list shows.
- D7: when the server refuses the patient's history (403), the preview shows no visit, appointment or money data.
- D8: clearing the search box removes the preview.
- D9: while a preview shows, the left column has no 'Your day', 'To collect' or keys sections; they are back when the search box is cleared.
