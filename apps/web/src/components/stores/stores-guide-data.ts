import type { HelpEntry, Tour, TourStep } from "../walkthrough/types";

/**
 * #1154 (spec item 9) — STORES' WALKTHROUGHS AND HELP, AS DATA (keys into `stores.guide.*`; both languages).
 *
 * WALKTHROUGHS, one per role (4–6 steps; the storekeeper's five are the board's Walkthrough artboard). A step names the
 * `data-tour` ids it may spotlight, best first; a step none of whose elements is on the screen in hand is skipped, and
 * the tour starts where its first step is (each role's first Stores screen: Today, My shelf, To approve, In my hands,
 * Gate). Slices that bring a screen add its elements to the steps here (Receive goods: `stores-receive-goods`).
 *
 * HELP, one entry per screen (the board's Receive aside): `stores.guide.help.<screen>` holds title, purpose, three
 * steps (lead + rest), the words (`w1`…, each shown in English and Hindi) and an example question for the agent.
 */
export type StoresTourRole = "manager" | "storekeeper" | "ward" | "hod" | "porter" | "guard";

const step = (role: StoresTourRole, id: string, targets: readonly string[]): TourStep => {
  const k = `stores.guide.tour.${role}.${id}`;
  return { id, targets, tag: `${k}.tag`, title: `${k}.title`, body: `${k}.body`, short: `${k}.short` };
};
const tour = (role: StoresTourRole, home: string, steps: [string, readonly string[]][]): Tour => ({
  notice: `tour.stores.${role}`, label: `stores.guide.tour.${role}.label`, home, steps: steps.map(([id, t]) => step(role, id, t)),
});

/** Every role's tour may end on these two: the "?" on every screen, and the agent at the foot of every screen. */
const HELP = ["help-button"] as const;
const DOCK = ["stores-dock"] as const;

export const STORES_TOURS: Readonly<Record<StoresTourRole, Tour>> = {
  storekeeper: tour("storekeeper", "/stores", [
    ["today", ["today-list"]],
    ["pick", ["today-chip-to_pick"]],
    // #1154 R7: steps 3–4 also stand on To pick itself (the open pick drawer or the first row; Hand to porter, Packed).
    ["pack", ["today-row-to_pick", "today-chip-to_pick", "pick-drawer", "pick-row"]],
    ["porter", ["today-chip-on_the_way", "pick-porter", "pick-chip-packed"]],
    ["receive", ["stores-receive-goods", "today-chip-arriving"]],
  ]),
  manager: tour("manager", "/stores", [
    ["today", ["today-list"]],
    // #1154 (R8): replayed on Setup, the setup steps point at its tabs and at "+ New item" (skipped on Today, where neither is).
    ["setup", ["today-setup", "setup-tabs"]],
    ["items", ["setup-new"]],
    ["stuck", ["today-chip-stuck"]],
    ["low", ["today-chip-running_low"]],
    ["agent", DOCK],
  ]),
  // #1154 R6: a ward's /stores is My shelf (the board's Shelf.dc.html): its list, the pinned "Ask for stock", the gold
  // "Arriving now" card; the shelf picker and the role links stay as the fallbacks for several shelves or none.
  ward: tour("ward", "/stores", [
    ["shelf", ["shelf-list", "shelf-title", "stores-my-shelves", "stores-links"]],
    ["ask", ["shelf-ask", "ask-list", "stores-link-topup"]],
    ["arriving", ["shelf-arriving", "arriving-list", "stores-link-receive"]],
    ["help", HELP],
    ["agent", DOCK],
  ]),
  hod: tour("hod", "/stores/approve", [
    ["list", ["approve-list", "approve-title", "stores-link-approve"]],
    ["decide", ["approve-card"]],
    ["help", HELP],
    ["agent", DOCK],
  ]),
  porter: tour("porter", "/stores/porter", [
    ["hands", ["porter-list"]],
    ["take", ["porter-scan", "porter-type"]],
    ["help", HELP],
    ["agent", DOCK],
  ]),
  guard: tour("guard", "/stores/gate", [
    ["scan", ["gate-scan", "gate-title"]],
    ["type", ["gate-type"]],
    ["help", HELP],
    ["agent", DOCK],
  ]),
};

/** Every Stores screen's "?" (the bulk screen keeps its own, #1165). */
const WORDS: Readonly<Record<string, number>> = {
  today: 4, stock: 4, home: 4, setup: 4, bulk: 4, shelf: 4, approve: 4, pick: 4, request: 4, arriving: 4, porter: 4, gate: 4,
  passes: 4, tower: 4, assets: 4, asset: 4, tag: 4, round: 4, scrap: 4, pay: 4, services: 4, topup: 4, usual: 4,
  requests: 4, goods: 4, counts: 4, buy: 4,
  // #1154 (R8): Setup's "?" follows its open tab (Items is `setup`).
  setupGroups: 4, setupStores: 4, setupShelves: 4, setupUsual: 4, setupAsks: 4,
};
export type StoresScreenId =
  | "today" | "stock" | "home" | "setup" | "bulk" | "shelf" | "approve" | "pick" | "request" | "arriving" | "porter" | "gate"
  | "passes" | "tower" | "assets" | "asset" | "tag" | "round" | "scrap" | "pay" | "services" | "topup" | "usual"
  | "requests" | "goods" | "counts" | "buy"
  | "setupGroups" | "setupStores" | "setupShelves" | "setupUsual" | "setupAsks";

const entry = (screen: string, words: number): HelpEntry => {
  const k = `stores.guide.help.${screen}`;
  return {
    title: `${k}.title`, purpose: `${k}.purpose`, ask: `${k}.ask`,
    steps: [1, 2, 3].map((n) => ({ lead: `${k}.s${String(n)}b`, rest: `${k}.s${String(n)}` })),
    words: Array.from({ length: words }, (_, i) => `${k}.w${String(i + 1)}`),
  };
};

export const STORES_HELP: Readonly<Record<StoresScreenId, HelpEntry>> = Object.fromEntries(
  Object.entries(WORDS).map(([s, n]) => [s, entry(s, n)]),
) as Record<StoresScreenId, HelpEntry>;
