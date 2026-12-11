import { ConflictException } from "@nestjs/common";
import { and, asc, eq, lt } from "drizzle-orm";
import { HR_EXIT_ITEMS, newId } from "@hmis/contracts";
import { hrChecklistItems, hrStaff } from "../../kernel/db/schema";
import { withTx } from "../../kernel/db/client";
import { appendEvent } from "../../kernel/events/append";
import { raiseNotice } from "../../kernel/alerts/notices";
import { deactivateLogin } from "../../kernel/auth/users-admin.controller";
import { dutiesOf, endPlacesOfLeaver, leaveDeciders } from "../roster";
import { addDays, istDate, istMidnight, isIsoDate, shortDate } from "./dates";
import { HrError } from "./errors";
import { hrNoticeRecorded, hrStaffLeft } from "./events";
import { jobsOf } from "./staff";
import type { Actor, HrExitReason } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { StaffRow } from "./staff";

/**
 * HR-0 (#1178) — LEAVING IN ONE STEP.
 *
 * Notice records the last working day and the reason category, opens the seven exit items, and tells
 * the department's roster publishers which of the person's PUBLISHED duties fall after that day — once,
 * with dates and a name, never the reason. Access then closes by itself: the worker's `closeAccessDue`
 * (every 15 minutes) finds every person on notice whose last working day has ended in IST and closes
 * them. "Exit now" (death, dismissal, absconding) closes at once. NEITHER WAITS FOR THE CHECKLIST: the
 * final settlement is independent of clearance (policy section 15); open items stay with HR.
 * The attendance link stays: payroll needs the history for the settlement.
 */

/** The exit job's actor, and the actor of the roster consequence of an HR exit (act `close_leaver_places`). */
export const HR_EXIT_ACTOR: Actor = { type: "system", id: "hr-exit" };
export const NOTICE_DUTIES_TO_COVER = "hr_duties_to_cover";
/** How far ahead a leaver's published duties are looked for: a roster is published a month or two ahead. */
export const DUTY_LOOKAHEAD_DAYS = 92;
const MAX_DATES_IN_NOTICE = 10;

async function openExitChecklist(tx: Tx, staffId: string): Promise<void> {
  await tx.insert(hrChecklistItems).values(HR_EXIT_ITEMS.map((itemKey) => ({ id: newId(), staffId, list: "exit", itemKey })))
    .onConflictDoNothing();
}

/**
 * The IST dates of `userId`'s published duties that START on or after 00:00 IST of the day after
 * `lastWorkingDay`. A night that starts on the last working day is that day's duty, worked.
 */
export async function dutyDatesAfter(exec: Db | Tx, userId: string, lastWorkingDay: string): Promise<string[]> {
  const from = istMidnight(addDays(lastWorkingDay, 1));
  const to = istMidnight(addDays(lastWorkingDay, 1 + DUTY_LOOKAHEAD_DAYS));
  const duties = await dutiesOf(exec, userId, from, to);
  return [...new Set(duties.filter((d) => d.kind !== "off" && d.startsAt >= from).map((d) => istDate(d.startsAt)))].sort();
}

/**
 * ONE notice per leaver per last working day (keyed, so a repeat tells nobody twice) to the roster
 * publishers of the person's department on that day (hospital-wide publishers when there is none).
 * Nobody is told about a person with no login (no roster duties can be theirs) or with no duty after.
 */
export async function tellPublishers(db: Db, staff: StaffRow, lastWorkingDay: string, now: Date): Promise<{ dutiesAfter: number; notified: number }> {
  if (staff.userId === null) return { dutiesAfter: 0, notified: 0 };
  const dates = await dutyDatesAfter(db, staff.userId, lastWorkingDay);
  if (dates.length === 0) return { dutiesAfter: 0, notified: 0 };
  const job = (await jobsOf(db, [staff.id], lastWorkingDay)).get(staff.id);
  const publishers = await leaveDeciders(db, job?.departmentId ?? null, staff.userId);
  const shown = dates.slice(0, MAX_DATES_IN_NOTICE).map(shortDate).join(", ");
  const more = dates.length > MAX_DATES_IN_NOTICE ? ` +${dates.length - MAX_DATES_IN_NOTICE} more` : "";
  let notified = 0;
  for (const userId of publishers) {
    if (await raiseNotice(db, {
      userId, kind: NOTICE_DUTIES_TO_COVER, title: "Duties to cover",
      body: `${staff.fullName} · last day ${shortDate(lastWorkingDay)} · ${shown}${more}`,
      refType: "hr_staff", refId: staff.id, sourceKey: `hr-duties:${staff.id}:${lastWorkingDay}`, at: now,
    })) notified += 1;
  }
  return { dutiesAfter: dates.length, notified };
}

