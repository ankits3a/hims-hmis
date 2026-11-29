import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../../lib/api";
import { baseUnits } from "../../lib/cycle-count-api";
import { renderWithRouter } from "../../test-utils";
import { CycleCountOverlay, CyclePill } from "./cycle-count";

/**
 * #1066 — the desk's daily count: the pill says "Count 1 of 2", the list opens a blind sheet, the strip helper adds
 * strips × the pack + loose, and the counter is told what happened next, never the book.
 */
const DAY = {
  day: "2026-11-29", perDay: 10, storeCode: "PHARM-OPD", storeName: "OPD pharmacy counter", total: 2, done: 1,
  items: [
    { countId: "c1", storeCode: "PHARM-OPD", itemId: "i1", itemCode: "CROC500", itemName: "Crocin 500 tablet", shelfLocation: "A3", kind: "count", carried: false, done: false },
    { countId: "c2", storeCode: "PHARM-OPD", itemId: "i2", itemCode: "CALP500", itemName: "Calpol 500 tablet", shelfLocation: null, kind: "recount", carried: true, done: true },
  ],
};
const SHEET = {
  countId: "c1", kind: "count", storeCode: "PHARM-OPD", storeName: "OPD pharmacy counter", itemCode: "CROC500", itemName: "Crocin 500 tablet",
  shelfLocation: "A3", baseUom: "tablet", pack: { uom: "strip", size: 10 },
  lines: [{ lineId: "l1", batchNo: "CR-1", expiryDate: "2028-12-31" }, { lineId: "l2", batchNo: "CR-2", expiryDate: "2029-01-31" }],
};

type Call = { method: string; path: string; body: unknown };
function mock(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    calls.push({ method: init?.method ?? "GET", path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: ["pharmacy.dispense.read"], scoped: { department: {}, floor: {} } } });
    if (path === "/pharmacy/cycle-counts/today") return json(DAY);
    if (path === "/pharmacy/cycle-counts/c1/sheet") return json(SHEET);
    if (path === "/pharmacy/cycle-counts/c1/submit") return json({ countId: "c1", outcome: "recount", recountId: "c9", approvalId: null });
    return new Response("{}", { status: 404 });
  }));
  return calls;
}

beforeEach(() => { setToken("t"); });
afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

describe("#1066 — the desk's daily count", () => {
  it("the strip helper adds strips × pack + loose; blank is nothing typed", () => {
    expect(baseUnits("3", "4", 10)).toBe(34);
    expect(baseUnits("", "7", 10)).toBe(7);
    expect(baseUnits("2", "", 10)).toBe(20);
    expect(baseUnits("", "", 10)).toBeNull();
    expect(baseUnits("1.5", "", 10)).toBeNull();
    expect(baseUnits("", "12", null)).toBe(12);
  });

  it("the pill reads the day, and hides when there is nothing to count", () => {
    const { rerender } = render(<CyclePill day={DAY as never} onOpen={() => {}} />);
    expect(screen.getByTestId("desk-cycle")).toHaveTextContent("Count 1 of 2");
    rerender(<CyclePill day={{ ...DAY, total: 0, done: 0, items: [] } as never} onOpen={() => {}} />);
    expect(screen.queryByTestId("desk-cycle")).toBeNull();
  });

  it("an item opens a blind sheet; counted in strips and loose, it posts base units and says what happens next", async () => {
    const calls = mock();
    const user = userEvent.setup();
    renderWithRouter(<CycleCountOverlay onClose={() => {}} />);
    const rows = await screen.findAllByTestId("cycle-item");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveTextContent("Recount");
    expect(rows[1]).toHaveTextContent("Counted");
    await user.click(screen.getByRole("button", { name: "Count" }));
    await screen.findByTestId("cycle-sheet");
    expect(screen.getAllByTestId("cycle-line")).toHaveLength(2);
    expect(screen.getByText("Exp 12/28")).toBeInTheDocument();
    const submit = screen.getByTestId("cycle-submit");
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText("Strips of batch CR-1"), "3");
    await user.type(screen.getByLabelText("Loose units of batch CR-1"), "4");
    expect(submit).toBeDisabled(); // every batch needs its count
    await user.type(screen.getByLabelText("Loose units of batch CR-2"), "0");
    expect(screen.getAllByTestId("cycle-total").map((e) => e.textContent)).toEqual(["= 34", "= 0"]);
    await user.click(submit);
    await waitFor(() => expect(screen.getByTestId("cycle-said")).toHaveTextContent("Sent to a colleague to recount."));
    const post = calls.find((c) => c.method === "POST");
    expect(post).toEqual({ method: "POST", path: "/pharmacy/cycle-counts/c1/submit", body: { lines: [{ lineId: "l1", countedQty: 34 }, { lineId: "l2", countedQty: 0 }] } });
  });
});
