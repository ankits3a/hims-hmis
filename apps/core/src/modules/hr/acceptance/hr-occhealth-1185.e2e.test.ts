import { Test } from "@nestjs/testing";
import request from "supertest";
import { eq, like } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import { alerts, events, roles } from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { withTx } from "../../../kernel/db/client";
import { createUser, setPassword } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "../../attendance";
import {
  ROSTER_MANAGE, ROSTER_PUBLISH, ROSTER_READ, assign, draftPeriod, orgDepartmentByCode, publishPeriod, rosterManifest, teamByCode,
} from "../../roster";
import { hrManifest, seedLeaveRules, seedTrainingCourses } from "..";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1185 — HR-7: the occupational health register (hepatitis B, exposures with PEP, the yearly health
 * check), seen only by the staff health doctor (`hr.occhealth.manage`, role `staff_health_doctor`).
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date `today` moved
 * by whole days or months, and every read passes that date as `asOf`. Exposure times are on PAST days, so the
 * server's "not in the future" check never meets the real clock.
 */
const PW = "s3cret-pass";
const STRONG = "Quiet-Ward-Lamp-7391";

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Calendar months; a day past the target month's end lands on its last day. */
function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}
const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
/** An IST wall-clock time on a date, as the instant the wire carries. */
const istAt = (date: string, hhmm: string): string => new Date(`${date}T${hhmm}:00+05:30`).toISOString();

type Auth = { Authorization: string };
type DueRow = { staffId: string; fullName: string; staffCode: string; departmentName: string | null; dueOn: string };
type Due = {
  asOf: string;
  hepbDue: (DueRow & { dose: string })[];
  titreDue: DueRow[];
  exposureFollowUpsDue: (DueRow & { exposureId: string; followUp: string })[];
  checksOverdue: DueRow[];
};
type FollowUp = { key: string; dueOn: string; doneOn: string | null };
type Exposure = {
  id: string; occurredAt: string; kind: string; sourceKnown: boolean | null; pepStartedAt: string | null;
  pepDelayMinutes: number | null; pepBand: string | null; followUps: FollowUp[];
};
type Register = {
  staffId: string; asOf: string;
  hepb: { status: string; nextDueOn: string | null; schedule: { dose: string; dueOn: string | null; givenOn: string | null }[]; titres: { valueMiu: number; testedOn: string }[] };
  exposures: Exposure[];
  checks: { nextDueOn: string; overdue: boolean; items: { doneOn: string; outcome: string }[] };
};

