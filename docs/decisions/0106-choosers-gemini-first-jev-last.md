---
type: decision
id: "0106"
title: "Triage and the copilot ask Gemini's Decisions API first, OpenAI's second, and TypeSafe's Jev always last"
description: "Owner ruling of 2026-12-08 (#1169): after the three-way chooser measurement, Gemini's Decisions API becomes the first chooser for triage and the copilot, OpenAI's Decisions API the second, and Jev is always the last chooser in any order; production uses the Gemini key the owner supplied. The medicine-alias chooser is unchanged."
generated: { by: agent:claude, at: 2026-12-08 }
verified: []
status: stable
ruling: ruled
tags: [copilot, triage, ai, spend]
supersedes: []
superseded_by: []
sources:
  - { id: eval-gemini, resource: "docs/superpowers/plans/2026-12-08-chooser-evaluation-gemini.md", title: "Gemini vs Jev vs OpenAI Decisions, 2026-12-08" }
  - { id: spec-1169, resource: "docs/specs/1169-gemini-chooser-first.md", title: "Spec: Gemini as the first chooser" }
  - { id: d0066, resource: "docs/decisions/0066-copilot-chooser-openai-decisions-first.md", title: "Copilot chooser: OpenAI Decisions first" }
---
# 0106 — Choosers: Gemini first, OpenAI second, Jev last

- **Date:** 2026-12-08   **Status:** Ruled
- **Area:** chooser chain (`kernel/inference/gemini-decisions.ts`, `chooserFor`, `*_CHOOSER_ORDER` in
  `kernel/config.ts`), the copilot's spend meter (#1169)

## What is ruled (owner, 2026-12-08)

"Go ahead with your recommendations and keep using the current gemini key in production. Jev will always be a
fallback once all others fail."

1. **Order.** The default `TRIAGE_CHOOSER_ORDER` and `COPILOT_CHOOSER_ORDER` are `gemini,openai,typesafe`. This
   replaces item 1 of decision 0066, which put OpenAI first for the copilot. Item 2 of 0066, which records the
   copilot eval set against OpenAI, still stands.
2. **Jev is always last.** Any configured order that lists `typesafe` before another chooser runs with `typesafe`
   moved to the end. The chat model stays behind the whole chain.
3. **The key.** Production uses the Gemini key the owner supplied on 2026-12-08, as `GEMINI_DECISIONS_API_KEY`.
   - Its billing tier was not confirmed when this was ruled. If the key belongs to a project without billing,
     Google's free-tier terms let Google use the de-identified text sent to it to improve its products. The owner
     chose to go ahead on that basis.
   - The variable is deliberately separate from `HMIS_GEMINI_KEY_FILE`, so the lab-slip reader stays under decision
     0082's own terms and is not switched on by this key.
4. **Price.** The copilot's spend meter prices Gemini at $0.10 per million input tokens (₹8.8), with output free.

## DECIDED (standard practice, open to the owner's objection)

- The medicine-alias chooser (decision 0051) keeps `typesafe` alone unless it is configured otherwise. It was not
  measured.
