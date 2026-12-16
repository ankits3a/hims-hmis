import { useCallback } from "react";
import { heldAnywhere, useAuthOptional } from "../../lib/auth";
import { STORES_MASTERS } from "../../lib/stores-links";
import { EmptyState, GuideFrame, HelpButton, HelpTitleRow } from "../walkthrough/help";
import { STORES_HELP, STORES_TOURS } from "./stores-guide-data";
import { StoresFind } from "./stores-find";
import type { StoresScreenId, StoresTourRole } from "./stores-guide-data";

/**
 * #1154 (spec item 9, D8) — STORES' ONBOARDING: the shared walkthrough and "?" help (`components/walkthrough/`), with
 * Stores' registry (`stores-guide-data.ts`). Every Stores screen sits in `StoresGuideFrame` (`StoresScreen` does it for
 * the screens it frames; Today, Stock, the tower's wall and the bulk screen do it themselves) and puts `StoresHelp` (or
 * a `StoresTitleRow`) in its title row.
 *
 * WHICH WALKTHROUGH: the person's Stores role, read off their grants the way the menu reads them (`router.tsx` NAV):
 * the materials head (masters), the storekeeper (issues stock), an HOD (approves a department's requests), a ward's
 * in-charge (works a shelf), a porter (carries), a guard (the gate). First match wins, in that order.
 */
export function storesTourRole(can: (p: string) => boolean, anywhere: (p: string) => boolean): StoresTourRole | null {
  if (can(STORES_MASTERS)) return "manager";
  if (can("materials.stock.issue")) return "storekeeper";
  if (anywhere("stores.indents.approve")) return "hod";
  if (anywhere("stores.shelf.work") || anywhere("stores.shelf.read")) return "ward";
  if (anywhere("stores.carry")) return "porter";
  if (anywhere("stores.gatepass.scan")) return "guard";
  return null;
}

export function StoresGuideFrame({ children }: { children: React.ReactNode }): React.ReactElement {
  const auth = useAuthOptional();
  const role = auth === null ? null : storesTourRole(auth.can, (p) => heldAnywhere(auth.permissions, p));
  const help = useCallback((screen: string) => STORES_HELP[screen as StoresScreenId], []);
  return <GuideFrame tour={role === null ? null : STORES_TOURS[role]} help={help}>{children}</GuideFrame>;
}

/** The "?" for a Stores screen's own title row. */
export function StoresHelp({ screen }: { screen: StoresScreenId }): React.ReactElement | null {
  return <HelpButton screen={screen} />;
}

/** A plain Stores title (an h1 alone on its row) with the "?" at the right end. */
export function StoresTitleRow({ screen, children, tour, find = true }: { screen: StoresScreenId; children: React.ReactNode; tour?: string; find?: boolean }): React.ReactElement {
  // #1154 D7: search first — a screen with no list search of its own carries the Stores finder in its title row.
  return <HelpTitleRow screen={screen} tour={tour} extra={find ? <StoresFind /> : undefined}>{children}</HelpTitleRow>;
}

export { EmptyState as StoresEmpty };
export { StoresFind };
