import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { hrStaff, orgDepartments, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { UserCreateHookError } from "../../kernel/auth/user-create-hooks";
import { istDate } from "./dates";
import { hrLoginLinked } from "./events";
import { jobsForReading } from "./staff";
import type { HrWaitingForLogin } from "@hmis/contracts";
import type { UserCreateHook } from "../../kernel/auth/user-create-hooks";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * HR-0 (#1178) — THE ADMINISTRATOR KEEPS LOGIN CREATION. HR marks a record "needs login"; the
 * administrator sees it on Admin → Users ("Waiting for a login") and creates the login with the
 * record's id. The kernel reaches this module only through `registerUserCreateHook`
 * (`kernel/auth/user-create-hooks.ts`), registered by `HrModule.onModuleInit`.
 */
export const hrUserCreateHook: UserCreateHook = {
  /** The record's staff code becomes the login's. Locked, so two administrators cannot both link it. */
  async prepare(tx: Tx, hrStaffId: string): Promise<{ staffCode: string }> {
    const s = (await tx.select().from(hrStaff).where(eq(hrStaff.id, hrStaffId)).for("update"))[0];
    if (s === undefined) throw new UserCreateHookError("not_found");
    if (s.userId !== null) throw new UserCreateHookError("already_linked");
    if (s.lifecycle === "left") throw new UserCreateHookError("left");
    const taken = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.staffCode}) = lower(${s.staffCode})`);
    if (taken.length > 0) throw new UserCreateHookError("staff_code_taken");
    return { staffCode: s.staffCode };
  },
  async link(tx, actor, hrStaffId, userId): Promise<void> {
    await tx.update(hrStaff).set({ userId, needsLogin: false, updatedBy: actor.id, updatedAt: new Date() }).where(eq(hrStaff.id, hrStaffId));
    await appendEvent(tx, hrLoginLinked.make({ actor, payload: { staffId: hrStaffId, userId } }));
  },
};

/**
 * "WAITING FOR A LOGIN": records that need one and have none, not left. FIVE FIELDS and nothing else
 * (D9): the administrator reads a name, a code, a department and the mobile's last four digits — the
 * contact fields are HR's (`hr.staff.read`).
 */
export async function waitingForLogin(db: Db, now: Date = new Date()): Promise<HrWaitingForLogin[]> {
  const rows = await db.select({ id: hrStaff.id, fullName: hrStaff.fullName, staffCode: hrStaff.staffCode, mobile: hrStaff.mobile }).from(hrStaff)
    .where(and(eq(hrStaff.needsLogin, true), isNull(hrStaff.userId), ne(hrStaff.lifecycle, "left")))
    .orderBy(asc(hrStaff.fullName), asc(hrStaff.staffCode));
  const jobs = await jobsForReading(db, rows.map((r) => r.id), istDate(now));
  const deptIds = [...jobs.values()].map((j) => j.departmentId).filter((d): d is string => d !== null);
  const names = new Map<string, string>();
  if (deptIds.length > 0) {
    for (const d of await db.select({ id: orgDepartments.id, name: orgDepartments.name }).from(orgDepartments).where(inArray(orgDepartments.id, deptIds))) names.set(d.id, d.name);
  }
  return rows.map((r) => {
    const dept = jobs.get(r.id)?.departmentId ?? null;
    return { hrStaffId: r.id, fullName: r.fullName, staffCode: r.staffCode, mobileLast4: r.mobile === null ? null : r.mobile.slice(-4), departmentName: dept === null ? null : names.get(dept) ?? null };
  });
}
