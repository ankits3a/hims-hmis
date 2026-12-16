import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { StoresSetup } from "./stores-setup";
import type { WireItemRequest, WireShelfView, WireStockRow, WireStoresItem, WireStoresStock } from "@hmis/contracts";

/**
 * #1154 (phase 2, slice R8) — Setup, the board's Setup artboard in the Users screen's pattern: a tab strip with counts,
 * search first, chips with live counts, compact rows, one drawer per record, "+ New" drawers; Usual stock as one table per
 * shelf saved together. Every write here is an intent that already existed — these tests pin which one each act calls.
 */
type Call = { method: string; path: string; query: string; body: unknown };

const item = (id: string, code: string, name: string, extra: Partial<WireStoresItem> = {}): WireStoresItem => ({
  id, code, name, class: "consumable", baseUom: "piece", categoryId: "c1", categoryName: "Housekeeping and sanitation", trackMode: "shelf",
  searchAliases: [], active: true, issuePack: { uom: "piece", multiplier: 1 }, ...extra,
});
const ITEMS: WireStoresItem[] = [
  item("i1", "HSK-BAG-0102", "Biomedical waste bag, yellow", { searchAliases: ["peeli thaili"] }),
  item("i2", "HSK-PHN-0130", "Phenyl 1 L bottle", { baseUom: "bottle" }),
  item("i3", "HSK-PHN-0131", "Phenyl 1 litre bottle", { baseUom: "bottle" }),
  item("i4", "GEN-SAN-0007", "Hand sanitiser 500 ml", { trackMode: "expensed", categoryId: "c2", categoryName: "General and sundries", baseUom: "bottle" }),
  item("i5", "FUR-BIN-0042", "Dustbin 20 L, pedal", { trackMode: "durable", categoryId: "c3", categoryName: "Furniture and fixtures" }),
  item("i6", "ELE-TUB-0020", "LED tube light 20 W", { categoryId: "c4", categoryName: "Electrical" }),
];
const CATS = [
  { id: "c1", code: "HSK", name: "Housekeeping and sanitation", nameHi: "सफ़ाई", parentId: null, active: true },
  { id: "c2", code: "GEN", name: "General and sundries", nameHi: null, parentId: null, active: true },
  { id: "c3", code: "FUR", name: "Furniture and fixtures", nameHi: null, parentId: null, active: true },
  { id: "c4", code: "ELE", name: "Electrical", nameHi: null, parentId: null, active: true },
  { id: "c5", code: "HSK-BIO", name: "Biomedical waste", nameHi: null, parentId: "c1", active: true },
];
const STORES = [
  { id: "g1", code: "GEN-MAIN", name: "Central store", kind: "central" as const, parentId: null, departmentId: null, suppliedBy: null, custodianRoles: ["storekeeper"] },
  { id: "g2", code: "GEN-NIGHT", name: "Night store", kind: "night" as const, parentId: null, departmentId: null, suppliedBy: "g1", custodianRoles: ["duty_manager", "nursing_supervisor"] },
];
const SHELVES = [
  { id: "s1", code: "MED4B-F4", name: "Ward 4B shelf", kind: "shelf" as const, parentId: "f4", departmentId: "d1", suppliedBy: "g1", custodianRoles: [], departmentCode: "MED4B", departmentName: "Medicine ward 4B", floorName: "4th floor" },
  { id: "s2", code: "ICU-F2", name: "ICU shelf", kind: "shelf" as const, parentId: "f2", departmentId: "d2", suppliedBy: "g1", custodianRoles: [], departmentCode: "ICU", departmentName: "ICU", floorName: "2nd floor" },
];
const stockRow = (i: WireStoresItem, usual: WireStockRow["usual"]): WireStockRow => ({
  itemId: i.id, code: i.code, name: i.name, group: i.categoryName, groupId: i.categoryId, baseUom: i.baseUom, trackMode: i.trackMode, inStore: 10, central: 10,
  departments: 0, otherStores: 0, inTransit: 0, usual, state: "ok", expiring60: false, notMoved90: false, tagged: false,
});
const STOCK: WireStoresStock = {
  at: "2026-12-10T05:00:00.000Z", store: { id: "g1", code: "GEN-MAIN", name: "Central store" },
  stores: [{ id: "g1", code: "GEN-MAIN", name: "Central store", kind: "central" }, { id: "g2", code: "GEN-NIGHT", name: "Night store", kind: "night" }],
  groups: [], may: { setUsual: true, editItem: true, askToBuy: false, give: false },
  items: [
    stockRow(ITEMS[0]!, { minBase: 100, reorderBase: 150, maxBase: 400 }), stockRow(ITEMS[1]!, { minBase: 10, reorderBase: 20, maxBase: 60 }), stockRow(ITEMS[2]!, null),
    stockRow(ITEMS[3]!, null), stockRow(ITEMS[4]!, null), stockRow(ITEMS[5]!, null),
  ],
};
const SHELF_VIEW: WireShelfView = {
  shelf: SHELVES[0]!, arriving: [], may: { work: false },
  items: [
    { itemId: "i1", code: "HSK-BAG-0102", name: "Biomedical waste bag, yellow", baseUom: "piece", trackMode: "shelf", onHand: 30, status: "ok", par: { minBase: 10, reorderBase: 20, maxBase: 50 }, lastCheckAt: null, usePerDay30: 2, usePerOpdVisit: null, usePerBedDay: null },
    { itemId: "i6", code: "ELE-TUB-0020", name: "LED tube light 20 W", baseUom: "piece", trackMode: "shelf", onHand: 4, status: "ok", par: { minBase: 1, reorderBase: 2, maxBase: 6 }, lastCheckAt: null, usePerDay30: 0, usePerOpdVisit: null, usePerBedDay: null },
    { itemId: "i2", code: "HSK-PHN-0130", name: "Phenyl 1 L bottle", baseUom: "bottle", trackMode: "shelf", onHand: 2, status: "ok", par: null, lastCheckAt: null, usePerDay30: 0, usePerOpdVisit: null, usePerBedDay: null },
  ],
};
const ASK: WireItemRequest = {
  id: "r1", name: "Toilet brush long handle", note: "for the ward toilets", status: "open", requestedBy: "u7", requestedByName: "Sister Anita",
  shelfId: "s1", departmentId: "d1", departmentName: "Medicine ward 4B", resolvedItemId: null, createdAt: "2026-12-10T04:30:00.000Z",
  similar: [{ itemId: "i1", code: "HSK-BAG-0102", name: "Biomedical waste bag, yellow" }],
};
const OFFICE = {
  duplicates: [{ why: "similar_name", itemClass: "consumable", survivor: { id: "i2", code: "HSK-PHN-0130", name: "Phenyl 1 L bottle", onHandBase: 20 }, merged: { id: "i3", code: "HSK-PHN-0131", name: "Phenyl 1 litre bottle", onHandBase: 0 } }],
  scanned: 6, awaitingApproval: [], readyToMerge: [], recent: [],
};
const MANAGER = ["stores.masters.manage", "materials.stock.read", "materials.items.manage", "materials.items.merge"];

