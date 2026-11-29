import type { PickupBoard } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/** SPEC #1068 — the waiting-area pickup board. Not built yet: the acceptance tests run red against this stub. */
export async function pickupBoard(_db: Db, _now: Date): Promise<PickupBoard> {
  throw new Error("not built: pharmacy pickup board (#1068)");
}
