import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { setToken } from "../../lib/api";
import { AuthProvider } from "../../lib/auth";
import { router } from "../../router";
import type { WireStoresStock, WireStoresToday, WireTodayTicket } from "@hmis/contracts";

/**
 * ACCEPTANCE — issue #1154, spec docs/specs/1154-stores-redesign.md (owner APPROVED 2026-12-10), slice R2: D2.
 *
 * "A storekeeper with only Stores grants lands on Today and reaches To pick in one tap from any Stores screen."
 * The storekeeper is the seeded role's grants exactly (`scripts/seed-roles.ts` `storekeeper`: the materials operator's
 * grants, the store fridge's reading, gate passes and the tower read) — nothing else. Signing in opens `/`; they land on
 * Today, which opens on To pick. From Today, Stock, Gate passes and the pick list itself, "To pick" is a link in the
 * top bar's Stores group, never folded behind a group button: one tap. The server half (D3, central-store stock):
 * apps/core/src/modules/stores/acceptance/stores-redesign-r2-1154.test.ts.
 */
const KEEPER = [
  "materials.items.read", "materials.vendors.read", "materials.stock.read", "materials.grn.capture", "materials.stock.issue", "materials.stock.receive",
  "materials.counts.perform", "pharmacy.coldchain.record", "stores.gatepass.raise", "stores.tower.read",
];

const ticket = (no: string, department: string, name: string, qty: number, extra: Partial<WireTodayTicket> = {}): WireTodayTicket => ({
  indentNo: no, department, priority: "routine", lines: [{ name, qty, uom: "piece" }], holder: null, clock: null, under: "approved", ...extra,
});
const TODAY: WireStoresToday = {
  at: "2026-12-07T05:12:00.000Z",
  store: { id: "g1", code: "GEN-MAIN", name: "Central store" },
  jobs: [
    { kind: "stuck", id: "stuck:t19", refId: "t19", minutes: 52, ticket: ticket("MIN2612070019", "Medicine ward 4B", "Gloves", 100, { priority: "emergency", clock: "pick" }) },
    { kind: "to_pick", id: "to_pick:t21", refId: "t21", minutes: 18, ticket: ticket("MIN2612070021", "ICU", "Hand sanitiser 500 ml", 12) },
    { kind: "to_pick", id: "to_pick:t22", refId: "t22", minutes: 11, ticket: ticket("MIN2612070022", "Housekeeping floor 3", "Wet mop refill", 20) },
    { kind: "to_approve", id: "to_approve:t23", refId: "t23", minutes: 9, ticket: ticket("MIN2612070023", "Operation theatre", "LED tube light 20 W", 6, { under: "requested" }) },
    { kind: "on_the_way", id: "on_the_way:t17", refId: "t17", minutes: 14, ticket: ticket("MIN2612070017", "Ward 2A", "Case sheet pad", 10, { under: "in_transit", holder: { id: "p1", name: "Ramesh" } }) },
  ],
  kinds: ["stuck", "to_pick", "to_approve", "on_the_way", "running_low", "arriving", "count_due"],
  tiles: { requestsToday: 31, runningLow: 0, givenAndReceivedPct: 100 },
  setup: null,
};
const STOCK: WireStoresStock = {
  at: "2026-12-07T05:12:00.000Z", store: { id: "g1", code: "GEN-MAIN", name: "Central store" }, stores: [{ id: "g1", code: "GEN-MAIN", name: "Central store", kind: "central" }],
  groups: [], items: [], may: { setUsual: false, editItem: false, askToBuy: false, give: true },
};

function mock(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "keeper-1" }, permissions: { hospital: KEEPER, scoped: { department: {}, floor: {} } } });
    if (path === "/me/desk") return json({ cards: [] });
    if (path === "/ops/mode") return json({ mode: "commissioning" });
    if (path === "/alerts") return json({ items: [] });
    if (path === "/stores/today") return json(TODAY);
    if (path === "/stores/stock") return json(STOCK);
    if (path === "/stores/gate-passes") return json({ passes: [] });
    if (path.startsWith("/stores/tickets/") || path === "/stores/returns/to-receive") return json({ tickets: [], returns: [] });
    if (path === "/stores/custody/late-scans") return json({ scans: [] });
    return new Response("{}", { status: 404 });
  }));
}

function signIn(): void {
  window.scrollTo = (): void => {};
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
  try { sessionStorage.clear(); } catch { /* none */ }
  setToken("t-keeper");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider><RouterProvider router={router} history={createMemoryHistory({ initialEntries: ["/"] })} /></AuthProvider>
    </QueryClientProvider>,
  );
}

/** The top bar's Stores group, and that it is NOT folded behind a group button (a folded group is two taps). */
async function storesGroup(): Promise<HTMLElement> {
  await waitFor(() => expect(document.getElementById("shell-nav-stores")).not.toBeNull());
  expect(document.querySelector('button[aria-controls="shell-nav-stores"]')).toBeNull();
  return document.getElementById("shell-nav-stores")!;
}

beforeEach(() => { window.innerWidth = 1366; mock(); });
afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

describe("the storekeeper's day starts on Today (spec #1154)", () => {
  it("spec #1154 D2: a storekeeper with only Stores grants lands on Today, which opens on To pick, and reaches To pick in one tap from any Stores screen", async () => {
    const user = userEvent.setup();
    signIn();

    // Signing in opens `/`: the storekeeper lands on Today.
    expect(await screen.findByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/stores");

    // Today opens on To pick: the chip is the chosen one, and the list is the two requests to pick.
    const chip = await screen.findByRole("button", { name: /^To pick\s*2$/ });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    const list = screen.getByTestId("today-rows");
    expect(within(list).getByText("Request 0021")).toBeInTheDocument();
    expect(within(list).getByText("Request 0022")).toBeInTheDocument();
    expect(within(list).queryByText("Request 0023")).toBeNull();

    // The menu: Today first, To pick next — a link in the bar itself.
    const links = (): string[] => within(document.getElementById("shell-nav-stores")!).getAllByRole("link").map((a) => `${a.textContent ?? ""} → ${a.getAttribute("href") ?? ""}`);
    await storesGroup();
    expect(links().slice(0, 2)).toEqual(["Today → /stores", "To pick → /stores/pick"]);

    // From every other Stores screen the storekeeper has, To pick is still one link in the bar, one tap away.
    for (const to of ["/stores/stock", "/stores/passes", "/stores/pick"] as const) {
      await act(async () => { await router.navigate({ to }); });
      await waitFor(() => expect(router.state.location.pathname).toBe(to));
      expect(within(await storesGroup()).getByRole("link", { name: "To pick" })).toHaveAttribute("href", "/stores/pick");
    }

    // One tap, from Stock: the pick list.
    await act(async () => { await router.navigate({ to: "/stores/stock" }); });
    await user.click(within(await storesGroup()).getByRole("link", { name: "To pick" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/stores/pick"));
  });
});
