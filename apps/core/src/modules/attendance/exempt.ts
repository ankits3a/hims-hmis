import { and, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { attStaff, roleAssignments, rosterTeamMemberships, tempRoleGrants } from "../../kernel/db/schema";
import { ATTENDANCE_COMMITTEE_ROLE } from "./manifest";
import type { Db } from "../../kernel/db/client";

/**
 * ═══ WHO THE DAY'S RULES DO NOT APPLY TO (decision 0060 ruling 3; enforced by #1229 ruling 6, owner 2026-12-16) ═══
 *
 * "The day's rules do not apply to the owner, admin, the medical superintendent, unit heads or the attendance
 * committee." A machine person is EXEMPT when their LINKED login (`att_staff.user_id`) holds one of `EXEMPT_ROLES`
 * — assigned, or a temporary grant not yet expired — or is a CURRENT unit head: `roster_team_memberships` with
 * `role_in_team = 'head'`, started and not ended (the same "current" test as `teamOf`). An in-charge who leads only
 * through a supervising role is NOT exempt (ruling 3 names unit heads only); a person with no linked login cannot
 * be identified, so is not exempt.
 *
 * An exempt person's days carry no minutes late or early and are never counted late (`EXEMPT_LATE_EARLY`); their
 * check-in and check-out stay as they are for a manager.
 */
export const EXEMPT_ROLES = ["owner", "admin", "medical_superintendent", ATTENDANCE_COMMITTEE_ROLE] as const;

/** The exempt pins among `pins` (all exempt pins when `pins` is omitted), in ONE query, as of `now`. */
export async function exemptPins(db: Db, now: Date, pins?: readonly string[]): Promise<Set<string>> {
  if (pins !== undefined && pins.length === 0) return new Set();
  const roles = [...EXEMPT_ROLES];
  const holdsRole = sql`exists (select 1 from ${roleAssignments} where ${roleAssignments.userId} = ${attStaff.userId} and ${inArray(roleAssignments.roleKey, roles)})`;
  const holdsGrant = sql`exists (select 1 from ${tempRoleGrants} where ${tempRoleGrants.userId} = ${attStaff.userId} and ${inArray(tempRoleGrants.roleKey, roles)} and ${gt(tempRoleGrants.expiresAt, now)})`;
  const headsUnit = sql`exists (select 1 from ${rosterTeamMemberships} where ${rosterTeamMemberships.userId} = ${attStaff.userId} and ${eq(rosterTeamMemberships.roleInTeam, "head")}
    and ${lte(rosterTeamMemberships.startsAt, now)} and ${or(isNull(rosterTeamMemberships.endsAt), gt(rosterTeamMemberships.endsAt, now))})`;
  const rows = await db.select({ pin: attStaff.pin }).from(attStaff)
    .where(and(isNotNull(attStaff.userId), ...(pins === undefined ? [] : [inArray(attStaff.pin, [...pins])]), or(holdsRole, holdsGrant, headsUnit)));
  return new Set(rows.map((r) => r.pin));
}

/** An exempt person's day: nothing late or early, and KNOWN so (no bare "Late" either). */
export const EXEMPT_LATE_EARLY = { lateMinutes: null, earlyMinutes: null, lateKnown: true } as const;
