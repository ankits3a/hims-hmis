import { eq } from "drizzle-orm";
import { earnsOvertime, earnsOvertimeByDefault, hrLeaveRuleBody } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { attDays, attHolidays, attRoster, attStaff, hrLeaveLedger, rosterHolidays, staffAbsences, users } from "../../kernel/db/schema";
import { withTx } from "../../kernel/db/client";
import { createUser } from "../../kernel/auth/identity";
import { workedDays } from "../attendance";
import { compOffEarned, runCompOff } from "./comp-off";
import { compOffFree, compOffWalk, lapsesDue } from "./comp-off-lots";
import { addDays } from "./dates";
import { belowZeroByTaken, beyondFor, writeEntry } from "./leave";
import { adjustLeave, myLeaveReply, openingBalances, staffLeaveReply } from "./leave-desk";
import { closeLeaveYear } from "./leave-jobs";
import { overtimeCsvRows, overtimeMonth } from "./overtime";
import { payableOf, shiftMinutes } from "./overtime-hours";
import { joinStaff } from "./staff";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { Entry } from "./leave";

/** HR-9 (#1236) — the arithmetic the acceptance tests do not reach, and what comp off must leave alone. Fixed dates: every instant is passed in. */
const D = "2027-03-01";
let n = 0;
const row = (onDate: string, days: number, source: Entry["source"], over: Partial<Entry> = {}): Entry => ({
  id: `e${String(++n)}`, staffId: "s", kind: "comp_off", onDate, days, source, absenceId: null, period: source === "earned" ? onDate : null,
  by: "t", reason: null, createdAt: new Date(n), ...over,
});
const lapseRow = (l: { onDate: string; days: number; period: string }): Entry => row(l.onDate, l.days, "lapse", { period: l.period });

describe("comp-off days (#1236)", () => {
  it("a leave uses the oldest day still good; what is left of a day lapses on its own 61st day", () => {
    const rows = [row(D, 0.5, "earned"), row(addDays(D, 5), 1, "earned"), row(addDays(D, 20), -1, "taken", { absenceId: "a1" })];
    expect(compOffWalk(rows).lots).toEqual([{ date: D, unused: 0 }, { date: addDays(D, 5), unused: 0.5 }]);
    expect(lapsesDue(rows, addDays(D, 65))).toEqual([]);
    const due = lapsesDue(rows, addDays(D, 66));
    expect(due).toEqual([{ onDate: addDays(D, 66), days: -0.5, period: addDays(D, 5), back: false }]);

    // The leave is cancelled after both days have passed: each day lapses for what is now unused, once.
    const later = [...rows, ...due.map(lapseRow), row(addDays(D, 20), 1, "returned", { absenceId: "a1" })];
    const more = lapsesDue(later, addDays(D, 70));
    expect(more.map((l) => [l.period, l.days])).toEqual([[D, -0.5], [`${addDays(D, 5)}#2`, -0.5]]);
    const settled = [...later, ...more.map(lapseRow)];
    expect(settled.reduce((s, e) => s + e.days, 0)).toBe(0);
    expect(lapsesDue(settled, addDays(D, 200))).toEqual([]);
  });

  it("a leave inside the 60 days that is approved after them takes the lapse back", () => {
    const rows = [row(D, 1, "earned"), lapseRow({ onDate: addDays(D, 61), days: -1, period: D }), row(addDays(D, 60), -1, "taken", { absenceId: "a1" })];
    const due = lapsesDue(rows, addDays(D, 62));
    expect(due).toEqual([{ onDate: addDays(D, 61), days: 1, period: `${D}#2`, back: true }]);
    expect(lapsesDue([...rows, ...due.map(lapseRow)], addDays(D, 63))).toEqual([]);
  });

  it("a leave after the 60th day cannot use the day, and reads beyond the balance", () => {
    const rows = [row(D, 1, "earned")];
    expect(compOffFree(rows, addDays(D, 60))).toBe(1);
    expect(compOffFree(rows, addDays(D, 61))).toBe(0);
    expect(beyondFor(rows, "comp_off", 1, null, addDays(D, 60)).beyond).toBe(0);
    expect(beyondFor(rows, "comp_off", 1, null, addDays(D, 61)).beyond).toBe(1);
    const taken = row(addDays(D, 61), -1, "taken", { absenceId: "a1" });
    expect(belowZeroByTaken([...rows, taken], () => null).get(taken.id)).toBe(1);
  });
});

