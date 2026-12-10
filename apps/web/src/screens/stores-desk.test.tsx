import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { StoresDesk, StoresSetup } from "./stores-desk";

/**
 * STORES S1 (#1111) — the six masters tabs for the materials head, a dry-run import table, and "No permission" otherwise.
 * #1154 (R1): the tabs are Setup (`/stores/setup`); `/stores` is the home with each person's own screens.
 */
type Call = { method: string; path: string; body: unknown };

const ITEMS = [
  { id: "i1", code: "HK-BAG-0007", name: "Biomedical waste bag, yellow", class: "consumable", baseUom: "piece", categoryId: null, categoryName: null, trackMode: "shelf", searchAliases: ["peeli thaili"], active: true, issuePack: { uom: "piece", multiplier: 1 } },
  { id: "i2", code: "HK-MOP-0001", name: "Wet mop refill", class: "consumable", baseUom: "piece", categoryId: null, categoryName: null, trackMode: "shelf", searchAliases: [], active: true, issuePack: { uom: "piece", multiplier: 1 } },
];

function mock(hospital: string[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown;
    calls.push({ method, path, body });
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital, scoped: { department: {}, floor: {} } } });
    if (path === "/stores/categories") return json({ categories: [{ id: "c1", code: "HSK", name: "Housekeeping and sanitation", nameHi: null, parentId: null, active: true }] });
    if (path === "/stores/items") return json({ items: ITEMS });
    if (path === "/stores/my-shelves") return json({ shelves: [] });
    if (path === "/stores/items/import") {
      return json({ dryRun: true, created: 0, wouldCreate: 1, refusals: [{ row: 2, code: "duplicate_item", message: "looks like \"Wet mop refill\", already on the master" }] });
    }
    return new Response("{}", { status: 404 });
  }));
  return calls;
}

beforeEach(() => { setToken("t"); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the Stores desk", () => {
  it("Setup shows the six tabs and a dry-run table that names each refused row", async () => {
    const calls = mock(["stores.masters.manage"]);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />);
    expect(await screen.findByRole("tab", { name: "Categories" })).toBeInTheDocument();
    for (const name of ["Items", "Stores", "Shelves", "Usual stock", "New items"]) expect(screen.getByRole("tab", { name })).toBeInTheDocument();
    expect(await screen.findByRole("cell", { name: "Housekeeping and sanitation" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Items" }));
    await user.click(await screen.findByText("Import items"));
    await user.type(screen.getByRole("textbox", { name: "Import items" }), "IMP-1,Floor wiper,consumable,piece,HSK,shelf{enter}IMP-2,Wet mop refil,consumable,piece,HSK,shelf");
    await user.click(screen.getByRole("button", { name: "Check sheet" }));
    const table = await screen.findByTestId("stores-import-result");
    expect(table).toHaveTextContent("Ready to add: 1");
    expect(table).toHaveTextContent("2");
    expect(table).toHaveTextContent("Wet mop refill");
    await waitFor(() => expect(calls.find((c) => c.path === "/stores/items/import")?.body).toMatchObject({ dryRun: true }));
  });

  // #1154 R2: the materials head's `/stores` route is Today now (`stores-today.test.tsx`); `StoresDesk` is the links home.
  it("#1154 R1: StoresDesk for the materials head is their own screens, Setup among them, and no masters tab", async () => {
    mock(["stores.masters.manage"]);
    renderWithRouter(<StoresDesk />);
    const links = await screen.findByTestId("stores-ticket-links");
    expect(within(links).getByRole("link", { name: "Setup" })).toHaveAttribute("href", "/stores/setup");
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("#1154 R1: Setup carries Add items in bulk, and an F8 item hit (?q=<code>) opens Items filtered to it", async () => {
    mock(["stores.masters.manage"]);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />, "/stores/setup?q=HK-BAG-0007");
    expect(await screen.findByTestId("stores-bulk-link")).toHaveAttribute("href", "/stores/bulk");
    expect(await screen.findByRole("tab", { name: "Items", selected: true })).toBeInTheDocument();
    expect(await screen.findByRole("cell", { name: "Biomedical waste bag, yellow" })).toBeInTheDocument();
    expect(screen.queryByRole("cell", { name: "Wet mop refill" })).toBeNull();
    // Other name, typed: "peeli thaili" finds the yellow bag too.
    const find = screen.getByRole("searchbox", { name: "Find an item: name, code or other name" });
    await user.clear(find);
    await user.type(find, "peeli");
    expect(screen.getByRole("cell", { name: "Biomedical waste bag, yellow" })).toBeInTheDocument();
  });

  it("#1154 R1: Setup without the masters grant says No permission", async () => {
    mock(["materials.stock.issue"]);
    renderWithRouter(<StoresSetup />);
    expect(await screen.findByTestId("stores-desk-denied")).toHaveTextContent("No permission");
  });

  it("a person with no Stores grant and no shelf reads No permission", async () => {
    mock([]);
    renderWithRouter(<StoresDesk />);
    expect(await screen.findByText("No permission")).toBeInTheDocument();
  });
});
