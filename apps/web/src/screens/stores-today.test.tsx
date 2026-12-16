import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import i18next from "../lib/i18n";
import { renderWithRouter } from "../test-utils";
import { StoresHome } from "./stores-today";
import type { WireStoresToday, WireTodayTicket } from "@hmis/contracts";

/**
 * #1154 (spec item 3, slice R2) — Today, the board's Main artboard: one work list, chips with live counts as the filter
 * (gold only for the store's own jobs and only above 0), compact rows (job · what · waiting · state) that open their
 * record, the setup checklist until done, and tiles only where a figure has a source.
 */
const ticket = (no: string, department: string, lines: WireTodayTicket["lines"], extra: Partial<WireTodayTicket> = {}): WireTodayTicket => ({
  indentNo: no, department, priority: "routine", lines, holder: null, clock: null, under: "approved", ...extra,
});
const piece = (name: string, qty: number): WireTodayTicket["lines"][number] => ({ name, qty, uom: "piece" });

const TODAY: WireStoresToday = {
  at: "2026-12-07T05:12:00.000Z",
  store: { id: "g1", code: "GEN-MAIN", name: "Central store" },
  jobs: [
    { kind: "stuck", id: "stuck:t19", refId: "t19", minutes: 52,
      ticket: ticket("MIN2612070019", "Ward 4B", [piece("gloves", 100), piece("waste bags", 50), piece("masks", 20)], { priority: "emergency", clock: "pick" }) },
    { kind: "to_pick", id: "to_pick:t21", refId: "t21", minutes: 18, ticket: ticket("MIN2612070021", "ICU", [piece("hand sanitiser 500 ml", 12)]) },
    { kind: "to_pick", id: "to_pick:t22", refId: "t22", minutes: 11, ticket: ticket("MIN2612070022", "Housekeeping floor 3", [piece("wet mop refill", 20)]) },
    { kind: "to_approve", id: "to_approve:t23", refId: "t23", minutes: 9, ticket: ticket("MIN2612070023", "OT", [piece("LED tube light 20 W", 6)], { under: "requested" }) },
    { kind: "on_the_way", id: "on_the_way:t17", refId: "t17", minutes: 14,
      ticket: ticket("MIN2612070017", "Ward 2A", [piece("case sheet pads", 10)], { under: "in_transit", holder: { id: "p1", name: "Ramesh" } }) },
    { kind: "running_low", id: "running_low:g1:i1", refId: "i1",
      item: { code: "HSK-BAG-0102", name: "Biomedical waste bag, yellow", uom: "piece", onHand: 40, minBase: 100, reorderBase: 150, maxBase: 400, lastsDays: 2, out: false } },
    { kind: "arriving", id: "arriving:po42", refId: "po42", po: { poNo: "PO2612000042", vendor: "Sharma Traders", lines: 3, expected: "2026-12-01", daysLate: 6 } },
    { kind: "count_due", id: "count_due:c1", refId: "c1", minutes: 1500, count: { place: "Central store", status: "counting" } },
  ],
  kinds: ["stuck", "to_pick", "to_approve", "on_the_way", "running_low", "arriving", "count_due"],
  tiles: { requestsToday: 31, runningLow: 1, givenAndReceivedPct: 100 },
  setup: { categories: 9, centralStore: true, items: 412, shelves: { done: 9, of: 31 }, staff: { storekeepers: 0, shelfKeepers: 0 } },
};

const HEAD = ["stores.masters.manage", "stores.tower.read", "materials.stock.read"];
const KEEPER = ["materials.stock.read", "materials.stock.issue", "stores.tower.read"];

function mock(hospital: string[], today: WireStoresToday = TODAY): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital, scoped: { department: {}, floor: {} } } });
    if (path === "/stores/today") return json(today);
    return new Response("{}", { status: 404 });
  }));
}

const rowsBox = (): HTMLElement => screen.getByTestId("today-rows");
const rowTexts = (): string[] => within(rowsBox()).queryAllByTestId(/^today-row-/).map((r) => r.getAttribute("data-testid")!.replace("today-row-", ""));

beforeEach(() => { setToken("t"); window.innerWidth = 1366; });
afterEach(async () => { vi.unstubAllGlobals(); await act(async () => { await i18next.changeLanguage("en"); }); });