describe("overtime hours (#1236)", () => {
  it("counts whole minutes: the machine's 8.83 h on an 8 h 20 min shift is exactly half an hour", () => {
    expect(payableOf(2, { hours: 8.83, start: "08:00", end: "16:20" }, true)).toMatchObject({ payableHours: 0.5, why: null });
    expect(shiftMinutes("20:00", "08:00")).toBe(720);
    expect(shiftMinutes("08:00", "08:00")).toBe(1440);
    expect(shiftMinutes(null, "08:00")).toBe(480);
    expect(payableOf(2, undefined, true).why).toBe("no_day");
    expect(payableOf(2, { hours: null, start: null, end: null }, true).why).toBe("no_hours");
    expect(payableOf(2, { hours: 8, start: null, end: null }, true).why).toBe("not_beyond_shift");
    expect(compOffEarned({ hours: 8, start: "08:00", end: "20:00" })).toBe(0.5);
  });

  it("who earns by default, and HR's yes or no over it", () => {
    expect(["staff_nurse", "technician", "pharmacist", "admin", "support"].every((g) => earnsOvertimeByDefault(g, "permanent"))).toBe(true);
    for (const g of ["ward_sister", "nursing_superintendent", "professor", null]) expect(earnsOvertimeByDefault(g, "permanent")).toBe(false);
    for (const t of ["resident", "intern", "guest_consultant", "outsourced", "to_confirm"]) expect(earnsOvertimeByDefault("staff_nurse", t)).toBe(false);
    expect(earnsOvertime({ grade: "staff_nurse", employmentType: "fixed_term", earnsOvertime: null })).toBe(true);
    expect(earnsOvertime({ grade: "staff_nurse", employmentType: "fixed_term", earnsOvertime: false })).toBe(false);
    expect(earnsOvertime({ grade: null, employmentType: "outsourced", earnsOvertime: true })).toBe(true);
  });
});

