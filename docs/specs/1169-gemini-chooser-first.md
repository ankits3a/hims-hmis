---
issue: 1169
status: approved
approved: 2026-12-08
---
# SPEC: Gemini Decisions API as the first chooser for triage and the copilot (2026-12-08)

**Owner, 2026-12-08:** *"Go ahead with your recommendations and keep using the current gemini key in production.
Jev will always be a fallback once all others fail."* The recommendations came from the measurement in
`docs/superpowers/plans/2026-12-08-chooser-evaluation-gemini.md`. The ruling is decision 0106.

**What changes**

- Google's Gemini Decisions API (`POST /v1beta/decisions`, model `gemini-decision-1`) becomes a third
  `ChoiceClient` in `kernel/inference/gemini-decisions.ts`. It enforces the same closed menu as the other two clients.
- Its key is `GEMINI_DECISIONS_API_KEY`. That is a separate variable from the lab-slip reader's
  `HMIS_GEMINI_KEY_FILE`, so setting the chooser key never turns slip reading on (decision 0082 keeps its own rule).
- The default `TRIAGE_CHOOSER_ORDER` and `COPILOT_CHOOSER_ORDER` become `gemini,openai,typesafe`.
- In every chooser order, Jev (`typesafe`) is moved to the end. The chat model stays behind the whole chain.
- The medicine-alias chooser keeps `typesafe` alone unless it is configured otherwise. It was not measured.
- The copilot's spend meter prices Gemini at $0.10 per million input tokens (₹8.8 at ₹88 to the dollar), with
  output free.

## Done means

- **D1** With every key set and the default orders, triage and the copilot ask Gemini first. OpenAI is asked only
  when Gemini fails or is below the line. Jev is asked only when both of them fail or are unsure.
- **D2** An order that lists `typesafe` before another chooser runs with `typesafe` moved to the end. For example,
  `typesafe,gemini` runs as `gemini,typesafe`.
- **D3** If Gemini answers with an option it was not offered, blocks the prompt, replies with an error status or
  times out, it has not answered, and the next chooser is asked.
- **D4** A Gemini request carries only the model, the de-identified input and the questions. The key travels in the
  `x-goog-api-key` header.
- **D5** With no `GEMINI_DECISIONS_API_KEY`, Gemini is skipped and OpenAI, then Jev, answer as before.
- **D6** Setting `GEMINI_DECISIONS_API_KEY` leaves the lab-slip reader's Gemini key unset.
- **D7** With neither `ALIAS_CHOOSER_ORDER` nor `TRIAGE_CHOOSER_ORDER` set, the medicine-alias order is still
  `typesafe` alone.
- **D8** The copilot's spend meter prices a Gemini call at ₹8.8 per million input tokens.
