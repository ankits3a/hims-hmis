import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { StoresGate, StoresPasses } from "./stores-gate";
// The routes (and the locked acceptance tests) reach these three through `stores-tickets.tsx`; so does this file.
import { StoresPick, StoresPorter, StoresTicketTimeline } from "./stores-tickets";
import type { WireGatePass, WirePickList, WirePorterDone, WireTicket } from "@hmis/contracts";

/**
 * #1154 (phase 2, slice R7) — THE STORE FLOOR in the house pattern: To pick (chips with counts, oldest and urgent first,
 * the pick drawer with the store's stock, a capped send box and the short in one sentence, Issue that prints, Hand to
 * porter), In my hands (what I carry, Hand over, Done today, the typed number labelled), the Gate (a camera that fails is
 * a line, not an alarm; the pass card names who and where), Gate passes (chips, a drawer per pass, New pass as a drawer
 * with labels above), and a request's own page told with the Requests drawer's courier timeline.
 */
type Call = { method: string; path: string; query: string; body: unknown };
const printed = vi.hoisted(() => vi.fn(async (): Promise<"printed"> => "printed"));
vi.mock("../lib/browser-print", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), printDocumentHere: printed }));

const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
const person = (id: string, name: string) => ({ id, name });
const ticket = (over: Partial<WireTicket> = {}): WireTicket => ({
  id: "t21", indentNo: "MIN2612070021", status: "requested", stage: "to_pick", priority: "routine", channel: "phone",
  neededBy: null, deliverTo: null, emergencyReason: null, night: false,
  department: { id: "d2", code: "ICU", name: "ICU" }, shelf: { id: "s2", code: "ICU-F2", name: "ICU shelf" },
  source: { id: "g1", code: "GEN-MAIN", name: "Central store", kind: "central" },
  requestedBy: person("n2", "Sister Mary"), requestedAt: ago(18), clockFrom: ago(18), origin: null,
  approval: { state: "approved", by: person("h2", "Dr Rao"), at: ago(15), forHod: false, reason: null }, review: null, claim: null, transfer: null,
  lines: [
    { lineIdx: 0, itemId: "i-san", itemCode: "HK-SAN-0003", itemName: "Hand sanitiser 500 ml", baseUom: "bottle", qtyBase: 12, qtyApproved: 12, qtyIssued: null },
    { lineIdx: 1, itemId: "i-glv", itemCode: "HK-GLV-0001", itemName: "Examination gloves (box of 100)", baseUom: "box", qtyBase: 4, qtyApproved: 4, qtyIssued: null },
  ],
  ...over,
});
const PICK: WirePickList = {
  indentId: "t21", store: { id: "g1", code: "GEN-MAIN", name: "Central store" },
  lines: [
    { lineIdx: 0, itemId: "i-san", itemCode: "HK-SAN-0003", available: 8, batches: [{ batchNo: "S-1", expiryDate: "2027-03-31", available: 8 }], batchCount: 1 },
    { lineIdx: 1, itemId: "i-glv", itemCode: "HK-GLV-0001", available: 40, batches: [{ batchNo: "G-2291", expiryDate: "2027-01-31", available: 10 }, { batchNo: "G-2304", expiryDate: "2027-06-30", available: 30 }], batchCount: 2 },
  ],
};
const VOUCHER = { title: "Issue slip · Request 0021", html: "<p>slip</p>", css: "", widthMm: 210, heightMm: 297 };

let calls: Call[] = [];
function mock(routes: Record<string, (call: Call) => { status?: number; body: unknown }>, grants: string[] = ["materials.stock.issue", "stores.tower.read"]): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const [path, query = ""] = raw.replace(/^.*\/api/, "").split("?") as [string, string?];
    const method = init?.method ?? "GET";
    const call: Call = { method, path, query, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown };
    calls.push(call);
    const json = (b: unknown, status = 200): Response => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "k1" }, permissions: { hospital: grants, scoped: { department: {}, floor: {} } } });
    const hit = routes[`${method} ${path}`];
    if (hit === undefined) return json({ statusCode: 404, message: "Not Found" }, 404);
    const r = hit(call);
    return json(r.body, r.status ?? 200);
  }));
}
const ok = (body: unknown) => () => ({ body });

