import { and, asc, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import {
  HR_CLINICAL_GROUPS, HR_CREDENTIAL_EXPIRING_DAYS, HR_CREDENTIAL_NAMES, HR_PRIVILEGE_REVIEW_DUE_DAYS, HR_PRIVILEGE_REVIEW_YEARS,
  clinicalGroupOf, newId,
} from "@hmis/contracts";
import { hrPrivileges, hrStaff, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { RosterError, allCredentialsOf, recordCredentialForHr, verifyCredentialForHr } from "../roster";
import { addDays, addMonths, daysBetween, istDate, istMidnight, isIsoDate } from "./dates";
import { HrError } from "./errors";
import { hrCredentialRecorded, hrCredentialVerified, hrPrivilegeGranted, hrPrivilegeWithdrawn } from "./events";
import type {
  Actor, HrClinicalGroup, HrCredentialBody, HrCredentialFilter, HrCredentialKey, HrCredentialStatus, HrCredentialView, HrCredentialsReply,
  HrPrivilegeBody, HrPrivilegeView, HrPrivilegesReply,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { StaffCredentialRow } from "../roster";
import type { StaffRow } from "./staff";

/**
 * HR-1 (#1179) — CREDENTIALS AND PRIVILEGES ON THE STAFF RECORD.
 *
 * Credentials are roster's (`staff_credentials`, keyed by login), written through roster's HR entry
 * points (`recordCredentialForHr`, `verifyCredentialForHr`): the HR controller has checked
 * `hr.staff.manage`, and an HR head holds no roster publish rights. A record with no login holds none.
 *
 * Dates: a credential's `validFrom` and `validTo` are IST dates on the wire and 00:00 IST instants in
 * the table, so `validTo` is the date it EXPIRES — the roster's "held while valid_to > at" agrees.
 * Status at `asOf`: Expired (validTo ≤ asOf) wins; then Not verified; then Expires in N days (N ≤ 90);
 * then Valid. Privileges are keyed by the HR record; review falls three years after the grant.
 */
type Group = { keys: readonly string[] };
const GROUPS = HR_CLINICAL_GROUPS as unknown as Record<HrClinicalGroup, Group>;

export function credentialStatus(row: Pick<StaffCredentialRow, "validTo" | "verifiedAt">, asOf: string): { status: HrCredentialStatus; daysLeft: number | null } {
  const to = row.validTo === null ? null : istDate(row.validTo);
  if (to !== null && to <= asOf) return { status: "expired", daysLeft: null };
  const daysLeft = to === null ? null : daysBetween(asOf, to);
  if (row.verifiedAt === null) return { status: "not_verified", daysLeft };
  if (daysLeft !== null && daysLeft <= HR_CREDENTIAL_EXPIRING_DAYS) return { status: "expiring", daysLeft };
  return { status: "valid", daysLeft };
}

/** Inside its window on `asOf` (verified or not): what "held" means for a missing registration. */
function inWindow(row: StaffCredentialRow, asOf: string): boolean {
  return istDate(row.validFrom) <= asOf && (row.validTo === null || istDate(row.validTo) > asOf);
}

/** The newest credential of each key (by valid from, then when it was entered): an older one was renewed. */
function currentIds(rows: readonly StaffCredentialRow[]): Set<string> {
  const newest = new Map<string, StaffCredentialRow>();
  for (const r of rows) {
    const had = newest.get(r.credentialKey);
    if (had === undefined || r.validFrom > had.validFrom || (r.validFrom.getTime() === had.validFrom.getTime() && r.createdAt > had.createdAt)) newest.set(r.credentialKey, r);
  }
  return new Set([...newest.values()].map((r) => r.id));
}

export function missingRegistration(group: HrClinicalGroup | null, rows: readonly StaffCredentialRow[], asOf: string): boolean {
  if (group === null) return false;
  const needed = GROUPS[group].keys;
  return !rows.some((r) => needed.includes(r.credentialKey) && inWindow(r, asOf));
}

/**
 * The staff ids (not Left) that a list filter keeps. Reads every credential of every login in one
 * query; `jobs` is the list's own job-in-force map (for the grade and the employment type).
 */
export async function credentialFilterIds(
  exec: Db | Tx, staff: readonly StaffRow[], jobs: Map<string, { grade: string | null; employmentType: string }>, filter: HrCredentialFilter, asOf: string,
): Promise<Set<string>> {
  const live = staff.filter((s) => s.lifecycle !== "left");
  const rows = await allCredentialsOf(exec, live.map((s) => s.userId).filter((u): u is string => u !== null));
  const byUser = new Map<string, StaffCredentialRow[]>();
  for (const r of rows) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r]);
  const out = new Set<string>();
  for (const s of live) {
    const mine = s.userId === null ? [] : byUser.get(s.userId) ?? [];
    if (filter === "missing") {
      const job = jobs.get(s.id);
      if (missingRegistration(clinicalGroupOf(job?.grade ?? null, job?.employmentType ?? null), mine, asOf)) out.add(s.id);
      continue;
    }
    const current = currentIds(mine);
    const want: HrCredentialStatus = filter === "unverified" ? "not_verified" : filter;
    if (mine.some((r) => current.has(r.id) && credentialStatus(r, asOf).status === want)) out.add(s.id);
  }
  return out;
}

/** The staff ids (not Left) holding a privilege, not withdrawn, whose review falls by `asOf` + 60 days. */
export async function privilegeReviewDueIds(exec: Db | Tx, asOf: string): Promise<Set<string>> {
  const rows = await (exec as Db).select({ staffId: hrPrivileges.hrStaffId, lifecycle: hrStaff.lifecycle }).from(hrPrivileges)
    .innerJoin(hrStaff, eq(hrStaff.id, hrPrivileges.hrStaffId))
    .where(and(isNull(hrPrivileges.withdrawnOn), lte(hrPrivileges.reviewDueOn, addDays(asOf, HR_PRIVILEGE_REVIEW_DUE_DAYS))));
  return new Set(rows.filter((r) => r.lifecycle !== "left").map((r) => r.staffId));
}

async function staffOf(exec: Db | Tx, staffId: string): Promise<StaffRow> {
  const s = (await (exec as Db).select().from(hrStaff).where(eq(hrStaff.id, staffId)))[0];
  if (s === undefined) throw new HrError("staff_not_found");
  return s;
}

async function userNames(exec: Db | Tx, ids: (string | null)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => x !== null))];
  if (want.length === 0) return new Map();
  const rows = await (exec as Db).select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, want));
  return new Map(rows.map((r) => [r.id, r.name]));
}
const whoOf = (names: Map<string, string>, id: string | null) => (id === null || !names.has(id) ? null : { userId: id, name: names.get(id)! });

