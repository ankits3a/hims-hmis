import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { AgentDock } from "../components/agent-dock";
import { StoresDock } from "../components/stores/stores-screen";
import { setToken } from "../lib/api";
import { AuthProvider } from "../lib/auth";
import i18next from "../lib/i18n";
import { router } from "../router";
import { renderWithRouter, stubFetch } from "../test-utils";

/**
 * #1154 (spec items 1 and 8b, slice R1) — ONE STORES MENU, FILTERED BY ROLE, AND A DOCK NAMED FOR THE MODULE.
 *
 * The board's "Who sees what" (Menus.dc.html): Stores is its own group beside the pharmacy, each person sees their own
 * jobs with "what needs me now" first, Setup sits apart from the daily path, and no Stores row is left under Admin or
 * Desk; the paying desk sits under Billing. R1 lists the screens that exist today (Today, Stock, Requests, Receive
 * goods, Counts and the single Buying screen arrive in R2–R4). Grants are the seeded roles' (`scripts/seed-roles.ts`).
 */
type Grants = { hospital: string[]; department?: string[] };

function renderShell({ hospital, department = [] }: Grants): void {
  window.scrollTo = (): void => {};
  stubFetch({
    "GET /api/auth/me": { actor: { type: "user", id: "u1" }, permissions: { hospital, scoped: { department: department.length === 0 ? {} : { d1: department }, floor: {} } } },
    "GET /api/ops/mode": { mode: "commissioning" },
    "GET /api/alerts": { items: [] },
    "GET /api/patients/search": { items: [] },
  });
  setToken("t-1");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider><RouterProvider router={router} history={createMemoryHistory({ initialEntries: ["/merge"] })} /></AuthProvider>
    </QueryClientProvider>,
  );
}

/** The Stores group's links in order, as `label → href`. */
async function storesMenu(): Promise<string[]> {
  await waitFor(() => expect(document.getElementById("shell-nav-stores")).not.toBeNull());
  return within(document.getElementById("shell-nav-stores")!).getAllByRole("link").map((a) => `${a.textContent ?? ""} → ${a.getAttribute("href") ?? ""}`);
}
/** Every Stores link outside the Stores group, by group id. */
function strayStoresLinks(): string[] {
  return screen.getAllByRole("link")
    .filter((a) => (a.getAttribute("href") ?? "").startsWith("/stores") && a.parentElement?.id !== "shell-nav-stores")
    .map((a) => `${a.parentElement?.id ?? "?"}: ${a.getAttribute("href") ?? ""}`);
}

afterEach(() => { cleanup(); setToken(null); vi.unstubAllGlobals(); });

