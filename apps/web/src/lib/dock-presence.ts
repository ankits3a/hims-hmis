import { useEffect, useSyncExternalStore } from "react";

/**
 * #1154 (owner 2026-12-08: "agent desk becomes the only footer") — HOW MANY `AgentDock`s ARE MOUNTED RIGHT NOW.
 *
 * The dock registers itself (`useDockPresence`, called by `components/agent-dock.tsx`), and `ShortcutLegend`
 * (`lib/keyboard.tsx`) draws nothing while one is (`useDockMounted`). One rule in one place, so every screen that
 * mounts the dock — today's and the next one — has exactly one footer, the dock, with no row of keycaps under it.
 * A count rather than a flag: StrictMode mounts twice, and two screens can overlap by a commit on a navigation.
 * Same shape as `useScreenKeys`'s store: a module value plus listeners, so the shell (`router.tsx`) does not change.
 */
let mounted = 0;
const listeners = new Set<() => void>();
function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function read(): boolean {
  return mounted > 0;
}
function bump(by: 1 | -1): void {
  mounted += by;
  for (const fn of listeners) fn();
}

export function useDockPresence(): void {
  useEffect(() => {
    bump(1);
    return () => { bump(-1); };
  }, []);
}

export function useDockMounted(): boolean {
  return useSyncExternalStore(subscribe, read, read);
}
