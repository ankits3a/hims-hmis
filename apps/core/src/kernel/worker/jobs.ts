import { Logger } from "@nestjs/common";
import type { Db } from "../db/client";
import type { ModuleRegistry } from "../modules/loader";
import type { Handler } from "../events/subscriptions";
import { SubscriptionBus } from "../events/subscriptions";
import { runDispatchCycle } from "../events/dispatcher";
import { runDueTimers } from "../workflow/timers";
import { runDueReminders } from "../reminders/reminders";
import { sweepExpiredTempRoles } from "../auth/temp-roles";
import { sweepGuardianMajority } from "../../modules/patients/guardians";
import { sweepAppointmentNoShows } from "../../modules/opd/appointments";
import { openDueTeleVisits } from "../../modules/opd/tele";
import { sweepQueueNudges } from "../../modules/opd/queue-nudges";
import { sweepBatchExpiry } from "../../modules/materials";
import { sweepLabCriticalLadder, sweepLabNonReturn, sweepLabSla, sweepLabSlips } from "../../modules/lab";
import { DiskDocumentStore } from "../documents/disk";
import { collectOrderKinds } from "../orders/kinds";
import { flagLateSurgeons } from "../../modules/ot";
import { runDailyClose } from "../../modules/billing/daily-close";
import { runNotifyPump } from "../notify/pump";
import { runReachLadder } from "../notify/reach";
import type { ChannelAdapter, NotifyChannel } from "../notify/adapters";
import { createEventPartitions } from "./partitions";
import { retentionSweep } from "../retention/sweep";
import { runCopilotAskPrune } from "../copilot/ledger";
import { istDayString } from "../approvals/cumulative";
import { sweepOverdueApprovals } from "../approvals/overdue";
import { collectDeskProviders } from "../desk/registry";
import { rollupAll } from "../desk/rollup";
import { sweepInterfaceHeartbeats } from "../ops/interfaces";
import {
  EXPIRY_ACTIONS_IST, LEVEL_RUN_IST, runRefillReminders, runWeeklyExpiryActions, runWeeklyLevelSuggestionsIfDue,
  sendPharmacyExceptionDigest, sweepExpiredPicks,
} from "../../modules/pharmacy";
import {
  runMorningSweep, sweepCriticalChaser, sweepImagingEscalations, sweepOverdueFollowups, sweepPeerSample, sweepUnreadWatchman,
} from "../../modules/radiology";
import { sweepOverdueQa } from "../../modules/aerb";
import { routingChooserFor, runAliasJob, runDeskRoutingLearning, runFlowLearning } from "../../modules/opd";
import { syncAttendance } from "../../modules/attendance";
import {
  ipdAttendantRecipient, ipdTemplateRegistrations, lapseBedReservations, postNightlyIpdCharges, runIpdBillDeskNightly, sweepIpdNursing, sweepWardSafety, sweepWardShifts,
  sweepIpdEmar, sweepIpdRoundsClock,
} from "../../modules/ipd";
import { sweepTasks } from "../../modules/tasks";
import { lapseErPreAlerts, sweepErBoarding, sweepErCareClocks, sweepErMlcClocks, sweepErTriageClocks } from "../../modules/emergency";
import { sweepIcuAlarms } from "../../modules/icu";
import { sweepBmwStorage } from "../../modules/bmw";
import { buildDueLists } from "../../modules/diet";
import { cancelStaleBedOrders } from "../../modules/canteen";
import { runRoundsClock } from "../../modules/housekeeping";
import { runLinenClock } from "../../modules/linen";
import { accrueLeave, closeAccessDue, closeLeaveYear, runCompOff, sendCredentialReminders } from "../../modules/hr";
import { collectResourceKinds } from "../resources/kinds";
import { isModuleOn, runIfModuleOn } from "../modules/switch";
import type { DarkModuleKey } from "../modules/switch";
import type { AppConfig } from "../config";
import type { Scheduler } from "./scheduler";
import { printBoardIfDue, runMonthlyProposals, sweepDutyReminders, sweepRosterWindows } from "../../modules/roster";
import { sendUnitReports } from "../../modules/doctor-desk";
import { runStoresChaser } from "../../modules/stores";

// D9/step 2: the daily jobs' clock instants are CODE CONSTANTS beside their registration, not
// deployment knobs — design decisions from the roadmap (2026-08-12 owner decision Q4), not
// config that an operator would tune.
const GUARDIAN_MAJORITY_IST = "00:05";
const APPOINTMENT_NO_SHOWS_IST = "23:55";
const DAILY_CLOSE_IST = "23:59";
// Plan 11a D5: ten past midnight IST, ten minutes after the IST month has actually rolled over —
// so the run that first needs a new month is the one that creates it, and it creates it before
// anything else on the daily grid touches `events`.
const CREATE_EVENT_PARTITIONS_IST = "00:15";
/**
 * PLAN 14 T8 / DD14 — the batch-expiry sweep, at the START of the day shift.
 *
 * 06:30 IST because a storekeeper reads the expiry worklist when they come on, and an event emitted
 * at midnight would sit unread for seven hours while the batch got a day closer. It is a `dailyIst`
 * job for the `sweepAppointmentNoShows` reason: the thing it measures is a CALENDAR distance, and a
 * calendar distance must be measured at a fixed hospital hour rather than every N milliseconds.
 */
const BATCH_EXPIRY_IST = "06:30";
/** PLAN 17a T5 / DD20 — the lab reception's "never came back" worklist, at the start of a shift. */
const LAB_NON_RETURN_IST = "07:00";
/**
 * 18a-iii T5 — 08:00 IST, an hour after the lab's non-return sweep. A duty manager reads "which
 * reports has nobody opened" at the start of a shift, beside the other overnight worklists; the
 * window it measures is a working day, so the hour it runs at is about who is awake to act on it.
 */
const RADIOLOGY_UNREAD_WATCHMAN_IST = "08:00";
/** DD-report v0 — the unit report, at the take boundary (plan D-G); equals contracts `UNIT_REPORT_IST`. */
const DOCTOR_DESK_UNIT_REPORT_IST = "08:00";
/** HR-1 (#1179) — credential expiry reminders, before the day shift reads its bell. */
const HR_CREDENTIAL_REMINDERS_IST = "07:00";
/** HR-2 (#1180) — the monthly EL accrual (works on the 1st only), after midnight and before the 01:15 sweep. */
const HR_LEAVE_ACCRUAL_IST = "01:00";
/** HR-2 (#1180) — the leave year end (works on 1 January only), after the accrual has credited December. */
const HR_LEAVE_YEAR_END_IST = "02:00";
/** HR-9 (#1236) — comp off earned and lapsed, after the attendance sync's nightly re-read (01:30–02:00). */
const HR_COMP_OFF_IST = "02:30";
// Plan 11a D6: an hour after the new month's partitions exist and well inside the quiet window —
// a partition DROP takes ACCESS EXCLUSIVE on `events`, which is not a lock to take during a
// clinic. Like its neighbours it is a code constant, not a deployment knob: WHAT retention does
// is configurable (and off by default), WHEN it runs is a design decision.
const RETENTION_SWEEP_IST = "01:15";
/** E0.1 — the copilot ledger's own 180-day prune (owner ruling 2026-10-10, option a), after the sweep's slot. */
const COPILOT_ASK_PRUNE_IST = "01:20";
/**
 * PLAN 07c T8 / DD13 — the per-user daily rollup that the six-period briefs are served from.
 *
 * 02:00 IST, and the position in the grid is the reasoning. It must run AFTER the daily close
 * (23:59) so the day it rolls is settled, and after the retention sweep (01:15) because that one
 * takes ACCESS EXCLUSIVE on `events` to drop a partition and there is nothing to gain by queueing
 * behind it. It re-rolls a trailing window ending YESTERDAY rather than one day (`LOOKBACK_DAYS`),
 * so a correction landing on Monday for Friday's shift reaches the brief without anybody asking —
 * which is A5, and it is the reason this is a sweep rather than an incremental append.
 */
const USER_DAY_ROLLUP_IST = "02:00";
/**
 * E2.1 (#725) — the IPD nightly charges: five past IST midnight, once the day being billed is over. It posts every
 * unposted chargeable day up to YESTERDAY, so a night the worker missed is posted on the next run with its own dates;
 * a failed run retries on the next tick (the scheduler keys daily memory on `last_ok_at`).
 */
