import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { activateOpdVisitDefinition, ensureRole, mkDoctor, mkUser, seedOpdBase, seedOpdMasters, testCfg } from "../../../../test/helpers/opd";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { campRegistrations, opdAppointments, patients } from "../../../kernel/db/schema";
import {
  campCallList, campsManifest, createCamp, householdOf, issueCampPass, recordCampConsult, recordScreening,
  registerAtCamp, renderCampCard,
} from "../index";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1156, spec docs/specs/1156-medical-camps.md (owner APPROVED 2026-12-07):
 * medical camps v1, the server half of the first PR — D1 (create a camp), D2 (register, tagged, no
 * duplicates, a household on one phone), D3's capture half (consent with who and when), D4 (screening
 * and the 2-hour call list) and D6 (the pass, the booked slot and the printed card).
 *
 * Every instant is passed in: nothing here reads the real clock.
 */
const CAMP_DAY = "2026-08-16"; // a Sunday
const AT_CAMP = new Date("2026-08-16T06:00:00.000Z"); // 11:30 IST at the camp
const MON_0930 = new Date("2026-08-17T04:00:00.000Z"); // the hospital slot, 09:30 IST the next day

describe("#1156 — medical camps v1 (server)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let admin: Awaited<ReturnType<typeof mkUser>>;
  let staff: Awaited<ReturnType<typeof mkUser>>;
  let outsider: Awaited<ReturnType<typeof mkUser>>;
  let dr: Awaited<ReturnType<typeof mkDoctor>>;
  let deptId: string;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  beforeEach(async () => {
    await truncateAll(db);
    await seedOpdBase(db);
    await activateOpdVisitDefinition(db);
    let roomId: string;
    ({ deptId, roomId } = await seedOpdMasters(db));
    dr = await mkDoctor(db, { username: "campdr", departmentId: deptId, roomId, weekdays: [0, 1, 2, 3, 4, 5, 6], displayName: "Dr Camp Physician" });
    const registry = new ModuleRegistry();
    registry.install(campsManifest);
    await syncPermissions(db, registry);
    await ensureRole(db, "t_camp_admin");
    await ensureRole(db, "t_camp_staff");
    await grantPermissionToRole(db, registry, "t_camp_admin", "camps.manage");
    await grantPermissionToRole(db, registry, "t_camp_admin", "camps.read");
    for (const p of ["camps.read", "camps.register", "camps.consult", "camps.pass.issue", "camps.calls.work"]) {
      await grantPermissionToRole(db, registry, "t_camp_staff", p);
    }
    admin = await mkUser(db, "campadmin", ["t_camp_admin"]);
    staff = await mkUser(db, "campstaff", ["t_camp_staff"]);
    outsider = await mkUser(db, "outsider", []);
  });

  const mkCamp = (over: Partial<Parameters<typeof createCamp>[2]> = {}) => createCamp(db, admin.actor, {
    title: "Village health camp", campDate: CAMP_DAY, place: "Panchayat bhawan", theme: "diabetes_bp",
    team: [{ userId: staff.id, role: "guide" }], doctorIds: [dr.doctorId], ...over,
  }, AT_CAMP);

  const register = (campId: string, over: Partial<Parameters<typeof registerAtCamp>[2]> = {}) => registerAtCamp(db, staff.actor, {
    campId, name: "Ramesh Kumar", phone: "9876511111", ageYears: 52, sex: "male", village: "Village A",
    consent: { whatsapp: true, sms: true }, ...over,
  }, AT_CAMP);

  it("spec #1156 D1 — an admin creates a camp with date, place, theme, team, pass validity (default 15) and test discount %", async () => {
    const camp = await mkCamp();
    expect(camp).toMatchObject({
      title: "Village health camp", campDate: CAMP_DAY, place: "Panchayat bhawan", theme: "diabetes_bp",
      passValidityDays: 15, testDiscountPercent: 0,
    });
    const set = await mkCamp({ passValidityDays: 20, testDiscountPercent: 25 });
    expect(set).toMatchObject({ passValidityDays: 20, testDiscountPercent: 25 });
    await expect(mkCamp({ testDiscountPercent: 101 })).rejects.toMatchObject({ code: "invalid_camp" });
    await expect(createCamp(db, outsider.actor, {
      title: "x", campDate: CAMP_DAY, place: "x", theme: "general", team: [], doctorIds: [],
    }, AT_CAMP)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("spec #1156 D2 — a patient gets a UHID tagged to the camp; a returning patient is found; a family shares one phone", async () => {
    const camp = await mkCamp();
    const first = await register(camp.id);
    expect(first.returning).toBe(false);
    expect(first.uhid).toMatch(/\S/);
    const [p] = await db.select().from(patients).where(eq(patients.id, first.patientId));
    expect(p!.referredBySource).toBe("camp");
    const [reg] = await db.select().from(campRegistrations).where(eq(campRegistrations.id, first.registration.id));
    expect(reg).toMatchObject({ campId: camp.id, patientId: first.patientId });

    // The same person on the same phone at the next camp: found, not duplicated.
    const camp2 = await mkCamp({ campDate: "2026-08-30" });
    const again = await register(camp2.id, { name: "ramesh  kumar" });
    expect(again.returning).toBe(true);
    expect(again.patientId).toBe(first.patientId);

    // The wife, on the same phone: a second patient, and the household lists both.
    const wife = await register(camp.id, { name: "Sunita Devi", ageYears: 47, sex: "female" });
    expect(wife.returning).toBe(false);
    expect(wife.patientId).not.toBe(first.patientId);
    const household = await householdOf(db, staff.actor, "9876511111");
    expect(household.map((h) => h.patientId).sort()).toEqual([first.patientId, wife.patientId].sort());

    // Registering the same patient twice at one camp returns the one registration.
    const dup = await register(camp.id);
    expect(dup.registration.id).toBe(first.registration.id);
  });

  it("spec #1156 D3 (capture) — registration records WhatsApp/SMS consent with the time and the staff member", async () => {
    const camp = await mkCamp();
    const yes = await register(camp.id);
    expect(yes.registration).toMatchObject({
      consentWhatsapp: true, consentSms: true, consentAt: AT_CAMP, consentBy: staff.id,
    });
    const no = await register(camp.id, { name: "Mohan Lal", phone: "9876522222", consent: { whatsapp: false, sms: false } });
    expect(no.registration).toMatchObject({ consentWhatsapp: false, consentSms: false, consentAt: null, consentBy: null });
  });

  it("spec #1156 D4 — screening captures BP, sugar, Hb, SpO2, BMI and vision; a high-risk result is on the 2-hour call list", async () => {
    const camp = await mkCamp();
    const sick = await register(camp.id);
    const well = await register(camp.id, { name: "Mohan Lal", phone: "9876522222" });

    const s = await recordScreening(db, staff.actor, sick.registration.id, {
      bpSystolic: 190, bpDiastolic: 112, sugarMgdl: 320, hbGdl: 10.5, spo2: 97, heightCm: 165, weightKg: 70,
      visionLeft: "6/12", visionRight: "6/9",
    }, AT_CAMP);
    expect(s.highRisk).toBe(true);
    expect(s.flags).toEqual(expect.arrayContaining(["bp_high", "sugar_high"]));
    expect(s.screening.bmi).toBeCloseTo(25.7, 1);

    const ok = await recordScreening(db, staff.actor, well.registration.id, {
      bpSystolic: 124, bpDiastolic: 80, sugarMgdl: 110, hbGdl: 13, spo2: 98, heightCm: 170, weightKg: 65,
    }, AT_CAMP);
    expect(ok.highRisk).toBe(false);

    const list = await campCallList(db, staff.actor, { campId: camp.id }, AT_CAMP);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      registrationId: sick.registration.id, reason: "high_risk", dueBy: new Date(AT_CAMP.getTime() + 2 * 3600_000),
    });
    await expect(campCallList(db, outsider.actor, { campId: camp.id }, AT_CAMP)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("spec #1156 D6 — the guide books a slot with the same doctor, issues the pass, and the card prints on thermal and A4", async () => {
    const camp = await mkCamp();
    const r = await register(camp.id);
    await recordScreening(db, staff.actor, r.registration.id, { bpSystolic: 150, bpDiastolic: 95, sugarMgdl: 180 }, AT_CAMP);
    await recordCampConsult(db, staff.actor, r.registration.id, {
      doctorId: dr.doctorId, findings: "Raised BP and sugar", advice: "HbA1c and lipid profile at the hospital",
      medicines: [{ name: "Amlodipine 5 mg", dose: "1 tab", frequency: "once daily", days: 5, qty: 5 }],
    }, AT_CAMP);

    // No doctor named: the slot is with the doctor who saw the patient at the camp.
    const { pass, appointment } = await issueCampPass(db, staff.actor, r.registration.id, { slotStart: MON_0930 }, AT_CAMP);
    expect(appointment).not.toBeNull();
    const [appt] = await db.select().from(opdAppointments).where(eq(opdAppointments.id, appointment!.id));
    expect(appt).toMatchObject({ patientId: r.patientId, doctorId: dr.doctorId, status: "booked" });
    expect(pass).toMatchObject({ patientId: r.patientId, source: "camp", sourceRef: camp.id });
    expect(pass.code).toMatch(/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/);
    // Valid through the 15th IST day after the camp: 31 Aug 2026, 23:59:59.999 IST.
    expect(pass.validTo.toISOString()).toBe("2026-08-31T18:29:59.999Z");

    const thermal = await renderCampCard(db, testCfg, staff.actor, r.registration.id, "thermal");
    expect(thermal.page).toEqual({ widthMm: 72, heightMm: null });
    const a4 = await renderCampCard(db, testCfg, staff.actor, r.registration.id, "a4");
    expect(a4.page).toEqual({ widthMm: 210, heightMm: 297 });
    for (const doc of [thermal, a4]) {
      expect(doc.html).toContain("Ramesh Kumar");
      expect(doc.html).toContain(r.uhid);
      expect(doc.html).toContain(pass.code);
      expect(doc.html).toContain("Dr Camp Physician");
      expect(doc.html).toContain("150/95"); // the findings
      expect(doc.html).toContain("17 Aug 2026"); // the slot
      expect(doc.html).toContain("09:30");
      expect(doc.html).toContain("31 Aug 2026"); // valid till
      expect(doc.html).toContain("<svg"); // the patient's signed QR
    }
  });
});
