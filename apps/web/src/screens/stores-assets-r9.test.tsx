import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouterState } from "@tanstack/react-router";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { StoresAssetList, StoresVerificationRound } from "./stores-assets";
import type { WireAssetEvent, WireAssetPassportFull, WireAssetRegisterRow, WireCondemnation, WireVerificationRound } from "@hmis/contracts";

/**
 * #1154 (phase 2, slice R9) — ASSETS in the board's look (Assets.dc.html): the list with search and chips, the passport
 * drawer, Exports only for the export grant, Start a verification round; and the round on the phone, never a dead end.
 * The locked pair (#1114 D19/D20) lives in acceptance/stores-assets-1114.test.tsx.
 */
type Call = { method: string; path: string; query: string; body: unknown };

const row = (n: number, over: Partial<WireAssetRegisterRow>): WireAssetRegisterRow => ({
  unitId: `u${String(n)}`, tagNo: `AST261100000${String(n)}`, last4: `000${String(n)}`, name: "Unit", category: "Medical equipment", status: "in_use",
  place: "ICU shelf", department: "ICU", next: null, serial: null, ...over,
});
const ROWS: WireAssetRegisterRow[] = [
  row(1, { name: "Wheelchair, folding", place: "Emergency shelf", department: "Emergency", serial: "FW-88231", next: { what: "amc", date: "2026-01-05", word: "due_soon" } }),
  row(2, { name: "Suction machine", status: "under_repair", place: "Biomedical workshop", department: null }),
  row(3, { name: "Steel almirah", category: "Furniture and fixtures", status: "missing", place: "Ward 4B shelf", department: "Ward 4B" }),
  row(4, { name: "Digital thermometer" }),
];
const seat = (s: "hod" | "accounts" | "materials" | "biomedical", by: string | null): WireCondemnation["seats"][number] => ({
  seat: s, holders: ["X"], signed: by === null ? null : { by, at: "2026-11-18T06:00:00.000Z", kind: "sign", reason: null },
});
const COND: WireCondemnation = {
  id: "c1", condNo: "CDN26110003", kind: "condemn", reason: "beyond_repair", note: null,
  unit: { id: "u4", tagNo: "AST2611000004", last4: "0004", name: "Digital thermometer", place: "ICU shelf", department: "ICU" },
  status: "pending", costPaise: 120_000, ageYears: 3, repairs12m: 2, holdsData: false, regulatedBy: null, regulatorPaper: false,
  seats: [seat("hod", "Dr HOD"), seat("accounts", null), seat("materials", null), seat("biomedical", null)], needsOwner: false,
  approvals: { ms: null, owner: null }, writeOffId: null, disposal: null, proposedBy: { id: "b", name: "Ravi" }, proposedAt: "2026-11-17T06:00:00.000Z",
  can: { sign: false, object: false, dispose: false, writeOff: false },
};
const ev = (kind: string, at: string, where: string | null, by: string, note: string | null = null): WireAssetEvent => ({ kind, at, by: { id: by, name: by }, where, note });
const LIFE: WireAssetEvent[] = [
  ev("verified_seen", "2026-12-02T05:00:00.000Z", "Emergency shelf", "Storekeeper"),
  ev("transferred", "2026-09-14T05:00:00.000Z", "Emergency shelf", "Emergency in-charge"),
  ev("repair_closed", "2026-06-17T05:00:00.000Z", null, "Biomedical", "repaired"),
  ev("repair_opened", "2026-06-16T05:00:00.000Z", null, "Biomedical"),
  ev("placed", "2026-03-22T05:00:00.000Z", "ICU shelf", "ICU in-charge"),
  ev("moved", "2026-03-22T04:00:00.000Z", "In transit", "Store keeper"),
  ev("tagged", "2026-03-21T05:00:00.000Z", "Central store", "Store keeper", "AST2611000001"),
];
const PASSPORT: WireAssetPassportFull = {
  access: "full", tagReplaced: false,
  unit: { id: "u1", tagNo: "AST2611000001", last4: "0001", name: "Wheelchair, folding", itemId: "i1", serial: "FW-88231", make: null, model: null, liveTags: ["AST2611000001"], origin: "grn" },
  status: "in_use", out: null, transfer: null, place: { id: "s9", code: "EM-1", name: "Emergency shelf", kind: "shelf" }, department: { id: "d9", name: "Emergency" },
  putToUse: "2026-03-22", dues: { warranty: { date: "2027-03-21", word: "ok" }, amc: { date: "2026-01-05", word: "due_soon" }, calibration: null },
  next: { what: "amc", date: "2026-01-05", word: "due_soon" }, events: LIFE.slice(0, 5), life: LIFE, boughtOn: "2026-03-21", device: null, replace: false,
  can: { reportFault: true, addDetails: true, transfer: false, foundHere: false, acceptTransfer: false, withdraw: true, returnToUse: false, condemn: true },
  condemnation: null, regulatedBy: null, regulatorPaper: false, costPaise: 850_000,
};

