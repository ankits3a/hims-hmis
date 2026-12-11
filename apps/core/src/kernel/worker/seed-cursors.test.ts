import { sql } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { appendEvent } from "../events/append";
import { SubscriptionBus } from "../events/subscriptions";
import { runDispatchCycle } from "../events/dispatcher";
import { withTx, Db } from "../db/client";
import { ALERTS_CONSUMER } from "../alerts/consumer";
import { NOTIFY_CONSUMER } from "../notify/consumer";
import { OBLIGATIONS_CONSUMER } from "../obligations/consumer";
import { PHONE_PUSH_CONSUMER } from "../push/consumer";
import { PARTNERS_ACCRUAL_CONSUMER } from "../../modules/partners";
import { MATERIALS_CONSUMPTION_CONSUMER } from "../../modules/materials";
import { OT_IMPLANT_CONFIRMED_CONSUMER, OT_PATIENT_MERGED_CONSUMER } from "../../modules/ot";
import { RADIOLOGY_APPROVAL_GRANTED_CONSUMER, RADIOLOGY_ORDER_PLACED_CONSUMER, RADIOLOGY_READY_ON_PAYMENT_CONSUMER } from "../../modules/radiology";
import { PHARMACY_MESSAGES_CONSUMER, PHARMACY_RX_ISSUED_CONSUMER, PHARMACY_SHORT_BOOK_CONSUMER } from "../../modules/pharmacy";
import { LAB_INTERFACE_CONSUMER } from "../../modules/lab";
import { ABDM_CARE_CONTEXT_CONSUMER } from "../../modules/abdm";
import { ORDERING_FREE_TESTS_CONSUMER } from "../../modules/ordering";
import { HR_LEAVE_CONSUMER } from "../../modules/hr";
import { PATIENTS_APPROVAL_REJECTED_CONSUMER } from "../../modules/patients";
import { HOUSEKEEPING_BED_CONSUMER } from "../../modules/housekeeping";
import * as housekeepingTurnover from "../../modules/housekeeping/turnover";
import { PASSES_ADMISSION_CONSUMER } from "../../modules/passes";
import { DIET_CONSUMER } from "../../modules/diet";
import { IPD_EMAR_ALLERGY_CONSUMER, IPD_FAMILY_STOP_CONSUMER } from "../../modules/ipd";
import { seedCursors } from "./seed-cursors";
import { workerBackfills } from "./worker.module";

const mkInput = (name: string) => ({
  name, version: 1, occurredAt: new Date(),
  actor: { type: "system" as const, id: "test" }, module: "opd",
  payload: { n: name }, siteId: "main",
});

const cursorOf = async (db: Db, consumer: string): Promise<number> => {
  const rows = (await db.execute(
    sql`select last_seq as "lastSeq" from event_cursors where consumer = ${consumer}`,
  )).rows as { lastSeq: number | string }[];
  return rows.length === 0 ? 0 : Number(rows[0]!.lastSeq);
};

