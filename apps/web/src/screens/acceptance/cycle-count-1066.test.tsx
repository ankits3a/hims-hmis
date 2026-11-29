import { screen, within } from "@testing-library/react";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { PharmacyOffice } from "../pharmacy-office/pharmacy-office";

/**
 * ACCEPTANCE — issue #1066, spec docs/specs/1066-pharmacy-cycle-count.md (owner APPROVED 2026-11-29): the web half
 * of the tracker. The office's Cycle count page shows each store's share of items counted this month and, per
 * person, what they were given, counted, missed and the variance their counts found. Who sees which rows is the
 * server's (the in-charge their team, the owner everybody, anybody else their own row): the page shows the rows it
 * is handed and says whose they are. The server half: apps/core/src/modules/pharmacy/acceptance/cycle-count-1066.test.ts.
 *
 * The month is given in the address, so nothing here reads the clock.
 */
const MONTH = "2026-11";
const STORES = [
  { storeCode: "PHARM-OPD", storeName: "OPD pharmacy counter", itemsWithStock: 40, itemsCounted: 18, countedPct: 45, mismatches: 3, confirmedNetPaise: -1_000, confirmedAbsPaise: 1_400 },
  { storeCode: "PHARM-RETAIL", storeName: "Walk-in retail pharmacy", itemsWithStock: 10, itemsCounted: 10, countedPct: 100, mismatches: 0, confirmedNetPaise: 0, confirmedAbsPaise: 0 },
];
const MEHTA = { userId: "u-mehta", name: "ph.mehta", assigned: 40, counted: 36, missed: 4, miscounts: 1, mismatches: 2, varianceNetPaise: -1_000, varianceAbsPaise: 1_000 };
const RAVI = { userId: "u-ravi", name: "aide.ravi", assigned: 30, counted: 30, missed: 0, miscounts: 0, mismatches: 1, varianceNetPaise: 0, varianceAbsPaise: 400 };

function mock(perms: readonly string[], body: unknown): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = raw.replace(/^.*\/api/, "");
    const path = url.split("?")[0]!;
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u-viewer" }, permissions: { hospital: perms, scoped: { department: {}, floor: {} } } });
    if (path === "/pharmacy/cycle-counts/tracker") return json(body);
    return new Response("{}", { status: 404 });
  }));
}

beforeEach(() => { setToken("t"); });
afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

describe("#1066 — the cycle count tracker (web)", () => {
  it("spec #1066 D8: the tracker shows % of items counted this month and variance by person; an assistant sees only their own row", async () => {
    mock(["pharmacy.dispense.read", "pharmacy.reports.read"], { month: MONTH, scope: "team", stores: STORES, people: [MEHTA, RAVI] });
    const view = renderWithRouter(<PharmacyOffice />, `/pharmacy/office?view=stock&page=cycle&month=${MONTH}`);
    const stores = await screen.findAllByTestId("cc-store", {}, { timeout: 3000 });
    expect(stores).toHaveLength(2);
    const opd = stores.find((s) => s.textContent?.includes("PHARM-OPD"))!;
    expect(within(opd).getByTestId("cc-pct")).toHaveTextContent("45%");
    expect(opd).toHaveTextContent("18");
    expect(opd).toHaveTextContent("40");
    const people = screen.getAllByTestId("cc-person");
    expect(people).toHaveLength(2);
    const mehta = people.find((p) => p.textContent?.includes("ph.mehta"))!;
    expect(within(mehta).getByTestId("cc-variance")).toHaveTextContent("₹10.00");
    expect(within(mehta).getByTestId("cc-missed")).toHaveTextContent("4");
    view.unmount();
    vi.unstubAllGlobals();

    // An assistant's page: the server hands back their own row only, and the page says so.
    mock(["pharmacy.dispense.read"], { month: MONTH, scope: "own", stores: STORES, people: [RAVI] });
    renderWithRouter(<PharmacyOffice />, `/pharmacy/office?view=stock&page=cycle&month=${MONTH}`);
    const mine = await screen.findAllByTestId("cc-person", {}, { timeout: 3000 });
    expect(mine).toHaveLength(1);
    expect(mine[0]).toHaveTextContent("aide.ravi");
    expect(screen.getByTestId("cc-scope")).toHaveTextContent(/your own/i);
  });
});