describe("the Stores menu per role (spec #1154 item 1)", () => {
  it("the materials head: Today, Requests, Stock, Receive goods, Counts (spec item 1); Buying once (the buying desk is not a second row), Setup last; no Control tower (Today carries it); Paying desk under Billing; nothing under Admin", async () => {
    renderShell({ hospital: [
      "stores.masters.manage", "stores.audit.read", "stores.gatepass.raise", "stores.tower.read", "stores.spend.read", "stores.assets.manage",
      "stores.assets.read", "stores.assets.condemn", "stores.buying.manage", "stores.grn.qc", "stores.award.sign", "stores.holds.release", "stores.planner.manage",
      "materials.grn.capture", "materials.counts.manage",
    ] });
    // #1154 (R3): Requests (the tower's readers), Receive goods (the capture grant, or the second person who checks a delivery,
    // `stores.grn.qc`) and Counts (the manager starts one, `materials.counts.manage`; seed-roles gives the materials head both).
    expect(await storesMenu()).toEqual([
      "Today → /stores", "Requests → /stores/requests", "Stock → /stores/stock", "Receive goods → /stores/receive-goods", "Counts → /stores/counts",
      "Buying → /stores/buy", "Assets → /stores/assets", "Gate passes → /stores/passes", "Setup → /stores/setup",
    ]);
    expect(strayStoresLinks()).toEqual(["shell-nav-billing: /stores/pay"]);
  });

  it("the storekeeper: Today, then To pick (D2), Requests, Stock, Receive goods, Counts and Gate passes — To pick in the menu, not only on Today", async () => {
    // #1154 (R3): the storekeeper's capture grant (`materials.grn.capture`, seed-roles) shows Receive goods; Requests (the tower read) stays theirs.
    renderShell({ hospital: ["materials.stock.read", "materials.stock.issue", "materials.stock.receive", "materials.grn.capture", "materials.counts.perform", "stores.gatepass.raise", "stores.tower.read"] });
    expect(await storesMenu()).toEqual([
      "Today → /stores", "To pick → /stores/pick", "Requests → /stores/requests", "Stock → /stores/stock", "Receive goods → /stores/receive-goods",
      "Counts → /stores/counts", "Gate passes → /stores/passes",
    ]);
    expect(strayStoresLinks()).toEqual([]);
  });

  it("a ward's store in-charge (grants AT the department): My shelf first, then Ask for stock and Arriving", async () => {
    renderShell({ hospital: [], department: ["stores.shelf.read", "stores.shelf.work", "stores.purchase.request", "stores.ses.confirm"] });
    expect(await storesMenu()).toEqual([
      "My shelf → /stores", "Ask for stock → /stores/topup", "Arriving → /stores/receive", "Service to confirm → /stores/services", "Buying → /stores/buy",
    ]);
    expect(strayStoresLinks()).toEqual([]);
  });

  it("the HOD: To approve first", async () => {
    renderShell({ hospital: [], department: ["stores.shelf.read", "stores.indents.approve", "stores.purchase.request", "stores.ses.confirm"] });
    const menu = await storesMenu();
    expect(menu[0]).toBe("To approve → /stores/approve");
    expect(menu).toContain("My shelf → /stores");
    expect(strayStoresLinks()).toEqual([]);
  });

  it("the tower's other readers (owner, superintendent, duty manager) keep the Control tower row; the night store keeps Home", async () => {
    // #1154 (R2 + R3 joined): Requests is every tower reader's row (R3: `stores.tower.read`), so they see it beside the tower.
    renderShell({ hospital: ["stores.tower.read", "stores.spend.read"] });
    expect(await storesMenu()).toEqual(["Requests → /stores/requests", "Control tower → /stores/tower"]);
    cleanup();
    renderShell({ hospital: ["stores.nightstore.issue", "stores.tower.read"] });
    expect(await storesMenu()).toEqual(["Home → /stores", "To pick → /stores/pick", "Requests → /stores/requests", "Control tower → /stores/tower"]);
  });

  it("the porter sees In my hands, and the guard sees Gate — each the only Stores row", async () => {
    renderShell({ hospital: ["stores.carry"] });
    expect(await storesMenu()).toEqual(["In my hands → /stores/porter"]);
    cleanup();
    renderShell({ hospital: ["stores.gatepass.scan"] });
    expect(await storesMenu()).toEqual(["Gate → /stores/gate"]);
    expect(strayStoresLinks()).toEqual([]);
  });

  it("#1154 R3: a pharmacist (counts and GRN QC at the pharmacy) gets no Stores Receive goods or Counts row", async () => {
    renderShell({ hospital: ["pharmacy.dispense.read", "materials.counts.perform", "materials.grn.qc", "materials.stock.read", "materials.items.read"] });
    await waitFor(() => expect(screen.getAllByRole("link").length).toBeGreaterThan(0));
    expect(screen.queryByRole("link", { name: "Receive goods" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Counts" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Requests" })).toBeNull();
  });

  it("the group reads Stores and sits after Pharmacy, before Billing", async () => {
    renderShell({ hospital: ["pharmacy.dispense.read", "stores.gatepass.raise", "billing.invoice.issue"] });
    await storesMenu();
    const text = screen.getByRole("navigation").textContent ?? "";
    expect(text.indexOf("Pharmacy")).toBeLessThan(text.indexOf("Stores"));
    expect(text.indexOf("Stores")).toBeLessThan(text.indexOf("Billing"));
  });
});

describe("the dock is named for the module (spec #1154 item 8b)", () => {
  const dock = (): React.ReactElement => <AgentDock answer={null} log={[]} onAsk={() => {}} placeholder="Ask" idle="Idle" />;

  it("on a Stores screen the bar reads STORES AGENT — the concierge and a screen's own dock (bulk add) alike; elsewhere DESK AGENT", async () => {
    stubFetch({ "GET /api/auth/me": { actor: { type: "user", id: "u1" }, permissions: { hospital: [], scoped: { department: {}, floor: {} } } } });
    setToken("t-1");
    renderWithRouter(<StoresDock />);
    expect(await within(await screen.findByTestId("stores-dock")).findByText("STORES AGENT")).toBeInTheDocument();
    expect(screen.queryByText("DESK AGENT")).toBeNull();
    cleanup();

    render(<StoresDock>{dock()}</StoresDock>);
    expect(within(screen.getByTestId("stores-dock")).getByText("STORES AGENT")).toBeInTheDocument();
    cleanup();

    render(dock());
    expect(screen.getByText("DESK AGENT")).toBeInTheDocument();
    expect(screen.queryByText("STORES AGENT")).toBeNull();
  });

  it("in Hindi the Stores bar reads स्टोर एजेंट", async () => {
    await act(async () => { await i18next.changeLanguage("hi"); });
    try {
      render(<StoresDock>{dock()}</StoresDock>);
      expect(within(screen.getByTestId("stores-dock")).getByText("स्टोर एजेंट")).toBeInTheDocument();
    } finally {
      await act(async () => { await i18next.changeLanguage("en"); });
    }
  });
});
