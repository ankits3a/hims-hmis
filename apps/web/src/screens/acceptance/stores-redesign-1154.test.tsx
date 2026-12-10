import { act, cleanup, screen, within } from "@testing-library/react";
import { setToken } from "../../lib/api";
import i18next from "../../lib/i18n";
import { renderWithRouter } from "../../test-utils";
import { StoresPick, StoresReceive, StoresTicketTimeline } from "../stores-tickets";
import { StoresTower } from "../stores-tower";
import type { StoresTowerLane, WireTicket, WireTowerCard, WireTowerView } from "@hmis/contracts";

/**
 * ACCEPTANCE — issue #1154, spec docs/specs/1154-stores-redesign.md (owner APPROVED 2026-12-10): the screens' half of
 * D6. One request number format on every Stores screen: "Request 0001" (Hindi "अनुरोध 0001") on the lists, the
 * cards and the tower; the full number (`MIN2611100001`) only on the request's own timeline. The server half (notices,
 * Now cards, the issue slip) and D5 (F8): apps/core/src/modules/stores/acceptance/stores-redesign-1154.test.ts.
 */
const TICKET: WireTicket = {
  id: "t1", indentNo: "MIN2611100001", status: "issued", stage: "to_receive", priority: "routine", channel: "phone",
  neededBy: null, deliverTo: null, emergencyReason: null, night: false,
  department: { id: "d1", code: "MED4B", name: "Medicine ward 4B" }, shelf: { id: "s1", code: "MED4B-F4", name: "Ward 4B shelf" },
  source: { id: "g1", code: "GEN-MAIN", name: "Central store", kind: "central" },
  requestedBy: { id: "u2", name: "In-charge" }, requestedAt: "2026-11-10T06:30:00.000Z", clockFrom: "2026-11-10T06:30:00.000Z", origin: null,
  approval: { state: "approved", by: { id: "u3", name: "HOD" }, at: "2026-11-10T06:31:00.000Z", forHod: false, reason: null }, review: null, claim: null,
  transfer: { id: "tr1", status: "in_transit" },
  lines: [{ lineIdx: 0, itemId: "i1", itemCode: "BAG", itemName: "Biomedical waste bag, yellow", baseUom: "piece", qtyBase: 40, qtyApproved: 40, qtyIssued: 40 }],
  custody: { holder: { id: "p1", name: "Porter" }, legs: 1, lastCustodian: { id: "p1", name: "Porter" } }, delivery: null, shorts: [],
};
const TO_PICK: WireTicket = { ...TICKET, id: "t2", indentNo: "MIN2611100002", status: "requested", stage: "to_pick", transfer: null, custody: null };

const card = (id: string, lane: StoresTowerLane): WireTowerCard => ({
  id, indentNo: `MIN26111900${id.padStart(2, "0")}`, lane, priority: "routine",
  department: { id: "d1", code: "OT", name: "Operation theatre" }, floor: { id: "f1", code: "F1", name: "First floor" },
  holder: null, minutes: 70, clock: lane === "stuck" ? { kind: "approval", minutes: 70 } : null,
});
const TOWER: WireTowerView = {
  at: "2026-11-19T06:30:00.000Z",
  lanes: { requested: [card("19", "requested")], approved: [], picking: [], in_transit: [], delivered: [], stuck: [card("80", "stuck")] },
  redCards: [{ id: "r2", kind: "stuck", what: "MIN2611190080", where: "Operation theatre", since: "2026-11-19T05:20:00.000Z", minutes: 70, clock: "approval", indentId: "80", shelfId: null, passId: null }],
  floors: [],
  numbers: { ticketsToday: 2, medianApprovalMin: 22, medianDeliverMin: 95, doubleSignedPct: 100, openShorts: 0 },
};

function mock(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") {
      return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: ["materials.stock.issue", "stores.tower.read"], scoped: { department: { d1: ["stores.shelf.work"] }, floor: {} } } });
    }
    if (path === "/stores/tickets/to-receive") return json({ tickets: [TICKET] });
    if (path === "/stores/tickets/to-pick") return json({ tickets: [TO_PICK] });
    if (path === "/stores/tickets/coming-back") return json({ tickets: [] });
    if (path === "/stores/returns/to-receive") return json({ returns: [] });
    if (path === "/stores/custody/late-scans") return json({ scans: [] });
    if (path === "/stores/tickets/t1") return json({ ticket: TICKET, timeline: { indentId: "t1", indentNo: TICKET.indentNo, steps: [] } });
    if (path === "/stores/tower") return json(TOWER);
    if (path === "/stores/tower/summary") return json({ stuck: 1, places: ["OT"] });
    return new Response("{}", { status: 404 });
  }));
}

beforeEach(() => { setToken("t"); window.innerWidth = 1366; mock(); });
afterEach(async () => { vi.unstubAllGlobals(); await act(async () => { await i18next.changeLanguage("en"); }); });

describe("one request number format on every Stores screen (spec #1154)", () => {
  it("spec #1154 D6: lists, cards and the tower read \"Request 0001\" (Hindi \"अनुरोध 0001\"); the full number shows only on the request's timeline", async () => {
    // Arriving (the ward's receive list): the request is named the one way and links to its timeline.
    renderWithRouter(<StoresReceive />);
    const arriving = await screen.findByTestId("receive-t1");
    expect(within(arriving).getByRole("link", { name: "Request 0001" })).toHaveAttribute("href", "/stores/tickets/t1");
    expect(arriving).not.toHaveTextContent("MIN2611100001");
    cleanup();

    // To pick (the storekeeper's list).
    renderWithRouter(<StoresPick />);
    expect(await screen.findByRole("link", { name: "Request 0002" })).toHaveAttribute("href", "/stores/tickets/t2");
    expect(document.body).not.toHaveTextContent("MIN2611100002");
    cleanup();

    // The tower: a lane card and the red strip, no "0019 · OT" shape and no full number.
    window.innerWidth = 1920;
    renderWithRouter(<StoresTower />);
    expect(await screen.findByTestId("tower-card-19")).toHaveTextContent("Request 0019");
    expect(screen.getByTestId("tower-red-r2")).toHaveTextContent("Request 0080");
    expect(document.body).not.toHaveTextContent("MIN2611190080");
    cleanup();

    // The request's own timeline: the heading names it the one way, and the full number is there for whoever needs it.
    window.innerWidth = 1366;
    renderWithRouter(<StoresTicketTimeline indentId="t1" />);
    const timeline = await screen.findByTestId("stores-timeline");
    expect(await within(timeline).findByRole("heading", { level: 1 })).toHaveTextContent("Request 0001");
    expect(timeline).toHaveTextContent("MIN2611100001");
    cleanup();

    // Hindi: the same format, in the reader's language.
    await act(async () => { await i18next.changeLanguage("hi"); });
    window.innerWidth = 390;
    renderWithRouter(<StoresReceive />);
    expect(within(await screen.findByTestId("receive-t1")).getByRole("link", { name: "अनुरोध 0001" })).toBeInTheDocument();
  });
});
