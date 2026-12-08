import { useScreenKeys } from "./keyboard";

const NONE: readonly string[] = [];

/**
 * #1154 (owner 2026-12-08, "fix the footer") — THE STORES LEGEND. Every Stores route component calls this once, before
 * any early return, so the shell's footer stops teaching the front desk's F4 / F7 / Ctrl+⏎ on Stores: no Stores
 * screen binds a key of its own, so the legend reads only `/ — Search` (the shell's search, which works everywhere).
 * Where a Stores screen mounts the copilot dock, the dock is the footer and the legend is not drawn at all
 * (`dock-presence.ts`). `screens/stores-footer.test.tsx` holds every Stores route in `router.tsx` to this call.
 */
export function useStoresKeys(): void {
  useScreenKeys(NONE);
}