let calls: Call[] = [];
function mock(hospital: string[], over: Record<string, unknown> = {}): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const [path = "", query = ""] = raw.replace(/^.*\/api/, "").split("?");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, path, query, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown });
    const json = (b: unknown, status = 200): Response => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    const key = `${method} ${path}`;
    if (key in over) { const v = over[key]; return v instanceof Response ? v : json(v); }
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital, scoped: { department: {}, floor: {} } } });
    if (key === "GET /stores/items") return json({ items: ITEMS });
    if (key === "GET /stores/categories") return json({ categories: CATS });
    if (key === "GET /stores/stores") return json({ stores: STORES });
    if (key === "GET /stores/shelves") return json({ shelves: SHELVES });
    if (key === "GET /stores/requests") return json({ requests: [ASK] });
    if (key === "GET /stores/cards") return json({ cards: [{ cardId: "k1", shelfId: "s2", shelfName: "ICU shelf", checkId: "c", at: "2026-12-10T03:00:00.000Z", lines: [{ itemId: "i5", name: "Dustbin 20 L, pedal", book: 6, counted: 7 }] }] });
    if (key === "GET /stores/pickers") return json({ floors: [{ id: "f4", code: "F4", name: "4th floor" }], departments: [{ id: "d3", code: "ENT", name: "ENT" }] });
    if (key === "GET /stores/stock") return hospital.includes("materials.stock.read") ? json(STOCK) : json({ code: "not_permitted" }, 403);
    if (key === "GET /stores/shelves/s1") return json(SHELF_VIEW);
    if (/^GET \/stores\/stock\/i\d$/.test(key)) {
      const id = path.split("/").pop()!;
      const r = STOCK.items.find((x) => x.itemId === id)!;
      return json({ row: query.includes("g2") ? { ...r, usual: null } : r, places: [], transit: [], moves: [], usePerDay: null, lastsDays: null });
    }
    if (key === "GET /pharmacy/office/items") return hospital.includes("materials.items.merge") ? json(OFFICE) : json({}, 403);
    if (key === "GET /pharmacy/office/item-merges/preview") {
      return json({ survivor: {}, merged: {}, refusals: [], stock: [], moves: [], stays: [], irreversible: true });
    }
    if (key === "POST /stores/bulk/match") {
      const name = ((calls.at(-1)!.body as { lines: { name: string }[] }).lines[0]!.name).toLowerCase();
      if (name.includes("phenyl 1 l")) return json({ matches: [{ kind: "likely", how: "near", itemId: "i2", code: "HSK-PHN-0130", name: "Phenyl 1 L bottle", baseUom: "bottle", trackMode: "shelf" }] });
      return json({ matches: [{ kind: "new", suggest: { code: "HSK-PHEN-0001", name, class: "consumable", category: "HSK", trackMode: "shelf", unit: "can" } }] });
    }
    if (key === "POST /stores/items") return json({ itemId: "i99" });
    if (method === "POST" && /^\/stores\/items\/i\d$/.test(path)) return json({ ok: true });
    if (method === "PATCH" && /^\/materials\/items\/i\d$/.test(path)) return json({ ok: true });
    if (key === "POST /stores/par") return json({ ok: true });
    if (key === "POST /stores/categories") return json({ categoryId: "c9" });
    if (key === "POST /stores/stores") return json({ storeId: "g9" });
    if (key === "POST /stores/shelves") return json({ shelfId: "s9" });
    if (key === "POST /stores/requests/r1/resolve") return json({ ok: true });
    if (key === "POST /pharmacy/office/item-merges") return json({ merge: { id: "m1" } });
    if (path === "/stores/planner/par-suggestions") return json([]);
    if (path === "/stores/planner/monthly") return json({ stockOutsWithoutWarning: 0, unchangedPct: null });
    return new Response("{}", { status: 404 });
  }));
}
const posted = (method: string, path: string): Call | undefined => calls.find((c) => c.method === method && c.path === path);

