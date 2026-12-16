import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { StoresStock } from "./stores-stock";
import type { WireStockItem, WireStockRow, WireStoresStock } from "@hmis/contracts";

/**
 * #1154 (spec item 4, slice R2) — Stock, the board's Stock artboard: search first, chips with live counts, one list
 * (in store, at wards, on the way, the usual stock bar, the state as a word), and the item's drawer: where it is, the
 * last moves (who gave, who got), the usual stock at the store (editable for the masters), and its actions.
 */
type Call = { method: string; path: string; body: unknown };

const row = (itemId: string, name: string, extra: Partial<WireStockRow> = {}): WireStockRow => ({
  itemId, code: `HSK-${itemId}`, name, group: "Housekeeping", groupId: "c1", baseUom: "piece", trackMode: "shelf",
  inStore: 210, central: 210, departments: 96, otherStores: 0, inTransit: 0, usual: { minBase: 100, reorderBase: 150, maxBase: 400 },
  state: "ok", expiring60: false, notMoved90: false, tagged: false, ...extra,
});
const ROWS: WireStockRow[] = [
  row("i1", "Biomedical waste bag, yellow", { inStore: 40, central: 40, departments: 132, inTransit: 38, state: "low" }),
  row("i2", "Biomedical waste bag, red"),
  row("i3", "Biomedical waste bag, blue", { inStore: 0, central: 0, departments: 18, state: "out", usual: { minBase: 40, reorderBase: 60, maxBase: 200 } }),
  row("i4", "Sharps container, 5 L", { expiring60: true }),
  row("i5", "Patient monitor", { group: "Medical equipment", groupId: "c2", trackMode: "tagged", tagged: true, usual: null, inStore: 6, notMoved90: true }),
];
const stock = (may: WireStoresStock["may"]): WireStoresStock => ({
  at: "2026-12-07T05:14:00.000Z", store: { id: "g1", code: "GEN-MAIN", name: "Central store" },
  stores: [{ id: "g1", code: "GEN-MAIN", name: "Central store", kind: "central" }, { id: "g2", code: "GEN-NIGHT", name: "Night store", kind: "night" }],
  groups: [{ id: "c1", name: "Housekeeping" }, { id: "c2", name: "Medical equipment" }], items: ROWS, may,
});
const HEAD_MAY = { setUsual: true, editItem: true, askToBuy: true, give: false };
const KEEPER_MAY = { setUsual: false, editItem: false, askToBuy: false, give: true };
const ITEM: WireStockItem = {
  row: ROWS[0]!,
  places: [{ id: "g1", name: "Central store", kind: "central", qty: 40 }, { id: "s1", name: "Housekeeping", kind: "shelf", qty: 52 }, { id: "s2", name: "ICU", kind: "shelf", qty: 80 }],
  transit: [{ indentId: "t19", indentNo: "MIN2612070019", qty: 38 }],
  moves: [
    { at: "2026-12-07T04:42:00.000Z", kind: "given", place: "Central store", other: "Medicine ward 4B", qty: -38, by: { id: "u2", name: "Ramesh Kumar" }, indentNo: "MIN2612070019", docNo: null },
    { at: "2026-12-07T03:35:00.000Z", kind: "received", place: "ICU", other: "Central store", qty: 30, by: { id: "u3", name: "Sister Anita" }, indentNo: "MIN2612070015", docNo: null },
    { at: "2026-12-05T05:00:00.000Z", kind: "supplier", place: "Central store", other: null, qty: 200, by: { id: "u2", name: "Ramesh Kumar" }, indentNo: null, docNo: "GRN2612050003" },
    { at: "2026-12-04T05:00:00.000Z", kind: "counted", place: "ICU", other: null, qty: -4, by: { id: "u3", name: "Sister Anita" }, indentNo: null, docNo: null },
  ],
  usePerDay: 20, lastsDays: 2,
};

function mock(may: WireStoresStock["may"], hospital: string[] = ["materials.stock.read"]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown });
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital, scoped: { department: {}, floor: {} } } });
    if (path === "/stores/stock") return json(stock(may));
    if (path === "/stores/stock/i1") return json(ITEM);
    if (path === "/stores/par" && method === "POST") return json({ ok: true });
    return new Response("{}", { status: 404 });
  }));
  return calls;
}

const listed = (): string[] => within(screen.getByTestId("stock-rows")).queryAllByTestId(/^stock-row-/).map((r) => r.getAttribute("data-testid")!.replace("stock-row-", ""));