function mock(permissions: string[], routes: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const [path, query = ""] = raw.replace(/^.*\/api/, "").split("?") as [string, string?];
    const method = init?.method ?? "GET";
    calls.push({ method, path, query, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown });
    const json = (b: unknown, status = 200): Response => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u-1" }, permissions: { hospital: permissions, scoped: { department: {}, floor: {} } } });
    const hit = routes[`${method} ${path}`];
    return hit === undefined ? json({ message: "nf" }, 404) : json(hit);
  }));
  return calls;
}
const MANAGER = ["stores.assets.read", "stores.assets.manage", "stores.assets.condemn", "stores.masters.manage"];
const LIST = { "GET /stores/assets/register": { rows: ROWS }, "GET /stores/assets/condemnations": { rows: [COND] }, "GET /stores/assets/u1": PASSPORT };

function Where(): React.ReactElement {
  return <span data-testid="where">{useRouterState({ select: (s) => s.location.href })}</span>;
}

beforeEach(() => { setToken("t"); window.innerWidth = 1366; window.innerHeight = 768; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Assets (#1154 R9, the board's Assets artboard)", () => {
  it("counts the tagged units, chips count what needs a hand, and the search finds a unit by its serial number", async () => {
    mock(MANAGER, LIST);
    const user = userEvent.setup();
    renderWithRouter(<StoresAssetList />);
    expect(await screen.findByTestId("asset-count")).toHaveTextContent("4 tagged units");
    await waitFor(() => expect(screen.getByTestId("asset-chip-scrap")).toHaveTextContent("Scrap to sign1"));
    expect(screen.getByTestId("asset-chip-due")).toHaveTextContent("Service due1");
    expect(screen.getByTestId("asset-chip-missing")).toHaveTextContent("Not seen in a round1");
    expect(screen.getByTestId("asset-chip-repair")).toHaveTextContent("Under repair1");
    expect(screen.getByTestId("asset-chip-all")).toHaveAttribute("aria-pressed", "true");
    // The board's words on the rows: a missing unit reads "Missing?", the unit under scrap its signatures.
    expect(within(screen.getByTestId("asset-row-u3")).getByText("Missing?")).toBeInTheDocument();
    expect(within(screen.getByTestId("asset-row-u4")).getByText("Scrap: 1 of 4 signed")).toBeInTheDocument();
    await user.type(screen.getByTestId("asset-search"), "fw-88");
    expect(screen.getAllByTestId(/^asset-row-/).map((r) => r.dataset.testid)).toEqual(["asset-row-u1"]);
    await user.clear(screen.getByTestId("asset-search"));
    await user.click(screen.getByTestId("asset-chip-missing"));
    expect(screen.getAllByTestId(/^asset-row-/).map((r) => r.dataset.testid)).toEqual(["asset-row-u3"]);
    // Exports is offered only for the export grant: never a chip that answers "No permission".
    expect(screen.queryByTestId("asset-chip-exports")).toBeNull();
  });

  it("a row opens the passport drawer: QR, tag · serial · bought, where and who has it, its whole life, and the board's acts the server allows", async () => {
    const calls = mock(MANAGER, { ...LIST, "POST /stores/assets/condemnations": { ...COND, id: "c2", unit: { ...COND.unit, id: "u1" } } });
    const user = userEvent.setup();
    renderWithRouter(<StoresAssetList />);
    await user.click(await screen.findByTestId("asset-row-u1"));
    const drawer = await screen.findByTestId("asset-drawer");
    const pass = await within(drawer).findByTestId("asset-passport");
    expect(within(pass).getByRole("img", { name: "QR code for AST2611000001" })).toBeInTheDocument();
    expect(within(pass).getByTestId("asset-name")).toHaveTextContent("Wheelchair, folding");
    expect(pass).toHaveTextContent("serial FW-88231 · bought 21 Mar 2026");
    expect(within(pass).getByText("Emergency")).toBeInTheDocument();
    expect(within(pass).getByText("Verification round, 2 Dec 2026")).toBeInTheDocument();
    // "Its life" reaches back past the last five events to the day it was tagged.
    const life = within(within(pass).getByTestId("asset-life")).getAllByRole("listitem");
    expect(life).toHaveLength(7);
    expect(life[6]).toHaveTextContent("Tagged · Central store · AST2611000001 · by Store keeper");
    expect(life[2]).toHaveTextContent("Repair closed · Repaired · by Biomedical");
    // Move to another place is the holding department's act (can.transfer); the store keeps Log a repair and Ask to scrap.
    expect(within(pass).queryByRole("button", { name: "Move to another place" })).toBeNull();
    expect(within(pass).getByRole("button", { name: "Log a repair" })).toBeInTheDocument();
    await user.click(within(pass).getByRole("button", { name: "Ask to scrap" }));
    const sheet = within(pass).getByTestId("asset-condemn-sheet");
    await user.click(within(sheet).getByRole("radio", { name: "Obsolete" }));
    await user.click(within(sheet).getByRole("button", { name: "Ask to scrap" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Sent to the scrap committee"));
    expect(calls.find((c) => c.method === "POST" && c.path === "/stores/assets/condemnations")?.body).toEqual({ unitId: "u1", reason: "obsolete", note: null, holdsData: false });
  });

  it("the export grant gets the Exports chip: the month's additions and removals, each its own download", async () => {
    mock(["stores.assets.read", "stores.assets.export"], {
      ...LIST,
      "GET /stores/assets/exports/additions": { month: "2026-11", rows: [{ unitId: "u1", tagNo: "AST2611000001", name: "Wheelchair, folding", category: "Medical equipment", department: "Emergency", putToUse: "2026-11-03", costPaise: 850_000, gstPaise: 102_000, inputCredit: null, grnNo: "GRN2611030001", billNo: null, billDate: null, supplier: null }] },
      "GET /stores/assets/exports/removals": { month: "2026-11", rows: [] },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresAssetList />);
    await user.click(await screen.findByTestId("asset-chip-exports"));
    const view = await screen.findByTestId("asset-exports");
    expect(await within(view).findByTestId("asset-additions")).toHaveTextContent("Wheelchair, folding");
    expect(within(view).getByText("Nothing this month.")).toBeInTheDocument();
    expect(within(view).getAllByRole("button", { name: "Download CSV" })).toHaveLength(2);
    // The register's readers who hold no export grant never meet a Start or a Tag they cannot use either.
    expect(screen.queryByTestId("asset-start-round")).toBeNull();
    expect(screen.queryByTestId("asset-tag-new")).toBeNull();
  });

  it("Start a verification round: carry on an open round, or choose a department and start one, which opens the round", async () => {
    const r1: WireVerificationRound = { roundId: "r1", department: { id: "d1", name: "ICU" }, startedAt: "2026-12-02T05:00:00.000Z", closedAt: null, seen: 1, expected: 3, notSeen: [], wrongPlace: [] };
    const calls = mock(MANAGER, {
      ...LIST,
      "GET /stores/assets/verification": { rounds: [r1], departments: [{ id: "d1", name: "ICU" }, { id: "d2", name: "Ward 4B" }] },
      "POST /stores/assets/verification": { ...r1, roundId: "r2", department: { id: "d2", name: "Ward 4B" }, seen: 0 },
    });
    const user = userEvent.setup();
    renderWithRouter(<><StoresAssetList /><Where /></>, "/stores/assets");
    await user.click(await screen.findByTestId("asset-start-round"));
    const drawer = await screen.findByTestId("asset-start-drawer");
    expect(await within(drawer).findByRole("link", { name: "Carry on" })).toHaveAttribute("href", "/stores/assets/round?roundId=r1");
    await user.selectOptions(within(drawer).getByLabelText("Department"), "d2");
    await user.click(within(drawer).getByRole("button", { name: "Start the round" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/stores/assets/round?roundId=r2"));
    expect(calls.find((c) => c.method === "POST" && c.path === "/stores/assets/verification")?.body).toEqual({ departmentId: "d2" });
  });
});

describe("the verification round on the phone (#1154 R9)", () => {
  beforeEach(() => { window.innerWidth = 390; window.innerHeight = 844; });
  const unit = (n: number, name: string): { unitId: string; tagNo: string; name: string; place: string } => ({ unitId: `u${String(n)}`, tagNo: `AST261100000${String(n)}`, name, place: "ICU shelf" });
  const OPEN: WireVerificationRound = {
    roundId: "r1", department: { id: "d1", name: "ICU" }, startedAt: "2026-12-02T05:00:00.000Z", closedAt: null, seen: 1, expected: 3,
    notSeen: [unit(2, "Infusion pump"), unit(3, "Suction machine")], wrongPlace: [], seenUnits: [unit(1, "Patient monitor")],
  };

  it("opened without a round it lists the open ones to carry on and the finished ones, never a dead end", async () => {
    mock(MANAGER, {
      "GET /stores/assets/verification": { rounds: [OPEN, { ...OPEN, roundId: "r0", closedAt: "2026-11-02T09:00:00.000Z", notSeen: [unit(3, "Suction machine")] }], departments: [{ id: "d1", name: "ICU" }] },
    });
    renderWithRouter(<StoresVerificationRound />, "/stores/assets/round");
    const open = await screen.findByTestId("rounds-open");
    expect(within(open).getByText("ICU")).toBeInTheDocument();
    expect(within(open).getByRole("link", { name: "Carry on" })).toHaveAttribute("href", "/stores/assets/round?roundId=r1");
    expect(screen.getByText("1 not seen")).toBeInTheDocument();
    expect(screen.getByTestId("round-start-card")).toBeInTheDocument();
  });

  it("shows seen n of m, what is not yet seen and what is seen; Scan next ticks a unit; Finish asks once, then explains the not-seen list", async () => {
    const calls = mock(["stores.assets.read"], {
      "GET /stores/assets/verification/r1": OPEN,
      "GET /stores/my-shelves": { shelves: [{ id: "s1", code: "ICU-F1", name: "ICU shelf", departmentId: "d1" }] },
      "POST /stores/assets/verification/r1/scan": { ...OPEN, seen: 2, notSeen: [unit(3, "Suction machine")], seenUnits: [unit(1, "Patient monitor"), unit(2, "Infusion pump")] },
      "POST /stores/assets/verification/r1/close": { ...OPEN, seen: 2, closedAt: "2026-12-10T09:00:00.000Z", notSeen: [unit(3, "Suction machine")], seenUnits: [unit(1, "Patient monitor"), unit(2, "Infusion pump")] },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresVerificationRound />, "/stores/assets/round?roundId=r1");
    expect(await screen.findByText("Seen 1 of 3")).toBeInTheDocument();
    expect(within(screen.getByTestId("round-not-seen")).getAllByText("Not yet")).toHaveLength(2);
    expect(within(screen.getByTestId("round-seen")).getByText("Patient monitor")).toBeInTheDocument();
    await user.type(await screen.findByLabelText("Type last 4"), "0002");
    expect(await screen.findByText("Seen 2 of 3")).toBeInTheDocument();
    expect(calls.find((c) => c.path.endsWith("/scan"))?.body).toEqual({ code: "0002", shelfId: "s1" });
    await user.click(screen.getByRole("button", { name: "Finish the round" }));
    expect(screen.getByTestId("round-finish")).toHaveTextContent("Finish the round? 1 unit is not seen yet.");
    expect(calls.some((c) => c.path.endsWith("/close"))).toBe(false);
    await user.click(screen.getByRole("button", { name: "Yes, finish" }));
    expect(await screen.findByText("Finished: 1 unit not seen")).toBeInTheDocument();
    expect(screen.getByTestId("round-explain")).toHaveTextContent("A unit still not seen in 30 days goes to the scrap committee as a loss.");
    expect(within(screen.getByTestId("round-not-seen")).getByText("Suction machine")).toBeInTheDocument();
    expect(screen.queryByLabelText("Type last 4")).toBeNull();
  });
});
