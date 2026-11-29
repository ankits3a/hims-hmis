import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../../lib/api";
import { renderWithProviders } from "../../test-utils";
import { BillRail } from "./bill";
import { Dossier } from "./rails";
import type { WireDispense, WireMyShift, WirePricedDraft } from "../../lib/pharmacy-api";

/** Spec #1073 — the bill column's QR: a new mode or a changed bill voids it, and fifteen minutes lapse it. */
type Reply = { status: number; body: unknown };
function mockRoutes(handlers: Record<string, Reply>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const reply = handlers[`${init?.method ?? "GET"} ${raw.split("?")[0]!}`];
    if (reply === undefined) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }));
}
function bodies(method: string, path: string): unknown[] {
  return vi.mocked(fetch).mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && String(input).split("?")[0]!.endsWith(path))
    .map(([, init]) => JSON.parse(typeof init?.body === "string" ? init.body : "{}") as unknown);
}

const DISPENSE = {
  id: "d1", status: "picked", dispenseNo: "P2611290004", pickedAt: new Date().toISOString(), lines: [],
  patient: { id: "p", uhid: "U1", name: "Kamla Bai", alias: null, restricted: false },
} as unknown as WireDispense;
const PREVIEW: WirePricedDraft = {
  lines: [{ lineId: "l", serviceId: "s", serviceName: "Crocin 500 tablet", qty: 10, unitPaise: 1234, grossPaise: 12345, discountPaise: 0, netPaise: 12345, gst: { rateBps: 1200, exempt: false } }],
  totals: { grossPaise: 12345, discountPaise: 0, cgstPaise: 0, sgstPaise: 0, rawTotalPaise: 12345, netPayablePaise: 12300, roundingPaise: -45 },
  byTender: { cash: { netPayablePaise: 12300, roundingPaise: -45 }, digital: { netPayablePaise: 12345, roundingPaise: 0 } },
  upiQr: true,
};
const answer = (expiresAt: string) => ({
  qr: {
    id: "q1", kind: "dispense", dispenseId: "d1", label: "P2611290004", status: "pending", amountPaise: 12345, cashPaise: 0, vpa: "demo.hospital@okaxis",
    payeeName: "", uri: "upi://pay", qr: ["101", "010", "101"], raisedAt: new Date().toISOString(), expiresAt, closeReason: null,
  },
  reason: null,
});

function rail(now: Date): React.ReactElement {
  return (
    <BillRail
      dispense={DISPENSE} preview={PREVIEW} previewError={null} drawerOpen busy={false} error={null} now={now}
      onTake={() => undefined} onCredit={() => undefined} onDraft={() => undefined} onOpenDrawer={() => undefined} onUpiReceived={() => undefined}
    />
  );
}

describe("the bill column's UPI QR (spec #1073)", () => {
  beforeEach(() => { setToken("t"); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("\"Change mode\" voids the waiting QR and goes back to cash", async () => {
    mockRoutes({
      "POST /api/pharmacy/dispenses/d1/upi-qr": { status: 201, body: answer(new Date(Date.now() + 15 * 60_000).toISOString()) },
      "POST /api/pharmacy/upi-qrs/q1/void": { status: 201, body: {} },
    });
    renderWithProviders(rail(new Date()));
    await userEvent.click(screen.getByRole("radio", { name: /^UPI/ }));
    await userEvent.click(screen.getByRole("button", { name: "UPI QR" }));
    await screen.findByTestId("desk-upi-qr");
    await userEvent.click(screen.getByRole("button", { name: "Change mode" }));
    await waitFor(() => expect(bodies("POST", "/upi-qrs/q1/void")).toEqual([{ reason: "mode_changed" }]));
    expect(screen.queryByTestId("desk-upi-qr")).toBeNull();
    expect(screen.getByRole("radio", { name: /^Cash/ })).toHaveAttribute("aria-checked", "true");
  });

  it("a QR past its fifteen minutes is shown as not confirmed, and the key is offered again", async () => {
    mockRoutes({ "POST /api/pharmacy/dispenses/d1/upi-qr": { status: 201, body: answer(new Date(Date.now() - 1000).toISOString()) } });
    renderWithProviders(rail(new Date()));
    await userEvent.click(screen.getByRole("radio", { name: /^UPI/ }));
    await userEvent.click(screen.getByRole("button", { name: "UPI QR" }));
    expect(await screen.findByTestId("desk-upi-note")).toHaveTextContent("UPI not confirmed");
    expect(screen.queryByTestId("desk-upi-qr")).toBeNull();
    expect(screen.getByRole("button", { name: "UPI QR" })).toBeEnabled();
  });

  it("no UPI id on the server: the answer is said, and nothing waits", async () => {
    mockRoutes({ "POST /api/pharmacy/dispenses/d1/upi-qr": { status: 201, body: { qr: null, reason: "no_upi_id" } } });
    renderWithProviders(rail(new Date()));
    await userEvent.click(screen.getByRole("radio", { name: /^UPI/ }));
    await userEvent.click(screen.getByRole("button", { name: "UPI QR" }));
    expect(await screen.findByTestId("desk-upi-note")).toHaveTextContent("No UPI id set");
  });

  it("the shift rail lists the QRs to check in the UPI app, by name and with no amount", () => {
    const shift: WireMyShift = {
      day: "2026-11-29", handedOver: 2, receipts: 2, returns: 0, refunds: 0, drawer: null,
      upiNotConfirmed: [{ id: "a", label: "P2611290004", status: "voided", raisedAt: "x" }, { id: "b", label: "W-12", status: "lapsed", raisedAt: "x" }],
    };
    renderWithProviders(<Dossier inHand={null} me={null} summary={null} shift={shift} queued={0} onClear={() => undefined} paletteBound={false} />);
    const row = screen.getByTestId("desk-shift-upi");
    expect(row).toHaveTextContent("UPI to check");
    expect(row).toHaveTextContent("P2611290004, W-12");
    expect(within(row).queryByText(/₹/)).toBeNull();
  });
});
