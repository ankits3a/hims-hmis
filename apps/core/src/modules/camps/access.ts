import type { Actor } from "@hmis/contracts";
import { hasPermission } from "../../kernel/auth/permissions";
import { CampError } from "./errors";
import type { Db, Tx } from "../../kernel/db/client";

export type CampPermission =
  | "camps.manage" | "camps.read" | "camps.register" | "camps.consult" | "camps.pass.issue" | "camps.calls.work" | "camps.dispense";

/** Every entry point opens with it: a signed-in person holding the job's permission. */
export async function requireCampPermission(exec: Db | Tx, actor: Actor, permission: CampPermission): Promise<void> {
  if (actor.type !== "user") throw new CampError("user_actor_required", "camp work is done by a signed-in person");
  if (!(await hasPermission(exec as Db, actor.id, permission, "hospital"))) {
    throw new CampError("forbidden", `${actor.id} does not hold ${permission}`, { permission });
  }
}