describe("HR-7 occupational health register (spec #1185)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let app: NestExpressApplication;
  let savedUrl: string | undefined;
  let savedResolver: string | undefined;
  const registry = new ModuleRegistry();
  registry.install(authManifest);
  registry.install(attendanceManifest);
  registry.install(rosterManifest);
  registry.install(hrManifest);
  const today = istToday();

  beforeAll(async () => {
    ({ db, teardown } = await setupTestDb());
    savedUrl = process.env.DATABASE_URL;
    savedResolver = process.env.ROSTER_RESOLVER_ENABLED;
    const workerUrl = new URL(requireEnv("TEST_DATABASE_URL"));
    workerUrl.pathname = `${workerUrl.pathname}_${process.env.JEST_WORKER_ID ?? "1"}`;
    process.env.DATABASE_URL = workerUrl.toString();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app);
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    if (savedUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = savedUrl;
    if (savedResolver === undefined) delete process.env.ROSTER_RESOLVER_ENABLED; else process.env.ROSTER_RESOLVER_ENABLED = savedResolver;
    await teardown();
  });

  const http = (): ReturnType<typeof request> => request(app.getHttpServer());
  const token = async (username: string, password = PW): Promise<Auth> =>
    ({ Authorization: `Bearer ${(await http().post("/auth/login").send({ username, password }).expect(201)).body.token as string}` });

  async function mk(username: string, fullName: string, roleKey: string | null, permissions: string[] = []): Promise<string> {
    const { id } = await createUser(db, { username, fullName, password: PW });
    if (roleKey !== null) {
      await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
      for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
      await assignRole(db, { userId: id, roleKey, scopeType: "hospital" });
    }
    return id;
  }

  let hr: Auth;
  let doc: Auth;
  let admin: Auth;
  let nobody: Auth;
  let deptId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    await seedLeaveRules(db);
    await seedTrainingCourses(db);
    delete process.env.ROSTER_RESOLVER_ENABLED;
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    await mk("hr.head", "Meena Sinha", "hr_head", ["hr.staff.read", "hr.staff.manage"]);
    await mk("staff.doctor", "Dr Staff Health", "staff_health_doctor", ["hr.occhealth.manage"]);
    await mk("users.admin", "Users Admin", "users_admin_only", ["auth.users.manage"]);
    await mk("no.one", "No Record", null);
    hr = await token("hr.head");
    doc = await token("staff.doctor");
    admin = await token("users.admin");
    nobody = await token("no.one");
  });

  const mobileOf = (n: number): string => `96${String(n).padStart(8, "0")}`;
  const join = async (n: number, over: Record<string, unknown> = {}): Promise<string> =>
    (await http().post("/hr/staff").set(hr).send({
      staffCode: `EMP-O${n}`, fullName: `Person ${n}`, joiningDate: addDays(today, -800), employmentType: "permanent",
      departmentId: deptId, designation: "Staff Nurse", grade: "staff_nurse", mobile: mobileOf(n), ...over,
    }).expect(201)).body.id as string;
  async function withLogin(n: number, over: Record<string, unknown> = {}): Promise<{ id: string; userId: string; auth: Auth }> {
    const id = await join(n, over);
    const username = `person.${n}`;
    const userId = (await http().post("/admin/users").set(admin).send({ username, fullName: username, password: STRONG, hrStaffId: id }).expect(201)).body.id as string;
    // A new login must change its password first; the person has done so.
    await setPassword(db, userId, STRONG, { mustChangePassword: false });
    return { id, userId, auth: await token(username, STRONG) };
  }
  const register = async (staffId: string, asOf = today): Promise<Register> =>
    (await http().get(`/hr/occhealth/staff/${staffId}?asOf=${asOf}`).set(doc).expect(200)).body as Register;
  const due = async (asOf = today): Promise<Due> => (await http().get(`/hr/occhealth/due?asOf=${asOf}`).set(doc).expect(200)).body as Due;
  const dose = (staffId: string, d: string, givenOn: string) => http().post(`/hr/occhealth/staff/${staffId}/hepb-doses`).set(doc).send({ dose: d, givenOn });
  const titre = (staffId: string, valueMiu: number, testedOn: string) => http().post(`/hr/occhealth/staff/${staffId}/titres`).set(doc).send({ valueMiu, testedOn });
  const check = (staffId: string, doneOn: string, outcome = "fit") => http().post(`/hr/occhealth/staff/${staffId}/checks`).set(doc).send({ doneOn, outcome });
  const report = (who: Auth, body: Record<string, unknown>) => http().post("/hr/exposures/report").set(who).send(body);
  const update = (exposureId: string, body: Record<string, unknown>) => http().post(`/hr/occhealth/exposures/${exposureId}`).set(doc).send(body);

  it("spec #1185 D1: every occupational-health route refuses a login without hr.occhealth.manage, the HR head included; anyone linked may report an exposure", async () => {
    const p = await withLogin(1);
    const exposureId = ((await report(p.auth, { occurredAt: istAt(addDays(today, -1), "10:00"), kind: "needle_stick" }).expect(201)).body as { id: string }).id;

    const routes: { method: "get" | "post"; path: string; body?: Record<string, unknown> }[] = [
      { method: "get", path: `/hr/occhealth/due?asOf=${today}` },
      { method: "get", path: `/hr/occhealth/staff/${p.id}?asOf=${today}` },
      { method: "post", path: `/hr/occhealth/staff/${p.id}/hepb-doses`, body: { dose: "1", givenOn: today } },
      { method: "post", path: `/hr/occhealth/staff/${p.id}/titres`, body: { valueMiu: 12, testedOn: today } },
      { method: "post", path: `/hr/occhealth/staff/${p.id}/checks`, body: { doneOn: today, outcome: "fit" } },
      { method: "post", path: `/hr/occhealth/exposures/${exposureId}`, body: { sourceKnown: true } },
    ];
    for (const who of [hr, nobody, p.auth]) {
      for (const r of routes) {
        const res = await (r.method === "get" ? http().get(r.path).set(who) : http().post(r.path).set(who).send(r.body ?? {}));
        expect({ path: r.path, status: res.status }).toEqual({ path: r.path, status: 403 });
      }
    }
    // Not signed in at all: refused before anything else.
    await http().post("/hr/exposures/report").send({ occurredAt: istAt(addDays(today, -1), "10:00"), kind: "splash" }).expect(401);
    // The staff health doctor may use every one of them.
    await http().get(`/hr/occhealth/due?asOf=${today}`).set(doc).expect(200);
    await register(p.id);
    await dose(p.id, "1", today).expect(201);
    await titre(p.id, 12, today).expect(201);
    await check(p.id, today).expect(201);
    await update(exposureId, { sourceKnown: true }).expect(200);

    // A login with no staff record cannot report: there is nobody to record it against.
    expect((await report(nobody, { occurredAt: istAt(addDays(today, -1), "10:00"), kind: "splash" }).expect(409)).body.code).toBe("not_linked");
    // The report's reply is only the id and the time it was recorded.
    const second = (await report(p.auth, { occurredAt: istAt(addDays(today, -1), "12:00"), kind: "splash" }).expect(201)).body as Record<string, unknown>;
    expect(Object.keys(second).sort()).toEqual(["id", "reportedAt"]);
  });

  it("spec #1185 D2: dose 1 makes dose 2 due 1 month and dose 3 due 6 months later; a titre of 9 reads Titre low and 12 reads Immune", async () => {
    const a = await join(1);
    expect((await register(a)).hepb).toEqual(expect.objectContaining({ status: "not_started", nextDueOn: null }));

    const d1 = addDays(today, -10);
    await dose(a, "1", d1).expect(201);
    const r1 = await register(a);
    expect(r1.hepb.status).toBe("in_progress");
    expect(r1.hepb.nextDueOn).toBe(addMonths(d1, 1));
    expect(r1.hepb.schedule).toEqual([
      { dose: "1", dueOn: d1, givenOn: d1 },
      { dose: "2", dueOn: addMonths(d1, 1), givenOn: null },
      { dose: "3", dueOn: addMonths(d1, 6), givenOn: null },
    ]);
    // One row per person and dose.
    expect((await dose(a, "1", d1).expect(409)).body.code).toBe("dose_recorded");

    // A whole series in the past: dose 3, then the titre due a month later, then low, a booster, and immune.
    const b = await join(2);
    const s1 = addDays(today, -400);
    const s2 = addDays(s1, 31);
    const s3 = addDays(s1, 190);
    await dose(b, "1", s1).expect(201);
    await dose(b, "2", s2).expect(201);
    expect((await register(b, addDays(s2, 1))).hepb.nextDueOn).toBe(addMonths(s1, 6));
    await dose(b, "3", s3).expect(201);
    const r3 = await register(b, addDays(s3, 1));
    expect(r3.hepb).toEqual(expect.objectContaining({ status: "titre_due", nextDueOn: addMonths(s3, 1) }));

    const low = addDays(s3, 40);
    await titre(b, 9, low).expect(201);
    expect((await register(b)).hepb.status).toBe("titre_low");

    const booster = addDays(low, 20);
    await dose(b, "booster", booster).expect(201);
    expect((await register(b, addDays(booster, 1))).hepb).toEqual(expect.objectContaining({ status: "titre_due", nextDueOn: addMonths(booster, 1) }));

    await titre(b, 12, addDays(booster, 35)).expect(201);
    expect((await register(b)).hepb.status).toBe("immune");

    // The due lists: person 1's dose 2 is due once its date comes; person 2 is off every hepatitis B list.
    const later = await due(addMonths(d1, 1));
    expect(later.hepbDue.map((r) => [r.staffId, r.dose, r.dueOn])).toEqual([[a, "2", addMonths(d1, 1)]]);
    expect(later.hepbDue[0]).toEqual(expect.objectContaining({ fullName: "Person 1", staffCode: "EMP-O1", departmentName: expect.any(String) }));
    expect(later.titreDue).toEqual([]);
  });

  it("spec #1185 D3: an exposure at 10:00 with PEP at 11:30 is within 2 h, follow-ups are due at 6 weeks, 3 and 6 months, and the report raises one alert to the Emergency duty doctor", async () => {
    const p = await withLogin(1);
    const msId = await mk("ms", "Medical Superintendent", "medical_superintendent", [ROSTER_MANAGE, ROSTER_PUBLISH, ROSTER_READ]);
    const erDocId = await mk("er.doc", "Dr Casualty", "doctor");
    const dmId = await mk("duty.manager", "Duty Manager", "duty_manager");

    // 1. Nobody is rostered in Casualty: the alert falls back to the duty manager.
    const day = addDays(today, -1);
    const first = (await report(p.auth, { occurredAt: istAt(day, "10:00"), kind: "needle_stick" }).expect(201)).body as { id: string; reportedAt: string };
    expect(Number.isNaN(Date.parse(first.reportedAt))).toBe(false);
    expect((await db.select().from(alerts).where(eq(alerts.kind, "hr_exposure_reported"))).map((a) => a.userId)).toEqual([dmId]);

    // The doctor records PEP at 11:30: 90 minutes, within 2 h; follow-ups from the day it happened.
    const after = (await update(first.id, { pepStartedAt: istAt(day, "11:30"), sourceKnown: false }).expect(200)).body as Register;
    const e = after.exposures.find((x) => x.id === first.id)!;
    expect(e).toEqual(expect.objectContaining({ kind: "needle_stick", sourceKnown: false, pepDelayMinutes: 90, pepBand: "within_2h" }));
    expect(e.followUps).toEqual([
      { key: "6w", dueOn: addDays(day, 42), doneOn: null },
      { key: "3m", dueOn: addMonths(day, 3), doneOn: null },
      { key: "6m", dueOn: addMonths(day, 6), doneOn: null },
    ]);

    // The other two bands, and null until PEP starts.
    const old = addDays(today, -50);
    const late = ((await report(p.auth, { occurredAt: istAt(old, "08:00"), kind: "splash" }).expect(201)).body as { id: string }).id;
    expect((await register(p.id)).exposures.find((x) => x.id === late)).toEqual(expect.objectContaining({ pepDelayMinutes: null, pepBand: null }));
    await update(late, { pepStartedAt: istAt(old, "11:00") }).expect(200);
    expect((await register(p.id)).exposures.find((x) => x.id === late)).toEqual(expect.objectContaining({ pepDelayMinutes: 180, pepBand: "2_to_72h" }));
    await update(late, { pepStartedAt: istAt(addDays(old, 3), "09:00") }).expect(200);
    expect((await register(p.id)).exposures.find((x) => x.id === late)).toEqual(expect.objectContaining({ pepDelayMinutes: 4380, pepBand: "over_72h" }));

    // The 6-week follow-up of the old exposure is due (past); recording it takes it off the list.
    const listed = (await due()).exposureFollowUpsDue.filter((r) => r.exposureId === late);
    expect(listed.map((r) => [r.followUp, r.dueOn])).toEqual([["6w", addDays(old, 42)]]);
    expect(listed[0]).toEqual(expect.objectContaining({ staffId: p.id, fullName: "Person 1", staffCode: "EMP-O1" }));
    await update(late, { fu6wDoneOn: addDays(old, 43) }).expect(200);
    expect((await due()).exposureFollowUpsDue.filter((r) => r.exposureId === late)).toEqual([]);

    // 2. A Casualty roster names the doctor on duty now: the next report goes to that doctor, once, and not to the duty manager.
    process.env.ROSTER_RESOLVER_ENABLED = "true";
    const cas = (await orgDepartmentByCode(db, "CAS"))!;
    const ms: Actor = { type: "user", id: msId };
    const now = Date.now();
    const { periodId } = await withTx(db, (tx) => draftPeriod(tx, ms, {
      scopeType: "department", scopeId: cas.id, departmentId: cas.id, title: "Casualty", coversPositions: ["casualty_mo"],
      startsAt: new Date(now - 2 * 86_400_000), endsAt: new Date(now + 2 * 86_400_000),
    }));
    await withTx(db, (tx) => assign(tx, ms, periodId, {
      userId: erDocId, positionKey: "casualty_mo", departmentId: cas.id, startsAt: new Date(now - 3_600_000), endsAt: new Date(now + 5 * 3_600_000),
    }));
    await withTx(db, (tx) => publishPeriod(tx, ms, periodId));

    await report(p.auth, { occurredAt: istAt(day, "15:00"), kind: "other" }).expect(201);
    const bell = await db.select().from(alerts).where(eq(alerts.kind, "hr_exposure_reported"));
    expect(bell.filter((a) => a.userId === erDocId)).toHaveLength(1);
    expect(bell.filter((a) => a.userId === dmId)).toHaveLength(2); // the two from before the roster, none for this one
  });

  it("spec #1185 D4: a health check is next due 12 months later and is on the overdue list after that; nobody checked is due 30 days after joining", async () => {
    const lapsed = await join(1);
    const fresh = await join(2);
    const never = await join(3, { joiningDate: addDays(today, -100) });
    const joiner = await join(4, { joiningDate: addDays(today, -10) });

    const lapsedOn = addMonths(today, -13);
    await check(lapsed, lapsedOn, "fit_with_advice").expect(201);
    await check(fresh, addMonths(today, -6), "fit").expect(201);
    expect((await check(fresh, today, "excellent").expect(400)).body.code).toBe("bad_body");

    const r = await register(lapsed);
    expect(r.checks).toEqual(expect.objectContaining({ nextDueOn: addMonths(lapsedOn, 12), overdue: true }));
    expect(r.checks.items).toEqual([expect.objectContaining({ doneOn: lapsedOn, outcome: "fit_with_advice" })]);
    expect((await register(fresh)).checks).toEqual(expect.objectContaining({ nextDueOn: addMonths(addMonths(today, -6), 12), overdue: false }));
    expect((await register(never)).checks).toEqual(expect.objectContaining({ nextDueOn: addDays(addDays(today, -100), 30), overdue: true }));

    const list = (await due()).checksOverdue;
    expect(list.map((x) => x.staffId).sort()).toEqual([lapsed, never].sort());
    expect(list.find((x) => x.staffId === lapsed)).toEqual(expect.objectContaining({ fullName: "Person 1", staffCode: "EMP-O1", dueOn: addMonths(lapsedOn, 12) }));
    expect(list.map((x) => x.staffId)).not.toContain(joiner);

    // On the due date itself it is due, not yet overdue.
    expect((await due(addMonths(lapsedOn, 12))).checksOverdue.map((x) => x.staffId)).not.toContain(lapsed);
  });

  it("spec #1185 D5: nothing from the register reaches GET /hr/staff/:id or GET /hr/me; the alert carries only the words, the name and a call-back number", async () => {
    const p = await withLogin(1);
    const day = addDays(today, -1);
    await dose(p.id, "1", addDays(today, -20)).expect(201);
    await titre(p.id, 7.5, addDays(today, -5)).expect(201);
    await check(p.id, addDays(today, -3), "referred").expect(201);
    const { id: exposureId } = (await report(p.auth, { occurredAt: istAt(day, "10:00"), kind: "needle_stick" }).expect(201)).body as { id: string };
    await update(exposureId, { sourceKnown: true, pepStartedAt: istAt(day, "11:00") }).expect(200);

    const leaks = /hepb|titre|exposure|needle|splash|pep|referred|health.?check|occhealth|7\.5/i;
    // HR-0's joining checklist has an item KEYED `health_check` (pre-joining fitness, HR's tick box): a word
    // that was there before this register, so it is taken out before looking for anything from the register.
    const staff = JSON.stringify((await http().get(`/hr/staff/${p.id}?asOf=${today}`).set(hr).expect(200)).body)
      .replace(/"itemKey":"health_check"/g, "");
    expect(staff).not.toMatch(leaks);
    const history = JSON.stringify((await http().get(`/hr/staff/${p.id}/history`).set(hr).expect(200)).body);
    expect(history).not.toMatch(leaks);
    const me = JSON.stringify((await http().get(`/hr/me?asOf=${today}`).set(p.auth).expect(200)).body);
    expect(me).not.toMatch(leaks);

    // The alert: the words, the name and the call-back number. Never the kind, the source or a test.
    const dm = await mk("duty.manager", "Duty Manager", "duty_manager");
    await report(p.auth, { occurredAt: istAt(day, "13:00"), kind: "splash" }).expect(201);
    const [bell] = await db.select().from(alerts).where(eq(alerts.userId, dm));
    expect(bell!.body).toBe(`Exposure reported — Person 1, ${mobileOf(1)}`);
    expect(bell!.title).toBe("Exposure reported");
    expect(`${bell!.title} ${bell!.body}`).not.toMatch(/splash|needle|source|pep|hiv|hbv|titre/i);

    // A person with no mobile on record: "no number".
    const q = await withLogin(2, { mobile: undefined });
    await report(q.auth, { occurredAt: istAt(day, "14:00"), kind: "other" }).expect(201);
    expect((await db.select().from(alerts).where(eq(alerts.userId, dm))).map((a) => a.body)).toContain("Exposure reported — Person 2, no number");

    // Every write's event carries ids and the kind of act, never a value.
    const logged = await db.select().from(events).where(like(events.name, "hr.occhealth%"));
    expect(logged.length).toBeGreaterThanOrEqual(6);
    for (const ev of logged) {
      expect(Object.keys(ev.payload as Record<string, unknown>).sort()).toEqual(["act", "personId", "recordId"]);
      expect(JSON.stringify(ev.payload)).not.toMatch(/needle|splash|referred|7\.5|true|false/);
    }
  });
});
