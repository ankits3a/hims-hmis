import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { PharmacyOfficeReports } from "../pharmacy-office/pharmacy-office";

/**
 * ACCEPTANCE — issue #1071, spec docs/specs/1071-pharmacy-dispense-turnaround.md (owner APPROVED 2026-11-29):
 * the screen halves of D4–D6 — the office report "Counter times". The figures are the server's
 * (`apps/core/src/modules/pharmacy/acceptance/dispense-turnaround-1071.test.ts`); this checks what the screen does
 * with them: a row per person for the in-charge, only "Your times" for a pharmacist, "—" for an average the server
 * withheld, and a slowest-tickets list with a P-number and a token and no patient column.
 */
function mock(routes: Record<string, unknown>, perms: string[]): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.split("?")[0]!.replace(/^.*\/api/, "");
    if (path === "/auth/me") {
      return new Response(JSON.stringify({ actor: { type: "user", id: "u-a" }, permissions: { hospital: perms, scoped: { department: {}, floor: {} } } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const key = `GET ${path}`;
    if (!(key in routes)) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(routes[key]), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
}

const STEPS = ["wait", "verify", "pick", "bill", "handOver", "counter"] as const;
type Step = (typeof STEPS)[number];
const each = <T,>(f: (s: Step) => T): Record<Step, T> => Object.fromEntries(STEPS.map((s) => [s, f(s)])) as Record<Step, T>;
const timing = (n: number, m: number, p: number) => each(() => ({ n, medianMin: m, p90Min: p }));
const mine = each(() => ({ n: 12, enough: true, medianMin: 2, p90Min: 2 }));
const withheld = each(() => ({ enough: false, medianMin: null, p90Min: null }));

const OFFICE = {
  from: "2026-08-18", to: "2026-08-18", preset: "today", view: "office",
  mine: each(() => ({ n: 0, enough: false, medianMin: null, p90Min: null })),
  average: each(() => ({ enough: true, medianMin: 4, p90Min: 6 })),
  total: { tickets: 36, steps: timing(36, 4, 6) },
  days: [{ day: "2026-08-18", tickets: 36, steps: timing(36, 4, 6) }],
  hours: [{ hour: 9, tickets: 36, steps: timing(36, 4, 6) }],
  balance: { tickets: 0, steps: each(() => ({ n: 0, medianMin: null, p90Min: null })) },
  leftOut: { cancelled: 1, overEightHours: 0 },
  slowest: [
    { dispenseId: "d-1", dispenseNo: "P2608180001", token: 14, day: "2026-08-18", receivedAt: "2026-08-18T04:30:00.000Z", minutes: { wait: 5, verify: 10, pick: 20, bill: 15, handOver: 5, counter: 50 } },
    { dispenseId: "d-2", dispenseNo: "P2608180002", token: null, day: "2026-08-18", receivedAt: "2026-08-18T05:30:00.000Z", minutes: { wait: 5, verify: 2, pick: 3, bill: 2, handOver: 1, counter: 8 } },
  ],
  people: [
    { userId: "u-a", name: "ph.mehta", steps: timing(12, 2, 2) },
    { userId: "u-b", name: "aide.ravi", steps: timing(12, 4, 4) },
    { userId: "u-c", name: "ph.third", steps: timing(12, 6, 6) },
  ],
};
const OWN = {
  from: "2026-08-18", to: "2026-08-18", preset: "today", view: "own", mine, average: withheld,
  total: null, days: null, hours: null, balance: null, leftOut: null, slowest: null, people: null,
};

const INCHARGE = ["pharmacy.reports.read", "pharmacy.dispense.read"];
const PHARMACIST = ["pharmacy.dispense.read"];

async function open(perms: string[], body: unknown): Promise<HTMLElement> {
  mock({ "GET /pharmacy/office/reports/stores": { stores: [] }, "GET /pharmacy/office/reports/counter-times": body }, perms);
  renderWithRouter(<PharmacyOfficeReports />, "/pharmacy/office/reports");
  const list = await screen.findByTestId("reports-view");
  await userEvent.click(await within(list).findByTestId("report-counterTimes"));
  return screen.findByTestId("report-screen-counterTimes");
}

describe("#1071 — Counter times (web)", () => {
  beforeEach(() => { setToken("t"); });
  afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

  it("spec #1071 D4: the in-charge sees a row per person; a pharmacist sees only their own figure and the average", async () => {
    const boss = await open(INCHARGE, OFFICE);
    const people = await within(boss).findByTestId("counter-people");
    expect(within(people).getAllByRole("row")).toHaveLength(1 + 3);
    for (const id of ["u-a", "u-b", "u-c"]) expect(within(people).getByTestId(`counter-people-row-${id}`)).toBeTruthy();
    expect(people.textContent).toContain("aide.ravi");
    cleanup();
    vi.unstubAllGlobals();

    const own = await open(PHARMACIST, OWN);
    expect(await within(own).findByTestId("counter-mine")).toBeTruthy();
    for (const t of ["counter-people", "counter-days", "counter-hours", "counter-slowest"]) expect(within(own).queryByTestId(t)).toBeNull();
    expect(own.textContent).not.toContain("aide.ravi");
  });

  it("spec #1071 D5: an average the server withheld (2 people in the range) reads \"—\"", async () => {
    const own = await open(PHARMACIST, OWN);
    const row = await within(own).findByTestId("counter-mine-row-verify");
    const cells = within(row).getAllByRole("cell").map((c) => c.textContent);
    expect(cells[1]).toBe("2"); // your median
    expect(cells[4]).toBe("—"); // the pharmacy's median
    expect(cells[5]).toBe("—"); // the pharmacy's 90th percentile
  });

  it("spec #1071 D6: the slowest tickets show the P-number and the token, and no patient column", async () => {
    const boss = await open(INCHARGE, OFFICE);
    const table = await within(boss).findByTestId("counter-slowest");
    const first = within(table).getByTestId("counter-slowest-row-d-1");
    expect(first.textContent).toContain("P2608180001");
    expect(first.textContent).toContain("T-14");
    const heads = within(table).getAllByRole("columnheader").map((h) => h.textContent ?? "");
    expect(heads.some((h) => /patient|uhid|name/i.test(h))).toBe(false);
  });
});
