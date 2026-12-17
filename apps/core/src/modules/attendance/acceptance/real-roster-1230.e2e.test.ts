import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { STUB_API_KEY } from "../../../../scripts/bioattend-stub";
import { attDays, attRoster, attShifts, attStaff, roles, rosterTeamMemberships, rosterTeams } from "../../../kernel/db/schema";
import { orgDepartmentByCode, ROSTER_POSITIONS, seedOrgDepartments, seedRosterPositions } from "../../roster/masters";
import { requireEnv } from "../../../kernel/config";
import { createUser } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest, syncAttendance } from "..";
import { addDays, istDate } from "../ist";
import { forgetAttendanceSecrets } from "../secrets";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";
import type { FetchLike } from "../client";
import type { AttendanceConfig } from "../secrets";

/**
 * SPEC #1230 — the real roster from bioattend: a shift's times when no roster row says them, late roster
 * edits for 31 days, no wipe on an empty answer, a count of unreadable times, "My shifts", and the manager
 * "today" lists judging late as the register does.
 *
 * Every row is written by the test itself, and the sync is driven by a fake bioattend (`deps.fetch`). No
 * date is pinned: everything is counted from the real IST date.
 */
const PW = "s3cret-pass";
type Json = Record<string, unknown>;

describe("the real roster from bioattend (spec #1230)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let app: NestExpressApplication;
  let savedUrl: string | undefined;
  let dir: string;
  const registry = new ModuleRegistry();
  registry.install(authManifest);
  registry.install(attendanceManifest);
  const today = istDate(new Date());
  const D = addDays(today, -4);

  beforeAll(async () => {
    ({ db, teardown } = await setupTestDb());
    dir = mkdtempSync(join(tmpdir(), "hmis-att-1230-"));
    writeFileSync(join(dir, "api-key.txt"), `${STUB_API_KEY}\n`);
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
    rmSync(dir, { recursive: true, force: true });
    await teardown();
  });

  const http = (): ReturnType<typeof request> => request(app.getHttpServer());
  const token = async (username: string): Promise<{ Authorization: string }> =>
    ({ Authorization: `Bearer ${(await http().post("/auth/login").send({ username, password: PW }).expect(201)).body.token as string}` });

  /** bioattend's "General": 09:00–17:00, no grace sent (the house grace, 10, applies). */
  const GENERAL = { id: 1, name: "General", dept: null, checkin_time: "09:00", checkout_time: "17:00", crosses_midnight: false, grace_minutes: null, kind: "fixed_day", weekly_off_days: "0" };
  const NIGHT = { id: 2, name: "Night", dept: null, checkin_time: "20:00", checkout_time: "08:00", crosses_midnight: true, grace_minutes: 15, kind: "fixed_night", weekly_off_days: "0" };

  let ownId: string;
  beforeEach(async () => {
    await truncateAll(db);
    forgetAttendanceSecrets();
    await syncPermissions(db, registry);
    const hr = await createUser(db, { username: "hr.payroll", fullName: "hr.payroll", password: PW });
    await db.insert(roles).values({ key: "hr_payroll", title: "hr_payroll" }).onConflictDoNothing();
    await grantPermissionToRole(db, registry, "hr_payroll", "attendance.all.read");
    await assignRole(db, { userId: hr.id, roleKey: "hr_payroll", scopeType: "hospital" });
    ownId = (await createUser(db, { username: "own.nurse", fullName: "own.nurse", password: PW })).id;
    for (const s of [GENERAL, NIGHT]) {
      await db.insert(attShifts).values({ id: s.id, name: s.name, dept: s.dept, checkinTime: s.checkin_time, checkoutTime: s.checkout_time, crossesMidnight: s.crosses_midnight, graceMinutes: s.grace_minutes, kind: s.kind, weeklyOffDays: s.weekly_off_days });
    }
    await db.insert(attStaff).values({ pin: "701", name: "Own Nurse", dept: "Nursing", post: "Staff", mobile: "9876501701", aadhaarHash: "c".repeat(64), status: "active", userId: ownId, linkSource: "mobile", linkedAt: new Date() });
    await db.insert(attStaff).values({ pin: "702", name: "Other Nurse", dept: "Nursing", post: "Staff", mobile: "9876501702", aadhaarHash: "d".repeat(64), status: "active" });
  });

  const day = (pin: string, date: string, firstIn: string | null, status: string, shiftName: string | null, over: Partial<typeof attDays.$inferInsert> = {}) =>
    db.insert(attDays).values({ pin, date, firstIn, lastOut: firstIn === null ? null : "17:00", hoursWorked: 7.5, otMinutes: 0, shiftName, status, dayType: null, locked: false, ...over });
  const roster = (pin: string, date: string, shiftName: string | null, start: string | null, end: string | null, over: Partial<typeof attRoster.$inferInsert> = {}) =>
    db.insert(attRoster).values({ pin, date, shiftName, startTime: start, endTime: end, off: false, holiday: null, leave: false, ...over });

  /** A fake bioattend: every endpoint the sync asks, answered from `bio`; every request kept as `path?query`. */
  function fakeBioattend(bio: { roster: Json[]; leaves?: Json[]; holidays?: Json[] }): { fetch: FetchLike; asked: string[] } {
    const asked: string[] = [];
    const fetch: FetchLike = async (url) => {
      const u = new URL(url);
      const path = u.pathname.replace(/^\/api\/hmis\/v1/, "");
      asked.push(`${path}${u.search}`);
      const body: Json =
        path === "/punches" ? { next_after_id: 0, more: false, punches: [] }
          : path === "/on-duty" ? { as_of: `${today} 10:00:00`, on_duty: [] }
            : path === "/attendance" ? { attendance: [] }
              : path === "/staff" ? { staff: [] }
                : path === "/shifts" ? { shifts: [GENERAL, NIGHT] }
                  : path === "/roster" ? { roster: bio.roster }
                    : path === "/leaves" ? { leaves: bio.leaves ?? [] }
                      : path === "/holidays" ? { holidays: bio.holidays ?? [] } : {};
      return { status: 200, text: async () => JSON.stringify({ ok: true, ...body }) };
    };
    return { fetch, asked };
  }
  const cfg = (): AttendanceConfig => ({ baseUrl: "http://bioattend.test/api/hmis/v1", syncEnabled: true, selfShowsTimes: false, apiKeyFile: join(dir, "api-key.txt"), webhookSecretFile: null, aadhaarKeyFile: null });
  const sync = async (bio: { roster: Json[]; leaves?: Json[]; holidays?: Json[] }): Promise<string[]> => {
    const fake = fakeBioattend(bio);
    const out = await syncAttendance(db, cfg(), new Date(), { fetch: fake.fetch, sleep: async () => undefined });
    if (!out.ran) throw new Error(`sync did not run: ${out.why}`);
    expect(out.stages.reference).toBe("ok");
    return fake.asked;
  };
  const bioRow = (pin: string, date: string, shift: string | null, start: string | null, end: string | null, over: Json = {}): Json =>
    ({ pin, date, shift_name: shift, start, end, off: false, holiday: null, leave: false, ...over });
  const rosterOf = async (pin: string, date: string) => (await db.select().from(attRoster).where(and(eq(attRoster.pin, pin), eq(attRoster.date, date))))[0];

  type RegDay = { date: string; lateMinutes: number | null; lateKnown: boolean };
  async function registerDays(pin: string, from: string, to: string): Promise<RegDay[]> {
    const res = await http().get(`/attendance/register?from=${from}&to=${to}`).set(await token("hr.payroll")).expect(200);
    return (res.body.people as { pin: string; days: RegDay[] }[]).find((p) => p.pin === pin)!.days;
  }

  it("spec #1230 D1: a day with no roster row whose shift is General 09:00–17:00 (no grace sent): 09:11 reads 11 minutes late, 09:09 none, in the register and on /attendance/me; a roster row with no start or end takes the shift's times too", async () => {
    await day("701", D, "09:11", "late", "General");
    await day("701", addDays(D, -1), "09:09", "late", "General");
    await day("701", addDays(D, -2), "09:20", "late", "General");
    await roster("701", addDays(D, -2), "General", null, null);
    const reg = await registerDays("701", addDays(D, -2), D);
    const at = (n: number) => reg.find((d) => d.date === addDays(D, n))!;
    expect(at(0)).toMatchObject({ lateMinutes: 11, lateKnown: true });
    expect(at(-1)).toMatchObject({ lateMinutes: null, lateKnown: true });
    expect(at(-2)).toMatchObject({ lateMinutes: 20, lateKnown: true });
    const own = (await http().get(`/attendance/me?from=${addDays(D, -2)}&to=${D}`).set(await token("own.nurse")).expect(200)).body.days as (RegDay & { status: string })[];
    const mine = (n: number) => own.find((d) => d.date === addDays(D, n))!;
    expect(mine(0)).toMatchObject({ status: "present", lateMinutes: 11, lateKnown: true });
    expect(mine(-1)).toMatchObject({ status: "present", lateKnown: true });
    expect(mine(-1)).not.toHaveProperty("lateMinutes");
    expect(mine(-2)).toMatchObject({ lateMinutes: 20 });
    // A shift HMIS does not know (no roster row, no such shift): HMIS cannot judge, so the machine's own late counts.
    await day("701", addDays(D, -3), "09:20", "late", "No such shift");
    const blind = (await registerDays("701", addDays(D, -3), addDays(D, -3)))[0]!;
    expect(blind).toMatchObject({ status: "late", lateMinutes: null, lateKnown: false });
  });

  it("spec #1230 D2: one sync reads /roster, /leaves and /holidays from today−31 to today+14; a roster change 10 days back replaces HMIS's row; a locked day keeps its old roster row", async () => {
    const back10 = addDays(today, -10), back12 = addDays(today, -12);
    await roster("701", back10, "General", "09:00", "17:00");
    await roster("701", back12, "General", "09:00", "17:00");
    await day("701", back12, "09:05", "on_time", "General", { locked: true });
    const asked = await sync({ roster: [bioRow("701", back10, "Night", "20:00", "08:00"), bioRow("701", back12, "Night", "20:00", "08:00"), bioRow("701", today, "General", "09:00", "17:00")] });
    const window = `?from=${addDays(today, -31)}&to=${addDays(today, 14)}`;
    for (const path of ["/roster", "/leaves", "/holidays"]) expect(asked).toContain(`${path}${window}`);
    expect(await rosterOf("701", back10)).toMatchObject({ shiftName: "Night", startTime: "20:00", endTime: "08:00" });
    expect(await rosterOf("701", back12)).toMatchObject({ shiftName: "General", startTime: "09:00", endTime: "17:00" });
    expect(await rosterOf("701", today)).toMatchObject({ shiftName: "General" });
  });

  it("spec #1230 D3: a /roster answer with zero rows, while HMIS holds rows in the window, deletes nothing, and /attendance/sync-state shows roster_empty", async () => {
    await roster("701", addDays(today, 2), "General", "09:00", "17:00");
    await roster("702", addDays(today, -3), "General", "09:00", "17:00");
    await sync({ roster: [] });
    expect(await rosterOf("701", addDays(today, 2))).toMatchObject({ shiftName: "General" });
    expect(await rosterOf("702", addDays(today, -3))).toMatchObject({ shiftName: "General" });
    const state = await http().get("/attendance/sync-state").set(await token("hr.payroll")).expect(200);
    expect(state.body.warnings).toContain("roster_empty");
  });

  it("spec #1230 D4: a roster row with an unreadable start gives no minutes, and /attendance/sync-state counts it among the roster rows with no usable time", async () => {
    await day("701", D, "09:30", "late", "General");
    await sync({ roster: [
      bioRow("701", D, "General", "9am", "17:00"),
      bioRow("702", D, "General", "09:00", "17:00"),
      bioRow("702", addDays(D, 1), null, null, null, { off: true }),
      bioRow("702", addDays(D, 2), "Night", "20:00", "08:00"),
    ] });
    const reg = await registerDays("701", D, D);
    expect(reg[0]).toMatchObject({ date: D, lateMinutes: null, lateKnown: false });
    const state = await http().get("/attendance/sync-state").set(await token("hr.payroll")).expect(200);
    expect(state.body.rosterBadTimes).toBe(1);
    expect(state.body.warnings ?? []).not.toContain("roster_empty");
  });

  it("spec #1230 D5: GET /attendance/me/shifts gives the caller's own roster for today through today+7 (date, shift name, start, end, off, leave, holiday) and nothing for anyone else; an unlinked login gets linked: false", async () => {
    await roster("701", today, "General", "09:00", "17:00");
    await roster("701", addDays(today, 1), null, null, null, { off: true });
    await roster("701", addDays(today, 2), "General", null, null, { leave: true });
    await roster("701", addDays(today, 3), null, null, null, { holiday: "Diwali" });
    await roster("701", addDays(today, 4), "General", null, null);
    await roster("701", addDays(today, 8), "General", "09:00", "17:00");
    await roster("702", today, "Night", "20:00", "08:00");
    const own = await token("own.nurse");
    const res = await http().get("/attendance/me/shifts?pin=702").set(own).expect(200);
    expect(res.body).toMatchObject({ linked: true, from: today, to: addDays(today, 7) });
    const days = res.body.days as Json[];
    expect(days.map((d) => d.date)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((n) => addDays(today, n)));
    expect(days[0]).toEqual({ date: today, shiftName: "General", start: "09:00", end: "17:00", off: false, leave: false, holiday: null });
    expect(days[1]).toMatchObject({ off: true });
    expect(days[2]).toMatchObject({ leave: true });
    expect(days[3]).toMatchObject({ holiday: "Diwali" });
    // No time on the roster row: the shift's own times, for display (ruling 1).
    expect(days[4]).toEqual({ date: addDays(today, 4), shiftName: "General", start: "09:00", end: "17:00", off: false, leave: false, holiday: null });
    expect(days[5]).toEqual({ date: addDays(today, 5), shiftName: null, start: null, end: null, off: false, leave: false, holiday: null });
    expect(JSON.stringify(res.body)).not.toContain("Night");
    expect(JSON.stringify(res.body)).not.toContain("702");

    await createUser(db, { username: "no.link", fullName: "no.link", password: PW });
    const none = await http().get("/attendance/me/shifts").set(await token("no.link")).expect(200);
    expect(none.body).toEqual({ linked: false });
  });

  it("spec #1230 D7: the manager today lists tag and count late by the register's rule: past the grace from the rostered start, never an exempt person, the machine's late only when HMIS cannot judge", async () => {
    const ms = (await createUser(db, { username: "ms.one", fullName: "ms.one", password: PW })).id;
    await db.insert(roles).values({ key: "medical_superintendent", title: "medical_superintendent" }).onConflictDoNothing();
    await assignRole(db, { userId: ms, roleKey: "medical_superintendent", scopeType: "hospital" });
    const late = (await createUser(db, { username: "late.nurse", fullName: "late.nurse", password: PW })).id;
    await db.insert(attStaff).values([
      { pin: "703", name: "Late Nurse", dept: "Nursing", post: "Staff", mobile: "9876501703", aadhaarHash: "e".repeat(64), status: "active", userId: late, linkSource: "hand", linkedAt: new Date() },
      { pin: "704", name: "Exempt MS", dept: "Admin", post: "MS", mobile: "9876501704", aadhaarHash: "f".repeat(64), status: "active", userId: ms, linkSource: "hand", linkedAt: new Date() },
    ]);
    // 701: within the grace though the machine says late. 703: 25 past the start though the machine says on time.
    // 704: exempt. 702: no roster and no shift HMIS knows: the machine's late stands.
    await day("701", today, "09:09", "late", "General");
    await day("703", today, "09:25", "on_time", "General");
    await day("704", today, "09:40", "late", "General");
    await day("702", today, "09:40", "late", null);
    for (const pin of ["701", "703", "704"]) await roster(pin, today, "General", "09:00", "17:00");

    const list = (await http().get("/attendance/today").set(await token("hr.payroll")).expect(200)).body.people as { pin: string; late: boolean; lateMinutes: number | null }[];
    const of = (pin: string) => list.find((p) => p.pin === pin)!;
    expect(of("701")).toMatchObject({ late: false, lateMinutes: null });
    expect(of("703")).toMatchObject({ late: true, lateMinutes: 25 });
    expect(of("704")).toMatchObject({ late: false, lateMinutes: null });
    expect(of("702")).toMatchObject({ late: true, lateMinutes: null });

    const head = (await createUser(db, { username: "unit.head", fullName: "unit.head", password: PW })).id;
    for (const key of ["doctor", "duty_manager", "radiologist", "pathologist", "anaesthetist", "pharmacy"]) await db.insert(roles).values({ key, title: key }).onConflictDoNothing();
    await seedOrgDepartments(db); await seedRosterPositions(db);
    const dep = (await orgDepartmentByCode(db, "MED"))!.id;
    await db.insert(rosterTeams).values({ id: "t-1230", kind: "clinical_unit", departmentId: dep, code: "MED-1230", name: "Unit 1230", createdBy: head, updatedBy: head } as never);
    const since = new Date(Date.now() - 86_400_000);
    await db.insert(rosterTeamMemberships).values([
      { id: "m-1230-h", teamId: "t-1230", userId: head, positionKey: ROSTER_POSITIONS[0]!.key, grade: "assistant_professor", roleInTeam: "head", startsAt: since, createdBy: head, updatedBy: head },
      { id: "m-1230-a", teamId: "t-1230", userId: ownId, positionKey: ROSTER_POSITIONS[0]!.key, grade: "assistant_professor", roleInTeam: "member", startsAt: since, createdBy: head, updatedBy: head },
      { id: "m-1230-b", teamId: "t-1230", userId: late, positionKey: ROSTER_POSITIONS[0]!.key, grade: "assistant_professor", roleInTeam: "member", startsAt: since, createdBy: head, updatedBy: head },
    ] as never);
    const team = (await http().get("/attendance/team/today").set(await token("unit.head")).expect(200)).body.members as { userId: string; today: { late: boolean; lateMinutes: number | null } | null }[];
    expect(team.find((m) => m.userId === ownId)!.today).toMatchObject({ late: false, lateMinutes: null });
    expect(team.find((m) => m.userId === late)!.today).toMatchObject({ late: true, lateMinutes: 25 });
  });
});