beforeEach(() => { setToken("t"); window.innerWidth = 1366; printed.mockClear(); });
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

describe("To pick (the board's Pick.dc.html)", () => {
  const list = (): WireTicket[] => [
    ticket(),
    ticket({ id: "t19", indentNo: "MIN2612070019", priority: "emergency", department: { id: "d1", code: "MED4B", name: "Medicine ward 4B" }, clockFrom: ago(52), requestedAt: ago(52) }),
    ticket({ id: "t22", indentNo: "MIN2612070022", night: true, department: { id: "d3", code: "HSK", name: "Housekeeping · floor 3" }, clockFrom: ago(11), requestedAt: ago(11),
      claim: { by: person("k9", "Ravi"), at: ago(4), lapsesAt: new Date(Date.now() + 26 * 60_000).toISOString() } }),
  ];
  const packed = { ticket: ticket({ id: "t17", indentNo: "MIN2612070017", status: "issued", stage: "to_receive", custody: { holder: null, legs: 0, lastCustodian: person("k1", "Me") } }),
    lane: "in_transit", under: "in_transit", minutes: 4, clock: null, holder: null, floor: null };

  it("chips count To pick · Urgent · I am picking · Packed, waiting for porter · Night store; rows are oldest and urgent first with a state word", async () => {
    mock({
      "GET /stores/tickets/to-pick": ok({ tickets: list() }),
      "GET /stores/request-board": ok({ at: ago(0), rows: [packed] }),
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresPick />);
    const rows = await screen.findAllByTestId(/^pick-t\d+$/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual(["pick-t19", "pick-t21", "pick-t22"]);
    expect(within(rows[0]!).getByText("Emergency")).toBeInTheDocument();
    expect(rows[0]).toHaveTextContent("Not picked");
    expect(rows[1]).toHaveTextContent("Approved");
    expect(rows[2]).toHaveTextContent("Taken by Ravi");
    expect(within(rows[1]!).getByRole("link", { name: "Request 0021" })).toHaveAttribute("href", "/stores/tickets/t21");
    await waitFor(() => expect(screen.getByTestId("pick-chip-packed")).toHaveTextContent(/Packed, waiting for porter\s*1/));
    expect(screen.getByTestId("pick-chip-toPick")).toHaveTextContent(/To pick\s*3/);
    expect(screen.getByTestId("pick-chip-urgent")).toHaveTextContent(/Urgent\s*1/);
    expect(screen.getByTestId("pick-chip-mine")).toHaveTextContent(/I am picking\s*0/);
    expect(screen.getByTestId("pick-chip-night")).toHaveTextContent(/Night store\s*1/);
    await user.click(screen.getByTestId("pick-chip-packed"));
    expect(await screen.findByTestId("packed-t17")).toHaveTextContent("Waiting for porter");
    await user.type(screen.getByRole("searchbox", { name: "Request no., ward or item" }), "zzz");
    expect(await screen.findByText("No request matches")).toBeInTheDocument();
  });

  it("the drawer: the pick list by item code with the oldest batch named; Start picking, a send box capped at what the store holds, the short in one sentence; Issue sends it and prints the slip", async () => {
    let claimed = false;
    mock({
      "GET /stores/tickets/to-pick": () => ({ body: { tickets: [ticket(claimed ? { claim: { by: person("k1", "Me"), at: ago(0), lapsesAt: new Date(Date.now() + 30 * 60_000).toISOString() } } : {})] } }),
      "GET /stores/tickets/t21/pick": ok(PICK),
      "POST /stores/tickets/t21/claim": () => { claimed = true; return { body: ticket() }; },
      "POST /stores/tickets/t21/issue": () => ({ body: ticket({ status: "issued", stage: "to_receive", lines: ticket().lines.map((l) => ({ ...l, qtyIssued: l.lineIdx === 0 ? 8 : 4 })) }) }),
      "GET /stores/tickets/t21/slip": ok(VOUCHER),
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresPick />);
    await user.click(await screen.findByTestId("pick-t21"));
    const drawer = await screen.findByTestId("pick-drawer");
    expect(within(drawer).getByRole("heading", { level: 2 })).toHaveTextContent("Request 0021");
    // By item code: gloves (HK-GLV) before sanitiser (HK-SAN); the gloves' oldest batch is named, the sanitiser's shortfall too.
    await waitFor(() => expect(within(drawer).getAllByTestId(/^pick-line-/).map((l) => l.getAttribute("data-testid"))).toEqual(["pick-line-1", "pick-line-0"]));
    expect(within(drawer).getByTestId("pick-line-1")).toHaveTextContent("batch G-2291 first (oldest)");
    expect(within(drawer).getByTestId("pick-line-0")).toHaveTextContent("8 in the store");
    expect(within(drawer).queryByRole("spinbutton")).toBeNull(); // nothing to send until picking starts
    await user.click(within(drawer).getByRole("button", { name: "Start picking" }));
    const box = await within(drawer).findByRole("spinbutton", { name: "Send · Hand sanitiser 500 ml" });
    expect(box).toHaveValue(8);
    expect(box).toHaveAttribute("max", "8");
    expect(within(drawer).getByTestId("send-sentence")).toHaveTextContent("Hand sanitiser 500 ml: 12 asked, 8 in the store. Send 8; the ward sees 4 not sent.");
    await user.clear(box);
    await user.type(box, "20");
    expect(box).toHaveValue(8); // never more than the store holds
    // "Issue" (the board's "Issue and print slip"): one tap, the slip prints by itself.
    await user.click(within(drawer).getByRole("button", { name: "Issue" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.path === "/stores/tickets/t21/issue")).toBeDefined());
    expect(calls.find((c) => c.path === "/stores/tickets/t21/issue")!.body).toEqual({}); // the server's own default: what is approved and held
    await waitFor(() => expect(printed).toHaveBeenCalledWith(expect.objectContaining({ title: VOUCHER.title })));
    // Packed: Hand to porter shows the request's code and its last four for the porter.
    expect(await within(drawer).findByTestId("pick-drawer-state")).toHaveTextContent("Waiting for porter");
    await user.click(within(drawer).getByRole("button", { name: "Hand to porter (scan)" }));
    expect(within(drawer).getByTestId("pick-handover")).toHaveTextContent("0021");
  });

  it("a lowered box says so in a sentence and the issue then names every line with its box", async () => {
    const mine = ticket({ claim: { by: person("k1", "Me"), at: ago(2), lapsesAt: "2026-12-10T05:00:00.000Z" } });
    mock({
      "GET /stores/tickets/to-pick": ok({ tickets: [mine] }),
      "GET /stores/tickets/t21/pick": ok(PICK),
      "POST /stores/tickets/t21/issue": ok(ticket({ status: "issued" })),
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresPick />, "/stores/pick?ticket=t21");
    const drawer = await screen.findByTestId("pick-drawer");
    const gloves = await within(drawer).findByRole("spinbutton", { name: "Send · Examination gloves (box of 100)" });
    await user.clear(gloves);
    await user.type(gloves, "3");
    expect(within(drawer).getAllByTestId("send-sentence").map((s) => s.textContent)).toEqual([
      "Examination gloves (box of 100): sending 3 of 4; the ward sees 1 not sent.",
      "Hand sanitiser 500 ml: 12 asked, 8 in the store. Send 8; the ward sees 4 not sent.",
    ]);
    await user.click(within(drawer).getByRole("button", { name: "Issue" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/stores/tickets/t21/issue")?.body).toEqual({ lines: [{ lineIdx: 0, qtyBase: 8 }, { lineIdx: 1, qtyBase: 3 }] }));
  });

  it("Stop picking closes the drawer with the time the request is free again", async () => {
    const lapses = new Date(Date.now() + 20 * 60_000).toISOString();
    mock({
      "GET /stores/tickets/to-pick": ok({ tickets: [ticket({ claim: { by: person("k1", "Me"), at: ago(10), lapsesAt: lapses } })] }),
      "GET /stores/tickets/t21/pick": ok(PICK),
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresPick />, "/stores/pick?ticket=t21");
    await user.click(within(await screen.findByTestId("pick-drawer")).getByRole("button", { name: "Stop picking" }));
    await waitFor(() => expect(screen.queryByTestId("pick-drawer")).toBeNull());
    const hh = new Date(lapses).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
    expect(screen.getByTestId("pick-note")).toHaveTextContent(`Request 0021 stays yours until ${hh}; then any keeper can pick it.`);
    expect(calls.some((c) => c.method === "POST")).toBe(false); // no act: the hold lapses by itself
  });
});

describe("In my hands (the porter's phone)", () => {
  const row = { ticket: ticket({ id: "t19", indentNo: "MIN2612070019", status: "issued", stage: "to_receive", department: { id: "d1", code: "MED4B", name: "Medicine ward 4B" } }),
    from: { id: "g1", code: "GEN-MAIN", name: "Central store" }, to: { id: "s1", code: "MED4B-F4", name: "Ward 4B shelf" }, minutes: 6 };
  const done: WirePorterDone = { ticket: { id: "t17", indentNo: "MIN2612070017" }, from: { id: "g1", name: "Central store" }, to: { id: "s3", name: "ICU shelf" },
    items: 2, how: "delivered", by: person("n3", "Sister Asha"), at: ago(30), minutes: 14 };

  it("what I carry (where to, the request, from, items, minutes), Hand over shows the bag's code, and Done today", async () => {
    window.innerWidth = 390;
    mock({ "GET /stores/custody/mine": ok({ rows: [row] }), "GET /stores/custody/done-today": ok({ rows: [done] }) }, ["stores.carry"]);
    const user = userEvent.setup();
    renderWithRouter(<StoresPorter />);
    const carried = await screen.findByTestId("porter-t19");
    expect(within(carried).getByTestId("porter-to")).toHaveTextContent("→ Ward 4B shelf");
    expect(carried).toHaveTextContent("Request 0019 · From Central store · 2 items");
    expect(carried).toHaveTextContent("6 min");
    await user.click(within(carried).getByRole("button", { name: "Hand over" }));
    expect(within(carried).getByTestId("porter-handover-t19")).toHaveTextContent("0019");
    expect(calls.some((c) => c.method === "POST")).toBe(false); // the next porter's scan is the act
    const d = await screen.findByTestId("porter-done-t17");
    expect(d).toHaveTextContent("→ ICU shelf");
    expect(d).toHaveTextContent("Request 0017 · received by Sister Asha");
    expect(screen.getByText("1 carrying · 1 done today")).toBeInTheDocument();
  });

  it("the typed number is labelled for what it is, with a hint; a camera that does not open is a line in that card, never an alarm", async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(() => Promise.reject(new Error("no camera"))) } });
    mock({ "GET /stores/custody/mine": ok({ rows: [] }), "GET /stores/custody/done-today": ok({ rows: [] }) }, ["stores.carry"]);
    const user = userEvent.setup();
    renderWithRouter(<StoresPorter />);
    const field = await screen.findByRole("textbox", { name: "Last 4 digits of request no." });
    expect(field).toHaveAccessibleDescription("The 4 digits at the end of the request no. on the slip, like 0019.");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Scan to take" }));
    expect(await screen.findByTestId("porter-no-camera")).toHaveTextContent("The camera did not open on this phone. Type the number instead.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Scan to take" })).toBeInTheDocument(); // a second tap tries the camera again
    expect(screen.getByRole("textbox", { name: "Last 4 digits of request no." })).toBeInTheDocument();
  });
});

describe("the Gate and Gate passes", () => {
  const pass = (over: Partial<WireGatePass> = {}): WireGatePass => ({
    id: "gp7", passNo: "MGP2611100007", kind: "returnable", purpose: "repair", party: "Sharma Electricals", dueBack: "2026-11-12", status: "raised",
    store: { id: "g1", code: "GEN-MAIN", name: "Central store" }, ref: null, note: null,
    lines: [{ itemId: "i1", itemCode: "EL-DRL-0001", itemName: "Electric drill", baseUom: "piece", qty: 2, out: 0, back: 0 }],
    raisedBy: person("u9", "Keeper"), raisedAt: "2026-11-10T06:30:00.000Z", scans: [], ...over,
  });

  it("Gate: a camera that fails is a red line in the typed card, not an alert on open; the pass card names to whom, from where and who raised it", async () => {
    window.innerWidth = 390;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(() => Promise.reject(new Error("no camera"))) } });
    mock({ "GET /stores/gate-passes/lookup": ok({ pass: pass(), act: "exit" }) }, ["stores.gatepass.scan"]);
    const user = userEvent.setup();
    renderWithRouter(<StoresGate />);
    expect(await screen.findByTestId("gate-no-camera")).toHaveTextContent("The camera did not open. Type the number instead.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByLabelText("Type last 4")).toHaveAccessibleDescription("The last 4 digits of the pass no., like 0007 in MGP2611100007.");
    await user.type(screen.getByLabelText("Type last 4"), "0007");
    const card = await screen.findByTestId("gate-pass");
    expect(card).toHaveTextContent("To" + "Sharma Electricals");
    expect(card).toHaveTextContent("From" + "Central store");
    expect(card).toHaveTextContent("Raised by" + "Keeper");
    expect(within(card).getByRole("button", { name: "Let out" })).toBeInTheDocument();
  });

  it("Gate passes: chips with counts, a row opens its drawer (items, the gate's scans, Print pass); New pass is a drawer with labels above its boxes", async () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    mock({
      "GET /stores/gate-passes": ok({ passes: [
        pass(),
        pass({ id: "gp8", passNo: "MGP2611100008", status: "overdue", party: "Calib Labs", lines: [{ itemId: "i2", itemCode: "BP-1", itemName: "BP monitor", baseUom: "piece", qty: 1, out: 1, back: 0 }],
          scans: [{ kind: "exit", by: person("g9", "Guard Singh"), at: "2026-11-10T08:00:00.000Z", recordedAt: "2026-11-10T08:00:00.000Z", flag: null, reason: null, lines: [] }] }),
        pass({ id: "gp9", passNo: "MGP2611100009", status: "out", dueBack: today, party: "Oxy Refills" }),
        pass({ id: "gp6", passNo: "MGP2611100006", kind: "non_returnable", purpose: null, dueBack: null, status: "out", party: "Scrap dealer" }),
      ] }),
      "GET /stores/gate-passes/gp8/print": ok(null),
      "GET /stores/gate-passes/form": ok({ stores: [{ id: "g1", code: "GEN-MAIN", name: "Central store" }], sources: [] }),
    }, ["stores.gatepass.raise"]);
    const user = userEvent.setup();
    renderWithRouter(<StoresPasses />);
    const rows = await screen.findAllByTestId(/^pass-gp\d$/);
    expect(rows[0]).toHaveAttribute("data-testid", "pass-gp8"); // overdue first
    expect(screen.getByTestId("pass-chip-out")).toHaveTextContent(/Out now\s*3/);
    expect(screen.getByTestId("pass-chip-dueToday")).toHaveTextContent(/Due back today\s*1/);
    expect(screen.getByTestId("pass-chip-overdue")).toHaveTextContent(/Overdue\s*1/);
    expect(screen.getByTestId("pass-chip-nonReturnable")).toHaveTextContent(/Non-returnable\s*1/);
    await user.click(screen.getByTestId("pass-chip-overdue"));
    expect(screen.getAllByTestId(/^pass-gp\d$/).map((r) => r.getAttribute("data-testid"))).toEqual(["pass-gp8"]);
    await user.click(screen.getByTestId("pass-gp8"));
    const drawer = await screen.findByTestId("pass-drawer");
    expect(within(drawer).getByTestId("pass-scans")).toHaveTextContent("Let out · Guard Singh");
    expect(within(drawer).getByRole("button", { name: "Print pass" })).toBeInTheDocument();
    expect(within(drawer).queryByRole("button", { name: "Close pass" })).toBeNull(); // out: it can no longer be closed
    await user.click(screen.getByRole("button", { name: "New pass" }));
    const form = await screen.findByTestId("stores-new-pass");
    expect(screen.queryByTestId("pass-drawer")).toBeNull();
    for (const name of ["From", "To whom", "Due back"]) {
      const box = within(form).getByLabelText(name);
      expect(box.closest("label")?.firstChild?.textContent).toBe(name); // the label's words come first, above the box
    }
    expect(within(form).getByRole("radiogroup", { name: "Purpose" })).toBeInTheDocument();
    expect(within(form).getByRole("searchbox", { name: "Add an item" })).toBeInTheDocument();
  });
});

