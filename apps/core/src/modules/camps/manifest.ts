import type { ModuleManifest } from "../../kernel/modules/manifest";

/**
 * MEDICAL CAMPS v1 (#1156, decision 0103) — a leaf module. It reaches `patients` (registration), `opd`
 * (the doctor, the hospital slot and the free-visit pass) and nothing reaches into it.
 *
 * Seven permissions, one per job at a camp:
 *   camps.manage      set up a camp: date, place, theme, team, doctors, pass terms (the camp admin)
 *   camps.read        see camps, their registrations and the card
 *   camps.register    register a patient and record consent and screening (registration and vitals)
 *   camps.consult     record the camp doctor's note (the camp doctor)
 *   camps.pass.issue  book the hospital slot, issue the pass, print the card (the health guide)
 *   camps.calls.work  the follow-up call list (the coordinator and the front desk)
 *   camps.dispense    take medicines to the camp, give them with batches, bring the rest back (the pharmacist)
 *
 * One menu entry, `/camps`. No subscription and no job: the messages are queued when the pass is issued and
 * stopped by opd's visit-opened hook, and the call list is computed when it is read.
 */
export const campsManifest: ModuleManifest = {
  key: "camps",
  title: "Medical camps",
  menu: [{ path: "/camps", label: "Medical camps", permission: "camps.read" }],
  permissions: [
    "camps.manage",
    "camps.read",
    "camps.register",
    "camps.consult",
    "camps.pass.issue",
    "camps.calls.work",
    "camps.dispense",
  ],
  subscriptions: [],
};
