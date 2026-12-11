import { eq, isNotNull, sql } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { attStaff, hrStaff, hrStaffJobs, orgDepartments, users } from "../../kernel/db/schema";
import { withTx } from "../../kernel/db/client";
import { appendEvent } from "../../kernel/events/append";
import { istDate, normaliseMobile } from "./dates";
import { hrStaffImported } from "./events";
import type { Actor, HrImportProposal, HrImportReply } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * HR-0 (#1178) — IMPORT EXISTING STAFF: one record per active login and per active machine person,
 * a login and a pin already linked to each other (`att_staff.user_id`) counted ONCE. Anybody already in
 * HR (by login or by pin) is skipped, so a second apply creates nothing. Every imported person is type
 * "to confirm" until HR corrects them; no checklist (they joined long ago).
 */
export type ImportLogin = { id: string; fullName: string; staffCode: string; phone: string | null; createdAt: Date };
export type ImportMachine = { pin: string; name: string; dept: string | null; mobile: string | null; joiningDate: string | null; userId: string | null };

/**
 * PURE: the proposals from the active logins and active machine people, minus anyone already held.
 * A machine person linked to an active login rides on that login's row; one linked to a login that is
 * not active (or not offered) stands alone as a machine person.
 */
export function proposeFrom(
  logins: readonly ImportLogin[], machine: readonly ImportMachine[], depts: readonly { id: string; name: string }[],
  held: { userIds: ReadonlySet<string>; pins: ReadonlySet<string> }, today: string,
): { proposed: HrImportProposal[]; pairs: number; alreadyInHr: number } {
  const deptByName = new Map(depts.map((d) => [d.name.trim().toLowerCase(), d]));
  const deptOf = (name: string | null) => (name === null ? undefined : deptByName.get(name.trim().toLowerCase()));
  const loginIds = new Set(logins.map((l) => l.id));
  const pinOfLogin = new Map(machine.filter((m) => m.userId !== null && loginIds.has(m.userId)).map((m) => [m.userId!, m]));
  const proposed: HrImportProposal[] = [];
  let pairs = 0;
  let alreadyInHr = 0;
  for (const l of logins) {
    const m = pinOfLogin.get(l.id);
    if (held.userIds.has(l.id) || (m !== undefined && held.pins.has(m.pin))) { alreadyInHr += 1; continue; }
    if (m !== undefined) pairs += 1;
    const dept = deptOf(m?.dept ?? null);
    proposed.push({
      userId: l.id, pin: m?.pin ?? null, staffCode: l.staffCode, fullName: l.fullName,
      mobile: normaliseMobile(l.phone) ?? normaliseMobile(m?.mobile ?? null),
      departmentId: dept?.id ?? null, departmentName: dept?.name ?? null,
      joiningDate: m?.joiningDate ?? istDate(l.createdAt), employmentType: "to_confirm",
    });
  }
  for (const m of machine) {
    if (m.userId !== null && loginIds.has(m.userId)) continue; // counted with its login
    if (held.pins.has(m.pin)) { alreadyInHr += 1; continue; }
    const dept = deptOf(m.dept);
    proposed.push({
      userId: null, pin: m.pin, staffCode: `M-${m.pin}`, fullName: m.name, mobile: normaliseMobile(m.mobile),
      departmentId: dept?.id ?? null, departmentName: dept?.name ?? null,
      joiningDate: m.joiningDate ?? today, employmentType: "to_confirm",
    });
  }
  return { proposed, pairs, alreadyInHr };
}

async function gather(exec: Db | Tx): Promise<ReturnType<typeof proposeFrom>> {
  const logins = await (exec as Db).select({ id: users.id, fullName: users.fullName, staffCode: users.staffCode, phone: users.phone, createdAt: users.createdAt })
    .from(users).where(eq(users.active, true)).orderBy(users.fullName);
  const machine = await (exec as Db).select({ pin: attStaff.pin, name: attStaff.name, dept: attStaff.dept, mobile: attStaff.mobile, joiningDate: attStaff.joiningDate, userId: attStaff.userId })
    .from(attStaff).where(eq(attStaff.status, "active")).orderBy(attStaff.name);
  const depts = await (exec as Db).select({ id: orgDepartments.id, name: orgDepartments.name }).from(orgDepartments).where(eq(orgDepartments.active, true));
  const heldRows = await (exec as Db).select({ userId: hrStaff.userId, pin: hrStaff.attendancePin }).from(hrStaff);
  const userIds = new Set(heldRows.map((r) => r.userId).filter((x): x is string => x !== null));
  const pins = new Set(heldRows.map((r) => r.pin).filter((x): x is string => x !== null));
  return proposeFrom(logins, machine, depts, { userIds, pins }, istDate(new Date()));
}

/** Dry run: the proposals and the counts. Apply: the same, written, one record and one job row each. */
export async function importStaff(db: Db, actor: Actor, dryRun: boolean): Promise<HrImportReply> {
  return withTx(db, async (tx) => {
    if (!dryRun) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('hr_staff_import'))`);
    const { proposed, pairs, alreadyInHr } = await gather(tx);
    const takenCodes = new Set((await tx.select({ code: hrStaff.staffCode }).from(hrStaff).where(isNotNull(hrStaff.staffCode))).map((r) => r.code.toLowerCase()));
    const clash = proposed.filter((p) => takenCodes.has(p.staffCode.toLowerCase()));
    const counts = {
      logins: proposed.filter((p) => p.userId !== null).length, machineOnly: proposed.filter((p) => p.userId === null).length,
      pairs, total: proposed.length, alreadyInHr, codeClashes: clash.length,
    };
    if (dryRun) return { dryRun, created: 0, proposed, counts };
    let created = 0;
    for (const p of proposed) {
      if (takenCodes.has(p.staffCode.toLowerCase())) continue;
      const id = newId();
      await tx.insert(hrStaff).values({
        id, staffCode: p.staffCode, fullName: p.fullName, mobile: p.mobile, userId: p.userId, attendancePin: p.pin,
        joiningDate: p.joiningDate, createdBy: actor.id, updatedBy: actor.id,
      });
      await tx.insert(hrStaffJobs).values({
        id: newId(), staffId: id, effectiveFrom: p.joiningDate, employmentType: "to_confirm", departmentId: p.departmentId, reason: "import", createdBy: actor.id,
      });
      await appendEvent(tx, hrStaffImported.make({ actor, payload: { staffId: id, userId: p.userId, pin: p.pin } }));
      takenCodes.add(p.staffCode.toLowerCase());
      created += 1;
    }
    return { dryRun, created, proposed, counts };
  });
}
