import { ModuleRegistry } from "../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../kernel/modules/manifests";
import { collectOrderKinds, findOrderKindDecl } from "../../kernel/orders/kinds";
import { pharmacyManifest } from "./manifest";

/**
 * PLAN 16c T1 — the seam, as a boot fact.
 *
 * A1: with every installed manifest, `medication` is claimed EXACTLY as declared — series `P`
 * (`pharmacy_dispense`), the counter's own place permission, clinician required. The mutant is a
 * declaration on `lab_order`: it boots (the kernel refuses a duplicate KIND, not a shared series)
 * and would number a dispense `L…`; only the equality below catches it.
 */
describe("the pharmacy manifest claims the medication order kind (16c T1)", () => {
  function installed(): ModuleRegistry {
    const registry = new ModuleRegistry();
    for (const m of ALL_MANIFESTS) registry.install(m);
    return registry;
  }

  it("A1 — medication is claimed on the pharmacy_dispense (P) series, and only once", () => {
    const decls = collectOrderKinds(installed());
    expect(findOrderKindDecl(decls, "medication")).toEqual({
      kind: "medication",
      seriesKey: "pharmacy_dispense",
      placePermission: "pharmacy.dispense.place",
      requiresClinician: true,
      requiresIndication: false,
      selfOrderable: false,
    });
    expect(decls.filter((d) => d.kind === "medication")).toHaveLength(1);
    expect(findOrderKindDecl(decls, "package")).toBeUndefined(); // Plan 26's stays reserved
  });

  it("declares the four counter permissions, P2's register permission and P9's H1 register read, the Rx-issued subscription (T3), and the menu entries (T5, P2, P4, P9, P19, P20)", () => {
    expect(pharmacyManifest.key).toBe("pharmacy");
    expect(pharmacyManifest.permissions).toEqual([
      "pharmacy.dispense.place", "pharmacy.dispense.read", "pharmacy.dispense.scheduled", "pharmacy.sale_items.manage",
      "pharmacy.sale_items.discount", // owner 2026-10-02: the in-charge sets an item's standing discount to the patient
      "pharmacy.items.approve", // #1069: the in-charge or the materials head approves a new drug item
      "pharmacy.pharmacists.manage", "pharmacy.register.read", "pharmacy.register.read_sealed",
      "pharmacy.retail.sell", "pharmacy.retail.manage", "pharmacy.downtime.enter",
      // Parity P5 — the office's reports, and the margin behind its own grant.
      "pharmacy.reports.read", "pharmacy.reports.margin", "pharmacy.tally.export",
      // P6 — the controlled-drug cabinet's key, its witness, and its licences.
      "pharmacy.ndps.custody", "pharmacy.ndps.witness", "pharmacy.licences.manage",
      // P6 (patient messages) — the desk's consent chip, and the office's Messages side.
      "pharmacy.messages.consent", "pharmacy.messages.manage",
      // Stage D1 — the ADR register: report a reaction; causality, sent to PvPI, closed.
      "pharmacy.adr.record", "pharmacy.adr.manage",
      // Stage D2 — the medication error and near-miss log: record; review and close.
      "pharmacy.incidents.record", "pharmacy.incidents.review",
      // Stage D3 — the fridge log: record a reading; add fridges and close an excursion.
      "pharmacy.coldchain.record", "pharmacy.coldchain.manage",
      // Stage D5 — the antimicrobial steward reads the request's prescription line.
      "pharmacy.antimicrobial.approve",
      // Stage D4 — the emergency trays: check, restock and receive; set up a tray and keep its list.
      "pharmacy.trays.check", "pharmacy.trays.manage",
      // #777 (owner 2026-10-13) — the pharmacy tab of Hospital numbers, read-only.
      "pharmacy.metrics.read",
      // #1065 (ruling 0097) — the day's exceptions page and its 08:00 digest: the owner's.
      "pharmacy.exceptions.view",
      "pharmacy.bills.correct",
      // Spec #1068 — the waiting-area pickup board, the kiosk `display` role's.
      "pharmacy.display.read",
    ]);
    expect(pharmacyManifest.menu.map((e) => e.path)).toEqual(["/pharmacy/desk", "/pharmacy/items", "/pharmacy/pharmacists", "/pharmacy/reorder", "/pharmacy/office", "/pharmacy/office/reports", "/pharmacy/registers/h1", "/pharmacy/leakage", "/pharmacy/retail", "/pharmacy/retail-licence", "/pharmacy/downtime", "/pharmacy/display"]);
    expect(pharmacyManifest.subscriptions).toEqual([
      { event: "prescription.issued", consumer: "pharmacy.rx_issued" },
      // P6 (patient messages) — the bill's message, from either counter.
      { event: "dispense.handed_over", consumer: "pharmacy.patient_messages" },
      { event: "retail.sold", consumer: "pharmacy.patient_messages" },
      // Spec #1067 — the short book closed by the purchase itself.
      { event: "purchase_order.sent", consumer: "pharmacy.short_book" },
      { event: "purchase_order.cancelled", consumer: "pharmacy.short_book" },
      { event: "grn.received", consumer: "pharmacy.short_book" },
      { event: "supplier_return.dispatched", consumer: "pharmacy.short_book" },
    ]);
    const all = installed().allPermissions();
    for (const p of pharmacyManifest.permissions) expect(all).toContain(p);
  });
});
