import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithProviders } from "../test-utils";
import { PharmacyDisplay } from "./pharmacy-display";
import type { PickupBoard } from "@hmis/contracts";

/**
 * Spec #1068 — the pickup board's tiles: a P-number reads "P" and its four digits, the balance mark sits only in
 * Ready, "+N more" counts what the column does not show, and only `/pharmacy/display` is ever asked. D6 and D7 are
 * `acceptance/pickup-board-1068.test.tsx`.
 */
const BOARD: PickupBoard & { patientName?: string } = {
  day: "2026-11-29",
  preparing: { tokens: [{ token: "31", source: "opd_token", balance: true }, { token: "0047", source: "dispense_no", balance: false }], more: 0 },
  ready: { tokens: [{ token: "22", source: "opd_token", balance: true }, { token: "0019", source: "dispense_no", balance: false }], more: 3 },
  // A field the server never sends: the screen must not render it if it ever did.
  patientName: "Asha Devi",
};

describe("PharmacyDisplay", () => {
  beforeEach(() => {
    setToken(null);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split("?")[0];
      if (path !== "/api/pharmacy/display") return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(BOARD), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("shows tokens, P-numbers, the balance mark in Ready only and the count of the rest, both languages, after Start", async () => {
    renderWithProviders(<PharmacyDisplay />);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: /शुरू करें \/ Start/ }));

    const preparing = await screen.findByTestId("pickup-preparing");
    const ready = screen.getByTestId("pickup-ready");
    expect(preparing).toHaveTextContent("Being prepared");
    expect(preparing).toHaveTextContent("दवा तैयार हो रही है");
    expect(ready).toHaveTextContent("Ready, come to the counter");
    expect(ready).toHaveTextContent("तैयार है, काउंटर पर आएँ");

    expect(within(preparing).getByText("0047").parentElement).toHaveTextContent("P0047");
    expect(within(ready).getByText("0019").parentElement).toHaveTextContent("P0019");
    expect(within(ready).getByText("Balance")).toBeInTheDocument();
    expect(within(ready).getByText("बाकी दवा")).toBeInTheDocument();
    expect(within(preparing).queryByText("Balance")).toBeNull(); // the mark is Ready's
    expect(screen.getByTestId("pickup-ready-more")).toHaveTextContent("+3 more · +3 और");
    expect(screen.queryByTestId("pickup-preparing-more")).toBeNull();

    expect(screen.queryByText(/Asha/)).toBeNull();
    expect(new Set(vi.mocked(fetch).mock.calls.map(([u]) => String(u).split("?")[0]))).toEqual(new Set(["/api/pharmacy/display"]));
  });
});
