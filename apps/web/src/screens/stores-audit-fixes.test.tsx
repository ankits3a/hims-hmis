import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { AuthProvider } from "../lib/auth";
import { setToken } from "../lib/api";
import { router } from "../router";
import { renderWithRouter } from "../test-utils";
import { StoresTicketTimeline } from "./stores-tickets";
import { StoresShelf } from "./stores-shelf";
import { StoresServices } from "./stores-services";
import { StoresAssets, StoresVerificationRound } from "./stores-assets";
import { StoresTower } from "./stores-tower";
import type { StoresTowerLane, WireTowerCard, WireTowerView } from "@hmis/contracts";

/**
 * STORES quick UX fixes from the 2026-12-07 audit (Refs #1154). Each test names its fix (F1–F7) and failed against
 * the code before the fix: the home desk told department-scoped Stores users they held no permission; the
 * storekeeper had no Stores menu row; a verification round without its id loaded forever; load errors said "Could
 * not save" / "Not your department" whatever the status; Exports showed to a user who cannot export; the shelf's
 * Low / Out carried no tone and a "used on receipt" item read "0 OK"; the tower clipped its card titles at 1366.
 */
type Call = { method: string; path: string; query: string };
type Perms = { hospital: string[]; scoped: { department: Record<string, string[]>; floor: Record<string, string[]> } };
const perms = (hospital: string[], department: Record<string, string[]> = {}): Perms => ({ hospital, scoped: { department, floor: {} } });
const INCHARGE = perms([], { d1: ["stores.shelf.read", "stores.shelf.work"] });
/** `storekeeper` in `apps/core/scripts/seed-roles.ts`. */
const STOREKEEPER = perms([
  "materials.items.read", "materials.vendors.read", "materials.stock.read", "materials.grn.capture", "materials.stock.issue",
  "materials.stock.receive", "materials.counts.perform", "pharmacy.coldchain.record", "stores.gatepass.raise", "stores.tower.read",
]);

type Route = { status?: number; body: unknown };
function mock(routes: Record<string, Route>, p: Perms = perms([])): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const [path, query = ""] = raw.replace(/^.*\/api/, "").split("?") as [string, string?];
    const method = init?.method ?? "GET";
    calls.push({ method, path, query });
    const json = (b: unknown, status = 200): Response => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: p });
    const hit = routes[`${method} ${path}`];
    if (hit === undefined) return json(path.startsWith("/stores") ? { message: "nf" } : [], path.startsWith("/stores") ? 404 : 200);
    return json(hit.body, hit.status ?? 200);
  }));
  return calls;
}

function renderApp(path: string): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider><RouterProvider router={router} history={createMemoryHistory({ initialEntries: [path] })} /></AuthProvider>
    </QueryClientProvider>,
  );
}

const CSS_PATH = join(__dirname, "stores.css");
const css = (): string => (existsSync(CSS_PATH) ? readFileSync(CSS_PATH, "utf8") : "");
const refusal = (status: number, code: string): Route => ({ status, body: { statusCode: status, code, message: code } });