/** The drawer's Credentials section: every credential the login has had, each with its word on `asOf`. */
export async function credentialsReply(exec: Db | Tx, staffId: string, asOf: string, jobOf: (s: StaffRow) => Promise<{ grade: string | null; employmentType: string } | undefined>): Promise<HrCredentialsReply> {
  const s = await staffOf(exec, staffId);
  const job = await jobOf(s);
  const clinicalGroup = clinicalGroupOf(job?.grade ?? null, job?.employmentType ?? null);
  if (s.userId === null) return { asOf, needsLogin: true, clinicalGroup, missingRegistration: clinicalGroup !== null, credentials: [] };
  const rows = await allCredentialsOf(exec, [s.userId]);
  const current = currentIds(rows);
  const names = await userNames(exec, rows.flatMap((r) => [r.createdBy, r.verifiedBy]));
  const credentials = rows.map((r): HrCredentialView => ({
    id: r.id, credentialKey: r.credentialKey as HrCredentialKey, name: HR_CREDENTIAL_NAMES[r.credentialKey as HrCredentialKey] ?? r.credentialKey,
    reference: r.reference, validFrom: istDate(r.validFrom), validTo: r.validTo === null ? null : istDate(r.validTo),
    verifiedAt: r.verifiedAt === null ? null : r.verifiedAt.toISOString(), verifiedBy: whoOf(names, r.verifiedBy), addedBy: whoOf(names, r.createdBy),
    ...credentialStatus(r, asOf), current: current.has(r.id),
  }));
  return { asOf, needsLogin: false, clinicalGroup, missingRegistration: missingRegistration(clinicalGroup, rows, asOf), credentials };
}

/** ADD: on the holder's login, through roster's HR entry point; `hr.credential_recorded`. */
export async function addCredential(tx: Tx, actor: Actor, staffId: string, body: HrCredentialBody): Promise<string> {
  const s = await staffOf(tx, staffId);
  if (s.userId === null) throw new HrError("needs_login");
  if (!isIsoDate(body.validFrom) || (body.validTo !== undefined && (!isIsoDate(body.validTo) || body.validTo <= body.validFrom))) {
    throw new HrError("bad_dates", { field: body.validTo !== undefined && isIsoDate(body.validFrom) ? "validTo" : "validFrom" });
  }
  const { credentialId } = await recordCredentialForHr(tx, actor, {
    userId: s.userId, credentialKey: body.credentialKey, reference: body.reference,
    validFrom: istMidnight(body.validFrom), validTo: body.validTo === undefined ? null : istMidnight(body.validTo),
  }).catch((e: unknown) => {
    if (e instanceof RosterError && e.code === "unknown_user") throw new HrError("login_inactive");
    if (e instanceof RosterError && e.code === "invalid_window") throw new HrError("bad_dates", { field: "validTo" });
    throw e;
  });
  await appendEvent(tx, hrCredentialRecorded.make({ actor, payload: { staffId, userId: s.userId, credentialId, credentialKey: body.credentialKey } }));
  return credentialId;
}

