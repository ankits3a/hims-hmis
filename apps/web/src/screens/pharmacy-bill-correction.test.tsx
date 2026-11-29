import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithProviders } from "../test-utils";
import { BillCorrectionSheet, correctionBody } from "./pharmacy-bill-correction";
import type { WireBillForCorrection } from "../lib/pharmacy-api";

/** Spec #1070 — the correction sheet: find the bill, change only what is wrong, give a reason; never money. */
const BILL: WireBillForCorrection = {
  invoiceId: "inv-1", invoiceNo: "INV-26-000123", issuedAt: "2026-08-17T05:00:00.000Z", windowClosesAt: "2026-09-16T05:00:00.000Z", open: true,
  kind: "walk_in", saleId: "s1", dispenseId: null, dispenseNo: null,
  patient: { id: "p1", uhid: "U0000123", name: "Farida Khatoon" }, scheduled: true, soldByNames: ["Rohit Mehta"],
  prescriberEditable: "outside",
  prescriber: { name: "Dr R. Joshi", regNo: "MMC-2011-04417", address: "Joshi Clinic, FC Road, Pune", rxDate: "2026-08-16", doctorId: null },
  prescriberNeedsInCharge: true, documentId: null, collector: null, remark: null, phone: "9876543210", corrections: [],
};

describe("BillCorrectionSheet (spec #1070)", () => {
  const posted: unknown[] = [];
  let reply: { status: number; body: unknown } = { status: 201, body: { actId: "a1", corrections: [], message: null } };
  beforeEach(() => {
    setToken("t");
    posted.length = 0;
    reply = { status: 201, body: { actId: "a1", corrections: [], message: null } };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if ((init?.method ?? "GET") === "POST" && raw.includes("/api/pharmacy/bills/inv-1/corrections")) {
        posted.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
      }
      if (raw.includes("/api/pharmacy/bills/correction")) return new Response(JSON.stringify(BILL), { status: 200, headers: { "Content-Type": "application/json" } });
      return new Response("{}", { status: 404 });
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("sends only the field that changed, with the reason; the in-charge note shows on an H/H1 bill", async () => {
    renderWithProviders(<BillCorrectionSheet initialNo="INV-26-000123" onClose={() => {}} />);
    const reg = await screen.findByLabelText("Reg. no.");
    expect(screen.getByText("H/H1 bill: the in-charge corrects the prescriber.")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save correction" });
    await userEvent.clear(reg);
    await userEvent.type(reg, "MMC-2011-04471");
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Reason"), "misread from the slip");
    await userEvent.click(save);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ reason: "misread from the slip", prescriber: { regNo: "MMC-2011-04471" } });
    expect(await screen.findByTestId("correction-saved")).toHaveTextContent("Corrected. Reprint the bill.");
  });

  it("shows the server's refusal as a sentence", async () => {
    reply = { status: 403, body: { code: "correction_needs_incharge", message: "x" } };
    renderWithProviders(<BillCorrectionSheet initialNo="INV-26-000123" onClose={() => {}} />);
    await userEvent.type(await screen.findByLabelText("Remark on the bill"), "Paid by son");
    await userEvent.type(screen.getByLabelText("Reason"), "asked by the patient");
    await userEvent.click(screen.getByRole("button", { name: "Save correction" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("corrected by the pharmacy in-charge who did not sell it");
  });

  it("nothing changed is nothing to send; a typed date and a spaced phone go clean", () => {
    expect(correctionBody(BILL, {
      name: "Dr R. Joshi", regNo: "MMC-2011-04417", address: "Joshi Clinic, FC Road, Pune", rxDate: "16/08/2026",
      collectorName: "", relation: "", remark: "", phone: "9876543210",
    }, "nothing")).toBeNull();
    expect(correctionBody(BILL, {
      name: "Dr R. Joshi", regNo: "MMC-2011-04417", address: "Joshi Clinic, FC Road, Pune", rxDate: "15/08/2026",
      collectorName: "", relation: "", remark: "", phone: "98220 12345",
    }, " the date ")).toEqual({ reason: "the date", prescriber: { rxDate: "2026-08-15" }, phone: "9822012345" });
  });
});
