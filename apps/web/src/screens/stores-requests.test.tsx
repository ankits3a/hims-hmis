import { act, fireEvent, screen, within } from "@testing-library/react";
import { setToken } from "../lib/api";
import i18next from "../lib/i18n";
import { renderWithRouter } from "../test-utils";
import { StoresRequests } from "./stores-requests";
import { courierSteps } from "./stores-requests-model";
import type { WireRequestRow, WireTicket, WireTicketTimeline, WireTimelineStep } from "@hmis/contracts";

/**
 * #1154 (R3, spec item 5) — the Requests screen: search first, chips with live counts, compact rows, and the drawer's
 * courier timeline (asked → approved → picked and packed → given to porter → on the way → received), what was asked
 * and what was sent with the shorts coloured and said in words, the slip and the porter's name.
 */
const person = (id: string, name: string) => ({ id, name });
const base: WireTicket = {
  id: "t19", indentNo: "MIN2612070019", status: "issued", stage: "to_receive", priority: "emergency", channel: "phone",
  neededBy: null, deliverTo: null, emergencyReason: "night shortage", night: false,
  department: { id: "d1", code: "MED4B", name: "Medicine ward 4B" }, shelf: { id: "s1", code: "MED4B-F4", name: "Ward 4B shelf" },
  source: { id: "g1", code: "GEN-MAIN", name: "Central store", kind: "central" },
  requestedBy: person("n1", "Sister Rekha"), requestedAt: "2026-12-07T03:42:00.000Z", clockFrom: "2026-12-07T03:42:00.000Z", origin: null,
  approval: { state: "approved", by: person("h1", "Dr Sinha"), at: "2026-12-07T03:50:00.000Z", forHod: false, reason: null }, review: null, claim: null,
  transfer: { id: "tr1", status: "in_transit" },
  lines: [
    { lineIdx: 0, itemId: "i1", itemCode: "GLV", itemName: "Examination gloves (box of 100)", baseUom: "box", qtyBase: 4, qtyApproved: 4, qtyIssued: 4 },
    { lineIdx: 1, itemId: "i2", itemCode: "BAGY", itemName: "Biomedical waste bag, yellow", baseUom: "piece", qtyBase: 40, qtyApproved: 40, qtyIssued: 38 },
    { lineIdx: 2, itemId: "i3", itemCode: "BAGB", itemName: "Biomedical waste bag, blue", baseUom: "piece", qtyBase: 20, qtyApproved: 20, qtyIssued: 0 },
  ],
  custody: { holder: person("p1", "Ramesh"), legs: 1, lastCustodian: person("p1", "Ramesh") }, delivery: null, shorts: [],
};
const step = (s: WireTimelineStep["step"], at: string, who: { id: string; name: string } | null, extra: Partial<WireTimelineStep> = {}): WireTimelineStep => ({
  step: s, who: who === null ? null : { ...who, roles: [] }, from: null, to: null, at, minutes: null, forHod: false, note: null, lines: [], ...extra,
});
const TIMELINE: WireTicketTimeline = {
  indentId: "t19", indentNo: base.indentNo, steps: [
    step("raise", "2026-12-07T03:42:00.000Z", base.requestedBy),
    step("approve", "2026-12-07T03:50:00.000Z", person("h1", "Dr Sinha")),
    step("issue", "2026-12-07T04:34:00.000Z", person("k1", "Mohan")),
    step("take", "2026-12-07T04:42:00.000Z", person("p1", "Ramesh"), { note: "from Mohan" }),
  ],
};
const row = (ticket: WireTicket, under: WireRequestRow["under"], minutes: number, lane: WireRequestRow["lane"] = under): WireRequestRow =>
  ({ ticket, lane, under, minutes, clock: null, holder: ticket.custody?.holder ?? null, floor: null });
const ROWS: WireRequestRow[] = [
  row(base, "in_transit", 6),
  row({ ...base, id: "t17", indentNo: "MIN2612070017", priority: "routine", department: { id: "d2", code: "W2A", name: "Ward 2A" },
    lines: [{ lineIdx: 0, itemId: "i9", itemCode: "CSP", itemName: "Case sheet pads", baseUom: "pad", qtyBase: 10, qtyApproved: 10, qtyIssued: 10 }],
    custody: { holder: person("k1", "Mohan"), legs: 0, lastCustodian: person("k1", "Mohan") } }, "in_transit", 14),
  row({ ...base, id: "t21", indentNo: "MIN2612070021", status: "requested", stage: "to_pick", transfer: null, custody: null, priority: "routine",
    lines: [{ lineIdx: 0, itemId: "i9", itemCode: "CSP", itemName: "Case sheet pads", baseUom: "pad", qtyBase: 5, qtyApproved: 5, qtyIssued: null }] }, "approved", 75, "stuck"),
];

function mock(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "k1" }, permissions: { hospital: ["stores.tower.read", "materials.stock.issue"], scoped: { department: {}, floor: {} } } });
    if (path === "/stores/request-board") return json({ at: "2026-12-07T04:48:00.000Z", rows: ROWS });
    if (path === "/stores/tickets/t19") return json({ ticket: base, timeline: TIMELINE });
    return new Response("{}", { status: 404 });
  }));
}

beforeEach(() => { setToken("t"); window.innerWidth = 1440; mock(); });
afterEach(async () => { vi.unstubAllGlobals(); await act(async () => { await i18next.changeLanguage("en"); }); });