describe("comp off in the ledger (#1236)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => { await teardown(); });
  beforeEach(async () => { await truncateAll(db); });
  const actor: Actor = { type: "system", id: "test" };
  const join = (code: string, pin?: string): Promise<string> => withTx(db, async (tx) => {
    if (pin !== undefined) await tx.insert(attStaff).values({ pin, name: code, dept: "Nursing", status: "active" });
    return joinStaff(tx, actor, { staffCode: code, fullName: code, joiningDate: "2025-01-01", employmentType: "permanent", ...(pin === undefined ? {} : { attendancePin: pin }) }, "2027-03-02");
  });
  const at = (date: string, clock = "02:30"): Date => new Date(`${date}T${clock}:00+05:30`);
  const rowsOf = async (id: string) => (await db.select().from(hrLeaveLedger).where(eq(hrLeaveLedger.hrStaffId, id))).filter((r) => r.kind === "comp_off").map((r) => [r.source, Number(r.days)]);

  it("the year end leaves comp off alone; opening balances and rules refuse it; HR may adjust it; nobody else's reply changes", async () => {
    const id = await join("EMP-1");
    const other = await join("EMP-2");
    await withTx(db, (tx) => writeEntry(tx, actor, { staffId: id, kind: "comp_off", onDate: "2026-12-20", days: 1, source: "earned", period: "2026-12-20" }));
    await closeLeaveYear(db, at("2027-01-01", "02:00"));
    expect(await rowsOf(id)).toEqual([["earned", 1]]);
    expect((await staffLeaveReply(db, other, "2027-01-01")).balances.map((b) => b.kind)).not.toContain("comp_off");

    const dry = await withTx(db, (tx) => openingBalances(tx, actor, { csv: "EMP-1,comp_off,2", dryRun: true }, "2027-01-02"));
    expect(dry.errors).toEqual([{ line: 1, code: "bad_kind", staffCode: "EMP-1" }]);
    expect(hrLeaveRuleBody.safeParse({ employmentType: "permanent", kind: "comp_off", daysPerYear: 5, accrual: "yearly", carryForwardCap: null, effectiveFrom: "2027-01-01" }).success).toBe(false);

    await withTx(db, (tx) => adjustLeave(tx, actor, id, { kind: "comp_off", days: 0.5, reason: "Late punch" }, "2027-01-02"));
    expect((await staffLeaveReply(db, id, "2027-01-02")).balances.find((b) => b.kind === "comp_off")).toMatchObject({ name: "Comp off", balance: 1.5 });
    // Both days lapse, each after its own 60 days.
    await runCompOff(db, at("2027-02-19"));
    expect(await rowsOf(id)).toEqual([["earned", 1], ["adjustment", 0.5], ["lapse", -1]]);
    await runCompOff(db, at("2027-03-04"));
    expect(await rowsOf(id)).toEqual([["earned", 1], ["adjustment", 0.5], ["lapse", -1], ["lapse", -0.5]]);
    expect(await myLeaveReply(db, actor, "2027-01-02")).toEqual({ linked: false, balances: [] });
  });

  it("the month lists comp off earned, taken, lapsed and adjusted, signed as the ledger; a leave taken back leaves no row; the CSV is the same", async () => {
    const id = await join("EMP-1");
    const { id: userId } = await createUser(db, { username: "who", fullName: "Who", password: "s3cret-pass" });
    await db.insert(staffAbsences).values(["a1", "a2", "a3"].map((a, i) => ({
      id: a, userId, kind: "CL", startsAt: at(`2027-05-0${String(i + 1)}`), endsAt: at(`2027-05-0${String(i + 1)}`, "03:30"), status: "requested", requestedBy: userId, createdBy: userId, updatedBy: userId,
    })));
    const write = (onDate: string, days: number, source: Entry["source"], over: { period?: string; absenceId?: string; reason?: string } = {}): Promise<unknown> =>
      withTx(db, (tx) => writeEntry(tx, actor, { staffId: id, kind: "comp_off", onDate, days, source, ...over }));
    await write("2027-03-02", 1, "earned", { period: "2027-03-02" });
    await write("2027-03-05", -1, "taken", { absenceId: "a1" });
    await write("2027-03-09", -0.5, "taken", { absenceId: "a2" });
    await write("2027-03-09", 0.5, "returned", { absenceId: "a2" });
    await write("2027-03-11", -1.5, "lapse", { period: "2027-01-09" });
    await write("2027-03-11", 0.5, "lapse", { period: "2027-01-09#2" });
    await write("2027-03-20", 0.5, "adjustment", { reason: "Late punch" });
    await write("2027-04-01", 1, "earned", { period: "2027-04-01" });
    await withTx(db, (tx) => writeEntry(tx, actor, { staffId: id, kind: "CL", onDate: "2027-03-15", days: -1, source: "taken", absenceId: "a3" }));

    const reader: Actor = { type: "user", id: "reader" };
    const list = await withTx(db, (tx) => overtimeMonth(tx, reader, { month: "2027-03" }, "2027-04-02"));
    const want = [
      ["2027-03-02", "earned", 1], ["2027-03-05", "taken", -1], ["2027-03-11", "lapsed", -1.5], ["2027-03-11", "lapse_reversed", 0.5], ["2027-03-20", "adjusted", 0.5],
    ];
    expect(list.rows.map((r) => [r.onDate, r.status, r.compOffDays])).toEqual(want);
    expect(list.totals).toEqual({ payableHours: 0, waiting: 0, compOffEarned: 1, compOffTaken: 1, compOffLapsed: 1, compOffAdjusted: 0.5 });
    expect((await withTx(db, (tx) => overtimeMonth(tx, reader, { month: "2027-03", show: "comp_off" }, "2027-04-02"))).rows).toHaveLength(5);
    expect(overtimeCsvRows(list.rows).slice(1).map((r) => [r[3], r[5], r[9]])).toEqual([
      ["2027-03-02", "Earned", "1"], ["2027-03-05", "Taken", "-1"], ["2027-03-11", "Lapsed", "-1.5"], ["2027-03-11", "Lapse taken back", "0.5"], ["2027-03-20", "Adjusted by HR", "0.5"],
    ]);
  });

  it("a short day waits one night for the machine to settle it, so a night shift is not written as half a day; the hospital's own holiday list counts", async () => {
    const id = await join("EMP-1", "11");
    await db.insert(attDays).values({ pin: "11", date: D, firstIn: "20:00", lastOut: "00:10", hoursWorked: 4.2, status: "worked_on_off_day" });
    await runCompOff(db, at(addDays(D, 1)));
    expect(await rowsOf(id)).toEqual([]);
    await db.update(attDays).set({ lastOut: "08:00", hoursWorked: 12 });
    await runCompOff(db, at(addDays(D, 2)));
    expect(await rowsOf(id)).toEqual([["earned", 1]]);

    const { id: userId } = await createUser(db, { username: "who", fullName: "Who", password: "s3cret-pass" });
    expect(await db.select().from(users)).toHaveLength(1);
    const holiday = addDays(D, 3);
    await db.insert(rosterHolidays).values({ istDate: holiday, kind: "gazetted", declaredBy: userId, createdBy: userId, updatedBy: userId });
    await db.insert(attDays).values({ pin: "11", date: holiday, firstIn: "09:00", lastOut: "17:00", hoursWorked: 8, status: "on_time" });
    // Eight days on is out of the seven the job reads.
    await runCompOff(db, at(addDays(holiday, 8)));
    expect(await rowsOf(id)).toHaveLength(1);
    await runCompOff(db, at(addDays(holiday, 7)));
    expect(await rowsOf(id)).toEqual([["earned", 1], ["earned", 1]]);
  });

  it("workedDays: one punch is no hours; a department that works the holiday has none; the roster's times and day off are read", async () => {
    await db.insert(attStaff).values([{ pin: "21", name: "A", dept: "Nursing", status: "active" }, { pin: "22", name: "B", dept: "Anatomy", status: "active" }]);
    await db.insert(attHolidays).values([{ date: D, name: "Festival", dept: null }, { date: D, name: "Festival", dept: "Nursing", cancelled: true }]);
    await db.insert(attDays).values([
      { pin: "21", date: D, firstIn: "09:00", lastOut: null, hoursWorked: 0, status: "single_punch" },
      { pin: "22", date: D, firstIn: "09:00", lastOut: "17:00", hoursWorked: 8, status: "on_time" },
    ]);
    await db.insert(attRoster).values({ pin: "22", date: D, startTime: "09:00", endTime: "17:00", off: false });
    const days = await workedDays(db, ["21", "22"], D, D);
    expect(days.get(`21|${D}`)).toMatchObject({ hours: null, holiday: false, off: false });
    expect(days.get(`22|${D}`)).toMatchObject({ hours: 8, holiday: true, off: false, start: "09:00", end: "17:00" });
  });
});
