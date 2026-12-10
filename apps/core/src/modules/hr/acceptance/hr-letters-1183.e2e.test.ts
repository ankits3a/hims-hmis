import { Test } from "@nestjs/testing";
import request from "supertest";
import { and, eq } from "drizzle-orm";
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
import { hrManifest, seedLeaveRules } from "..";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1183 — HR-5: HR letters printed from the staff record, with a numbered register.
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date `today`
 * moved by whole days, and the letter number's year is read from that same `today`. Letters need no
 * login, so no person here has one.
 */
const PW = "s3cret-pass";

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** `2026-12-10` → `10 December 2026`, the date as a formal letter writes it. */
const letterDate = (d: string): string => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]!} ${d.slice(0, 4)}`;
/** The visible text of a rendered letter: tags out, entities decoded, white space folded. */
const textOf = (html: string): string => html
  .replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/\s+/g, " ");

type Who = { userId: string; name: string } | null;
type Letter = { id: string; number: string; kind: string; issuedOn: string; issuedBy: Who; supersededBy: string | null; fields?: Record<string, unknown> };
type Rendered = { html: string; title: string; page: { widthMm: number; heightMm: number | null }; format: string };

describe("HR-5 letters from the staff record (spec #1183)", () => {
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
  const year = today.slice(0, 4);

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

  async function mk(username: string, fullName: string, roleKey: string, permissions: string[]): Promise<string> {
    const { id } = await createUser(db, { username, fullName, password: PW });
    await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
    for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
    await assignRole(db, { userId: id, roleKey, scopeType: "hospital" });
    return id;
  }

  let hr: { Authorization: string };
  let reader: { Authorization: string };
  let deptId: string;
  let deptName: string;
  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    await seedLeaveRules(db);
    deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    await mk("hr.head", "Meena Sinha", "hr_head", ["hr.staff.read", "hr.staff.manage"]);
    await mk("hr.reader", "Reader Only", "hr_reader_only", ["hr.staff.read"]);
    hr = await token("hr.head");
    reader = await token("hr.reader");
  });

  type Join = { staffCode: string; fullName: string; joiningDate: string; employmentType: string; departmentId?: string | null; grade?: string | null; designation?: string | null; contractEndsOn?: string };
  const person = (n: number, over: Partial<Join> = {}): Join => ({
    staffCode: `EMP-L${n}`, fullName: `Person ${n}`, joiningDate: addDays(today, -400), employmentType: "permanent",
    departmentId: deptId, designation: "Staff Nurse", grade: "staff_nurse", ...over,
  });
  const join = async (b: Join): Promise<string> => {
    const r = (await http().post("/hr/staff").set(hr).send(b).expect(201)).body as { id: string; departmentName: string };
    deptName = r.departmentName;
    return r.id;
  };
  const issue = (staffId: string, body: Record<string, unknown>, who = hr) => http().post(`/hr/staff/${staffId}/letters`).set(who).send(body);
  const issued = async (staffId: string, body: Record<string, unknown>): Promise<{ id: string; number: string }> =>
    (await issue(staffId, body).expect(201)).body as { id: string; number: string };
  const register = async (staffId: string, who = hr): Promise<Letter[]> =>
    ((await http().get(`/hr/staff/${staffId}/letters`).set(who).expect(200)).body as { letters: Letter[] }).letters;
  const print = async (letterId: string, format = "html"): Promise<Rendered> =>
    (await http().get(`/hr/letters/${letterId}/print?format=${format}`).set(hr).expect(200)).body as Rendered;

  it("spec #1183 D1: an appointment letter writes a register row numbered HR/APT/<yyyy>/<seq> with a snapshot; the next takes the next number", async () => {
    const a = await join(person(1));
    const b = await join(person(2, { employmentType: "fixed_term", contractEndsOn: addDays(today, 300) }));

    // The pay figure is required for an appointment letter, and only HR may issue.
    expect((await issue(a, { kind: "appointment" }).expect(400)).body.code).toBe("monthly_gross_required");
    await issue(a, { kind: "appointment", monthlyGross: 45000 }, reader).expect(403);

    const first = await issued(a, { kind: "appointment", monthlyGross: 45000 });
    expect(first.number).toBe(`HR/APT/${year}/0001`);
    const second = await issued(b, { kind: "appointment", monthlyGross: 30000 });
    expect(second.number).toBe(`HR/APT/${year}/0002`);

    const [row] = await register(a);
    expect(row).toEqual(expect.objectContaining({
      id: first.id, number: first.number, kind: "appointment", issuedOn: today, supersededBy: null,
      issuedBy: expect.objectContaining({ name: "Meena Sinha" }),
    }));
    expect(row!.fields).toEqual(expect.objectContaining({
      fullName: "Person 1", staffCode: "EMP-L1", designation: "Staff Nurse", departmentName: deptName,
      joiningDate: addDays(today, -400), monthlyGross: 45000, noticePeriod: "30 days",
    }));

    // A holder of hr.staff.read alone sees the register, never the snapshot (it carries the pay figure).
    const [plain] = await register(a, reader);
    expect(plain).toEqual(expect.objectContaining({ id: first.id, number: first.number, kind: "appointment" }));
    expect(plain).not.toHaveProperty("fields");
    expect(JSON.stringify(await register(a, reader))).not.toContain("45000");
    await http().get(`/hr/letters/${first.id}/print?format=html`).set(reader).expect(403);

    // Outsourced and unconfirmed types get no appointment letter from HMIS.
    const out = await join(person(3, { employmentType: "outsourced" }));
    expect((await issue(out, { kind: "appointment", monthlyGross: 15000 }).expect(409)).body.code).toBe("letter_not_for_type");
    const unsure = await join(person(4, { employmentType: "to_confirm" }));
    expect((await issue(unsure, { kind: "appointment", monthlyGross: 15000 }).expect(409)).body.code).toBe("letter_not_for_type");
  });

  it("spec #1183 D2: the appointment letter's text has the designation, department, joining date, notice period and the typed monthly gross", async () => {
    const a = await join(person(1));
    const { id, number } = await issued(a, { kind: "appointment", monthlyGross: 45000 });
    const doc = await print(id);
    const text = textOf(doc.html);
    expect(doc.page).toEqual({ widthMm: 210, heightMm: 297 });
    expect(text).toContain(number);
    expect(text).toContain("Staff Nurse");
    expect(text).toContain(deptName);
    expect(text).toContain(letterDate(addDays(today, -400)));
    expect(text).toContain("30 days");
    expect(text).toContain("45,000");
    expect(text).toMatch(/Earned leave 18 days a year/);
    expect(text).toContain("8 hours a day, 48 hours a week, with a weekly off");
    expect(text).toContain("Meena Sinha");
    expect(text).toContain("HR Head");
    expect(text).toMatch(/CRK Medical College & Hospital/);
    expect(doc.html).toContain("data:image/png;base64,");

    // The PDF is the same document, rendered from the same snapshot.
    const pdf = await print(id, "pdf");
    expect(pdf.html).toBe(doc.html);
    expect(pdf.format).toBe("pdf");
    await http().get(`/hr/letters/${id}/print?format=docx`).set(hr).expect(400);

    // The letter is drawn from its snapshot, not from today's record.
    await http().post(`/hr/staff/${a}/changes`).set(hr).send({ effectiveFrom: addDays(today, -10), designation: "Ward Sister", reason: "promotion" }).expect(201);
    const again = textOf((await print(id)).html);
    expect(again).toContain("Staff Nurse");
    expect(again).not.toContain("Ward Sister");
  });

  it("spec #1183 D3: a relieving letter for an Active record is refused not_leaving; for a Left record it is dated the last working day", async () => {
    const a = await join(person(1));
    expect((await issue(a, { kind: "relieving" }).expect(409)).body.code).toBe("not_leaving");
    expect((await issue(a, { kind: "experience" }).expect(409)).body.code).toBe("not_leaving");
    // Confirmation needs a confirmed record.
    expect((await issue(a, { kind: "confirmation" }).expect(409)).body.code).toBe("not_confirmed");
    const confirmedOn = addDays(today, -200);
    await http().post(`/hr/staff/${a}/confirm`).set(hr).send({ confirmedOn }).expect(200);
    const cnf = await issued(a, { kind: "confirmation" });
    expect(cnf.number).toBe(`HR/CNF/${year}/0001`);
    expect(textOf((await print(cnf.id)).html)).toContain(letterDate(confirmedOn));

    const lastDay = addDays(today, -3);
    await http().post(`/hr/staff/${a}/exit-now`).set(hr).send({ lastWorkingDay: lastDay, exitReason: "absconded" }).expect(200);
    const rel = await issued(a, { kind: "relieving" });
    expect(rel.number).toBe(`HR/REL/${year}/0001`);
    const text = textOf((await print(rel.id)).html);
    expect(text).toContain(`Date: ${letterDate(lastDay)}`);
    expect(text).toContain("Staff Nurse");
    expect(text).toContain(deptName);
    expect(text).toContain(letterDate(addDays(today, -400)));
    const row = (await register(a)).find((l) => l.id === rel.id)!;
    expect(row.fields).toEqual(expect.objectContaining({ letterDate: lastDay, lastWorkingDay: lastDay }));

    // A person on notice may have theirs too, dated the last working day ahead.
    const b = await join(person(2));
    const ahead = addDays(today, 20);
    await http().post(`/hr/staff/${b}/notice`).set(hr).send({ lastWorkingDay: ahead, exitReason: "resigned" }).expect(200);
    const exp = await issued(b, { kind: "experience" });
    expect(exp.number).toBe(`HR/EXP/${year}/0001`);
    expect(textOf((await print(exp.id)).html)).toContain(`Date: ${letterDate(ahead)}`);
  });

  it("spec #1183 D4: no reason for leaving appears in the relieving letter or the experience certificate", async () => {
    const reasons = /resign|retire|terminat|dismiss|abscond|death|deceased|died|contract ended|reason/i;
    const a = await join(person(1));
    await http().post(`/hr/staff/${a}/notice`).set(hr).send({ lastWorkingDay: addDays(today, 10), exitReason: "resigned" }).expect(200);
    const b = await join(person(2));
    await http().post(`/hr/staff/${b}/exit-now`).set(hr).send({ lastWorkingDay: addDays(today, -1), exitReason: "dismissal" }).expect(200);
    for (const staffId of [a, b]) {
      for (const kind of ["relieving", "experience"]) {
        const { id } = await issued(staffId, { kind });
        const html = (await print(id)).html;
        // The visible text only: the crest's base64 could spell any four letters by chance.
        expect(textOf(html.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, ""))).not.toMatch(reasons);
        const row = (await register(staffId)).find((l) => l.id === id)!;
        expect(JSON.stringify(row.fields)).not.toMatch(reasons);
      }
    }
  });

  it("spec #1183 D5: re-issuing marks the earlier letter superseded with a new number; the audit shows both issues, never the pay", async () => {
    const a = await join(person(1));
    const first = await issued(a, { kind: "appointment", monthlyGross: 45000 });
    const second = await issued(a, { kind: "appointment", monthlyGross: 52000 });
    expect(second.number).toBe(`HR/APT/${year}/0002`);
    expect(second.number).not.toBe(first.number);

    const rows = await register(a);
    expect(rows.find((l) => l.id === first.id)!.supersededBy).toBe(second.id);
    expect(rows.find((l) => l.id === second.id)!.supersededBy).toBeNull();
    // The earlier letter still prints from its own snapshot.
    expect(textOf((await print(first.id)).html)).toContain("45,000");
    expect(textOf((await print(second.id)).html)).toContain("52,000");

    const audit = await db.select({ payload: events.payload }).from(events).where(and(eq(events.module, "hr"), eq(events.name, "hr.letter_issued")));
    const mine = audit.map((e) => e.payload as Record<string, unknown>).filter((p) => p.staffId === a);
    expect(mine.map((p) => p.number).sort()).toEqual([first.number, second.number].sort());
    expect(mine.every((p) => p.kind === "appointment")).toBe(true);
    expect(JSON.stringify(mine)).not.toMatch(/45000|52000|monthlyGross/);
  });
});
