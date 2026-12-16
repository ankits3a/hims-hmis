import { and, eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { issuePaidInvoice, mkCashier, openSessionFor } from "../../../../test/helpers/billing";
import { ensureRole, mkUser } from "../../../../test/helpers/opd";
import { seedPharmacyBase, stockIn } from "../../../../test/helpers/pharmacy";
import { grantPermissionToRole } from "../../../kernel/auth/permissions";
import { campRegistrations, notifications } from "../../../kernel/db/schema";
import { handleWhatsappInbound } from "../../../kernel/notify/inbound";
import { availableQty } from "../../materials";
import { openVisit } from "../../opd";
import {
  addCampCost, campCallList, campReport, campStockReconciliation, campsManifest, createCamp, dispenseCampMedicines,
  issueCampPass, issueCampStock, logCampCall, rebookCampVisit, receiveCampStock, recordScreening, registerAtCamp, returnCampStock,
} from "../index";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1156, spec docs/specs/1156-medical-camps.md (owner APPROVED 2026-12-07), the second PR:
 * D3's message half (no message without consent; a STOP reply ends them), D5 (camp stock with batches and the
 * pharmacist, reconciled on return), D7 (camp-day message, the reminder, the no-show, stop on visit), D9 (one
 * call list, a logged outcome, rebook) and D10 (the per-camp report).
 *
 * Every instant is passed in: nothing here reads the real clock.
 */
const CAMP_DAY = "2026-08-16"; // Sunday
const AT_CAMP = new Date("2026-08-16T06:00:00.000Z"); // 11:30 IST
const SLOT_MON = new Date("2026-08-17T04:00:00.000Z"); // Monday 09:30 IST
/** One patient per slot: the doctor's grid gives each booking its own start. */
const slotMon = (i: number) => new Date(SLOT_MON.getTime() + i * 10 * 60_000);
const SLOT_WED = new Date("2026-08-19T04:00:00.000Z"); // Wednesday 09:30 IST
const REMINDER_SUN = new Date("2026-08-16T12:30:00.000Z"); // 18:00 IST the day before the Monday slot
const TUE_0930 = new Date("2026-08-18T04:00:00.000Z");
const NO_SHOW_DUE = new Date("2026-08-18T03:30:00.000Z"); // 09:00 IST the day after the missed slot
const AUG_29 = new Date("2026-08-29T06:00:00.000Z"); // the pass ends 31 Aug: three days to go

