import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import { roles } from "../../../kernel/db/schema";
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
 * SPEC #1205 D2 — `GET /hr/me/health` answers the caller's OWN due dates and nothing else: no titre value,
 * no result, no exposure kind or source, nobody else's dates. A login with no staff record reads
 * `{ linked: false }`.
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date `today`
 * moved by whole days or months, and the read passes that date as `asOf`. Exposure times are on past days.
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
const istAt = (date: string, hhmm: string): string => new Date(`${date}T${hhmm}:00+05:30`).toISOString();

type Auth = { Authorization: string };

describe("HR follow-up: a person's own health due dates (spec #1205 D2)", () => {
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

  async function mk(username: string, roleKey: string | null, permissions: string[] = []): Promise<string> {
    const { id } = await createUser(db, { username, fullName: username, password: PW });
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
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    await mk("hr.head", "hr_head", ["hr.staff.read", "hr.staff.manage"]);
    await mk("staff.doctor", "staff_health_doctor", ["hr.occhealth.manage"]);
    await mk("users.admin", "users_admin_only", ["auth.users.manage"]);
    await mk("no.one", null);
    hr = await token("hr.head");
    doc = await token("staff.doctor");
    admin = await token("users.admin");
    nobody = await token("no.one");
  });

  const joiningDate = addDays(today, -800);
  async function withLogin(n: number): Promise<{ id: string; auth: Auth }> {
    const id = (await http().post("/hr/staff").set(hr).send({
      staffCode: `EMP-H${n}`, fullName: `Person ${n}`, joiningDate, employmentType: "permanent",
      departmentId: deptId, designation: "Staff Nurse", grade: "staff_nurse",
    }).expect(201)).body.id as string;
    const username = `person.${n}`;
    const userId = (await http().post("/admin/users").set(admin).send({ username, fullName: username, password: STRONG, hrStaffId: id }).expect(201)).body.id as string;
    await setPassword(db, userId, STRONG, { mustChangePassword: false });
    return { id, auth: await token(username, STRONG) };
  }
  const dose = (staffId: string, d: string, givenOn: string) => http().post(`/hr/occhealth/staff/${staffId}/hepb-doses`).set(doc).send({ dose: d, givenOn }).expect(201);
  const titre = (staffId: string, valueMiu: number, testedOn: string) => http().post(`/hr/occhealth/staff/${staffId}/titres`).set(doc).send({ valueMiu, testedOn }).expect(201);
  const check = (staffId: string, doneOn: string, outcome: string) => http().post(`/hr/occhealth/staff/${staffId}/checks`).set(doc).send({ doneOn, outcome }).expect(201);
  const report = (who: Auth, occurredAt: string, kind: string) =>
    http().post("/hr/exposures/report").set(who).send({ occurredAt, kind }).expect(201).then((r) => (r.body as { id: string }).id);
  const health = async (who: Auth): Promise<Record<string, unknown>> => (await http().get(`/hr/me/health?asOf=${today}`).set(who).expect(200)).body as Record<string, unknown>;

  it("spec #1205 D2: GET /hr/me/health returns the caller's own due dates and nothing else; a login with no staff record gets {linked:false}", async () => {
    const p = await withLogin(1);
    const q = await withLogin(2);
    const r = await withLogin(3);

    // Person 1: dose 1 twenty days ago (dose 2 due a month on), a low titre, an old needle-stick with its source
    // known and PEP, and a health check "referred" a year ago less three days (next due within the fortnight).
    const d1 = addDays(today, -20);
    await dose(p.id, "1", d1);
    await titre(p.id, 7.5, addDays(today, -5));
    const old = addDays(today, -50);
    const exposureId = await report(p.auth, istAt(old, "10:00"), "needle_stick");
    await http().post(`/hr/occhealth/exposures/${exposureId}`).set(doc).send({ sourceKnown: true, pepStartedAt: istAt(old, "11:00") }).expect(200);
    const checkedOn = addDays(addMonths(today, -12), 3);
    await check(p.id, checkedOn, "referred");

    // Person 2: their own dose and exposure — never in person 1's reply.
    await dose(q.id, "1", addDays(today, -27));
    await report(q.auth, istAt(addDays(today, -45), "09:00"), "splash");

    // Person 3: a finished series, the titre due a month after dose 3; checked recently (nothing due there).
    const s1 = addDays(today, -220);
    await dose(r.id, "1", s1);
    await dose(r.id, "2", addDays(s1, 31));
    const s3 = addDays(today, -25);
    await dose(r.id, "3", s3);
    await check(r.id, addDays(today, -30), "fit");

    const mine = await health(p.auth);
    expect(mine).toEqual({
      linked: true, asOf: today,
      hepbDoseDueOn: addMonths(d1, 1),
      titreDueOn: null,
      exposureFollowUpsDueOn: [addDays(old, 42)],
      healthCheckDueOn: addMonths(checkedOn, 12),
    });
    // Nothing that reveals a result (whole words: "low" is inside the key name "exposureFollowUpsDueOn"), a value, the kind or the source of an exposure, or who anyone is.
    expect(JSON.stringify(mine)).not.toMatch(/7\.5|needle|splash|referred|\bfit|source|immune|\blow\b|titre_low|pep|status|kind|Person|EMP-|staffId/i);

    expect(await health(r.auth)).toEqual({
      linked: true, asOf: today, hepbDoseDueOn: null, titreDueOn: addMonths(s3, 1), exposureFollowUpsDueOn: [], healthCheckDueOn: null,
    });

    // No staff record: nothing but that.
    expect(await health(nobody)).toEqual({ linked: false });
    // Not signed in: refused.
    await http().get("/hr/me/health").expect(401);
  });
});