describe("Today (spec #1154 item 3)", () => {
  it("the materials head: every job on one list, stuck first; chips count and filter, gold only for the store's own jobs above 0", async () => {
    mock(HEAD);
    const user = userEvent.setup();
    renderWithRouter(<StoresHome />);
    expect(await screen.findByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
    expect(await screen.findByTestId("today-sub")).toHaveTextContent("Central store · 8 jobs waiting · 1 on the way to wards");

    const chip = (k: string): HTMLElement => screen.getByTestId(`today-chip-${k}`);
    expect(chip("all")).toHaveAttribute("aria-pressed", "true");
    expect(chip("all")).toHaveTextContent("All work8");
    expect(chip("to_pick")).toHaveTextContent("To pick2");
    expect(chip("to_pick")).toHaveClass("warn");
    expect(chip("stuck")).toHaveClass("warn");
    expect(chip("running_low")).toHaveClass("warn");
    expect(chip("to_approve")).not.toHaveClass("warn");
    expect(chip("count_due")).not.toHaveClass("warn");
    expect(screen.queryByTestId("today-chip-on_hold")).toBeNull();

    expect(rowTexts()).toEqual(["stuck:t19", "to_pick:t21", "to_pick:t22", "to_approve:t23", "on_the_way:t17", "running_low:g1:i1", "arriving:po42", "count_due:c1"]);
    expect(screen.getByTestId("today-shown")).toHaveTextContent("8 of 8 shown · tap a row to open it");

    // Filter by a chip, then by the search box (counts follow the search).
    await user.click(chip("to_approve"));
    expect(rowTexts()).toEqual(["to_approve:t23"]);
    await user.click(chip("all"));
    await user.type(screen.getByTestId("today-search"), "ICU");
    expect(rowTexts()).toEqual(["to_pick:t21"]);
    expect(chip("to_pick")).toHaveTextContent("To pick1");
    expect(chip("stuck")).toHaveTextContent("Stuck0");
    expect(chip("stuck")).not.toHaveClass("warn");
    await user.clear(screen.getByTestId("today-search"));
    await user.type(screen.getByTestId("today-search"), "0019");
    expect(rowTexts()).toEqual(["stuck:t19"]);
  });

  it("compact rows: job · what · waiting · state, and each row opens its record", async () => {
    mock(HEAD);
    renderWithRouter(<StoresHome />);
    const stuck = await screen.findByTestId("today-row-stuck:t19");
    expect(stuck).toHaveTextContent("Stuck");
    expect(stuck).toHaveTextContent("Ward 4B · gloves, waste bags (3 items)");
    expect(stuck).toHaveTextContent("Request 0019 · emergency");
    expect(stuck).toHaveTextContent("52 min");
    expect(stuck).toHaveTextContent("Not picked");
    expect(stuck).toHaveClass("hot");
    // A request opens its drawer on Requests (R3) for the tower's readers.
    expect(stuck).toHaveAttribute("href", "/stores/requests?r=t19");

    const pick = screen.getByTestId("today-row-to_pick:t21");
    expect(pick).toHaveTextContent("ICU · hand sanitiser 500 ml × 12");
    expect(pick).toHaveTextContent("Approved");
    expect(pick).toHaveAttribute("href", "/stores/requests?r=t21");
    expect(screen.getByTestId("today-row-to_approve:t23")).toHaveAttribute("href", "/stores/requests?r=t23");

    expect(screen.getByTestId("today-row-to_approve:t23")).toHaveTextContent("Request 0023 · waiting for HOD");
    expect(screen.getByTestId("today-row-to_approve:t23")).toHaveTextContent("With HOD");
    const moving = screen.getByTestId("today-row-on_the_way:t17");
    expect(moving).toHaveTextContent("Request 0017 · Ramesh has it");
    expect(moving).toHaveTextContent("In transit");

    const low = screen.getByTestId("today-row-running_low:g1:i1");
    expect(low).toHaveTextContent("Biomedical waste bag, yellow");
    expect(low).toHaveTextContent("40 left · usual 150–400");
    expect(low).toHaveTextContent("lasts 2 days");
    expect(low).toHaveTextContent("Order now");
    expect(low).toHaveAttribute("href", "/stores/stock?item=i1");

    const po = screen.getByTestId("today-row-arriving:po42");
    expect(po).toHaveTextContent("PO2612000042 · 3 lines · Sharma Traders");
    expect(po).toHaveTextContent("6 days late");
    expect(po).toHaveTextContent("Late");
    // #1154 R5: an arriving order opens Receive goods with that order filled in.
    expect(po).toHaveAttribute("href", "/stores/receive-goods?po=po42");

    const count = screen.getByTestId("today-row-count_due:c1");
    expect(count).toHaveTextContent("Central store · count");
    expect(count).toHaveTextContent("1 day");
    // #1154 R5: a count due opens Counts.
    expect(count).toHaveAttribute("href", "/stores/counts");
    // No full request number on Today (D6): only "Request 0019".
    expect(rowsBox()).not.toHaveTextContent("MIN2612070019");
  });

  it("the setup checklist (until done) links each open step to its Setup place; the tiles show only figures with a source", async () => {
    mock(HEAD);
    renderWithRouter(<StoresHome />);
    const setup = await screen.findByTestId("today-setup");
    expect(setup).toHaveTextContent("Set up the store");
    expect(setup).toHaveTextContent("3 of 5 done");
    expect(within(setup).getByTestId("setup-items")).toHaveTextContent("Items (412 loaded)");
    expect(within(setup).getByTestId("setup-items").tagName).toBe("DIV");
    const shelves = within(setup).getByTestId("setup-shelves");
    expect(shelves).toHaveTextContent("Department shelves (9 of 31)Continue ›");
    expect(shelves).toHaveAttribute("href", "/stores/setup?tab=shelves");
    // Giving roles is the Users screen's; without that grant the step names the job and links nowhere.
    expect(within(setup).getByTestId("setup-staff")).toHaveTextContent("Give staff their Stores roles");
    expect(within(setup).getByTestId("setup-staff").tagName).toBe("DIV");

    const tiles = screen.getByTestId("today-tiles");
    expect(tiles).toHaveTextContent("Requests today31");
    expect(tiles).toHaveTextContent("Running low1 item");
    expect(tiles).toHaveTextContent("Given and received100%");
    expect(tiles).not.toHaveTextContent(/same shift/i);
    // Neither "+ Receive goods" nor "Count the store" without those screens' grants.
    expect(screen.queryByRole("button", { name: /Receive goods|Count the store/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Receive goods|Count the store/ })).toBeNull();
  });

  it("\"+ Receive goods\" and \"Count the store\" open the Stores screens, each for whoever its menu row is for", async () => {
    mock([...HEAD, "materials.grn.capture", "materials.counts.manage"]);
    const { unmount } = renderWithRouter(<StoresHome />);
    expect(await screen.findByRole("link", { name: "+ Receive goods" })).toHaveAttribute("href", "/stores/receive-goods");
    expect(screen.getByRole("link", { name: "Count the store" })).toHaveAttribute("href", "/stores/counts");
    expect(screen.getByRole("link", { name: "+ Receive goods" })).toHaveClass("pri");
    unmount();

    // The storekeeper: the capture grant and the issuer's grant (the Counts row's `anyOf`).
    mock([...KEEPER, "materials.grn.capture"]);
    const keeper = renderWithRouter(<StoresHome />);
    expect(await screen.findByRole("link", { name: "+ Receive goods" })).toHaveAttribute("href", "/stores/receive-goods");
    expect(screen.getByRole("link", { name: "Count the store" })).toHaveAttribute("href", "/stores/counts");
    keeper.unmount();

    // The second person who checks a delivery (`stores.grn.qc`) but counts nothing.
    mock([...HEAD, "stores.grn.qc"]);
    renderWithRouter(<StoresHome />);
    expect(await screen.findByRole("link", { name: "+ Receive goods" })).toHaveAttribute("href", "/stores/receive-goods");
    expect(screen.queryByRole("link", { name: "Count the store" })).toBeNull();
  });

  it("without the Requests board's read, a request keeps the pick list and the timeline", async () => {
    mock(["stores.masters.manage", "materials.stock.read"]);
    renderWithRouter(<StoresHome />);
    expect(await screen.findByTestId("today-row-stuck:t19")).toHaveAttribute("href", "/stores/tickets/t19");
    expect(screen.getByTestId("today-row-to_pick:t21")).toHaveAttribute("href", "/stores/pick?ticket=t21");
  });

  it("the storekeeper's Today opens on To pick, with no setup card; a tile with no figure is left out", async () => {
    mock(KEEPER, { ...TODAY, setup: null, tiles: { requestsToday: 4, runningLow: 1, givenAndReceivedPct: null } });
    renderWithRouter(<StoresHome />);
    await waitFor(() => expect(rowTexts()).toEqual(["to_pick:t21", "to_pick:t22"]));
    expect(screen.getByTestId("today-chip-to_pick")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("today-setup")).toBeNull();
    expect(screen.getByTestId("today-tiles")).not.toHaveTextContent("Given and received");
  });

  it("a person without Today (a ward's in-charge) keeps their own Stores links at /stores", async () => {
    mock([]);
    renderWithRouter(<StoresHome />);
    expect(await screen.findByTestId("stores-dock")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "Today" })).toBeNull();
  });

  it("in Hindi on a phone: the same list in the reader's language", async () => {
    await act(async () => { await i18next.changeLanguage("hi"); });
    window.innerWidth = 390;
    mock(KEEPER);
    renderWithRouter(<StoresHome />);
    expect(await screen.findByRole("heading", { level: 1, name: "आज" })).toBeInTheDocument();
    expect(await screen.findByTestId("today-chip-to_pick")).toHaveTextContent("उठाना है2");
    expect(screen.getByTestId("today-row-to_pick:t21")).toHaveTextContent("अनुरोध 0021");
  });
});