beforeEach(() => { setToken("t"); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Setup (#1154 R8)", () => {
  it("the board's header and tab strip: Setup with its count, Add items in bulk, + New item, six tabs each with a count", async () => {
    mock(MANAGER);
    renderWithRouter(<StoresSetup />);
    expect(await screen.findByRole("heading", { level: 1, name: "Setup" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("setup-count")).toHaveTextContent("6 items"));
    expect(screen.getByTestId("stores-bulk-link")).toHaveAttribute("href", "/stores/bulk");
    expect(screen.getByRole("button", { name: "+ New item" })).toBeInTheDocument();
    const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
    await waitFor(() => expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Items6", "Item groups5", "Stores2", "Department shelves2", "Usual stock2", "New item asks1",
    ]));
    expect(tabs[0]).toMatch(/^Items/);
    expect(screen.getByRole("tab", { name: /^Items/, selected: true })).toBeInTheDocument();
    // No form above a table any more: the old seven boxes are gone.
    expect(screen.queryByRole("button", { name: "Add item" })).toBeNull();
  });

  it("Items: search by other name, chips with live counts (gold only for what needs the manager), compact rows with the usual stock", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />);
    const rows = await screen.findByTestId("setup-item-rows");
    await waitFor(() => expect(screen.getByTestId("setup-chip-dupes")).toHaveTextContent("Possible duplicates2"));
    const chip = (k: string): HTMLElement => screen.getByTestId(`setup-chip-${k}`);
    expect(chip("all")).toHaveTextContent("All6");
    expect(chip("noUsual")).toHaveTextContent("No usual stock2");
    expect(chip("noUsual")).toHaveClass("warn");
    expect(chip("shelf")).toHaveTextContent("Counted stock4");
    expect(chip("expensed")).toHaveTextContent("Used straight away1");
    expect(chip("durable")).toHaveTextContent("Durable1");
    expect(chip("shelf")).not.toHaveClass("warn");
    expect(screen.getByTestId("setup-usual-HSK-BAG-0102")).toHaveTextContent("150–400");
    expect(screen.getByTestId("setup-usual-ELE-TUB-0020")).toHaveTextContent("—");
    expect(screen.getByTestId("setup-usual-GEN-SAN-0007")).toHaveTextContent("·");
    expect(within(rows).getByTestId("setup-item-HSK-PHN-0131")).toHaveClass("dup");

    await user.click(chip("noUsual"));
    expect(within(rows).getAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual(["setup-item-ELE-TUB-0020", "setup-item-HSK-PHN-0131"]);
    await user.click(chip("all"));
    await user.type(screen.getByRole("searchbox", { name: "Find an item: name, code or other name" }), "peeli");
    expect(within(rows).getAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual(["setup-item-HSK-BAG-0102"]);
    expect(chip("all")).toHaveTextContent("All1");
  });

  it("an F8 item hit (?q=<code>) opens Items filtered to it", async () => {
    mock(MANAGER);
    renderWithRouter(<StoresSetup />, "/stores/setup?tab=items&q=HSK-BAG-0102");
    const rows = await screen.findByTestId("setup-item-rows");
    await waitFor(() => expect(within(rows).getAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual(["setup-item-HSK-BAG-0102"]));
  });

  it("the item drawer: group, how it is kept and other names save through the Stores item edit; the name through the item master", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />);
    await user.click(await screen.findByTestId("setup-item-HSK-BAG-0102"));
    const d = await screen.findByTestId("setup-item-drawer");
    expect(within(d).getByRole("heading", { level: 2, name: "Biomedical waste bag, yellow" })).toBeInTheDocument();
    expect(within(d).getByTestId("setup-item-save")).toBeDisabled();
    await user.selectOptions(within(d).getByRole("combobox", { name: "Group" }), "c5");
    await user.click(within(d).getByRole("button", { name: "Durable (counted, never used up)" }));
    const aliases = within(d).getByRole("textbox", { name: /Other names/ });
    await user.clear(aliases);
    await user.type(aliases, "peeli thaili; yellow bag");
    const name = within(d).getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Biomedical waste bag, yellow, 30 L");
    await user.click(within(d).getByTestId("setup-item-save"));
    await waitFor(() => expect(posted("POST", "/stores/items/i1")?.body).toEqual({ categoryId: "c5", trackMode: "durable", searchAliases: ["peeli thaili", "yellow bag"] }));
    await waitFor(() => expect(posted("PATCH", "/materials/items/i1")?.body).toEqual({ name: "Biomedical waste bag, yellow, 30 L" }));
    expect(await screen.findByTestId("setup-said")).toHaveTextContent("Biomedical waste bag, yellow, 30 L saved");
  });

  it("the item drawer: usual stock per store saves through the usual-stock act; Stop using asks first and then patches the master", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />);
    await user.click(await screen.findByTestId("setup-item-ELE-TUB-0020"));
    const d = await screen.findByTestId("setup-item-drawer");
    const below = await within(d).findByRole("textbox", { name: "Night store: Order when below" });
    await waitFor(() => expect(below).toBeEnabled());
    await user.type(below, "5");
    await user.type(within(d).getByRole("textbox", { name: "Night store: Fill up to" }), "20");
    await user.click(within(d).getByTestId("setup-item-usual-save"));
    await waitFor(() => expect(posted("POST", "/stores/par")?.body).toEqual({ shelfId: "g2", itemId: "i6", minBase: 0, reorderBase: 5, maxBase: 20 }));

    await user.click(within(d).getByTestId("setup-item-stop"));
    expect(posted("PATCH", "/materials/items/i6")).toBeUndefined();
    await user.click(within(d).getByTestId("setup-item-stop-yes"));
    await waitFor(() => expect(posted("PATCH", "/materials/items/i6")?.body).toEqual({ active: false }));
  });

  it("gates: without the item master grant the name is read-only and there is no Stop using; without merge, no duplicates chip and no merge", async () => {
    mock(["stores.masters.manage", "materials.stock.read"]);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />);
    await user.click(await screen.findByTestId("setup-item-HSK-BAG-0102"));
    const d = await screen.findByTestId("setup-item-drawer");
    expect(within(d).queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(within(d).queryByTestId("setup-item-stop")).toBeNull();
    expect(within(d).queryByTestId("setup-item-merge")).toBeNull();
    expect(screen.queryByTestId("setup-chip-dupes")).toBeNull();
    expect(calls.some((c) => c.path === "/pharmacy/office/items")).toBe(false);
  });

  it("without the stock read, the usual column is blank and the No usual stock chip is left out (not shown as 0)", async () => {
    mock(["stores.masters.manage"]);
    renderWithRouter(<StoresSetup />);
    await screen.findByTestId("setup-item-HSK-BAG-0102");
    await waitFor(() => expect(calls.some((c) => c.path === "/stores/stock")).toBe(true));
    expect(screen.queryByTestId("setup-chip-noUsual")).toBeNull();
    expect(screen.getByTestId("setup-usual-HSK-BAG-0102")).toHaveTextContent("");
  });

  it("Merge into another item: the agent's pair is offered first, the preview is asked, and the merge goes for approval", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />);
    await user.click(await screen.findByTestId("setup-item-HSK-PHN-0131"));
    const d = await screen.findByTestId("setup-item-drawer");
    expect(await within(d).findByTestId("setup-item-dup")).toHaveTextContent("Looks like “Phenyl 1 L bottle”, already in the list.");
    await user.click(within(d).getByTestId("setup-merge-open"));
    expect(within(d).getByRole("combobox", { name: "Item that stays" })).toHaveValue("i2");
    await user.type(within(d).getByRole("textbox", { name: "Why" }), "Same bottle typed twice");
    await waitFor(() => expect(within(d).getByTestId("setup-merge-send")).toBeEnabled());
    expect(calls.find((c) => c.path === "/pharmacy/office/item-merges/preview")?.query).toBe("survivorItemId=i2&mergedItemId=i3");
    await user.click(within(d).getByTestId("setup-merge-send"));
    await waitFor(() => expect(posted("POST", "/pharmacy/office/item-merges")?.body).toEqual({ survivorItemId: "i2", mergedItemId: "i3", reason: "Same bottle typed twice", source: "agent" }));
  });

  it("+ New item: the name fills group, unit, kept-as and a suggested code; a near name shows the gold card with Open it; Save adds the item", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />);
    await screen.findByTestId("setup-item-HSK-BAG-0102");
    await user.click(screen.getByRole("button", { name: "+ New item" }));
    const d = await screen.findByTestId("setup-new-item");
    expect(within(d).getByTestId("setup-new-save")).toBeDisabled();
    await user.type(within(d).getByRole("textbox", { name: "Name" }), "Phenyl 5 L can");
    await waitFor(() => expect(within(d).getByRole("textbox", { name: /^Code/ })).toHaveValue("HSK-PHEN-0001"));
    expect(within(d).getByRole("combobox", { name: "Group" })).toHaveValue("c1");
    expect(within(d).getByRole("textbox", { name: "Unit" })).toHaveValue("can");
    expect(within(d).getByRole("button", { name: "Counted stock" })).toHaveAttribute("aria-pressed", "true");
    expect(within(d).getByTestId("setup-code-suggested")).toHaveTextContent("suggested");
    expect(within(d).getByText("Filled from what you typed. Check and save.")).toBeInTheDocument();
    expect(within(d).queryByTestId("setup-new-looks-like")).toBeNull();
    await user.type(within(d).getByRole("textbox", { name: "Other names" }), "phenyl can; floor cleaner");
    await user.click(within(d).getByTestId("setup-new-save"));
    await waitFor(() => expect(posted("POST", "/stores/items")?.body).toEqual({
      code: "HSK-PHEN-0001", name: "Phenyl 5 L can", class: "consumable", baseUom: "can", categoryId: "c1", trackMode: "shelf", searchAliases: ["phenyl can", "floor cleaner"],
    }));
  });

  it("+ New item: a name the matcher finds near an existing item shows the gold card, and Open it opens that item", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />);
    await screen.findByTestId("setup-item-HSK-BAG-0102");
    await user.click(screen.getByRole("button", { name: "+ New item" }));
    const d = await screen.findByTestId("setup-new-item");
    await user.type(within(d).getByRole("textbox", { name: "Name" }), "Phenyl 1 L botle");
    const card = await within(d).findByTestId("setup-new-looks-like");
    expect(card).toHaveTextContent("Looks like “Phenyl 1 L bottle”, already in the list. Same item in a different pack?");
    await user.click(within(card).getByRole("button", { name: "Open it" }));
    expect(await screen.findByTestId("setup-item-drawer")).toHaveTextContent("HSK-PHN-0130");
  });

  it("Item groups: the tree with Hindi names; + New group saves through the group act", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />, "/stores/setup?tab=categories");
    const rows = await screen.findByTestId("setup-group-rows");
    await waitFor(() => expect(within(rows).getAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual([
      "setup-group-ELE", "setup-group-FUR", "setup-group-GEN", "setup-group-HSK", "setup-group-HSK-BIO",
    ]));
    expect(within(rows).getByTestId("setup-group-HSK")).toHaveTextContent("सफ़ाई");
    await user.click(within(rows).getByTestId("setup-group-HSK"));
    expect(await screen.findByTestId("setup-group-drawer")).toHaveTextContent("Items in it3");
    await user.click(screen.getByTestId("setup-new-group-open"));
    const d = await screen.findByTestId("setup-new-group");
    await user.type(within(d).getByRole("textbox", { name: "Name" }), "Kitchen provisions");
    await user.type(within(d).getByRole("textbox", { name: "Code" }), "kit");
    await user.type(within(d).getByRole("textbox", { name: "Hindi name" }), "रसोई");
    await user.click(within(d).getByTestId("setup-group-save"));
    await waitFor(() => expect(posted("POST", "/stores/categories")?.body).toEqual({ code: "KIT", name: "Kitchen provisions", nameHi: "रसोई", parentId: null }));
  });

  it("Stores: each store's kind and keepers in words; + New store saves through the store act", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />, "/stores/setup?tab=stores");
    const night = await screen.findByTestId("setup-store-GEN-NIGHT");
    expect(night).toHaveTextContent("Night store");
    expect(night).toHaveTextContent("Nursing supervisor");
    expect(night).toHaveTextContent("Central store");
    await user.click(screen.getByTestId("setup-new-store-open"));
    const d = await screen.findByTestId("setup-new-store");
    await user.type(within(d).getByRole("textbox", { name: "Name" }), "OT sub-store");
    await user.type(within(d).getByRole("textbox", { name: "Code" }), "gen-ot");
    await user.click(within(d).getByTestId("setup-store-save"));
    await waitFor(() => expect(posted("POST", "/stores/stores")?.body).toEqual({ code: "GEN-OT", name: "OT sub-store", kind: "sub" }));
  });

  it("Department shelves: a shelf counted over its book is gold and its drawer opens the shelf check; + New shelf fills its code and name", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />, "/stores/setup?tab=shelves");
    const icu = await screen.findByTestId("setup-shelf-ICU-F2");
    await waitFor(() => expect(icu).toHaveClass("dup"));
    expect(screen.getByTestId("setup-chip-overBook")).toHaveTextContent("More than book1");
    await user.click(icu);
    const card = await screen.findByTestId("stores-over-book");
    expect(within(card).getByRole("link", { name: "Open shelf check" })).toHaveAttribute("href", "/stores/shelf/s2?check=1");
    await user.click(screen.getByTestId("setup-new-shelf-open"));
    const d = await screen.findByTestId("setup-new-shelf");
    await user.selectOptions(await within(d).findByRole("combobox", { name: "Department" }), "d3");
    await user.selectOptions(within(d).getByRole("combobox", { name: "Floor" }), "f4");
    expect(within(d).getByRole("textbox", { name: /^Code/ })).toHaveValue("ENT-F4");
    expect(within(d).getByRole("textbox", { name: "Name" })).toHaveValue("ENT shelf");
    await user.click(within(d).getByTestId("setup-shelf-save"));
    await waitFor(() => expect(posted("POST", "/stores/shelves")?.body).toEqual({ code: "ENT-F4", name: "ENT shelf", floorId: "f4", departmentId: "d3", suppliedBy: "g1" }));
  });

  it("Usual stock: one table per shelf, edited in place, saved together — one usual-stock act per changed line; a bad line holds the save", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />, "/stores/setup?tab=par");
    await screen.findByRole("option", { name: "Medicine ward 4B · 4th floor" });
    await user.selectOptions(screen.getByTestId("setup-usual-place"), "s1");
    const table = await screen.findByTestId("setup-usual-rows");
    await within(table).findByTestId("setup-usual-HSK-BAG-0102");
    expect(within(table).getAllByTestId(/^setup-usual-[A-Z]/).map((r) => r.getAttribute("data-testid"))).toEqual(["setup-usual-HSK-BAG-0102", "setup-usual-ELE-TUB-0020"]);
    const save = screen.getByTestId("setup-usual-save");
    expect(save).toBeDisabled();

    const maxBag = within(table).getByRole("textbox", { name: "Biomedical waste bag, yellow: Fill up to" });
    await user.clear(maxBag);
    await user.type(maxBag, "80");
    const tube = within(table).getByRole("textbox", { name: "LED tube light 20 W: Order when below" });
    await user.clear(tube);
    await user.type(tube, "9");
    expect(screen.getByTestId("setup-usual-bar")).toHaveTextContent("Whole numbers, with min ≤ order when below < fill up to");
    expect(save).toBeDisabled();
    await user.clear(tube);
    await user.type(tube, "3");
    // An item added to the table is a new line under the same Save.
    await user.selectOptions(screen.getByTestId("setup-usual-add"), "i2");
    const phenyl = await within(table).findByTestId("setup-usual-HSK-PHN-0130");
    await user.type(within(phenyl).getByRole("textbox", { name: "Phenyl 1 L bottle: Min" }), "2");
    await user.type(within(phenyl).getByRole("textbox", { name: "Phenyl 1 L bottle: Order when below" }), "4");
    await user.type(within(phenyl).getByRole("textbox", { name: "Phenyl 1 L bottle: Fill up to" }), "12");
    expect(screen.getByTestId("setup-usual-bar")).toHaveTextContent("3 changes not saved");
    await user.click(screen.getByRole("button", { name: "Save 3 changes" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.path === "/stores/par").map((c) => c.body)).toEqual([
      { shelfId: "s1", itemId: "i1", minBase: 10, reorderBase: 20, maxBase: 80 },
      { shelfId: "s1", itemId: "i6", minBase: 1, reorderBase: 3, maxBase: 6 },
      { shelfId: "s1", itemId: "i2", minBase: 2, reorderBase: 4, maxBase: 12 },
    ]));
    expect(await screen.findByTestId("setup-said")).toHaveTextContent("Usual stock saved for 3 items");
  });

  it("Usual stock: the central store's table reads the stock read at that store; Suggestions is the planner's view inside Setup", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />, "/stores/setup?tab=par");
    const table = await screen.findByTestId("setup-usual-rows");
    await within(table).findByTestId("setup-usual-HSK-BAG-0102");
    expect(calls.some((c) => c.path === "/stores/stock" && c.query === "store=g1")).toBe(true);
    await user.click(screen.getByTestId("setup-usual-suggestions"));
    expect(await screen.findByTestId("setup-suggestions")).toHaveTextContent("No suggestions");
  });

  it("New item asks: who asked and from where; Create item makes the item and answers the ask; Point to existing answers with that item", async () => {
    mock(MANAGER);
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />, "/stores/setup?tab=requests");
    const row = await screen.findByTestId("setup-ask-r1");
    expect(row).toHaveTextContent("Sister Anita · Medicine ward 4B");
    await user.click(row);
    const d = await screen.findByTestId("setup-ask-drawer");
    await user.click(within(d).getByTestId("setup-ask-point"));
    await waitFor(() => expect(posted("POST", "/stores/requests/r1/resolve")?.body).toEqual({ outcome: "use_existing", itemId: "i1" }));

    calls = [];
    await user.click(await screen.findByTestId("setup-ask-r1"));
    await user.click(within(await screen.findByTestId("setup-ask-drawer")).getByTestId("setup-ask-create"));
    const n = await screen.findByTestId("setup-new-item");
    expect(within(n).getByRole("textbox", { name: "Name" })).toHaveValue("Toilet brush long handle");
    await waitFor(() => expect(within(n).getByRole("textbox", { name: /^Code/ })).toHaveValue("HSK-PHEN-0001"));
    await user.click(within(n).getByTestId("setup-new-save"));
    await waitFor(() => expect(posted("POST", "/stores/requests/r1/resolve")?.body).toEqual({ outcome: "created", itemId: "i99" }));
    expect(posted("POST", "/stores/items")?.body).toMatchObject({ name: "Toilet brush long handle" });
  });

  it("without the masters grant Setup says No permission, still in the frame with a search box and the dock", async () => {
    mock(["materials.stock.issue"]);
    renderWithRouter(<StoresSetup />);
    expect(await screen.findByTestId("stores-desk-denied")).toHaveTextContent("No permission");
    expect(screen.getByTestId("stores-dock")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/stores/items")).toBe(false);
  });

  it("empty lists say what fills them", async () => {
    mock(MANAGER, { "GET /stores/items": { items: [] }, "GET /stores/requests": { requests: [] } });
    const user = userEvent.setup();
    renderWithRouter(<StoresSetup />);
    const empty = await screen.findByTestId("empty-state");
    expect(empty).toHaveTextContent("No Stores items yet.");
    expect(within(empty).getByRole("link", { name: "Add items in bulk" })).toHaveAttribute("href", "/stores/bulk");
    await user.click(screen.getByRole("tab", { name: /^New item asks/ }));
    expect(await screen.findByTestId("empty-state")).toHaveTextContent("No new item asks.");
  });
});
