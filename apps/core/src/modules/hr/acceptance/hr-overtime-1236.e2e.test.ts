import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import { attDays, attHolidays, attRoster, attStaff, events, roles } from "../../../kernel/db/schema";
import { withTx } from "../../../kernel/db/client";
import { requireEnv } from "../../../kernel/config";
import { createUser, setPassword } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "../../attendance";
import { rosterManifest, teamByCode } from "../../roster";
import * as hrModule from "..";
import type { Actor } from "@hmis/contracts";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db, Tx } from "../../../kernel/db/client";

/**
 * SPEC #1236 — HR-9: overtime approved by the department's decider, payable in half hours against the
 * machine's day; work on a weekly off or a holiday earns a comp off that lapses on day 61.
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date `today`
 * moved by whole days; the daily job and the late decision are handed the instant they run at.
 */
const { runCompOff, decideOvertime } = hrModule as unknown as {
  runCompOff: (db: Db, now: Date) => Promise<unknown>;
  decideOvertime: (tx: Tx, actor: Actor, id: string, body: { approve: boolean; note?: string }, today: string) => Promise<unknown>;
};
const { hrLeaveConsumer, hrManifest, seedLeaveRules } = hrModule;

const PW = "s3cret-pass";
const STRONG = "Quiet-Ward-Lamp-7391";

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const atIst = (date: string, hhmm: string): Date => new Date(`${date}T${hhmm}:00+05:30`);

type Auth = { Authorization: string };
type Entry = { kind: string; onDate: string; days: number; source: string; absenceId: string | null };
type Row = { kind: string; staffId: string; onDate: string; status: string; hours: number | null; payableHours: number | null; compOffDays: number | null; why: string | null };