const IPD_NIGHTLY_CHARGES_IST = "00:05";

/**
 * Amendment 6 (the plan's own resolution to the T2/T4 wave-order contradiction; spike
 * question D measured that this seam is not merely unbound but EMPTY — all seven shipped
 * manifests declare `subscriptions: []`, and nothing anywhere joins a declaration to a
 * handler). This IS that join: walk every installed manifest's declared subscriptions and
 * look each `consumer` key up in `consumers`. A declared subscription with NO matching
 * handler is a BOOT ERROR, never a silent skip — that is what makes the seam load-bearing in
 * BOTH directions (a module that declares a subscription it cannot serve must fail loudly,
 * not silently drop deliveries).
 *
 * THE SEAM IS NOW FILLED: `worker.module.ts` installs `alertsManifest` and `worker.ts` passes
 * `{ [ALERTS_CONSUMER]: alertsConsumer(db) }`. Those two edits are ONE edit and must never be
 * split — installing the manifest without passing the handler makes the `throw` below fire at
 * worker boot, by design. The reverse (a handler with no declaration) is harmless but dead.
 */
export function buildSubscriptionBus(
  registry: ModuleRegistry,
  consumers: Record<string, Handler>,
): SubscriptionBus {
  const bus = new SubscriptionBus();
  // Decision 0085 — a module switched off consumes nothing: its subscriptions are not put on the bus, so its consumers
  // are never called (and a missing handler for an off module is not a boot error either).
  for (const manifest of registry.live()) {
    for (const sub of manifest.subscriptions) {
      const handler = consumers[sub.consumer];
      if (!handler) {
        throw new Error(
          `worker boot: module "${manifest.key}" declares a subscription to "${sub.event}" for ` +
            `consumer "${sub.consumer}", but no handler for that consumer was passed to registerAllJobs`,
        );
      }
      bus.on(sub.consumer, sub.event, handler);
    }
  }
  return bus;
}

/**
 * The FIVE interval cadences (D9, + Plan 10's pump, + Plan 11c's interface sweep), ONE WINDOW and
 * the retention trio — and nothing else `registerAllJobs` needs from config.
 *
 * IT IS A `Pick` OF `AppConfig`, DELIBERATELY, AND IT IS THE NARROWEST THING THAT WORKS.
 * `worker.ts` already holds the whole `AppConfig` (`app.get<AppConfig>(CONFIG)`) and passes it
 * unchanged — structural typing means production hands over what it already has, with no
 * adapter and no second source of truth for the key names. A TEST, meanwhile, supplies three
 * numbers and NOTHING ELSE: no `DATABASE_URL`, no `SECRET_KEY`, no ambient environment at all.
 * That asymmetry is the whole point of the parameter — see below.
 */
export type JobIntervals = Pick<
  AppConfig,
  | "workerDispatchIntervalMs"
  | "workerTimersIntervalMs"
  | "workerTempRolesIntervalMs"
  // Plan 10 D3: the notification pump's cadence (WORKER_NOTIFY_INTERVAL_MS, default 5 000).
  // WIDENING THIS `Pick` IS A TYPE EVENT, NOT A COSMETIC ONE (plan amendment 7): every
  // `JobIntervals` OBJECT LITERAL in the suite stops compiling until it carries the new key —
  // `CENSUS_INTERVALS` in `scheduler.test.ts` is the one that found it. Production is unaffected
  // because `worker.ts` passes the whole `AppConfig`, which satisfies the wider Pick structurally.
  | "workerNotifyIntervalMs"
  // PHASE O T4 — the channel ladder's own cadence, separate from the pump's.
  | "workerReachIntervalMs"
  // Plan 11a R0-2: NOT a cadence — the pump's STUCK WINDOW (`NOTIFY_STUCK_AFTER_MS`, default
  // 300 000). config.ts:62 parsed it and config.ts:101 exposed `cfg.notifyStuckAfterMs`, and
  // NOBODY READ IT: the registration below said `runNotifyPump(db, { now })`, so the pump always
  // fell back to its own `DEFAULT_STUCK_AFTER_MS` and an operator who set the key got exactly
  // nothing (plan-10 gate report §7.2 — proved by execution, not argued). Amendment 7's
  // prediction directly above held to the letter when this key was added: `CENSUS_INTERVALS`
  // stopped compiling until it carried it.
  | "notifyStuckAfterMs"
  // Plan 11a D6/D7: THE RETENTION TRIO, and none of them is a cadence either — `retentionSweep`
  // is a `dailyIst` job whose instant is the code constant above. They are here because Global
  // Constraint 14 says a key that ships must DEMONSTRABLY take effect, and this registration is
  // the only place an `AppConfig` value can reach the sweep. `retentionEnabled` in particular is
  // the difference between a mechanism that is inert by design and one that is inert by accident:
  // drop it here and the sweep falls back to its own `DEFAULT_ENABLED = false` and the owner's
  // signed-off window silently does nothing — the `NOTIFY_STUCK_AFTER_MS` defect exactly, on a
  // surface where the failure mode is either "records never deleted" or, if the fallback had gone
  // the other way, "records deleted that nobody authorised". Book V9 is its mutant.
  | "retentionEnabled"
  | "retentionEventsMonths"
  | "notifyRetainDays"
  // Plan 11c D6: the TENTH job's cadence (`WORKER_INTERFACE_SWEEP_INTERVAL_MS`, default 60 000).
  // A real `every` cadence this time, not a window and not a flag — so amendment 7's warning
  // above applies in its original form: adding this key stopped all THREE `JobIntervals` object
  // literals in the suite compiling until each carried it (`CENSUS_INTERVALS` in
  // `scheduler.test.ts`, `INTERVALS` in `jobs.test.ts`, and the builder in
  // `retention/sweep.test.ts`). That is the typechecker announcing a new job to every census
  // literal, which is exactly what a widened `Pick` is for.
  | "workerInterfaceSweepIntervalMs"
  // PLAN 17a T5 / DD20 — the FIFTEENTH job's cadence (`WORKER_LAB_SWEEP_INTERVAL_MS`, default
  // 60 000). A real `every` cadence, so amendment 7's warning applies in its original form and all
  // THREE `JobIntervals` object literals in the suite stopped compiling until each admitted it.
  // The FOURTEENTH job — the non-return sweep — is `dailyIst` and widened nothing, which is the
  // eighth job's shape: the two land in one commit and only one of them is a type event.
  | "workerLabSweepIntervalMs"
> & {
  /**
   * ICU IC-1 (#984) — the ICU clock's cadence, default 10 000 (`ICU_ALARM_SWEEP_MS`). OPTIONAL and not an `AppConfig` key:
   * the ladder's clocks are clinical constants, and the only caller that moves it is a scheduler test that must keep the
   * 10-second tick out of a window it is measuring for another job.
   */
  icuAlarmSweepIntervalMs?: number;
};

/** ICU IC-1 (#984) — the ICU clock ticks every 10 s: the ladder's first rung is a minute. */
export const ICU_ALARM_SWEEP_MS = 10_000;

/**
 * The TEN jobs on the clock (D2/D9/step 2 + Plan 10 D3 + Plan 11a D5/D6 + Plan 11c D6),
 * transcribed exactly — do not invent cadences.
 * `runDispatchCycle` every `workerDispatchIntervalMs` · `runDueTimers` every
 * `workerTimersIntervalMs` · `sweepExpiredTempRoles` every `workerTempRolesIntervalMs` ·
 * `sweepGuardianMajority` daily 00:05 IST · `sweepAppointmentNoShows` daily 23:55 IST ·
 * `runDailyClose` daily 23:59 IST, called as `runDailyClose(db, undefined, now)` ·
 * `runNotifyPump` every `workerNotifyIntervalMs` (Plan 10 D3) · `createEventPartitions` daily
 * 00:15 IST (Plan 11a D5) · `retentionSweep` daily 01:15 IST (Plan 11a D6/D7) ·
 * `sweepInterfaceHeartbeats` every `workerInterfaceSweepIntervalMs` (Plan 11c D6).
 *
 * `runDispatchCycle` takes T3's SHIPPED signature — `(db, bus, opts?: { batchSize?, lookback?,
 * maxAttempts?, now? })` since `39e520d` — and this registration THREADS `now` through it, the
 * same as the other five. It is `now` that reaches the dispatcher's backoff arithmetic
 * (`next_attempt_at = now + min(2^attempts, 60) s`), so dropping it here silently handed
 * production a different clock from the one the scheduler heartbeats with.
 *
 * THIS FUNCTION READS NO ENVIRONMENT. It used to call `loadConfig()`, which parses
 * `process.env` through a zod schema in which `DATABASE_URL` is REQUIRED with no default — so
 * a fake-clock unit test that touches no database still hard-failed wherever `DATABASE_URL`
 * was unset. CI sets only `TEST_DATABASE_URL`; the build host happens to carry `DATABASE_URL`
 * in `apps/core/.env` because it doubles as a dev machine. The result was a test that was
 * green on exactly one machine in the world and red on CI for six consecutive commits. The
 * caller resolves config; this function is handed the three numbers it actually uses.
 */