describe("Requests (#1154 R3)", () => {
  it("lists today's requests with live chip counts and the search; a row opens its drawer with the courier timeline", async () => {
    renderWithRouter(<StoresRequests />);
    const r19 = await screen.findByTestId("request-t19");
    expect(r19).toHaveTextContent("Request 0019");
    expect(r19).toHaveTextContent("Medicine ward 4B");
    expect(r19).toHaveTextContent("Examination gloves (box of 100) · Biomedical waste bag, yellow · Biomedical waste bag, blue");
    expect(r19).toHaveTextContent("6 min");
    expect(r19).toHaveTextContent("On the way");
    expect(screen.getByTestId("request-t17")).toHaveTextContent("Packed");
    expect(screen.getByTestId("request-t21")).toHaveTextContent("To pick · stuck");
    expect(screen.getByTestId("request-t21")).toHaveTextContent("1 h 15 min");
    expect(screen.getByTestId("chip-all")).toHaveTextContent("All today3");
    expect(screen.getByTestId("chip-onTheWay")).toHaveTextContent("On the way1");
    expect(screen.getByTestId("chip-short")).toHaveTextContent("Sent short1");
    expect(screen.getByTestId("chip-stuck")).toHaveTextContent("Stuck1");
    expect(screen.getByTestId("requests-foot")).toHaveTextContent("3 of 3 today");

    // Search by item, then by the person who has it; a chip filters within the search.
    fireEvent.change(screen.getByTestId("requests-search"), { target: { value: "case sheet" } });
    expect(screen.queryByTestId("request-t19")).toBeNull();
    expect(screen.getByTestId("chip-all")).toHaveTextContent("All today2");
    fireEvent.change(screen.getByTestId("requests-search"), { target: { value: "ramesh" } });
    expect(screen.getByTestId("request-t19")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("requests-search"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("chip-packed"));
    expect(screen.getByTestId("requests-foot")).toHaveTextContent("1 of 3 today");
    fireEvent.click(screen.getByTestId("chip-all"));

    fireEvent.click(screen.getByTestId("request-t19"));
    const drawer = await screen.findByTestId("request-drawer");
    expect(within(drawer).getByRole("heading", { level: 2 })).toHaveTextContent("Request 0019");
    expect(within(drawer).getByTestId("drawer-state")).toHaveTextContent("On the way · 6 min");
    expect(drawer).toHaveTextContent("Medicine ward 4B → from Central store · emergency");
    expect(await within(drawer).findByTestId("courier-asked")).toHaveTextContent("AskedSister Rekha · from the ward phone09:12");
    expect(within(drawer).getByTestId("courier-approved")).toHaveTextContent("ApprovedDr Sinha09:20");
    expect(within(drawer).getByTestId("courier-packed")).toHaveTextContent("Picked and packedMohan · 1 of 3 items, 2 short10:04");
    expect(within(drawer).getByTestId("courier-porter")).toHaveTextContent("Given to porterMohan → Ramesh · QR scanned10:12");
    expect(within(drawer).getByTestId("courier-onTheWay")).toHaveTextContent("On the way to Medicine ward 4BRamesh has it · 6 min so farnow");
    expect(within(drawer).getByTestId("courier-received")).toHaveTextContent("Received at the wardWard in-charge checks and signs");
    expect(["asked", "approved", "packed", "porter", "onTheWay", "received"].map((k) => within(drawer).getByTestId(`courier-${k}`).dataset.state))
      .toEqual(["done", "done", "done", "done", "now", "next"]);

    // What was asked and what was sent: the shorts coloured, and said in a sentence.
    expect(within(drawer).getByTestId("line-0").querySelectorAll(".n")[1]!.className).not.toMatch(/short|none/);
    expect(within(drawer).getByTestId("line-1").querySelectorAll(".n")[1]!.className).toContain("short");
    expect(within(drawer).getByTestId("line-2").querySelectorAll(".n")[1]!.className).toContain("none");
    expect(within(drawer).getAllByTestId("short-sentence").map((s) => s.textContent)).toEqual([
      "Biomedical waste bag, yellow sent short: 38 of 40.", "Biomedical waste bag, blue sent short: 0 of 20.",
    ]);
    expect(within(drawer).getByTestId("print-slip")).toHaveTextContent("Print issue slip");
    expect(within(drawer).getByTestId("porter-name")).toHaveTextContent("Porter: Ramesh");
    expect(within(drawer).getByTestId("full-history")).toHaveAttribute("href", "/stores/tickets/t19");
  });

  it("a declined request stops at Not approved; a delivered one ends with who signed", () => {
    const declined = courierSteps({ ...base, status: "rejected", stage: "declined", transfer: null, custody: null,
      approval: { state: "declined", by: person("h1", "Dr Sinha"), at: "2026-12-07T03:50:00.000Z", forHod: false, reason: "not needed" } },
    { ...TIMELINE, steps: [TIMELINE.steps[0]!, step("decline", "2026-12-07T03:50:00.000Z", person("h1", "Dr Sinha"))] }, null);
    expect(declined.map((s) => [s.key, s.state])).toEqual([
      ["asked", "done"], ["approved", "refused"], ["packed", "next"], ["porter", "next"], ["onTheWay", "next"], ["received", "next"],
    ]);
    const delivered = courierSteps({ ...base, delivery: { by: person("n2", "Sister Asha"), at: "2026-12-07T05:01:00.000Z", atCounter: false, sentBack: 0, sentBackAccepted: false,
      lines: [{ lineIdx: 1, itemId: "i2", accepted: 36, short: 2, wrong: 0, damaged: 0 }] } },
    { ...TIMELINE, steps: [...TIMELINE.steps, step("deliver", "2026-12-07T05:01:00.000Z", person("n2", "Sister Asha"))] }, null);
    expect(delivered.map((s) => s.state)).toEqual(["done", "done", "done", "done", "done", "done"]);
    expect(delivered.at(-1)!.who).toEqual({ key: "signedShort", values: { name: "Sister Asha", k: 2 } });
  });
});
