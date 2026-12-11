import { Test } from "@nestjs/testing";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedConfirmedUnits } from "../../../../test/helpers/units";
import { alerts, events, hrCaseReads, roles } from "../../../kernel/db/schema";
import { requireEnv } from "../../../kernel/config";
import { createUser } from "../../../kernel/auth/identity";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { authManifest } from "../../../kernel/auth/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { attendanceManifest } from "../../attendance";
import { rosterManifest, teamByCode } from "../../roster";
import { hrManifest, seedLeaveRules, sendCaseReminders } from "..";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Db } from "../../../kernel/db/client";

/**
 * SPEC #1184 — HR-6: confidential staff-relations case files (grievance, POSH Internal Committee, discipline)
 * with their legal clocks.
 *
 * Every row is written by the test itself. No date is pinned: every date is the real IST date `today` moved by
 * whole days or months, the "due soon" list is read at an `asOf` the test passes, and the reminder job is given
 * its `now`. A case opens on `today` (the server's IST date), so the clocks are read off that same `today`.
 */
const PW = "s3cret-pass";
const NOTICE = "hr_case_needs_you";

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
/** 09:00 IST on `date`, as an instant. */
const nineIst = (date: string): Date => new Date(`${date}T09:00:00+05:30`);

type CaseRow = { id: string; kind: string; number: string; status: string; openedOn: string; nextDue: { clock: string; date: string } | null; dueSoon: boolean };
type CaseView = CaseRow & {
  decideBy: string | null; inquiryBy: string | null; actionBy: string | null; replyDue: string | null; appealUntil: string | null;
  lateReason: string | null; closedOn: string | null; nextSteps: string[];
  steps: { step: string; onDate: string; text: string }[];
};

