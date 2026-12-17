import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { attDays, attRoster, attShifts, attStaff, roles, rosterTeamMemberships, rosterTeams } from "../../../kernel/db/schema";
import { orgDepartmentByCode, ROSTER_POSITIONS, seedOrgDepartments, seedRosterPositions } from "../../roster/masters";
import { requireEnv } from "../../../kernel/config";
import { createUser } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "..";
import { addDays, istDate } from "../ist";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1229 D1 — a person's own days carry minutes late and early, "late" and "one punch": the same
 * numbers the register gives a manager for that person and day. The times stay out of the reply.
 *
 * Every row is written by the test itself. No date is pinned: `D` is four days before the real IST date.
 */
const PW = "s3cret-pass";

describe("a person's own days carry minutes late and early (spec #1229)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let app: NestExpressApplication;
  let savedUrl: string | undefined;
  const registry = new ModuleRegistry();
  registry.install(authManifest);
  registry.install(attendanceManifest);
  const today = istDate(new Date());
  const D = addDays(today, -4);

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
  const token = async (username: string): Promise<{ Authorization: string }> =>
    ({ Authorization: `Bearer ${(await http().post("/auth/login").send({ username, password: PW }).expect(201)).body.token as string}` });

  type Row = { date: string; firstIn: string | null; lastOut: string | null; hours: number; status: string };
  const ROWS: Row[] = [
    { date: D, firstIn: "09:12", lastOut: "16:20", hours: 7.1, status: "late" },
    { date: addDays(D, -1), firstIn: "10:05", lastOut: "13:00", hours: 2.9, status: "below_min_half" },
    { date: addDays(D, -2), firstIn: "08:58", lastOut: null, hours: 0, status: "single_punch" },
    { date: addDays(D, -3), firstIn: "09:05", lastOut: "17:02", hours: 8, status: "on_time" },
  ];

  let ownId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    const hr = await createUser(db, { username: "hr.payroll", fullName: "hr.payroll", password: PW });
    await db.insert(roles).values({ key: "hr_payroll", title: "hr_payroll" }).onConflictDoNothing();
    await grantPermissionToRole(db, registry, "hr_payroll", "attendance.all.read");
    await assignRole(db, { userId: hr.id, roleKey: "hr_payroll", scopeType: "hospital" });
    ownId = (await createUser(db, { username: "own.nurse", fullName: "own.nurse", password: PW })).id;
    await db.insert(attShifts).values({ id: 1, name: "OPD day", dept: null, checkinTime: "09:00", checkoutTime: "17:00", crossesMidnight: false, graceMinutes: 10, kind: "fixed_day", weeklyOffDays: "6" });
    await db.insert(attStaff).values({ pin: "601", name: "Own Nurse", dept: "Nursing", post: "Staff", mobile: "9876501299", aadhaarHash: "b".repeat(64), status: "active", userId: ownId, linkSource: "mobile", linkedAt: new Date() });
    for (const r of ROWS) {
      await db.insert(attDays).values({ pin: "601", date: r.date, firstIn: r.firstIn, lastOut: r.lastOut, hoursWorked: r.hours, otMinutes: 0, shiftName: "OPD day", status: r.status, dayType: null, locked: false });
      await db.insert(attRoster).values({ pin: "601", date: r.date, shiftName: "OPD day", startTime: "09:00", endTime: "17:00", off: false, holiday: null, leave: false });
    }
  });

  type Own = { date: string; status: string; lateMinutes?: number | null; earlyMinutes?: number | null; late?: boolean; onePunch?: boolean };
  type Reg = { date: string; status: string; lateMinutes: number | null; earlyMinutes: number | null; onePunch: boolean };
  /** What the manager's register says of pin 601's days, in the four keys an own day now carries. */
  async function registerDays(): Promise<Map<string, { lateMinutes: number | null; earlyMinutes: number | null; late: boolean; onePunch: boolean }>> {
    const res = await http().get(`/attendance/register?from=${addDays(D, -3)}&to=${D}`).set(await token("hr.payroll")).expect(200);
    const days = (res.body.people as { pin: string; days: Reg[] }[]).find((p) => p.pin === "601")!.days;
    return new Map(days.map((d) => [d.date, { lateMinutes: d.lateMinutes, earlyMinutes: d.earlyMinutes, late: d.status === "late", onePunch: d.onePunch }] as const));
  }
  const fourKeys = (d: Own) => ({ lateMinutes: d.lateMinutes ?? null, earlyMinutes: d.earlyMinutes ?? null, late: d.late, onePunch: d.onePunch });
  function noTimes(body: unknown): void {
    const text = JSON.stringify(body);
    for (const k of ["firstIn", "lastOut", "hoursWorked", "punches"]) expect(text).not.toContain(`"${k}"`);
    for (const r of ROWS) if (r.firstIn !== null) expect(text).not.toContain(r.firstIn);
  }

  it("spec #1229 D1: /attendance/me and the own person reply give each day lateMinutes, earlyMinutes, late and onePunch equal to the register's; with times off there is no time in either reply", async () => {
    const reg = await registerDays();
    expect(reg.get(D)).toEqual({ lateMinutes: 12, earlyMinutes: 40, late: true, onePunch: false });
    expect(reg.get(addDays(D, -1))).toEqual({ lateMinutes: 65, earlyMinutes: 240, late: false, onePunch: false });
    const own = await token("own.nurse");
    const me = await http().get(`/attendance/me?from=${addDays(D, -3)}&to=${D}`).set(own).expect(200);
    expect(me.body).toMatchObject({ linked: true, showsTimes: false });
    const self = await http().get(`/attendance/person/601?from=${addDays(D, -3)}&to=${D}`).set(own).expect(200);
    expect(self.body.detail).toBe("self");
    for (const body of [me.body, self.body]) {
      const days = body.days as Own[];
      expect(days.map((d) => d.date)).toEqual(ROWS.map((r) => r.date).reverse());
      for (const d of days) {
        expect(typeof d.late).toBe("boolean");
        expect(typeof d.onePunch).toBe("boolean");
        expect(fourKeys(d)).toEqual(reg.get(d.date));
      }
      expect(days.find((d) => d.date === D)).toMatchObject({ status: "present", lateMinutes: 12, earlyMinutes: 40, late: true });
      expect(days.find((d) => d.date === addDays(D, -2))).toMatchObject({ status: "confirm", reason: "one_punch_only", onePunch: true });
      noTimes(body);
    }
  });

  /** Ruling 5 — more days for pin 601 on shifts with no grace from bioattend and with 5, plus one with no roster. */
  async function houseGraceDays(): Promise<void> {
    await db.insert(attShifts).values([
      { id: 2, name: "No grace sent", dept: null, checkinTime: "09:00", checkoutTime: "17:00", crossesMidnight: false, graceMinutes: null, kind: "fixed_day", weeklyOffDays: null },
      { id: 3, name: "Five grace", dept: null, checkinTime: "09:00", checkoutTime: "17:00", crossesMidnight: false, graceMinutes: 5, kind: "fixed_day", weeklyOffDays: null },
    ]);
    const rows: { date: string; firstIn: string; status: string; shift: string; roster: boolean }[] = [
      { date: addDays(D, -5), firstIn: "09:11", status: "late", shift: "No grace sent", roster: true },
      { date: addDays(D, -6), firstIn: "09:09", status: "late", shift: "No grace sent", roster: true },
      { date: addDays(D, -7), firstIn: "09:06", status: "late", shift: "Five grace", roster: true },
      { date: addDays(D, -8), firstIn: "09:20", status: "late", shift: "No grace sent", roster: false },
    ];
    for (const r of rows) {
      await db.insert(attDays).values({ pin: "601", date: r.date, firstIn: r.firstIn, lastOut: "17:00", hoursWorked: 7.5, otMinutes: 0, shiftName: r.shift, status: r.status, dayType: null, locked: false });
      if (r.roster) await db.insert(attRoster).values({ pin: "601", date: r.date, shiftName: r.shift, startTime: "09:00", endTime: "17:00", off: false, holiday: null, leave: false });
    }
  }
  type Graced = { date: string; word?: string; status: string; lateMinutes?: number | null; lateKnown?: boolean };
  async function registerOf601(from: string, to: string): Promise<{ days: Graced[]; totals: Record<string, number> }> {
    const res = await http().get(`/attendance/register?from=${from}&to=${to}`).set(await token("hr.payroll")).expect(200);
    return (res.body.people as { pin: string; days: Graced[]; totals: Record<string, number> }[]).find((p) => p.pin === "601")!;
  }

  it("spec #1229 D7: with no grace from bioattend HMIS uses 10 minutes, counted from the rostered start: 09:11 is 11 Min late, 09:09 is on time; a shift's own grace of 5 wins: 09:06 is 6 Min late — in the register and on the person's own days", async () => {
    await houseGraceDays();
    const reg = await registerOf601(addDays(D, -7), addDays(D, -5));
    const own = (await http().get(`/attendance/me?from=${addDays(D, -7)}&to=${addDays(D, -5)}`).set(await token("own.nurse")).expect(200)).body.days as Graced[];
    for (const days of [reg.days, own]) {
      const at = (n: number) => days.find((d) => d.date === addDays(D, n));
      expect(at(-5)?.lateMinutes).toBe(11);
      expect(at(-6)?.lateMinutes ?? null).toBeNull();
      expect(at(-7)?.lateMinutes).toBe(6);
    }
    expect(own.map((d) => d.status)).toEqual(["present", "present", "present"]);
  });

  it("spec #1229 D8: within the grace the minutes are KNOWN to be none (lateKnown), so the day is not counted late even when the machine says late; with no roster row the named day shift's own times count (owner 2026-12-17, #1230 ruling 1)", async () => {
    await houseGraceDays();
    const reg = await registerOf601(addDays(D, -8), addDays(D, -5));
    const at = (n: number) => reg.days.find((d) => d.date === addDays(D, n))!;
    expect(at(-6)).toMatchObject({ status: "late", lateMinutes: null, lateKnown: true });
    expect(at(-8)).toMatchObject({ status: "late", lateMinutes: 20, lateKnown: true });
    expect(at(-5)).toMatchObject({ lateMinutes: 11, lateKnown: true });
    // Late days: the 11, the 6 and the no-roster day's 20 (its shift's own 09:00) — not 09:09.
    expect(reg.totals.lateDays).toBe(3);
    const own = (await http().get(`/attendance/me?from=${addDays(D, -8)}&to=${addDays(D, -5)}`).set(await token("own.nurse")).expect(200)).body.days as Graced[];
    expect(own.find((d) => d.date === addDays(D, -6))).toMatchObject({ lateKnown: true });
    expect(own.find((d) => d.date === addDays(D, -8))).toMatchObject({ lateKnown: true, lateMinutes: 20 });
  });

  it("spec #1229 D9: the medical superintendent and a current unit head are exempt: no late minutes, no early minutes and no late day on their own days, the register, its CSV or the year; an ordinary person the same day reads 25 minutes late", async () => {
    const ms = (await createUser(db, { username: "ms.one", fullName: "ms.one", password: PW })).id;
    await db.insert(roles).values({ key: "medical_superintendent", title: "medical_superintendent" }).onConflictDoNothing();
    await assignRole(db, { userId: ms, roleKey: "medical_superintendent", scopeType: "hospital" });
    const head = (await createUser(db, { username: "unit.head", fullName: "unit.head", password: PW })).id;
    for (const key of ["doctor", "duty_manager", "radiologist", "pathologist", "anaesthetist", "pharmacy"]) await db.insert(roles).values({ key, title: key }).onConflictDoNothing();
    await seedOrgDepartments(db); await seedRosterPositions(db);
    const dep = (await orgDepartmentByCode(db, "MED"))!.id;
    await db.insert(rosterTeams).values({ id: "t-1229", kind: "clinical_unit", departmentId: dep, code: "MED-1229", name: "Unit 1229", createdBy: head, updatedBy: head } as never);
    await db.insert(rosterTeamMemberships).values({ id: "m-1229", teamId: "t-1229", userId: head, positionKey: ROSTER_POSITIONS[0]!.key, grade: "assistant_professor", roleInTeam: "head", startsAt: new Date(Date.now() - 86_400_000), createdBy: head, updatedBy: head } as never);
    const people = [{ pin: "611", userId: ms }, { pin: "612", userId: head }, { pin: "613", userId: null }];
    for (const p of people) {
      await db.insert(attStaff).values({ pin: p.pin, name: `Exempt ${p.pin}`, dept: "Medicine", post: "Staff", mobile: `98765016${p.pin.slice(1)}`, aadhaarHash: p.pin.repeat(22).slice(0, 64), status: "active", ...(p.userId === null ? {} : { userId: p.userId, linkSource: "hand", linkedAt: new Date() }) });
      await db.insert(attDays).values({ pin: p.pin, date: D, firstIn: "09:25", lastOut: "16:30", hoursWorked: 7, otMinutes: 0, shiftName: "OPD day", status: "late", dayType: null, locked: false });
      await db.insert(attRoster).values({ pin: p.pin, date: D, shiftName: "OPD day", startTime: "09:00", endTime: "17:00", off: false, holiday: null, leave: false });
    }
    const hr = await token("hr.payroll");
    const reg = (await http().get(`/attendance/register?from=${D}&to=${D}`).set(hr).expect(200)).body.people as { pin: string; days: Graced[]; totals: Record<string, number> }[];
    const of = (pin: string) => reg.find((p) => p.pin === pin)!;
    for (const pin of ["611", "612"]) {
      expect(of(pin).days[0]).toMatchObject({ firstIn: "09:25", lastOut: "16:30", lateMinutes: null, earlyMinutes: null, lateKnown: true });
      expect(of(pin).totals).toMatchObject({ lateDays: 0, lateMinutes: 0, earlyMinutes: 0 });
    }
    expect(of("613").days[0]).toMatchObject({ lateMinutes: 25, earlyMinutes: 30 });
    expect(of("613").totals).toMatchObject({ lateDays: 1, lateMinutes: 25 });

    const csv = await http().get(`/attendance/register/csv?from=${D}&to=${D}`).set(hr).buffer(true).parse((res, cb) => { let t = ""; res.setEncoding("utf8"); res.on("data", (c: string) => { t += c; }); res.on("end", () => cb(null, t)); }).expect(200);
    const lines = (csv.body as string).replace(/^\uFEFF/, "").trim().split("\r\n");
    for (const pin of ["611", "612"]) expect(lines.find((l) => l.startsWith(`${pin},`))).not.toMatch(/,25,|Min late|Late/);
    expect(lines.find((l) => l.startsWith("613,"))).toMatch(/,25,/);

    const year = (await http().get(`/attendance/year?year=${D.slice(0, 4)}`).set(hr).expect(200)).body.people as { pin: string; totals: Record<string, number> }[];
    for (const pin of ["611", "612"]) expect(year.find((p) => p.pin === pin)!.totals).toMatchObject({ lateDays: 0, lateMinutes: 0 });
    expect(year.find((p) => p.pin === "613")!.totals).toMatchObject({ lateDays: 1, lateMinutes: 25 });

    for (const login of ["ms.one", "unit.head"]) {
      const own = (await http().get(`/attendance/me?from=${D}&to=${D}`).set(await token(login)).expect(200)).body.days as Graced[] & { late?: boolean }[];
      expect(own).toHaveLength(1);
      expect(own[0]).toMatchObject({ status: "present", late: false, lateKnown: true });
      expect(own[0]).not.toHaveProperty("lateMinutes");
      expect(own[0]).not.toHaveProperty("earlyMinutes");
    }
  });
});
