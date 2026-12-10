import { Test } from "@nestjs/testing";
import request from "supertest";
import { eq } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import { events, roles, rosterHolidays } from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { createUser, setPassword } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "../../attendance";
import { rosterManifest, teamByCode } from "../../roster";
import { HR_LEAVE_CONSUMER, accrueLeave, closeLeaveYear, hrLeaveConsumer, hrManifest, seedLeaveRules } from "..";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1180 — HR-2: leave balances per person and kind, kept as a ledger, under the HR leave policy.
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date `today`
 * moved by whole days, months or years, and each job is handed the instant it runs at.
 */
const PW = "s3cret-pass";
const STRONG = "Quiet-Ward-Lamp-7391";

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** The first day of the month `n` months from `date`'s month. */
function firstOfMonth(date: string, n = 0): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}
const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const atIst = (date: string, hhmm: string): Date => new Date(`${date}T${hhmm}:00+05:30`);

type Balance = { kind: string; balance: number; booked: number; available: number };
type Entry = { id: string; kind: string; onDate: string; days: number; source: string; absenceId: string | null; period: string | null; by: { userId: string; name: string } | null; reason: string | null };
type LeaveReply = { staffId: string; asOf: string; balances: Balance[]; ledger: Entry[] };

describe("HR-2 leave balances (spec #1180)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let app: NestExpressApplication;
  let savedUrl: string | undefined;
  const registry = new ModuleRegistry();
  registry.install(authManifest);
  registry.install(attendanceManifest);
  registry.install(rosterManifest);
  registry.install(hrManifest);
  const today = istToday();

  beforeAll(async () => {
    ({ db, teardown } = await setupTestDb());
    savedUrl = process.env.DATABASE_URL;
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
    await teardown();
  });

  const http = (): ReturnType<typeof request> => request(app.getHttpServer());
  const token = async (username: string, password = PW): Promise<{ Authorization: string }> =>
    ({ Authorization: `Bearer ${(await http().post("/auth/login").send({ username, password }).expect(201)).body.token as string}` });

  async function mk(username: string, roleKey: string | null, permissions: string[] = [], scope?: { departmentId: string }): Promise<string> {
    const { id } = await createUser(db, { username, fullName: `Name ${username}`, password: PW });
    if (roleKey !== null) {
      await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
      for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
      await assignRole(db, scope === undefined
        ? { userId: id, roleKey, scopeType: "hospital" }
        : { userId: id, roleKey, scopeType: "department", scopeId: scope.departmentId });
    }
    return id;
  }

  let hr: { Authorization: string };
  let hrUserId: string;
  let reader: { Authorization: string };
  let admin: { Authorization: string };
  let deptId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    await seedLeaveRules(db);
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    hrUserId = await mk("hr.head", "hr_head", ["hr.staff.read", "hr.staff.manage"]);
    await mk("hr.reader", "hr_reader_only", ["hr.staff.read"]);
    await mk("users.admin", "users_admin_only", ["auth.users.manage"]);
    hr = await token("hr.head");
    reader = await token("hr.reader");
    admin = await token("users.admin");
  });

  type Join = { staffCode: string; fullName: string; joiningDate: string; employmentType: string; departmentId?: string | null; contractEndsOn?: string };
  const person = (n: number, over: Partial<Join> = {}): Join => ({
    staffCode: `EMP-L${n}`, fullName: `Person ${n}`, joiningDate: addDays(today, -800), employmentType: "permanent", departmentId: deptId, ...over,
  });
  const join = async (b: Join): Promise<string> => (await http().post("/hr/staff").set(hr).send(b).expect(201)).body.id as string;
  async function withLogin(n: number, over: Partial<Join> = {}): Promise<{ id: string; userId: string; auth: { Authorization: string } }> {
    const id = await join(person(n, over));
    const username = `person.${n}`;
    const userId = (await http().post("/admin/users").set(admin).send({ username, fullName: username, password: STRONG, hrStaffId: id }).expect(201)).body.id as string;
    // A new login must change its password first; the person has done so.
    await setPassword(db, userId, STRONG, { mustChangePassword: false });
    return { id, userId, auth: await token(username, STRONG) };
  }
  const leaveOf = async (staffId: string, asOf?: string): Promise<LeaveReply> =>
    (await http().get(`/hr/staff/${staffId}/leave${asOf === undefined ? "" : `?asOf=${asOf}`}`).set(hr).expect(200)).body as LeaveReply;
  const balanceOf = (r: LeaveReply, kind: string): number | undefined => r.balances.find((b) => b.kind === kind)?.balance;
  const adjust = (staffId: string, body: Record<string, unknown>, who = hr) => http().post(`/hr/staff/${staffId}/leave/adjust`).set(who).send(body);

  /** Run hr's leave consumer over every stored roster absence event, in order, as the worker would. */
  const deliver = async (): Promise<void> => {
    const handle = hrLeaveConsumer(db);
    const rows = (await db.select().from(events)).filter((r) => r.name.startsWith("roster.absence_")).sort((a, b) => Number(a.seq) - Number(b.seq));
    for (const row of rows) {
      await handle({ seq: Number(row.seq), eventId: row.eventId, name: row.name, payload: row.payload, patientId: row.patientId, correlationId: row.correlationId, occurredAt: row.occurredAt });
    }
  };
  /** A hospital-wide roster publisher: decides anybody's leave. */
  const decider = async (): Promise<{ Authorization: string }> => {
    await mk("ms", "ms_publisher", ["roster.read", "roster.periods.publish"]);
    return token("ms");
  };

  it("spec #1180 D1: a permanent employee who joined on the 1st gets 1.5 EL on the 1st of the next month, once however often the accrual runs", async () => {
    const joined = firstOfMonth(today, -2);
    const runOn = firstOfMonth(today, -1);
    const full = await join(person(1, { joiningDate: joined }));
    const mid = await join(person(2, { joiningDate: addDays(joined, 15) }));
    const intern = await join(person(3, { joiningDate: joined, employmentType: "intern" }));

    // Not the 1st: nothing.
    await accrueLeave(db, atIst(addDays(runOn, 1), "01:00"));
    expect((await leaveOf(full, runOn)).ledger.filter((e) => e.source === "accrual")).toEqual([]);

    await accrueLeave(db, atIst(runOn, "01:00"));
    await accrueLeave(db, atIst(runOn, "01:00"));

    const a = await leaveOf(full, runOn);
    const accruals = a.ledger.filter((e) => e.source === "accrual");
    expect(accruals).toEqual([expect.objectContaining({ kind: "EL", days: 1.5, period: joined.slice(0, 7), onDate: runOn })]);
    expect(balanceOf(a, "EL")).toBe(1.5);
    // Joined on the 16th: pro rata to the days employed, rounded DOWN to 0.5.
    expect((await leaveOf(mid, runOn)).ledger.filter((e) => e.source === "accrual").map((e) => e.days)).toEqual([0.5]);
    // An intern has no entitlement.
    expect((await leaveOf(intern, runOn)).ledger.filter((e) => e.source === "accrual")).toEqual([]);
  });

  it("spec #1180 D2: on 1 January the year-end job credits CL 10 and ML 10, carries EL forward up to 30, lists the excess for encashment and lapses CL — each movement a ledger row", async () => {
    const year = Number(today.slice(0, 4)) + 1;
    const closing = String(year - 1);
    const jan1 = `${year}-01-01`;
    const s = await join(person(1));
    const opening = await http().post("/hr/leave/opening-balances").set(hr)
      .send({ csv: "EMP-L1,EL,40\nEMP-L1,CL,7\nEMP-L1,ML,12", dryRun: false }).expect(200);
    expect(opening.body.written).toBe(3);

    // Not 1 January: nothing.
    await closeLeaveYear(db, atIst(`${year}-01-02`, "02:00"));
    expect((await leaveOf(s, jan1)).ledger.filter((e) => e.source !== "opening")).toEqual([]);

    await closeLeaveYear(db, atIst(jan1, "02:00"));
    await closeLeaveYear(db, atIst(jan1, "02:00"));

    const r = await leaveOf(s, jan1);
    const moves = r.ledger.filter((e) => e.source !== "opening").map((e) => ({ kind: e.kind, source: e.source, days: e.days }))
      .sort((x, y) => `${x.kind}${x.source}`.localeCompare(`${y.kind}${y.source}`));
    expect(moves).toEqual([
      { kind: "CL", source: "lapse", days: -7 },
      { kind: "CL", source: "year_credit", days: 10 },
      { kind: "EL", source: "encash_list", days: 0 },
      { kind: "EL", source: "lapse", days: -10 },
      { kind: "ML", source: "year_credit", days: 10 },
    ]);
    expect(balanceOf(r, "EL")).toBe(30);
    expect(balanceOf(r, "CL")).toBe(10);
    expect(balanceOf(r, "ML")).toBe(22);

    const encash = (await http().get(`/hr/leave/encash-list?year=${closing}`).set(hr).expect(200)).body as { items: { staffId: string; days: number }[] };
    expect(encash.items).toEqual([expect.objectContaining({ staffId: s, days: 10 })]);
  });

  it("spec #1180 D3: roster approving a 3-day CL with a holiday inside writes a taken row of -2; cancelling it writes a returned row of +2", async () => {
    expect(hrManifest.subscriptions).toEqual(expect.arrayContaining([
      { event: "roster.absence_approved", consumer: HR_LEAVE_CONSUMER },
      { event: "roster.absence_cancelled", consumer: HR_LEAVE_CONSUMER },
    ]));
    const p = await withLogin(1);
    const ms = await decider();
    const from = addDays(today, 10);
    await db.insert(rosterHolidays).values({ istDate: addDays(from, 1), kind: "gazetted", declaredBy: hrUserId, createdBy: hrUserId, updatedBy: hrUserId });

    const { absenceId } = (await http().post("/roster/leave").set(p.auth).send({ kind: "CL", from, to: addDays(from, 2) }).expect(200)).body as { absenceId: string };
    await http().post(`/roster/leave/${absenceId}/decide`).set(ms).send({ approve: true }).expect(200);
    await deliver();
    await deliver();
    let rows = (await leaveOf(p.id)).ledger.filter((e) => e.absenceId === absenceId);
    expect(rows.map((e) => ({ source: e.source, days: e.days, kind: e.kind }))).toEqual([{ source: "taken", days: -2, kind: "CL" }]);

    await http().post(`/roster/leave/${absenceId}/cancel`).set(p.auth).expect(200);
    const cancelled = (await db.select().from(events)).filter((e) => e.name === "roster.absence_cancelled");
    expect(cancelled.map((e) => e.payload)).toEqual([expect.objectContaining({ absenceId, userId: p.userId, kind: "CL", wasApproved: true })]);
    await deliver();
    await deliver();
    rows = (await leaveOf(p.id)).ledger.filter((e) => e.absenceId === absenceId);
    expect(rows.map((e) => ({ source: e.source, days: e.days })).sort((x, y) => x.source.localeCompare(y.source)))
      .toEqual([{ source: "returned", days: 2 }, { source: "taken", days: -2 }]);

    // A request cancelled before anybody decided it raises no cancel event.
    const second = (await http().post("/roster/leave").set(p.auth).send({ kind: "CL", from: addDays(from, 20), to: addDays(from, 20) }).expect(200)).body as { absenceId: string };
    await http().post(`/roster/leave/${second.absenceId}/cancel`).set(p.auth).expect(200);
    expect((await db.select().from(events)).filter((e) => e.name === "roster.absence_cancelled")).toHaveLength(1);
  });

  it("spec #1180 D4: leave beyond the balance is filed; the preview and the decider carry beyondBalanceDays; the month's unpaid list counts the days below zero", async () => {
    const p = await withLogin(1);
    const ms = await decider();
    await adjust(p.id, { kind: "CL", days: 1, reason: "Opening agreed with the person" }).expect(201);
    const from = addDays(today, 12);
    const to = addDays(from, 2);

    const preview = (await http().post("/hr/me/leave/preview").set(p.auth).send({ kind: "CL", from, to }).expect(200)).body;
    expect(preview).toEqual({ days: 3, balance: 1, beyondBalanceDays: 2 });

    const { absenceId } = (await http().post("/roster/leave").set(p.auth).send({ kind: "CL", from, to }).expect(200)).body as { absenceId: string };
    const seen = (await http().get(`/hr/leave/beyond-balance?absenceIds=${absenceId}`).set(ms).expect(200)).body;
    expect(seen).toEqual({ items: [{ absenceId, beyondBalanceDays: 2 }] });
    // Somebody who may not decide it learns nothing about it.
    const other = await withLogin(2);
    expect((await http().get(`/hr/leave/beyond-balance?absenceIds=${absenceId}`).set(other.auth).expect(200)).body).toEqual({ items: [] });

    await http().post(`/roster/leave/${absenceId}/decide`).set(ms).send({ approve: true }).expect(200);
    await deliver();
    expect(balanceOf(await leaveOf(p.id, to), "CL")).toBe(-2);

    const unpaid = (await http().get(`/hr/leave/unpaid?month=${from.slice(0, 7)}`).set(hr).expect(200)).body as { items: { staffId: string; days: number }[] };
    expect(unpaid.items).toEqual([expect.objectContaining({ staffId: p.id, days: 2 })]);
    await http().get(`/hr/leave/unpaid?month=${from.slice(0, 7)}`).set(other.auth).expect(403);
  });

  it("spec #1180 D5: an adjustment needs a reason and names its author; the opening-balance CSV dry run changes nothing and applying writes one opening row per line", async () => {
    const a = await join(person(1));
    const b = await join(person(2));
    expect((await adjust(a, { kind: "EL", days: 2 }).expect(400)).body.code).toBe("bad_body");
    await adjust(a, { kind: "EL", days: 2, reason: "" }).expect(400);
    await adjust(a, { kind: "EL", days: 2, reason: "Joined from sister hospital" }, reader).expect(403);
    await adjust(a, { kind: "EL", days: 2, reason: "Joined from sister hospital" }).expect(201);
    const adj = (await leaveOf(a)).ledger.filter((e) => e.source === "adjustment");
    expect(adj).toEqual([expect.objectContaining({ kind: "EL", days: 2, reason: "Joined from sister hospital", by: { userId: hrUserId, name: "Name hr.head" } })]);
    expect((await db.select().from(events)).some((e) => e.name.startsWith("hr.leave") && JSON.stringify(e.payload).includes("sister"))).toBe(false);

    const csv = "staff code,kind,days\nEMP-L1,CL,4\nEMP-L2,ML,6.5";
    const dry = (await http().post("/hr/leave/opening-balances").set(hr).send({ csv, dryRun: true }).expect(200)).body as { planned: unknown[]; errors: unknown[]; written: number };
    expect(dry.planned).toHaveLength(2);
    expect(dry.errors).toEqual([]);
    expect(dry.written).toBe(0);
    expect((await leaveOf(a)).ledger.filter((e) => e.source === "opening")).toEqual([]);

    const done = (await http().post("/hr/leave/opening-balances").set(hr).send({ csv, dryRun: false }).expect(200)).body as { written: number };
    expect(done.written).toBe(2);
    expect((await leaveOf(a)).ledger.filter((e) => e.source === "opening").map((e) => [e.kind, e.days])).toEqual([["CL", 4]]);
    expect((await leaveOf(b)).ledger.filter((e) => e.source === "opening").map((e) => [e.kind, e.days])).toEqual([["ML", 6.5]]);

    const again = await http().post("/hr/leave/opening-balances").set(hr).send({ csv: "EMP-L1,CL,4", dryRun: false }).expect(409);
    expect(again.body.code).toBe("opening_exists");
  });

  it("spec #1180 D6: GET /hr/me/leave answers only the caller's own balances; a login with no staff record gets an empty list", async () => {
    const a = await withLogin(1);
    const b = await withLogin(2);
    await adjust(a.id, { kind: "EL", days: 3, reason: "Brought forward" }).expect(201);
    await adjust(b.id, { kind: "EL", days: 7, reason: "Brought forward" }).expect(201);

    const mine = (await http().get("/hr/me/leave").set(a.auth).expect(200)).body as { linked: boolean; staffId: string; balances: Balance[] };
    expect(mine.linked).toBe(true);
    expect(mine.staffId).toBe(a.id);
    expect(mine.balances.find((x) => x.kind === "EL")?.balance).toBe(3);

    await mk("no.record", null);
    const none = (await http().get("/hr/me/leave").set(await token("no.record")).expect(200)).body;
    expect(none).toEqual({ linked: false, balances: [] });
  });
});
