import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Plan 11a residual 4 (gate report §7.3) — the drift pin between the scheduler's job registry and
 * the production alert rules.
 *
 * `docker/prod/prometheus/alerts.yml` says of itself: "The nine job names and their cadences are
 * transcribed verbatim from `registerAllJobs`  — this file invents no cadence of its own." It was
 * true when it was written and nothing made it stay true: the names appear THREE times in that
 * file (an interval `job=~` leg, a daily `job=~` leg, and one `absent()` term per job) and there
 * were zero references to `alerts.yml` anywhere under `apps/` or `packages/`.
 *
 * The drift is silent and it fails in the worst direction. Add a tenth job and
 * `HmisSchedulerJobMissing` — the rule whose entire purpose is to notice a job that never starts
 * (spike finding 6: `scheduler_heartbeats` holds a row only once a job has run at least once) —
 * is blind to precisely the new job most likely to be misconfigured. Rename one and the alert
 * fires forever for a job that no longer exists, which is the same as an alert nobody believes.
 *
 * THE SAME PLAN ALREADY SHIPPED THIS PATTERN one directory over, for the Caddyfile
 * (`caddyfile-parity.test.ts`, D14). This is that test's sibling and deliberately its twin in
 * shape, down to the vacuity defences.
 *
 * §2.49 — THIS TEST CAN PASS VACUOUSLY AND MUST NOT: three parsers that all return [] agree with
 * each other forever. Four things prevent it. Every parser THROWS rather than returns empty on a
 * shape it does not recognise; the first test pins the registry side to a known census (nine
 * jobs, `retentionSweep` and `runDispatchCycle` among them) BEFORE anything is compared; the two
 * `job=~` legs are required to be DISJOINT, so a leg that swallowed every name could not pass;
 * and the `absent()` set is compared independently of both legs.
 *
 * The count in the first test is deliberate friction. A task that registers a job edits FIVE FILES
 * in one commit, and this docstring said "four places" through four consecutive registrations
 * while the true bill was five — an undercount that each of those tasks then paid as a red test
 * (F14, F19, and 16c F11's own close). Corrected here from the fifth registration's measurement,
 * because the sixth registrant will read this sentence and not the commit that disproved it:
 *
 *   1. `apps/core/src/kernel/worker/jobs.ts`            — the registration itself
 *   2. `apps/core/src/kernel/worker/jobs.test.ts`       — the census COUNT
 *   3. `apps/core/src/kernel/worker/scheduler.test.ts`  — `THE_SIXTEEN` **and** its spy list (two edits)
 *   4. `apps/core/test/alerts-parity.test.ts`           — the sorted names **and** the separate
 *                                                         `toHaveLength` below (two edits)
 *   5. `docker/prod/prometheus/alerts.yml`              — the `job=~` leg and the `absent()` chain
 *
 * …plus `apps/core/test/worker-runtime.e2e.test.ts`, which pins the runtime census and where this
 * same list is written out for whoever reaches it from that direction. "Both censuses" was never
 * two files: three test files carry a number, and two of them carry two.
 */
const REPO_ROOT = resolve(__dirname, "..", "..", "..");
const JOBS_TS = resolve(REPO_ROOT, "apps", "core", "src", "kernel", "worker", "jobs.ts");
const ALERTS_YML = resolve(REPO_ROOT, "docker", "prod", "prometheus", "alerts.yml");

/**
 * The `name:` of every `scheduler.register({ ... })` in `registerAllJobs`, in registration order.
 * Scoped to that function so a `name:` elsewhere in the file cannot leak in.
 */
function registeredJobNames(source: string): string[] {
  const start = source.indexOf("export function registerAllJobs");
  if (start < 0) {
    throw new Error("jobs.ts: no `export function registerAllJobs` — this parser is stale");
  }
  const body = source.slice(start);
  const names = [...body.matchAll(/scheduler\.register\(\{\s*[\s\S]*?name:\s*"([A-Za-z0-9_]+)"/g)].map(
    (m) => m[1] as string,
  );
  if (names.length === 0) {
    throw new Error("jobs.ts: found `registerAllJobs` but no `scheduler.register({ name: \"…\" })`");
  }
  return names;
}

/** The alternation inside a `job=~"a|b|c"` matcher. Throws if the file has no such matcher. */
function regexLegs(source: string): string[][] {
  const legs = [...source.matchAll(/job=~"([^"]+)"/g)].map((m) =>
    (m[1] as string).split("|").map((s) => s.trim()).filter(Boolean),
  );
  if (legs.length === 0) {
    throw new Error("alerts.yml: no `job=~\"…\"` matcher found — this parser is stale");
  }
  return legs;
}

/** Every job named inside an `absent(...)` term. Throws if there are none. */
function absentJobNames(source: string): string[] {
  const terms = [...source.matchAll(/absent\(\s*hmis_scheduler_heartbeat_staleness_seconds\{job="([^"]+)"\}\s*\)/g)].map(
    (m) => m[1] as string,
  );
  if (terms.length === 0) {
    throw new Error("alerts.yml: no `absent(hmis_scheduler_heartbeat_staleness_seconds{job=\"…\"})` term found");
  }
  return terms;
}

const jobsSource = readFileSync(JOBS_TS, "utf8");
const alertsSource = readFileSync(ALERTS_YML, "utf8");

describe("alerts.yml mirrors the scheduler's job registry (Plan 11a residual 4)", () => {
  const registered = registeredJobNames(jobsSource);

  it("pins the registry census, so nothing below can agree vacuously", () => {
    // Not `toHaveLength` alone: name the jobs, so a rename is a readable diff rather than a count.
    expect([...registered].sort()).toEqual(
      [
        // HR-0 (#1178): the exit job, INTERVAL (every 120 000), leg 1a.
        "closeAccessDue",
        "createEventPartitions",
        // PLAN 15 T4 / F1 — the TWELFTH job, an INTERVAL one, so like the tenth it joins leg 1a's
        // `job=~` alternation and leg 2's `absent()` chain and leaves the daily leg alone. This
        // array is SORTED (a rename is a readable diff), so it lands second rather than last.
        "flagLateSurgeons",
        // E0.1 (decision 0064) — the copilot ask prune, DAILY (01:20 IST), always on; joins leg 1b and leg 2.
        "pruneCopilotAsks",
        // IPD charges E2.1 (#725, #833) — DAILY (00:05 IST): the running bill's nightly posting; leg 1b + leg 2.
        "postNightlyIpdCharges",
        "retentionSweep",
        // PLAN 07c T8 — the THIRTEENTH job, a DAILY one (`dailyIst("02:00")`): the per-user daily
        // rollup the six-period briefs read. Like the eleventh it joins leg 1b's `job=~`
        // alternation and leg 2's `absent()` chain, and the INTERVAL leg does not move. The
        // docstring's prediction held for a third time — jobs.ts, both censuses, alerts.yml, and
        // the number below — and this time all four were in the task's Files list.
        "rollupUserDayFacts",
        "runDailyClose",
        "runDispatchCycle",
        "runDueTimers",
        "runNotifyPump",
        // PHASE O T4 — the channel ladder. An INTERVAL job (`every(60_000)`), so it joins leg
        // 1a's `job=~` alternation and leg 2's `absent()` chain in `alerts.yml`; the DAILY leg
        // does not move. Sorted, it lands between the pump and the no-show sweep.
        "runReachLadder",
        "sweepAppointmentNoShows",
        "sweepGuardianMajority",
        "sweepExpiredTempRoles",
        // Plan 11c D6 — the TENTH job. It is an INTERVAL job, so it joins leg 1a's `job=~`
        // alternation and leg 2's `absent()` chain in `alerts.yml`; the DAILY leg does not move.
        "sweepInterfaceHeartbeats",
        // PLAN 14 T8 / DD14 — the ELEVENTH job. It is a DAILY job (`dailyIst("06:30")`), so it
        // joins leg 1b's `job=~` alternation and leg 2's `absent()` chain; the INTERVAL leg does
        // not move. **The docstring above predicted this edit exactly** — "a task that registers a
        // job edits four places in one commit: `jobs.ts`, both censuses, `alerts.yml`, and that
        // number" — and Plan 14 T8's Files list named only two of the four. Finding F14.
        "sweepBatchExpiry",
        // PLAN 17a T5 / DD20 — the FOURTEENTH and FIFTEENTH. `sweepLabNonReturn` is DAILY
        // (`dailyIst("07:00")`) so it joins leg 1b's alternation; `sweepLabSla` is an INTERVAL job
        // (`every(60_000)`) so it joins leg 1a's. **The docstring above predicted this edit for a
        // third time** — "a task that registers a job edits four places in one commit" — and 17a
        // T5's Files list, like Plan 14 T8's, named only some of them. Finding F19.
        "sweepLabNonReturn",
        "sweepLabSla",
        // PLAN 16c CLOSE / F11 — the SIXTEENTH. An INTERVAL job (`every(60_000)`), so it joins leg
        // 1a's alternation and leg 2's `absent()` chain; the DAILY leg does not move. **The
        // docstring above predicted this edit for a FOURTH time**, and reading it before writing
        // the job rather than after a red test is why the fifth registrant paid none of the tax the
        // first four did. It also MEASURED the prediction and found it short: the docstring said
        // four places and the commit touched five files, two of them twice. The docstring above now
        // carries the enumeration rather than the slogan — corrected in pass 2, once the sixth
        // registrant was the one who would pay for the difference.
        "sweepExpiredPharmacyPicks",
        // PLAN 18a-iii T5 / D7 — the SEVENTEENTH and EIGHTEENTH. The docstring's enumeration held
        // for a SIXTH registrant and was right again: `jobs.ts`, `scheduler.test.ts`'s census and
        // its spies, this list and its two counts, and `alerts.yml` in three places (leg 1a's
        // regex, leg 1b's regex, and two `absent()` terms).
        //
        // Reading the enumeration BEFORE writing the jobs is what it is for, and this registrant
        // did not: the `alerts.yml` legs were found by this suite going red, not by the docstring
        // being read first. The tax is the same either way; the difference is whether you pay it
        // once or discover it three times.
        "sweepCriticalChaser",
        // 18-S RS10 T2 — the twenty-fourth: `every(60_000)`, so leg 1a with the chaser beside it.
        "sweepImagingEscalations",
        "sweepUnreadWatchman",
        // PHASE R (R7) — the nineteenth. Registered as a DAILY job (01:30 IST), so it belongs to
        // leg 1b and not leg 1a; the two legs are asserted disjoint, so putting it in the wrong one
        // fails here rather than paging somebody at 300 s for a job that runs once a day.
        "sweepRosterWindows",
        // PHASE R (R9) — the twentieth. Daily at 02:10 IST, so leg 1b, like R7's above. It
        // no-ops on 29 days in 30 (it drafts only on the 20th) and still HEARTBEATS daily, which
        // is why an absent series is the right alarm: a job that never ran would stop every unit
        // getting next month's rota and look exactly like a quiet month.
        "runMonthlyProposals",
        // PHARMACY P6 (patient messages) — the twenty-second. Daily at 10:00 IST, so leg 1b; and an
        // absent series is its alarm too: a reminder job that never runs looks exactly like patients
        // who simply did not need a refill this week.
        "runRefillReminders",
        // #1063 — the weekly expiry action list. Daily at 07:00 IST (it acts on Mondays), so leg 1b, and an `absent()`
        // term: a run that never happens looks exactly like a pharmacy with nothing expiring.
        "runExpiryActions",
        // PHARMACY #1067 — the thirty-third: the week's suggested levels. Daily at 06:00 IST (it runs on Monday, or
        // the first day after a missed Monday, and heartbeats every day), so leg 1b and an `absent()` term.
        "runLevelSuggestions",
        // 18-S RS11 T3 — the twenty-third: the overdue-QA sweep. HOURLY (`every(3_600_000)`), and
        // placed in leg 1b (the 26-hour daily leg) on purpose: leg 1a pages at 300 s, which an
        // hourly job exceeds every hour by design. A dead worker still shows here within a day.
        "sweepOverdueQa",
        // 20-U infra (owner 2026-10-04) — the twenty-fifth: the duty board's own 20:00/08:00 print.
        // `every(60_000)`, so leg 1a, and an `absent()` term: a print that never ran is a wall
        // carrying a sheet older than the board promises.
        "printRosterBoard",
        // Mobile §3i (owner 2026-10-07) — the twenty-sixth: duty reminders and the doctor's "you are
        // not in" nudge. `every(60_000)`, so leg 1a, and an `absent()` term.
        "sweepStaffNotices",
        // Nicknames (decision 0051, owner 2026-10-08) — the twenty-seventh: unmatched medicine words
        // through the alias pipeline. HOURLY, so leg 1b beside `sweepOverdueQa` for the same reason
        // (leg 1a pages at 300 s), and an `absent()` term.
        "proposeMedicineNicknames",
        // Tele-call (owner 2026-10-09) — the twenty-eighth: covered tele appointments open at their
        // slot. `every(60_000)`, so leg 1a, and an `absent()` term: a job that never ran is a paid
        // patient the doctor's line never shows.
        "openDueTeleVisits",
        // Staff attendance (owner 2026-10-09) — the twenty-ninth: HMIS's copy of the attendance
        // machine. `every(120_000)`, inside leg 1a's 300 s, and an `absent()` term.
        "syncAttendance",
        // #833 (decision 0085) — the three IPD minute jobs, registered dark (a no-op tick while the module is off
        // still heartbeats). `every(60_000)`, leg 1a, and an `absent()` term each.
        "sweepTasks",
        "lapseBedReservations",
        "sweepIpdNursing",
        // ICU IC-1 (#984) — the ICU clock, registered dark. `every(10_000)`, leg 1a, and an `absent()` term.
        "sweepIcuAlarms",
        // Doctor Desk DD-report v0 — the thirty-first: the unit report at 08:00 IST. Daily, so leg
        // 1b, and an `absent()` term: a report that never ran looks exactly like a quiet unit.
        "sendUnitReports",
        // E3.2 (#595) — the thirty-second: the lab critical ladder. `every(60_000)`, so leg 1a, and an
        // `absent()` term: a ladder that never runs looks exactly like a lab whose criticals are all read back.
        "sweepLabCriticalLadder",
        // #1065 (ruling 0097) — the thirty-third: the owner's pharmacy digest at 08:00 IST. Daily, so leg 1b, and an
        // `absent()` term: a digest that never ran looks exactly like a pharmacy with no exceptions.
        "sendPharmacyExceptionDigest",
        // HR-1 (#1179) — the thirty-fourth: credential expiry reminders at 07:00 IST. Daily, so leg 1b,
        // and an `absent()` term (docker/prod/prometheus/alerts.yml is the owner's to edit).
        "sendCredentialReminders",
        // HR-2 (#1180) — the thirty-fifth and thirty-sixth: leave accrual (01:00 IST, works on the 1st) and the
        // leave year end (02:00 IST, works on 1 January). Daily, so leg 1b, and an `absent()` term each
        // (docker/prod/prometheus/alerts.yml is the owner's to edit).
        "accrueLeave",
        "closeLeaveYear",
        // HR-9 (#1236) — the thirty-seventh: comp off earned and lapsed (02:30 IST). Daily, so leg 1b and an `absent()` term.
        "runCompOff",
      ].sort(),
    );
    expect(registered).toHaveLength(45); // stage-all HR-9 (#1236): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all #1067: +1, runLevelSuggestions; stage-all: main 34 + the IPD train's 4 dark jobs (#833) = 38; + ICU IC-1's sweepIcuAlarms (#984) = 39 // #1065: +1, sendPharmacyExceptionDigest (dailyIst 08:00); #1063: +1, runExpiryActions (dailyIst 07:00) // E3.2: +1, sweepLabCriticalLadder (every 60 000), read off the red run // DOCTOR DESK DD-report v0: +1, sendUnitReports (dailyIst 08:00) // COPILOT LEDGER E0.1: +1, pruneCopilotAsks; ATTENDANCE: +1, syncAttendance (every 120 000), read off the red run // TELE-CALL: +1, openDueTeleVisits (every 60 000) // NICKNAMES: +1, proposeMedicineNicknames (every 3 600 000) // MOBILE §3i: +1, sweepStaffNotices (every 60 000), read off the red run // 20-U infra: +1, printRosterBoard (every 60 000), read off the red run // 18-S RS10: +1, sweepImagingEscalations // 18-S RS11: +1, sweepOverdueQa // PHARMACY P6: +1, runRefillReminders // PHASE O T4: +1, runReachLadder // PHASE R (R7): +1, sweepRosterWindows // PHASE R (R9): +1, runMonthlyProposals
    expect(new Set(registered).size).toBe(45); // stage-all HR-9 (#1236): ours + the lane delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all HR (#1178/#1179): ours + the lane's delta; stage-all #1067 +1; stage-all: 34 + 4 + 1 (ICU) // no job registered twice (DD-report v0 + E3.2: 30 -> 32; #1063: 33)
  });

  it("the two staleness legs together cover every registered job, exactly once each", () => {
    const legs = regexLegs(alertsSource);
    expect(legs).toHaveLength(2); // one interval leg, one daily leg

    const [intervalLeg, dailyLeg] = legs as [string[], string[]];
    // DISJOINT, asserted: a leg that had swallowed every name would otherwise satisfy the union.
    const overlap = intervalLeg.filter((j) => dailyLeg.includes(j));
    expect(overlap).toEqual([]);

    const covered = [...intervalLeg, ...dailyLeg].sort();
    expect(covered).toEqual([...registered].sort());
  });

  it("the missing-series rule names every registered job in its own absent() term", () => {
    // This is flag ⑨'s rule. A job absent from here is a job whose total silence is invisible —
    // the staleness legs cannot see it, because a job that never ran has no series to be stale.
    const absent = absentJobNames(alertsSource);
    expect(new Set(absent).size).toBe(absent.length); // no duplicated term
    expect([...absent].sort()).toEqual([...registered].sort());
  });

  it("every parser throws on a shape it does not recognise, rather than returning empty", () => {
    // The vacuity guard itself, tested. Two parsers that both return [] agree forever.
    expect(() => registeredJobNames("export function somethingElse() {}")).toThrow(/stale/);
    expect(() => regexLegs("groups: []\n")).toThrow(/stale/);
    expect(() => absentJobNames("groups: []\n")).toThrow(/absent/);
  });
});
