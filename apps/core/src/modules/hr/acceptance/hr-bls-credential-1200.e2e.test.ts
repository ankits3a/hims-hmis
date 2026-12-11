import { Test } from "@nestjs/testing";
import request from "supertest";
import { eq } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import { roles, staffCredentials } from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { createUser } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "../../attendance";
import { holdsCredential, rosterManifest, teamByCode } from "../../roster";
import { hrManifest, seedTrainingCourses } from "..";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1200 — recording a BLS training session also records roster's `bls` credential for each attendee
 * with a login: valid from the session date to the training record's valid-until, not verified, the session
 * id in its reference. Maker and checker still hold: the recorder cannot verify it; another HR login can.
 *
 * Every row is written by the test itself. No date is pinned: the session is held on the real IST date
 * `today` moved back by whole days, and every read passes `asOf`.
 */
const PW = "s3cret-pass";
const STRONG = "Quiet-Ward-Lamp-7391";

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Noon IST on a date, as an instant. */
const istNoon = (date: string): Date => new Date(`${date}T12:00:00+05:30`);
const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

type Auth = { Authorization: string };
type CredView = { id: string; credentialKey: string; reference: string; validFrom: string; validTo: string | null; verifiedAt: string | null; status: string };
type RecordView = { id: string; validUntil: string | null };

describe("HR follow-up: BLS training records the roster BLS credential (spec #1200)", () => {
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

  async function mk(username: string, roleKey: string, permissions: string[] = []): Promise<string> {
    const { id } = await createUser(db, { username, fullName: username, password: PW });
    await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
    for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
    await assignRole(db, { userId: id, roleKey, scopeType: "hospital" });
    return id;
  }

  let hr: Auth;
  let hr2: Auth;
  let admin: Auth;
  let hrId: string;
  let deptId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    await seedTrainingCourses(db);
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    hrId = await mk("hr.head", "hr_head", ["hr.staff.read", "hr.staff.manage"]);
    await mk("hr.second", "hr_head");
    await mk("users.admin", "users_admin_only", ["auth.users.manage"]);
    hr = await token("hr.head");
    hr2 = await token("hr.second");
    admin = await token("users.admin");
  });

  const join = async (n: number): Promise<string> =>
    (await http().post("/hr/staff").set(hr).send({
      staffCode: `EMP-B${n}`, fullName: `Person ${n}`, joiningDate: addDays(today, -800), employmentType: "permanent",
      departmentId: deptId, designation: "Staff Nurse", grade: "staff_nurse",
    }).expect(201)).body.id as string;
  async function withLogin(n: number): Promise<{ id: string; userId: string }> {
    const id = await join(n);
    const userId = (await http().post("/admin/users").set(admin).send({ username: `person.${n}`, fullName: `person.${n}`, password: STRONG, hrStaffId: id }).expect(201)).body.id as string;
    return { id, userId };
  }
  const bls = async (heldOn: string, staffIds: string[]): Promise<{ sessionId: string; records: RecordView[] }> =>
    (await http().post("/hr/training/sessions").set(hr).send({ courseKey: "bls", heldOn, trainerName: "Sister Mary", staffIds }).expect(201)).body as { sessionId: string; records: RecordView[] };
  const creds = async (staffId: string): Promise<CredView[]> =>
    (await http().get(`/hr/staff/${staffId}/credentials?asOf=${today}`).set(hr).expect(200)).body.credentials as CredView[];

  it("spec #1200 D1: a BLS session for a person with a login creates exactly one bls credential, from the session date until the day after the record's valid-until, not verified, the session id in its reference", async () => {
    const p = await withLogin(1);
    const heldOn = addDays(today, -5);
    const { sessionId, records } = await bls(heldOn, [p.id]);
    const validUntil = records[0]!.validUntil;
    expect(validUntil).not.toBeNull();

    const rows = await db.select().from(staffCredentials).where(eq(staffCredentials.userId, p.userId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ credentialKey: "bls", verifiedAt: null, verifiedBy: null, createdBy: hrId });
    expect(rows[0]!.reference).toContain(sessionId);

    const view = (await creds(p.id)).filter((c) => c.credentialKey === "bls");
    expect(view).toHaveLength(1);
    // A credential stores the day it EXPIRES; the training record its last valid day: they lapse together.
    expect(view[0]).toMatchObject({ validFrom: heldOn, validTo: addDays(validUntil!, 1), verifiedAt: null, status: "not_verified" });

    // Roster's own read: still held on the training's valid-until date, no longer the day after.
    expect(await holdsCredential(db, p.userId, "bls", istNoon(validUntil!))).toBe(true);
    expect(await holdsCredential(db, p.userId, "bls", istNoon(addDays(validUntil!, 1)))).toBe(false);
  });

  it("spec #1200 D2: a BLS session for a person without a login saves the training record and creates no credential", async () => {
    const noLogin = await join(2);
    const p = await withLogin(3);
    const { records } = await bls(addDays(today, -2), [noLogin, p.id]);
    expect(records).toHaveLength(2);
    const training = (await http().get(`/hr/staff/${noLogin}/training?asOf=${today}`).set(hr).expect(200)).body as { courses: { courseKey: string; status: string }[] };
    expect(training.courses.find((c) => c.courseKey === "bls")!.status).toBe("done");
    // Only the person with a login holds one.
    const all = await db.select().from(staffCredentials);
    expect(all.map((r) => r.userId)).toEqual([p.userId]);
    expect((await http().get(`/hr/staff/${noLogin}/credentials`).set(hr).expect(200)).body).toMatchObject({ needsLogin: true, credentials: [] });
  });

  it("spec #1200 D3: the person who recorded the session cannot verify that credential (verifier_conflict); another HR login can", async () => {
    const p = await withLogin(4);
    await bls(addDays(today, -1), [p.id]);
    const cred = (await creds(p.id)).find((c) => c.credentialKey === "bls")!;
    expect(cred).toBeDefined();

    const self = await http().post(`/hr/staff/${p.id}/credentials/${cred.id}/verify`).set(hr).expect(409);
    expect(self.body.code).toBe("verifier_conflict");
    const ok = (await http().post(`/hr/staff/${p.id}/credentials/${cred.id}/verify`).set(hr2).expect(200)).body.credentials as CredView[];
    expect(ok.find((c) => c.id === cred.id)!.verifiedAt).not.toBeNull();
  });
});
