---
type: decision
id: "0111"
title: "Imaging redesign: three workspaces on Desk One's UI, the image viewer switched on, radiologist dictation through OpenAI speech, an AI model behind the imaging copilot"
description: "Owner rulings of 2026-12-16 for the imaging redesign (#1223): workspaces, build order, the image viewer, voice dictation and the copilot's model."
generated: { by: agent:claude, at: 2026-12-16 }
verified: []
status: stable
ruling: ruled
tags: [radiology, web-shell, voice, privacy, copilot]
supersedes: []
superseded_by: []
sources:
  - { id: issue-1223, resource: "https://github.com/ankits3a/hims-hmis/issues/1223", title: "Imaging redesign programme" }
---
# 0111 — Imaging redesign rulings

- **Date:** 2026-12-16   **Status:** Ruled
- **Area:** radiology, web shell, voice, privacy, copilot (#1223 and its slices #1224–#1228)

## Context

The owner compared the imaging module with other radiology software and found ours too complicated: "From imaging
reception till patient discharge with reports, we need to be smooth, effectively utilizing screen real estate." They
also said it should be "smooth and AI enabled (co-pilot ready) too". A browser walk of every imaging screen found:

- nine stations in one header row, with items clipped at 1366 and 1440 px;
- the same three-column frame on every station, 50–80% blank;
- a permanent copilot column that mostly reads "Nothing yet.";
- rule text and internal codes on screen;
- steps that send the user to another station.

The owner answered five questions on 2026-12-16.

## Decision

1. **Three workspaces plus Admin, on Desk One's UI.** Front desk (reception and report hand-over), Scan (prep, rooms,
   ultrasound) and Report (reading). Setup, radiation safety and the supervisor views move to one Admin menu.
   - Owner: "Yes to Q1 but I suggest to follow OPD desk one UI."
   - The imaging workspaces wear Desk One's frame and layout, the way `/billing` wears it under 0032.
2. **Build order.** The frame first (U1, #1224), then Report (U2), Front desk (U3), Scan (U4) and the AI copilot (U5).
3. **The image server and viewer are switched on** in the Report slice (U2), so radiologists see images beside the
   report. This closes the imaging part of #645.
4. **Radiologist dictation goes through OpenAI speech** under the same rules as doctors' phone voice notes:
   - no patient name is sent by the system (0048);
   - a name the radiologist speaks may reach the speech service, which is accepted and stated plainly (0049);
   - AI places the spoken words into the report sections and never adds a finding the radiologist did not say;
   - the radiologist signs.
5. **The imaging copilot may use an AI model** (Gemini first, the chooser order already live) to understand
   plain-word questions. It runs as the person asking, names stay masked, and every action waits for a confirm. It
   never signs, orders, acknowledges a critical result or touches money.

## Why

Staff learn three places instead of nine, and a screen that follows Desk One is one they already know. The safety
rules stay as strict as before but run in the background. Speech and an AI model are what market software offers and
what the owner asked for. Rulings 0048 and 0049 already set the privacy line for spoken patient data.

## Consequences / how to apply

- Every imaging screen change from #1223 starts from Desk One's components (`screens/desk-one/`) rather than a new
  layout.
- Dictation reuses the phone voice-note path. Any new speech provider needs a new ruling.
- The copilot model obeys the chooser order in the production `.env` (memory: chooser order, Gemini first).
- Related: 0032 (seats wear Desk One's frame), 0048, 0049 (voice), 0064 (staff copilot), 0098 (imaging programme).
