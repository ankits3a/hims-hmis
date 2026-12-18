---
issue: 1071
status: built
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

## Built (2026-11-29)

Where the build is more precise than the text above:

- **Read:** `apps/core/src/modules/pharmacy/counter-times.ts` `counterTimes`, route
  `GET /pharmacy/office/reports/counter-times` (`pharmacy-reports.controller.ts`), on `pharmacy.reports.read` with
  `alsoAdmits: ["pharmacy.dispense.read"]`. No migration: `pharmacy_dispenses` stamps plus `invoices.issued_by`.
- **Steps** are `wait`, `verify`, `pick`, `bill`, `handOver`, `counter`. A ticket's day and hour are the IST day and hour
  it reached the queue (`created_at`). The bill step's person is the invoice's issuer; the counter step's is who handed
  over; the waiting step's is who claimed.
- **Left out:** the 8-hour cap is per step (`STEP_CAP_MINUTES`, exactly 8 hours stays in); the ticket's other steps stay
  in. `leftOut.overEightHours` counts tickets with such a step; `leftOut.cancelled` counts every cancelled ticket of the
  range, balance ones included. Balance tickets appear only in `balance`.
- **Range:** today, this week (the default), this month or custom; at most 92 days (`METRICS_MAX_DAYS`), else
  `invalid_range`. No financial year.
- **Who sees what:** `view: "office"` (`pharmacy.reports.read`) gets the range, days, hours, balance, left out and the
  slowest list; `view: "own"` (`pharmacy.dispense.read` only) gets `mine` and `average` and nothing else. Person rows:
  a holder of `staff.reports.read` (the owner) sees every person; a supervisor by `teamOf` (0042; the in-charge's team is
  the pharmacy roles) sees their own people and themselves; anybody else gets none. Floors are 0079's constants
  (`PACE_OWN_FLOOR`; `PACE_GROUP_PEOPLE_FLOOR` and `PACE_GROUP_ITEMS_FLOOR`), applied per step; the average carries no n.
- **Slowest 20:** normal tickets by counter time within the cap, each with P-number, the visit's OPD token, IST day,
  arrival time and step minutes. No person, no patient.
- **Screens:** the office report is listed last (key V for the owner), so the twenty existing reports keep their keys.
  A counter-only pharmacist now gets the office's Reports side holding Counter times alone (`pages.ts`). The Hospital
  numbers pharmacy tab shows the six step medians from `pharmacyMetrics().counterTimes` (`metrics.ts`).
- **Tests:** `apps/core/src/modules/pharmacy/acceptance/dispense-turnaround-1071.test.ts` (D1–D6),
  `apps/web/src/screens/acceptance/pharmacy-counter-times-1071.test.tsx` (D4–D6, screen),
  `apps/core/src/modules/pharmacy/counter-times.test.ts`.
