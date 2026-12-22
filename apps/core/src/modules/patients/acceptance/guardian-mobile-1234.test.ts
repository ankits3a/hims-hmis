import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { createUser } from "../../../kernel/auth/identity";
import { createSession } from "../../../kernel/auth/sessions";
import { assignRole, createRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { seedSodPairs } from "../../../kernel/auth/sod";
import { authManifest } from "../../../kernel/auth/manifest";
import { workflowManifest } from "../../../kernel/workflow/manifest";
import { approvalsManifest } from "../../../kernel/approvals/manifest";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { loadConfig, requireEnv } from "../../../kernel/config";
import { events, patientGuardians, phiAccessLog, registrationConfig } from "../../../kernel/db/schema";
import { billingManifest } from "../../billing";
import { patientsManifest } from "..";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1234, spec docs/specs/1234-guardian-mobile-show-edit.md (owner APPROVED
 * 2026-12-22): a guardian's mobile is masked in the list, shown by a logged act, and corrected with
 * an event that names both numbers. D5–D7 are the screen's, in apps/web/src/screens/acceptance.
 */
jest.setTimeout(120_000);

const OLD_MOBILE = "9876501236";
const NEW_MOBILE = "9123404567";

describe("#1234 — a guardian's mobile: masked, shown, corrected", () => {
  let app: INestApplication;
  let db: Db;
  let teardown: () => Promise<void>;
  const registry = new ModuleRegistry();
  for (const m of [authManifest, workflowManifest, approvalsManifest, patientsManifest, billingManifest]) registry.install(m);
  const cfg = loadConfig({ DATABASE_URL: "postgres://unused", SECRET_KEY: process.env.SECRET_KEY! });
  /** Holds every patients permission, the restricted-records one included. */
  let clerk: { id: string; token: string };

  beforeAll(async () => {
    ({ db, teardown } = await setupTestDb());
    const workerUrl = new URL(requireEnv("TEST_DATABASE_URL"));
    workerUrl.pathname = `${workerUrl.pathname}_${process.env.JEST_WORKER_ID ?? "1"}`;
    process.env.DATABASE_URL = workerUrl.toString();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app as NestExpressApplication);
    await app.init();
  });
  afterAll(async () => { await app.close(); await teardown(); });

  const seat = async (key: string, permissions: readonly string[]): Promise<{ id: string; token: string }> => {
    await createRole(db, key, key);
    for (const p of permissions) await grantPermissionToRole(db, registry, key, p);
    const { id } = await createUser(db, { username: key, fullName: key, password: "p1234567" });
    const { token } = await createSession(db, cfg, id);
    await assignRole(db, { userId: id, roleKey: key, scopeType: "hospital" });
    return { id, token };
  };

  beforeEach(async () => {
    await truncateAll(db);
    await seedSodPairs(db);
    await syncPermissions(db, registry);
    await db.insert(registrationConfig).values({ id: "main", uhidPrefix: "HMS", updatedBy: "acceptance" });
    clerk = await seat("clerk", patientsManifest.permissions);
  });

  const auth = (token: string): [string, string] => ["Authorization", `Bearer ${token}`];
  const http = () => request(app.getHttpServer());

  const minor = async (name: string, extra: Record<string, unknown> = {}): Promise<{ patientId: string; guardianId: string }> => {
    const res = await http().post("/patients").set(...auth(clerk.token)).send({
      name, sex: "female", language: "hi", ageYears: 9, ...extra,
      guardian: { name: `${name} parent`, relationship: "mother", phone: OLD_MOBILE },
    }).expect(201);
    const patientId = res.body.patient.id as string;
    const rows = await db.select().from(patientGuardians).where(eq(patientGuardians.patientId, patientId));
    return { patientId, guardianId: rows[0]!.id };
  };
  const show = (token: string, patientId: string, guardianId: string) =>
    http().post(`/patients/${patientId}/guardians/${guardianId}/mobile-shown`).set(...auth(token));
  const patch = (patientId: string, guardianId: string, body: Record<string, unknown>) =>
    http().patch(`/patients/${patientId}/guardians/${guardianId}`).set(...auth(clerk.token)).send(body);
  const looks = async () => (await db.select().from(phiAccessLog)).filter((r) => r.surface === "patient.guardian_mobile");
  const named = async (name: string) => db.select().from(events).where(eq(events.name, name));
  const storedPhone = async (guardianId: string) =>
    (await db.select().from(patientGuardians).where(eq(patientGuardians.id, guardianId)))[0]!.phone;

  it("spec #1234 D1: the guardian list answers the last 4 digits only; the full number is nowhere in the answer", async () => {
    const { patientId, guardianId } = await minor("Listed Child");
    const res = await http().get(`/patients/${patientId}/guardians`).set(...auth(clerk.token)).expect(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].guardian).toMatchObject({ id: guardianId, name: "Listed Child parent", relationship: "mother" });
    expect(res.body.items[0].guardian.phone).toMatch(/1236$/);
    expect(res.body.items[0].guardian.phone.replace(/\D/g, "")).toBe("1236");
    expect(JSON.stringify(res.body)).not.toContain(OLD_MOBILE);
  });

  it("spec #1234 D2: Show answers the front desk and a cashier who can read patients, one access-log row a look", async () => {
    const { patientId, guardianId } = await minor("Called Child");
    const desk = await seat("desk", ["patients.read", "patients.register"]);
    const cashier = await seat("cashier", ["patients.read", "billing.receipt.record"]);
    for (const [i, who] of [desk, cashier].entries()) {
      const res = await show(who.token, patientId, guardianId).expect(200);
      expect(res.body).toEqual({ phone: OLD_MOBILE });
      const rows = await looks();
      expect(rows).toHaveLength(i + 1);
      expect(rows.filter((r) => r.actorId === who.id && r.patientId === patientId)).toHaveLength(1);
    }
  });

  it("spec #1234 D2: a seat with patients.read alone, or without patients.read, is refused and nothing is logged", async () => {
    const { patientId, guardianId } = await minor("Private Child");
    const reader = await seat("reader", ["patients.read"]);
    const cashierOnly = await seat("cashier_only", ["billing.receipt.record"]);
    for (const who of [reader, cashierOnly]) {
      const res = await show(who.token, patientId, guardianId).expect(403);
      expect(JSON.stringify(res.body)).not.toContain(OLD_MOBILE);
    }
    expect(await looks()).toEqual([]);
  });

  it("spec #1234 D3: a guardian of another patient, or of a restricted record the reader may not open, is a 404 and logs nothing", async () => {
    const desk = await seat("desk", ["patients.read", "patients.register"]);
    const a = await minor("Farida Khatoon");
    const b = await minor("Lakshmi Oraon");
    const sealed = await minor("Pooja Mishra", { isConfidential: true, alias: "R-12" });
    // The route itself answers for the right pair, so the 404s below are refusals and not a missing route.
    await show(desk.token, a.patientId, a.guardianId).expect(200);
    const before = (await looks()).length;
    for (const [patientId, guardianId] of [[a.patientId, b.guardianId], [sealed.patientId, sealed.guardianId]] as const) {
      const res = await show(desk.token, patientId, guardianId).expect(404);
      expect(JSON.stringify(res.body)).not.toContain(OLD_MOBILE);
    }
    expect(await looks()).toHaveLength(before);
  });

  it("spec #1234 D4: a changed mobile is stored with one guardian.mobile_changed naming who, old and new; no guardian.authority_changed", async () => {
    const { patientId, guardianId } = await minor("Corrected Child");
    await patch(patientId, guardianId, { phone: NEW_MOBILE }).expect(200);
    expect(await storedPhone(guardianId)).toBe(NEW_MOBILE);
    const changed = await named("guardian.mobile_changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ actorType: "user", actorId: clerk.id });
    expect(changed[0]!.payload).toEqual({ patientId, guardianId, from: OLD_MOBILE, to: NEW_MOBILE });
    expect(await named("guardian.authority_changed")).toHaveLength(0);
  });

  it("spec #1234 D4: saving the same number again writes no event", async () => {
    const { patientId, guardianId } = await minor("Unchanged Child");
    await patch(patientId, guardianId, { phone: NEW_MOBILE }).expect(200);
    await patch(patientId, guardianId, { phone: NEW_MOBILE }).expect(200);
    expect(await storedPhone(guardianId)).toBe(NEW_MOBILE);
    expect(await named("guardian.mobile_changed")).toHaveLength(1);
    expect(await named("guardian.authority_changed")).toHaveLength(0);
  });
});