/** NOTICE: on notice from today, the last working day, the reason category, seven exit items; then the publishers are told. */
export async function recordNotice(db: Db, actor: Actor, staffId: string, lastWorkingDay: string, exitReason: HrExitReason, now: Date): Promise<void> {
  const today = istDate(now);
  const staff = await withTx(db, async (tx) => {
    const s = (await tx.select().from(hrStaff).where(eq(hrStaff.id, staffId)).for("update"))[0];
    if (s === undefined) throw new HrError("staff_not_found");
    if (s.lifecycle === "left") throw new HrError("already_left");
    if (!isIsoDate(lastWorkingDay) || lastWorkingDay < s.joiningDate) throw new HrError("bad_dates", { field: "lastWorkingDay" });
    await tx.update(hrStaff).set({
      lifecycle: "on_notice", noticeGivenOn: s.lifecycle === "on_notice" ? s.noticeGivenOn : today, lastWorkingDay, exitReason,
      updatedBy: actor.id, updatedAt: now,
    }).where(eq(hrStaff.id, staffId));
    await openExitChecklist(tx, staffId);
    return s;
  });
  // Told AFTER the notice is committed: a bell row about a notice that rolled back would point at nothing.
  const told = await tellPublishers(db, staff, lastWorkingDay, now);
  await withTx(db, (tx) => appendEvent(tx, hrNoticeRecorded.make({ actor, occurredAt: now, payload: { staffId, lastWorkingDay, ...told } })));
}

/**
 * CLOSE ONE PERSON: Left, the login off (the administrator's own deactivate, `deactivateLogin`: every
 * session ends, phones included, and their notification addresses go), every roster place ended at
 * 00:00 IST of the day after the last working day, and `hr.staff_left`. The record must be locked by the caller.
 */
async function closeOne(tx: Tx, actor: Actor, staff: StaffRow, lastWorkingDay: string, via: "job" | "now", now: Date): Promise<void> {
  let sessionsRevoked = 0;
  let placesEnded = 0;
  if (staff.userId !== null) {
    sessionsRevoked = (await deactivateLogin(tx, actor, staff.userId)).sessionsRevoked;
    placesEnded = (await endPlacesOfLeaver(tx, HR_EXIT_ACTOR, staff.userId, istMidnight(addDays(lastWorkingDay, 1)))).ended;
  }
  await tx.update(hrStaff).set({ lifecycle: "left", leftAt: now, updatedBy: actor.id, updatedAt: now }).where(eq(hrStaff.id, staff.id));
  await appendEvent(tx, hrStaffLeft.make({
    actor, occurredAt: now, payload: { staffId: staff.id, userId: staff.userId, lastWorkingDay, via, sessionsRevoked, placesEnded },
  }));
}

/** EXIT NOW (death, dismissal, absconding): the same close, at once, for a last working day on or before today. */
export async function exitNow(db: Db, actor: Actor, staffId: string, lastWorkingDay: string, exitReason: HrExitReason, now: Date): Promise<void> {
  const today = istDate(now);
  if (!isIsoDate(lastWorkingDay)) throw new HrError("bad_dates", { field: "lastWorkingDay" });
  if (lastWorkingDay > today) throw new HrError("last_day_in_future");
  const staff = await withTx(db, async (tx) => {
    const s = (await tx.select().from(hrStaff).where(eq(hrStaff.id, staffId)).for("update"))[0];
    if (s === undefined) throw new HrError("staff_not_found");
    if (s.lifecycle === "left") throw new HrError("already_left");
    if (lastWorkingDay < s.joiningDate) throw new HrError("bad_dates", { field: "lastWorkingDay" });
    await tx.update(hrStaff).set({
      lifecycle: "on_notice", noticeGivenOn: s.noticeGivenOn ?? today, lastWorkingDay, exitReason, updatedBy: actor.id, updatedAt: now,
    }).where(eq(hrStaff.id, staffId));
    await openExitChecklist(tx, staffId);
    await closeOne(tx, actor, { ...s, lastWorkingDay }, lastWorkingDay, "now", now);
    return s;
  });
  await tellPublishers(db, staff, lastWorkingDay, now);
}

/**
 * THE EXIT JOB (`kernel/worker/jobs.ts`, every 15 minutes): every person on notice whose last working
 * day is before today in IST at `now` is closed, one transaction each. A close the lockout rule refuses
 * (the leaver is the last full administrator) stays on notice and is counted: somebody must appoint a
 * second administrator first, and the next run tries again.
 */
export async function closeAccessDue(db: Db, now: Date = new Date()): Promise<{ closed: number; refused: number }> {
  const today = istDate(now);
  const due = await db.select({ id: hrStaff.id }).from(hrStaff)
    .where(and(eq(hrStaff.lifecycle, "on_notice"), lt(hrStaff.lastWorkingDay, today))).orderBy(asc(hrStaff.lastWorkingDay));
  let closed = 0;
  let refused = 0;
  for (const { id } of due) {
    try {
      const did = await withTx(db, async (tx) => {
        const s = (await tx.select().from(hrStaff).where(eq(hrStaff.id, id)).for("update"))[0];
        if (s === undefined || s.lifecycle !== "on_notice" || s.lastWorkingDay === null || s.lastWorkingDay >= today) return false;
        await closeOne(tx, HR_EXIT_ACTOR, s, s.lastWorkingDay, "job", now);
        return true;
      });
      if (did) closed += 1;
    } catch (e) {
      if (e instanceof ConflictException) { refused += 1; continue; }
      throw e;
    }
  }
  return { closed, refused };
}