/**
 * PHARMACY P6 (patient messages) — the refill reminders, at 10:00 IST: inside the message hours
 * (08:00–21:00, D7), so nothing it queues waits overnight, and after the morning's first patients have
 * been served, so a reminder never races a refill bought at 09:00.
 */
const REFILL_REMINDERS_IST = "10:00";
/**
 * #1065 (ruling 0097) — yesterday's pharmacy exceptions to the owner's bell and phone, at the start of the owner's
 * day. Idempotent per day: each bell row is keyed by the day (`raiseNotice`), so a late first tick or a second
 * worker sends nothing twice; a day with no exceptions sends nothing.
 */
const PHARMACY_EXCEPTION_DIGEST_IST = "08:00";
const ROSTER_WINDOWS_IST = "01:30";
/** After the window sweep, and long before anybody opens a clinic. */
const ROSTER_PROPOSALS_IST = "02:10";

export function registerAllJobs(
  scheduler: Scheduler,
  db: Db,
  registry: ModuleRegistry,
  consumers: Record<string, Handler>,
  intervals: JobIntervals,
  /**
   * PHARMACY P6 (patient messages) — THE ADAPTER SET THE PUMP SENDS THROUGH, resolved by the caller
   * from its config (`worker.ts`: `adaptersFor(cfg)`). Until now nothing reached the pump but its own
   * console default, so `NOTIFY_PROVIDER` and `NOTIFY_PUSH_PROVIDER` were parsed and never obeyed — the
   * `NOTIFY_STUCK_AFTER_MS` scar twice over. Optional so every census test that registers the grid keeps
   * its shape; absent means the pump's console default, exactly as before. `jobs.test.ts` asserts a set
   * handed here is the one the registered job sends through.
   */
  notifyAdapters?: Record<NotifyChannel, ChannelAdapter>,
  /**
   * MEDICINE NICKNAMES (decisions 0051, 0055) — the WHOLE config, for the one job that needs the
   * chooser's and the reviewer's endpoints, the key file and the kill switch
   * (`proposeMedicineNicknames`, below). A parameter of its own rather than a wider `JobIntervals`:
   * it is not a cadence, and a census test that registers the grid has no reason to carry model
   * endpoints. Absent — every test that does not pass it — the job is registered, heartbeats, and
   * does nothing, which is also exactly what it does with `ALIAS_PIPELINE_ENABLED` off. The waits'
   * learning reads its switch (`flowFindings.enabled`) from here too; absent, it runs (its default).
   */
  aliasConfig?: AppConfig,
): void {
  const bus = buildSubscriptionBus(registry, consumers);

  scheduler.register({
    name: "runDispatchCycle",
    every: intervals.workerDispatchIntervalMs,
    run: async (now) => { await runDispatchCycle(db, bus, { now }); },
  });
  /*
   * E1.2 (decision 0064, owner yes 2026-10-11) — personal reminders fire on THIS tick rather than as
   * a job of their own: the 20 s cadence meets "within 60 s", and no new name moves the five job
   * censuses (jobs.test, scheduler.test, worker-runtime e2e, alerts-parity, the prod alert rules).
   * This job's staleness alert covers both. `finally`: a workflow timer that throws does not hold a
   * person's reminder back a tick.
   */
  scheduler.register({
    name: "runDueTimers",
    every: intervals.workerTimersIntervalMs,
    run: async (now) => { try { await runDueTimers(db, now); } finally { await runDueReminders(db, now); } },
  });
  scheduler.register({
    name: "sweepExpiredTempRoles",
    every: intervals.workerTempRolesIntervalMs,
    run: async (now) => { await sweepExpiredTempRoles(db, now); },
  });
  scheduler.register({
    name: "sweepGuardianMajority",
    dailyIst: GUARDIAN_MAJORITY_IST,
    run: async (now) => { await sweepGuardianMajority(db, now); },
  });
  /*
    HOW LONG PATIENTS WAIT (owner 2026-10-09) — the waits' nightly learning rides this OPD job at 23:55
    IST, AFTER the no-shows: the day's visits are done, and riding it adds no job, no census site and no
    pool client. `FLOW_FINDINGS_ENABLED` (default true) switches it; it calls no outside service. A
    failure is re-thrown with its own prefix so the heartbeat says which half failed — the no-shows
    have already been swept by then.
  */
  scheduler.register({
    name: "sweepAppointmentNoShows",
    dailyIst: APPOINTMENT_NO_SHOWS_IST,
    run: async (now) => {
      await sweepAppointmentNoShows(db, now);
      try {
        await runFlowLearning(db, aliasConfig?.flowFindings.enabled ?? true, now);
      } catch (err) {
        throw new Error(`flow learning: ${err instanceof Error ? err.message : String(err)}`);
      }
      /*
        #614 (plan P3, channels 2 and 3) — the desk's routing learning rides here too, last: the day's
        visits are done. Unlike the two above it may ask the desk's own chooser about MASKED sentences
        (the evaluation), and only when something was learned. No config — every test that does not
        pass one — is off. `DESK_ROUTING_LEARNING_ENABLED` (default false, decision 0051) switches it.
      */
      try {
        await runDeskRoutingLearning(db, {
          enabled: aliasConfig?.deskRouting.learningEnabled ?? false,
          chooser: aliasConfig === undefined ? null : routingChooserFor(aliasConfig),
          now,
        });
      } catch (err) {
        throw new Error(`desk routing learning: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  });
  // PLAN 14 T8 / DD14 — the ELEVENTH job. It emits `batch.expiring` at the 90/60/30-day thresholds,
  // ONCE per batch per threshold (idempotent through `stock_batches.expiry_notified_thresholds`),
  // and only for batches with stock somewhere. It is deliberately NOT an alert: the alerts consumer
  // routes three kinds and a fourth is a kernel change this phase has no ruling for. `now` is
  // threaded exactly as the other daily jobs thread it — the sweep measures a calendar distance
  // FROM it, so handing it a different clock would move every threshold.
  scheduler.register({
    name: "sweepBatchExpiry",
    dailyIst: BATCH_EXPIRY_IST,
    run: async (now) => { await sweepBatchExpiry(db, now); },
  });
  /**
   * PLAN 15 T4 / F1 — the surgeon-late flag, EVERY FIVE MINUTES rather than daily.
   *
   * It is a JOB and not a `setTimeout`, and the plan says so in as many words: a timeout dies with
   * the process, leaves no lock, and would fire twice on two workers and never after a restart. The
   * scheduler's pg-advisory lock is the whole reason this is safe to run in a two-process
   * deployment.
   *
   * ═══ SIXTY SECONDS, AND THE CADENCE WAS CHOSEN BY THE ALERTING RULE (finding T4-b) ═══
   *
   * The obvious cadence is five minutes: the rungs are at +15 and +30, and a two-case list does not
   * need scanning every minute. **It was written that way and then changed, because
   * `docker/prod/prometheus/alerts.yml` leg 1a thresholds every INTERVAL job at 300 s staleness** —
   * so a 300,000 ms job would page the on-call the first time it was one tick late, for ever. The
   * two repairs available were to widen that threshold for every interval job or to fit this job to
   * it; weakening a live production alert to accommodate a new job's convenience is the wrong trade,
   * and `alerts-parity.test.ts` requires exactly two staleness legs, so a third leg of its own is
   * not available either.
   *
   * At 60 s the job matches the existing model exactly (`sweepExpiredTempRoles` and
   * `sweepInterfaceHeartbeats` are both 60 s defaults) and the flag lands within a minute of the
   * rung rather than within five. The cost is one indexed query per minute over a list that has at
   * most a handful of live cases, and the job is idempotent per (case, rung) — it reads the event
   * stream before emitting — so a double run flags nothing twice.
   */
  scheduler.register({
    name: "flagLateSurgeons",
    every: 60_000,
    run: async (now) => { await flagLateSurgeons(db, now); },
  });
  scheduler.register({
    name: "runDailyClose",
    dailyIst: DAILY_CLOSE_IST,
    run: async (now) => { await runDailyClose(db, undefined, now); },
  });
  // Plan 10 D3: the notification pump. It threads `now` through exactly as the other six do —
  // `now` is what reaches the expiry gate, the quiet-hours window and the backoff arithmetic, so
  // dropping it here would hand production a different clock from the one the scheduler
  // heartbeats with. Correctness never rests on the advisory lock: the pump's own
  // `FOR UPDATE SKIP LOCKED` claim carries it (D2/D3).
  //
  // Plan 11a R0-2: `stuckAfterMs` is threaded HERE, and this line is the whole fix. This is the
  // one place an `AppConfig` value can reach the pump, because `worker.ts` hands this function
  // the whole config and the pump is constructed nowhere else. A wiring test in `jobs.test.ts`
  // registers through this exact call with a distinct value and asserts a stale `sending` row
  // flips under this job's own `run(now)` (Book R2) — asserting that config PARSES the key
  // would discharge nothing, which is what the dead key looked like for a whole plan.
  // #761 — the IPD attendant seam and the daily totals' approved template ids, from the config the caller resolved
  // (`aliasConfig`, the whole AppConfig). Without it (census tests) the template has no ids and is never sent.
  const ipdDailyTotals = aliasConfig?.ipdDailyTotals;
  const recipientResolvers = { attendant: ipdAttendantRecipient(ipdDailyTotals, aliasConfig?.secretKey) };
  const templateRegistrations = ipdTemplateRegistrations(ipdDailyTotals);
  scheduler.register({
    name: "runNotifyPump",
    every: intervals.workerNotifyIntervalMs,
    run: async (now) => {
      await runNotifyPump(db, {
        now, stuckAfterMs: intervals.notifyStuckAfterMs, ...(notifyAdapters === undefined ? {} : { adapters: notifyAdapters }),
        recipientResolvers, templateRegistrations,
      });
    },
  });
  /**
   * PHASE O T4 — THE CHANNEL LADDER. Separate job and separate cadence from the pump, because
   * they answer different questions: the pump asks *is there anything to send*, and this asks
   * *has anybody failed to answer for long enough that it should get louder*. Folding it into
   * the pump would have tied the loudness decision to the outbox's drain rate.
   *
   * It only ever WRITES to the outbox; the pump is still the only thing that sends. So a reach
   * sweep that runs while the provider is on the console sink is not wasted — the rows are
   * there, with their dedupe keys, and go out on the day the keys are generated.
   */
  scheduler.register({
    name: "runReachLadder",
    every: intervals.workerReachIntervalMs,
    run: async (now) => { await runReachLadder(db, now); },
  });
  // Plan 11a D5: THE EIGHTH JOB, and it needs no interval key — `dailyIst` registrations take
  // their instant from a code constant above, which is why this one does NOT widen `JobIntervals`
  // and no `JobIntervals` object literal had to change for it. What DID have to change are the
  // two CENSUSES (`scheduler.test.ts` and `test/worker-runtime.e2e.test.ts`): 7 → 8.
  //
  // `events` is RANGE-partitioned by IST month since 0016, and a month nobody created sends live
  // appends to the DEFAULT partition — the one partition the dispatcher's floor can never prune.
  // This job is what stops that happening, and it is idempotent (`create table if not exists`),
  // so a run that finds every month already there is a no-op rather than an error.
  scheduler.register({
    name: "createEventPartitions",
    dailyIst: CREATE_EVENT_PARTITIONS_IST,
    run: async (now) => { await createEventPartitions(db, now); },
  });
  // Plan 11a D6/D7: THE NINTH JOB. Unlike the eighth it DID widen `JobIntervals`, because all
  // three of its keys are values an operator sets and the plan requires each to demonstrably
  // reach this call (Global Constraint 14) — so this time the typechecker does announce the new
  // job to every `JobIntervals` object literal. The two CENSUSES still had to move by hand: 8 → 9
  // in `scheduler.test.ts` and in `test/worker-runtime.e2e.test.ts`.
  //
  // THE SWEEP IS INERT UNLESS `retentionEnabled` IS TRUE (Global Constraint 5). Registering it
  // unconditionally is deliberate: the job exists, heartbeats, and appears in the census on every
  // deployment, so an operator can see that retention is scheduled and doing nothing — which is a
  // very different thing from retention not being there at all.
  /**
   * PLAN 07c T8: THE THIRTEENTH JOB. Like the eighth it needs no `JobIntervals` key — its instant
   * is the code constant above and its lookback is a code constant in `rollup.ts` — so no
   * `JobIntervals` literal had to change for it.
   *
   * ═══ THE CENSUS LIVES IN FIVE PLACES, NOT THREE, AND THIS COMMENT USED TO UNDERCOUNT THEM ═══
   *
   * The comments on the eighth, ninth and tenth jobs say "both censuses" and name two. There are
   * FOUR test censuses and one production file, and this task found the missing two the expensive
   * way — by a verify run going red after they had been declared complete:
   *
   *   1. `src/kernel/worker/jobs.test.ts` — a COUNT (`toHaveLength`), 12 → 13.
   *   2. `test/alerts-parity.test.ts` — a count AND a named list, 12 → 13.
   *   3. `src/kernel/worker/scheduler.test.ts` — a NAMED ARRAY (`THE_THIRTEEN`) plus a spy plus a
   *      daily instant in the clock walk. No count to grep for.
   *   4. `test/worker-runtime.e2e.test.ts` — the same named array, independently.
   *   5. `docker/prod/prometheus/alerts.yml` — the alert rules, which (2) compares against this
   *      registry, so a job nobody added there is a RED TEST rather than a monitoring hole.
   *
   * Only (1) and (2) answer to `grep -rn "toHaveLength(12)"`, which is how (3) and (4) were
   * missed. They moved BY EXECUTION rather than by prediction, which is the friction working.
   *
   * It is registered UNCONDITIONALLY and is a no-op on a hospital with no active users, matching
   * the retention sweep's reasoning: a job that exists and heartbeats is visibly scheduled, which
   * is a very different thing from a job that is not there at all.
   */
  scheduler.register({
    name: "rollupUserDayFacts",
    dailyIst: USER_DAY_ROLLUP_IST,
    run: async (now) => {
      await rollupAll(db, collectDeskProviders(registry), istDayString(now), now);
    },
  });
  scheduler.register({
    name: "retentionSweep",
    dailyIst: RETENTION_SWEEP_IST,
    run: async (now) => {
      await retentionSweep(db, {
        now,
        enabled: intervals.retentionEnabled,
        eventsMonths: intervals.retentionEventsMonths,
        notifyRetainDays: intervals.notifyRetainDays,
      });
    },
  });
  /*
    E0.1 (decision 0064) — THE COPILOT ASK PRUNE, owner ruling 2026-10-10 (option a). ALWAYS ON: it
    does not read `retentionEnabled`, because ask rows are staff operational rows, not the patient
    event records the inert retention sweep (owner ruling 6) and its legal holds govern. Census moved
    by hand: jobs-count pins, the named arrays in `scheduler.test.ts` and `worker-runtime.e2e.test.ts`,
    `alerts-parity.test.ts`, and `docker/prod/prometheus/alerts.yml`.
  */
  scheduler.register({
    name: "pruneCopilotAsks",
    dailyIst: COPILOT_ASK_PRUNE_IST,
    run: async (now) => { await runCopilotAskPrune(db, { now }); },
  });
  // Plan 11c D6: THE TENTH JOB, and it is an `every` job whose cadence is a real operator key —
  // so unlike the eighth it widened `JobIntervals` (see the Pick above), and unlike the ninth the
  // key it added is an actual CADENCE rather than a value the run body reads. All three
  // `JobIntervals` object literals therefore stopped compiling until each admitted it, and the
  // three CENSUSES still had to move by hand: 9 → 10 in `scheduler.test.ts`, in
  // `test/worker-runtime.e2e.test.ts`, and in `test/alerts-parity.test.ts`'s count pin — the last
  // of which also mirrors this registration into `docker/prod/prometheus/alerts.yml`, so a tenth
  // job that nobody added to the alert rules is a RED TEST rather than a silent monitoring hole.
  //
  // `intervals.workerInterfaceSweepIntervalMs` is passed as `every` and NOT as an argument to the
  // sweep: the cadence is how often the registry is inspected, while how long each device may stay
  // quiet is that device's OWN `stale_after_ms` column (D6). Confusing the two would replace a
  // per-device window with a global one, which is the mutant Book V9 kills.
  scheduler.register({
    name: "sweepInterfaceHeartbeats",
    every: intervals.workerInterfaceSweepIntervalMs,
    run: async (now) => { await sweepInterfaceHeartbeats(db, now); },
  });
  /**
   * PLAN 17a T5 / DD20 — THE FOURTEENTH AND FIFTEENTH JOBS, and they land in ONE commit with all
   * four censuses and `alerts.yml`, which is the edit Plan 14 T8's Files list named only half of
   * (its finding F14, and the docstring in `alerts-parity.test.ts` predicted it in advance).
   *
   * ═══ NEITHER PLACES AN ORDER (DD8) ═══
   *
   * Both call `advanceOrderItem` and emit; neither resolves an encounter. The worker registers NO
   * encounter resolver (phase 0 §6A.1), so a `placeOrder` from here would fail with
   * `unknown_encounter` for a visit that exists — the right failure, and the reason the reflex
   * placement 17b ships runs inside the VERIFYING transaction rather than in a sweep.
   *
   * `collectOrderKinds(registry)` rather than a captured constant: `advanceOrderItem` validates
   * against the declarations of the INSTALLED manifests, and this process installs its own set.
   * The call also fails loudly at boot if two manifests claim one kind, in the WORKER as well as
   * in the API — which is the half phase 0 could not exercise because nothing claimed a kind.
   */
  const orderKinds = collectOrderKinds(registry);
  scheduler.register({
    name: "sweepLabNonReturn",
    // 07:00 IST, half an hour after the batch-expiry sweep: a lab reception reads the
    // "never came back" worklist at the start of the shift, alongside yesterday's expiries.
    dailyIst: LAB_NON_RETURN_IST,
    run: async (now) => { await sweepLabNonReturn(db, now, orderKinds); },
  });
  /**
   * #934 — the lab slip sweep rides the SLA sweep's job (no new job, so the worker pool and the job
   * censuses do not move): a slip read left `reading` past two minutes is failed, and a discarded or
   * never-attached slip's image leaves the document store at 90 days. It needs the store, which only
   * a worker given its config has; without one (every census test) it does not run.
   */
  const slipStore = aliasConfig === undefined ? null : new DiskDocumentStore(aliasConfig.documentStorePath);
  scheduler.register({
    name: "sweepLabSla",
    every: intervals.workerLabSweepIntervalMs,
    run: async (now) => {
      await sweepLabSla(db, now);
      if (slipStore !== null) await sweepLabSlips(db, slipStore, now);
    },
  });
  /**
   * E3.2 (#595) — THE LAB CRITICAL LADDER. Every minute, for `sweepCriticalChaser`'s reason: its
   * rungs are 15 minutes apart, and a sweep coarser than the window it enforces cannot enforce it.
   * A literal cadence, not a `JobIntervals` key (16c's reason). It writes a rung and one event; the
   * alerts consumer turns that into a row in front of the rung's people.
   */
  scheduler.register({
    name: "sweepLabCriticalLadder",
    every: 60_000,
    run: async (now) => { await sweepLabCriticalLadder(db, now); },
  });
  /**
   * PLAN 16c CLOSE / F11 — THE SIXTEENTH JOB, and it exists because a constant lied.
   *
   * `PICK_RESERVATION_MINUTES = 30` and D2 promised that a pharmacy pick releases its batch if the
   * patient never pays. `pick.ts` wrote `expires_at`; nothing read it. An abandoned pick therefore
   * held `qty_reserved` for ever, and because `fefoPick` and `balances` both subtract reserved
   * stock, the counter reported short stock on a full shelf.
   *
   * EVERY MINUTE, not daily: the window it enforces is thirty minutes, and a sweep coarser than the
   * thing it measures cannot enforce it. The literal cadence follows `flagLateSurgeons` (Plan 15
   * T4) rather than a new config key — widening `JobIntervals` is a type event that stops every
   * census literal in the suite from compiling, and this job has no operator knob worth that.
   *
   * It takes `orderKinds` for the same reason `sweepLabNonReturn` does: cancelling a dispense
   * cancels its `medication` order items, and `advanceOrderItem` validates against the INSTALLED
   * manifests' declarations rather than a captured constant.
   */
  scheduler.register({
    name: "sweepExpiredPharmacyPicks",
    every: 60_000,
    run: async (now) => { await sweepExpiredPicks(db, orderKinds, now); },
  });
  /**
   * ═══ PLAN 18a-iii T5 / D7 — THE SEVENTEENTH AND EIGHTEENTH, AND THEY GIVE A PROMISE A VOICE ═══
   *
   * 18a shipped the critical-communication SLA as a governed tier book and made it RECORD-ONLY: the
   * book says a red finding must reach a clinician within N minutes, and until now nothing in the
   * building ever asked whether it had. `imaging_critical_findings`' own header left the note that
   * the ladder chasing an unacknowledged critical at 02:00 would be 18a-iii's. These are it.
   *
   * **Neither has teeth.** Each writes one mark saying it escalated and emits one event; the alerts
   * consumer turns that into a row in front of a duty manager. Nothing changes a study's status,
   * closes a finding or marks a report read — D7 is explicit that these SLAs get a voice, and the
   * two facts a chaser would most naturally "fix" are precisely the two whose value is that a HUMAN
   * asserted them.
   *
   * EVERY MINUTE for the critical chaser, and it is `sweepExpiredPharmacyPicks`' argument verbatim:
   * the windows it enforces are stated in MINUTES by the tier book, and a sweep coarser than the
   * thing it measures cannot enforce it. A literal cadence rather than a `JobIntervals` key for the
   * same reason 16c gave — widening that type stops every census literal in the suite from
   * compiling, and neither of these has an operator knob worth that.
   *
   * The Watchman runs at `08:00` IST, ONCE A DAY, and the difference from its twin is the point: it
   * measures a window of HOURS, and the person who acts on it is a duty manager starting a shift.
   * A minute-by-minute unread sweep would produce the same alert at 03:00 to nobody.
   */
  scheduler.register({
    name: "sweepCriticalChaser",
    every: 60_000,
    run: async (now) => { await sweepCriticalChaser(db, now); },
  });
  scheduler.register({
    name: "sweepUnreadWatchman",
    dailyIst: RADIOLOGY_UNREAD_WATCHMAN_IST,
    /**
     * 18-S RS8c — two more daily radiology chases ride this 08:00 IST job rather than two new jobs
     * (each new job is a seven-site census, and all three are the same shape: a mark, one event): the
     * follow-up that passed its due day (`imaging.followup_overdue`, once per row) and the month-just-
     * closed's random peer-review sample (idempotent; a no-op every day after the first).
     *
     * #1085 (IM6c) — and the imaging MORNING SWEEP, last, on the same job for the same reason (no new
     * job, no new census site): yesterday's no-shows, the register check, the HOD's digest and the
     * patient reminders (off until the templates are approved). Each writes one run row a day and a
     * second run does nothing (`modules/radiology/automation.ts`).
     */
    run: async (now) => {
      await sweepUnreadWatchman(db, now);
      await sweepOverdueFollowups(db, now);
      await sweepPeerSample(db, now);
      await runMorningSweep(db, now);
    },
  });
  /**
   * PHASE R (R7) — the NINETEENTH, and the roster's first scheduled job.
   *
   * The duty-window horizon is rolling (ninety days), so something must roll it. `dailyIst("01:30")`
   * is after IST midnight — so "today" is the day it extends from — and long before any clinic
   * opens. It is idempotent: re-materialising a stretch supersedes the old rows and writes the new
   * ones identically, so a double run changes nothing.
   *
   * **AND THE CENSUS TAX IS SEVEN SITES, WHICH THE COMMENT IN `worker-runtime.e2e.test.ts` HAD TO
   * CORRECT TWICE** — four, then five, then seven. Its own conclusion is the instruction that was
   * followed here: *a `toHaveLength` grep cannot find a census expressed as a NAMED ARRAY, so run
   * the whole `test/` directory.* Every number this registration moved was read off a failing run.
   */
  scheduler.register({
    name: "sweepRosterWindows",
    dailyIst: ROSTER_WINDOWS_IST,
    run: async (now) => { await sweepRosterWindows(db, now); },
  });

  /**
   * PHASE R (R9) — the monthly draft. Registered DAILY and returning early on every day but the
   * 20th, because the scheduler has `every(ms)` and `dailyIst` and no monthly cadence; adding one
   * would mean editing `scheduler.ts` — a file every lane shares — to serve one caller. Idempotent:
   * a unit that already has next month is skipped, so a double run drafts nothing twice.
   */
  scheduler.register({
    name: "runMonthlyProposals",
    dailyIst: ROSTER_PROPOSALS_IST,
    run: async (now) => { await runMonthlyProposals(db, now); },
  });
  /**
   * PHARMACY P6 (patient messages) — the refill reminders, once a day at 10:00 IST. It only ENQUEUES
   * (for opted-in patients, once per dispense — the dedupe key is the dispense) and the pump sends, so
   * on a hospital still on the console sink it heartbeats and queues exactly what a live gateway would
   * send. With no pharmacy phone recorded it holds everything and says so (`held`).
   */
  scheduler.register({
    name: "runRefillReminders",
    dailyIst: REFILL_REMINDERS_IST,
    run: async (now) => { await runRefillReminders(db, now); },
  });
  /**
   * #1063 — THE WEEKLY EXPIRY ACTION LIST, Monday 07:00 IST. Registered DAILY at 07:00 (no weekly cadence; the
   * monthly proposals are the precedent): a tick runs only when no run happened since the latest Monday 07:00, so a
   * worker down on Monday catches up the next morning and a Run now that week stands. It drafts at most one open
   * agent return per supplier and never approves, dispatches or writes off (`modules/pharmacy/expiry-actions.ts`).
   */
  scheduler.register({
    name: "runExpiryActions",
    dailyIst: EXPIRY_ACTIONS_IST,
    run: async (now) => { await runWeeklyExpiryActions(db, now); },
  });
  /**
   * #1065 (ruling 0097) — THE OWNER'S PHARMACY DIGEST, once a day at 08:00 IST, for the day before: every exception
   * (refunds, discounts above 10%, stock adjustments and write-offs, MRP revisions, leakage, cash short or over,
   * dearer purchases, supplier credits below the debit note, paper sales entered late) counted and summed into one
   * bell row per owner, which the phone relay turns into one notification. Re-runs raise nothing twice.
   */
  scheduler.register({
    name: "sendPharmacyExceptionDigest",
    dailyIst: PHARMACY_EXCEPTION_DIGEST_IST,
    run: async (now) => { await sendPharmacyExceptionDigest(db, now); },
  });
  /**
   * SPEC #1067 — the pharmacy's suggested min / reorder / max, Monday 06:00 IST. Registered DAILY at 06:00 (the
   * scheduler has no weekly cadence) and the run itself decides: it runs when no weekly run exists since the latest
   * Monday 06:00 IST, so a worker that was down on Monday catches up the next morning, and it heartbeats every day.
   * It writes suggestions only; no level changes until a person accepts one.
   */
  scheduler.register({
    name: "runLevelSuggestions",
    dailyIst: LEVEL_RUN_IST,
    run: async (now) => { await runWeeklyLevelSuggestionsIfDue(db, now); },
  });
  /**
   * 18-S RS11 T3 — THE OVERDUE-QA SWEEP. A machine whose QA is past due (the record's next-due
   * date, or performed + 2 years — owner ruling 5) goes to `qa_blocked` through the same writer a
   * failed QA uses; only a passing QA lifts it (`aerb/qa.ts`). HOURLY rather than daily, because it
   * blocks only an `available` machine — one with a patient on the table at 00:00 is caught the
   * next hour it is free, not the next day. Idempotent: a blocked machine is not touched again.
   * The device kind's vocabulary comes from the installed registry, the controller's own source.
   */
  const resourceKinds = collectResourceKinds(registry);
  scheduler.register({
    name: "sweepOverdueQa",
    every: 3_600_000,
    run: async (now) => { await sweepOverdueQa(db, resourceKinds, now); },
  });
  /**
   * 18-S RS10 T2 — THE HOD'S ESCALATIONS, ON THE OBLIGATION SPINE. Every minute (the shortest cause
   * is a 15-minute STAT clock), recompute the radiology causes, start a kernel obligation for a new
   * one and resolve one whose cause cleared; the kernel's own timers, ladder and alerts do the rest.
   * Idempotent and serialised by an advisory lock (`modules/radiology/escalations.ts`).
   */
  scheduler.register({
    name: "sweepImagingEscalations",
    every: 60_000,
    run: async (now) => { await sweepImagingEscalations(db, now); },
  });
  /**
   * 20-U infra (owner 2026-10-04, board "When the screens are dark") — the who-is-on board prints
   * itself at 20:00 and 08:00 IST. ONE job, every minute, rather than two `dailyIst` registrations:
   * two instants a day would be two names in a seven-site census, and the print record
   * (`roster_board_prints`, unique on the instant, under an advisory lock) is already the memory a
   * daily heartbeat would be. It does nothing on 1438 ticks of 1440; a worker back within two hours
   * of an instant still prints it, and later than that does not (a stale rota is worse than none).
   */
  scheduler.register({
    name: "printRosterBoard",
    every: 60_000,
    run: async (now) => { await printBoardIfDue(db, now); },
  });
  /**
   * MOBILE §3i (owner 2026-10-07) — THE NOTICES ONLY A CLOCK CAN RAISE. A duty that starts in an
   * hour (and, for a night or a take, twelve hours ahead), and "patients are ready and you are not
   * in". Nothing happened at those instants, so no event exists for the alerts consumer to echo;
   * this reads the published roster and today's doctor-days every minute and raises what is due,
   * each under a key that absorbs a second tick (`kernel/alerts/notices.ts`). ONE job for both, for
   * the reason `printRosterBoard` is one: a name in the scheduler census per sweep, not per sentence.
   */
  scheduler.register({
    name: "sweepStaffNotices",
    every: 60_000,
    // An approval past its deadline tells its deciders once (decision 0043) — same clock, same job.
    // E4.2 (#734): the inpatient rounds clock (08:00 cover hand-over, 14:00 / 16:00 round nudges) rides this tick too —
    // no job (and no pool client) of its own; it runs last, so a failure there never keeps the others from running.
    // Stores S3 (#1113, decision 12): the Stores chaser's internal nudges (one per ticket per step, `stores_nudges`)
    // and S2c's "Pass overdue" ride this minute too, for the reason this job is one: no new name in the census.
    run: async (now) => {
      await sweepDutyReminders(db, now); await sweepQueueNudges(db, now); await sweepOverdueApprovals(db, now); await runStoresChaser(db, now);
      // Review of 72f10b68: the rounds clock never fails the tick silently nor masks the others — logged, then rethrown.
      try {
        // Decision 0085: the rounds clock is the inpatient module's — it runs only while `ipd` is on.
        if (isModuleOn("ipd")) await sweepIpdRoundsClock(db, now);
      } catch (e) {
        roundsClockLog.error(`sweepIpdRoundsClock failed: ${e instanceof Error ? e.message : String(e)}`);
        throw e;
      }
    },
  });
  /**
   * MEDICINE NICKNAMES (owner 2026-10-08: "switch ON medicine nicknames") — the words doctors typed
   * that the catalogue could not answer go through the automatic pipeline, HOURLY (`sweepOverdueQa`'s
   * cadence and alerting leg: nothing here is urgent, and each word is up to three calls to two
   * outside providers). OFF by default: with `ALIAS_PIPELINE_ENABLED` false `runAliasJob` builds no
   * model client and returns before its first query. Its caps (40 a run, 300 a
   * day) are settings. Registered unconditionally, like the retention sweep: the job exists, beats
   * and is in every census whether or not the switch is on.
   */
  scheduler.register({
    name: "proposeMedicineNicknames",
    every: 3_600_000,
    run: async (now) => { await runAliasJob(db, aliasConfig, now); },
  });
  /*
   * TELE-CALL (owner 2026-10-09) — a covered tele appointment becomes a visit in the doctor's line
   * when its slot is reached. Every minute, because the slot is a time the patient was promised;
   * `now` is threaded so the "is it due" comparison is the tick's own. A tick with nothing due
   * runs one indexed read and writes nothing.
   */
  scheduler.register({
    name: "openDueTeleVisits",
    every: 60_000,
    run: async (now) => { await openDueTeleVisits(db, now); },
  });
  /**
   * STAFF ATTENDANCE (owner 2026-10-09) — HMIS's copy of the attendance system ("bioattend"), EVERY
   * TWO MINUTES: the guide asks for punches every one to five, and 120 s sits inside the interval
   * alert's 300 s. ONE job for punches, today, the half-hourly reference data and the nightly month
   * re-read (`modules/attendance/sync.ts` stages them by their own cadences) — a name in the census
   * per job, not per endpoint. OFF unless the API key file is there AND `ATTENDANCE_SYNC_ENABLED` is
   * true: until then it beats and makes no call. It reads the whole config the alias job is handed
   * (the base URL, the switch, the key file's path); absent — a census test — it does nothing.
   */
  scheduler.register({
    name: "syncAttendance",
    every: 120_000,
    run: async (now) => { await syncAttendance(db, aliasConfig?.attendance, now); },
  });
  /*
   * ═══ #833 / DECISION 0085 — THE FOUR IPD JOBS, REGISTERED DARK ═══
   * Each registers whatever `HMIS_MODULES_ON` says, so `alerts.yml` and the censuses carry it from the day the seams
   * land; while its module is off, `runIfModuleOn` never calls the body and the tick only heartbeats. The bodies arrive
   * with their modules: sweepTasks (tasks; the waste and meal clocks ride it), lapseBedReservations (ipd; the ER
   * clocks ride it), sweepIpdNursing (ipd; the eMAR sweep rides it), postNightlyIpdCharges (ipd; the bill desk's
   * nightly rides it).
   */
  /**
   * E0.1 TASK ENGINE (issue #713) — THE TASK CLOCK, every minute: a worker whose shift ended hands
   * their tasks back to the pool, an assignment not accepted in its window goes to the next worker,
   * the pool is offered again, and a late task climbs its ladder ONCE per rung. Small batches; each
   * act re-checks its precondition under the row lock, so a second tick changes nothing.
   */
  scheduler.register({
    name: "sweepTasks",
    every: 60_000,
    /*
     * E1.7 BIO-MEDICAL WASTE (issue #724) — the waste STORAGE CLOCK rides this tick rather than holding a pool client
     * of its own (the `runDueTimers` + `runDueReminders` shape): bags still on the premises warn at 36 h and alert at
     * 48 h from generation. `runTaskAndWasteClocks` runs each in its own try/catch, so a failure in either never stops
     * or masks the other. Importing the bmw
     * index here is ALSO what defines the `bmw_collection` task kind in the worker (tasks MAP §4).
     * Decision 0085: the tick does nothing while `tasks` is off, and each riding clock runs only while its own module is on.
     */
    run: async (now) => { await runIfModuleOn("sweepTasks", "tasks", () => runTaskAndWasteClocks(db, now)); },
  });
  /*
   * IPD BEDS E1.1 (#718) — a bed held for a patient lapses back after two hours (spec §4.1). Every minute,
   * the `sweepExpiredPharmacyPicks` cadence: a hold is a promise to a desk, and a coarser sweep would keep a
   * bed off the board past its time. Idempotent (each lapse re-checks under the bed's lock); a tick with
   * nothing due runs one indexed read (`ipd_bed_reservations_due_idx`) and writes nothing.
   */
  scheduler.register({
    name: "lapseBedReservations",
    every: 60_000,
    // ER lanes 1–5 (#808–#812): the ER pre-alert lapse, the re-triage, care and MLC clocks and the boarding sweep ride this
    // job — no job, no pool client of their own; each in its own try, so a failing one never stops the bed lapse.
    // Decision 0085: the bed lapse runs while `ipd` is on, the ER clocks while `emergency` is on.
    run: async (now) => {
      await runIfModuleOn("lapseBedReservations", "ipd", () => lapseBedReservations(db, now));
      if (isModuleOn("emergency")) {
        try { await lapseErPreAlerts(db, now); } catch (e) { erLog.error(`lapseErPreAlerts failed: ${e instanceof Error ? e.message : String(e)}`); }
        // ER lane 2 (#809): the re-triage clock — one task per overdue re-triage, one climb 15 min later.
        try { await sweepErTriageClocks(db, now); } catch (e) { erLog.error(`sweepErTriageClocks failed: ${e instanceof Error ? e.message : String(e)}`); }
        // ER lane 3 (#810): criticals to the ER doctor of record (and the climb), unanswered specialty calls, unsigned verbal orders.
        try { await sweepErCareClocks(db, now); } catch (e) { erLog.error(`sweepErCareClocks failed: ${e instanceof Error ? e.message : String(e)}`); }
        // ER lane 4 (#811): the MLC clocks — the police intimation task (1 h) and its climb, the countersign breach (24 h).
        try { await sweepErMlcClocks(db, now); } catch (e) { erLog.error(`sweepErMlcClocks failed: ${e instanceof Error ? e.message : String(e)}`); }
        // ER lane 5 (#812): a boarding patient leaves the ER when IPD places the bed (or stops boarding if the admission is cancelled).
        try { await sweepErBoarding(db, now); } catch (e) { erLog.error(`sweepErBoarding failed: ${e instanceof Error ? e.message : String(e)}`); }
      }
    },
  });
  /*
   * IPD NURSING E4.1 (#733) — the nursing clock, every minute: an admission with no nursing assessment one hour after
   * admission raises ONE alert to the nursing supervisors; an early-warning alert unacknowledged for 10 minutes goes to
   * them once per band (spec §4.5, §4.10 edge 12). Idempotent (a partial unique and a stamp under the admission's lock);
   * a tick with nothing due runs two indexed reads and writes nothing.
   */
  scheduler.register({
    name: "sweepIpdNursing",
    every: 60_000,
    // E4.3 (#735): the eMAR's minute sweep rides this job (no job, no pool client of its own): it tops up the dose
    // schedule, marks a dose past its window MISSED with one notice per dose, and nudges unsigned verbal orders. Its own
    // try: a failing eMAR sweep never stops the nursing clock. WM-1 (#982): the ward's shift maps ride it too (carry-over
    // at shift start, unassigned beds, the ratio), one transaction per ward, in its own try. WM-2 (#983): the restraint
    // step (a missed 2-hourly check alerts once; an order 24 hours without review lapses), one transaction per episode.
    run: async (now) => {
      await runIfModuleOn("sweepIpdNursing", "ipd", async () => {
        await sweepIpdNursing(db, now);
        try { await sweepIpdEmar(db, now); } catch (e) { emarLog.error(`sweepIpdEmar failed: ${e instanceof Error ? e.message : String(e)}`); }
        try { await sweepWardShifts(db, now); } catch (e) { wardLog.error(`sweepWardShifts failed: ${e instanceof Error ? e.message : String(e)}`); }
        try { await sweepWardSafety(db, now); } catch (e) { wardLog.error(`sweepWardSafety failed: ${e instanceof Error ? e.message : String(e)}`); }
      });
    },
  });
  /*
   * ICU IC-1 (#984, decision 0090) — THE ICU CLOCK, every 10 s: the alarm ladder (bed nurse 60 s → station 60 s → duty
   * doctor 120 s → intensivist), feed gaps from the gateway's heartbeat verdict, device links whose stay ended, the next
   * bundle of every standing trigger, and hourly the raw numerics partitions past 72 hours. Its own job because the ladder's
   * first rung is a minute: a 60-second tick could hold a life-threatening alarm on one rung for two. Idempotent and
   * multi-process-safe (each climb under the alarm's row lock). A no-op while `icu` is off.
   */
  scheduler.register({
    name: "sweepIcuAlarms",
    every: intervals.icuAlarmSweepIntervalMs ?? ICU_ALARM_SWEEP_MS,
    run: async (now) => { await runIfModuleOn("sweepIcuAlarms", "icu", async () => { await sweepIcuAlarms(db, now); }); },
  });
  /**
   * E2.1 (#725) — THE THIRTY-SECOND JOB, `dailyIst` 00:05: rent, nursing and RMO lines for every admission, one per
   * admission, day and component (a unique index — a rerun posts nothing). Batches of admissions, each in its own
   * transaction; idempotent and multi-process-safe on its own.
   */
  scheduler.register({
    name: "postNightlyIpdCharges",
    dailyIst: IPD_NIGHTLY_CHARGES_IST,
    // E2.3 (#727): the deposit ladder and the daily totals ride this job, after the posting — no job of their own.
    run: async (now) => {
      await runIfModuleOn("postNightlyIpdCharges", "ipd", async () => { await postNightlyIpdCharges(db, now); await runIpdBillDeskNightly(db, now); });
    },
  });
  /**
   * DOCTOR DESK DD-report v0 — THE UNIT REPORT AT 08:00 IST, the take boundary (plan D-G): one report
   * per counting unit for the 24 h that ended, counts only, a bell to the unit head. A `dailyIst` job,
   * so it adds nothing to the interval pool arithmetic (`client.test.ts`). Idempotent per unit per day
   * (advisory lock + the run row), so a restart at 08:00 sends nothing twice.
   */
  /**
   * HR-0 (#1178) — ACCESS CLOSES AFTER THE LAST WORKING DAY: every person on notice whose last working
   * day has ended in IST becomes Left, their login closes (sessions and phones), and their roster places
   * end from the next day. EVERY TWO MINUTES, not the fifteen first planned: `alerts.yml` leg 1a calls an
   * interval job stale at 300 s (the reason this file's other `every` jobs fit inside it), and a tick with
   * nobody due is one indexed read that writes nothing.
   */
  scheduler.register({
    name: "closeAccessDue",
    every: 120_000,
    run: async (now) => { await closeAccessDue(db, now); },
  });
  scheduler.register({
    name: "sendUnitReports",
    dailyIst: DOCTOR_DESK_UNIT_REPORT_IST,
    run: async (now) => { await sendUnitReports(db, now); },
  });
  /**
   * HR-1 (#1179) — CREDENTIAL EXPIRY REMINDERS at 07:00 IST: one notice per credential per threshold
   * (90, 60, 30 days before `valid_to`) to the holder and their department's roster publishers. A
   * `dailyIst` job; the spent thresholds (`hr_credential_reminders`) make a second run send nothing.
   */
  scheduler.register({
    name: "sendCredentialReminders",
    dailyIst: HR_CREDENTIAL_REMINDERS_IST,
    run: async (now) => { await sendCredentialReminders(db, now); },
  });
  /**
   * HR-2 (#1180) — LEAVE. `accrueLeave` credits the month before on the 1st (EL, pro rata to the days
   * employed); `closeLeaveYear` closes the year on 1 January (lapse, carry forward up to the cap, the
   * encash list, the new year's CL/ML/academic). Both are `dailyIst`, heartbeat every day and work on
   * their day only; a ledger period makes a second run write nothing.
   */
  scheduler.register({
    name: "accrueLeave",
    dailyIst: HR_LEAVE_ACCRUAL_IST,
    run: async (now) => { await accrueLeave(db, now); },
  });
  scheduler.register({
    name: "closeLeaveYear",
    dailyIst: HR_LEAVE_YEAR_END_IST,
    run: async (now) => { await closeLeaveYear(db, now); },
  });
  /**
   * HR-9 (#1236) — COMP OFF at 02:30 IST: one `earned` ledger row per person for each of the last 7 days worked
   * on a day off or a holiday, and one `lapse` on the 61st day for what was not used. A ledger period per day
   * worked makes a second run write nothing.
   */
  scheduler.register({
    name: "runCompOff",
    dailyIst: HR_COMP_OFF_IST,
    run: async (now) => { await runCompOff(db, now); },
  });
}

const clockLog = new Logger("worker.sweepTasks");
const emarLog = new Logger("worker.ipdEmar");
const wardLog = new Logger("worker.ipdWard");
const erLog = new Logger("worker.erPreAlerts");
const roundsClockLog = new Logger("worker.ipdRoundsClock");

/**
 * Decision 0085 — a clock that rides another module's tick (the waste clock on the task clock's) runs only while its own
 * module is on; off, it is a no-op and the tick carries on with the others.
 */
function whenModuleOn<F extends (db: Db, now: Date) => Promise<unknown>>(key: DarkModuleKey, fn: F): F {
  return (async (db: Db, now: Date) => (isModuleOn(key) ? fn(db, now) : undefined)) as F;
}

/**
 * E1.7 (PR #749 review) — the task clock and the waste storage clock share one tick. Each runs in its own try/catch
 * and logs its own failure, so a failure in either never stops the other (the 48-hour alarm still rings when the
 * task sweep throws) and never masks it: the first failure is rethrown after both have run, so the scheduler still
 * records the tick as failed. `sweeps` is injectable for `task-clock.test.ts`.
 *
 * E4.4 DIET (#736) — the MEAL CLOCK rides the same tick (no pool client of its own, the bmw precedent): every meal
 * past its cut-off and not yet served gets its lists built (`buildDueLists`, idempotent). Same try/catch rule.
 *
 * CN-1 CANTEEN (#977) — and a bed's UPI order nobody confirmed at the counter within 30 minutes is cancelled, never
 * served (`cancelStaleBedOrders`). Same try/catch rule.
 *
 * HK-1 (#973) — the housekeeping ROUNDS CLOCK rides it too (`runRoundsClock`: each area's round of the slot now, and
 * rounds missed past their grace), while `housekeeping` is on. Same try/catch rule.
 *
 * LD-1 (#978) — the LINEN CLOCK rides it too (`runLinenClock`: chemotherapy holds past their 48 hours are released,
 * and each live ward's pickup and delivery rounds of the slot now are raised), while `linen` is on. Same try/catch rule.
 */
export async function runTaskAndWasteClocks(
  db: Db, now: Date,
  sweeps: {
    sweepTasks: typeof sweepTasks; sweepBmwStorage: typeof sweepBmwStorage; buildDueLists?: typeof buildDueLists;
    cancelStaleBedOrders?: (db: Db, now: Date) => Promise<number>;
    runRoundsClock?: typeof runRoundsClock; runLinenClock?: typeof runLinenClock;
  } = {
    sweepTasks, sweepBmwStorage: whenModuleOn("bmw", sweepBmwStorage), buildDueLists: whenModuleOn("diet", buildDueLists),
    cancelStaleBedOrders: whenModuleOn("canteen", (d: Db, n: Date) => cancelStaleBedOrders(d, n)),
    runRoundsClock: whenModuleOn("housekeeping", runRoundsClock), runLinenClock: whenModuleOn("linen", runLinenClock),
  },
): Promise<void> {
  let first: unknown = undefined;
  try {
    await sweeps.sweepTasks(db, now);
  } catch (e) {
    clockLog.error(`sweepTasks failed: ${e instanceof Error ? e.message : String(e)}`);
    first = e;
  }
  try {
    await sweeps.sweepBmwStorage(db, now);
  } catch (e) {
    clockLog.error(`sweepBmwStorage failed: ${e instanceof Error ? e.message : String(e)}`);
    first ??= e;
  }
  if (sweeps.buildDueLists !== undefined) {
    try {
      await sweeps.buildDueLists(db, now);
    } catch (e) {
      clockLog.error(`buildDueLists failed: ${e instanceof Error ? e.message : String(e)}`);
      first ??= e;
    }
  }
  if (sweeps.cancelStaleBedOrders !== undefined) {
    try {
      await sweeps.cancelStaleBedOrders(db, now);
    } catch (e) {
      clockLog.error(`cancelStaleBedOrders failed: ${e instanceof Error ? e.message : String(e)}`);
      first ??= e;
    }
  }
  if (sweeps.runRoundsClock !== undefined) {
    try {
      await sweeps.runRoundsClock(db, now);
    } catch (e) {
      clockLog.error(`runRoundsClock failed: ${e instanceof Error ? e.message : String(e)}`);
      first ??= e;
    }
  }
  if (sweeps.runLinenClock !== undefined) {
    try {
      await sweeps.runLinenClock(db, now);
    } catch (e) {
      clockLog.error(`runLinenClock failed: ${e instanceof Error ? e.message : String(e)}`);
      first ??= e;
    }
  }
  if (first !== undefined) throw first;
}