describe("seedCursors", () => {
  let db: Db; let teardown: () => Promise<void>;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  beforeEach(async () => { await truncateAll(db); });
  afterAll(async () => { await teardown(); });

  /**
   * PLAN 09 T6 — THE CENSUS MOVED, AND THE THIRD ENTRY IS NOT JUST A NUMBER.
   *
   * `workerConsumers(db)` gained `partners.accrual` (DD7: four subscriptions, one handler, and a
   * flag that decides only whether it WRITES), so this list is three. The bump is disclosed in
   * T6's task report as a Files-list deviation — this file is named in no task's Files list and
   * §6.0's sweep did not find it, which is the same shape as S2, S9, S11 and S14 and the same
   * remedy the phase already applied once (T3 / `deploy-parity.test.ts`): correct the census in
   * place, with the reason, rather than push a red tree or drop the wire that moved it.
   *
   * WHAT SEEDING THE NEW CONSUMER ACTUALLY DOES, because it looks like it contradicts DD7 and does
   * not. `seedCursors` sets a brand-new consumer's cursor to `max(seq)` — i.e. it SKIPS the history
   * that existed at deployment time, which is the flood D10 exists to prevent. DD7's promise is
   * that a later flag flip does not lose that history; the mechanism that keeps that promise is
   * `replayAccruals`, which walks the `events` TABLE directly and reads no cursor at all. So the
   * two are complementary: the live lane starts at the head and writes nothing until the flag is
   * on, and the backfill fills the ledger in from event history when it is.
   *
   * ═══ FOUR SINCE PLAN 14 T7 / DD13, AND IT IS THE SAME SHAPE A FIFTH TIME ═══
   *
   * `materials.consumption` subscribes to `consignment.deployed`. **This file was not in T7's Files
   * list either** — the paragraph above predicted exactly that ("this file is named in no task's
   * Files list") and it happened again; recorded as finding F12 in Plan 14's CLOSE, with the same
   * remedy: correct the census in place, with the reason.
   *
   * **What seeding THIS consumer does is the interesting part.** `consignment.deployed` is defined
   * by Plan 14 and EMITTED BY PLAN 15, so on the deploy that ships Plan 14 the cursor is set to
   * `max(seq)` over a history that contains none of them — and then Plan 15's first scan-on-use
   * lands after it and is delivered. That is the correct outcome and it is why the consumer is
   * wired a phase early: without a seeded cursor the consumer's first cycle after Plan 15 ships
   * would start from zero and re-walk every event the hospital has ever emitted.
   */
  it("enumerates workerConsumers(db)'s keys — the kernel THREE, partners, materials, the OT's two, radiology's two, pharmacy's, the lab's and ABDM's, and no others", async () => {
    const seeded = await seedCursors(db);
    // PLAN 15 T2 / A5 — the fifth. It joins for the reason D10 gives every entry here: a consumer
    // whose cursor is not seeded starts from zero and re-reads the WHOLE subscribed backlog on its
    // first cycle. For this one that means replaying every `patient.merged` since Plan 05 against a
    // module that did not exist for any of them — harmless by luck (no OT row names those patients)
    // and not a property anybody should be relying on.
    //
    // **THIS FILE IS NOT IN PLAN 15 T2's FILES LIST** — a census the task moves, recorded as finding
    // T2-f with the three others rather than fixed silently.
    expect(seeded.map((s) => s.consumer).sort())
      .toEqual([
        ALERTS_CONSUMER, NOTIFY_CONSUMER, PARTNERS_ACCRUAL_CONSUMER, MATERIALS_CONSUMPTION_CONSUMER,
        OT_PATIENT_MERGED_CONSUMER,
        // PLAN 15 T5 / DD9 — the sixth. Same reason as the fifth: an unseeded cursor starts from
        // zero and re-reads every `material.consumed` since Plan 14's consumer first ran.
        OT_IMPLANT_CONFIRMED_CONSUMER,
        // PLAN 18a T3 — the seventh, and the FIRST whose unseeded cursor would replay a KERNEL
        // event. `order.placed` has been raised by every lab order since Plan 17, so a radiology
        // consumer starting from zero would walk the entire lab backlog on its first cycle,
        // returning immediately on each (`kind !== "imaging"`) — harmless by construction rather
        // than by luck, which is a better reason than the fifth entry could give, and still not a
        // property to rely on when seeding the cursor costs one line.
        //
        // **THIS FILE IS NOT IN 18a T3's FILES LIST** — the fifth census this task moves and the
        // second consumer census, recorded as finding F14 rather than fixed silently, exactly as
        // Plan 15 recorded T2-f.
        RADIOLOGY_ORDER_PLACED_CONSUMER,
        // 18-S RS10 T3 — seeded at `max(seq)` so the first cycle does not replay every historic grant
        // (each would be a no-op — the gate is terminal — but a no-op is not a reason to walk them).
        RADIOLOGY_APPROVAL_GRANTED_CONSUMER,
        // #653 — seeded at `max(seq)`: refusals made before the hook existed are closed by the lazy
        // settle on read, so the first cycle need not walk every historic `approval.rejected`.
        PATIENTS_APPROVAL_REJECTED_CONSUMER,
        PHARMACY_RX_ISSUED_CONSUMER, // PLAN 16c T3
        /**
         * PHARMACY P6 (patient messages) — and this is the consumer whose unseeded cursor would do the
         * most visible harm: from zero it would walk every hand-over and walk-in sale since P1 and queue a
         * bill message for each. Each would expire unsent (48 hours after its own sale), but the outbox
         * would fill with thousands of rows the office then counts. Seeded at `max(seq)`, it begins today.
         */
        PHARMACY_MESSAGES_CONSUMER,
        /**
         * Spec #1067 — the short book closed by the purchase itself. Its unseeded cursor would walk every PO sent,
         * cancelled and received and every supplier return since parity P2, marking long-closed shortages against
         * POs settled months ago and adding old receipts to rows opened since. Seeded at `max(seq)`, it begins today.
         */
        PHARMACY_SHORT_BOOK_CONSUMER,
        /**
         * PLAN 17-E T7b — THE EIGHTH, and the first whose unseeded cursor would replay a backlog
         * that is genuinely OLD. `interface.down` / `interface.restored` have been raised by the
         * kernel's heartbeat sweep since Plan 11c, so a consumer starting from zero would walk every
         * liveness edge every printer and scanner in the hospital has ever produced and — worse than
         * the radiology case, which returns immediately on `kind !== "imaging"` — would REPLAY them
         * against the analyser register, driving a machine that is up right now to `interface_down`
         * on a year-old outage before the newest `interface.restored` put it back. Seeding at
         * `max(seq)` is what makes the projection start from the present.
         *
         * **THIS FILE IS NOT IN 17-E T7b's FILES LIST** — the third consumer census a task has moved,
         * recorded here with its reason exactly as Plan 15 recorded T2-f and 18a recorded F14.
         */
        LAB_INTERFACE_CONSUMER,
        /**
         * PHASE O T1 — THE NINTH, and the FOURTH consumer census a task has moved. Found by CI
         * rather than by the lane: the whole `test/` directory and five `src/kernel` directories
         * ran green, and this census lives in `src/kernel/worker`, which none of them covered.
         * The named-array shape §1a warns about, in the one directory the sweep left out —
         * recorded here with its reason exactly as Plan 15 recorded T2-f, 18a recorded F14 and
         * 17-E T7b recorded its own.
         *
         * Its unseeded cursor would replay every `alert.acknowledged` since T3, cancelling
         * respond timers on obligations that were answered weeks ago. Those timers are long
         * cancelled, so the replay is harmless — by luck, not by construction, which is exactly
         * the reason every entry above gives for being here.
         */
        OBLIGATIONS_CONSUMER,
        /**
         * MOBILE M6b — the phone's bell. THIS ONE MUST BE SEEDED, and not by luck: an unseeded cursor
         * would re-read every `alert.raised` the hospital has ever emitted and, on the day the
         * Firebase key is present, put every one of them on somebody's lock screen. The consumer
         * also refuses an alert older than half an hour (`push/consumer.ts`) — the seed is the
         * rule, that is the belt.
         */
        PHONE_PUSH_CONSUMER,
        /**
         * ABDM S2 — the tenth. Its unseeded cursor would re-read every `consultation.completed`,
         * `lab.report_published` and `imaging.report_published` the hospital has ever emitted the
         * first time the worker boots with ABDM on — and every one names a visit that could then
         * be linked to a patient's national health account in a single burst. Seeding at
         * `max(seq)` is what makes linking start from the day it is switched on; older visits are
         * reached by the patient's own discovery, which lists every completed visit.
         */
        ABDM_CARE_CONTEXT_CONSUMER,
        /**
         * 18-S RS9b T2 — radiology's second consumer. Its unseeded cursor would walk every `payment.received` and
         * `credit_note.issued` since Plan 08 and queue a "report ready" message for every settled
         * imaging bill whose report never had one — weeks-old reports, each message expiring
         * unsent 72 h after a payment long past. Seeded at `max(seq)`, it begins with the next bill.
         */
        RADIOLOGY_READY_ON_PAYMENT_CONSUMER,
        /**
         * DECISION 0067 — the free-test order, and the one whose unseeded cursor would do REAL harm:
         * from zero it would walk every `consultation.completed` since the OPD opened and, while the
         * lab fee is Free, place a lab order for every past visit's advised tests. Seeded at
         * `max(seq)`, it orders only for consults completed after it ships.
         */
        ORDERING_FREE_TESTS_CONSUMER,
        /**
         * E1.4 HOUSEKEEPING (issue #721) — from zero it would walk every bed release since the registry opened
         * and raise (and at once cancel) a clean for each. Seeded at `max(seq)`, it begins with the next
         * release, and `workerBackfills` gives every bed already in cleaning its one clean.
         */
        HOUSEKEEPING_BED_CONSUMER,
        /**
         * E1.3 (#720) — passes. Its unseeded cursor would walk every stay-ending IPD event since the first
         * admission; each would find no live pass and write nothing (passes did not exist), but it would still walk
         * them. Seeded at `max(seq)`, it begins with the next discharge.
         */
        PASSES_ADMISSION_CONSUMER,
        /**
         * E3.3 (#731) — the family link's stop. Unseeded, it would walk every `ipd.admission.deceased` / `.absconded`
         * since the IPD lanes began; each would find no live link and do nothing — harmless by construction, seeded anyway.
         */
        IPD_FAMILY_STOP_CONSUMER,
        /**
         * E4.3 (#735) — the eMAR's allergy re-check. Unseeded, it would walk every `allergy.recorded` since the first
         * patient; each would find no active inpatient drug order and do nothing. Seeded at `max(seq)`.
         */
        IPD_EMAR_ALLERGY_CONSUMER,
        /**
         * E4.4 DIET (#736) — unseeded, it would walk every admission, transfer and stay ending since IPD began and
         * every OT booking since the mini-OT (writing an NPO for each past case). Seeded at `max(seq)`.
         */
        DIET_CONSUMER,
        /**
         * HR-2 (#1180) — the leave ledger's roster consumer. Unseeded, it would walk every approval since
         * roster's leave opened and write `taken` rows for leave older than any opening balance, putting
         * people below zero. Seeded at `max(seq)`, it takes only leave approved after it ships.
         */
        HR_LEAVE_CONSUMER,
      ].sort());
  });

  /**
   * V10 — THE FLOOD THIS EXISTS TO PREVENT, PROVEN AGAINST HISTORY SEEDED FIRST.
   *
   * The plan's own words: "the flood has never actually been observed because the dev DB holds
   * no subscribed events — so a test that does not seed history first is asserting nothing."
   * History goes in BEFORE `seedCursors` runs, so the cursor it produces is a real answer to a
   * real backlog, not an artefact of an empty table where `max(seq)` and "no history" look
   * identical.
   *
   * THE EXPLICIT `lookback: 0`, AND WHY IT IS NOT A DIFFERENT CLAIM. `runDispatchCycle`'s window
   * is `seq > max(cursor − lookback, 0)` (dispatcher.ts), never `seq > cursor` directly — the
   * look-back exists to catch a row that committed late (dispatcher.test.ts's L1). At the
   * DEFAULT lookback (5000) a fixture with only a handful of history rows floors at 0 either
   * way, seeded or not, which would make this test pass under the mutant too (both leave the
   * whole tiny backlog inside the window) and prove nothing (rule 21). In production the
   * distinction is real the moment subscribed history exceeds 5000 rows — exactly the volume
   * D10 exists for. `lookback: 0` reproduces that same floor (`seq > cursor`) without paying for
   * 5000 inserts, the same knob dispatcher.test.ts's own suite overrides explicitly for
   * determinism (its "does not redeliver ... re-reads" case sets `lookback: 5_000`).
   */
  /** The state a seeded cursor skips, rebuilt at deploy: housekeeping's owed cleans, diet's OT NPOs (review item 7). */
  it("workerBackfills names exactly housekeeping's bed turnover, diet's OT NPO sync and the eMAR's allergy re-check", () => {
    expect(Object.keys(workerBackfills(db)).sort()).toEqual([DIET_CONSUMER, HOUSEKEEPING_BED_CONSUMER, IPD_EMAR_ALLERGY_CONSUMER].sort());
  });

  it("V10 — leaves a newly-seeded consumer at max(seq); the next cycle delivers nothing", async () => {
    for (let i = 0; i < 4; i += 1) {
      await withTx(db, (tx) => appendEvent(tx, mkInput("alert.raised")));
    }
    const last = await withTx(db, (tx) => appendEvent(tx, mkInput("alert.raised")));

    const seeded = await seedCursors(db);
    const alertsSeed = seeded.find((s) => s.consumer === ALERTS_CONSUMER);
    expect(alertsSeed).toBeDefined();
    expect(alertsSeed!.lastSeq).toBe(last.seq); // max(seq) at seed time — the whole backlog
    expect(await cursorOf(db, ALERTS_CONSUMER)).toBe(last.seq);

    const delivered: number[] = [];
    const bus = new SubscriptionBus();
    bus.on(ALERTS_CONSUMER, "alert.raised", async (e) => { delivered.push(e.seq); });

    expect(await runDispatchCycle(db, bus, { lookback: 0 })).toBe(0); // shipped: nothing replayed
    expect(delivered).toEqual([]);
  });

  /**
   * V11 — SEEDING NEVER LOWERS AN EXISTING CURSOR.
   *
   * Staged directly rather than produced by a race (matching dispatcher.test.ts's own precedent
   * for a cursor state only a concurrent process can reach): an existing cursor ahead of
   * `max(seq)` — a live dispatch cycle already past the current backlog — must survive a seeding
   * run untouched. An unconditional overwrite would drag it back to `max(seq)`, and everything
   * between the regressed cursor and the value it held would be delivered again next cycle.
   */
  it("V11 — never lowers an existing cursor that already sits ahead of max(seq)", async () => {
    const e1 = await withTx(db, (tx) => appendEvent(tx, mkInput("alert.raised")));
    const aheadOfHistory = e1.seq + 1000;
    await db.execute(sql`
      insert into event_cursors (consumer, last_seq) values (${ALERTS_CONSUMER}, ${aheadOfHistory})
    `);

    const seeded = await seedCursors(db);
    const alertsSeed = seeded.find((s) => s.consumer === ALERTS_CONSUMER);
    expect(alertsSeed).toBeDefined();
    expect(alertsSeed!.lastSeq).toBe(aheadOfHistory); // untouched
    expect(await cursorOf(db, ALERTS_CONSUMER)).toBe(aheadOfHistory);
  });

  /**
   * V12 — SEEDING NEVER RAISES AN EXISTING CURSOR. deploy.sh seeds on every deploy; a consumer
   * that is behind at that moment (the worker was restarting while the api kept appending) must
   * keep its backlog, or those events are never delivered.
   */
  it("V12 — never raises an existing cursor that sits behind max(seq); the backlog is still delivered", async () => {
    const e1 = await withTx(db, (tx) => appendEvent(tx, mkInput("alert.raised")));
    await db.execute(sql`
      insert into event_cursors (consumer, last_seq) values (${ALERTS_CONSUMER}, ${e1.seq})
    `);
    const e2 = await withTx(db, (tx) => appendEvent(tx, mkInput("alert.raised")));

    const seeded = await seedCursors(db);
    expect(seeded.find((s) => s.consumer === ALERTS_CONSUMER)!.lastSeq).toBe(e1.seq); // untouched
    expect(await cursorOf(db, ALERTS_CONSUMER)).toBe(e1.seq);

    const delivered: number[] = [];
    const bus = new SubscriptionBus();
    bus.on(ALERTS_CONSUMER, "alert.raised", async (e) => { delivered.push(e.seq); });
    await runDispatchCycle(db, bus, { lookback: 0 });
    expect(delivered).toEqual([e2.seq]);
  });

  it("decision 0085 — a module switched off runs no backfill (housekeeping's beds-in-cleaning sweep), and runs it when on", async () => {
    const spy = jest.spyOn(housekeepingTurnover, "backfillBedCleans").mockResolvedValue(0);
    const saved = process.env.HMIS_MODULES_ON;
    try {
      process.env.HMIS_MODULES_ON = "";
      await seedCursors(db);
      expect(spy.mock.calls.length).toBe(0);
      process.env.HMIS_MODULES_ON = "housekeeping";
      await seedCursors(db);
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      process.env.HMIS_MODULES_ON = saved;
      spy.mockRestore();
    }
  });

  it("is idempotent: seeding twice with no new history leaves the cursor exactly where it was", async () => {
    await withTx(db, (tx) => appendEvent(tx, mkInput("alert.raised")));
    const first = await seedCursors(db);
    const second = await seedCursors(db);
    expect(second).toEqual(first);
  });
});
