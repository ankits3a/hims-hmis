import { Test } from "@nestjs/testing";
import request from "supertest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { attLeaves, attPunches, attStaff, events, roles, users } from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { createUser } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest, syncAttendance } from "..";
import { forgetAttendanceSecrets } from "../secrets";
import { istDate } from "../ist";
import { STUB_AADHAAR_KEY, STUB_API_KEY, STUB_WEBHOOK_SECRET, createBioattendStub } from "../../../../scripts/bioattend-stub";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";
import type { BioattendStub } from "../../../../scripts/bioattend-stub";

/**
 * SPEC #1161 — MAP ATTENDANCE FROM THE USERS DRAWER, AND A TODAY COLUMN ON ADMIN → USERS.
 *
 * Against the test double's fixture (`scripts/bioattend-stub.ts`): thirty people, pin 328 has left,
 * pins 320 and 321 share one mobile. No date is pinned: "today" is the real IST date, and every
 * punch a test relies on is written by the test itself.
 */
const PW = "s3cret-pass";
const ENV_KEYS = ["HMIS_BIOATTEND_API_KEY_FILE", "HMIS_BIOATTEND_WEBHOOK_SECRET_FILE", "HMIS_BIOATTEND_AADHAAR_KEY_FILE", "ATTENDANCE_SYNC_ENABLED", "BIOATTEND_BASE_URL", "DATABASE_URL"] as const;
const REASON = "Same person; the machine holds an old number";

