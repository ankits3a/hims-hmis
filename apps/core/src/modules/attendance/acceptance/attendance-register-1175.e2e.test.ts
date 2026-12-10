import { Test } from "@nestjs/testing";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { attDays, attRoster, attShifts, attStaff, events, roles } from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { createUser } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { usersHoldingRole } from "../../../kernel/workflow/roles";
import { withTx } from "../../../kernel/db/client";
import { attendanceManifest } from "..";
import { ATTENDANCE_COMMITTEE_ROLE } from "../manifest";
import { addDays, istDate } from "../ist";
import { ROLE_MODEL, roleTitle } from "../../../../scripts/seed-roles";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1175 — THE ATTENDANCE REGISTER: day, week, month and year with check-in/out times, for HR & payroll.
 *
 * Every row is written by the test itself: no sync, no stub. No date is pinned: `D` is three days before
 * the real IST date, and the month and year under test are D's.
 */
const PW = "s3cret-pass";
const MOBILE = "9876501234";
const HASH = "a".repeat(64);

describe("attendance register for HR & payroll (spec #1175)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let app: NestExpressApplication;
  let savedUrl: string | undefined;
  const registry = new ModuleRegistry();
  registry.install(authManifest);
  registry.install(attendanceManifest);
  const today = istDate(new Date());
  const D = addDays(today, -3);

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

  async function mk(username: string, roleKey: string | null, permissions: string[] = []): Promise<string> {
    const { id } = await createUser(db, { username, fullName: username, password: PW });
    if (roleKey !== null) {
      await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
      for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
      await assignRole(db, { userId: id, roleKey, scopeType: "hospital" });
    }
    return id;
  }

  type Day = { pin: string; date: string; firstIn: string | null; lastOut: string | null; hours: number; status: string; shift: string | null };
  async function day(d: Day, roster: { start: string | null; end: string | null; off?: boolean; leave?: boolean } | null): Promise<void> {
    await db.insert(attDays).values({ pin: d.pin, date: d.date, firstIn: d.firstIn, lastOut: d.lastOut, hoursWorked: d.hours, otMinutes: 0, shiftName: d.shift, status: d.status, dayType: null, locked: false });
    if (roster !== null) {
      await db.insert(attRoster).values({ pin: d.pin, date: d.date, shiftName: d.shift, startTime: roster.start, endTime: roster.end, off: roster.off ?? false, holiday: null, leave: roster.leave ?? false });
    }
  }

  let hr: { Authorization: string };
  let plain: { Authorization: string };
  let hrId: string;
  let ownId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    hrId = await mk("hr.payroll", "hr_payroll", ["attendance.all.read"]);
    await mk("plain.clerk", "role_plain", ["auth.users.manage"]);
    ownId = await mk("own.nurse", null);
    hr = await token("hr.payroll");
    plain = await token("plain.clerk");
    await db.insert(attShifts).values([
      { id: 1, name: "OPD day", dept: null, checkinTime: "09:00", checkoutTime: "17:00", crossesMidnight: false, graceMinutes: 10, kind: "fixed_day", weeklyOffDays: "6" },
      { id: 2, name: "Night", dept: null, checkinTime: "20:00", checkoutTime: "08:00", crossesMidnight: true, graceMinutes: 10, kind: "fixed_night", weeklyOffDays: null },
    ]);
    const staff = [
      { pin: "501", name: "Register Late", dept: "Anatomy" },
      { pin: "502", name: "Register OnTime", dept: "Nursing" },
      { pin: "503", name: "Register Night", dept: "Nursing" },
      { pin: "504", name: "=HYPERLINK(\"http://x\",\"y\")", dept: "Anatomy" },
      { pin: "505", name: "Register NoRoster", dept: "Physiology" },
      { pin: "506", name: "Register OffDay", dept: "Physiology" },
      { pin: "507", name: "Register OnePunch", dept: "Physiology" },
      { pin: "508", name: "Register Short", dept: "Physiology" },
    ];
    for (const s of staff) {
      await db.insert(attStaff).values({ pin: s.pin, name: s.name, dept: s.dept, post: "Staff", mobile: MOBILE, aadhaarHash: HASH, status: "active", ...(s.pin === "502" ? { userId: ownId, linkSource: "mobile", linkedAt: new Date() } : {}) });
    }
    const opd = { start: "09:00", end: "17:00" };
    await day({ pin: "501", date: D, firstIn: "09:12", lastOut: "16:20", hours: 7.1, status: "late", shift: "OPD day" }, opd);
    await day({ pin: "501", date: addDays(D, -1), firstIn: "08:58", lastOut: "17:05", hours: 8.1, status: "on_time", shift: "OPD day" }, opd);
    await day({ pin: "502", date: D, firstIn: "09:05", lastOut: "17:02", hours: 8, status: "on_time", shift: "OPD day" }, opd);
    await day({ pin: "503", date: D, firstIn: "08:00", lastOut: "20:05", hours: 12, status: "on_time", shift: "Night" }, { start: "20:00", end: "08:00" });
    await day({ pin: "504", date: D, firstIn: "09:00", lastOut: "17:00", hours: 8, status: "on_time", shift: "OPD day" }, opd);
    await day({ pin: "505", date: D, firstIn: "09:30", lastOut: "17:00", hours: 7.5, status: "on_time", shift: null }, null);
    await day({ pin: "506", date: D, firstIn: "10:00", lastOut: "14:00", hours: 4, status: "worked_on_off_day", shift: null }, { start: null, end: null, off: true });
    await day({ pin: "507", date: D, firstIn: "09:00", lastOut: null, hours: 0, status: "single_punch", shift: "OPD day" }, opd);
    await day({ pin: "508", date: D, firstIn: "10:05", lastOut: "13:00", hours: 2.9, status: "below_min_half", shift: "OPD day" }, opd);
  });

  type RegDay = { date: string; word: string; status: string; firstIn: string | null; lastOut: string | null; hours: number | null; lateMinutes: number | null; earlyMinutes: number | null; onePunch: boolean };
  type RegPerson = { pin: string; name: string; dept: string | null; post: string | null; hasLogin: boolean; days: RegDay[]; totals: Record<string, number> };
  const register = (from: string, to: string, extra = "", who = hr) => http().get(`/attendance/register?from=${from}&to=${to}${extra}`).set(who);
  const dayOf = (people: RegPerson[], pin: string, date: string): RegDay | undefined => people.find((p) => p.pin === pin)?.days.find((d) => d.date === date);
  const readEvents = async (view: string) => (await db.select().from(events).where(eq(events.name, "attendance.read"))).filter((e) => (e.payload as { view: string }).view === view);

  it("spec #1175 D1: role hr_payroll holds exactly attendance.all.read, opens the register, the year and both downloads; a login without it gets 403; meeting notices stay with the committee", async () => {
    const model = ROLE_MODEL.filter((r) => r.roleKey === "hr_payroll");
    expect(model.flatMap((r) => r.permissions)).toEqual(["attendance.all.read"]);
    expect(roleTitle("hr_payroll")).toMatch(/HR & payroll/);
    const year = D.slice(0, 4);
    const urls = [`/attendance/register?from=${D}&to=${D}`, `/attendance/year?year=${year}`, `/attendance/register/csv?from=${D}&to=${D}`, `/attendance/year/csv?year=${year}`];
    for (const u of urls) {
      await http().get(u).set(hr).expect(200);
      await http().get(u).set(plain).expect(403);
    }
    const committee = await withTx(db, (tx) => usersHoldingRole(tx, ATTENDANCE_COMMITTEE_ROLE));
    expect(committee).not.toContain(hrId);
  });

  it("spec #1175 D2: the register lists every person with each day's word, check-in, check-out and hours; filters by department and by name or pin; refuses more than 31 days; is audited; carries no mobile or Aadhaar", async () => {
    const res = await register(addDays(D, -6), D).expect(200);
    const people = res.body.people as RegPerson[];
    expect(people.map((p) => p.pin).sort()).toEqual(["501", "502", "503", "504", "505", "506", "507", "508"]);
    expect(dayOf(people, "501", D)).toMatchObject({ word: "present", status: "late", firstIn: "09:12", lastOut: "16:20", hours: 7.1 });
    expect(dayOf(people, "501", addDays(D, -1))).toMatchObject({ word: "present", firstIn: "08:58", lastOut: "17:05" });
    expect(people.find((p) => p.pin === "502")!.hasLogin).toBe(true);
    const anatomy = (await register(addDays(D, -6), D, "&dept=Anatomy").expect(200)).body.people as RegPerson[];
    expect(anatomy.map((p) => p.pin).sort()).toEqual(["501", "504"]);
    expect(((await register(addDays(D, -6), D, "&q=501").expect(200)).body.people as RegPerson[]).map((p) => p.pin)).toEqual(["501"]);
    expect(((await register(addDays(D, -6), D, "&q=ontime").expect(200)).body.people as RegPerson[]).map((p) => p.pin)).toEqual(["502"]);
    const tooLong = await register(addDays(D, -31), D).expect(400);
    expect(tooLong.body.code).toBe("range_too_long");
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(MOBILE);
    expect(text).not.toContain(HASH);
    const ev = await readEvents("register");
    expect(ev.length).toBeGreaterThanOrEqual(1);
    expect(ev[0]!.payload).toMatchObject({ view: "register", scope: "all", subjectPin: null, from: addDays(D, -6), to: D, people: 8, rows: 9 });
  });

  it("spec #1175 D3: minutes late past the shift's grace and minutes early before its end, only for a day shift with a roster; the word stays present", async () => {
    const people = (await register(D, D).expect(200)).body.people as RegPerson[];
    expect(dayOf(people, "501", D)).toMatchObject({ word: "present", lateMinutes: 12, earlyMinutes: 40 });
    expect(dayOf(people, "502", D)).toMatchObject({ lateMinutes: null, earlyMinutes: null });
    expect(dayOf(people, "503", D)).toMatchObject({ lateMinutes: null, earlyMinutes: null });
    expect(dayOf(people, "505", D)).toMatchObject({ lateMinutes: null, earlyMinutes: null });
    expect(dayOf(people, "506", D)).toMatchObject({ lateMinutes: null, earlyMinutes: null });
    expect(dayOf(people, "507", D)).toMatchObject({ word: "partial", onePunch: true, lateMinutes: null, earlyMinutes: null });
    expect(dayOf(people, "508", D)).toMatchObject({ word: "partial", lateMinutes: 65, earlyMinutes: 240 });
  });

  it("spec #1175 D4: the year gives twelve months of totals per person, equal to the register's totals for the same month", async () => {
    const year = D.slice(0, 4);
    const res = await http().get(`/attendance/year?year=${year}`).set(hr).expect(200);
    const p501 = (res.body.people as { pin: string; months: ({ month: string } & Record<string, number>)[] }[]).find((p) => p.pin === "501")!;
    expect(p501.months).toHaveLength(12);
    const month = D.slice(0, 7);
    const m = p501.months.find((x) => x.month === month)!;
    const [y, mo] = month.split("-").map(Number) as [number, number];
    const monthEnd = addDays(mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, "0")}-01`, -1);
    const to = monthEnd > today ? today : monthEnd;
    const reg = ((await register(`${month}-01`, to).expect(200)).body.people as RegPerson[]).find((p) => p.pin === "501")!;
    for (const k of ["present", "absent", "leave", "off", "short", "lateDays", "lateMinutes", "hours"]) expect(m[k]).toEqual(reg.totals[k]);
    // D-1 is in the same month unless D is the 1st.
    expect(m).toMatchObject({ present: addDays(D, -1).startsWith(month) ? 2 : 1, lateDays: 1, lateMinutes: 12 });
    expect(Object.keys(m)).not.toContain("partial");
    expect((await readEvents("year")).length).toBeGreaterThanOrEqual(1);
  });

  it("spec #1175 D5: the two downloads are CSV attachments with a BOM, the same people and values as the screen, a neutralised formula name, and one audit event each with format csv", async () => {
    const reg = await http().get(`/attendance/register/csv?from=${D}&to=${D}`).set(hr).buffer(true).parse((res, cb) => { let s = ""; res.setEncoding("utf8"); res.on("data", (c: string) => { s += c; }); res.on("end", () => cb(null, s)); }).expect(200);
    expect(reg.headers["content-type"]).toMatch(/^text\/csv/);
    expect(reg.headers["content-disposition"]).toMatch(/^attachment/);
    const body = reg.body as string;
    expect(body.startsWith("﻿")).toBe(true);
    const lines = body.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines.length).toBe(1 + 8);
    expect(lines.find((l) => l.startsWith("501,"))).toMatch(/09:12.*16:20.*7\.1.*12.*40/);
    expect(body).toContain("'=HYPERLINK");
    expect(body).not.toContain(MOBILE);
    const year = await http().get(`/attendance/year/csv?year=${D.slice(0, 4)}`).set(hr).expect(200);
    expect(year.headers["content-type"]).toMatch(/^text\/csv/);
    expect(year.headers["content-disposition"]).toMatch(/^attachment/);
    const regEv = (await readEvents("register")).filter((e) => (e.payload as { format?: string }).format === "csv");
    const yearEv = (await readEvents("year")).filter((e) => (e.payload as { format?: string }).format === "csv");
    expect(regEv).toHaveLength(1);
    expect(yearEv).toHaveLength(1);
    expect(regEv[0]!.payload).toMatchObject({ people: 8, rows: 8 });
  });

  it("spec #1175 D6: a manager reads one person's 366 days with times, minutes late and early; a person reading their own pin still gets words only", async () => {
    const res = await http().get(`/attendance/person/501?from=${addDays(D, -365)}&to=${D}`).set(hr).expect(200);
    expect(res.body.detail).toBe("full");
    const d = (res.body.days as RegDay[]).find((x) => x.date === D)!;
    expect(d).toMatchObject({ firstIn: "09:12", lastOut: "16:20", lateMinutes: 12, earlyMinutes: 40 });
    const own = await token("own.nurse");
    const self = await http().get(`/attendance/person/502?from=${addDays(D, -6)}&to=${D}`).set(own).expect(200);
    expect(self.body.detail).toBe("self");
    const text = JSON.stringify(self.body);
    expect(text).not.toContain("lateMinutes");
    expect(text).not.toContain("earlyMinutes");
    expect(text).not.toContain("09:05");
    // Still at most 92 days for anybody who is not a manager reading somebody else.
    await http().get(`/attendance/person/502?from=${addDays(D, -120)}&to=${D}`).set(own).expect(400);
    expect((await db.select().from(attStaff).where(and(eq(attStaff.pin, "502"), eq(attStaff.userId, ownId)))).length).toBe(1);
  });
});