/** VERIFY: a third login — never the adder, never the holder (`verifier_conflict`); `hr.credential_verified`. */
export async function verifyCredentialOf(tx: Tx, actor: Actor, staffId: string, credentialId: string): Promise<void> {
  const s = await staffOf(tx, staffId);
  if (s.userId === null) throw new HrError("credential_not_found");
  const row = (await allCredentialsOf(tx, [s.userId])).find((r) => r.id === credentialId);
  if (row === undefined) throw new HrError("credential_not_found");
  if (row.verifiedAt !== null) throw new HrError("already_verified");
  await verifyCredentialForHr(tx, actor, credentialId).catch((e: unknown) => {
    if (e instanceof RosterError && e.code === "verifier_conflict") throw new HrError("verifier_conflict");
    throw e;
  });
  await appendEvent(tx, hrCredentialVerified.make({ actor, payload: { staffId, userId: s.userId, credentialId, credentialKey: row.credentialKey } }));
}

// ─────────────────────────────────────────── privileges ───────────────────────────────────────────

export async function privilegesReply(exec: Db | Tx, staffId: string, asOf: string): Promise<HrPrivilegesReply> {
  await staffOf(exec, staffId);
  const rows = await (exec as Db).select().from(hrPrivileges).where(eq(hrPrivileges.hrStaffId, staffId))
    .orderBy(asc(hrPrivileges.withdrawnOn), desc(hrPrivileges.grantedOn), asc(hrPrivileges.procedure));
  const names = await userNames(exec, rows.flatMap((r) => [r.grantedBy, r.withdrawnBy]));
  const dueBy = addDays(asOf, HR_PRIVILEGE_REVIEW_DUE_DAYS);
  return {
    asOf,
    privileges: rows.map((r): HrPrivilegeView => ({
      id: r.id, procedure: r.procedure, grantedOn: r.grantedOn, grantedBy: whoOf(names, r.grantedBy), reviewDueOn: r.reviewDueOn,
      reviewDue: r.withdrawnOn === null && r.reviewDueOn <= dueBy,
      withdrawnOn: r.withdrawnOn, withdrawnReason: r.withdrawnReason, withdrawnBy: whoOf(names, r.withdrawnBy),
    })),
  };
}

/** GRANT: review due three years on (calendar months: 29 Feb → 28 Feb); `hr.privilege_granted`. Not in the future, not to a leaver. */
export async function grantPrivilege(tx: Tx, actor: Actor, staffId: string, body: HrPrivilegeBody, today: string): Promise<string> {
  const s = await staffOf(tx, staffId);
  if (s.lifecycle === "left") throw new HrError("already_left");
  if (!isIsoDate(body.grantedOn) || body.grantedOn > today) throw new HrError("bad_dates", { field: "grantedOn" });
  const id = newId();
  const reviewDueOn = addMonths(body.grantedOn, 12 * HR_PRIVILEGE_REVIEW_YEARS);
  await tx.insert(hrPrivileges).values({ id, hrStaffId: staffId, procedure: body.procedure.trim(), grantedOn: body.grantedOn, grantedBy: actor.id, reviewDueOn });
  await appendEvent(tx, hrPrivilegeGranted.make({ actor, payload: { staffId, privilegeId: id, grantedOn: body.grantedOn, reviewDueOn } }));
  return id;
}

/** WITHDRAW: today, with a reason (the body requires one) and who; `hr.privilege_withdrawn` without the reason. */
export async function withdrawPrivilege(tx: Tx, actor: Actor, staffId: string, privilegeId: string, reason: string, today: string): Promise<void> {
  await staffOf(tx, staffId);
  const row = (await tx.select().from(hrPrivileges).where(and(eq(hrPrivileges.id, privilegeId), eq(hrPrivileges.hrStaffId, staffId))).for("update"))[0];
  if (row === undefined) throw new HrError("privilege_not_found");
  if (row.withdrawnOn !== null) throw new HrError("already_withdrawn");
  await tx.update(hrPrivileges).set({ withdrawnOn: today, withdrawnReason: reason.trim(), withdrawnBy: actor.id }).where(eq(hrPrivileges.id, privilegeId));
  await appendEvent(tx, hrPrivilegeWithdrawn.make({ actor, payload: { staffId, privilegeId, withdrawnOn: today } }));
}