describe("attendance mapping from the Users drawer (spec #1161)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let dir: string;
  let stub: BioattendStub;
  let base: string;
  let app: NestExpressApplication;
  const saved: Record<string, string | undefined> = {};
  const registry = new ModuleRegistry();
  registry.install(authManifest);
  registry.install(attendanceManifest);
  const secretFile = (name: string): string => join(dir, name);
  const syncNow = () => syncAttendance(db, { baseUrl: base, syncEnabled: true, selfShowsTimes: false, apiKeyFile: secretFile("api-key.txt"), webhookSecretFile: null, aadhaarKeyFile: null }, new Date(), { sleep: async () => {} });

  beforeAll(async () => {
    ({ db, teardown } = await setupTestDb());
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    dir = mkdtempSync(join(tmpdir(), "hmis-att-map-"));
    const workerUrl = new URL(requireEnv("TEST_DATABASE_URL"));
    workerUrl.pathname = `${workerUrl.pathname}_${process.env.JEST_WORKER_ID ?? "1"}`;
    process.env.DATABASE_URL = workerUrl.toString();
    process.env.HMIS_BIOATTEND_API_KEY_FILE = secretFile("api-key.txt");
    process.env.HMIS_BIOATTEND_WEBHOOK_SECRET_FILE = secretFile("webhook-secret.txt");
    process.env.HMIS_BIOATTEND_AADHAAR_KEY_FILE = secretFile("aadhaar-key.txt");
    stub = createBioattendStub({ today: istDate(new Date()) });
    base = await stub.listen(0);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app);
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    await stub.close();
    rmSync(dir, { recursive: true, force: true });
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    await teardown();
  });

  const http = (): ReturnType<typeof request> => request(app.getHttpServer());
  const token = async (username: string): Promise<{ Authorization: string }> =>
    ({ Authorization: `Bearer ${(await http().post("/auth/login").send({ username, password: PW }).expect(201)).body.token as string}` });
  const mobileOf = (pin: string): string => stub.fixture.staff.find((s) => s.pin === pin)!.mobile!;

  async function mk(username: string, fullName: string, set: { phone?: string; permissions?: string[] } = {}): Promise<string> {
    const { id } = await createUser(db, { username, fullName, password: PW });
    // Straight to the row, NOT through the identity route, so the automatic link does not run.
    if (set.phone !== undefined) await db.update(users).set({ phone: set.phone }).where(eq(users.id, id));
    if (set.permissions !== undefined) {
      const roleKey = `role_${username.replace(/\W/g, "_")}`;
      await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
      for (const p of set.permissions) await grantPermissionToRole(db, registry, roleKey, p);
      await assignRole(db, { userId: id, roleKey, scopeType: "hospital" });
    }
    return id;
  }

  /** Today's punches for a pin, replaced by exactly these times (`HH:MM:SS`), each at `device`. */
  let nextId = 900_000;
  async function punchesToday(pin: string, times: string[], device = "OPD"): Promise<void> {
    const today = istDate(new Date());
    await db.delete(attPunches).where(and(eq(attPunches.pin, pin), eq(attPunches.day, today)));
    for (const t of times) {
      nextId += 1;
      await db.insert(attPunches).values({ id: nextId, pin, ts: `${today} ${t}`, day: today, direction: "in", verify: "face", device, origin: "device", receivedVia: "pull" });
    }
  }

  const map = (body: Record<string, unknown>) => http().post("/admin/users/attendance-links").set(admin).send(body);

  let admin: { Authorization: string };
  let adminId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    writeFileSync(secretFile("api-key.txt"), `${STUB_API_KEY}\n`);
    writeFileSync(secretFile("webhook-secret.txt"), `${STUB_WEBHOOK_SECRET}\n`);
    writeFileSync(secretFile("aadhaar-key.txt"), `${STUB_AADHAAR_KEY}\n`);
    forgetAttendanceSecrets();
    adminId = await mk("root_admin", "Root Admin", { permissions: ["auth.users.manage"] });
    const out = await syncNow();
    if (!out.ran || out.refused) throw new Error(`the pull did not run: ${JSON.stringify(out)}`);
    admin = await token("root_admin");
  });

  it("spec #1161 D1: the Map panel's search returns department, post, pin, active or left, joining date, and the last punch's machine and date", async () => {
    const login = await mk("new.clerk", "New Clerk");
    const today = istDate(new Date());
    await punchesToday("314", ["07:10:00", "23:59:00"], "Main Gate");
    const res = await http().get(`/admin/users/attendance-links/for/${login}?q=${encodeURIComponent(stub.fixture.staff.find((s) => s.pin === "314")!.name)}`).set(admin).expect(200);
    const hit = (res.body.people as { pin: string }[]).find((p) => p.pin === "314");
    const fx = stub.fixture.staff.find((s) => s.pin === "314")!;
    expect(hit).toEqual({
      pin: "314", name: fx.name, dept: fx.dept, post: fx.post, status: "active", joiningDate: fx.joining_date,
      lastPunch: { device: "Main Gate", day: today }, match: null, last4: null, login: null, needsAttention: null,
    });
    // The person who left is still found, and says so.
    const left = await http().get(`/admin/users/attendance-links/for/${login}?q=328`).set(admin).expect(200);
    expect((left.body.people as { pin: string; status: string }[]).find((p) => p.pin === "328")?.status).toBe("left");
    expect(res.body.login).toEqual({ userId: login, username: "new.clerk", fullName: "New Clerk", linkedPin: null });
    expect(res.body.mapped).toBeNull();
    // No full mobile and no hash in the answer.
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/[0-9a-f]{64}/);
    expect(text.includes(mobileOf("314"))).toBe(false);
  });

  it("spec #1161 D2: a pair that matches by mobile is listed first for that login and maps with no reason asked", async () => {
    const login = await mk("d.nair", "D Nair", { phone: mobileOf("314") });
    const res = await http().get(`/admin/users/attendance-links/for/${login}`).set(admin).expect(200);
    expect(res.body.people[0]).toMatchObject({ pin: "314", match: "mobile", last4: mobileOf("314").slice(-4) });
    const done = await map({ pin: "314", userId: login }).expect(200);
    expect([done.body.pin, done.body.userId, done.body.source]).toEqual(["314", login, "mobile"]);
    expect((await db.select().from(attStaff).where(eq(attStaff.pin, "314")))[0]).toMatchObject({ userId: login, linkSource: "mobile" });
    const after = await http().get(`/admin/users/attendance-links/for/${login}`).set(admin).expect(200);
    expect(after.body.login.linkedPin).toBe("314");
    expect(after.body.mapped).toMatchObject({ pin: "314", login: { userId: login, source: "mobile" } });
  });

  it("spec #1161 D3: a pair that does not match is refused without a reason; with a reason it maps with source hand, and the event names the administrator and the reason", async () => {
    const bare = await mk("new.clerk", "New Clerk");
    expect([(await map({ pin: "314", userId: bare })).status, (await map({ pin: "314", userId: bare })).body]).toEqual([409, { code: "no_match" }]);
    expect((await map({ pin: "314", userId: bare, reason: "too short" })).body).toEqual({ code: "bad_body" });
    expect((await map({ pin: "314", userId: bare, reason: `real number is ${mobileOf("314")}` })).body).toEqual({ code: "reason_has_number" });
    expect((await db.select().from(attStaff).where(eq(attStaff.pin, "314")))[0]!.userId).toBeNull();

    const done = await map({ pin: "314", userId: bare, reason: REASON }).expect(200);
    expect([done.body.pin, done.body.userId, done.body.source]).toEqual(["314", bare, "hand"]);
    expect((await db.select().from(attStaff).where(eq(attStaff.pin, "314")))[0]).toMatchObject({ userId: bare, linkSource: "hand" });
    const ev = (await db.select().from(events).where(eq(events.name, "attendance.person_linked"))).filter((e) => (e.payload as { pin: string }).pin === "314");
    expect(ev.map((e) => [e.actorType, e.actorId, e.payload])).toEqual([["user", adminId, { pin: "314", userId: bare, source: "hand", reason: REASON }]]);
    // The Users screen's word for the login is "linked".
    const ids = (await http().get("/admin/users/identity").set(admin).expect(200)).body.users as { userId: string; attendance: string }[];
    expect(ids.find((u) => u.userId === bare)?.attendance).toBe("linked");
  });

  it("spec #1161 D4: a machine person mapped elsewhere, or a login already mapped, is refused with or without a reason", async () => {
    const first = await mk("first.one", "First One");
    const second = await mk("second.one", "Second One");
    await map({ pin: "314", userId: first, reason: REASON }).expect(200);
    expect((await map({ pin: "314", userId: second, reason: REASON })).body).toEqual({ code: "person_linked" });
    expect((await map({ pin: "315", userId: first, reason: REASON })).body).toEqual({ code: "login_linked" });
    expect((await map({ pin: "315", userId: first })).body).toEqual({ code: "login_linked" });
    // Unmap first, then the other login maps.
    await http().post("/admin/users/attendance-links/314/unlink").set(admin).send({ reason: "Mapped to the wrong login" }).expect(200);
    const ev = await db.select().from(events).where(eq(events.name, "attendance.person_unlinked"));
    expect((ev[0]!.payload as { source: string }).source).toBe("hand");
    expect((await map({ pin: "314", userId: second, reason: REASON })).body.source).toBe("hand");
  });

  it("spec #1161 D5: a sync run after a mapping by hand leaves the mapping unchanged", async () => {
    const hand = await mk("hand.mapped", "Hand Mapped");
    await map({ pin: "314", userId: hand, reason: REASON }).expect(200);
    // Tempt the automatic rule both ways: the hand-mapped login now holds ANOTHER person's mobile,
    // and a second login holds the hand-mapped person's own mobile.
    await db.update(users).set({ phone: mobileOf("315") }).where(eq(users.id, hand));
    const other = await mk("other.login", "Other Login", { phone: mobileOf("314") });
    const out = await syncNow();
    expect(out.ran).toBe(true);
    const rows = await db.select({ pin: attStaff.pin, userId: attStaff.userId, source: attStaff.linkSource }).from(attStaff);
    expect(rows.find((r) => r.pin === "314")).toEqual({ pin: "314", userId: hand, source: "hand" });
    expect(rows.find((r) => r.pin === "315")?.userId).toBeNull();
    expect(rows.some((r) => r.userId === other)).toBe(false);
  });

  it("spec #1161 D6: attendance.all.read sees today's word per mapped login; auth.users.manage alone sees only the mapping state and no day status", async () => {
    const watcherId = await mk("owner.view", "Owner View", { permissions: ["auth.users.manage", "attendance.all.read"] });
    const watcher = await token("owner.view");
    const today = istDate(new Date());
    const inNow = await mk("in.now", "In Now");
    const outNow = await mk("out.now", "Out Now");
    const notIn = await mk("not.in", "Not In");
    const onLeave = await mk("on.leave", "On Leave");
    const unmapped = await mk("unmapped", "Unmapped");
    for (const [pin, id] of [["301", inNow], ["302", outNow], ["303", notIn], ["304", onLeave]] as const) await map({ pin, userId: id, reason: REASON }).expect(200);
    await punchesToday("301", ["09:05:00"]);
    await punchesToday("302", ["08:50:00", "17:02:00"]);
    await punchesToday("303", []);
    await punchesToday("304", []);
    await db.insert(attLeaves).values({ pin: "304", date: today, reason: "Personal" }).onConflictDoNothing();

    const full = (await http().get("/admin/users/identity").set(watcher).expect(200)).body as { todayShown: boolean; users: { userId: string; attendance: string; today?: unknown }[] };
    expect(full.todayShown).toBe(true);
    const of = (id: string) => full.users.find((u) => u.userId === id)!;
    expect(of(inNow).today).toEqual({ word: "in", firstIn: "09:05", lastOut: null });
    expect(of(outNow).today).toEqual({ word: "out", firstIn: "08:50", lastOut: "17:02" });
    expect(of(onLeave).today).toEqual({ word: "leave", firstIn: null, lastOut: null });
    expect(["not_in", "off"]).toContain((of(notIn).today as { word: string }).word);
    expect(of(unmapped)).toMatchObject({ attendance: "not_linked" });
    expect(of(unmapped).today).toBeUndefined();
    expect(of(watcherId).today).toBeUndefined();

    const plain = (await http().get("/admin/users/identity").set(admin).expect(200)).body as { todayShown: boolean; users: { userId: string; attendance: string }[] };
    expect(plain.todayShown).toBe(false);
    expect(plain.users.find((u) => u.userId === inNow)?.attendance).toBe("linked");
    const text = JSON.stringify(plain);
    expect(text).not.toContain("\"today\"");
    expect(text).not.toContain("09:05");
  });

  it("spec #1161 D9: before mapping, /attendance/me answers not linked; after a mapping by hand it answers linked with today", async () => {
    await mk("app.user", "App User");
    const me = await token("app.user");
    const before = await http().get("/attendance/me").set(me).expect(200);
    expect(before.body.linked).toBe(false);
    const id = (await db.select({ id: users.id }).from(users).where(eq(users.username, "app.user")))[0]!.id;
    await map({ pin: "314", userId: id, reason: REASON }).expect(200);
    const after = await http().get("/attendance/me").set(me).expect(200);
    expect(after.body.linked).toBe(true);
    expect(after.body.person.pin).toBe("314");
    expect(after.body.today.date).toBe(istDate(new Date()));
  });
});