describe("HR-9 overtime and comp off (spec #1236)", () => {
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
  const token = async (username: string, password = PW): Promise<Auth> =>
    ({ Authorization: `Bearer ${(await http().post("/auth/login").send({ username, password }).expect(201)).body.token as string}` });

  async function mk(username: string, roleKey: string | null, permissions: string[] = [], scope?: { departmentId: string }): Promise<string> {
    const { id } = await createUser(db, { username, fullName: `Name ${username}`, password: PW });
    if (roleKey !== null) await give(id, roleKey, permissions, scope);
    return id;
  }
  async function give(userId: string, roleKey: string, permissions: string[], scope?: { departmentId: string }): Promise<void> {
    await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
    for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
    await assignRole(db, scope === undefined
      ? { userId, roleKey, scopeType: "hospital" }
      : { userId, roleKey, scopeType: "department", scopeId: scope.departmentId });
  }

  let hr: Auth;
  let admin: Auth;
  let hod: Auth;
  let hodId: string;
  let otherHod: Auth;
  let deptId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    await seedLeaveRules(db);
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    const elsewhere = (await teamByCode(db, "SUR-U1"))!.departmentId;
    await mk("hr.head", "hr_head", ["hr.staff.read", "hr.staff.manage", "attendance.all.read"]);
    await mk("users.admin", "users_admin_only", ["auth.users.manage"]);
    hodId = await mk("med.head", "dept_publisher", ["roster.read", "roster.periods.publish"], { departmentId: deptId });
    await mk("sur.head", "dept_publisher", ["roster.read", "roster.periods.publish"], { departmentId: elsewhere });
    hr = await token("hr.head");
    admin = await token("users.admin");
    hod = await token("med.head");
    otherHod = await token("sur.head");
  });

  type Over = { employmentType?: string; grade?: string | null; earnsOvertime?: boolean; pin?: string | null };
  /** A staff record in the Medicine department, linked to a machine pin of its own unless `pin` is null. */
  async function join(n: number, over: Over = {}): Promise<string> {
    const pin = over.pin === undefined ? `90${n}` : over.pin;
    if (pin !== null) await db.insert(attStaff).values({ pin, name: `Person ${n}`, dept: "General Medicine", status: "active" });
    const res = await http().post("/hr/staff").set(hr).send({
      staffCode: `EMP-O${n}`, fullName: `Person ${n}`, joiningDate: addDays(today, -400), employmentType: over.employmentType ?? "permanent",
      grade: over.grade === undefined ? "staff_nurse" : over.grade, departmentId: deptId,
      ...(over.earnsOvertime === undefined ? {} : { earnsOvertime: over.earnsOvertime }), ...(pin === null ? {} : { attendancePin: pin }),
    }).expect(201);
    return res.body.id as string;
  }
  /** The same, with a login whose leave waits with the Medicine head. */
  async function withLogin(n: number, over: Over = {}): Promise<{ id: string; userId: string; auth: Auth }> {
    const id = await join(n, over);
    const username = `person.${n}`;
    const userId = (await http().post("/admin/users").set(admin).send({ username, fullName: `Person ${n}`, password: STRONG, hrStaffId: id }).expect(201)).body.id as string;
    await setPassword(db, userId, STRONG, { mustChangePassword: false });
    await give(userId, "ward_worker", ["roster.read"], { departmentId: deptId });
    return { id, userId, auth: await token(username, STRONG) };
  }
  type DayIn = { pin: string; date: string; hours: number | null; start?: string | null; end?: string | null; off?: boolean; status?: string };
  async function worked(d: DayIn): Promise<void> {
    await db.insert(attDays).values({ pin: d.pin, date: d.date, firstIn: "09:00", lastOut: d.hours === null ? null : "18:00", hoursWorked: d.hours, otMinutes: 0, status: d.status ?? "on_time", locked: false });
    await db.insert(attRoster).values({ pin: d.pin, date: d.date, startTime: d.start ?? null, endTime: d.end ?? null, off: d.off ?? false, holiday: null, leave: false });
  }
  const ask = (who: Auth, onDate: string, hours = 2) => http().post("/hr/me/overtime").set(who).send({ onDate, hours, reason: "Two nurses short" });
  const decide = (who: Auth, id: string, body: { approve: boolean; note?: string }) => http().post(`/hr/overtime/${id}/decide`).set(who).send(body);
  const toDecide = async (who: Auth): Promise<{ id: string; name: string; hours: number }[]> => (await http().get("/hr/overtime/to-decide").set(who).expect(200)).body.items;
  const audit = async (name: string) => (await db.select().from(events)).filter((e) => e.name === name);
  const compOff = async (staffId: string): Promise<Entry[]> =>
    ((await http().get(`/hr/staff/${staffId}/leave?asOf=${addDays(today, 400)}`).set(hr).expect(200)).body.ledger as Entry[]).filter((e) => e.kind === "comp_off");
  const monthRows = async (month: string): Promise<Row[]> => (await http().get(`/hr/overtime?month=${month}`).set(hr).expect(200)).body.rows as Row[];

  it("spec #1236 D1: a request reaches the department decider's To decide list; approving and declining each write one audit row; nobody approves their own", async () => {
    const a = await withLogin(1);
    const b = await withLogin(2);
    const first = (await ask(a.auth, today).expect(201)).body.id as string;
    const second = (await ask(b.auth, today, 1.5).expect(201)).body.id as string;
    // One live request per person per date.
    expect((await ask(a.auth, today).expect(409)).body.code).toBe("overtime_exists");

    expect((await toDecide(hod)).map((r) => ({ id: r.id, name: r.name, hours: r.hours })).sort((x, y) => x.name.localeCompare(y.name)))
      .toEqual([{ id: first, name: "Person 1", hours: 2 }, { id: second, name: "Person 2", hours: 1.5 }]);
    expect(await toDecide(otherHod)).toEqual([]);
    expect(await toDecide(a.auth)).toEqual([]);
    await decide(otherHod, first, { approve: true }).expect(403);

    await decide(hod, first, { approve: true }).expect(200);
    expect((await decide(hod, second, { approve: false }).expect(400)).body.code).toBe("decline_needs_reason");
    await decide(hod, second, { approve: false, note: "The ward was full" }).expect(200);
    const rows = await audit("hr.overtime_decided");
    expect(rows.map((e) => ({ actor: e.actorId, ...(e.payload as { requestId: string; decision: string }) })))
      .toEqual([expect.objectContaining({ actor: hodId, requestId: first, decision: "approved" }), expect.objectContaining({ actor: hodId, requestId: second, decision: "declined" })]);
    expect(JSON.stringify(await db.select().from(events))).not.toContain("The ward was full");
    expect((await decide(hod, first, { approve: false, note: "Changed" }).expect(409)).body.code).toBe("overtime_not_waiting");
    expect(await toDecide(hod)).toEqual([]);

    // A person who may decide for the department asks for their own: it is not theirs to approve.
    const c = await withLogin(3);
    await give(c.userId, "dept_publisher", ["roster.periods.publish"], { departmentId: deptId });
    const own = (await ask(c.auth, today).expect(201)).body.id as string;
    expect(await toDecide(c.auth)).toEqual([]);
    expect((await decide(c.auth, own, { approve: true }).expect(409)).body.code).toBe("overtime_self_approval");
    expect((await toDecide(hod)).map((r) => r.id)).toEqual([own]);

    // The decider enters one for a person: approved in the same act, one audit row.
    const entered = (await http().post("/hr/overtime").set(hod).send({ staffId: a.id, onDate: addDays(today, -1), hours: 3, reason: "Stayed for a transfer" }).expect(201)).body;
    expect(entered.status).toBe("approved");
    expect(await audit("hr.overtime_decided")).toHaveLength(3);
    await http().post("/hr/overtime").set(otherHod).send({ staffId: b.id, onDate: today, hours: 1, reason: "Not mine" }).expect(403);
  });

  it("spec #1236 D2: a job that does not earn overtime is refused with a reason; HR setting the job to yes allows it", async () => {
    const sister = await withLogin(1, { grade: "ward_sister" });
    expect((await ask(sister.auth, today).expect(409)).body.code).toBe("overtime_not_earned");
    const resident = await withLogin(2, { employmentType: "resident", grade: null });
    expect((await ask(resident.auth, today).expect(409)).body.code).toBe("overtime_not_earned");

    const changed = (await http().post(`/hr/staff/${sister.id}/changes`).set(hr).send({ effectiveFrom: today, reason: "Covers night shifts", earnsOvertime: true }).expect(201)).body;
    expect(changed.job.earnsOvertime).toBe(true);
    await ask(sister.auth, today).expect(201);

    // The yes is carried to the next job row unless it is changed.
    const later = (await http().post(`/hr/staff/${sister.id}/changes`).set(hr).send({ effectiveFrom: addDays(today, 5), reason: "New title", designation: "Sister in charge" }).expect(201)).body;
    expect(later.nextJob.earnsOvertime).toBe(true);
    // And HR may set no for a grade that earns by default.
    const nurse = await withLogin(3, { earnsOvertime: false });
    expect((await ask(nurse.auth, today).expect(409)).body.code).toBe("overtime_not_earned");
  });

  it("spec #1236 D3: payable = min of approved and worked beyond the shift, in half hours rounded down; approval is accepted on the 3rd day after the shift and refused on the 4th", async () => {
    const day = addDays(today, -3);
    const cases: { hours: number; approved: number; start?: string; end?: string; payable: number }[] = [
      { hours: 8 + 29 / 60, approved: 2, start: "09:00", end: "17:00", payable: 0 },
      { hours: 8 + 50 / 60, approved: 2, start: "09:00", end: "17:00", payable: 0.5 },
      { hours: 12, approved: 2, start: "09:00", end: "17:00", payable: 2 },
      { hours: 13.5, approved: 4, start: "20:00", end: "08:00", payable: 1.5 },
      { hours: 10, approved: 4, payable: 2 },
    ];
    const ids: string[] = [];
    for (const [i, c] of cases.entries()) {
      const id = await join(i + 1);
      ids.push(id);
      await worked({ pin: `90${i + 1}`, date: day, hours: c.hours, start: c.start ?? null, end: c.end ?? null });
      await http().post("/hr/overtime").set(hod).send({ staffId: id, onDate: day, hours: c.approved, reason: "Ward short" }).expect(201);
    }
    const noPin = await join(8, { pin: null });
    await http().post("/hr/overtime").set(hod).send({ staffId: noPin, onDate: day, hours: 1, reason: "Ward short" }).expect(201);
    const rows = await monthRows(day.slice(0, 7));
    expect(ids.map((id) => rows.find((r) => r.staffId === id)?.payableHours)).toEqual(cases.map((c) => c.payable));
    expect(rows.find((r) => r.staffId === noPin)).toMatchObject({ payableHours: 0, why: "no_pin" });
    expect(rows.find((r) => r.staffId === ids[0])?.why).toBe("under_half_hour");

    // The 3rd day after the shift is today; the 4th is tomorrow.
    const a = await withLogin(6);
    const b = await withLogin(7);
    const first = (await ask(a.auth, day).expect(201)).body.id as string;
    const second = (await ask(b.auth, day).expect(201)).body.id as string;
    await decide(hod, first, { approve: true }).expect(200);
    await expect(withTx(db, (tx) => decideOvertime(tx, { type: "user", id: hodId }, second, { approve: true }, addDays(today, 1))))
      .rejects.toMatchObject({ code: "overtime_window_passed" });
    expect((await ask(b.auth, addDays(today, -4)).expect(409)).body.code).toBe("overtime_window_passed");
  });

  it("spec #1236 D4: a full shift on a weekly off or a holiday earns 1 day, 4 hours up to a full shift 0.5, under 4 nothing; the job run twice writes nothing more", async () => {
    const day = addDays(today, -1);
    const holiday = addDays(today, -2);
    await db.insert(attHolidays).values({ date: holiday, name: "Festival", dept: null, cancelled: false });
    const full = await join(1);
    await worked({ pin: "901", date: day, hours: 8, off: true });
    const half = await join(2);
    await worked({ pin: "902", date: day, hours: 4, off: true });
    const under = await join(3);
    await worked({ pin: "903", date: day, hours: 3.9, off: true });
    const onHoliday = await join(4);
    await worked({ pin: "904", date: holiday, hours: 12, start: "08:00", end: "20:00" });
    const ordinary = await join(5);
    await worked({ pin: "905", date: day, hours: 12, start: "09:00", end: "17:00" });
    const outsourced = await join(6, { employmentType: "outsourced", grade: "support" });
    await worked({ pin: "906", date: day, hours: 8, off: true });

    await runCompOff(db, atIst(today, "13:00"));
    await runCompOff(db, atIst(today, "13:00"));
    await runCompOff(db, atIst(addDays(today, 1), "13:00"));
    const earned = async (id: string) => (await compOff(id)).map((e) => ({ source: e.source, days: e.days, onDate: e.onDate }));
    expect(await earned(full)).toEqual([{ source: "earned", days: 1, onDate: day }]);
    expect(await earned(half)).toEqual([{ source: "earned", days: 0.5, onDate: day }]);
    expect(await earned(under)).toEqual([]);
    expect(await earned(onHoliday)).toEqual([{ source: "earned", days: 1, onDate: holiday }]);
    expect(await earned(ordinary)).toEqual([]);
    expect(await earned(outsourced)).toEqual([]);
  });

  it("spec #1236 D5: an unused comp-off day lapses on day 61, not on day 60; one already taken does not; a leave cancelled after that lapses too", async () => {
    const day = addDays(today, -1);
    const idle = await withLogin(1);
    const user = await withLogin(2);
    await worked({ pin: "901", date: day, hours: 8, off: true });
    await worked({ pin: "902", date: day, hours: 8, off: true });
    await runCompOff(db, atIst(today, "13:00"));
    const off = addDays(today, 10);
    const { absenceId } = (await http().post("/roster/leave").set(user.auth).send({ kind: "comp_off", from: off, to: off }).expect(200)).body as { absenceId: string };
    await http().post(`/roster/leave/${absenceId}/decide`).set(hod).send({ approve: true }).expect(200);
    const deliver = async (): Promise<void> => {
      const handle = hrLeaveConsumer(db);
      for (const row of (await db.select().from(events)).filter((r) => r.name.startsWith("roster.absence_")).sort((x, y) => Number(x.seq) - Number(y.seq))) {
        await handle({ seq: Number(row.seq), eventId: row.eventId, name: row.name, payload: row.payload, patientId: row.patientId, correlationId: row.correlationId, occurredAt: row.occurredAt });
      }
    };
    await deliver();

    const moves = async (id: string) => (await compOff(id)).map((e) => `${e.source} ${String(e.days)}`).sort();
    await runCompOff(db, atIst(addDays(day, 60), "13:00"));
    expect(await moves(idle.id)).toEqual(["earned 1"]);
    await runCompOff(db, atIst(addDays(day, 61), "13:00"));
    await runCompOff(db, atIst(addDays(day, 62), "13:00"));
    expect(await moves(idle.id)).toEqual(["earned 1", "lapse -1"]);
    expect((await compOff(idle.id)).find((e) => e.source === "lapse")?.onDate).toBe(addDays(day, 61));
    expect(await moves(user.id)).toEqual(["earned 1", "taken -1"]);

    await http().post(`/roster/leave/${absenceId}/cancel`).set(user.auth).expect(200);
    await deliver();
    await runCompOff(db, atIst(addDays(day, 63), "13:00"));
    await runCompOff(db, atIst(addDays(day, 64), "13:00"));
    expect(await moves(user.id)).toEqual(["earned 1", "lapse -1", "returned 1", "taken -1"]);
  });

  it("spec #1236 D6: the month list and its CSV have the same rows; only roles hr_head and hr_payroll read them; every read is audited; nothing carries money", async () => {
    const day = addDays(today, -1);
    const a = await join(1);
    await worked({ pin: "901", date: day, hours: 10, start: "09:00", end: "17:00" });
    await http().post("/hr/overtime").set(hod).send({ staffId: a, onDate: day, hours: 2, reason: "Ward short" }).expect(201);
    await join(2);
    await worked({ pin: "902", date: day, hours: 8, off: true });
    await runCompOff(db, atIst(today, "13:00"));

    await mk("payroll", "hr_payroll", ["attendance.all.read"]);
    const payroll = await token("payroll");
    await mk("the.owner", "owner", ["attendance.all.read", "hr.staff.read"]);
    const owner = await token("the.owner");
    const month = day.slice(0, 7);
    const list = (await http().get(`/hr/overtime?month=${month}`).set(payroll).expect(200)).body as { rows: (Row & { staffCode: string })[] };
    expect(list.rows.map((r) => [r.staffCode, r.kind, r.onDate, r.payableHours, r.compOffDays]))
      .toEqual([["EMP-O1", "overtime", day, 2, null], ["EMP-O2", "comp_off", day, null, 1]]);
    await http().get(`/hr/overtime?month=${month}`).set(hr).expect(200);

    const csv = await http().get(`/hr/overtime/csv?month=${month}`).set(payroll).expect(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    const lines = csv.text.replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines).toHaveLength(1 + list.rows.length);
    for (const [i, r] of list.rows.entries()) {
      expect(lines[i + 1]).toContain(r.staffCode);
      expect(lines[i + 1]).toContain(r.onDate);
    }

    for (const who of [owner, hod, admin]) {
      await http().get(`/hr/overtime?month=${month}`).set(who).expect(403);
      await http().get(`/hr/overtime/csv?month=${month}`).set(who).expect(403);
    }
    expect((await audit("hr.overtime_read")).map((e) => (e.payload as { format?: string }).format ?? "screen")).toEqual(["screen", "screen", "csv"]);
    const said = `${JSON.stringify(list)}\n${csv.text}`;
    expect(said).not.toMatch(/₹|rupee|\binr\b|amount|salary|wage|paise|money|price|\brate\b/i);
  });
});
