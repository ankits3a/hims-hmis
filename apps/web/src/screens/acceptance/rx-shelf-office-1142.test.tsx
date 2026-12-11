import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { setToken } from "../../lib/api";
import { renderWithProviders, renderWithRouter, stubFetch } from "../../test-utils";
import { DrugField } from "../../components/drug-field";
import { PharmacyOffice } from "../pharmacy-office/pharmacy-office";
import { OFFICE_REDIRECTS } from "../pharmacy-office/pages";
import type { WireMedicineHit } from "../../lib/formulary-api";

/**
 * ACCEPTANCE — issue #1142, spec docs/specs/1142-rx-shelf-and-office-everyday.md (owner APPROVED 2026-11-29): the web half.
 */

// ── D3: the doctor's drug field ──

const hit = (over: Partial<WireMedicineHit> & Pick<WireMedicineHit, "id" | "name">): WireMedicineHit => ({
  form: "tablet", strength: "500 mg", code: null, routeClass: "systemic", salts: ["paracetamol"], prefix: false, reviewed: true, ...over,
});

function Prescribing(): React.ReactElement {
  const [value, setValue] = useState("");
  return (
    <DrugField
      value={value} onText={setValue} onPick={(h) => { setValue(h.name); }} inputId="rx-drug"
      nicknames={{ surface: "consult_web", encounterId: "enc-1" }}
    />
  );
}

// ── D5: the pharmacy office ──

function mockOffice(perms: string[]): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.split("?")[0]!.replace(/^.*\/api/, "");
    if (path === "/auth/me") {
      return new Response(JSON.stringify({ actor: { type: "user", id: "u-owner" }, permissions: { hospital: perms, scoped: { department: {}, floor: {} } } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (path === "/pharmacy/office/needs") {
      return new Response(JSON.stringify({ rows: [], sides: [], money: null, copilot: { po: null, pay: null, returns: null } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }));
}

const EVERY_GRANT = [
  "materials.po.raise", "materials.vendors.manage", "pharmacy.dispense.read", "materials.bills.manage", "materials.returns.manage",
  "materials.stock.read", "materials.grn.capture", "materials.counts.perform", "pharmacy.downtime.enter",
  "materials.items.manage", "pharmacy.sale_items.manage", "formulary.manage", "materials.items.merge",
  "pharmacy.register.read", "pharmacy.ndps.custody", "pharmacy.retail.manage", "pharmacy.pharmacists.manage", "pharmacy.messages.manage",
  "pharmacy.reports.read",
];

describe("spec #1142 — web", () => {
  beforeEach(() => { setToken("t"); });
  afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

  it("spec #1142 D3: the doctor's drug field shows each row's shelf mark in words, with no count and no price", async () => {
    const user = userEvent.setup();
    stubFetch({
      "GET /api/formulary/medicines/search": {
        items: [
          { ...hit({ id: "m-calpol", name: "Calpol 500" }), shelf: "in_stock" },
          { ...hit({ id: "m-dolo", name: "Dolo 500" }), shelf: "low" },
          { ...hit({ id: "m-crocin", name: "Crocin 500" }), shelf: "out" },
          { ...hit({ id: "m-para", name: "Paracetamol 500 mg oral tablet", code: "D0230" }), shelf: "not_stocked" },
        ],
      },
    });
    renderWithProviders(<Prescribing />);
    await user.type(screen.getByRole("textbox"), "paracetamol");

    expect(await screen.findByTestId("rx-drug-shelf-m-calpol")).toHaveTextContent(/^In stock$/);
    expect(screen.getByTestId("rx-drug-shelf-m-dolo")).toHaveTextContent(/^Low stock$/);
    expect(screen.getByTestId("rx-drug-shelf-m-crocin")).toHaveTextContent(/^Out of stock$/);
    expect(screen.getByTestId("rx-drug-shelf-m-para")).toHaveTextContent(/^Not stocked$/);
    for (const id of ["m-calpol", "m-dolo", "m-crocin", "m-para"]) {
      expect(screen.getByTestId(`rx-drug-hit-${id}`).textContent ?? "").not.toMatch(/₹|Rs\.?\s?\d|\bMRP\b/);
    }
    // The pick is the row's own medicine, as before.
    await user.click(screen.getByTestId("rx-drug-hit-m-dolo"));
    expect(screen.getByRole("textbox")).toHaveValue("Dolo 500");
  });

  it("spec #1142 D5: the office header shows Today and the everyday pages the person holds, then More with every held page in its group", async () => {
    const user = userEvent.setup();
    mockOffice(EVERY_GRANT);
    renderWithRouter(<PharmacyOffice />, "/pharmacy/office");

    const more = await screen.findByTestId("office-more");
    const header = more.closest("nav")!;
    const order = within(header).getAllByRole("button").map((b) => b.getAttribute("data-testid"));
    expect(order).toEqual(["office-view-today", "office-quick-opening", "office-quick-master", "office-quick-reorder", "office-quick-h1", "office-more"]);
    expect(within(header).getByTestId("office-quick-opening")).toHaveTextContent("Stock in");
    expect(within(header).getByTestId("office-quick-master")).toHaveTextContent("Item master");
    expect(within(header).getByTestId("office-quick-reorder")).toHaveTextContent("Reorder");
    expect(within(header).getByTestId("office-quick-h1")).toHaveTextContent("H1 register");

    await user.click(more);
    const panel = screen.getByTestId("office-more-panel");
    for (const side of ["buy", "pay", "returns", "stock", "items", "law", "reports"]) {
      expect(within(panel).getByTestId(`office-group-${side}`)).toBeInTheDocument();
    }
    for (const key of ["orders", "reorder", "vendors", "bills", "returns", "grn", "opening", "counts", "master", "formulary", "h1", "controlled", "reports"]) {
      expect(within(panel).getByTestId(`office-entry-${key}`)).toBeInTheDocument();
    }

    // A quick page opens where its old address does.
    await user.click(within(header).getByTestId("office-quick-h1"));
    expect(await screen.findByTestId("office-page-law")).toHaveAttribute("data-page", "h1");
    expect(OFFICE_REDIRECTS["/materials/grn"]).toEqual({ view: "stock", page: "grn" });
  });

  it("spec #1142 D5: a person sees only the everyday pages their grants open", async () => {
    mockOffice(["materials.items.manage", "pharmacy.register.read"]);
    renderWithRouter(<PharmacyOffice />, "/pharmacy/office");
    const more = await screen.findByTestId("office-more");
    const header = more.closest("nav")!;
    expect(within(header).getByTestId("office-quick-master")).toBeInTheDocument();
    expect(within(header).getByTestId("office-quick-h1")).toBeInTheDocument();
    expect(within(header).queryByTestId("office-quick-opening")).toBeNull();
    expect(within(header).queryByTestId("office-quick-reorder")).toBeNull();
  });
});
