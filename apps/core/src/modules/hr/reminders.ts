import { Logger } from "@nestjs/common";
import { inArray } from "drizzle-orm";
import { HR_CREDENTIAL_NAMES, HR_CREDENTIAL_REMINDER_DAYS } from "@hmis/contracts";
import { hrCredentialReminders, hrStaff, users } from "../../kernel/db/schema";
import { raiseNotice } from "../../kernel/alerts/notices";
import { expiringCredentials, leaveDeciders } from "../roster";
import { addDays, daysBetween, istDate, istMidnight, longDate } from "./dates";
import { sendCaseReminders } from "./cases";
import { jobsOf } from "./staff";
import type { HrCredentialKey } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * HR-1 (#1179) — THE CREDENTIAL REMINDERS, daily at 07:00 IST (`kernel/worker/jobs.ts`,
 * `sendCredentialReminders`).
 *
 * On date D (IST at `now`), every credential whose `valid_to` falls on D+1..D+90 has `daysLeft`. Of the
 * thresholds 90, 60 and 30 that `daysLeft` has reached, those not yet spent are spent in ONE insert
 * (`hr_credential_reminders`, unique per credential and threshold — a concurrent run spends nothing),
 * and ONE notice goes for the smallest of them: a credential first seen inside 30 days is told once,
 * not three times. A second run the same day finds every threshold spent and sends nothing.
 *
 * Told: the holder ("Your BLS expires on 20 Mar 2027"), and the roster publishers of the holder's
 * department (the HR job in force; hospital-wide publishers when there is none), through the same
 * helper the leaver's "Duties to cover" uses (`leaveDeciders`). Kind `hr_credential_expiring`: a
 * notice (bell and phone), never relayed to WhatsApp or SMS (`kernel/notify/reach.ts`).
 * A credential with no end date is never reminded; a holder whose login is closed is skipped.
 */
export const NOTICE_CREDENTIAL_EXPIRING = "hr_credential_expiring";
const LOOKAHEAD_DAYS = Math.max(...HR_CREDENTIAL_REMINDER_DAYS);

export async function sendCredentialReminders(db: Db, now: Date = new Date()): Promise<{ due: number; reminded: number; notified: number }> {
  // HR-6 (#1184) — the case clocks ride this daily run rather than a job of their own. A failure there is
  // logged and never stops the credential reminders.
  await sendCaseReminders(db, now).catch((e: unknown) => { new Logger("HrReminders").warn(`case reminders failed: ${String(e)}`); });
  const today = istDate(now);
  const rows = await expiringCredentials(db, istMidnight(addDays(today, 1)), istMidnight(addDays(today, LOOKAHEAD_DAYS + 1)));
  if (rows.length === 0) return { due: 0, reminded: 0, notified: 0 };
  const userIds = [...new Set(rows.map((r) => r.userId))];
  const people = new Map((await db.select({ id: users.id, fullName: users.fullName, active: users.active }).from(users).where(inArray(users.id, userIds))).map((u) => [u.id, u]));
  const staff = new Map((await db.select({ id: hrStaff.id, userId: hrStaff.userId, fullName: hrStaff.fullName }).from(hrStaff).where(inArray(hrStaff.userId, userIds))).map((s) => [s.userId!, s]));
  const jobs = await jobsOf(db, [...staff.values()].map((s) => s.id), today);

  let reminded = 0;
  let notified = 0;
  for (const row of rows) {
    const person = people.get(row.userId);
    if (person === undefined || !person.active || row.validTo === null) continue;
    const expiresOn = istDate(row.validTo);
    const daysLeft = daysBetween(today, expiresOn);
    const reached = HR_CREDENTIAL_REMINDER_DAYS.filter((t) => daysLeft <= t);
    if (reached.length === 0) continue;
    const spent = await db.insert(hrCredentialReminders)
      .values(reached.map((threshold) => ({ credentialId: row.id, threshold, sentAt: now })))
      .onConflictDoNothing().returning({ threshold: hrCredentialReminders.threshold });
    if (spent.length === 0) continue;
    const threshold = Math.min(...spent.map((s) => s.threshold));
    reminded += 1;

    const name = HR_CREDENTIAL_NAMES[row.credentialKey as HrCredentialKey] ?? row.credentialKey;
    const record = staff.get(row.userId);
    const fullName = record?.fullName ?? person.fullName;
    const departmentId = record === undefined ? null : jobs.get(record.id)?.departmentId ?? null;
    const sourceKey = `hr-credential:${row.id}:${threshold}`;
    const base = { kind: NOTICE_CREDENTIAL_EXPIRING, title: "Credential expiring", refType: "staff_credential", refId: row.id, sourceKey, at: now };
    if (await raiseNotice(db, { ...base, userId: row.userId, body: `Your ${name} expires on ${longDate(expiresOn)}` })) notified += 1;
    for (const userId of await leaveDeciders(db, departmentId, row.userId)) {
      if (await raiseNotice(db, { ...base, userId, body: `${fullName}: ${name} expires on ${longDate(expiresOn)}` })) notified += 1;
    }
  }
  return { due: rows.length, reminded, notified };
}

