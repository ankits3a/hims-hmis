import { fireEvent, screen, within } from "@testing-library/react";
import { setToken } from "../../lib/api";
import { renderWithProviders } from "../../test-utils";
import { PharmacyH1Register } from "../pharmacy-h1-register";
import { WalkInBillAnnex } from "../pharmacy-retail";
import type { WireH1Register, WireRetailSale } from "../../lib/pharmacy-api";

/**
 * ACCEPTANCE — issue #1070, spec docs/specs/1070-pharmacy-bill-correction.md (owner APPROVED 2026-11-29): the web
 * half. The H1 register prints a corrected prescriber beside the entry as written, with "corrected on <date> by
 * <name>"; a reprinted walk-in bill carries the corrected value and "Corrected copy / संशोधित प्रति" with the date.
 * The core half (money untouched, the register row unchanged, the gate, the window, the message) is
 * apps/core/src/modules/pharmacy/acceptance/bill-correction-1070.test.ts.
 */
const AUGUST: WireH1Register = {
  period: { from: "2026-08-01", to: "2026-08-31" },
  rows: [{
    entryNo: 7, dispensedAt: "2026-08-17T04:40:00.000Z", patientId: "p1", patientName: "Farida Khatoon", patientAddress: "12 MG Road, Pune",
    restricted: false, prescriberName: "Dr R. Joshi", prescriberRegNo: "MMC-2011-04417", prescriberAddress: "Joshi Clinic, FC Road, Pune",
    source: "walk_in", drugName: "Azee 500 500 mg tablet", batchNo: "AZ-R", qtyBase: 3, unit: "tablet", pharmacistRegNo: "MSPC-123456",
    corrected: {
      prescriberName: "Dr R. Joshi", prescriberRegNo: "MMC-2011-04471", prescriberAddress: "Joshi Clinic, FC Road, Pune",
      on: "2026-08-18T05:00:00.000Z", by: "A. Rao",
    },
  }],
};

const SALE: WireRetailSale = {
  id: "s1", soldAt: "2026-08-17T05:00:00.000Z", soldBy: "u-ph", soldByName: "Rohit Mehta",
  patient: { id: "p1", uhid: "U0000123", name: "Farida Khatoon", phone: "9822001122", registeredHere: false },
  invoiceId: "inv-1", invoiceNo: "INV-26-000123", netPaise: 3400, scheduled: true,
  prescription: { prescriberName: "Dr R. Joshi", prescriberRegNo: "MMC-2011-04471", prescriberAddress: "Joshi Clinic, FC Road, Pune", rxDate: "2026-08-16", documentId: "doc-1" },
  pharmacistRegNo: "MSPC-123456",
  lines: [{ lineIdx: 0, medicineId: "m-az", drugName: "Azee 500 500 mg tablet", itemId: "i-az", itemCode: "AZEE500", itemName: "Azee", batchId: "b1", batchNo: "AZ-R", expiryDate: "2027-12-31", qtyBase: 3, baseUom: "tablet", unitPaise: 1100, scheduleFlag: "H1", fefoOverride: false, returnedQtyBase: 0, manufacturer: "Alembic" }],
  licence: { form20No: "RLF20-MH-PUN-1001", form21No: "RLF21-MH-PUN-1001" },
  pharmacist: { name: "Rohit Mehta", registrationNo: "MSPC-123456" },
  remark: "Paid by son",
  correctedAt: "2026-08-18T05:00:00.000Z",
};

describe("#1070 — a corrected bill, on paper", () => {
  beforeEach(() => {
    setToken("t");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body = raw.includes("/api/pharmacy/registers/h1") && raw.includes("from=2026-08-01") ? AUGUST : { period: { from: "", to: "" }, rows: [] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("spec #1070 D3: the H1 register shows the corrected prescriber beside the entry as written, with the correction mark", async () => {
    renderWithProviders(<PharmacyH1Register />);
    fireEvent.change(await screen.findByTestId("h1-month"), { target: { value: "2026-08" } });
    const row = await screen.findByTestId("h1-row-7");
    const was = within(row).getByTestId("h1-prescriber-as-written-7");
    expect(was).toHaveTextContent("MMC-2011-04417");
    expect(was.closest("s, del")).not.toBeNull();
    expect(within(row).getByTestId("h1-prescriber-corrected-7")).toHaveTextContent("MMC-2011-04471");
    expect(row).toHaveTextContent("corrected on 18-08-2026 by A. Rao");
  });

  it("spec #1070 D6: the reprinted walk-in bill carries the corrected value and \"Corrected copy\" with the date", () => {
    renderWithProviders(<WalkInBillAnnex sale={SALE} />);
    expect(screen.getByTestId("bill-corrected")).toHaveTextContent("Corrected copy / संशोधित प्रति · 18/08/2026");
    expect(screen.getByTestId("bill-prescriber")).toHaveTextContent("MMC-2011-04471");
    expect(screen.getByTestId("bill-remark")).toHaveTextContent("Paid by son");
  });
});
