import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18next from "i18next";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { StoresShelf } from "./stores-shelf";
import { StoresReceive } from "./stores-arriving";
import { StoresApprove } from "./stores-approve";
import { StoresTopUp } from "./stores-topup";
import { StoresServices } from "./stores-services";
import { StoresDesk } from "./stores-desk";
import { STORES_TOURS } from "../components/stores/stores-guide-data";
import { unitWord } from "./stores-ward-kit";
import type { WireShelfView, WireTicket, WireTopUpProposal } from "@hmis/contracts";

/**
 * #1154 phase 2, slice R6 — the ward and department screens in the board's Shelf.dc.html look: My shelf, Arriving, Ask for
 * stock, Service to confirm and To approve. Each screen's states (loading words aside: list, empty, refused), its acts
 * (the same server calls as before), and its permission gates (the server's answer and the shelf's `may.work`).
 */
type Call = { method: string; path: string; query: string; body: unknown };
type Perms = { hospital: string[]; scoped: { department: Record<string, string[]>; floor: Record<string, string[]> } };
const INCHARGE: Perms = { hospital: [], scoped: { department: { d1: ["stores.shelf.read", "stores.shelf.work", "stores.ses.confirm"] }, floor: {} } };
const READER: Perms = { hospital: [], scoped: { department: { d1: ["stores.shelf.read"] }, floor: {} } };
const HOD: Perms = { hospital: [], scoped: { department: { d1: ["stores.indents.approve", "stores.shelf.read"] }, floor: {} } };

type Route = { status?: number; body: unknown } | ((c: Call) => { status?: number; body: unknown });
function mock(routes: Record<string, Route>, perms: Perms = INCHARGE): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const [path, query = ""] = raw.replace(/^.*\/api/, "").split("?") as [string, string?];
    const method = init?.method ?? "GET";
    const call: Call = { method, path, query, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown };
    calls.push(call);
    const json = (b: unknown, status = 200): Response => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: perms });
    const hit = routes[`${method} ${path}`];
    if (hit === undefined) return json({ statusCode: 404, message: "nf" }, 404);
    const r = typeof hit === "function" ? hit(call) : hit;
    return json(r.body, r.status ?? 200);
  }));
  return calls;
}
const posted = (calls: Call[], path: string): Call | undefined => calls.find((c) => c.method === "POST" && c.path === path);
const refusal = (status: number, code: string): { status: number; body: unknown } => ({ status, body: { statusCode: status, code, message: code } });

const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
const item = (itemId: string, name: string, trackMode: "shelf" | "expensed" | "durable" | "tagged", onHand: number, status: "ok" | "low" | "out", extra: object = {}) => ({
  itemId, code: `C-${itemId}`, name, baseUom: "piece", trackMode, onHand, status, par: { minBase: 5, reorderBase: 10, maxBase: 30 },
  lastCheckAt: ago(60 * 24 * 3), usePerDay30: 1, usePerOpdVisit: null, usePerBedDay: null, ...extra,
});
const SHELF: WireShelfView = {
  shelf: { id: "s1", code: "4B-SH1", name: "Ward 4B shelf", kind: "shelf", parentId: "f4", departmentId: "d1", suppliedBy: "g1", custodianRoles: [], departmentCode: "MED", departmentName: "Medicine ward 4B", floorName: "4th floor" },
  items: [
    item("i1", "Examination gloves, nitrile, powder free (box of 100)", "shelf", 2, "low", { baseUom: "box" }),
    item("i2", "Biomedical waste bag, blue", "shelf", 0, "out"),
    item("i3", "Indoor case sheet pad", "shelf", 14, "ok", { baseUom: "pad", lastCheckAt: null }),
    item("i4", "Hand sanitiser 500 ml", "expensed", 0, "out", { par: null }),
    item("i5", "Dustbin 20 L, pedal", "durable", 6, "ok", { par: null }),
  ] as WireShelfView["items"],
  arriving: [{ transferId: "tr9", fromName: "Central store", issuedAt: ago(6), lines: [{ lineId: "l1", itemId: "i1", name: "Examination gloves", qty: 10 }] }],
  may: { work: true },
};

