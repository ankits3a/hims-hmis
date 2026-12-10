import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithProviders, renderWithRouter } from "../../test-utils";
import { HrStaff } from "../hr-staff";
import { MyLeave } from "../my-leave";

/**
 * SPEC #1180 D7 (web half) — My leave shows the person's balances above the request form, and the HR
 * staff drawer has a Leave section: balances, the ledger and Adjust.
 *
 * The stub answers the server's shapes (`packages/contracts/src/hr-leave.ts`). The balances come from the
 * server, so nothing here reads the clock.
 */
const balances = [
  { kind: "EL", name: "Earned leave", balance: 4.5, booked: 0, available: 4.5, usableFrom: null },
  { kind: "CL", name: "Casual leave", balance: 7, booked: 2, available: 5, usableFrom: null },
  { kind: "ML", name: "Sick leave", balance: 10, booked: 0, available: 10, usableFrom: null },
];
const ledger = [
  { id: "e2", kind: "CL", onDate: "2026-11-02", days: -2, source: "taken", absenceId: "a1", period: null, by: null, reason: null, createdAt: "2026-10-20T05:00:00.000Z" },
  { id: "e1", kind: "EL", onDate: "2026-10-01", days: 1.5, source: "accrual", absenceId: null, period: "2026-09", by: null, reason: null, createdAt: "2026-10-01T00:00:00.000Z" },
];

const row = {
  id: "s1", staffCode: "EMP-s1", fullName: "Asha Kumari", status: "active", employmentType: "permanent", departmentId: "d-med", departmentName: "General Medicine",
  designation: "Staff Nurse", grade: "staff_nurse", joiningDate: "2024-01-01", probationEndsOn: null, confirmedOn: null, lastWorkingDay: null,
  needsLogin: false, hasLogin: true, attendancePin: "701", mobile: "9800000001",
};
const record = {
  ...row, gender: "female", dateOfBirth: "1990-04-02", email: null, emergencyName: null, emergencyPhone: null,
  lifecycle: "active", noticeGivenOn: null, exitReason: null, leftAt: null, contractEndsOn: null, asOf: "2026-01-01",
  job: { id: "j1", effectiveFrom: "2024-01-01", employmentType: "permanent", departmentId: "d-med", departmentName: "General Medicine", grade: "staff_nurse", designation: "Staff Nurse", managerStaffId: null, managerName: null, reason: "joined" },
  nextJob: null, checklist: [],
  links: { login: { userId: "u1", username: "asha.k", active: true }, attendancePin: "701", machine: null },
  suggestions: [],
};

function stubApi(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "u-hr" }, permissions: { hospital: ["hr.staff.read", "hr.staff.manage"], scoped: { department: {}, floor: {} } } });
    if (url.pathname === "/api/hr/me/leave") return json({ linked: true, staffId: "s1", asOf: "2026-11-01", balances });
    if (url.pathname === "/api/roster/leave/mine" || url.pathname === "/api/roster/leave/to-decide") return json([]);
    if (url.pathname === "/api/hr/staff" && (init?.method ?? "GET") === "GET") {
      return json({ asOf: "2026-01-01", total: 1, departments: [{ id: "d-med", name: "General Medicine" }], rows: [row] });
    }
    if (url.pathname === "/api/hr/staff/s1") return json(record);
    if (url.pathname === "/api/hr/staff/s1/history") return json({ items: [] });
    if (url.pathname === "/api/hr/staff/s1/credentials") return json({ asOf: "2026-01-01", needsLogin: false, clinicalGroup: null, missingRegistration: false, credentials: [] });
    if (url.pathname === "/api/hr/staff/s1/privileges") return json({ asOf: "2026-01-01", privileges: [] });
    if (url.pathname === "/api/hr/staff/s1/leave") return json({ staffId: "s1", asOf: "2026-11-01", balances, ledger });
    return json({});
  }));
}

describe("HR-2 leave balances on the web (spec #1180)", () => {
  beforeEach(() => { setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1180 D7: My leave shows the balances above the request form", async () => {
    renderWithProviders(<MyLeave />);
    const box = await screen.findByTestId("leave-balances");
    await waitFor(() => expect(within(box).getByTestId("leave-balance-EL")).toHaveTextContent("4.5"));
    expect(within(box).getByTestId("leave-balance-CL")).toHaveTextContent("7");
    expect(within(box).getByTestId("leave-balance-ML")).toHaveTextContent("Sick leave");
    const ask = await screen.findByTestId("leave-ask");
    expect(box.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("spec #1180 D7: the HR drawer has a Leave section with the balances, the ledger and Adjust", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrStaff />, "/hr/staff");
    await user.click(await screen.findByTestId("hr-staff-row-s1"));
    const drawer = await screen.findByTestId("hr-staff-drawer");
    const leave = await within(drawer).findByTestId("hr-section-leave");
    await waitFor(() => expect(within(leave).getByTestId("hr-leave-balance-EL")).toHaveTextContent("4.5"));
    expect(within(leave).getByTestId("hr-leave-balance-ML")).toHaveTextContent("Sick leave");
    expect(within(leave).getByTestId("hr-leave-entry-e2")).toHaveTextContent("-2");
    expect(within(leave).getByTestId("hr-leave-entry-e1")).toHaveTextContent("1.5");
    expect(within(leave).getByTestId("hr-leave-adjust")).toBeTruthy();
  });
});

describe("HR-2 beyond balance on the web (spec #1180)", () => {
  const theirs = { id: "b1", userId: "jr", name: "Dr. Sandeep Yadav", department: "General Medicine", kind: "CL", from: "2026-11-05", to: "2026-11-07", days: 3, reason: null, requestedAt: "2026-10-11T05:00:00.000Z" };
  beforeEach(() => {
    setToken("tok-1");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(raw, "http://x");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "me" }, permissions: { hospital: [], scoped: { department: {}, floor: {} } } });
      if (url.pathname === "/api/roster/leave/mine") return json([]);
      if (url.pathname === "/api/roster/leave/to-decide") return json([theirs]);
      if (url.pathname === "/api/hr/leave/beyond-balance") return json({ items: [{ absenceId: "b1", beyondBalanceDays: 1.5 }] });
      if (url.pathname === "/api/hr/me/leave") return json({ linked: true, staffId: "s1", asOf: "2026-11-01", balances });
      if (url.pathname === "/api/hr/me/leave/preview" && init?.method === "POST") return json({ days: 3, balance: 1, beyondBalanceDays: 2 });
      return json({});
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1180 D4: the request form and the decider's card say the days beyond balance, and sending is not blocked", async () => {
    renderWithProviders(<MyLeave />);
    const card = await screen.findByTestId("decide-b1");
    await waitFor(() => expect(within(card).getByTestId("decide-beyond-balance")).toHaveTextContent("1.5 days beyond balance: unpaid"));
    await userEvent.selectOptions(screen.getByTestId("leave-kind"), "CL");
    expect(await screen.findByTestId("leave-beyond-balance")).toHaveTextContent("2 days beyond balance: unpaid");
    expect(screen.getByTestId("leave-send")).not.toBeDisabled();
  });
});