describe("HR-6 staff relations case files (spec #1184)", () => {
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
  const token = async (username: string): Promise<{ Authorization: string }> =>
    ({ Authorization: `Bearer ${(await http().post("/auth/login").send({ username, password: PW }).expect(201)).body.token as string}` });

  /** One login; each `[roleKey, permissions]` pair is a role it holds (a login can hold several roles). */
  async function mk(username: string, fullName: string, ...held: [string, string[]][]): Promise<string> {
    const { id } = await createUser(db, { username, fullName, password: PW });
    for (const [roleKey, permissions] of held) {
      await db.insert(roles).values({ key: roleKey, title: roleKey }).onConflictDoNothing();
      for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
      await assignRole(db, { userId: id, roleKey, scopeType: "hospital" });
    }
    return id;
  }

  type Auth = { Authorization: string };
  let hr: Auth; // HR head: `hr_head` (staff records) plus the grievance_committee and disciplinary_authority roles — NOT posh
  let gc: Auth; // a Grievance Committee member
  let ic1: Auth; // two POSH Internal Committee members
  let ic2: Auth;
  let owner: Auth; // discipline only
  let reader: Auth; // reads staff records, holds no case permission
  const ids: Record<string, string> = {};
  let subject: string;
  let complainant: string;

  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
    await seedConfirmedUnits(db);
    await seedLeaveRules(db);
    const deptId = (await teamByCode(db, "MED-U1"))!.departmentId;
    ids.hr = await mk("hr.head", "Meena Sinha", ["hr_head", ["hr.staff.read", "hr.staff.manage"]],
      ["grievance_committee", ["hr.grievance.manage"]], ["disciplinary_authority", ["hr.discipline.manage"]]);
    ids.gc = await mk("gc.member", "Grievance Member", ["grievance_committee", ["hr.grievance.manage"]]);
    ids.ic1 = await mk("ic.one", "Committee One", ["posh_internal_committee", ["hr.posh.manage"]]);
    ids.ic2 = await mk("ic.two", "Committee Two", ["posh_internal_committee", ["hr.posh.manage"]]);
    ids.owner = await mk("the.owner", "The Owner", ["owner_t", ["hr.discipline.manage"]]);
    ids.reader = await mk("hr.reader", "Reader Only", ["hr_reader_only", ["hr.staff.read"]]);
    hr = await token("hr.head");
    gc = await token("gc.member");
    ic1 = await token("ic.one");
    ic2 = await token("ic.two");
    owner = await token("the.owner");
    reader = await token("hr.reader");
    const join = async (n: number, fullName: string): Promise<string> => ((await http().post("/hr/staff").set(hr).send({
      staffCode: `EMP-C${n}`, fullName, joiningDate: addDays(today, -800), employmentType: "permanent",
      departmentId: deptId, designation: "Staff Nurse", grade: "staff_nurse",
    }).expect(201)).body as { id: string }).id;
    subject = await join(1, "Subject Person");
    complainant = await join(2, "Complainant Person");
  });

  const open = (who: Auth, body: Record<string, unknown>) => http().post("/hr/cases").set(who).send(body);
  const opened = async (who: Auth, body: Record<string, unknown>): Promise<CaseView> => (await open(who, body).expect(201)).body as CaseView;
  const grievance = (over: Record<string, unknown> = {}) => ({ kind: "grievance", subjectStaffId: subject, complainantStaffId: complainant, incidentOn: addDays(today, -10), text: "Shift swaps refused", ...over });
  const posh = (over: Record<string, unknown> = {}) => ({ kind: "posh", subjectStaffId: subject, complainantStaffId: complainant, incidentOn: addDays(today, -10), text: "Remarks in the corridor", ...over });
  const discipline = (over: Record<string, unknown> = {}) => ({ kind: "discipline", subjectStaffId: subject, incidentOn: addDays(today, -3), text: "Absent from duty without leave", ...over });
  const list = async (who: Auth, query: string): Promise<CaseRow[]> => ((await http().get(`/hr/cases?${query}`).set(who).expect(200)).body as { cases: CaseRow[] }).cases;
  const step = (who: Auth, id: string, s: string, onDate = today, text = `Step ${s}`) => http().post(`/hr/cases/${id}/steps`).set(who).send({ step: s, onDate, text });
  const view = async (who: Auth, id: string): Promise<CaseView> => (await http().get(`/hr/cases/${id}`).set(who).expect(200)).body as CaseView;

  it("spec #1184 D1: each kind's routes refuse a login without that kind's permission; an HR head cannot list or open POSH cases", async () => {
    const p = await opened(ic1, posh());
    const g = await opened(gc, grievance());
    const d = await opened(hr, discipline());

    // The HR head: grievances and discipline, never POSH.
    await http().get("/hr/cases?kind=posh").set(hr).expect(403);
    await http().get(`/hr/cases/${p.id}`).set(hr).expect(403);
    await open(hr, posh()).expect(403);
    await step(hr, p.id, "inquiry").expect(403);
    expect((await list(hr, "kind=grievance")).map((c) => c.id)).toEqual([g.id]);
    expect((await list(hr, "kind=discipline")).map((c) => c.id)).toEqual([d.id]);

    // The Internal Committee: POSH only.
    expect((await list(ic2, "kind=posh")).map((c) => c.id)).toEqual([p.id]);
    await http().get("/hr/cases?kind=grievance").set(ic1).expect(403);
    await http().get(`/hr/cases/${d.id}`).set(ic1).expect(403);

    // The Grievance Committee: grievances only. The owner: discipline only.
    await http().get("/hr/cases?kind=discipline").set(gc).expect(403);
    await http().get(`/hr/cases/${p.id}`).set(gc).expect(403);
    await open(gc, discipline()).expect(403);
    await http().get("/hr/cases?kind=grievance").set(owner).expect(403);
    await http().get(`/hr/cases/${g.id}`).set(owner).expect(403);
    expect((await list(owner, "kind=discipline")).map((c) => c.id)).toEqual([d.id]);

    // A staff-record reader holds none of the three.
    for (const kind of ["grievance", "posh", "discipline"]) await http().get(`/hr/cases?kind=${kind}`).set(reader).expect(403);
    await http().get(`/hr/cases/${g.id}`).set(reader).expect(403);
    await open(reader, grievance()).expect(403);
  });

  it("spec #1184 D2: a grievance sets decide-by 30 days on, a POSH complaint inquiry-by 90 days on; each is in its due-soon list 7 days ahead", async () => {
    const g = await opened(hr, grievance());
    expect(g).toEqual(expect.objectContaining({ kind: "grievance", number: `GR/${year}/0001`, status: "received", openedOn: today, decideBy: addDays(today, 30) }));
    expect((await opened(gc, grievance())).number).toBe(`GR/${year}/0002`);
    const p = await opened(ic1, posh());
    expect(p).toEqual(expect.objectContaining({ kind: "posh", number: `IC/${year}/0001`, status: "received", openedOn: today, inquiryBy: addDays(today, 90) }));

    const dueG = (asOf: string) => list(hr, `kind=grievance&dueSoon=true&asOf=${asOf}`);
    expect((await dueG(addDays(today, 22))).map((c) => c.id)).not.toContain(g.id);
    const soon = await dueG(addDays(today, 23));
    expect(soon.map((c) => c.id)).toContain(g.id);
    expect(soon.find((c) => c.id === g.id)).toEqual(expect.objectContaining({ dueSoon: true, nextDue: { clock: "decide_by", date: addDays(today, 30) } }));
    expect((await dueG(addDays(today, 40))).map((c) => c.id)).toContain(g.id); // past due stays listed

    const dueP = (asOf: string) => list(ic1, `kind=posh&dueSoon=true&asOf=${asOf}`);
    expect((await dueP(addDays(today, 82))).map((c) => c.id)).toEqual([]);
    expect((await dueP(addDays(today, 83))).map((c) => c.id)).toEqual([p.id]);

    // The report starts the employer's 60 days.
    await step(ic1, p.id, "inquiry").expect(201);
    await step(ic1, p.id, "report").expect(201);
    expect((await view(ic1, p.id))).toEqual(expect.objectContaining({ status: "report", actionBy: addDays(today, 60), nextSteps: ["employer_action"] }));

    // A closed grievance has no clock and is never due.
    await step(hr, g.id, "acknowledged").expect(201);
    await step(hr, g.id, "decided").expect(201);
    await step(hr, g.id, "closed").expect(201);
    expect((await dueG(addDays(today, 29))).map((c) => c.id)).not.toContain(g.id);
  });

  it("spec #1184 D3: a POSH complaint more than 3 months after the incident is refused late_needs_reason unless a reason is given", async () => {
    const late = addDays(addMonths(today, -3), -1);
    const r = await open(ic1, posh({ incidentOn: late })).expect(400);
    expect(r.body.code).toBe("late_needs_reason");
    const p = await opened(ic1, posh({ incidentOn: late, lateReason: "Feared losing the job; the committee extends by 3 months" }));
    expect(p.lateReason).toBe("Feared losing the job; the committee extends by 3 months");
    // Exactly 3 months is in time.
    await open(ic1, posh({ incidentOn: addMonths(today, -3) })).expect(201);
    // A grievance's window is one year.
    expect((await open(hr, grievance({ incidentOn: addDays(addMonths(today, -12), -1) })).expect(400)).body.code).toBe("late_needs_reason");
    await open(hr, grievance({ incidentOn: addMonths(today, -6) })).expect(201);
  });

  it("spec #1184 D4: discipline steps follow the order; a decision inside the reply window with no reply is refused reply_window_open", async () => {
    const d = await opened(hr, discipline());
    expect(d).toEqual(expect.objectContaining({ kind: "discipline", number: `DC/${year}/0001`, status: "charge_issued", replyDue: addDays(today, 7) }));
    expect(d.nextSteps).toEqual(["reply_received", "no_reply"]);

    expect((await step(hr, d.id, "decision").expect(409)).body.code).toBe("step_out_of_order");
    expect((await step(hr, d.id, "inquiry").expect(409)).body.code).toBe("step_out_of_order");
    expect((await step(hr, d.id, "no_reply", addDays(today, 1)).expect(400)).body.code).toBe("bad_dates"); // not in the future
    await step(hr, d.id, "no_reply").expect(201);
    await step(hr, d.id, "inquiry").expect(201);
    await step(hr, d.id, "findings").expect(201);
    expect((await step(hr, d.id, "decision").expect(409)).body.code).toBe("reply_window_open");
    expect((await view(hr, d.id)).status).toBe("findings");

    // With the reply in, the decision may come at once; it opens the 15-day appeal window.
    const e = await opened(owner, discipline({ text: "Second charge" }));
    for (const s of ["reply_received", "inquiry", "findings", "decision"]) await step(owner, e.id, s).expect(201);
    const decided = await view(owner, e.id);
    expect(decided).toEqual(expect.objectContaining({ status: "decision", appealUntil: addDays(today, 15) }));
    expect(decided.nextSteps).toEqual(["appeal_decided", "closed"]);
    expect((await step(owner, e.id, "closed").expect(409)).body.code).toBe("appeal_window_open");
    await step(owner, e.id, "appeal_decided").expect(201);
    await step(owner, e.id, "closed").expect(201);
    const closed = await view(owner, e.id);
    expect(closed).toEqual(expect.objectContaining({ status: "closed", closedOn: today, nextSteps: [] }));
    expect(closed.steps.map((s) => s.step)).toEqual(["charge_issued", "reply_received", "inquiry", "findings", "decision", "appeal_decided", "closed"]);
  });

  it("spec #1184 D5: no case data in the staff record, its history or any notice; every read of a case is recorded", async () => {
    const secret = "SECRET-WORDS-ABOUT-THE-CASE";
    const g = await opened(gc, grievance({ text: secret }));
    const p = await opened(ic1, posh({ text: secret }));
    const d = await opened(hr, discipline({ text: secret }));

    for (const staffId of [subject, complainant]) {
      const record = JSON.stringify((await http().get(`/hr/staff/${staffId}`).set(hr).expect(200)).body);
      const history = JSON.stringify((await http().get(`/hr/staff/${staffId}/history`).set(hr).expect(200)).body);
      for (const text of [record, history]) {
        for (const leak of [secret, g.number, p.number, d.number, g.id, p.id, d.id, "grievance", "posh", "discipline", "case"]) expect(text).not.toContain(leak);
      }
    }

    // Opening tells the kind's other holders "A case needs you" — no name, no kind, no number.
    const opening = await db.select().from(alerts).where(eq(alerts.kind, NOTICE));
    const told = (caseId: string) => opening.filter((a) => a.refId === caseId).map((a) => a.userId).sort();
    expect(told(g.id)).toEqual([ids.hr!].sort());
    expect(told(p.id)).toEqual([ids.ic2!]);
    expect(told(d.id)).toEqual([ids.owner!]);
    // The reminder, 2 days before a clock, to every holder of the kind; a second run sends nothing more.
    await sendCaseReminders(db, nineIst(addDays(today, 28)));
    await sendCaseReminders(db, nineIst(addDays(today, 28)));
    const reminded = (await db.select().from(alerts).where(eq(alerts.kind, NOTICE))).filter((a) => a.refId === g.id).map((a) => a.userId).sort();
    expect(reminded).toEqual([ids.hr!, ids.hr!, ids.gc!].sort());
    const all = await db.select().from(alerts);
    for (const a of all.filter((x) => x.kind === NOTICE)) {
      expect(a.title).toBe("A case needs you");
      expect(a.body ?? "").toBe("");
    }
    const bell = JSON.stringify(all.map((a) => ({ title: a.title, body: a.body })));
    for (const leak of [secret, g.number, p.number, d.number, "Subject Person", "Complainant Person", "grievance", "POSH", "posh", "discipline"]) expect(bell).not.toContain(leak);

    // No case event names a staff member (so no history can find it) or carries the words.
    const caseEvents = await db.select({ name: events.name, payload: events.payload }).from(events).where(eq(events.module, "hr"));
    const ofCases = caseEvents.filter((e) => e.name.startsWith("hr.case_"));
    expect(ofCases.length).toBeGreaterThan(0);
    for (const e of ofCases) {
      expect(JSON.stringify(e.payload)).not.toContain(secret);
      expect(Object.keys(e.payload as object)).not.toContain("staffId");
    }

    // Every read of one case is a row and an event; the list is not a read of a case.
    await list(hr, "kind=grievance");
    await view(hr, g.id);
    await view(gc, g.id);
    await view(hr, g.id);
    const reads = await db.select().from(hrCaseReads).where(eq(hrCaseReads.caseId, g.id));
    expect(reads.map((r) => r.by).sort()).toEqual([ids.hr!, ids.hr!, ids.gc!].sort());
    const readEvents = await db.select({ payload: events.payload, actorId: events.actorId }).from(events).where(and(eq(events.module, "hr"), eq(events.name, "hr.case_read")));
    expect(readEvents.filter((e) => (e.payload as { caseId: string }).caseId === g.id)).toHaveLength(3);
    // A refused read writes nothing.
    await http().get(`/hr/cases/${p.id}`).set(hr).expect(403);
    expect(await db.select().from(hrCaseReads).where(eq(hrCaseReads.caseId, p.id))).toEqual([]);
  });
});
