import { and, eq, inArray, sql } from "drizzle-orm";
import { rolePermissions, stockLedger, users } from "../../kernel/db/schema";
import { usersHoldingRole, usersHoldingRoleAtScope } from "../../kernel/workflow/roles";
import { COUNT_CUSTODY_DAYS } from "./config";
import { requireStore, storeCustodianRoles } from "./stores";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * WHO MAY COUNT A STORE, AND WHO KEEPS IT — the two pools a count draws its counter from.
 *
 *   - `eligibleCounters` (14c): active hospital-scope holders of `materials.counts.perform` who keep nothing in the
 *     store. A whole-store blind count, its automatic recount, and the cycle count's third look (#1066) draw here.
 *   - `storeKeepers` (#1066): the store's own staff — every holder of the roles the store names as its keepers
 *     (`attributes.custodianRoles`) and whoever posted a movement there in `COUNT_CUSTODY_DAYS`. Exactly the people
 *     `eligibleCounters` leaves out; a cycle count's same-day recount goes to one of them.
 */
const COUNTS_PERFORM = "materials.counts.perform";
const DAY_MS = 24 * 60 * 60 * 1000;

/** The store's custodians, active or not: its keeper roles' holders (any scope) and its recent movers. */
async function custodiansOf(db: Db | Tx, resourceId: string, now: Date): Promise<Set<string>> {
  const since = new Date(now.getTime() - COUNT_CUSTODY_DAYS * DAY_MS);
  const movers = await db.selectDistinct({ actorId: stockLedger.actorId }).from(stockLedger).where(and(
    eq(stockLedger.resourceId, resourceId),
    sql`greatest(${stockLedger.occurredAt}, ${stockLedger.recordedAt}) >= ${since}`,
  ));
  const custodians = new Set(movers.map((k) => k.actorId));
  // The store's own staff, at any scope, whether or not they posted a movement (see `stores.ts`).
  for (const roleKey of storeCustodianRoles(await requireStore(db, resourceId))) {
    for (const userId of await usersHoldingRole(db as Tx, roleKey)) custodians.add(userId);
  }
  return custodians;
}

async function activeOf(db: Db | Tx, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const active = await db.select({ id: users.id }).from(users).where(and(inArray(users.id, [...ids]), eq(users.active, true)));
  return active.map((u) => u.id).sort();
}

/** Active hospital-scope holders of the perform grant, less `exclude` and the store's custodians. */
export async function eligibleCounters(db: Db | Tx, resourceId: string, exclude: ReadonlySet<string>, now: Date): Promise<string[]> {
  const roles = await db.select({ roleKey: rolePermissions.roleKey }).from(rolePermissions)
    .where(eq(rolePermissions.permission, COUNTS_PERFORM));
  const holders = new Set<string>();
  for (const r of roles) {
    for (const userId of await usersHoldingRoleAtScope(db as Tx, r.roleKey, "hospital")) holders.add(userId);
  }
  if (holders.size === 0) return [];
  const custodians = await custodiansOf(db, resourceId, now);
  return (await activeOf(db, [...holders])).filter((id) => !exclude.has(id) && !custodians.has(id));
}

/** #1066 — the store's active keepers (users only), less `exclude`. */
export async function storeKeepers(db: Db | Tx, resourceId: string, exclude: ReadonlySet<string>, now: Date): Promise<string[]> {
  const custodians = await custodiansOf(db, resourceId, now);
  return (await activeOf(db, [...custodians])).filter((id) => !exclude.has(id));
}