describe("a request's own page", () => {
  it("tells the request with the Requests drawer's courier timeline and lines, then every step in full; the full number once", async () => {
    const tk = ticket({ status: "issued", stage: "to_receive", custody: { holder: person("p1", "Ramesh"), legs: 1, lastCustodian: person("p1", "Ramesh") },
      lines: ticket().lines.map((l) => ({ ...l, qtyIssued: l.lineIdx === 0 ? 8 : 4 })) });
    mock({
      "GET /stores/tickets/t21": ok({ ticket: tk, timeline: { indentId: "t21", indentNo: tk.indentNo, steps: [
        { step: "raise", who: { id: "n2", name: "Sister Mary", roles: [] }, from: null, to: null, at: ago(60), minutes: null, forHod: false, note: null, lines: [] },
        { step: "approve", who: { id: "h2", name: "Dr Rao", roles: [] }, from: null, to: null, at: ago(50), minutes: 10, forHod: false, note: null, lines: [] },
        { step: "issue", who: { id: "k1", name: "Keeper", roles: [] }, from: null, to: null, at: ago(30), minutes: 20, forHod: false, note: null, lines: [] },
        { step: "take", who: { id: "p1", name: "Ramesh", roles: [] }, from: null, to: null, at: ago(12), minutes: 18, forHod: false, note: "from Keeper", lines: [] },
      ] } }),
    });
    renderWithRouter(<StoresTicketTimeline indentId="t21" />);
    expect(await screen.findByTestId("timeline-stage")).toHaveTextContent("On the way");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Request 0021");
    const courier = await screen.findByTestId("courier");
    expect(within(courier).getByTestId("courier-packed")).toHaveTextContent("Picked and packed");
    expect(within(courier).getByTestId("courier-porter")).toHaveTextContent("Keeper → Ramesh · QR scanned");
    expect(within(courier).getByTestId("courier-onTheWay")).toHaveTextContent("Ramesh has it · 12 min so far");
    expect(within(courier).getByTestId("courier-onTheWay")).toHaveAttribute("data-state", "now");
    expect(screen.getByTestId("asked-sent")).toHaveTextContent("Hand sanitiser 500 ml sent short: 8 of 12.");
    expect(within(screen.getByTestId("every-step")).getByTestId("step-take")).toHaveTextContent("Taken by porter");
    expect(screen.getAllByText(/MIN2612070021/)).toHaveLength(1);
  });
});