const ticket = (over: Partial<WireTicket> = {}): WireTicket => ({
  id: "t19", indentNo: "MIN2612100019", status: "issued", stage: "to_receive", priority: "routine", channel: "phone",
  neededBy: null, deliverTo: null, emergencyReason: null, night: false,
  department: { id: "d1", code: "MED", name: "Medicine ward 4B" }, shelf: { id: "s1", code: "4B-SH1", name: "Ward 4B shelf" },
  source: { id: "g1", code: "GEN-MAIN", name: "Central store", kind: "central" },
  requestedBy: { id: "u2", name: "Sunita Kumari" }, requestedAt: ago(90), clockFrom: ago(90), origin: null,
  approval: { state: "approved", by: { id: "h", name: "Dr HOD" }, at: ago(80), forHod: false, reason: null }, review: null, claim: null,
  transfer: { id: "tr9", status: "in_transit" },
  lines: [
    { lineIdx: 0, itemId: "i1", itemCode: "GLV", itemName: "Examination gloves", baseUom: "box", qtyBase: 12, qtyApproved: 10, qtyIssued: 10 },
    { lineIdx: 1, itemId: "i3", itemCode: "PAD", itemName: "Indoor case sheet pad", baseUom: "pad", qtyBase: 5, qtyApproved: 5, qtyIssued: 5 },
  ],
  custody: { holder: { id: "p1", name: "Mohan Paswan" }, legs: 1, lastCustodian: { id: "p1", name: "Mohan Paswan" } }, delivery: null, shorts: [],
  ...over,
});
const toApprove = (over: Partial<WireTicket> = {}): WireTicket => ticket({
  id: "t21", indentNo: "MIN2612100021", status: "requested", stage: "to_approve", transfer: null, custody: null,
  approval: { state: "pending", by: null, at: null, forHod: false, reason: null },
  lines: [
    { lineIdx: 0, itemId: "i1", itemCode: "GLV", itemName: "Examination gloves", baseUom: "box", qtyBase: 20, qtyApproved: null, qtyIssued: null },
    { lineIdx: 1, itemId: "i2", itemCode: "BAG", itemName: "Biomedical waste bag, blue", baseUom: "piece", qtyBase: 50, qtyApproved: null, qtyIssued: null },
  ],
  ...over,
});

const CSS = join(__dirname, "stores-ward.css");
const css = (): string => (existsSync(CSS) ? readFileSync(CSS, "utf8") : "");

beforeEach(() => { setToken("t"); window.innerWidth = 390; });
afterEach(async () => { vi.unstubAllGlobals(); vi.restoreAllMocks(); await act(async () => { await i18next.changeLanguage("en"); }); });