beforeEach(() => { setToken("t"); window.innerWidth = 1366; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Stock (spec #1154 item 4)", () => {
  it("search first; chips count within the search and filter; gold only for Running low and Out above 0", async () => {
    mock(HEAD_MAY);
    const user = userEvent.setup();
    renderWithRouter(<StoresStock />);
    expect(await screen.findByRole("heading", { level: 1, name: "Stock" })).toBeInTheDocument();
    await waitFor(() => expect(listed()).toEqual(["i1", "i2", "i3", "i4", "i5"]));
    expect(screen.getByTestId("stock-count")).toHaveTextContent("5 items");
    const chip = (k: string): HTMLElement => screen.getByTestId(`stock-chip-${k}`);
    expect(chip("all")).toHaveTextContent("All5");
    expect(chip("low")).toHaveTextContent("Running low1");
    expect(chip("low")).toHaveClass("warn");
    expect(chip("out")).toHaveClass("warn");
    expect(chip("expiring")).toHaveTextContent("Expiring in 60 days1");
    expect(chip("idle")).toHaveTextContent("Not moved in 90 days1");
    expect(chip("tagged")).toHaveTextContent("Equipment with tags1");
    expect(chip("expiring")).not.toHaveClass("warn");

    const yellow = screen.getByTestId("stock-row-i1");
    expect(yellow).toHaveTextContent("Biomedical waste bag, yellow");
    expect(yellow).toHaveTextContent("HSK-i1 · Housekeeping");
    expect(yellow).toHaveTextContent("40");
    expect(yellow).toHaveTextContent("132");
    expect(yellow).toHaveTextContent("38");
    expect(yellow).toHaveTextContent("150–400");
    expect(yellow).toHaveTextContent("Running low");
    expect(screen.getByTestId("stock-row-i3")).toHaveTextContent("Out");
    expect(screen.getByTestId("stock-row-i5")).toHaveTextContent("Not set");

    await user.click(chip("out"));
    expect(listed()).toEqual(["i3"]);
    await user.click(chip("all"));
    await user.type(screen.getByTestId("stock-search"), "waste bag");
    expect(listed()).toEqual(["i1", "i2", "i3"]);
    expect(chip("tagged")).toHaveTextContent("Equipment with tags0");
    expect(chip("tagged")).not.toHaveClass("warn");
    expect(screen.getByTestId("stock-shown")).toHaveTextContent("3 of 5 shown · “waste bag”");
    await user.selectOptions(screen.getByTestId("stock-group"), "c2");
    expect(listed()).toEqual([]);
    expect(screen.getByText("No item matches")).toBeInTheDocument();
  });

  it("the drawer: where it is (on the way under its request), the last moves — who gave, who got — and the usual stock the materials head saves", async () => {
    const calls = mock(HEAD_MAY, ["stores.masters.manage", "materials.stock.read"]);
    const user = userEvent.setup();
    renderWithRouter(<StoresStock />);
    await user.click(await screen.findByTestId("stock-row-i1"));
    const drawer = await screen.findByTestId("stock-drawer");
    expect(within(drawer).getByRole("heading", { level: 2 })).toHaveTextContent("Biomedical waste bag, yellow");
    expect(drawer).toHaveTextContent("HSK-i1 · Housekeeping · Counted stock · piece");
    await waitFor(() => expect(within(drawer).getByTestId("stock-drawer-state")).toHaveTextContent("Running low · lasts 2 days"));

    const where = within(drawer).getByTestId("stock-where");
    expect(where).toHaveTextContent("Where it is · 210 in all");
    expect(where).toHaveTextContent("Central store40");
    expect(where).toHaveTextContent("On the way (Request 0019)38");
    expect(where).not.toHaveTextContent("MIN2612070019");

    const moves = within(drawer).getByTestId("stock-moves");
    expect(moves).toHaveTextContent("Central store → Medicine ward 4B (Request 0019), given by Ramesh Kumar");
    expect(moves).toHaveTextContent("−38");
    expect(moves).toHaveTextContent("ICU received from Central store (Request 0015), received by Sister Anita");
    expect(moves).toHaveTextContent("Supplier delivery GRN2612050003, received by Ramesh Kumar");
    expect(moves).toHaveTextContent("+200");
    expect(moves).toHaveTextContent("Counted stock at ICU, by Sister Anita");

    const usual = within(drawer).getByTestId("stock-usual");
    expect(usual).toHaveTextContent("Usual stock in Central store");
    const below = within(usual).getByTestId("usual-below");
    expect(below).toHaveValue("150");
    await user.clear(below);
    await user.type(below, "200");
    await user.click(within(usual).getByTestId("usual-save"));
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.path === "/stores/par")?.body)
      .toEqual({ shelfId: "g1", itemId: "i1", minBase: 100, reorderBase: 200, maxBase: 400 }));
    expect(await within(usual).findByText("Usual stock saved")).toBeInTheDocument();

    expect(within(drawer).getByTestId("stock-ask-to-buy")).toHaveAttribute("href", "/stores/buy?tab=ask&item=i1");
    expect(within(drawer).getByTestId("stock-edit")).toHaveAttribute("href", "/stores/setup?tab=items&q=HSK-i1");
    expect(within(drawer).queryByTestId("stock-give")).toBeNull();

    await user.click(within(drawer).getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("stock-drawer")).toBeNull();
  });

  it("the storekeeper reads the usual stock, may give to a ward, and does not edit; ?item= opens the drawer from a link", async () => {
    mock(KEEPER_MAY, ["materials.stock.read", "materials.stock.issue"]);
    renderWithRouter(<StoresStock />, "/stores/stock?item=i1");
    const drawer = await screen.findByTestId("stock-drawer");
    const usual = await within(drawer).findByTestId("stock-usual");
    expect(usual).toHaveTextContent("Order when below150 piece");
    expect(usual).toHaveTextContent("Fill up to400 piece");
    expect(within(usual).queryByTestId("usual-save")).toBeNull();
    expect(within(drawer).getByTestId("stock-give")).toHaveAttribute("href", "/stores/pick");
    expect(within(drawer).queryByTestId("stock-ask-to-buy")).toBeNull();
    expect(within(drawer).queryByTestId("stock-edit")).toBeNull();
    expect(screen.queryByRole("link", { name: /New item/ })).toBeNull();
  });
});
