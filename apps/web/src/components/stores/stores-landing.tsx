import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { useAuth } from "../../lib/auth";
import { mayToday, storesOnly } from "../../lib/stores-links";

/**
 * #1154 (spec D2, slice R2) — the storekeeper's front door is Today.
 *
 * `/` sends a person whose grants are only Stores grants (`storesOnly`) and who may see Today (`mayToday`: the materials
 * head, the storekeeper) to `/stores` ONCE per browser session, the doctor's Tower precedent (`doctor-desk-landing.tsx`):
 * the HMIS mark still reaches the Desk and its Now cards afterwards. Decided on the permissions already in hand, so it
 * waits on no request; a person with any other job keeps the Desk.
 */
export const STORES_LANDED_KEY = "hmis.stores.landed";
const keyFor = (userId: string): string => `${STORES_LANDED_KEY}:${userId}`;

function landedAlready(userId: string): boolean {
  try { return sessionStorage.getItem(keyFor(userId)) === "1"; } catch { return false; }
}

export function StoresLanding({ children }: { children: React.ReactNode }): React.ReactElement {
  const { can, actor, permissions } = useAuth();
  const router = useRouter({ warn: false });
  const go = actor !== null && mayToday(can) && storesOnly(permissions) && !landedAlready(actor.id);
  useEffect(() => {
    if (!go || actor === null || router === undefined) return;
    try { sessionStorage.setItem(keyFor(actor.id), "1"); } catch { /* storage closed: land on every visit to `/` */ }
    void router.navigate({ to: "/stores", replace: true });
  }, [go, actor, router]);
  return <>{children}</>;
}
