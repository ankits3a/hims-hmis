import { Test } from "@nestjs/testing";
import request from "supertest";
import { eq } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import { alerts, events, roles } from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { createUser, setPassword } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "../../attendance";
import { rosterManifest, teamByCode } from "../../roster";
import { hrManifest, seedLeaveRules, seedTrainingCourses } from "..";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1182 — HR-4: My HR. A person reads their own HR record (`GET /hr/me`) and asks HR to correct a
 * detail (`/hr/me/corrections`); HR applies or declines it (`/hr/corrections`).
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date `today`
 * moved by whole days, and every read passes that date as `asOf`.
 */
const PW = "s3cret-pass";
const STRONG = "Quiet-Ward-Lamp-7391";

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

type Me = {
  linked: boolean; fullName?: string; staffCode?: string; designation?: string | null; departmentName?: string | null; mobile?: string | null;
  leave?: { kind: string; balance: number }[];
  credentials?: { credentialKey: string; status: string; daysLeft: number | null }[];
  training?: { courseKey: string; status: string }[];
  warnings?: string[];
};
type MyCorrection = { id: string; field: string; newValue: string; status: string; decisionNote: string | null };
type CorrectionRow = { id: string; staffId: string; staffCode: string; fullName: string; field: string; currentValue: string | null; newValue: string; status: string };

