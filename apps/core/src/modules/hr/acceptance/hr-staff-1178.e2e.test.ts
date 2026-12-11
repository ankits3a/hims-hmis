import { Test } from "@nestjs/testing";
import request from "supertest";
import { eq, inArray, ne } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import {
  alerts, attStaff, authDevices, authSessions, events, hrStaff, orgDepartments, roles, rosterAssignments, rosterPeriods, rosterTeamMemberships, users,
} from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { createUser } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "../../attendance";
import { rosterManifest, teamByCode } from "../../roster";
import { closeAccessDue, hrManifest } from "..";
import { ROLE_MODEL, roleTitle } from "../../../../scripts/seed-roles";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1178 — HR-0: one staff record per person, joining in one step, leaving in one step.
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date
 * `today` moved by whole days, and the exit job is handed an instant after the last working day.
 */
const PW = "s3cret-pass";
const STRONG = "Quiet-Ward-Lamp-7391";
const HASH = "b".repeat(64);

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}
const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const istMidnight = (date: string): Date => new Date(`${date}T00:00:00+05:30`);
const shortDate = (date: string): string =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

describe("HR-0 staff record (spec #1178)", () => {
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
  const replies: string[] = [];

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
  let reader: { Authorization: string };
  let admin: { Authorization: string };
  let nobody: { Authorization: string };
  let hrId: string;
  let deptId: string;
  let otherDeptId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    otherDeptId = (await db.select({ id: orgDepartments.id }).from(orgDepartments).where(ne(orgDepartments.id, deptId)).limit(1))[0]!.id;
    hrId = await mk("hr.head", "hr_head", ["hr.staff.read", "hr.staff.manage", "attendance.all.read"]);
    await mk("hr.reader", "hr_reader_only", ["hr.staff.read"]);
    await mk("users.admin", "users_admin_only", ["auth.users.manage"]);
    await mk("no.body", null);
    hr = await token("hr.head");
    reader = await token("hr.reader");
    admin = await token("users.admin");
    nobody = await token("no.body");
    replies.length = 0;
  });

  /** Every reply body is kept, so D9 can read them all for an Aadhaar hash. */
  const keep = <T extends { body: unknown; text?: string }>(res: T): T => { replies.push(JSON.stringify(res.body)); return res; };

  type Join = {
    staffCode: string; fullName: string; joiningDate: string; employmentType: string;
    mobile?: string; email?: string; gender?: string; dateOfBirth?: string; emergencyName?: string; emergencyPhone?: string;
    departmentId?: string | null; grade?: string | null; designation?: string | null; needsLogin?: boolean;
    contractEndsOn?: string; probationEndsOn?: string | null; attendancePin?: string; confirmDistinct?: boolean;
  };
  const join = (b: Join, who = hr) => http().post("/hr/staff").set(who).send(b);
  const person = (n: number, over: Partial<Join> = {}): Join => ({
    staffCode: `EMP-H${n}`, fullName: `Person ${n}`, joiningDate: addDays(today, -100), employmentType: "permanent",
    mobile: `98${String(n).padStart(8, "0")}`, departmentId: deptId, designation: "Staff Nurse", grade: "staff_nurse", ...over,
  });
  const read = async (id: string, asOf?: string) =>
    keep(await http().get(`/hr/staff/${id}${asOf === undefined ? "" : `?asOf=${asOf}`}`).set(hr).expect(200)).body;
  const hrEvents = async (name: string) => (await db.select().from(events).where(eq(events.name, name)));

  /** A login for an HR record, made the administrator's way (D3). */
  async function loginFor(staffId: string, username: string): Promise<string> {
    const res = await http().post("/admin/users").set(admin).send({ username, fullName: username, password: STRONG, hrStaffId: staffId }).expect(201);
    return res.body.id as string;
  }

  it("spec #1178 D1: hr.staff.read and hr.staff.manage exist; hr_head holds both and attendance.all.read; hr_payroll is unchanged; the owner and the MS read; 403 without them", async () => {
    expect(hrManifest.permissions).toEqual(expect.arrayContaining(["hr.staff.read", "hr.staff.manage"]));
    const held = (role: string) => ROLE_MODEL.filter((r) => r.roleKey === role).flatMap((r) => r.permissions);
    expect([...held("hr_head")].sort()).toEqual(["attendance.all.read", "hr.staff.manage", "hr.staff.read"]);
    expect(roleTitle("hr_head")).toMatch(/HR head/);
    expect(held("hr_payroll")).toEqual(["attendance.all.read"]);
    expect(held("owner")).toContain("hr.staff.read");
    expect(held("medical_superintendent")).toContain("hr.staff.read");
    expect(held("owner")).not.toContain("hr.staff.manage");

    await http().get("/hr/staff").set(hr).expect(200);
    await http().get("/hr/staff").set(reader).expect(200);
    await http().get("/hr/staff").set(admin).expect(403);
    await http().get("/hr/staff").set(nobody).expect(403);
    await join(person(1), reader).expect(403);
    await join(person(1), admin).expect(403);
    await join(person(1), hr).expect(201);
  });

  it("spec #1178 D2: join makes one record, a job row from the joining date, seven joining items and an audit event; Joining before the date, Active from it; a taken code and a shared mobile are refused", async () => {
    const joining = addDays(today, 10);
    const made = keep(await join(person(1, { joiningDate: joining })).expect(201)).body;
    const id = made.id as string;
    expect((await db.select().from(hrStaff)).length).toBe(1);

    const before = await read(id, today);
    expect(before.status).toBe("joining");
    expect(before.job).toMatchObject({ effectiveFrom: joining, employmentType: "permanent", departmentId: deptId, designation: "Staff Nurse" });
    expect(before.probationEndsOn).toBe(addMonths(joining, 6));
    const joiningItems = (before.checklist as { list: string; itemKey: string; status: string }[]).filter((c) => c.list === "joining");
    expect(joiningItems.map((c) => c.itemKey).sort()).toEqual(
      ["appointment_letter_signed", "documents", "health_check", "id_card", "induction", "police_verification", "registration_verified"],
    );
    expect(joiningItems.every((c) => c.status === "open")).toBe(true);
    expect((await read(id, joining)).status).toBe("active");
    const joined = await hrEvents("hr.staff_joined");
    expect(joined).toHaveLength(1);
    expect(joined[0]!.payload).toMatchObject({ staffId: id });
    expect(JSON.stringify(joined[0]!.payload)).not.toContain(person(1).mobile!);

    // A taken staff code: another record's, or a login's.
    expect((await join(person(2, { staffCode: "EMP-H1" })).expect(409)).body.code).toBe("staff_code_taken");
    await createUser(db, { username: "has.code", fullName: "Has Code", password: PW, staffCode: "EMP-LOGIN-1" });
    expect((await join(person(3, { staffCode: "EMP-LOGIN-1" })).expect(409)).body.code).toBe("staff_code_taken");

    // A mobile already on a record, or on a login.
    const dup = (await join(person(4, { mobile: `+91 ${person(1).mobile}` })).expect(409)).body;
    expect(dup.code).toBe("possible_duplicate");
    expect(dup.matches).toEqual([{ kind: "staff", id, name: "Person 1", staffCode: "EMP-H1" }]);
    const loginId = await mk("phone.login", null);
    await db.update(users).set({ phone: "9811122233" }).where(eq(users.id, loginId));
    const dup2 = (await join(person(5, { mobile: "9811122233" })).expect(409)).body;
    expect(dup2.matches).toEqual([expect.objectContaining({ kind: "login", id: loginId, name: "Name phone.login" })]);
    await join(person(5, { mobile: "9811122233", confirmDistinct: true })).expect(201);
    expect((await db.select().from(hrStaff)).length).toBe(2);
  });

  it("spec #1178 D3: a record needing a login waits on Admin → Users; creating the login with hrStaffId uses the record's staff code and links both; a second login is refused already_linked", async () => {
    const id = (await join(person(1, { needsLogin: true })).expect(201)).body.id as string;
    await join(person(2, { needsLogin: false })).expect(201);
    await http().get("/admin/users/waiting-for-login").set(nobody).expect(403);
    const waiting = keep(await http().get("/admin/users/waiting-for-login").set(admin).expect(200)).body.rows as { hrStaffId: string; staffCode: string }[];
    expect(waiting.map((r) => r.hrStaffId)).toEqual([id]);
    expect(waiting[0]).toMatchObject({ staffCode: "EMP-H1", fullName: "Person 1" });

    const userId = await loginFor(id, "person.one");
    const login = (await db.select().from(users).where(eq(users.id, userId)))[0]!;
    expect(login.staffCode).toBe("EMP-H1");
    expect((await db.select().from(hrStaff).where(eq(hrStaff.id, id)))[0]!.userId).toBe(userId);
    expect((await read(id)).links.login).toMatchObject({ userId, username: "person.one", active: true });
    expect((await http().get("/admin/users/waiting-for-login").set(admin).expect(200)).body.rows).toEqual([]);
    expect(await hrEvents("hr.login_linked")).toHaveLength(1);

    const again = await http().post("/admin/users").set(admin).send({ username: "person.one.b", fullName: "Person One", password: STRONG, hrStaffId: id }).expect(409);
    expect(again.body.code).toBe("already_linked");
    expect(await db.select().from(users).where(eq(users.username, "person.one.b"))).toHaveLength(0);
    await http().post("/admin/users").set(admin).send({ username: "nobody.x", fullName: "X", password: STRONG, hrStaffId: "no-such-record" }).expect(404);
  });

  it("spec #1178 D4: a machine pin links to a record, machine people with the same mobile are suggested, a pin on another record is refused pin_taken, and the link is audited", async () => {
    const p1 = person(1);
    await db.insert(attStaff).values([
      { pin: "701", name: "Machine Match", dept: "General Medicine", mobile: p1.mobile, status: "active" },
      { pin: "702", name: "Machine Other", dept: "General Medicine", mobile: "9700000002", status: "active" },
    ]);
    const id = (await join(p1).expect(201)).body.id as string;
    const other = (await join(person(2)).expect(201)).body.id as string;
    const rec = await read(id);
    expect((rec.suggestions as { pin: string }[]).map((s) => s.pin)).toEqual(["701"]);
    expect(rec.links.attendancePin).toBeNull();

    keep(await http().put(`/hr/staff/${id}/attendance-pin`).set(hr).send({ pin: "701" }).expect(200));
    expect((await read(id)).links).toMatchObject({ attendancePin: "701", machine: { pin: "701", name: "Machine Match" } });
    expect((await http().put(`/hr/staff/${other}/attendance-pin`).set(hr).send({ pin: "701" }).expect(409)).body.code).toBe("pin_taken");
    await http().put(`/hr/staff/${other}/attendance-pin`).set(reader).send({ pin: "702" }).expect(403);
    const ev = await hrEvents("hr.attendance_pin_linked");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.payload).toMatchObject({ staffId: id, pin: "701" });
    // HR never writes the machine's copy.
    expect((await db.select().from(attStaff).where(eq(attStaff.pin, "701")))[0]!.userId).toBeNull();
  });

  it("spec #1178 D5: a dated job change shows old values before its date and new ones from it; history is newest first with who, when and why; confirm sets the date; the 30-day probation filter is exact", async () => {
    const id = (await join(person(1)).expect(201)).body.id as string;
    const from = addDays(today, 5);
    keep(await http().post(`/hr/staff/${id}/changes`).set(hr)
      .send({ effectiveFrom: from, reason: "Promoted to ward sister", designation: "Ward Sister", grade: "ward_sister" }).expect(201));
    expect((await read(id, addDays(from, -1))).job).toMatchObject({ designation: "Staff Nurse", grade: "staff_nurse", departmentId: deptId });
    expect((await read(id, from)).job).toMatchObject({ designation: "Ward Sister", grade: "ward_sister", departmentId: deptId, reason: "Promoted to ward sister" });
    expect((await read(id, today)).job.designation).toBe("Staff Nurse");
    await http().post(`/hr/staff/${id}/changes`).set(hr).send({ effectiveFrom: from, designation: "X" }).expect(400);

    const history = keep(await http().get(`/hr/staff/${id}/history`).set(hr).expect(200)).body.items as { kind: string; at: string; who: { userId: string; name: string } | null; why: string | null; effectiveFrom?: string }[];
    expect(history.length).toBeGreaterThanOrEqual(2);
    expect(history[0]).toMatchObject({ kind: "job_changed", effectiveFrom: from, why: "Promoted to ward sister", who: { userId: hrId, name: "Name hr.head" } });
    expect(history.some((h) => h.kind === "joined")).toBe(true);
    const ats = history.map((h) => h.at);
    expect([...ats].sort().reverse()).toEqual(ats);

    keep(await http().post(`/hr/staff/${id}/confirm`).set(hr).send({ confirmedOn: today }).expect(200));
    expect((await read(id)).confirmedOn).toBe(today);

    const mkProb = async (n: number, ends: string, confirm = false) => {
      const sid = (await join(person(n, { probationEndsOn: ends })).expect(201)).body.id as string;
      if (confirm) await http().post(`/hr/staff/${sid}/confirm`).set(hr).send({ confirmedOn: today }).expect(200);
      return sid;
    };
    const inWindow = await mkProb(10, addDays(today, 10));
    const edge = await mkProb(11, addDays(today, 30));
    await mkProb(12, addDays(today, 31));
    await mkProb(13, addDays(today, -5));
    await mkProb(14, addDays(today, 20), true);
    const rows = keep(await http().get("/hr/staff?probationDueDays=30").set(hr).expect(200)).body.rows as { id: string }[];
    expect(rows.map((r) => r.id).sort()).toEqual([inWindow, edge].sort());
  });

  /** Duties for `userId` in a published period of the department: at `dates`, 08:00–20:00 IST, plus one draft duty that is not effective. */
  async function duties(userId: string, dates: string[]): Promise<void> {
    const period = newId();
    await db.insert(rosterPeriods).values({
      id: period, scopeType: "department", scopeId: deptId, departmentId: deptId, title: "Duties", version: 1, status: "published",
      startsAt: istMidnight(addDays(today, -1)), endsAt: istMidnight(addDays(today, 30)), coversPositions: ["unit_sr"],
      publishedAt: new Date(), publishedBy: "t", contentHash: "h", createdBy: "t", updatedBy: "t",
    });
    const row = (date: string, effective: boolean) => ({
      id: newId(), periodId: period, userId, positionKey: "unit_sr", startsAt: new Date(`${date}T08:00:00+05:30`), endsAt: new Date(`${date}T20:00:00+05:30`),
      departmentId: deptId, coverScope: "department", effective, lineageId: newId(), proposedByActorId: "t", createdBy: "t", updatedBy: "t",
    });
    await db.insert(rosterAssignments).values([...dates.map((d) => row(d, true)), row(addDays(today, 9), false)]);
  }

  it("spec #1178 D6: notice moves the record to On notice with seven exit items, and the department's roster publishers get ONE notice listing the published duties after the last working day, with no reason", async () => {
    const publisher = await mk("dept.publisher", "dept_rota", ["roster.periods.publish"], { departmentId: deptId });
    const elsewhere = await mk("other.publisher", "dept_rota", [], { departmentId: otherDeptId });
    const id = (await join(person(1)).expect(201)).body.id as string;
    const userId = await loginFor(id, "leaver.one");
    const lwd = addDays(today, 1);
    await duties(userId, [lwd, addDays(lwd, 2), addDays(lwd, 3)]);

    const rec = keep(await http().post(`/hr/staff/${id}/notice`).set(hr).send({ lastWorkingDay: lwd, exitReason: "resigned" }).expect(200)).body;
    expect(rec).toMatchObject({ status: "on_notice", lastWorkingDay: lwd, exitReason: "resigned", noticeGivenOn: today });
    const exitItems = (rec.checklist as { list: string; itemKey: string }[]).filter((c) => c.list === "exit").map((c) => c.itemKey).sort();
    expect(exitItems).toEqual(["canteen_cleared", "exit_conversation", "hostel_cleared", "id_card_returned", "library_cleared", "stores_items_returned", "uniforms_returned"]);

    const told = await db.select().from(alerts).where(eq(alerts.userId, publisher));
    expect(told).toHaveLength(1);
    const words = `${told[0]!.title} ${told[0]!.body}`;
    expect(words).toContain("Person 1");
    expect(words).toContain(shortDate(addDays(lwd, 2)));
    expect(words).toContain(shortDate(addDays(lwd, 3)));
    expect(words).not.toContain(shortDate(addDays(today, 9))); // a draft duty is not a published one
    expect(words.toLowerCase()).not.toMatch(/resign/);
    expect(await db.select().from(alerts).where(eq(alerts.userId, elsewhere))).toHaveLength(0);
    expect(await db.select().from(alerts).where(eq(alerts.userId, userId))).toHaveLength(0);
    const ev = await hrEvents("hr.notice_recorded");
    expect(ev).toHaveLength(1);
    expect(JSON.stringify(ev[0]!.payload)).not.toMatch(/resign/);

    // A machine-only person, no login: nobody is told.
    const machineOnly = (await join(person(2)).expect(201)).body.id as string;
    await http().post(`/hr/staff/${machineOnly}/notice`).set(hr).send({ lastWorkingDay: lwd, exitReason: "retired" }).expect(200);
    expect(await db.select().from(alerts).where(eq(alerts.userId, publisher))).toHaveLength(1);
    await http().post(`/hr/staff/${machineOnly}/notice`).set(reader).send({ lastWorkingDay: lwd, exitReason: "retired" }).expect(403);
  });

  it("spec #1178 D7: after the last working day the exit job sets Left, closes the login, its sessions and phones, ends roster places from the next day and audits; exit-now does the same at once; neither waits for the checklist", async () => {
    const id = (await join(person(1)).expect(201)).body.id as string;
    const userId = await loginFor(id, "leaver.two");
    await token("leaver.two", STRONG);
    await db.insert(authDevices).values({ id: newId(), userId, deviceId: "dev-1", model: "Phone", pushToken: "push-tok" });
    const team = (await teamByCode(db, "MED-U1"))!.id;
    const place = newId();
    await db.insert(rosterTeamMemberships).values({
      id: place, teamId: team, userId, positionKey: "unit_sr", grade: "senior_resident", roleInTeam: "senior_resident",
      startsAt: new Date("2026-01-01T00:00:00+05:30"), createdBy: "t", updatedBy: "t",
    });
    const lwd = today;
    await http().post(`/hr/staff/${id}/notice`).set(hr).send({ lastWorkingDay: lwd, exitReason: "resigned" }).expect(200);

    // On the last working day itself nothing closes.
    await closeAccessDue(db, new Date());
    expect((await read(id)).status).toBe("on_notice");
    expect((await db.select().from(users).where(eq(users.id, userId)))[0]!.active).toBe(true);

    const after = new Date(istMidnight(addDays(lwd, 1)).getTime() + 60_000);
    await closeAccessDue(db, after);
    const rec = await read(id);
    expect(rec.status).toBe("left");
    expect(rec.leftAt).not.toBeNull();
    expect((rec.checklist as { status: string }[]).some((c) => c.status === "open")).toBe(true);
    expect((await db.select().from(users).where(eq(users.id, userId)))[0]!.active).toBe(false);
    const live = (await db.select().from(authSessions).where(eq(authSessions.userId, userId))).filter((s) => s.revokedAt === null);
    expect(live).toHaveLength(0);
    expect((await db.select().from(authDevices).where(eq(authDevices.userId, userId))).every((d) => d.pushToken === null)).toBe(true);
    const ended = (await db.select().from(rosterTeamMemberships).where(eq(rosterTeamMemberships.id, place)))[0]!;
    expect(ended.endsAt?.toISOString()).toBe(istMidnight(addDays(lwd, 1)).toISOString());
    const left = await hrEvents("hr.staff_left");
    expect(left).toHaveLength(1);
    expect(left[0]!.payload).toMatchObject({ staffId: id, userId });
    await http().post("/auth/login").send({ username: "leaver.two", password: STRONG }).expect(401);
    // A second run changes nothing.
    await closeAccessDue(db, after);
    expect(await hrEvents("hr.staff_left")).toHaveLength(1);

    // Exit now: death, at once.
    const id2 = (await join(person(2)).expect(201)).body.id as string;
    const user2 = await loginFor(id2, "leaver.three");
    await http().post(`/hr/staff/${id2}/exit-now`).set(hr).send({ exitReason: "death", lastWorkingDay: addDays(today, 1) }).expect(400);
    await http().post(`/hr/staff/${id2}/exit-now`).set(hr).send({ exitReason: "resigned", lastWorkingDay: today }).expect(400);
    const now2 = keep(await http().post(`/hr/staff/${id2}/exit-now`).set(hr).send({ exitReason: "death", lastWorkingDay: today }).expect(200)).body;
    expect(now2).toMatchObject({ status: "left", exitReason: "death" });
    expect((await db.select().from(users).where(eq(users.id, user2)))[0]!.active).toBe(false);
    await http().post("/auth/login").send({ username: "leaver.three", password: STRONG }).expect(401);
    const id3 = (await join(person(3)).expect(201)).body.id as string;
    expect((await http().post(`/hr/staff/${id3}/exit-now`).set(hr).send({ exitReason: "dismissal", lastWorkingDay: addDays(today, -2) }).expect(200)).body.exitReason).toBe("dismissed");
    expect(await hrEvents("hr.staff_left")).toHaveLength(3);
  });

  it("spec #1178 D8: import proposes one record per active login and per active machine person (a linked pair once), applies them as To confirm, and a second apply creates none", async () => {
    const a = await mk("login.a", null);
    await db.update(users).set({ phone: "9822200001", staffCode: "EMP-A1" }).where(eq(users.id, a));
    const inactive = await mk("login.inactive", null);
    await db.update(users).set({ active: false }).where(eq(users.id, inactive));
    const c = await mk("login.c", null);
    await db.insert(attStaff).values([
      { pin: "801", name: "Pair A", dept: "General Medicine", mobile: "9822200001", status: "active", userId: a, linkSource: "mobile", linkedAt: new Date() },
      { pin: "802", name: "Machine Only", dept: "general medicine", mobile: "9822200002", status: "active", joiningDate: "2020-01-15" },
      { pin: "803", name: "Machine Gone", dept: "General Medicine", mobile: "9822200003", status: "inactive" },
    ]);
    const activeLogins = (await db.select({ id: users.id }).from(users).where(eq(users.active, true))).length;

    await http().post("/hr/staff/import").set(reader).send({ dryRun: true }).expect(403);
    const dry = keep(await http().post("/hr/staff/import").set(hr).send({ dryRun: true }).expect(200)).body;
    type Proposed = { userId: string | null; pin: string | null; staffCode: string; fullName: string; departmentId: string | null; joiningDate: string; employmentType: string };
    const proposed = dry.proposed as Proposed[];
    expect(proposed).toHaveLength(activeLogins + 1);
    expect(dry.counts.total).toBe(activeLogins + 1);
    expect(proposed.filter((p) => p.userId === a)).toEqual([expect.objectContaining({ pin: "801", staffCode: "EMP-A1" })]);
    expect(proposed.find((p) => p.pin === "802")).toMatchObject({ userId: null, staffCode: "M-802", departmentId: deptId, joiningDate: "2020-01-15", employmentType: "to_confirm" });
    expect(proposed.some((p) => p.userId === c)).toBe(true);
    expect(proposed.some((p) => p.userId === inactive || p.pin === "803")).toBe(false);
    expect(await db.select().from(hrStaff)).toHaveLength(0);

    const applied = keep(await http().post("/hr/staff/import").set(hr).send({ dryRun: false }).expect(200)).body;
    expect(applied.created).toBe(activeLogins + 1);
    const rows = keep(await http().get("/hr/staff?toConfirm=true").set(hr).expect(200)).body.rows as { id: string; employmentType: string }[];
    expect(rows).toHaveLength(activeLogins + 1);
    expect(rows.every((r) => r.employmentType === "to_confirm")).toBe(true);
    const again = await http().post("/hr/staff/import").set(hr).send({ dryRun: false }).expect(200);
    expect(again.body.created).toBe(0);
    expect(await db.select().from(hrStaff)).toHaveLength(activeLogins + 1);
  });

  it("spec #1178 D9: no reply carries an Aadhaar hash; contact fields reach hr.staff.read holders only — the login task shows the administrator a name, a code, a department and four digits", async () => {
    const id = (await join(person(1, {
      needsLogin: true, email: "p1@example.org", dateOfBirth: "1990-04-02", emergencyName: "Kin Person", emergencyPhone: "9899999999", gender: "female",
    })).expect(201)).body.id as string;
    await db.update(users).set({ aadhaarHash: HASH }).where(inArray(users.username, ["hr.head", "users.admin"]));
    await db.insert(attStaff).values({ pin: "901", name: "Hash Person", dept: "General Medicine", mobile: person(1).mobile, aadhaarHash: HASH, status: "active" });

    const waiting = keep(await http().get("/admin/users/waiting-for-login").set(admin).expect(200)).body.rows as Record<string, unknown>[];
    expect(waiting).toHaveLength(1);
    expect(Object.keys(waiting[0]!).sort()).toEqual(["departmentName", "fullName", "hrStaffId", "mobileLast4", "staffCode"]);
    expect(waiting[0]!.mobileLast4).toBe(person(1).mobile!.slice(-4));
    const adminText = JSON.stringify(waiting);
    for (const secret of [person(1).mobile!, "p1@example.org", "1990-04-02", "Kin Person", "9899999999"]) expect(adminText).not.toContain(secret);
    await http().get(`/hr/staff/${id}`).set(admin).expect(403);
    await http().get(`/hr/staff/${id}/history`).set(admin).expect(403);

    const rec = await read(id);
    expect(rec).toMatchObject({ mobile: person(1).mobile, email: "p1@example.org", dateOfBirth: "1990-04-02", emergencyName: "Kin Person" });
    keep(await http().get("/hr/staff").set(reader).expect(200));
    keep(await http().get(`/hr/staff/${id}/history`).set(hr).expect(200));
    keep(await http().post("/hr/staff/import").set(hr).send({ dryRun: true }).expect(200));
    keep(await http().put(`/hr/staff/${id}/attendance-pin`).set(hr).send({ pin: "901" }).expect(200));
    keep(await http().get(`/hr/staff/${id}`).set(reader).expect(200));
    expect(replies.length).toBeGreaterThanOrEqual(7);
    for (const r of replies) expect(r).not.toContain(HASH);
    expect(keysOf(rec)).not.toContain("aadhaarHash");
  });
});

function keysOf(o: Record<string, unknown>): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (v === null || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) { out.push(k); walk(x); }
  };
  walk(o);
  return out;
}

