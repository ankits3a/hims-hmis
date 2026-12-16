/**
 * Stores UX pass (walk finding 13) — each person's own Stores screens, by the grants they hold. `can` reads hospital
 * scope; `anywhere` reads any scope (an HOD's approval and a ward's shelf grants are department-scoped). Presentation
 * only: every screen's server read answers with what this person may see, and refuses the rest.
 *
 * One list for two readers (audit fix F1, Refs #1154): `/stores` draws these links, and the home desk sends a person
 * who has any of them (and no card) to `/stores` instead of telling them their account holds no permission.
 * #1154 R5 (plain words): each link reads as its menu row does ("To approve", "Arriving", "In my hands", "Ask for stock").
 */
export type StoresRoleLink = {
  to: "/stores/approve" | "/stores/pick" | "/stores/receive" | "/stores/porter" | "/stores/passes" | "/stores/gate" | "/stores/asset" | "/stores/assets" | "/stores/topup" | "/stores/par" | "/stores/setup";
  label: string;
};

export const STORES_MASTERS = "stores.masters.manage";

export function storesRoleLinks(can: (p: string) => boolean, anywhere: (p: string) => boolean): StoresRoleLink[] {
  const out: StoresRoleLink[] = [];
  if (anywhere("stores.indents.approve")) out.push({ to: "/stores/approve", label: "nav.storesToApprove" });
  if (can(STORES_MASTERS) || can("materials.stock.issue") || can("stores.gatepass.raise") || anywhere("stores.nightstore.issue")) out.push({ to: "/stores/pick", label: "nav.storesToPick" });
  if (anywhere("stores.shelf.work")) out.push({ to: "/stores/receive", label: "nav.storesArriving" });
  if (anywhere("stores.carry")) out.push({ to: "/stores/porter", label: "nav.storesInHands" });
  if (can("stores.gatepass.raise")) out.push({ to: "/stores/passes", label: "nav.storesPasses" });
  if (anywhere("stores.gatepass.scan")) out.push({ to: "/stores/gate", label: "nav.storesGate" });
  // S4a (#1114): the phone passport for a department's holders and biomedical; the assets desk for its readers.
  if (anywhere("stores.shelf.read") || anywhere("stores.shelf.work") || can("stores.assets.manage")) out.push({ to: "/stores/asset", label: "stores.assets.scanTitle" });
  if (can("stores.assets.read") || can("stores.assets.manage") || can("stores.assets.export")) out.push({ to: "/stores/assets", label: "nav.storesAssets" });
  // S7 (#1117): the planner's top-up for a department's in-charge; the par suggestions for the materials head.
  if (anywhere("stores.shelf.work")) out.push({ to: "/stores/topup", label: "nav.storesAskStock" });
  if (can(STORES_MASTERS)) out.push({ to: "/stores/par", label: "stores.planner.parLink" });
  // #1154 (R1): the masters moved off `/stores` into Setup; the home keeps a door to it.
  if (can(STORES_MASTERS)) out.push({ to: "/stores/setup", label: "nav.storesSetup" });
  return out;
}

/**
 * #1154 (spec item 3, slice R2) — Today is the first Stores screen of the materials head and the storekeeper (`/stores`);
 * everyone else's `/stores` stays their own shelves and links.
 */
export function mayToday(can: (p: string) => boolean): boolean {
  return can(STORES_MASTERS) || can("materials.stock.issue");
}

/**
 * #1154 D2 — "a storekeeper with only Stores grants lands on Today". Only Stores grants: every grant this person holds,
 * at any scope, is a Stores or a materials (the one ledger Stores posts through) grant, or the store fridge's reading
 * that rides on the seeded storekeeper role (`scripts/seed-roles.ts`, PHARMACY STAGE D3). A person with any other job
 * (a pharmacist, an accountant) keeps the desk as their front door.
 */
const STORE_FAMILY = /^(stores|materials)\./;
// #1154 R5 (D10 job 1): and the seeded materials head's own extras — the approvals inbox, the store fridges and the
// stock reports its seat carries (`scripts/seed-roles.ts` materials_head) — so the store manager lands on Today too.
const STORE_ROLE_EXTRAS: ReadonlySet<string> = new Set([
  "pharmacy.coldchain.record", "pharmacy.coldchain.manage", "pharmacy.ndps.witness", "pharmacy.reports.margin", "pharmacy.reports.read",
  "approvals.requests.decide", "approvals.requests.read",
]);
export function storesOnly(p: { hospital: readonly string[]; scoped: { department: Record<string, readonly string[]>; floor: Record<string, readonly string[]> } }): boolean {
  const all = [...p.hospital, ...Object.values(p.scoped.department).flat(), ...Object.values(p.scoped.floor).flat()];
  return all.length > 0 && all.every((x) => STORE_FAMILY.test(x) || STORE_ROLE_EXTRAS.has(x));
}
