import { Test } from "@nestjs/testing";
import request from "supertest";
import { eq } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import { events, roles } from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { createUser } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "../../attendance";
import { rosterManifest, teamByCode } from "../../roster";
import { hrManifest, seedTrainingCourses } from "..";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1181 — HR-3: the mandatory training register.
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date `today`
 * moved by whole days or months, and every read is handed its `asOf`. Training needs no login, so no
 * person here has one.
 */
const PW = "s3cret-pass";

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
const daysInMonth = (date: string): number => {
  const [y, m] = date.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

type Who = { userId: string; name: string } | null;
type RecordView = { id: string; courseKey: string; doneOn: string; validUntil: string | null; sessionId: string | null; voidedAt: string | null; voidedBy: Who; voidReason: string | null };
type CourseStatus = { courseKey: string; name: string; status: string; dueOn: string | null; validUntil: string | null; last: RecordView | null; history: RecordView[] };
type StaffTraining = { staffId: string; asOf: string; courses: CourseStatus[] };
type DueRow = { staffId: string; fullName: string; staffCode: string; departmentName: string | null; courseKey: string; status: string; dueOn: string | null; validUntil: string | null };
type DueReply = { asOf: string; rows: DueRow[]; counts: { courseKey: string; overdue: number; dueSoon: number }[] };
type Course = { key: string; name: string; audience: string; validityMonths: number | null; dueAfterJoiningDays: number; active: boolean };

describe("HR-3 mandatory training register (spec #1181)", () => {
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

  async function mk(username: string, roleKey: string, permissions: string[]): Promise<string> {
    const { id } = await createUser(db, { username, fullName: `Name ${username}`, password: PW });
    await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
    for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
    await assignRole(db, { userId: id, roleKey, scopeType: "hospital" });
    return id;
  }

  let hr: { Authorization: string };
  let reader: { Authorization: string };
  let deptId: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    await seedTrainingCourses(db);
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    await mk("hr.head", "hr_head", ["hr.staff.read", "hr.staff.manage"]);
    await mk("hr.reader", "hr_reader_only", ["hr.staff.read"]);
    hr = await token("hr.head");
    reader = await token("hr.reader");
  });

  type Join = { staffCode: string; fullName: string; joiningDate: string; employmentType: string; departmentId?: string | null; grade?: string | null; designation?: string | null };
  const person = (n: number, over: Partial<Join> = {}): Join => ({
    staffCode: `EMP-T${n}`, fullName: `Person ${n}`, joiningDate: addDays(today, -1200), employmentType: "permanent",
    departmentId: deptId, designation: "Staff Nurse", grade: "staff_nurse", ...over,
  });
  const join = async (b: Join): Promise<string> => (await http().post("/hr/staff").set(hr).send(b).expect(201)).body.id as string;
  const clerk = (n: number, over: Partial<Join> = {}): Promise<string> => join(person(n, { grade: "admin", designation: "Clerk", ...over }));
  const doctor = (n: number, over: Partial<Join> = {}): Promise<string> => join(person(n, { grade: "senior_resident", designation: "Senior Resident", ...over }));

  const session = (body: Record<string, unknown>, who = hr) => http().post("/hr/training/sessions").set(who).send(body);
  const recordSession = async (courseKey: string, heldOn: string, staffIds: string[]): Promise<{ sessionId: string; records: RecordView[] }> =>
    (await session({ courseKey, heldOn, trainerName: "Sister Mary", staffIds }).expect(201)).body as { sessionId: string; records: RecordView[] };
  const trainingOf = async (staffId: string, asOf: string): Promise<StaffTraining> =>
    (await http().get(`/hr/staff/${staffId}/training?asOf=${asOf}`).set(hr).expect(200)).body as StaffTraining;
  const statusOf = async (staffId: string, courseKey: string, asOf: string): Promise<CourseStatus | undefined> =>
    (await trainingOf(staffId, asOf)).courses.find((c) => c.courseKey === courseKey);
  const due = async (query: string): Promise<DueReply> => (await http().get(`/hr/training/due?${query}`).set(hr).expect(200)).body as DueReply;
  const courses = async (): Promise<Course[]> => ((await http().get("/hr/training/courses").set(reader).expect(200)).body as { courses: Course[] }).courses;

  it("spec #1181 D1: the four courses are seeded; a course HR adds is listed; a switched-off course drops out of the due lists", async () => {
    const seeded = await courses();
    expect(seeded.map((c) => ({ key: c.key, audience: c.audience, validityMonths: c.validityMonths, dueAfterJoiningDays: c.dueAfterJoiningDays, active: c.active }))
      .sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { key: "bls", audience: "clinical", validityMonths: 24, dueAfterJoiningDays: 30, active: true },
      { key: "fire_drill", audience: "everyone", validityMonths: 12, dueAfterJoiningDays: 30, active: true },
      { key: "induction", audience: "everyone", validityMonths: null, dueAfterJoiningDays: 7, active: true },
      { key: "nursing_competency", audience: "nurses", validityMonths: 12, dueAfterJoiningDays: 30, active: true },
    ]);
    expect(seeded.find((c) => c.key === "induction")?.name).toMatch(/^Induction \(fire safety/);
    // Seeding again changes nothing.
    await seedTrainingCourses(db);
    expect(await courses()).toHaveLength(4);

    const add = { key: "radiation_safety", name: "Radiation safety", audience: "clinical", validityMonths: 24, dueAfterJoiningDays: 30 };
    await http().post("/hr/training/courses").set(reader).send(add).expect(403);
    await http().post("/hr/training/courses").set(hr).send(add).expect(201);
    expect((await http().post("/hr/training/courses").set(hr).send(add).expect(409)).body.code).toBe("course_key_taken");
    expect((await courses()).find((c) => c.key === "radiation_safety")).toEqual(expect.objectContaining({ name: "Radiation safety", audience: "clinical", active: true }));

    // A person who joined 40 days ago with no fire drill is overdue on it.
    const p = await clerk(1, { joiningDate: addDays(today, -40) });
    const before = await due(`asOf=${today}`);
    expect(before.rows.some((r) => r.staffId === p && r.courseKey === "fire_drill" && r.status === "overdue")).toBe(true);
    expect(before.counts.find((c) => c.courseKey === "fire_drill")).toEqual({ courseKey: "fire_drill", overdue: 1, dueSoon: 0 });

    await http().patch("/hr/training/courses/fire_drill").set(reader).send({ active: false }).expect(403);
    await http().patch("/hr/training/courses/fire_drill").set(hr).send({ active: false }).expect(200);
    const after = await due(`asOf=${today}`);
    expect(after.rows.filter((r) => r.courseKey === "fire_drill")).toEqual([]);
    expect(after.counts.map((c) => c.courseKey)).not.toContain("fire_drill");
    expect((await due(`course=fire_drill&asOf=${today}`)).rows).toEqual([]);
    expect((await trainingOf(p, today)).courses.map((c) => c.courseKey)).not.toContain("fire_drill");
    expect((await courses()).find((c) => c.key === "fire_drill")?.active).toBe(false);
  });

  it("spec #1181 D2: a session for 3 people writes 3 records with valid-until from the course's validity; induction has no end date", async () => {
    const a = await join(person(1));
    const b = await doctor(2);
    const c = await join(person(3, { grade: "pharmacist", designation: "Pharmacist" }));
    const heldOn = addDays(today, -10);

    const bls = await recordSession("bls", heldOn, [a, b, c]);
    expect(bls.records).toHaveLength(3);
    for (const r of bls.records) expect(r).toEqual(expect.objectContaining({ courseKey: "bls", doneOn: heldOn, validUntil: addMonths(heldOn, 24), sessionId: bls.sessionId, voidedAt: null }));
    for (const id of [a, b, c]) {
      expect(await statusOf(id, "bls", today)).toEqual(expect.objectContaining({ status: "done", validUntil: addMonths(heldOn, 24) }));
    }
    expect(await db.select().from(events).where(eq(events.name, "hr.training_recorded"))).toHaveLength(3);

    const ind = await recordSession("induction", heldOn, [a, b, c]);
    expect(ind.records.map((r) => r.validUntil)).toEqual([null, null, null]);
    expect(await statusOf(a, "induction", addDays(today, 3650))).toEqual(expect.objectContaining({ status: "done", validUntil: null }));

    // A clerk is outside BLS's audience: the whole session is refused and nothing is written.
    const k = await clerk(4);
    const refused = await session({ courseKey: "bls", heldOn, trainerName: "Sister Mary", staffIds: [a, k] }).expect(409);
    expect(refused.body.code).toBe("not_in_audience");
    expect((await statusOf(a, "bls", today))?.history).toHaveLength(1);
    expect(await db.select().from(events).where(eq(events.name, "hr.training_recorded"))).toHaveLength(6);
    // The reader cannot record a session.
    await session({ courseKey: "bls", heldOn, trainerName: "Sister Mary", staffIds: [a] }, reader).expect(403);

    // The staff history lists the training.
    const items = (await http().get(`/hr/staff/${a}/history`).set(hr).expect(200)).body.items as { kind: string }[];
    expect(items.filter((i) => i.kind === "training_recorded")).toHaveLength(2);
  });

  it("spec #1181 D3: BLS done 25 months ago is Overdue, done 23 months ago is Due soon, and a clerk shows Not needed for BLS", async () => {
    // The 15th of a month of 30 days or fewer after today: 23 months back plus 24 months forward is then
    // within 30 days. Derived from today, never pinned.
    let asOf = addMonths(`${today.slice(0, 7)}-15`, 1);
    while (daysInMonth(asOf) > 30) asOf = addMonths(asOf, 1);

    const late = await doctor(1);
    const soon = await join(person(2));
    const k = await clerk(3);
    await recordSession("bls", addMonths(asOf, -25), [late]);
    await recordSession("bls", addMonths(asOf, -23), [soon]);

    expect(await statusOf(late, "bls", asOf)).toEqual(expect.objectContaining({ status: "overdue", validUntil: addMonths(asOf, -1) }));
    expect(await statusOf(soon, "bls", asOf)).toEqual(expect.objectContaining({ status: "due_soon", validUntil: addMonths(asOf, 1) }));
    expect(await statusOf(k, "bls", asOf)).toEqual(expect.objectContaining({ status: "not_needed" }));
    expect(await statusOf(k, "nursing_competency", asOf)).toEqual(expect.objectContaining({ status: "not_needed" }));

    const bls = await due(`course=bls&asOf=${asOf}`);
    expect(bls.rows.map((r) => [r.staffId, r.status]).sort()).toEqual([[late, "overdue"], [soon, "due_soon"]].sort());
    expect(bls.rows.find((r) => r.staffId === late)).toEqual(expect.objectContaining({ staffCode: "EMP-T1", fullName: "Person 1", courseKey: "bls" }));
    expect((await due(`course=bls&status=overdue&asOf=${asOf}`)).rows.map((r) => r.staffId)).toEqual([late]);
    expect(bls.counts.find((c) => c.courseKey === "bls")).toEqual({ courseKey: "bls", overdue: 1, dueSoon: 1 });

    // The staff list's chip: anyone overdue on any active course. Bring everything else up to date first.
    const recent = addDays(today, -1);
    await recordSession("induction", recent, [late, soon, k]);
    await recordSession("fire_drill", recent, [late, soon, k]);
    await recordSession("nursing_competency", recent, [soon]);
    const listed = ((await http().get(`/hr/staff?training=overdue&asOf=${asOf}`).set(hr).expect(200)).body.rows as { id: string }[]).map((r) => r.id);
    expect(listed).toEqual([late]);
  });

  it("spec #1181 D4: joined 8 days ago without induction is Overdue; joined 3 days ago is Due soon", async () => {
    const eight = await clerk(1, { joiningDate: addDays(today, -8) });
    const three = await clerk(2, { joiningDate: addDays(today, -3) });
    expect(await statusOf(eight, "induction", today)).toEqual(expect.objectContaining({ status: "overdue", dueOn: addDays(today, -1) }));
    expect(await statusOf(three, "induction", today)).toEqual(expect.objectContaining({ status: "due_soon", dueOn: addDays(today, 4) }));

    const list = await due(`course=induction&asOf=${today}`);
    expect(list.rows.find((r) => r.staffId === eight)).toEqual(expect.objectContaining({ status: "overdue", dueOn: addDays(today, -1) }));
    expect(list.rows.find((r) => r.staffId === three)).toEqual(expect.objectContaining({ status: "due_soon", dueOn: addDays(today, 4) }));
    expect((await due(`course=induction&status=overdue&asOf=${today}`)).rows.map((r) => r.staffId)).toEqual([eight]);
  });

  it("spec #1181 D5: voiding a record needs a reason, and the status falls back to the previous valid record", async () => {
    const p = await clerk(1);
    const older = addMonths(today, -13);
    const newer = addMonths(today, -1);
    await recordSession("fire_drill", older, [p]);
    const { records } = await recordSession("fire_drill", newer, [p]);
    const id = records[0]!.id;
    expect(await statusOf(p, "fire_drill", today)).toEqual(expect.objectContaining({ status: "done", validUntil: addMonths(newer, 12) }));

    await http().post(`/hr/training/records/${id}/void`).set(hr).send({}).expect(400);
    await http().post(`/hr/training/records/${id}/void`).set(hr).send({ reason: "   " }).expect(400);
    await http().post(`/hr/training/records/${id}/void`).set(reader).send({ reason: "Wrong person ticked" }).expect(403);
    await http().post(`/hr/training/records/${id}/void`).set(hr).send({ reason: "Wrong person ticked" }).expect(200);

    const after = await statusOf(p, "fire_drill", today);
    expect(after).toEqual(expect.objectContaining({ status: "overdue", validUntil: addMonths(older, 12) }));
    expect(after?.last?.doneOn).toBe(older);
    expect(after?.history.find((r) => r.id === id)).toEqual(expect.objectContaining({ voidReason: "Wrong person ticked", voidedBy: expect.objectContaining({ name: "Name hr.head" }) }));
    expect(after?.history.find((r) => r.id === id)?.voidedAt).not.toBeNull();

    // Once only; the reason stays on the row and never in the log.
    expect((await http().post(`/hr/training/records/${id}/void`).set(hr).send({ reason: "Again" }).expect(409)).body.code).toBe("already_voided");
    const voided = await db.select().from(events).where(eq(events.name, "hr.training_record_voided"));
    expect(voided).toHaveLength(1);
    expect(JSON.stringify(voided[0]!.payload)).not.toContain("Wrong person");
    const items = (await http().get(`/hr/staff/${p}/history`).set(hr).expect(200)).body.items as { kind: string }[];
    expect(items.some((i) => i.kind === "training_voided")).toBe(true);
  });
});
