import { Test } from "@nestjs/testing";
import request from "supertest";
import { eq, ne } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import { alerts, events, orgDepartments, roles } from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { createUser, setPassword } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "../../attendance";
import { rosterManifest, teamByCode } from "../../roster";
import { hrManifest, sendCredentialReminders } from "..";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1179 — HR-1: credentials and privileges on the HR staff record, with expiry reminders.
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date
 * `today` moved by whole days or months, and the reminder job is handed an instant built from the
 * credential's own expiry date.
 */
const PW = "s3cret-pass";
const STRONG = "Quiet-Ward-Lamp-7391";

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
/** 07:00 IST of `date`: the reminder job's own hour. */
const sevenIst = (date: string): Date => new Date(`${date}T07:00:00+05:30`);
const longDate = (date: string): string =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

type CredView = { id: string; credentialKey: string; status: string; daysLeft: number | null; verifiedAt: string | null };

describe("HR-1 credentials and privileges (spec #1179)", () => {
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
  let hr2: { Authorization: string };
  let reader: { Authorization: string };
  let admin: { Authorization: string };
  let deptId: string;
  let otherDeptId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    otherDeptId = (await db.select({ id: orgDepartments.id }).from(orgDepartments).where(ne(orgDepartments.id, deptId)).limit(1))[0]!.id;
    await mk("hr.head", "hr_head", ["hr.staff.read", "hr.staff.manage"]);
    await mk("hr.second", "hr_head");
    await mk("hr.reader", "hr_reader_only", ["hr.staff.read"]);
    await mk("users.admin", "users_admin_only", ["auth.users.manage"]);
    hr = await token("hr.head");
    hr2 = await token("hr.second");
    reader = await token("hr.reader");
    admin = await token("users.admin");
  });

  type Join = { staffCode: string; fullName: string; joiningDate: string; employmentType: string; departmentId?: string | null; grade?: string | null; designation?: string | null; mobile?: string };
  const person = (n: number, over: Partial<Join> = {}): Join => ({
    staffCode: `EMP-C${n}`, fullName: `Person ${n}`, joiningDate: addDays(today, -400), employmentType: "permanent",
    mobile: `97${String(n).padStart(8, "0")}`, departmentId: deptId, designation: "Staff Nurse", grade: "staff_nurse", ...over,
  });
  const join = async (b: Join): Promise<string> => (await http().post("/hr/staff").set(hr).send(b).expect(201)).body.id as string;
  async function loginFor(staffId: string, username: string): Promise<string> {
    return (await http().post("/admin/users").set(admin).send({ username, fullName: username, password: STRONG, hrStaffId: staffId }).expect(201)).body.id as string;
  }
  /** A person with a login: the HR record and its login, made the administrator's way. */
  async function withLogin(n: number, over: Partial<Join> = {}): Promise<{ id: string; userId: string; username: string }> {
    const id = await join(person(n, over));
    const username = `person.${n}`;
    return { id, userId: await loginFor(id, username), username };
  }
  const addCred = (staffId: string, body: Record<string, unknown>, who = hr) => http().post(`/hr/staff/${staffId}/credentials`).set(who).send(body);
  const creds = async (staffId: string, asOf?: string): Promise<CredView[]> =>
    (await http().get(`/hr/staff/${staffId}/credentials${asOf === undefined ? "" : `?asOf=${asOf}`}`).set(hr).expect(200)).body.credentials as CredView[];
  const listIds = async (query: string): Promise<string[]> =>
    ((await http().get(`/hr/staff?${query}`).set(hr).expect(200)).body.rows as { id: string }[]).map((r) => r.id).sort();
  const hrEvents = async (name: string) => db.select().from(events).where(eq(events.name, name));

  it("spec #1179 D1: HR adds a credential through the API; the adder and the holder are refused verifier_conflict; a third login with hr.staff.manage verifies it", async () => {
    const holder = await withLogin(1);
    const body = { credentialKey: "nursing_council", reference: "BNRC/44210", validFrom: addDays(today, -300), validTo: addDays(today, 400) };
    await addCred(holder.id, body, reader).expect(403);
    const added = (await addCred(holder.id, body).expect(201)).body;
    const cred = (added.credentials as CredView[]).find((c) => c.credentialKey === "nursing_council")!;
    expect(cred).toMatchObject({ status: "not_verified", verifiedAt: null });
    expect(await hrEvents("hr.credential_recorded")).toHaveLength(1);

    // The adder may not check their own entry.
    const self = await http().post(`/hr/staff/${holder.id}/credentials/${cred.id}/verify`).set(hr).expect(409);
    expect(self.body.code).toBe("verifier_conflict");
    // Nor may the holder, even holding hr.staff.manage.
    await assignRole(db, { userId: holder.userId, roleKey: "hr_head", scopeType: "hospital" });
    await setPassword(db, holder.userId, STRONG, { mustChangePassword: false }); // an administrator's new login must change its password first
    const own = await http().post(`/hr/staff/${holder.id}/credentials/${cred.id}/verify`).set(await token(holder.username, STRONG)).expect(409);
    expect(own.body.code).toBe("verifier_conflict");
    await http().post(`/hr/staff/${holder.id}/credentials/${cred.id}/verify`).set(reader).expect(403);

    const verified = (await http().post(`/hr/staff/${holder.id}/credentials/${cred.id}/verify`).set(hr2).expect(200)).body.credentials as CredView[];
    expect(verified.find((c) => c.id === cred.id)).toMatchObject({ status: "valid" });
    expect(verified.find((c) => c.id === cred.id)!.verifiedAt).not.toBeNull();
    expect(await hrEvents("hr.credential_verified")).toHaveLength(1);

    // A record without a login: the screen says so, and adding is refused.
    const noLogin = await join(person(2));
    expect((await http().get(`/hr/staff/${noLogin}/credentials`).set(reader).expect(200)).body).toMatchObject({ needsLogin: true, credentials: [] });
    expect((await addCred(noLogin, body).expect(409)).body.code).toBe("needs_login");
  });

  it("spec #1179 D2: each credential carries the right status word for a date: Valid, Expires in N days, Expired, Not verified", async () => {
    const p = await withLogin(1);
    const from = addDays(today, -400);
    const add = async (credentialKey: string, validTo: string, verify: boolean): Promise<string> => {
      const list = (await addCred(p.id, { credentialKey, reference: `REF-${credentialKey}`, validFrom: from, validTo }).expect(201)).body.credentials as CredView[];
      const id = list.find((c) => c.credentialKey === credentialKey)!.id;
      if (verify) await http().post(`/hr/staff/${p.id}/credentials/${id}/verify`).set(hr2).expect(200);
      return id;
    };
    const valid = await add("bls", addDays(today, 200), true);
    const expiring = await add("acls", addDays(today, 30), true);
    const expired = await add("nrp", addDays(today, -1), true);
    const unverified = await add("ventilator", addDays(today, 200), false);

    const now = new Map((await creds(p.id, today)).map((c) => [c.id, c]));
    expect(now.get(valid)).toMatchObject({ status: "valid" });
    expect(now.get(expiring)).toMatchObject({ status: "expiring", daysLeft: 30 });
    expect(now.get(expired)).toMatchObject({ status: "expired" });
    expect(now.get(unverified)).toMatchObject({ status: "not_verified" });

    // The same credentials on other dates.
    const later = new Map((await creds(p.id, addDays(today, 30))).map((c) => [c.id, c]));
    expect(later.get(expiring)).toMatchObject({ status: "expired" });
    expect(later.get(valid)).toMatchObject({ status: "valid" });
    const earlier = new Map((await creds(p.id, addDays(today, -100))).map((c) => [c.id, c]));
    expect(earlier.get(expiring)).toMatchObject({ status: "valid" });
    expect(earlier.get(expired)).toMatchObject({ status: "valid", daysLeft: 99 });
    expect((await creds(p.id, addDays(today, -60))).find((c) => c.id === expired)).toMatchObject({ status: "expiring", daysLeft: 59 });

    // The list filters read the same words.
    const clean = await withLogin(2);
    expect(await listIds("credentials=expired")).toEqual([p.id]);
    expect(await listIds("credentials=expiring")).toEqual([p.id]);
    expect(await listIds("credentials=unverified")).toEqual([p.id]);
    expect(await listIds("credentials=expired")).not.toContain(clean.id);
    await http().get("/hr/staff?credentials=lapsed").set(hr).expect(400);
  });

  it("spec #1179 D3: credentials=missing returns a staff nurse with no valid nursing_council and not a clerk (admin grade)", async () => {
    const nurse = await withLogin(1);
    const clerk = await withLogin(2, { grade: "admin", designation: "Clerk" });
    const heldNurse = await withLogin(3);
    await addCred(heldNurse.id, { credentialKey: "nursing_council", reference: "BNRC/1", validFrom: addDays(today, -10) }).expect(201);
    const lapsedNurse = await withLogin(4);
    await addCred(lapsedNurse.id, { credentialKey: "nursing_council", reference: "BNRC/2", validFrom: addDays(today, -400), validTo: addDays(today, -1) }).expect(201);
    const doctor = await withLogin(5, { grade: "senior_resident", designation: "Senior Resident" });
    await addCred(doctor.id, { credentialKey: "smr", reference: "BMC/77", validFrom: addDays(today, -400) }).expect(201);
    const resident = await join(person(6, { employmentType: "resident", grade: null, designation: "Resident" }));

    const missing = await listIds("credentials=missing");
    expect(missing).toContain(nurse.id);
    expect(missing).toContain(lapsedNurse.id);
    expect(missing).toContain(resident);
    expect(missing).not.toContain(clerk.id);
    expect(missing).not.toContain(heldNurse.id);
    expect(missing).not.toContain(doctor.id);
  });

  it("spec #1179 D4: the reminder job, run 90, 60 and 30 days before valid_to, tells the holder and the department's publishers once per threshold; a second run the same day sends nothing", async () => {
    const publisher = await mk("dept.publisher", "dept_rota", ["roster.periods.publish"], { departmentId: deptId });
    const elsewhere = await mk("other.publisher", "dept_rota", [], { departmentId: otherDeptId });
    const holder = await withLogin(1);
    const validTo = addDays(today, 100);
    await addCred(holder.id, { credentialKey: "bls", reference: "BLS/1", validFrom: addDays(today, -300), validTo }).expect(201);
    const told = async (userId: string) => db.select().from(alerts).where(eq(alerts.userId, userId));

    await sendCredentialReminders(db, sevenIst(addDays(validTo, -91)));
    expect(await told(holder.userId)).toHaveLength(0);
    let expected = 0;
    for (const t of [90, 60, 30]) {
      await sendCredentialReminders(db, sevenIst(addDays(validTo, -t)));
      await sendCredentialReminders(db, sevenIst(addDays(validTo, -t)));
      await sendCredentialReminders(db, sevenIst(addDays(validTo, -t + 1)));
      expected += 1;
      expect(await told(holder.userId)).toHaveLength(expected);
      expect(await told(publisher)).toHaveLength(expected);
    }
    expect(await told(elsewhere)).toHaveLength(0);
    const mine = (await told(holder.userId))[0]!;
    expect(mine.kind).toBe("hr_credential_expiring");
    expect(mine.body).toContain(`Your BLS expires on ${longDate(validTo)}`);
    expect((await told(publisher))[0]!.body).toContain(`Person 1: BLS expires on ${longDate(validTo)}`);

    // First seen inside 30 days: ONE notice, and the thresholds it crossed are spent.
    const late = await withLogin(2);
    const soon = addDays(today, 20);
    await addCred(late.id, { credentialKey: "acls", reference: "ACLS/2", validFrom: addDays(today, -300), validTo: soon }).expect(201);
    await sendCredentialReminders(db, sevenIst(today));
    await sendCredentialReminders(db, sevenIst(addDays(today, 5)));
    expect(await told(late.userId)).toHaveLength(1);
    expect((await told(late.userId))[0]!.body).toContain(`Your ACLS expires on ${longDate(soon)}`);

    // A credential with no end date is never reminded.
    const forever = await withLogin(3);
    await addCred(forever.id, { credentialKey: "nursing_council", reference: "BNRC/3", validFrom: addDays(today, -300) }).expect(201);
    await sendCredentialReminders(db, sevenIst(today));
    expect(await told(forever.userId)).toHaveLength(0);
  });

  it("spec #1179 D5: granting a privilege sets review due 3 years later; withdrawing needs a reason; privilegeReview=due lists a review due within 60 days", async () => {
    const doc = await join(person(1, { grade: "assistant_professor", designation: "Assistant Professor" }));
    const grantedOn = addDays(today, -10);
    await http().post(`/hr/staff/${doc}/privileges`).set(reader).send({ procedure: "Laparoscopic cholecystectomy", grantedOn }).expect(403);
    await http().post(`/hr/staff/${doc}/privileges`).set(hr).send({ procedure: "x".repeat(121), grantedOn }).expect(400);
    const granted = (await http().post(`/hr/staff/${doc}/privileges`).set(hr).send({ procedure: "Laparoscopic cholecystectomy", grantedOn }).expect(201)).body;
    const priv = (granted.privileges as { id: string; procedure: string; grantedOn: string; reviewDueOn: string }[])[0]!;
    expect(priv).toMatchObject({ procedure: "Laparoscopic cholecystectomy", grantedOn, reviewDueOn: addMonths(grantedOn, 36) });
    expect(await hrEvents("hr.privilege_granted")).toHaveLength(1);

    await http().post(`/hr/staff/${doc}/privileges/${priv.id}/withdraw`).set(hr).send({}).expect(400);
    await http().post(`/hr/staff/${doc}/privileges/${priv.id}/withdraw`).set(hr).send({ reason: "" }).expect(400);

    const due = await join(person(2, { grade: "professor", designation: "Professor" }));
    await http().post(`/hr/staff/${due}/privileges`).set(hr).send({ procedure: "Whipple procedure", grantedOn: addDays(addMonths(today, -36), 30) }).expect(201);
    const gone = await join(person(3, { grade: "professor", designation: "Professor" }));
    const goneGrant = (await http().post(`/hr/staff/${gone}/privileges`).set(hr).send({ procedure: "Craniotomy", grantedOn: addDays(addMonths(today, -36), 30) }).expect(201)).body;
    const goneId = (goneGrant.privileges as { id: string }[])[0]!.id;
    const withdrawn = (await http().post(`/hr/staff/${gone}/privileges/${goneId}/withdraw`).set(hr).send({ reason: "Left the OT list" }).expect(200)).body;
    expect((withdrawn.privileges as { withdrawnOn: string | null }[])[0]!.withdrawnOn).toBe(today);
    expect(await hrEvents("hr.privilege_withdrawn")).toHaveLength(1);

    expect(await listIds("privilegeReview=due")).toEqual([due]);
    const read = (await http().get(`/hr/staff/${due}/privileges`).set(reader).expect(200)).body;
    expect((read.privileges as { reviewDue: boolean }[])[0]!.reviewDue).toBe(true);
  });
});
