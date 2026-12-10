/**
 * Stores UX pass (walk finding 13) — each person's own Stores screens, by the grants they hold. `can` reads hospital
 * scope; `anywhere` reads any scope (an HOD's approval and a ward's shelf grants are department-scoped). Presentation
 * only: every screen's server read answers with what this person may see, and refuses the rest.
 *
 * One list for two readers (audit fix F1, Refs #1154): `/stores` draws these links, and the home desk sends a person
 * who has any of them (and no card) to `/stores` instead of telling them their account holds no permission.
 */
export type StoresRoleLink = {
  to: "/stores/approve" | "/stores/pick" | "/stores/receive" | "/stores/porter" | "/stores/passes" | "/stores/gate" | "/stores/asset" | "/stores/assets" | "/stores/topup" | "/stores/par" | "/stores/setup";
  label: string;
};

export const STORES_MASTERS = "stores.masters.manage";

export function storesRoleLinks(can: (p: string) => boolean, anywhere: (p: string) => boolean): StoresRoleLink[] {
  const out: StoresRoleLink[] = [];
  if (anywhere("stores.indents.approve")) out.push({ to: "/stores/approve", label: "stores.now.toApprove" });
  if (can(STORES_MASTERS) || can("materials.stock.issue") || can("stores.gatepass.raise") || anywhere("stores.nightstore.issue")) out.push({ to: "/stores/pick", label: "stores.now.toPick" });
  if (anywhere("stores.shelf.work")) out.push({ to: "/stores/receive", label: "stores.now.toReceive" });
  if (anywhere("stores.carry")) out.push({ to: "/stores/porter", label: "stores.ux.porter" });
  if (can("stores.gatepass.raise")) out.push({ to: "/stores/passes", label: "nav.storesPasses" });
  if (anywhere("stores.gatepass.scan")) out.push({ to: "/stores/gate", label: "nav.storesGate" });
  // S4a (#1114): the phone passport for a department's holders and biomedical; the assets desk for its readers.
  if (anywhere("stores.shelf.read") || anywhere("stores.shelf.work") || can("stores.assets.manage")) out.push({ to: "/stores/asset", label: "stores.assets.scanTitle" });
  if (can("stores.assets.read") || can("stores.assets.manage") || can("stores.assets.export")) out.push({ to: "/stores/assets", label: "nav.storesAssets" });
  // S7 (#1117): the planner's top-up for a department's in-charge; the par suggestions for the materials head.
  if (anywhere("stores.shelf.work")) out.push({ to: "/stores/topup", label: "stores.planner.title" });
  if (can(STORES_MASTERS)) out.push({ to: "/stores/par", label: "stores.planner.parLink" });
  // #1154 (R1): the masters moved off `/stores` into Setup; the home keeps a door to it.
  if (can(STORES_MASTERS)) out.push({ to: "/stores/setup", label: "nav.storesSetup" });
  return out;
}
