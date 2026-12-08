# Chooser evaluation — Gemini's Decisions API beside TypeSafe's Jev and OpenAI's Decisions API (2026-12-08)

Owner, 2026-12-08: *"Test and see if Gemini Decision API is better than typesafe's Jev that we are using
already."* This is that measurement. **Nothing in production changed.** The Gemini client used here lives in
`apps/core/scripts/gemini-decisions.ts`, which no product code can reach.

Method: the same as the first evaluation (`2026-10-07-chooser-evaluation.md`). The same three sets were asked
twice, through the product's own `chooseDepartments` and `chooseRoute`. Each model saw the instructions, options
and descriptions that a clerk's question meets. Only masked input was sent, and the sets hold no patient data.
The three providers ran at the same time from the staging box, each paced 250 ms between calls.

- Models: `jev-1.13.0` (TypeSafe), `gpt-6-luna` (OpenAI, `POST /v1/decisions`) and `gemini-decision-1`
  (Google, `POST /v1beta/decisions`, beta).
- The Gemini key was a test key from Google AI Studio. Production would need a paid-tier key (see "Before any
  switch").
- Raw results and the analysis script are in `/opt/hmis-context/chooser-eval-2026-12-08/` (outside git).

## Results (first pass, at the product's 0.6 line)

"Answered" means confidence at or above 0.6. "Wrong" means answered, but not an accepted label.

| Set | Model | Top-1 right | Answered | Wrong |
|---|---|---|---|---|
| triage46 (46) | Jev | 40 (87%) | 38 | 0 |
| | OpenAI | 44 (96%) | 43 | 0 |
| | **Gemini** | **45 (98%)** | 42 | 0 |
| hinglish (69) | Jev | 54 (78%) | 53 | **5** |
| | OpenAI | 67 (97%) | 63 | 0 |
| | **Gemini** | **67 (97%)** | **65** | 1 |
| copilot (94) | Jev | 93 (99%) | 92 | 1 |
| | OpenAI | 93 (99%) | 86 | 0 |
| | **Gemini** | **94 (100%)** | **94** | **0** |

Gemini's one confident mistake was "safed paani ki shikayat" (vaginal discharge, Obstetrics and Gynaecology).
Gemini answered "none of these departments, or not a health complaint" at 0.95. In the product, a sure "none"
means the desk shows no department suggestion and the chat model is not asked, so the clerk picks a department
by hand. Jev also got this item wrong, sending it to General Medicine at 0.62. OpenAI was unsure (0.32).

Jev's five confident Hinglish mistakes are the same four as in October, plus "safed paani":

- "daad ho gaya jaangh mein" went to Orthopaedics (0.70)
- "bachcha nahi thehar raha" went to Paediatrics (0.71)
- "babu ko dast lag gaye hain" went to General Medicine (0.73)
- "navjaat peela pad gaya hai" went to General Medicine (0.96)

Jev also kept its copilot mistake: "aaj chhutti hai kya hospital mein" went to `roster.my_duties` (0.80).

Gemini answered three items correctly that both other models missed or were unsure of:

- "kaan bahta hai": ENT (0.99)
- "pet se hoon, jaanch karani hai": Obstetrics and Gynaecology (0.99)
- the Bhojpuri "hamar aaj ke ginti batawa": `my_day_report` (0.94)

Gemini's two items below the line were "masuda soojh gaya" (0.25) and "doctor sahab se milna hai bas" (General
Medicine at 0.54, where "none" was wanted). Both pass to the next chooser.

The copilot set has two questions with two patients in them. Gemini picked the right patient once and was unsure
the other time. OpenAI did the same. The product treats an unsure answer as "ask which patient".

## Speed, failures, cost (418 calls each)

| | p50 | p90 | p99 | max | over 1.0 s | failed |
|---|---|---|---|---|---|---|
| Jev | 149 ms | 185 ms | 269 ms | 284 ms | 0 | 0 |
| OpenAI | 238 ms | 357 ms | 458 ms | 1,952 ms | 2 | 0 |
| Gemini | 187 ms | 221 ms | 280 ms | 569 ms | 0 | 0 |