describe("HR-4 My HR (spec #1182)", () => {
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

  async function mk(username: string, roleKey: string | null, permissions: string[] = []): Promise<string> {
    const { id } = await createUser(db, { username, fullName: `Name ${username}`, password: PW });
    if (roleKey !== null) {
      await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
      for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
      await assignRole(db, { userId: id, roleKey, scopeType: "hospital" });
    }
    return id;
  }

  let hr: { Authorization: string };
  let hrUserId: string;
  let hr2: { Authorization: string };
  let reader: { Authorization: string };
  let admin: { Authorization: string };
  let deptId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    await seedLeaveRules(db);
    await seedTrainingCourses(db);
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    hrUserId = await mk("hr.head", "hr_head", ["hr.staff.read", "hr.staff.manage"]);
    await mk("hr.second", "hr_head");
    await mk("hr.reader", "hr_reader_only", ["hr.staff.read"]);
    await mk("users.admin", "users_admin_only", ["auth.users.manage"]);
    hr = await token("hr.head");
    hr2 = await token("hr.second");
    reader = await token("hr.reader");
    admin = await token("users.admin");
  });

  const mobileOf = (n: number): string => `97${String(n).padStart(8, "0")}`;
  async function withLogin(n: number): Promise<{ id: string; userId: string; auth: { Authorization: string } }> {
    const id = (await http().post("/hr/staff").set(hr).send({
      staffCode: `EMP-M${n}`, fullName: `Person ${n}`, joiningDate: addDays(today, -800), employmentType: "permanent",
      departmentId: deptId, designation: "Staff Nurse", grade: "staff_nurse", mobile: mobileOf(n), email: `person${n}@example.org`,
    }).expect(201)).body.id as string;
    const username = `person.${n}`;
    const userId = (await http().post("/admin/users").set(admin).send({ username, fullName: username, password: STRONG, hrStaffId: id }).expect(201)).body.id as string;
    // A new login must change its password first; the person has done so.
    await setPassword(db, userId, STRONG, { mustChangePassword: false });
    return { id, userId, auth: await token(username, STRONG) };
  }
  const me = async (who: { Authorization: string }): Promise<Me> => (await http().get(`/hr/me?asOf=${today}`).set(who).expect(200)).body as Me;
  const ask = (who: { Authorization: string }, body: Record<string, unknown>) => http().post("/hr/me/corrections").set(who).send(body);
  const mine = async (who: { Authorization: string }): Promise<MyCorrection[]> =>
    ((await http().get("/hr/me/corrections").set(who).expect(200)).body as { items: MyCorrection[] }).items;
  const queue = async (status: string): Promise<CorrectionRow[]> =>
    ((await http().get(`/hr/corrections?status=${status}`).set(hr).expect(200)).body as { items: CorrectionRow[] }).items;

  it("spec #1182 D1: GET /hr/me returns the caller's own record with leave, credentials and training, nobody else's; an unlinked login gets { linked: false }", async () => {
    const p1 = await withLogin(1);
    const p2 = await withLogin(2);
    // A BLS that expires in 20 days, verified by a third login (the holder's own is never "expiring" unverified).
    const cred = (await http().post(`/hr/staff/${p1.id}/credentials`).set(hr)
      .send({ credentialKey: "bls", reference: "BLS/1", validFrom: addDays(today, -300), validTo: addDays(today, 20) }).expect(201)).body.credentials as { id: string }[];
    await http().post(`/hr/staff/${p1.id}/credentials/${cred[0]!.id}/verify`).set(hr2).expect(200);
    // Person 2 has an exit on record: none of it may reach person 1, and person 1's checklist never reaches person 1.
    await http().post(`/hr/staff/${p2.id}/notice`).set(hr).send({ lastWorkingDay: addDays(today, 30), exitReason: "resigned" }).expect((r) => expect(r.status).toBeLessThan(300));

    const own = await me(p1.auth);
    expect(own).toMatchObject({ linked: true, fullName: "Person 1", staffCode: "EMP-M1", designation: "Staff Nurse", mobile: mobileOf(1) });
    expect(own.leave?.map((b) => b.kind)).toEqual(expect.arrayContaining(["EL", "CL"]));
    expect(own.credentials).toEqual([expect.objectContaining({ credentialKey: "bls", status: "expiring", daysLeft: 20 })]);
    // Joined 800 days ago and never trained: induction is overdue.
    expect(own.training).toEqual(expect.arrayContaining([expect.objectContaining({ courseKey: "induction", status: "overdue" })]));
    expect(own.warnings).toEqual(expect.arrayContaining(["BLS expires in 20 days", "Induction overdue"]));

    const text = JSON.stringify(own);
    for (const never of ["Person 2", "EMP-M2", mobileOf(2), "checklist", "exitReason", "noticeGivenOn", "lastWorkingDay", "BLS/1"]) expect(text).not.toContain(never);

    // Person 2 reads their own record, not person 1's.
    const theirs = await me(p2.auth);
    expect(theirs).toMatchObject({ linked: true, fullName: "Person 2", mobile: mobileOf(2) });
    expect(JSON.stringify(theirs)).not.toContain("exitReason");
    expect(JSON.stringify(theirs)).not.toContain("resigned");

    // A login with no staff record: linked false, nothing else.
    expect(await me(admin)).toEqual({ linked: false });
  });

  it("spec #1182 D2: a mobile correction is stored open; HR applying it changes the record and writes the audit event; declining with a note leaves the record unchanged", async () => {
    const p1 = await withLogin(1);
    const newMobile = "9876543210";

    // Validated by the rules HR's own edit uses.
    expect((await ask(p1.auth, { field: "mobile", newValue: "12345" }).expect(400)).body.code).toBe("bad_mobile");
    await ask(p1.auth, { field: "email", newValue: "not-an-email" }).expect(400);
    await ask(p1.auth, { field: "aadhaar", newValue: "1234" }).expect(400);

    const opened = (await ask(p1.auth, { field: "mobile", newValue: "98765 43210", note: "New SIM" }).expect(201)).body as MyCorrection;
    expect(opened).toMatchObject({ field: "mobile", newValue: newMobile, status: "open" });
    // One open request per person and field.
    expect((await ask(p1.auth, { field: "mobile", newValue: "9876500000" }).expect(409)).body.code).toBe("request_open");

    // HR's list: name, code, field, current and new value. Not for a reader, not for the person.
    await http().get("/hr/corrections?status=open").set(reader).expect(403);
    await http().get("/hr/corrections?status=open").set(p1.auth).expect(403);
    expect(await queue("open")).toEqual([expect.objectContaining({
      id: opened.id, staffId: p1.id, staffCode: "EMP-M1", fullName: "Person 1", field: "mobile", currentValue: mobileOf(1), newValue: newMobile, status: "open",
    })]);

    await http().post(`/hr/corrections/${opened.id}/apply`).set(reader).expect(403);
    await http().post(`/hr/corrections/${opened.id}/apply`).set(hr).expect(200);
    expect((await http().get(`/hr/staff/${p1.id}?asOf=${today}`).set(hr).expect(200)).body.mobile).toBe(newMobile);
    const changed = (await db.select().from(events).where(eq(events.name, "hr.staff_changed")))
      .filter((e) => (e.payload as { staffId: string }).staffId === p1.id && (e.payload as { kind: string }).kind === "details");
    expect(changed).toHaveLength(1);
    expect(changed[0]!.payload).toMatchObject({ fields: ["mobile"] });
    expect(changed[0]!.actorId).toBe(hrUserId);
    expect((await http().post(`/hr/corrections/${opened.id}/apply`).set(hr).expect(409)).body.code).toBe("not_open");
    expect(await queue("open")).toEqual([]);
    expect((await queue("applied")).map((r) => r.id)).toEqual([opened.id]);

    // Decline: a note is required; the record keeps its email.
    const email = (await ask(p1.auth, { field: "email", newValue: "person1@new.example.org" }).expect(201)).body as MyCorrection;
    await http().post(`/hr/corrections/${email.id}/decline`).set(hr).send({}).expect(400);
    await http().post(`/hr/corrections/${email.id}/decline`).set(reader).send({ note: "Use the hospital email" }).expect(403);
    await http().post(`/hr/corrections/${email.id}/decline`).set(hr).send({ note: "Use the hospital email" }).expect(200);
    expect((await http().get(`/hr/staff/${p1.id}?asOf=${today}`).set(hr).expect(200)).body.email).toBe("person1@example.org");
    expect((await http().post(`/hr/corrections/${email.id}/apply`).set(hr).expect(409)).body.code).toBe("not_open");
  });

  it("spec #1182 D3: the person sees their own requests with status; the decline notice carries no decline note", async () => {
    const p1 = await withLogin(1);
    const p2 = await withLogin(2);
    const note = "Spelling matches the council certificate already";
    const a = (await ask(p1.auth, { field: "mobile", newValue: "9876543210" }).expect(201)).body as MyCorrection;
    const b = (await ask(p1.auth, { field: "full_name", newValue: "Persson One" }).expect(201)).body as MyCorrection;

    // HR is told a request needs them: no field, no value.
    const hrBell = await db.select().from(alerts).where(eq(alerts.userId, hrUserId));
    expect(hrBell.map((r) => r.kind)).toEqual(["hr_correction_request", "hr_correction_request"]);
    for (const r of hrBell) {
      expect(r.title).toBe("A correction request needs you");
      for (const never of ["9876543210", "Persson", "mobile", "full_name", "name"]) expect(`${r.title} ${r.body}`.toLowerCase()).not.toContain(never.toLowerCase());
    }

    await http().post(`/hr/corrections/${a.id}/apply`).set(hr).expect(200);
    await http().post(`/hr/corrections/${b.id}/decline`).set(hr).send({ note }).expect(200);

    const list = await mine(p1.auth);
    expect(list.map((r) => [r.id, r.status])).toEqual([[b.id, "declined"], [a.id, "applied"]]);
    expect(list[0]!.decisionNote).toBe(note);
    expect(await mine(p2.auth)).toEqual([]);
    expect(await mine(admin)).toEqual([]);

    const told = await db.select().from(alerts).where(eq(alerts.userId, p1.userId));
    expect(told.map((r) => r.kind).sort()).toEqual(["hr_correction_decided", "hr_correction_decided"]);
    expect(told.map((r) => r.title).sort()).toEqual(["Your correction request was applied", "Your correction request was not applied"]);
    for (const r of told) expect(`${r.title} ${r.body}`).not.toContain(note);
    // Nor in the audit log: notes and values stay on the row.
    for (const e of await db.select().from(events).where(eq(events.module, "hr"))) {
      expect(JSON.stringify(e.payload)).not.toContain(note);
      expect(JSON.stringify(e.payload)).not.toContain("Persson");
    }
  });
});
