---
issue: 1071
status: approved
approved: 2026-11-29
---
# SPEC — Dispense turnaround: time at each step of the counter, by day and person (#1071)

Status: APPROVED 2026-11-29 by the owner ("Yes, build all eight"; money answers in ruling 0103).

## What

Every step already stamps its time and person on `pharmacy_dispenses` (`created_at`, `claimed_at`/`claimed_by`,
`verified_at`/`verified_by`, `picked_at`/`picked_by`, `billed_at` with the invoice's `issued_by`,
`handed_over_at`/`handed_over_by`). `metrics.ts` `pharmacyMetrics` reports only received → dispensed, so nobody can
see whether patients wait for the check, the shelf or the payment. Source: P1 item 8 of the study.

## Decisions (DECIDED by the agent)

- **Steps:** received → claimed, shown as "Waiting for the counter" because it includes the walk from the doctor's
  room; claimed → verified; verified → picked; picked → billed (includes paying and any discount approval); billed →
  handed over; and claimed → handed over as the counter's own time.
- **Figures** per step: median, 90th percentile and n (`kernel/report/metrics.ts` `timing`), by IST day and by hour of
  day, for a range of up to 92 days (`metricsRangeQuery`).
- **Left out, and counted:** cancelled tickets and any step over 8 hours (carried across days). Balance tickets are
  shown apart. Quick desk tickets stay in; their short steps are real.
- **Per person**, by who completed the step. The pharmacy in-charge and the owner see each person (0042: a supervisor
  sees their team). Each staff member sees their own figure beside the pharmacy's anonymous average, with 0079's floors
  (own ≥ 10 tickets; an average ≥ 3 people and ≥ 30 tickets, else "—"). Shown neutral: no colours, no ranking.
- **Slowest 20 tickets** of the range by counter time, each with its step minutes, P-number and token; no patient name.
- **Where:** office report "Counter times / काउंटर समय" beside the sales report, and the counter-time medians on the
  Hospital numbers pharmacy tab. Read-only, from existing columns: no migration.

## Done means

- **D1** A ticket claimed 10:00, verified 10:02, picked 10:07, billed 10:10 and handed over 10:11 adds 2, 5, 3 and 1
  minutes to those steps and 11 to counter time.
- **D2** Medians and 90th percentiles per day equal a hand computation over a seeded set.
- **D3** A cancelled ticket and a 9-hour step are excluded and appear in the left-out count.
- **D4** The in-charge sees a row per person; a pharmacist calling the same read gets only their own figure and the
  average.
- **D5** With 2 people in the range the average reads "—".
- **D6** The slowest-tickets list carries no patient name or UHID.

## Out of scope

Walk-in sales (one step, no stamps between); targets or alerts on time; IPD issues.