describe("#1156 — medical camps v1, part 2 (server)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let staff: Awaited<ReturnType<typeof mkUser>>;
  let pharm: Awaited<ReturnType<typeof mkUser>>;
  let campPharm: Awaited<ReturnType<typeof mkUser>>;
  let campId: string;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { fx?.unregister(); await teardown(); });
  beforeEach(async () => {
    await truncateAll(db);
    fx?.unregister();
    fx = await seedPharmacyBase(db);
    await ensureRole(db, "t_camp_all");
    for (const p of campsManifest.permissions) await grantPermissionToRole(db, fx.registry, "t_camp_all", p);
    await grantPermissionToRole(db, fx.registry, "t_camp_all", "opd.visits.open");
    staff = await mkUser(db, "camp.staff", ["t_camp_all"]);
    await ensureRole(db, "t_camp_pharm");
    for (const p of ["camps.read", "camps.dispense"]) await grantPermissionToRole(db, fx.registry, "t_camp_pharm", p);
    pharm = await mkUser(db, "camp.pharm", ["t_camp_pharm"]); // the hospital pharmacist who issues
    campPharm = await mkUser(db, "camp.pharm2", ["t_camp_pharm"]); // the pharmacist at the camp, who receives
    campId = (await createCamp(db, staff.actor, {
      title: "Village health camp", campDate: CAMP_DAY, place: "School", theme: "general", team: [], doctorIds: [fx.doctor.doctorId],
    }, AT_CAMP)).id;
  });

  const reg = (name: string, phone: string, consent: { whatsapp: boolean; sms: boolean }) => registerAtCamp(db, staff.actor, {
    campId, name, phone, ageYears: 50, sex: "male", village: "Village A", consent,
  }, AT_CAMP);
  const campRows = (patientId: string) => db.select().from(notifications)
    .where(and(eq(notifications.patientId, patientId), eq(notifications.refType, "camp_registration")));

  it("spec #1156 D3 (messages) — no camp message without consent; a STOP reply on WhatsApp ends them", async () => {
    const both = await reg("Ramesh Kumar", "9876511111", { whatsapp: true, sms: true });
    const waOnly = await reg("Suresh Kumar", "9876522222", { whatsapp: true, sms: false });
    const smsOnly = await reg("Mahesh Kumar", "9876533333", { whatsapp: false, sms: true });
    const none = await reg("Dinesh Kumar", "9876544444", { whatsapp: false, sms: false });
    for (const [i, r] of [both, waOnly, smsOnly, none].entries()) {
      await issueCampPass(db, staff.actor, r.registration.id, { slotStart: slotMon(i) }, AT_CAMP);
    }
    expect(await campRows(none.patientId)).toEqual([]);
    const booked = (rows: (typeof notifications.$inferSelect)[]) => rows.find((n) => n.templateKey.startsWith("patient_camp_booked"))!;
    expect(booked(await campRows(both.patientId))).toMatchObject({ templateKey: "patient_camp_booked", rung: 0 }); // WhatsApp, SMS behind it
    expect(booked(await campRows(waOnly.patientId))).toMatchObject({ templateKey: "patient_camp_booked_wa", rung: 0 }); // WhatsApp only
    expect(booked(await campRows(smsOnly.patientId))).toMatchObject({ templateKey: "patient_camp_booked", rung: 1 }); // straight to SMS

    // The patient replies STOP on WhatsApp: every camp message stops, and nothing new is queued for them.
    const result = await handleWhatsappInbound(db, {
      entry: [{ changes: [{ value: { messages: [{ from: "919876511111", type: "text", text: { body: " Stop " } }] } }] }],
    }, TUE_0930);
    expect(result.stopped).toEqual([both.patientId]);
    const [stoppedReg] = await db.select().from(campRegistrations).where(eq(campRegistrations.id, both.registration.id));
    expect(stoppedReg).toMatchObject({ messagesStoppedAt: TUE_0930, messagesStoppedVia: "whatsapp_reply" });
    expect((await campRows(both.patientId)).every((n) => n.status !== "queued")).toBe(true);
    await rebookCampVisit(db, staff.actor, both.registration.id, { slotStart: SLOT_WED }, TUE_0930);
    expect((await campRows(both.patientId)).every((n) => n.status !== "queued")).toBe(true);
    expect((await campRows(smsOnly.patientId)).some((n) => n.status === "queued")).toBe(true);
  });

  it("spec #1156 D5 — camp stock goes out with batches, is dispensed by the pharmacist, and is reconciled on return", async () => {
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-2601", qtyBase: 100 });
    const before = await availableQty(db, fx.storeId, fx.item.crocin);
    const issued = await issueCampStock(db, pharm.actor, campId, { fromStoreId: fx.storeId, lines: [{ itemId: fx.item.crocin, qty: 20 }] }, AT_CAMP);
    expect(issued.lines).toEqual([expect.objectContaining({ itemId: fx.item.crocin, batchNo: "CR-2601", qty: 20 })]);
    // Two people: the issuer cannot receive their own transfer; the camp's pharmacist does.
    await expect(receiveCampStock(db, pharm.actor, campId, { direction: "in" }, AT_CAMP)).rejects.toMatchObject({ code: "transfer_self_receipt" });
    expect(await receiveCampStock(db, campPharm.actor, campId, { direction: "in" }, AT_CAMP)).toEqual({ received: 20 });

    const r = await reg("Ramesh Kumar", "9876511111", { whatsapp: true, sms: true });
    const given = await dispenseCampMedicines(db, campPharm.actor, r.registration.id, { lines: [{ itemId: fx.item.crocin, qty: 6 }] }, AT_CAMP);
    expect(given.lines).toEqual([expect.objectContaining({ itemId: fx.item.crocin, batchNo: "CR-2601", qty: 6, dispensedBy: campPharm.id })]);
    await expect(dispenseCampMedicines(db, campPharm.actor, r.registration.id, { lines: [{ itemId: fx.item.crocin, qty: 50 }] }, AT_CAMP))
      .rejects.toMatchObject({ code: "not_enough_camp_stock" });
    const nobody = await mkUser(db, "camp.nobody", []);
    await expect(dispenseCampMedicines(db, nobody.actor, r.registration.id, { lines: [{ itemId: fx.item.crocin, qty: 1 }] }, AT_CAMP))
      .rejects.toMatchObject({ code: "forbidden" });

    await returnCampStock(db, campPharm.actor, campId, { toStoreId: fx.storeId }, TUE_0930);
    expect(await receiveCampStock(db, pharm.actor, campId, { direction: "back" }, TUE_0930)).toEqual({ received: 14 });
    expect(await availableQty(db, fx.storeId, fx.item.crocin)).toBe(before - 6);
    const rec = await campStockReconciliation(db, staff.actor, campId);
    expect(rec.lines).toEqual([expect.objectContaining({ itemId: fx.item.crocin, batchNo: "CR-2601", issued: 20, dispensed: 6, returned: 14, missing: 0 })]);
  });

  it("spec #1156 D7 — the camp-day message, the reminder the day before, the no-show the next day, and every message stops on a visit", async () => {
    const a = await reg("Ramesh Kumar", "9876511111", { whatsapp: true, sms: true });
    const b = await reg("Suresh Kumar", "9876522222", { whatsapp: true, sms: true });
    await issueCampPass(db, staff.actor, a.registration.id, { slotStart: SLOT_MON }, AT_CAMP);
    await issueCampPass(db, staff.actor, b.registration.id, { slotStart: slotMon(1) }, AT_CAMP);
    const rowsA = await campRows(a.patientId);
    expect(rowsA.find((n) => n.templateKey === "patient_camp_booked")).toMatchObject({ status: "queued", scheduledFor: null });
    expect(rowsA.find((n) => n.templateKey === "patient_camp_reminder")).toMatchObject({ status: "queued", scheduledFor: REMINDER_SUN });

    // A comes to the hospital: everything still queued for A stops.
    await openVisit(db, staff.actor, { patientId: a.patientId, departmentId: fx.deptId, doctorId: fx.doctor.doctorId }, SLOT_MON);
    expect((await campRows(a.patientId)).filter((n) => n.status === "queued")).toEqual([]);

    // B misses the slot: on the call list the next morning, not before.
    const tue = await campCallList(db, staff.actor, { campId }, TUE_0930);
    expect(tue).toEqual([expect.objectContaining({ registrationId: b.registration.id, reason: "no_show", dueBy: NO_SHOW_DUE })]);
    const monEvening = await campCallList(db, staff.actor, { campId }, new Date("2026-08-17T13:00:00.000Z"));
    expect(monEvening).toEqual([]);
  });

  it("spec #1156 D9 — one call list (high risk, booked but not visited, no-show); each call is logged with an outcome; rebook from the list", async () => {
    const sick = await reg("Ramesh Kumar", "9876511111", { whatsapp: true, sms: true });
    await recordScreening(db, staff.actor, sick.registration.id, { bpSystolic: 196, bpDiastolic: 118 }, AT_CAMP);
    const missed = await reg("Suresh Kumar", "9876522222", { whatsapp: true, sms: true });
    await issueCampPass(db, staff.actor, missed.registration.id, { slotStart: SLOT_MON }, AT_CAMP);
    const noSlot = await reg("Mahesh Kumar", "9876533333", { whatsapp: false, sms: true });
    await issueCampPass(db, staff.actor, noSlot.registration.id, {}, AT_CAMP);

    // High risk at once; the no-show the morning after the slot; the unused pass three days before it ends.
    expect((await campCallList(db, staff.actor, { campId }, AT_CAMP)).map((r) => [r.registrationId, r.reason]))
      .toEqual([[sick.registration.id, "high_risk"]]);
    const tue = await campCallList(db, staff.actor, { campId }, TUE_0930);
    expect(tue.map((r) => r.reason).sort()).toEqual(["high_risk", "no_show"]);

    // No answer: still on the list, due again in four hours. Reached and coming: off the list.
    await logCampCall(db, staff.actor, sick.registration.id, { outcome: "no_answer" }, TUE_0930);
    const after = await campCallList(db, staff.actor, { campId }, TUE_0930);
    expect(after.find((r) => r.registrationId === sick.registration.id)).toMatchObject({
      dueBy: new Date(TUE_0930.getTime() + 4 * 3600_000), attempts: 1, lastOutcome: "no_answer",
    });
    await logCampCall(db, staff.actor, sick.registration.id, { outcome: "coming", note: "Son will bring him Thursday" }, TUE_0930);
    expect((await campCallList(db, staff.actor, { campId }, TUE_0930)).map((r) => r.registrationId)).toEqual([missed.registration.id]);

    // Rebook the no-show from the list: the new slot is in the future, so the row goes.
    await rebookCampVisit(db, staff.actor, missed.registration.id, { slotStart: SLOT_WED }, TUE_0930);
    expect(await campCallList(db, staff.actor, { campId }, TUE_0930)).toEqual([]);

    // The pass with no slot, unused, three days before it ends.
    expect((await campCallList(db, staff.actor, { campId }, AUG_29)).find((r) => r.registrationId === noSlot.registration.id))
      .toMatchObject({ reason: "booked_not_visited" });
  });

  it("spec #1156 D10 — the per-camp report: registered, high risk, booked, visited within the pass, revenue at 30 and 90 days, against the cost", async () => {
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-2601", qtyBase: 100 }); // landed cost 500 paise a tablet
    await issueCampStock(db, pharm.actor, campId, { fromStoreId: fx.storeId, lines: [{ itemId: fx.item.crocin, qty: 20 }] }, AT_CAMP);
    await receiveCampStock(db, campPharm.actor, campId, { direction: "in" }, AT_CAMP);
    const a = await reg("Ramesh Kumar", "9876511111", { whatsapp: true, sms: true });
    const b = await reg("Suresh Kumar", "9876522222", { whatsapp: true, sms: true });
    await reg("Mahesh Kumar", "9876533333", { whatsapp: true, sms: true });
    await recordScreening(db, staff.actor, b.registration.id, { sugarMgdl: 350 }, AT_CAMP);
    await dispenseCampMedicines(db, campPharm.actor, a.registration.id, { lines: [{ itemId: fx.item.crocin, qty: 6 }] }, AT_CAMP);
    await issueCampPass(db, staff.actor, a.registration.id, { slotStart: SLOT_MON }, AT_CAMP);
    await issueCampPass(db, staff.actor, b.registration.id, { slotStart: slotMon(1) }, AT_CAMP);
    await addCampCost(db, staff.actor, campId, { label: "Tent, transport and food", amountPaise: 150_000 }, AT_CAMP);

    // A comes on Monday (free consult) and pays for a test; again on day 40 (inside 90 days, outside 30).
    const { encounter } = await openVisit(db, staff.actor, { patientId: a.patientId, departmentId: fx.deptId, doctorId: fx.doctor.doctorId }, SLOT_MON);
    const cashier = await mkCashier(db, "camp.cashier");
    await openSessionFor(db, { id: cashier.id }, 100_000);
    await issuePaidInvoice(db, cashier, { patientId: a.patientId, serviceId: fx.base.genericServiceId, encounterId: encounter.id }, SLOT_MON);
    await issuePaidInvoice(db, cashier, { patientId: a.patientId, serviceId: fx.base.genericServiceId }, new Date("2026-09-25T05:00:00.000Z"));

    const report = await campReport(db, staff.actor, campId, new Date("2026-12-01T00:00:00.000Z"));
    expect(report).toMatchObject({
      registered: 3, highRisk: 1, booked: 2, visitedWithinPass: 1,
      medicinesCostPaise: 3_000, otherCostsPaise: 150_000,
    });
    expect(report.revenue30Paise).toBeGreaterThan(0);
    expect(report.revenue90Paise).toBe(report.revenue30Paise * 2);
  });
});
