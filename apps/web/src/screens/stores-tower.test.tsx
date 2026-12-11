import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { StoresTower } from "./stores-tower";
import type { WireTowerCard, WireTowerView } from "@hmis/contracts";

/**
 * #1154 (R10) — the control tower in the house look: every request card (a lane's, a red card's, the phone's stuck list)
 * opens that request's drawer on Requests (`/stores/requests?r=`); state words are pills (gold attention, red out, pine
 * done); "Request 0019" on every card; plain words for the clocks and the numbers; a lane's name is never cut.
 * The locked #1113 checks (six lanes, red strip, fit at 1366, the 390 line) live in acceptance/stores-tower-1113.
 */
const card = (id: string, lane: WireTowerCard["lane"], over: Partial<WireTowerCard> = {}): WireTowerCard => ({
  id: `t${id}`, indentNo: `MIN26121000${id}`, lane, priority: "routine", department: { id: "d1", code: "ICU", name: "Intensive care unit" },
  floor: { id: "f2", code: "2", name: "Second floor" }, holder: null, minutes: 12, clock: null, ...over,
});
const VIEW: WireTowerView = {
  at: "2026-12-10T06:30:00.000Z",
  lanes: {
    requested: [card("21", "requested")], approved: [], picking: [], in_transit: [card("22", "in_transit", { holder: { id: "p1", name: "Ramesh (porter)" } })], delivered: [],
    stuck: [card("19", "stuck", { priority: "emergency", minutes: 74, clock: { kind: "leg", minutes: 74 } })],
  },
  redCards: [
    { id: "r1", kind: "stuck", what: "MIN2612100019", where: "Intensive care unit", since: "2026-12-10T05:16:00.000Z", minutes: 74, clock: "leg", indentId: "t19", shelfId: null, passId: null },
    { id: "r2", kind: "out", what: "Ward 4B shelf", where: "Medicine ward 4B", since: "2026-12-10T01:30:00.000Z", minutes: 300, clock: null, indentId: null, shelfId: "s1", passId: null },
  ],
  floors: [{ id: "f2", code: "2", name: "Second floor", departments: [{ id: "d1", code: "ICU", name: "Intensive care unit", status: "low" }] }],
  numbers: { ticketsToday: 14, medianApprovalMin: 38, medianDeliverMin: 165, doubleSignedPct: 100, openShorts: 1 },
};

function mock(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0];
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: ["stores.tower.read"], scoped: { department: {}, floor: {} } } });
    if (path === "/stores/tower") return json(VIEW);
    if (path === "/stores/tower/summary") return json({ stuck: 1, places: ["ICU"] });
    if (path === "/copilot/notice") return json({ seen: true });
    return new Response("{}", { status: 404 });
  }));
}

beforeEach(() => { setToken("t"); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the control tower in the house look (#1154 R10)", () => {
  it("at 1366 every request card opens its drawer on Requests; a shelf's red card opens the shelf; words are pills and plain", async () => {
    window.innerWidth = 1366;
    window.innerHeight = 768;
    mock();
    renderWithRouter(<StoresTower />);
    const lane = await screen.findByTestId("tower-card-t21");
    expect(lane.getAttribute("href")).toBe("/stores/requests?r=t21");
    expect(within(lane).getByText("Request 0021")).toBeInTheDocument();
    expect(screen.getByTestId("tower-card-t19").getAttribute("href")).toBe("/stores/requests?r=t19");
    expect(within(screen.getByTestId("tower-card-t19")).getByText("on the way 74 min")).toBeInTheDocument();
    expect(within(screen.getByTestId("tower-card-t19")).getByText("Emergency").className).toContain("gd");
    expect(screen.getByTestId("tower-red-r1").getAttribute("href")).toBe("/stores/requests?r=t19");
    expect(within(screen.getByTestId("tower-red-r1")).getByText("Request 0019")).toBeInTheDocument();
    expect(within(screen.getByTestId("tower-red-r1")).getByText("Stuck").className).toContain("gd");
    expect(screen.getByTestId("tower-red-r2").getAttribute("href")).toBe("/stores/shelf/s1");
    expect(within(screen.getByTestId("tower-red-r2")).getByText("Out").className).toContain("rd");
    expect(within(screen.getByTestId("tower-floors")).getByText("Low").className).toContain("gd");
    // A lane's name is never cut; the numbers read in plain words.
    expect(within(screen.getByTestId("tower-lane-in_transit")).getByText("In transit").style.textOverflow).not.toBe("ellipsis");
    const numbers = screen.getByTestId("tower-numbers");
    expect(within(numbers).getByText("Requests today")).toBeInTheDocument();
    expect(within(numbers).getByText("Short, still open")).toBeInTheDocument();
  });

  it("at 390 the owner's stuck list opens each request's drawer on Requests", async () => {
    window.innerWidth = 390;
    window.innerHeight = 844;
    mock();
    const user = userEvent.setup();
    renderWithRouter(<StoresTower />);
    await user.click(await screen.findByRole("button", { name: "See stuck" }));
    const list = await screen.findByTestId("tower-stuck-list");
    expect((await within(list).findByTestId("tower-card-t19")).getAttribute("href")).toBe("/stores/requests?r=t19");
  });
});