describe("My shelf (the board's Shelf.dc.html)", () => {
  it("title and department · floor, the Arriving now card, chips with counts, full names, quantity with unit, one pill and one action per row", async () => {
    mock({
      "GET /stores/shelves/s1": { body: SHELF },
      "GET /stores/tickets/to-receive": { body: { tickets: [ticket()] } },
      "GET /stores/shelves/s1/tickets": { body: { tickets: [toApprove({ lines: [{ lineIdx: 0, itemId: "i2", itemCode: "BAG", itemName: "Biomedical waste bag, blue", baseUom: "piece", qtyBase: 50, qtyApproved: null, qtyIssued: null }] })] } },
    });
    renderWithRouter(<StoresShelf shelfId="s1" />);
    await screen.findByTestId("shelf-row-i1");
    expect(screen.getByRole("heading", { level: 1, name: "My shelf" })).toBeInTheDocument();
    expect(screen.getByText("Medicine ward 4B · 4th floor")).toBeInTheDocument();

    // Arriving now: the request, the porter on the way, the minutes since it left the store; Receive opens the counted receive.
    const card = screen.getByTestId("shelf-arriving-tr9");
    expect(card).toHaveTextContent("Arriving now");
    await waitFor(() => expect(card).toHaveTextContent("Request 0019 · Mohan Paswan on the way · 6 min"));
    expect(within(card).getByRole("link", { name: "Receive" })).toHaveAttribute("href", "/stores/receive?transfer=tr9");

    // Chips with live counts (Count due: the pad was never counted; the rest were counted 3 days ago).
    expect(screen.getByTestId("chip-all")).toHaveTextContent("All 5");
    expect(screen.getByTestId("chip-low")).toHaveTextContent("Low 1");
    expect(screen.getByTestId("chip-out")).toHaveTextContent("Out 1");
    expect(screen.getByTestId("chip-due")).toHaveTextContent("Count due 1");
    expect(screen.getByTestId("chip-low")).toHaveClass("gd");
    expect(screen.getByTestId("chip-out")).toHaveClass("rd");

    // The full name is drawn whole (it wraps, never an ellipsis), the quantity with its unit, the state as a word.
    const gloves = screen.getByTestId("shelf-row-i1");
    expect(within(gloves).getByText("Examination gloves, nitrile, powder free (box of 100)").getAttribute("style")).toBeNull();
    expect(gloves).toHaveTextContent(/2\s?boxes/);
    expect(within(gloves).getByText("Low")).toHaveClass("swd-pill", "gd");
    expect(within(gloves).getByRole("button", { name: "Used" })).toBeEnabled();
    expect(within(screen.getByTestId("shelf-row-i3")).getByText("OK")).toHaveClass("on");
    expect(screen.getByTestId("shelf-row-i3")).toHaveTextContent(/14\s?pads/);
    // Out and already on an open request: "Asked", and Used stays a ghost (nothing on hand to use).
    const bag = screen.getByTestId("shelf-row-i2");
    await waitFor(() => expect(within(bag).getByText("Asked")).toBeInTheDocument());
    expect(within(bag).getByRole("button", { name: "Used" })).toBeDisabled();
    expect(within(bag).getByRole("button", { name: "Used" })).toHaveClass("ghost");
    // Used straight away: a dash, the grey word, and Ask; a durable item: Count only, and Count.
    const san = screen.getByTestId("shelf-row-i4");
    expect(within(san).getByText("Used straight away")).toBeInTheDocument();
    expect(within(san).getByRole("button", { name: "Ask" })).toBeInTheDocument();
    const bin = screen.getByTestId("shelf-row-i5");
    expect(within(bin).getByText("Count only")).toBeInTheDocument();
    expect(within(bin).getByRole("button", { name: "Count" })).toBeInTheDocument();
    for (const row of screen.getAllByTestId(/^shelf-row-/)) expect(within(row).getAllByRole("button")).toHaveLength(1);

    // The big Ask for stock sits outside the clipped list, pinned above the agent (sticky; the list root clips sideways).
    expect(screen.getByTestId("shelf-ask")).toHaveTextContent("Ask for stock");
    expect(screen.getByTestId("stores-shelf").contains(screen.getByTestId("shelf-ask"))).toBe(false);
    expect(css()).toMatch(/\.swd-askbar\s*\{[^}]*position:\s*sticky/);
    expect(css()).toMatch(/\.swd \.swd-row \.nm\s*\{[^}]*white-space:\s*normal/);
  });

  it("chips and the search filter the rows; nothing matching says so", async () => {
    mock({ "GET /stores/shelves/s1": { body: { ...SHELF, arriving: [] } } });
    const user = userEvent.setup();
    renderWithRouter(<StoresShelf shelfId="s1" />);
    await screen.findByTestId("shelf-row-i1");
    await user.click(screen.getByTestId("chip-low"));
    expect(screen.getAllByTestId(/^shelf-row-/).map((r) => r.dataset.testid)).toEqual(["shelf-row-i1"]);
    await user.click(screen.getByTestId("chip-due"));
    expect(screen.getAllByTestId(/^shelf-row-/).map((r) => r.dataset.testid)).toEqual(["shelf-row-i3"]);
    await user.click(screen.getByTestId("chip-all"));
    await user.type(screen.getByTestId("shelf-search"), "dustbin");
    expect(screen.getAllByTestId(/^shelf-row-/).map((r) => r.dataset.testid)).toEqual(["shelf-row-i5"]);
    expect(screen.getByTestId("chip-all")).toHaveTextContent("All 1");
    await user.clear(screen.getByTestId("shelf-search"));
    await user.type(screen.getByTestId("shelf-search"), "oxygen");
    expect(screen.getByText("No item matches")).toBeInTheDocument();
  });

  it("Used: how many with − n +, then Used posts that quantity; Undo takes it back", async () => {
    const calls = mock({
      "GET /stores/shelves/s1": { body: SHELF },
      "POST /stores/shelves/s1/use": { body: { ledgerEntryIds: ["r1"] } },
      "POST /stores/shelves/s1/undo": { body: { ledgerEntryId: "r2" } },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresShelf shelfId="s1" />);
    await user.click(within(await screen.findByTestId("shelf-row-i3")).getByRole("button", { name: "Used" }));
    const sheet = await screen.findByTestId("shelf-used-sheet");
    expect(within(sheet).getByText("How many did you use?")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "+" }));
    expect(within(sheet).getByRole("textbox", { name: "Quantity" })).toHaveValue("2");
    await user.click(within(sheet).getByRole("button", { name: "Used" }));
    await waitFor(() => expect(posted(calls, "/stores/shelves/s1/use")?.body).toEqual({ itemId: "i3", qty: 2 }));
    expect(await within(sheet).findByText("Saved")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(posted(calls, "/stores/shelves/s1/undo")?.body).toEqual({ rowId: "r1", reason: "undone in the sheet" }));
    expect(await within(sheet).findByText("Undone")).toBeInTheDocument();
  });

  it("Count on a durable row saves that one item's count; Count the shelf asks every counted item, labels above the boxes with units", async () => {
    const calls = mock({ "GET /stores/shelves/s1": { body: SHELF }, "POST /stores/shelves/s1/check": { body: { checkId: "c1", overBook: [] } } });
    const user = userEvent.setup();
    renderWithRouter(<StoresShelf shelfId="s1" />);
    await user.click(within(await screen.findByTestId("shelf-row-i5")).getByRole("button", { name: "Count" }));
    let sheet = await screen.findByTestId("shelf-count-sheet");
    expect(within(sheet).getByText("On the shelf now")).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Save count" })).toBeDisabled();
    await user.type(within(sheet).getByRole("textbox", { name: "Counted · Dustbin 20 L, pedal" }), "5");
    await user.click(within(sheet).getByRole("button", { name: "Save count" }));
    await waitFor(() => expect(posted(calls, "/stores/shelves/s1/check")?.body).toEqual({ lines: [{ itemId: "i5", counted: 5 }] }));
    expect(await screen.findByText("Count saved")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Count the shelf" }));
    sheet = await screen.findByTestId("shelf-count-sheet");
    // Every item that is counted (not the one used straight away), each with its unit.
    expect(within(sheet).getAllByRole("textbox")).toHaveLength(4);
    expect(within(sheet).queryByRole("textbox", { name: /Hand sanitiser/ })).toBeNull();
    expect(within(sheet).getByText("pads")).toBeInTheDocument();
  });

  it("Ask on an item used straight away opens Ask for stock with it ticked; Send raises the shelf's request and names it", async () => {
    const calls = mock({
      "GET /stores/shelves/s1": { body: SHELF },
      "GET /stores/planner/topup": { body: [] },
      "GET /stores/shelves/s1/reorder": { body: { lines: [{ itemId: "i1", code: "GLV", name: "Examination gloves, nitrile, powder free (box of 100)", onHand: 2, proposed: 28, packUom: "box", packSize: 1 }] } },
      "GET /stores/shelves/s1/open-ticket": { body: { ticket: null } },
      "POST /stores/shelves/s1/tickets": { body: toApprove({ id: "t30", indentNo: "MIN2612100030" }) },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresShelf shelfId="s1" />);
    await user.click(within(await screen.findByTestId("shelf-row-i4")).getByRole("button", { name: "Ask" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Ask for stock" })).toBeInTheDocument();
    const gloves = await screen.findByTestId("topup-line-i1");
    expect(gloves).toHaveTextContent("usual 30");
    expect(gloves).toHaveTextContent("2 left; this fills the shelf to 30");
    expect(within(screen.getByTestId("topup-line-i4")).getByRole("checkbox")).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(posted(calls, "/stores/shelves/s1/tickets")?.body).toEqual({
      lines: [{ itemId: "i1", qtyBase: 28 }, { itemId: "i4", qtyBase: 1 }], priority: "routine", emergencyReason: null, channel: "phone",
    }));
    const sent = await screen.findByTestId("shelf-sent");
    expect(within(sent).getByRole("link", { name: "Request 0030" })).toHaveAttribute("href", "/stores/tickets/t30");
  });

  it("a reader without the shelf's work grant (may.work false) sees the shelf and no act: no Used, Count, Ask or Ask for stock", async () => {
    mock({ "GET /stores/shelves/s1": { body: { ...SHELF, may: { work: false } } } }, READER);
    renderWithRouter(<StoresShelf shelfId="s1" />);
    const rows = await screen.findAllByTestId(/^shelf-row-/);
    for (const row of rows) expect(within(row).queryByRole("button")).toBeNull();
    expect(screen.queryByTestId("shelf-ask")).toBeNull();
    expect(within(screen.getByTestId("shelf-arriving-tr9")).queryByRole("link", { name: "Receive" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Count the shelf" })).toBeNull();
  });

  it("in Hindi: the title, chips, pills and units read in Hindi", async () => {
    await act(async () => { await i18next.changeLanguage("hi"); });
    mock({ "GET /stores/shelves/s1": { body: { ...SHELF, arriving: [] } } });
    renderWithRouter(<StoresShelf shelfId="s1" />);
    await screen.findByTestId("shelf-row-i1");
    expect(screen.getByRole("heading", { level: 1, name: "मेरी शेल्फ़" })).toBeInTheDocument();
    expect(screen.getByTestId("chip-due")).toHaveTextContent("गिनती बाकी 1");
    expect(within(screen.getByTestId("shelf-row-i1")).getByText("कम")).toBeInTheDocument();
    expect(screen.getByTestId("shelf-ask")).toHaveTextContent("स्टॉक माँगें");
  });

  it("a department person's /stores is My shelf when they have one shelf, and lists their shelves when they have several", async () => {
    const one = { shelves: [SHELF.shelf] };
    mock({ "GET /stores/my-shelves": { body: one }, "GET /stores/shelves/s1": { body: SHELF } });
    const a = renderWithRouter(<StoresDesk />);
    expect(await screen.findByTestId("shelf-row-i1")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "My shelf" })).toBeInTheDocument();
    a.unmount();

    vi.unstubAllGlobals();
    mock({ "GET /stores/my-shelves": { body: { shelves: [SHELF.shelf, { ...SHELF.shelf, id: "s2", name: "Ward 4B night shelf", floorName: "4th floor, night" }] } } });
    renderWithRouter(<StoresDesk />);
    expect(await screen.findByRole("link", { name: /Medicine ward 4B · 4th floor, night/ })).toHaveAttribute("href", "/stores/shelf/s2");
    const list = screen.getByTestId("stores-my-shelves");
    expect(list.querySelector('[data-tour="stores-my-shelves"]')).not.toBeNull();
  });

  it("the ward's walkthrough points at My shelf's own parts: the list, Ask for stock, Arriving now", async () => {
    const ids = STORES_TOURS.ward.steps.map((s) => s.targets[0]);
    expect(ids.slice(0, 3)).toEqual(["shelf-list", "shelf-ask", "shelf-arriving"]);
    mock({ "GET /stores/shelves/s1": { body: SHELF } });
    renderWithRouter(<StoresShelf shelfId="s1" />);
    await screen.findByTestId("shelf-row-i1");
    for (const id of ids.slice(0, 3)) expect(document.querySelector(`[data-tour="${id}"]`)).not.toBeNull();
  });
});

describe("Arriving (what is coming to my shelf)", () => {
  const second = ticket({ id: "t22", indentNo: "MIN2612100022", transfer: { id: "tr22", status: "in_transit" }, custody: { holder: { id: "k1", name: "Ramesh" }, legs: 0, lastCustodian: { id: "k1", name: "Ramesh" } } });

  it("one card per request: number, items, the porter and minutes on the way; Receive opens asked · sent · received; a shortfall is said in a sentence", async () => {
    const calls = mock({
      "GET /stores/tickets/to-receive": { body: { tickets: [ticket(), second] } },
      "GET /stores/my-shelves": { body: { shelves: [SHELF.shelf] } },
      "GET /stores/shelves/s1": { body: SHELF },
      "POST /stores/tickets/t19/deliver": { body: { ticket: ticket({ stage: "delivered" }), duplicate: false, flag: null } },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresReceive />);
    const card = await screen.findByTestId("receive-t19");
    expect(screen.getByRole("heading", { level: 1, name: "Arriving" })).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Request 0019" })).toHaveAttribute("href", "/stores/tickets/t19");
    expect(card).toHaveTextContent("Examination gloves × 10, Indoor case sheet pad × 5");
    expect(within(card).getByText("Mohan Paswan on the way")).toHaveClass("swd-pill", "gd");
    await waitFor(() => expect(within(card).getByText("6 min")).toBeInTheDocument());
    // Still at the store (no leg yet): packed, and the minutes since it was asked.
    expect(within(screen.getByTestId("receive-t22")).getByText("Packed at the store")).toBeInTheDocument();
    expect(within(screen.getByTestId("receive-t22")).getByText("asked 1 h 30 min ago")).toBeInTheDocument();
    // Two requests: none open until tapped.
    expect(within(card).queryByTestId("receive-head")).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Receive" }));
    expect(within(card).getByTestId("receive-head")).toHaveTextContent(/Item.*Asked.*Sent.*Received/);
    const gloves = within(card).getByTestId("receive-line-0");
    expect(gloves).toHaveTextContent("Examination gloves");
    expect(within(gloves).getByRole("spinbutton")).toHaveValue(10);
    await user.click(within(gloves).getByRole("button", { name: "One less · Examination gloves" }));
    await user.click(within(gloves).getByRole("button", { name: "One less · Examination gloves" }));
    expect(within(card).getByTestId("receive-sentence")).toHaveTextContent("Examination gloves: 2 boxes did not come. It stays on the porter's record and the store manager follows it up.");
    await user.click(within(card).getByRole("radio", { name: "Damaged" }));
    expect(within(card).getByTestId("receive-sentence")).toHaveTextContent("came damaged");
    await user.click(within(card).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(posted(calls, "/stores/tickets/t19/deliver")?.body).toMatchObject({ lines: [{ lineIdx: 0, accepted: 8, damaged: 2 }, { lineIdx: 1, accepted: 5 }] }));
    expect(await within(card).findByText("Received. It is on your shelf now.")).toBeInTheDocument();
  });

  it("the search finds a request by its last four digits, an item or the porter", async () => {
    mock({ "GET /stores/tickets/to-receive": { body: { tickets: [ticket(), second] } } });
    const user = userEvent.setup();
    renderWithRouter(<StoresReceive />);
    await screen.findByTestId("receive-t19");
    await user.type(screen.getByTestId("arriving-search"), "0022");
    expect(screen.queryByTestId("receive-t19")).toBeNull();
    expect(screen.getByTestId("receive-t22")).toBeInTheDocument();
    await user.clear(screen.getByTestId("arriving-search"));
    await user.type(screen.getByTestId("arriving-search"), "mohan");
    expect(screen.getByTestId("receive-t19")).toBeInTheDocument();
    expect(screen.queryByTestId("receive-t22")).toBeNull();
  });

  it("nothing on its way names the next act; a refused receipt says why in words", async () => {
    mock({ "GET /stores/tickets/to-receive": { body: { tickets: [] } } });
    const a = renderWithRouter(<StoresReceive />);
    expect(await screen.findByText("Nothing to receive")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ask for stock" })).toHaveAttribute("href", "/stores/topup");
    a.unmount();

    vi.unstubAllGlobals();
    mock({ "GET /stores/tickets/to-receive": { body: { tickets: [ticket()] } }, "POST /stores/tickets/t19/deliver": refusal(403, "you_carried_it") });
    const user = userEvent.setup();
    renderWithRouter(<StoresReceive />);
    await user.click(within(await screen.findByTestId("receive-t19")).getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("You carried it")).toBeInTheDocument();
  });
});

describe("Ask for stock (/stores/topup)", () => {
  const PROPOSAL: WireTopUpProposal = {
    departmentId: "d1", departmentName: "Medicine ward 4B", runOut: { count: 2, days: 2, urgent: false },
    sections: [{
      draftId: "dr1", shelfId: "s1", shelfName: "Ward 4B shelf", status: "open", budget: null,
      lines: [
        { itemId: "i1", code: "GLV", name: "Examination gloves", qty: 28, onHand: 2, onWay: 10, usePerDay: 6, word: "runs_out_soon", words: ["Runs out soon", "जल्द खत्म"],
          why: ["uses 6 a day, 2 left", "रोज़ 6, बचे 2"], urgent: false, learningWeeks: null, forecastId: "f1", warningId: "w1" },
        { itemId: "i2", code: "BAG", name: "Biomedical waste bag, blue", qty: 40, onHand: 0, onWay: 0, usePerDay: 4, word: "low", words: ["Low", "कम"],
          why: ["uses 4 a day, 0 left", "रोज़ 4, बचे 0"], urgent: false, learningWeeks: null, forecastId: "f2", warningId: "w2" },
      ],
    }],
    slow: [],
  };

  it("the planner's lines as a checklist with on hand, usual, why and on the way; unticking one sends the rest as the shelf's own request", async () => {
    const calls = mock({
      "GET /stores/planner/topup": { body: [PROPOSAL] },
      "GET /stores/my-shelves": { body: { shelves: [SHELF.shelf] } },
      "GET /stores/shelves/s1": { body: SHELF },
      "POST /stores/shelves/s1/tickets": { body: toApprove({ id: "t31", indentNo: "MIN2612100031" }) },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresTopUp />);
    const gloves = await screen.findByTestId("topup-line-i1");
    expect(gloves).toHaveTextContent("Runs out soon");
    await waitFor(() => expect(gloves).toHaveTextContent("usual 30"));
    expect(gloves).toHaveTextContent("uses 6 a day, 2 left");
    expect(gloves).toHaveTextContent("10 already on the way");
    expect(screen.getByText("2 run out in 2 days")).toBeInTheDocument();
    // The planner's section covers shelf s1, so there is no second ask for the same shelf.
    expect(screen.queryByTestId("ask-shelf-s1")).toBeNull();
    await user.click(within(screen.getByTestId("topup-line-i2")).getByRole("checkbox"));
    expect(screen.getByText("This goes as your own request; the planner's suggestion stays until the stock arrives.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(posted(calls, "/stores/shelves/s1/tickets")?.body).toEqual({ lines: [{ itemId: "i1", qtyBase: 28 }], priority: "routine", emergencyReason: null, channel: "phone" }));
    expect(posted(calls, "/stores/planner/drafts/dr1/send")).toBeUndefined();
    expect(await screen.findByText("Sent")).toBeInTheDocument();
  });

  it("Add another item searches the Stores items and adds it ticked; a name not in the list goes to the store as a new-item request", async () => {
    const calls = mock({
      "GET /stores/planner/topup": { body: [] },
      "GET /stores/my-shelves": { body: { shelves: [SHELF.shelf] } },
      "GET /stores/shelves/s1": { body: SHELF },
      "GET /stores/shelves/s1/reorder": { body: { lines: [] } },
      "GET /stores/shelves/s1/open-ticket": { body: { ticket: null } },
      "GET /stores/search": (c) => ({ body: { items: decodeURIComponent(c.query).includes("ther") ? [{ id: "i9", code: "THM", name: "Digital thermometer", baseUom: "piece", trackMode: "tagged" }] : [] } }),
      "POST /stores/shelves/s1/requests": { body: { requestId: "r1" } },
      "POST /stores/shelves/s1/tickets": { body: toApprove({ id: "t32", indentNo: "MIN2612100032" }) },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresTopUp />);
    const ask = await screen.findByTestId("ask-shelf-s1");
    expect(await within(ask).findByText("Nothing is below the usual stock. Add an item below if you need one.")).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "Send" })).toBeDisabled();
    await user.type(within(ask).getByRole("searchbox", { name: "Search items" }), "ther");
    await user.click(await within(ask).findByRole("button", { name: /Digital thermometer/ }));
    expect(within(screen.getByTestId("topup-line-i9")).getByRole("checkbox")).toBeChecked();
    await user.type(within(ask).getByRole("searchbox", { name: "Search items" }), "oxygen key");
    await user.click(await within(ask).findByRole("button", { name: "Ask the store to add it" }));
    await waitFor(() => expect(posted(calls, "/stores/shelves/s1/requests")?.body).toMatchObject({ name: "oxygen key" }));
    await user.click(within(ask).getByRole("radio", { name: "Emergency" }));
    await user.click(within(ask).getByRole("button", { name: "Send" }));
    expect(await within(ask).findByText("Reason needed")).toBeInTheDocument();
    await user.type(within(ask).getByRole("textbox", { name: "Reason" }), "Fever ward opened");
    await user.click(within(ask).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(posted(calls, "/stores/shelves/s1/tickets")?.body).toEqual({ lines: [{ itemId: "i9", qtyBase: 1 }], priority: "emergency", emergencyReason: "Fever ward opened", channel: "phone" }));
  });

  it("a send refused at the shelf's department names who to ask", async () => {
    mock({
      "GET /stores/planner/topup": { body: [PROPOSAL] },
      "POST /stores/planner/drafts/dr1/send": refusal(403, "not_permitted"),
      "GET /stores/who-to-ask": { body: { department: { id: "d1", name: "Medicine ward 4B" }, ask: [{ id: "h", name: "Dr Anil Sinha" }] } },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresTopUp />);
    await user.click(await screen.findByRole("button", { name: "Send" }));
    const refused = await screen.findByTestId("topup-refused");
    await waitFor(() => expect(refused).toHaveTextContent("Ask Dr Anil Sinha · Medicine ward 4B"));
  });
});

describe("To approve (the HOD's phone)", () => {
  it("one card per request: ward, items, urgency, who asked; Approve in one tap sends what was asked; Change amounts lowers a line", async () => {
    const calls = mock({
      "GET /stores/tickets/to-approve": { body: { tickets: [toApprove(), toApprove({ id: "t23", indentNo: "MIN2612100023", priority: "emergency", emergencyReason: "Spill in ICU", department: { id: "d1", code: "ICU", name: "ICU" } })] } },
      "POST /stores/tickets/t23/approve": { body: toApprove({ id: "t23", stage: "to_pick" }) },
      "POST /stores/tickets/t21/approve": { body: toApprove({ stage: "to_pick" }) },
    }, HOD);
    const user = userEvent.setup();
    renderWithRouter(<StoresApprove />);
    await screen.findByTestId("approve-t21");
    expect(screen.getByRole("heading", { level: 1, name: "To approve" })).toBeInTheDocument();
    expect(screen.getByText("2 requests waiting")).toBeInTheDocument();
    // Emergencies first.
    const cards = screen.getAllByTestId(/^approve-t/);
    expect(cards[0]).toHaveAttribute("data-testid", "approve-t23");
    const icu = cards[0]!;
    expect(within(icu).getByText("Emergency")).toHaveClass("rd");
    expect(icu).toHaveTextContent("ICU");
    expect(icu).toHaveTextContent("Spill in ICU");
    expect(icu).toHaveTextContent("Examination gloves × 20, Biomedical waste bag, blue × 50");
    expect(icu).toHaveTextContent("By Sunita Kumari · 2 items");
    await user.click(within(icu).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posted(calls, "/stores/tickets/t23/approve")?.body).toEqual({ lines: [{ lineIdx: 0, qtyBase: 20 }, { lineIdx: 1, qtyBase: 50 }] }));

    const ward = screen.getByTestId("approve-t21");
    await user.click(within(ward).getByRole("button", { name: "Change amounts" }));
    const bag = within(ward).getByRole("spinbutton", { name: "Approve · Biomedical waste bag, blue" });
    await user.clear(bag);
    await user.type(bag, "30");
    expect(ward).toHaveTextContent("Biomedical waste bag, blue × 30");
    await user.click(within(ward).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posted(calls, "/stores/tickets/t21/approve")?.body).toEqual({ lines: [{ lineIdx: 0, qtyBase: 20 }, { lineIdx: 1, qtyBase: 30 }] }));
  });

  it("the Urgent chip and the search narrow the list", async () => {
    mock({ "GET /stores/tickets/to-approve": { body: { tickets: [toApprove(), toApprove({ id: "t24", indentNo: "MIN2612100024", priority: "urgent", department: { id: "d2", code: "OT", name: "Operation theatre" } })] } } }, HOD);
    const user = userEvent.setup();
    renderWithRouter(<StoresApprove />);
    await screen.findByTestId("approve-t21");
    expect(screen.getByTestId("chip-urgent")).toHaveTextContent("Urgent 1");
    await user.click(screen.getByTestId("chip-urgent"));
    expect(screen.getAllByTestId(/^approve-t/).map((c) => c.dataset.testid)).toEqual(["approve-t24"]);
    await user.click(screen.getByTestId("chip-all"));
    await user.type(screen.getByTestId("approve-search"), "0021");
    expect(screen.getAllByTestId(/^approve-t/).map((c) => c.dataset.testid)).toEqual(["approve-t21"]);
  });

  it("the server's department rule stands: a refused approval reads 'Not your department'; nothing waiting names where to go", async () => {
    mock({ "GET /stores/tickets/to-approve": { body: { tickets: [toApprove()] } }, "POST /stores/tickets/t21/approve": refusal(403, "not_permitted") }, HOD);
    const user = userEvent.setup();
    const a = renderWithRouter(<StoresApprove />);
    await user.click(within(await screen.findByTestId("approve-t21")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Not your department")).toBeInTheDocument();
    a.unmount();

    vi.unstubAllGlobals();
    mock({ "GET /stores/tickets/to-approve": { body: { tickets: [] } } }, HOD);
    renderWithRouter(<StoresApprove />);
    expect(await screen.findByText("Nothing to approve")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Stores home" })).toHaveAttribute("href", "/stores");
  });
});

describe("Service to confirm (the department's phone)", () => {
  const SERVICE = {
    purchaseOrderId: "po1", poNo: "PO2611000123", vendorName: "Shine Linen Services", department: { id: "d1", code: "MED", name: "Medicine ward 4B" },
    period: { kind: "month", key: "2026-11", start: "2026-11-01", end: "2026-11-30" }, source: "contract",
    lines: [{ itemId: "x1", itemName: "Linen washing", baseUom: "piece", qtyBase: 400 }],
  };

  it("a card says who did the work, for which month and what; it opens to Confirm, which posts the month as ordered", async () => {
    const calls = mock({
      "GET /stores/pay/services/departments": { body: [{ id: "d1", code: "MED", name: "Medicine ward 4B" }] },
      "GET /stores/pay/services": { body: [SERVICE, { ...SERVICE, purchaseOrderId: "po2", poNo: "PO2611000124", vendorName: "Pest Guard" }] },
      "GET /stores/pay/services/sheets": { body: [] },
      "POST /stores/pay/services": { body: { id: "ses1" } },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresServices />);
    const card = await screen.findByTestId("service-po1");
    expect(screen.getByRole("heading", { level: 1, name: "Service to confirm" })).toBeInTheDocument();
    expect(card).toHaveTextContent("Done by Shine Linen Services");
    expect(card).toHaveTextContent("Linen washing × 400 pieces");
    expect(within(card).queryByRole("button", { name: "Confirm" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Check" }));
    expect(within(card).getByText("What was done")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(posted(calls, "/stores/pay/services")?.body).toEqual({
      purchaseOrderId: "po1", departmentId: "d1", period: SERVICE.period, source: "contract", lines: [{ itemId: "x1", qtyBase: 400, shortReason: null }],
    }));
    expect(await within(card).findByText("Confirmed")).toBeInTheDocument();
  });

  it("Less was done: the real quantity and why in one line (Confirm waits for the why)", async () => {
    const calls = mock({
      "GET /stores/pay/services/departments": { body: [{ id: "d1", code: "MED", name: "Medicine ward 4B" }] },
      "GET /stores/pay/services": { body: [SERVICE] },
      "GET /stores/pay/services/sheets": { body: [] },
      "POST /stores/pay/services": { body: { id: "ses1" } },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresServices />);
    const card = await screen.findByTestId("service-po1");
    // One service: it is open already.
    await user.click(within(card).getByRole("button", { name: "Less was done" }));
    const qty = within(card).getByRole("textbox", { name: "Quantity" });
    await user.clear(qty);
    await user.type(qty, "350");
    expect(within(card).getByRole("button", { name: "Confirm" })).toBeDisabled();
    await user.type(within(card).getByRole("textbox", { name: "Why short" }), "50 sheets came back unwashed");
    await user.click(within(card).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect((posted(calls, "/stores/pay/services")?.body as { lines: unknown[] }).lines).toEqual([{ itemId: "x1", qtyBase: 350, shortReason: "50 sheets came back unwashed" }]));
  });

  it("a department the server refuses reads 'Not your department'; none waiting says what comes here", async () => {
    mock({
      "GET /stores/pay/services/departments": { body: [{ id: "d1", code: "MED", name: "Medicine ward 4B" }] },
      "GET /stores/pay/services": refusal(403, "not_permitted"),
      "GET /stores/pay/services/sheets": { body: [] },
    });
    const a = renderWithRouter(<StoresServices />);
    expect(await screen.findByText("Not your department")).toBeInTheDocument();
    a.unmount();

    vi.unstubAllGlobals();
    mock({
      "GET /stores/pay/services/departments": { body: [{ id: "d1", code: "MED", name: "Medicine ward 4B" }] },
      "GET /stores/pay/services": { body: [] },
      "GET /stores/pay/services/sheets": { body: [] },
    });
    renderWithRouter(<StoresServices />);
    expect(await screen.findByText("No service to confirm")).toBeInTheDocument();
  });
});

describe("the ward kit", () => {
  it("says a unit with its number: 1 box, 2 boxes, 14 pads, 3 pairs; ml and Hindi as stored", () => {
    expect(unitWord(1, "box", "en")).toBe("box");
    expect(unitWord(2, "box", "en")).toBe("boxes");
    expect(unitWord(14, "pad", "en")).toBe("pads");
    expect(unitWord(3, "pair", "en")).toBe("pairs");
    expect(unitWord(3, "battery", "en")).toBe("batteries");
    expect(unitWord(500, "ml", "en")).toBe("ml");
    expect(unitWord(5, "pcs", "en")).toBe("pcs");
    expect(unitWord(2, "box", "hi")).toBe("box");
  });
});
