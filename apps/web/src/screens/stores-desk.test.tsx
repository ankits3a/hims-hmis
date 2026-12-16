import { screen, within } from "@testing-library/react";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { StoresDesk } from "./stores-desk";

/**
 * STORES S1 (#1111) — `/stores` for whoever has no Today: each person's own screens, or "No permission".
 * #1154 (R1): the masters' tabs are Setup (`/stores/setup`); R8 rebuilt Setup (`stores-setup.test.tsx`).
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
  // #1154 R2: the materials head's `/stores` route is Today now (`stores-today.test.tsx`); `StoresDesk` is the links home.
  it("#1154 R1: StoresDesk for the materials head is their own screens, Setup among them, and no masters tab", async () => {
    mock(["stores.masters.manage"]);
    renderWithRouter(<StoresDesk />);
    const links = await screen.findByTestId("stores-ticket-links");
    expect(within(links).getByRole("link", { name: "Setup" })).toHaveAttribute("href", "/stores/setup");
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("a person with no Stores grant and no shelf reads No permission", async () => {
    mock([]);
    renderWithRouter(<StoresDesk />);
    expect(await screen.findByText("No permission")).toBeInTheDocument();
  });
});
