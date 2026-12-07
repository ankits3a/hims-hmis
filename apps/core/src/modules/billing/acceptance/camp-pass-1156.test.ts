import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { seedBillingBase } from "../../../../test/helpers/billing";
import { activateOpdVisitDefinition, ensureRole, mkDoctor, mkUser, seedOpdBase, seedOpdMasters } from "../../../../test/helpers/opd";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { campsManifest, createCamp, issueCampPass, registerAtCamp } from "../../camps";
import { openVisit, opdManifest, visitPassesByPhone, visitPassStanding } from "../../opd";
import { feeQuote } from "../charge-rules";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1156, spec docs/specs/1156-medical-camps.md (owner APPROVED 2026-12-07), D8:
 * the front desk recognises the camp pass by QR or phone number and the consult bills ₹0; an expired
 * or already-used pass is refused and the screen shows why. The QR is the patient's existing signed
 * card QR, so recognition by QR is "the scanner finds the patient" and is pinned where that lives;
 * this file pins what the pass does once the patient is found, and the phone lookup.
 *
 * Every instant is passed in: nothing here reads the real clock.
 */
const AT_CAMP = new Date("2026-08-16T06:00:00.000Z");
const MON = new Date("2026-08-17T04:30:00.000Z");
const THU = new Date("2026-08-20T04:30:00.000Z");
const SEP_1 = new Date("2026-09-01T04:30:00.000Z"); // the day after the pass ran out (31 Aug IST)

describe("#1156 D8 — the camp pass at the hospital desk", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let deptId: string;
  let dept2Id: string;
  let drId: string;
  let dr2Id: string;
  let clerk: Awaited<ReturnType<typeof mkUser>>;
  let staff: Awaited<ReturnType<typeof mkUser>>;
  let campId: string;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  beforeEach(async () => {
    await truncateAll(db);
    await seedOpdBase(db);
    await activateOpdVisitDefinition(db);
    const m = await seedOpdMasters(db);
    deptId = m.deptId;
    dept2Id = m.dept2Id;
    await seedBillingBase(db);
    const all = [0, 1, 2, 3, 4, 5, 6];
    drId = (await mkDoctor(db, { username: "d8dr", departmentId: deptId, roomId: m.roomId, weekdays: all })).doctorId;
    dr2Id = (await mkDoctor(db, { username: "d8dr2", departmentId: dept2Id, roomId: m.room2Id, weekdays: all })).doctorId;
    const registry = new ModuleRegistry();
    registry.install(opdManifest);
    registry.install(campsManifest);
    await syncPermissions(db, registry);
    // The front desk's own key: finding a pass by phone is the desk's work (`opd.visits.open`).
    await ensureRole(db, "t_desk");
    await grantPermissionToRole(db, registry, "t_desk", "opd.visits.open");
    clerk = await mkUser(db, "d8clerk", ["front_office", "cashier", "t_desk"]);
    await ensureRole(db, "t_camp_all");
    for (const p of campsManifest.permissions) await grantPermissionToRole(db, registry, "t_camp_all", p);
    staff = await mkUser(db, "d8staff", ["t_camp_all"]);
    campId = (await createCamp(db, staff.actor, {
      title: "Village health camp", campDate: "2026-08-16", place: "School", theme: "general",
      team: [], doctorIds: [drId],
    }, AT_CAMP)).id;
  });

  const passFor = async (name: string, phone: string) => {
    const r = await registerAtCamp(db, staff.actor, {
      campId, name, phone, ageYears: 40, sex: "female", village: "Village B", consent: { whatsapp: true, sms: true },
    }, AT_CAMP);
    const { pass } = await issueCampPass(db, staff.actor, r.registration.id, { doctorId: drId }, AT_CAMP);
    return { patientId: r.patientId, pass };
  };

  it("spec #1156 D8 — a valid pass makes the consult ₹0 and names the camp pass as the reason", async () => {
    const a = await passFor("Kamla Devi", "9876533333");
    const { encounter } = await openVisit(db, clerk.actor, { patientId: a.patientId, departmentId: deptId, doctorId: drId }, MON);
    expect(encounter.visitType).toBe("revisit");
    expect(encounter.visitPassId).toBe(a.pass.id);
    const quote = await feeQuote(db, encounter.id, MON);
    expect(quote.free).toBe(true);
    expect(quote.draft).toBeNull();
    expect(quote.freeReason).toMatchObject({ kind: "camp_pass", windowEndsOn: "2026-08-31" });
  });

  it("spec #1156 D8 — an already-used pass is refused, and the desk is told when it was used", async () => {
    const a = await passFor("Kamla Devi", "9876533333");
    await openVisit(db, clerk.actor, { patientId: a.patientId, departmentId: deptId, doctorId: drId }, MON);
    const standing = await visitPassStanding(db, a.patientId, THU);
    expect(standing).toMatchObject({ state: "used", code: a.pass.code, usedOn: "2026-08-17" });
    expect(standing.reason).toMatch(/used on 17 Aug 2026/);
    // A second consult, in another department so no follow-up window can free it: charged.
    const { encounter } = await openVisit(db, clerk.actor, { patientId: a.patientId, departmentId: dept2Id, doctorId: dr2Id }, THU);
    expect(encounter.visitType).toBe("new");
    expect(encounter.visitPassId).toBeNull();
    expect((await feeQuote(db, encounter.id, THU)).free).toBe(false);
  });

  it("spec #1156 D8 — an expired pass is refused, and the desk is told the date it ran out", async () => {
    const b = await passFor("Geeta Kumari", "9876544444");
    const standing = await visitPassStanding(db, b.patientId, SEP_1);
    expect(standing).toMatchObject({ state: "expired", code: b.pass.code });
    expect(standing.reason).toMatch(/expired on 31 Aug 2026/);
    const { encounter } = await openVisit(db, clerk.actor, { patientId: b.patientId, departmentId: deptId, doctorId: drId }, SEP_1);
    expect(encounter.visitType).toBe("new");
    expect((await feeQuote(db, encounter.id, SEP_1)).free).toBe(false);
  });

  it("spec #1156 D8 — the desk finds the pass by phone number, for everyone on that phone", async () => {
    const b = await passFor("Geeta Kumari", "9876544444");
    const found = await visitPassesByPhone(db, clerk.actor, "9876544444", THU);
    expect(found).toEqual([expect.objectContaining({ patientId: b.patientId, state: "usable", code: b.pass.code })]);
    expect(await visitPassesByPhone(db, clerk.actor, "9000000000", THU)).toEqual([]);
  });
});
