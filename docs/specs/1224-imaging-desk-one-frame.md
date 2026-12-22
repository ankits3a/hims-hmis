---
issue: 1224
status: built
approved: 2026-12-22
---
# SPEC — Imaging redesign U1: every imaging station on Desk One's frame (#1224)

Status: APPROVED 2026-12-22 by the owner ("Yes go ahead"). Programme #1223, ruling 0111 (three workspaces on Desk
One's UI), precedent 0032 (`/billing` wears Desk One's frame without its body being rewritten).

Built 2026-12-22: `components/radiology/imaging-frame.tsx` (`ImagingFrame`, `RuleWhy`) rendered by `screens/radiology-station.tsx`; D1–D7 were all red first. Changes against the spec are under "Built: what changed".

## What

Every imaging station moves into Desk One's frame: the header row, the left rail, the centre and the bottom dock,
built from Desk One's CSS (`screens/desk-one/desk-one.css`, `.d1`) and layout. The station bodies (bill, gates, scan
steps, report editor) move over unchanged and keep their tests. No data change, no migration, no new permission.
Merging the separate lists into one waits for U3 and U4.

## Decisions

- **Header:** an "IMAGING" wordmark, then the workspaces as text: Front desk · Scan · Report. A workspace shows only
  when the person's grants open at least one of its stations.
  - Front desk = the desk and report hand-over. Scan = prep, rooms and ultrasound. Report = the reading room.
  - An "Admin" pill only for holders of Setup, Radiation safety or Supervisor; it opens those three.
  - Then the open station's own status figures as pills (at most 3), the date and clock, one "N late" pill and
    "command F8".
- **Views are not in the header.** Each workspace's stations and each station's own views (diary, hall display,
  portable round, dose log, rejects, downtime, the reading room's lists and the rest) are chips over the list and
  entries in F8.
  - DECIDED: the station chips keep the station names people already know ("Imaging reception", "Report hand-over"
    and so on), so the approved #1087 checks hold unchanged.
- **Nobody in hand:** the centre shows search and the list; the rail shows today's figures.
- **Patient in hand:**
  - the rail shows the patient (name, UHID, age/sex, the study, allergies and kidney figures when they matter) and a
    flow strip: desk → prep → scan → read → handed over;
  - the centre shows only the current step and its one main action (Enter);
  - Esc returns to the list.
- **Copilot:** moves into Desk One's bottom dock (latest event, ask F2, LOG). There is no right-hand column.
  - This supersedes `spec #1082 D13` (the copilot column with the list folded to one line). The U1 pull request
    rewrites that one approved check to the dock, which needs the owner's `owner-approved-checks` label.
- **Plain words:** no internal code on screen (rule codes such as `impression_required`, status codes such as
  `checked_in`, or a study-type code where its name is known). Rule paragraphs fold behind "why". A time that is not
  today carries its date.
- Old addresses keep working. The phone layout follows Desk One's (compact header with Menu).
- Not in this change: U2–U5 (#1225–#1228) and the doctor's imaging results inbox, which stays in OPD.

## Done means

- D1: every imaging station renders inside Desk One's frame (`.d1`), with no app navigation bar, no station-shell
  header or menu, and no right-hand copilot column.
- D2: the header holds at most the 3 workspaces, Admin (holders only), the status pills, the clock and F8; the station
  views are not in it.
- D3: every view opens from its chip and from F8, and every old address opens the same view.
- D4: with nobody in hand, search and the list fill the centre; with a patient in hand, the patient is in the rail and
  the current step in the centre; Esc returns to the list.
- D5: the copilot sits in the bottom dock (ask F2), and the clocks are one "late" pill that opens the late list.
- D6: no internal code appears in the rendered text of any imaging workspace (a test reads every screen).
- D7: rule text is hidden behind "why" until opened, and a time that is not today carries its date.

## Built: what changed against the spec

- With nobody in hand the rail also shows a "Running late" box: the approved `spec #1085 D2` check expects the desk's
  late items on screen at load. The "N late" pill opens the full late list, which holds the no-shows to rebook.
- The centre column is capped at 1180px, not Desk One's 860px, because the reading worklist and the HOD floor need the
  width.
- The server's no-shows to rebook now carry the study name (`radiology/automation.ts` `NoShowToRebook.studyTypeName`), so
  the desk shows the name instead of the code. No other server change.
- On a phone, PRINTING and SIGN OUT sit in the Menu.
- Owed, not in U1: radiation safety's tabs are not yet F8 entries, and its refusal messages still end in their code;
  report hand-over shows the frame's list filter beside its own "Find a report" box (U3 merges them); the reading rail
  shows the referrer's doctor code instead of a name (U2).

## Verify

- A browser walk at 1366, 1440, 1920 and 390 px with the stub-API tooling; nothing clipped in the header; every
  screenshot read before "done".
- Staging (stage-all) for the owner's walk.
