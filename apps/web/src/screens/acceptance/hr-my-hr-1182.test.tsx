import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithProviders } from "../../test-utils";
import { MyHr } from "../my-hr";

/**
 * SPEC #1182 D5 — the web's My HR (`/me/hr`) renders the person's own record from `GET /hr/me` and files a
 * correction request (`POST /hr/me/corrections`), which then shows in the person's list as open. The stub
 * answers the contract's shapes (`packages/contracts/src/hr-me.ts`); nothing here reads the clock.
 */
const record = {
  linked: true, staffId: "s1", asOf: "2026-11-01",
  fullName: "Asha Kumari", staffCode: "EMP-1", designation: "Staff Nurse", departmentName: "General Medicine", grade: "staff_nurse",
  employmentType: "permanent", managerName: "Ward Sister Rao", joiningDate: "2024-01-01", probationEndsOn: "2024-07-01", confirmedOn: "2024-07-02",
  contractEndsOn: null, dateOfBirth: "1990-04-02", mobile: "9800000001", email: "asha@example.org", emergencyName: null, emergencyPhone: null,
  leave: [{ kind: "EL", name: "Earned leave", balance: 4.5, booked: 0, available: 4.5, usableFrom: null }],
  credentials: [{ credentialKey: "bls", name: "BLS", validFrom: "2024-11-21", validTo: "2026-11-21", status: "expiring", daysLeft: 20 }],
  training: [{ courseKey: "induction", name: "Induction", status: "overdue", dueOn: "2024-01-08", validUntil: null }],
  warnings: ["BLS expires in 20 days", "Induction overdue"],
};

let filed: unknown[] = [];
let corrections: unknown[] = [];
function stubApi(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: [], scoped: { department: {}, floor: {} } } });
    if (url.pathname === "/api/hr/me") return json(record);
    if (url.pathname === "/api/hr/me/corrections" && (init?.method ?? "GET") === "POST") {
      const body = JSON.parse(String(init?.body)) as { field: string; newValue: string; note?: string };
      filed.push(body);
      const row = { id: "c1", field: body.field, newValue: body.newValue, note: body.note ?? null, status: "open", createdAt: "2026-11-01T05:00:00.000Z", decidedAt: null, decisionNote: null };
      corrections = [row];
      return json(row, 201);
    }
    if (url.pathname === "/api/hr/me/corrections") return json({ items: corrections });
    return json({});
  }));
}

describe("HR-4 My HR on the web (spec #1182)", () => {
  beforeEach(() => { filed = []; corrections = []; setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1182 D5: /me/hr renders the record", async () => {
    renderWithProviders(<MyHr />);
    const job = await screen.findByTestId("my-hr-job");
    await waitFor(() => expect(job).toHaveTextContent("Staff Nurse"));
    expect(job).toHaveTextContent("General Medicine");
    expect(screen.getByTestId("my-hr-leave")).toHaveTextContent("4.5");
    expect(screen.getByTestId("my-hr-credentials")).toHaveTextContent("BLS expires in 20 days");
    expect(screen.getByTestId("my-hr-training")).toHaveTextContent("Induction overdue");
    expect(screen.getByTestId("my-hr-contact")).toHaveTextContent("9800000001");
  });

  it("spec #1182 D5: /me/hr files a correction request and lists it as open", async () => {
    const user = userEvent.setup();
    renderWithProviders(<MyHr />);
    await screen.findByTestId("my-hr-job");
    await user.selectOptions(screen.getByTestId("correction-field"), "mobile");
    await user.type(screen.getByTestId("correction-value"), "9876543210");
    await user.type(screen.getByTestId("correction-note"), "New SIM");
    await user.click(screen.getByTestId("correction-send"));
    await waitFor(() => expect(filed).toEqual([{ field: "mobile", newValue: "9876543210", note: "New SIM" }]));
    const list = await screen.findByTestId("my-hr-corrections");
    await waitFor(() => expect(within(list).getByTestId("my-hr-correction-c1")).toHaveTextContent("9876543210"));
    expect(within(list).getByTestId("my-hr-correction-c1")).toHaveTextContent(/open/i);
  });
});