beforeEach(() => { setToken("t"); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("F1 — the home desk counts department-scoped Stores grants", () => {
  const NO_PERMISSION = /holds no permission/i;

  it("a ward in-charge (shelf grants at one department) is sent to Stores, never told the account holds no permission", async () => {
    mock({ "GET /me/desk": { body: { date: "2026-12-07", cards: [] } } }, INCHARGE);
    renderApp("/");
    expect(await screen.findByText("Your Stores work is on the Stores page.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Stores" })).toHaveAttribute("href", "/stores");
    expect(screen.queryByText(NO_PERMISSION)).toBeNull();
  });

  it("a guard (the gate scan grant only) is sent to Stores too", async () => {
    mock({ "GET /me/desk": { body: { date: "2026-12-07", cards: [] } } }, perms(["stores.gatepass.scan"]));
    renderApp("/");
    expect(await screen.findByRole("link", { name: "Open Stores" })).toHaveAttribute("href", "/stores");
    expect(screen.queryByText(NO_PERMISSION)).toBeNull();
  });

  it("a department-scoped grant outside Stores reads 'Nothing is on your desk yet.', not 'no permission'", async () => {
    mock({ "GET /me/desk": { body: { date: "2026-12-07", cards: [] } } }, perms([], { d1: ["roster.read"] }));
    renderApp("/");
    expect(await screen.findByText("Nothing is on your desk yet.")).toBeInTheDocument();
    expect(screen.queryByText(NO_PERMISSION)).toBeNull();
    expect(screen.queryByRole("link", { name: "Open Stores" })).toBeNull();
  });
});

describe("F2 — the storekeeper's menu has a Stores entry", () => {
  // #1154 R2: the keeper's `/stores` row is Today, which carries the control tower's lanes, so the tower row is gone for them.
  it("materials.stock.issue (the To pick grant) shows the one Stores row; the keeper keeps Gate passes, and Today carries the tower", async () => {
    mock({ "GET /stores/my-shelves": { body: { shelves: [] } } }, STOREKEEPER);
    renderApp("/merge");
    await waitFor(() => expect(screen.getAllByRole("link").filter((l) => l.getAttribute("href") === "/stores")).toHaveLength(1));
    const hrefs = screen.getAllByRole("link").map((l) => l.getAttribute("href"));
    expect(hrefs).toContain("/stores/passes");
    expect(hrefs).toContain("/stores/stock");
    expect(hrefs).not.toContain("/stores/tower");
  });
});

describe("F3 — a verification round opened without its id", () => {
  it("lists the open rounds — none open says so, with the way to Assets — instead of loading forever (#1154 R9)", async () => {
    mock({ "GET /stores/my-shelves": { body: { shelves: [] } }, "GET /stores/assets/verification": { body: { rounds: [], departments: [] } } }, perms(["stores.assets.read"]));
    renderWithRouter(<StoresVerificationRound />, "/stores/assets/round");
    expect(await screen.findByText("No round open")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Assets" })).toHaveAttribute("href", "/stores/assets");
    expect(screen.getByTestId("stores-round").querySelector("[aria-busy='true']")).toBeNull();
  });
});

describe("F4 — load errors say what happened, by status", () => {
  it("an unknown shelf (404) reads 'Shelf not found', never 'Could not save'", async () => {
    mock({ "GET /stores/shelves/s9": refusal(404, "unknown_store") }, INCHARGE);
    renderWithRouter(<StoresShelf shelfId="s9" />);
    const box = await screen.findByTestId("shelf-refused");
    expect(box).toHaveTextContent("Shelf not found");
    expect(box).not.toHaveTextContent("Could not save");
    expect(within(box).getByRole("button", { name: "Back" })).toBeInTheDocument();
  });

  it("a shelf of another department (403) reads 'You cannot open this shelf' and still names who to ask", async () => {
    mock({
      "GET /stores/shelves/s1": refusal(403, "not_permitted"),
      "GET /stores/who-to-ask": { body: { department: { id: "d1", name: "Housekeeping" }, ask: [{ id: "h", name: "HOD Housekeeping" }] } },
    }, INCHARGE);
    renderWithRouter(<StoresShelf shelfId="s1" />);
    const box = await screen.findByTestId("shelf-refused");
    expect(box).toHaveTextContent("You cannot open this shelf");
    await waitFor(() => expect(box).toHaveTextContent("Ask HOD Housekeeping"));
  });

  it("an unknown ticket (404) reads 'Ticket not found'; 'Not your department' stays for a real 403", async () => {
    mock({ "GET /stores/tickets/zz": refusal(404, "unknown_ticket") }, INCHARGE);
    const a = renderWithRouter(<StoresTicketTimeline indentId="zz" />);
    const box = await screen.findByTestId("timeline-refused");
    expect(box).toHaveTextContent("Ticket not found");
    expect(box).not.toHaveTextContent("Not your department");
    a.unmount();

    vi.unstubAllGlobals();
    mock({ "GET /stores/tickets/t1": refusal(403, "not_permitted") }, INCHARGE);
    renderWithRouter(<StoresTicketTimeline indentId="t1" />);
    expect(await screen.findByTestId("timeline-refused")).toHaveTextContent("Not your department");
  });

  it("Services for a person in no confirming department says which is missing", async () => {
    mock({ "GET /stores/pay/services/departments": { body: [] } }, perms(["stores.assets.read"]));
    renderWithRouter(<StoresServices />);
    expect(await screen.findByText("You are not in a department that confirms services")).toBeInTheDocument();
    expect(screen.queryByText("Not your department")).toBeNull();
  });
});

describe("F5 — Assets › Exports only for the export grant", () => {
  it("a reader without stores.assets.export is not offered the Exports tab, and no export is asked for", async () => {
    const calls = mock({}, perms(["stores.assets.read"]));
    renderWithRouter(<StoresAssets />);
    const tabs = await screen.findByRole("tablist");
    await waitFor(() => expect(within(tabs).queryByRole("tab", { name: "Exports" })).toBeNull());
    expect(within(tabs).getByRole("tab", { name: "Register" })).toBeInTheDocument();
    expect(calls.some((c) => c.path.startsWith("/stores/assets/exports"))).toBe(false);
  });

  it("the export grant keeps the tab", async () => {
    const calls = mock({}, perms(["stores.assets.read", "stores.assets.export"]));
    renderWithRouter(<StoresAssets />);
    await waitFor(() => expect(calls.some((c) => c.path === "/auth/me")).toBe(true));
    const tabs = await screen.findByRole("tablist");
    await new Promise((r) => setTimeout(r, 50));
    expect(within(tabs).getByRole("tab", { name: "Exports" })).toBeInTheDocument();
  });
});

describe("F6 — the shelf's status words carry the house tones; a used-straight-away item is not '0 OK'", () => {
  const item = (itemId: string, name: string, trackMode: "shelf" | "expensed" | "durable", onHand: number, status: "ok" | "low" | "out") => ({
    itemId, code: `C-${itemId}`, name, baseUom: "piece", trackMode, onHand, status, par: null, lastCheckAt: null, usePerDay30: 0, usePerOpdVisit: null, usePerBedDay: null,
  });
  const VIEW = {
    shelf: { id: "s1", code: "4B-SH1", name: "Ward 4B shelf", kind: "shelf", parentId: "f4", departmentId: "d1", suppliedBy: "g1", custodianRoles: [], departmentCode: "MED", departmentName: "Medicine ward 4B", floorName: "Fourth floor" },
    items: [
      item("i1", "Examination gloves", "shelf", 12, "ok"),
      item("i2", "Indoor case sheet pad", "shelf", 2, "low"),
      item("i3", "Biomedical waste bag", "shelf", 0, "out"),
      item("i4", "Hand sanitiser 500 ml", "expensed", 0, "out"),
    ],
    arriving: [],
    may: { work: true },
  };

  it("Low wears the gold attention tone and Out the red one, words kept; stores.css draws both from the house tokens", async () => {
    mock({ "GET /stores/shelves/s1": { body: VIEW } }, INCHARGE);
    renderWithRouter(<StoresShelf shelfId="s1" />);
    const low = within(await screen.findByTestId("shelf-row-i2")).getByText("Low");
    const out = within(screen.getByTestId("shelf-row-i3")).getByText("Out");
    const ok = within(screen.getByTestId("shelf-row-i1")).getByText("OK");
    expect(low).toHaveClass("stores-status", "low");
    expect(out).toHaveClass("stores-status", "out");
    expect(ok).not.toHaveClass("low");
    expect(ok).not.toHaveClass("out");
    expect(css()).toMatch(/\.stores-status\.low\s*\{[^}]*var\(--gold/);
    expect(css()).toMatch(/\.stores-status\.out\s*\{[^}]*var\(--red/);
  });

  it("an item used straight away shows a dash and 'Used straight away', never a count with OK or Out, and no dead Used button", async () => {
    mock({ "GET /stores/shelves/s1": { body: VIEW } }, INCHARGE);
    renderWithRouter(<StoresShelf shelfId="s1" />);
    const row = await screen.findByTestId("shelf-row-i4");
    expect(within(row).getByText("Used straight away")).toBeInTheDocument();
    expect(within(row).getByText("—")).toBeInTheDocument();
    expect(within(row).queryByText("0")).toBeNull();
    expect(within(row).queryByText("OK")).toBeNull();
    expect(within(row).queryByText("Out")).toBeNull();
    expect(within(row).queryByRole("button", { name: "Used" })).toBeNull();
  });
});

describe("F7 — the tower's card titles wrap instead of clipping at 1366", () => {
  const card = (id: string, lane: StoresTowerLane, priority: WireTowerCard["priority"]): WireTowerCard => ({
    id, indentNo: `MIN26120600${id}`, lane, priority, department: { id: "d3", code: "OT", name: "Operation theatre" },
    floor: { id: "f2", code: "2", name: "Second floor" }, holder: null, minutes: 25, clock: lane === "stuck" ? { kind: "pick", minutes: 25 } : null,
  });
  const VIEW: WireTowerView = {
    at: "2026-12-07T06:30:00.000Z",
    lanes: { requested: [], approved: [], picking: [], in_transit: [], delivered: [], stuck: [card("19", "stuck", "emergency")] },
    redCards: [{ id: "r1", kind: "out", what: "Ward 4B shelf", where: "Medicine ward 4B", since: "2026-12-07T01:30:00.000Z", minutes: 300, clock: null, indentId: null, shelfId: "s1", passId: null }],
    floors: [],
    numbers: { ticketsToday: 14, medianApprovalMin: 38, medianDeliverMin: 165, doubleSignedPct: 100, openShorts: 1 },
  };

  it("the red card's word and the lane card's priority are never cut; their title rows wrap", async () => {
    window.innerWidth = 1366;
    window.innerHeight = 768;
    mock({ "GET /stores/tower": { body: VIEW } }, perms(["stores.tower.read"]));
    renderWithRouter(<StoresTower />);
    const word = within(await screen.findByTestId("tower-red-r1")).getByText("Out");
    expect(word.style.textOverflow).not.toBe("ellipsis");
    expect(word.style.flexShrink).toBe("0");
    expect(word.parentElement!.style.flexWrap).toBe("wrap");
    expect(within(screen.getByTestId("tower-red-r1")).getByText("Ward 4B shelf").style.whiteSpace).not.toBe("nowrap");

    const prio = within(screen.getByTestId("tower-card-19")).getByText("Emergency");
    expect(prio.style.textOverflow).not.toBe("ellipsis");
    expect(prio.style.flexShrink).toBe("0");
    expect(prio.parentElement!.style.flexWrap).toBe("wrap");
  });
});
