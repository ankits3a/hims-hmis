import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { ClaimsView } from "./claims";

/**
 * #1072 — the Rate claims page: open claims first, the claim as it prints (billed and contract cost per pack, excess,
 * GST), Mark sent posts the act, and a drop needs its reason before it can be pressed.
 */
const SUMMARY = {
  billId: "b1", vendorBillNo: "INV/26-27/0042", billDate: "2026-11-28", billStatus: "accepted", billTotalPaise: 470_400,
  vendorId: "v1", vendorCode: "ALPHA", vendorName: "Alpha Distributors", vendorGstin: "10ABCDE1234F1Z5", interState: false,
  excessPaise: 20_000, gstPaise: 2_400, totalPaise: 22_400, creditedPaise: 0, openPaise: 22_400,
  sentAt: null, sentBy: null, droppedAt: null, droppedBy: null, dropReasonCode: null, dropReason: null,
};
const CLAIMS = [
  { ...SUMMARY, id: "c-old", billNo: "MSB2611200001", status: "credited", creditedPaise: 22_400, openPaise: 0, createdAt: "2026-11-20T05:00:00.000Z" },
  { ...SUMMARY, id: "c1", billNo: "MSB2611280004", status: "draft", createdAt: "2026-11-28T05:00:00.000Z" },
];
const VIEW = {
  ...CLAIMS[1], grnNos: ["GRN2611280002"], names: {}, credits: [],
  lines: [{
    id: "l1", grnId: "g1", grnNo: "GRN2611280002", itemId: "i1", itemCode: "CROC500", itemName: "Crocin 500 tablet", hsnCode: "3004",
    uom: "strip", multiplier: 10, qtyPacks: 50, freeBase: 0, baseQty: 500, billedPerBase: 840, contractPerBase: 800,
    billedPaise: 420_000, contractPaise: 400_000, excessPaise: 20_000, gstRateBps: 1200, gstPaise: 2_400,
    contract: { rateId: "r1", ratePaise: 8_000, multiplier: 10, discountBps: 0, schemeBuy: null, schemeFree: null },
  }],
};

let posted: { path: string; body: unknown }[] = [];
function mock(perms: readonly string[]): void {
  posted = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: perms, scoped: { department: {}, floor: {} } } });
    if (init?.method === "POST") {
      posted.push({ path, body: JSON.parse(String(init.body ?? "{}")) });
      return json({ claim: { ...VIEW, status: path.endsWith("/send") ? "sent" : "dropped" } });
    }
    if (path === "/materials/rate-claims") return json({ claims: CLAIMS });
    if (path === "/materials/rate-claims/c1") return json({ claim: VIEW });
    return new Response("{}", { status: 404 });
  }));
}

beforeEach(() => { setToken("t"); });
afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

describe("the Rate claims page (#1072)", () => {
  it("lists open claims first, and opens one as it prints: billed and contract per pack, excess and GST", async () => {
    mock(["materials.returns.manage"]);
    renderWithRouter(<ClaimsView />, "/pharmacy/office?view=returns&page=claims");
    const list = await screen.findByTestId("claims-list", {}, { timeout: 3000 });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual(["claim-row-MSB2611280004", "claim-row-MSB2611200001"]);
    fireEvent.click(rows[0]!);
    const paper = await screen.findByTestId("claim-paper");
    expect(paper).toHaveTextContent("Rate difference claim / दर अंतर दावा");
    expect(paper).toHaveTextContent("MSB2611280004");
    expect(paper).toHaveTextContent("GRN2611280002");
    const line = within(screen.getByTestId("claim-lines")).getAllByRole("row")[1]!;
    expect(line).toHaveTextContent("₹84.00");
    expect(line).toHaveTextContent("₹80.00");
    expect(screen.getByTestId("claim-total")).toHaveTextContent("₹224.00");
  });

  it("Mark sent posts the act; a drop is pressed only with its reason", async () => {
    mock(["materials.returns.manage"]);
    renderWithRouter(<ClaimsView />, "/pharmacy/office?view=returns&page=claims");
    fireEvent.click(await screen.findByTestId("claim-row-MSB2611280004", {}, { timeout: 3000 }));
    fireEvent.click(await screen.findByTestId("claim-send"));
    await waitFor(() => expect(posted.map((p) => p.path)).toEqual(["/materials/rate-claims/c1/send"]));
    fireEvent.click(screen.getByTestId("claim-drop"));
    const confirm = screen.getByTestId("claim-drop-confirm");
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId("claim-drop-code"), { target: { value: "other" } });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId("claim-drop-words"), { target: { value: "supplier closed the account" } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(posted.at(-1)).toEqual({ path: "/materials/rate-claims/c1/drop", body: { code: "other", text: "supplier closed the account" } }));
  });

  it("offers no send or drop without the returns right", async () => {
    mock(["materials.bills.manage"]);
    renderWithRouter(<ClaimsView />, "/pharmacy/office?view=returns&page=claims");
    fireEvent.click(await screen.findByTestId("claim-row-MSB2611280004", {}, { timeout: 3000 }));
    await screen.findByTestId("claim-paper");
    expect(screen.queryByTestId("claim-send")).toBeNull();
    expect(screen.queryByTestId("claim-drop")).toBeNull();
  });
});
