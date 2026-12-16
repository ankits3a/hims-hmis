---
type: decision
id: "0110"
title: "Medicine nicknames learn on production; a spelling correction stops only when the word is near both look-alikes; agent memory stays in our own database"
description: "Owner ruling of 2026-12-16 (#1213): the automatic medicine-nickname pipeline (decisions 0051, 0055) is switched on in production with its evaluated chooser and strict lines; the search's spelling rule blocks a correction only when a look-alike partner is also near the typed word; a picked spelling correction is fed to that pipeline; no external memory layer (mem0)."
generated: { by: agent:claude, at: 2026-12-16 }
verified: []
status: stable
ruling: ruled
tags: [formulary, opd, ai, aliases, safety]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1213, resource: "docs/specs/1213-medicine-search-doctor-words.md", title: "Spec: the medicine search finds a drug by the words doctors type" }
  - { id: d0051, resource: "docs/decisions/0051-ai-alias-reviewer-and-fda-reference.md", title: "AI alias reviewer" }
  - { id: d0055, resource: "docs/decisions/0055-alias-strict-line.md", title: "Alias strict line" }
---
# 0110 — Nicknames learn on production; look-alikes block only when the word is near both

- **Date:** 2026-12-16   **Status:** Ruled
- **Area:** medicine search (`formulary/doctor-words.ts`), the nickname pipeline (`opd/alias-*.ts`), production config

## What is ruled (owner, 2026-12-16)

"Instead of learning on staging, can't we utilise AI on production to correct and learn the correction and utilize
the learnt correction later?" Then: "Yes to your recommendation and go ahead."

1. **Learning happens on production.** Staging has no doctors typing, so nothing can be learned there. The nickname
   pipeline of decisions 0051 and 0055 is switched on in production (`ALIAS_PIPELINE_ENABLED=true`). Decision 0055
   asked for the numbers first; they are the 296-term evaluation (43 answered, 43 right, 0 wrong). The chooser is
   the evaluated one (`ALIAS_CHOOSER_ORDER=typesafe`) and the strict lines stay (0.95 chooser, 0.9 reviewer). Only
   the typed drug word goes to a model, never a patient. Nothing enters a prescription without a doctor's tap. A
   nickname becomes trusted only through use by several doctors. The owner switches it on outside OPD hours (the
   api and worker restart for about a minute).
2. **A look-alike blocks a spelling correction only when the typed word is near both drugs.** Spec #1213 first
   refused any correction towards a listed look-alike. Measured on staging, the list holds cetirizine, metformin,
   glimepiride, tramadol and azithromycin, so their misspellings were never helped. Now the correction stops when a
   candidate's look-alike partner is within one letter change more than the correction may use ("hydroxizine" is
   near hydroxyzine and its partner hydralazine: not corrected; "metfromin" is near metformin only: corrected).
3. **A picked correction teaches the pipeline.** When a doctor picks a row under "Spelled differently", the typed
   word is logged like any word the catalogue could not answer, so the pipeline weighs it. A live nickname still
   needs the model reviewer's yes (the database's own check), and trust still comes only from doctors' taps.
4. **No external memory layer.** mem0-style memory (a model extracting and rewriting "facts" in its own store) is
   not added. Patient memory is the record with its sources; staff memory is the learned patterns each doctor can
   see and reset; the copilot's memory is its ledger. Search by meaning, when needed, is pgvector inside the same
   Postgres.

## DECIDED (standard practice, open to the owner's objection)

- "Near" for the look-alike partner is the correction's own reach plus one letter change (2 for a word of 5 to 7
  letters, 3 for a longer one), read against the partner's whole name and each of its words.