Input tokens per question (each provider's own count) were:

- Jev: 671 for triage and 1,630 for the copilot
- OpenAI: 385 for triage and 1,094 for the copilot
- Gemini: 351 for triage and 1,117 for the copilot

None of the three bills output tokens. The list prices per million input tokens are:

- Jev: $0.042
- OpenAI: $0.10
- Gemini: $0.10

All three figures come from secondary sources, not the providers' own pricing pages, so check them against an
invoice. Jev's price per token is 2.4 times lower, but Jev uses about twice the tokens per question, so the gap
per question is smaller.

| Rupees per 1,000 questions (₹88 to the dollar, as in `spend.ts`) | Triage (115 items) | Copilot (94 items) | Sent on to the chat model (triage / copilot) |
|---|---|---|---|
| Jev alone | ₹2.48 | ₹6.03 | 24 / 2 |
| OpenAI then Jev (copilot today) | ₹3.59 | ₹10.14 | 6 / 1 |
| Gemini alone | ₹3.09 | ₹9.84 | 8 / 0 |
| Gemini then OpenAI | ₹3.33 | ₹9.84 | 2 / 0 |

Gemini costs about 1.25 times Jev per triage question and 1.6 times per copilot question. It is slightly cheaper
than today's copilot chain, because it never needs a second chooser. At 1 lakh questions a month, Gemini then
OpenAI would cost about ₹333 for triage and ₹984 for the copilot. Jev alone would cost ₹248 and ₹603. The table
leaves out chat-model calls, and each of those is billed separately and is slower (about 700 ms). Gemini's 418
calls in this run cost about $0.03.

Note: `spend.ts` prices Jev and OpenAI at ₹110 per million tokens because their real prices were not known. That
figure is a deliberate overestimate that keeps the daily cap on the safe side, not a real price.

## Stability (the same 209 questions asked twice)

| | Choice changed between passes | Largest confidence change |
|---|---|---|
| Jev | 5 of 209, all below the line | 0.17 |
| OpenAI | 0 | 0.000 |
| Gemini | 0 | 0.000 |

## In a chain (at 0.6: the first sure answer wins, and the rest goes to the chat model)

| Order | hinglish: answered / wrong / to chat | copilot: answered / wrong / to chat | p50 / p90 (copilot) |
|---|---|---|---|
| Jev alone (triage default today) | 53 / **5** / 16 | 92 / 1 / 2 | 152 / 190 ms |
| OpenAI then Jev (copilot default today, decision 0066) | 66 / **3** / 3 | 93 / 0 / 1 | 244 / 411 ms |
| Gemini alone | 65 / 1 / 4 | 94 / 0 / 0 | 193 / 217 ms |
| Gemini then Jev | 67 / 1 / 2 | 94 / 0 / 0 | 193 / 217 ms |
| Gemini then OpenAI | 69 / 1 / 0 | 94 / 0 / 0 | 193 / 217 ms |

## What the numbers support, and what they do not

- **Gemini is better than Jev on these sets.** It gets more items right (Hinglish 97% against 78%) and makes
  fewer confident mistakes (1 against 5 on Hinglish, 0 against 1 on the copilot set). Its answers do not change
  between passes. Jev is about 40 ms faster at the median, but both are far inside the 1 s timeout.
- **Gemini is at least as good as OpenAI, the copilot's current first chooser.** It answers more questions at the
  line (94 against 86 on the copilot set, 65 against 63 on Hinglish), with the same accuracy. Its latency tail is
  shorter (worst 569 ms against 1,952 ms), and the price is the same. It made one confident mistake that OpenAI
  did not.
- **These are small sets labelled by one author.** They are the same 209 sentences as in October, not real desk
  traffic. The sets are in a public repository, so a model may have seen them. Treat this as a strong first
  reading, not a verdict.
- **The latency was measured from the staging box, not the production server.**
- **Gemini's endpoint is a beta with one model.** Its behaviour and price can change, so it must never be the only
  chooser.

## Before any switch (owner decisions; nothing here is switched)

1. **A paid-tier Google key** on the production server. Google may use free-tier content to improve its products
   (the same rule as decision 0082). This is a new paid AI provider, so it is the owner's procurement decision.
2. **A product change, with its own spec.** The client moves into `kernel/inference/` with tests, `gemini` becomes
   a valid `*_CHOOSER_ORDER` name in `chooserFor` and `config.ts`, and the spend meter learns its price.
3. **Suggested orders:**
   - Copilot: `gemini,openai`. It answered all 94 with 0 wrong in this run, at p90 217 ms.
   - Triage: `gemini,openai`, instead of today's Jev alone, which makes 5 confident Hinglish mistakes. Keep Jev as
     a third chooser only if a second provider outage matters more than Jev's confident errors.
4. **Re-measure on real desk questions** once the held-out set of real corrections exists.

To run it again, from `apps/core`:

```
melta-vault run --only GEMINI_API_KEY -- env HMIS_EVAL_NETWORK=1 HMIS_EVAL_PROVIDERS=gemini pnpm exec tsx scripts/eval-choosers.ts > gemini.json
python3 -I /opt/hmis-context/chooser-eval-2026-12-08/analyse.py typesafe.json openai.json gemini.json
```

The `typesafe` and `openai` runs need no vault key, because their keys are read from the files the script names.
