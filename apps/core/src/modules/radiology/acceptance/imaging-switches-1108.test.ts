import { and, eq, inArray, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import {
  acquireStudy, placeAndCreateStudy, setupRadiologyFixture, startStudyOnMachine, studyTypeRow,
} from "../../../../test/helpers/radiology";
import { signedCreatinine } from "../../../../test/helpers/lab-creatinine";
import { mkUser } from "../../../../test/helpers/opd";
import {
  alerts, events, imagingDefinitions, imagingFollowups, imagingStudies, notifications, orders, patients,
} from "../../../kernel/db/schema";
import { withTx } from "../../../kernel/db/client";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { loadWaiting } from "../../../kernel/desk/waiting";
import * as radiology from "../index";
import { radiologyManifest } from "../manifest";
import { scheduleStudy } from "../schedule";
import { checkIn } from "../checkin";
import { evaluateReadiness } from "../gates";
import { recordAcquired } from "../acquisition";
import { roomView } from "../room";
import { counterView } from "../counter";
import { draftReport } from "../report-authoring";
import { signReport } from "../report-signature";
import type { RadiologyFixture } from "../../../../test/helpers/radiology";
import type { StudyType } from "../definitions";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1108, spec docs/specs/1108-imaging-switches.md (owner APPROVED 2026-12-16): the
 * department's switch list grows to seven (the three #1084 aids join the four morning automations), and a
 * person can hide the protocol suggestion and the follow-up prompt for themselves. Department OFF wins; a
 * switch for anything outside the lists is refused.
 *
 * Every instant is written by hand and handed in. The new acts are looked up on the module's public index,
 * so before the build each check fails on its own line, not on an import.
 */
type Fn = (...args: never[]) => unknown;
function act<T extends Fn>(name: string): T {
  const fn = (radiology as Record<string, unknown>)[name];
  expect({ name, type: typeof fn }).toEqual({ name, type: "function" });
  return fn as T;
}
type Switch = (tx: Tx, actor: Actor, input: { kind: string; enabled: boolean; reason: string; now?: Date }) => Promise<unknown>;
type Settings = (db: Db) => Promise<{ kind: string; enabled: boolean; isDefault: boolean; lastRun: unknown }[]>;
type SetAid = (tx: Tx, actor: Actor, input: { aid: string; hidden: boolean; now?: Date }) => Promise<{ aid: string; hidden: boolean; changed: boolean }>;
type MyAid = { aid: string; department: boolean; hiddenForMe: boolean; visible: boolean };
type MyAids = (db: Db, actor: Actor) => Promise<{ aids: MyAid[] }>;

const DAY = "2026-08-31";
/** 11:30 IST on the fixture's service day. */
const NOW = new Date("2026-08-31T06:00:00.000Z");
const DAY_MS = 86_400_000;
const SLOT = new Date(NOW.getTime() + 3 * DAY_MS);

const HEAD = { study_type_code: "CT-HEAD", name: "CT brain, plain", technique: "Axial, skull base to vertex." };
const TRAUMA = { study_type_code: "CT-HEAD", name: "CT brain, trauma", technique: "Bone and brain windows.", indication_cues: ["head injury"] };

describe("spec #1108 — imaging switches for the department and for each person", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: RadiologyFixture;

  jest.setTimeout(120_000);
  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => {
    await truncateAll(db);
    fx = await setupRadiologyFixture(db, { serviceDate: DAY, now: NOW });
  });
  afterEach(() => { fx.unregister(); });

  const departmentSwitch = (kind: string, enabled: boolean, reason = "Department decision") => {
    const switchAutomation = act<Switch>("switchAutomation");
    return withTx(db, (tx) => switchAutomation(tx, fx.radiologist, { kind, enabled, reason, now: NOW }));
  };
  const personal = (who: Actor, aid: string, hidden: boolean) => {
    const setPersonalAid = act<SetAid>("setPersonalAid");
    return withTx(db, (tx) => setPersonalAid(tx, who, { aid, hidden, now: NOW }));
  };

  /** A protocol book with a cue, and a CT on the table whose indication matches it. */
  const ctOnTable = async () => {
    await db.insert(imagingDefinitions).values({
      id: newId(), kind: "imaging_protocols", version: 1, status: "active",
      draftedBy: "fixture", publishedBy: "fixture", publishedAt: NOW, body: { protocols: [HEAD, TRAUMA] },
    });
    const s = await startStudyOnMachine(db, fx, {
      serviceCode: "CT-HEAD", deviceKey: "ct", idemKey: newId(), now: NOW, slot: new Date(NOW.getTime() + 3 * 3_600_000),
    });
    await db.update(orders).set({ indication: "Fall with head injury" }).where(eq(orders.id, s.orderId));
    return s;
  };
  type Suggestion = { protocol: { name: string } | null; suggestion?: string; choices: { name: string }[] };
  const consoleFor = async (who: Actor, studyId: string): Promise<Suggestion> =>
    (await roomView(db, who, studyId, NOW)).protocol as unknown as Suggestion;

  /** A signed report recommending a follow-up due in 10 days, under `treating`. */
  const followupDueFor = async (treating: Actor) => {
    const s = await acquireStudy(db, fx, { idemKey: "fu", now: NOW, slot: new Date(NOW.getTime() + 3_600_000) });
    await db.update(orders).set({ orderingClinicianId: treating.id }).where(eq(orders.id, s.orderId));
    const d = await withTx(db, (tx) => draftReport(tx, fx.radiologist, {
      studyId: s.studyId, body: { findings: "Simple cyst.", followup: { text: "Repeat ultrasound", months: 6 } }, impression: "As above.",
    }));
    await withTx(db, (tx) => signReport(tx, fx.radiologist, {
      studyId: s.studyId, reportId: d.reportId, secondFactorAt: new Date(NOW.getTime() - 60_000), now: NOW,
    }));
    await db.update(imagingFollowups).set({ dueOn: "2026-09-20" }).where(eq(imagingFollowups.studyId, s.studyId));
    return s;
  };
  const doctorWithReports = async (username: string) => {
    const registry = new ModuleRegistry();
    registry.install({ key: "radiology", title: "R", menu: [], permissions: ["radiology.reports.read"], subscriptions: [] });
    await syncPermissions(db, registry);
    await grantPermissionToRole(db, registry, "doctor", "radiology.reports.read");
    return (await mkUser(db, username, ["doctor"])).actor;
  };
  const followupsLine = async (who: Actor) => {
    const looking = new Date("2026-09-10T05:00:00.000Z");
    const { items } = await loadWaiting(radiologyManifest.desk ?? [], { db, actor: who, reader: who, date: "2026-09-10", now: looking });
    return items.find((i) => i.kind === ("radiology.followupsDue" as never));
  };

  /* ─────────────────────────────── D1 ─────────────────────────────── */

  it("spec #1108 D1: the department list shows 7 automations; switching one needs a reason and appends imaging.automation_switched naming who", async () => {
    const automationSettings = act<Settings>("automationSettings");
    const list = await automationSettings(db);
    expect(list.map((a) => a.kind)).toEqual([
      "no_show_sweep", "patient_reminders", "hod_digest", "register_completeness",
      "readiness_forecast", "protocol_suggestion", "followup_prompt",
    ]);
    /** The three aids are live today: they default ON and never run in the morning sweep. */
    expect(list.slice(4).map((a) => [a.enabled, a.isDefault, a.lastRun])).toEqual([[true, true, null], [true, true, null], [true, true, null]]);

    await expect(departmentSwitch("protocol_suggestion", false, "  ")).rejects.toMatchObject({ code: "reason_required" });
    expect(await db.select().from(events).where(eq(events.name, "imaging.automation_switched"))).toHaveLength(0);

    await departmentSwitch("protocol_suggestion", false, "Book under revision");
    const switched = await db.select().from(events).where(eq(events.name, "imaging.automation_switched"));
    expect(switched.map((e) => [e.actorType, e.actorId, e.payload])).toEqual([
      ["user", fx.radiologist.id, { kind: "protocol_suggestion", enabled: false, reason: "Book under revision" }],
    ]);
    expect((await automationSettings(db)).find((a) => a.kind === "protocol_suggestion")).toMatchObject({ enabled: false, isDefault: false });
  });

  /* ─────────────────────────────── D2 ─────────────────────────────── */

  it("spec #1108 D2: readiness forecast OFF — a booking appends no imaging.readiness_forecast and rings no bell; check-in gates still block", async () => {
    await db.update(imagingDefinitions).set({ body: { types: [
      studyTypeRow({ code: "USG-ABDO", service_id: fx.services["USG-ABDO"]!, modality: "usg" }),
      studyTypeRow({ code: "XR-CHEST", service_id: fx.services["XR-CHEST"]!, modality: "xray", ionising: true }),
      studyTypeRow({ code: "CT-HEAD", service_id: fx.services["CT-HEAD"]!, modality: "ct", ionising: true, contrast_option: "required" }),
      studyTypeRow({ code: "MRI-BRAIN", service_id: fx.services["MRI-BRAIN"]!, modality: "mri" }),
    ] satisfies StudyType[] } }).where(eq(imagingDefinitions.kind, "study_types"));
    await db.update(patients).set({ sex: "male", administrativeGender: "male" }).where(eq(patients.id, fx.patientId));
    /** A creatinine already stale by the slot: with the forecast ON this booking is a blocker and rings the doctor. */
    await signedCreatinine(db, fx.patientId, "1.00", new Date(NOW.getTime() - 28 * DAY_MS));

    await departmentSwitch("readiness_forecast", false, "Too many bells this week");
    const study = await placeAndCreateStudy(db, fx, "CT-HEAD", "d2", NOW);
    await db.update(orders).set({ orderingClinicianId: fx.doctor.id }).where(eq(orders.id, study.orderId));
    await withTx(db, (tx) => scheduleStudy(tx, fx.radiographer, {
      studyId: study.studyId, deviceResourceId: fx.devices.ct!, scheduledAt: SLOT, now: NOW,
    }));

    expect(await db.select().from(events).where(eq(events.name, "imaging.readiness_forecast"))).toHaveLength(0);
    expect(await db.select().from(alerts).where(eq(alerts.kind, "imaging_readiness"))).toHaveLength(0);
    /** The safe side: with no forecast the appointment message asks for a creatinine report. */
    const queued = (await db.select().from(notifications)).filter((n) => n.refId === study.studyId && n.status === "queued");
    expect((queued[0]!.params as { prep: string[] }).prep).toContain("creatinine_report");
    /** The desk lane shows no forecast line. */
    expect((await counterView(db, fx.radiographer, study.studyId, NOW)).forecast).toBeNull();

    /** On the day the kidney gate opens at check-in and holds the study, exactly as with the forecast on. */
    const opened = await withTx(db, (tx) => checkIn(tx, fx.radiographer, { studyId: study.studyId, now: SLOT }));
    expect(opened.gates).toContain("renal_function");
    await withTx(db, (tx) => evaluateReadiness(tx, study.studyId));
    expect((await db.select().from(imagingStudies).where(eq(imagingStudies.id, study.studyId)))[0]!.status).toBe("checked_in");
  });

  /* ─────────────────────────────── D3 ─────────────────────────────── */

  it("spec #1108 D3: protocol suggestion OFF (department, or hidden by me) — the console shows no suggested protocol; the chosen protocol is still recorded", async () => {
    const s = await ctOnTable();
    expect(await consoleFor(fx.radiographer, s.studyId)).toMatchObject({ protocol: { name: "CT brain, trauma" }, suggestion: "on" });

    await personal(fx.radiographer, "protocol_suggestion", true);
    const hidden = await consoleFor(fx.radiographer, s.studyId);
    expect([hidden.protocol, hidden.suggestion]).toEqual([null, "hidden_for_me"]);
    /** The book's protocols are still offered: only the suggestion is hidden. */
    expect(hidden.choices.map((p) => p.name)).toEqual(["CT brain, plain", "CT brain, trauma"]);

    await personal(fx.radiographer, "protocol_suggestion", false);
    await departmentSwitch("protocol_suggestion", false, "Book under revision");
    const off = await consoleFor(fx.radiographer, s.studyId);
    expect([off.protocol, off.suggestion]).toEqual([null, "off_department"]);

    await withTx(db, (tx) => recordAcquired(tx, fx.radiographer, fx.decls, {
      studyId: s.studyId, imageSource: "no_pacs_images", doseDlp: 410, doseCtdivol: 52, now: NOW, protocolName: "CT brain, plain",
    }));
    const acquired = (await db.select().from(events).where(eq(events.name, "imaging.study_acquired")))
      .map((e) => e.payload as { studyId: string; protocol?: { chosen: string | null } | null })
      .find((p) => p.studyId === s.studyId);
    expect(acquired?.protocol?.chosen).toBe("CT brain, plain");
  });

  /* ─────────────────────────────── D4 ─────────────────────────────── */

  it("spec #1108 D4: follow-up prompt OFF (department, or hidden by me) — my waiting items show no follow-ups-due count; the follow-up records are kept", async () => {
    const treating = await doctorWithReports("dr.treating");
    const s = await followupDueFor(treating);
    expect(await followupsLine(treating)).toMatchObject({ kind: "radiology.followupsDue", count: 1 });

    await personal(treating, "followup_prompt", true);
    expect(await followupsLine(treating)).toBeUndefined();
    await personal(treating, "followup_prompt", false);
    expect(await followupsLine(treating)).toMatchObject({ count: 1 });

    await departmentSwitch("followup_prompt", false, "Doctors asked for quieter lists");
    expect(await followupsLine(treating)).toBeUndefined();
    /** The radiologist's recommendation is untouched. */
    expect((await db.select().from(imagingFollowups).where(and(
      eq(imagingFollowups.studyId, s.studyId), inArray(imagingFollowups.state, ["open", "notified"]),
    ))).length).toBe(1);
  });

  /* ─────────────────────────────── D5 ─────────────────────────────── */

  it("spec #1108 D5: a personal hide changes only that person's view; another user still sees the aid", async () => {
    const myAids = act<MyAids>("personalAids");
    const s = await ctOnTable();
    const { actor: other } = await mkUser(db, "rt.kumar", ["radiographer"]);

    const r = await personal(fx.radiographer, "protocol_suggestion", true);
    expect(r).toEqual({ aid: "protocol_suggestion", hidden: true, changed: true });
    const hid = await db.select().from(events).where(eq(events.name, "imaging.personal_aid_switched"));
    expect(hid.map((e) => [e.actorType, e.actorId, e.payload])).toEqual([
      ["user", fx.radiographer.id, { aid: "protocol_suggestion", hidden: true }],
    ]);
    /** The same hide again changes nothing and writes nothing. */
    expect(await personal(fx.radiographer, "protocol_suggestion", true)).toMatchObject({ changed: false });
    expect(await db.select().from(events).where(eq(events.name, "imaging.personal_aid_switched"))).toHaveLength(1);

    expect((await consoleFor(fx.radiographer, s.studyId)).protocol).toBeNull();
    expect(await consoleFor(other, s.studyId)).toMatchObject({ protocol: { name: "CT brain, trauma" }, suggestion: "on" });

    const mine = (await myAids(db, fx.radiographer)).aids.find((a) => a.aid === "protocol_suggestion");
    const theirs = (await myAids(db, other)).aids.find((a) => a.aid === "protocol_suggestion");
    expect(mine).toEqual({ aid: "protocol_suggestion", department: true, hiddenForMe: true, visible: false });
    expect(theirs).toEqual({ aid: "protocol_suggestion", department: true, hiddenForMe: false, visible: true });
    /** The department's switch is untouched by a personal hide. */
    expect(await db.select().from(events).where(eq(events.name, "imaging.automation_switched"))).toHaveLength(0);
  });

  /* ─────────────────────────────── D6 ─────────────────────────────── */

  it("spec #1108 D6: department OFF beats a personal show", async () => {
    const myAids = act<MyAids>("personalAids");
    const s = await ctOnTable();
    await departmentSwitch("protocol_suggestion", false, "Book under revision");
    await departmentSwitch("followup_prompt", false, "Doctors asked for quieter lists");

    /** "Show" for me is the absence of a hide: asking for it turns nothing on. */
    await personal(fx.radiographer, "protocol_suggestion", false);
    const aids = (await myAids(db, fx.radiographer)).aids;
    expect(aids.map((a) => a.aid)).toEqual(["protocol_suggestion", "followup_prompt"]);
    expect(aids.map((a) => [a.department, a.hiddenForMe, a.visible])).toEqual([[false, false, false], [false, false, false]]);
    expect(await consoleFor(fx.radiographer, s.studyId)).toMatchObject({ protocol: null, suggestion: "off_department" });

    /** A person who had hidden it is told the department turned it off, not that they hid it. */
    await personal(fx.radiographer, "protocol_suggestion", true);
    expect((await consoleFor(fx.radiographer, s.studyId)).suggestion).toBe("off_department");
  });

  /* ─────────────────────────────── D7 ─────────────────────────────── */

  it("spec #1108 D7: a switch request for a kind outside the lists is refused, by the department route and the personal one", async () => {
    await expect(departmentSwitch("identity_two_factor", false, "Slows the desk")).rejects.toMatchObject({ code: "evidence_invalid" });
    await expect(departmentSwitch("critical_ladder", false, "Too many calls")).rejects.toMatchObject({ code: "evidence_invalid" });
    /** The readiness forecast has a department switch only: a doctor who mutes it leaves a patient to arrive unprepared. */
    await expect(personal(fx.doctor, "readiness_forecast", true)).rejects.toMatchObject({ code: "evidence_invalid" });
    await expect(personal(fx.doctor, "identity_two_factor", true)).rejects.toMatchObject({ code: "evidence_invalid" });
    await expect(personal(fx.doctor, "no_show_sweep", true)).rejects.toMatchObject({ code: "evidence_invalid" });
    expect(await db.select().from(events).where(inArray(events.name, ["imaging.automation_switched", "imaging.personal_aid_switched"]))).toHaveLength(0);
    /** The table refuses it too. */
    await expect(db.execute(sql`insert into imaging_personal_aids (user_id, aid) values (${fx.doctor.id}, 'readiness_forecast')`))
      .rejects.toThrow(/imaging_personal_aids_aid_ck|check constraint/);
  });
});
