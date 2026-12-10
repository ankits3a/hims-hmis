import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { HrStaff } from "../hr-staff";

/**
 * SPEC #1183 D6 (web) — the staff drawer has a "Letters" section: an Issue control and the register
 * list (number, kind, issued on, superseded). The stub answers the server's shapes; nothing reads the clock.
 */
const row = (id: string, fullName: string) => ({
  id, staffCode: `EMP-${id}`, fullName, status: "active", employmentType: "permanent", departmentId: "d-med", departmentName: "General Medicine",
  designation: "Staff Nurse", grade: "staff_nurse", joiningDate: "2024-01-01", probationEndsOn: null, confirmedOn: null, lastWorkingDay: null,
  needsLogin: false, hasLogin: true, attendancePin: null, mobile: "9800000001",
});
const rows = [row("s1", "Asha Kumari"), row("s2", "Ravi Prasad")];
const record = {
  ...rows[0], gender: "female", dateOfBirth: "1990-04-02", email: null, emergencyName: null, emergencyPhone: null,
  lifecycle: "active", noticeGivenOn: null, exitReason: null, leftAt: null, contractEndsOn: null, asOf: "2026-01-01",
  job: { id: "j1", effectiveFrom: "2024-01-01", employmentType: "permanent", departmentId: "d-med", departmentName: "General Medicine", grade: "staff_nurse", designation: "Staff Nurse", managerStaffId: null, managerName: null, reason: "joined" },
  nextJob: null, checklist: [],
  links: { login: { userId: "u1", username: "asha.k", active: true }, attendancePin: null, machine: null },
  suggestions: [],
};
const letters = {
  letters: [
    { id: "l2", number: "HR/APT/2026/0002", kind: "appointment", issuedOn: "2026-11-02", issuedBy: { userId: "u-hr", name: "Meena Sinha" }, supersededBy: null },
    { id: "l1", number: "HR/APT/2026/0001", kind: "appointment", issuedOn: "2026-11-01", issuedBy: { userId: "u-hr", name: "Meena Sinha" }, supersededBy: "l2" },
  ],
};

let posted: { path: string; body: unknown }[] = [];

function stubApi(): void {
  posted = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const method = init?.method ?? "GET";
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (method !== "GET") posted.push({ path: url.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
    if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "u-hr" }, permissions: { hospital: ["hr.staff.read", "hr.staff.manage"], scoped: { department: {}, floor: {} } } });
    if (url.pathname === "/api/hr/staff" && method === "GET") {
      return json({ asOf: "2026-11-01", total: rows.length, departments: [{ id: "d-med", name: "General Medicine" }], rows });
    }
    if (url.pathname === "/api/hr/staff/s1") return json(record);
    if (url.pathname === "/api/hr/staff/s1/history") return json({ items: [] });
    if (url.pathname === "/api/hr/staff/s1/credentials") return json({ asOf: "2026-01-01", needsLogin: false, clinicalGroup: "nurse", missingRegistration: false, credentials: [] });
    if (url.pathname === "/api/hr/staff/s1/privileges") return json({ asOf: "2026-01-01", privileges: [] });
    if (url.pathname === "/api/hr/staff/s1/leave") return json({ staffId: "s1", asOf: "2026-11-01", balances: [], ledger: [] });
    if (url.pathname === "/api/hr/staff/s1/training") return json({ staffId: "s1", asOf: "2026-11-01", courses: [] });
    if (url.pathname === "/api/hr/staff/s1/letters" && method === "GET") return json(letters);
    if (url.pathname === "/api/hr/staff/s1/letters" && method === "POST") return json({ id: "l3", number: "HR/APT/2026/0003" }, 201);
    return json({});
  }));
}

describe("HR-5 letters in the staff drawer (spec #1183)", () => {
  beforeEach(() => { setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1183 D6: the staff drawer shows a Letters section with Issue and the register list", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrStaff />, "/hr/staff");
    await user.click(await screen.findByTestId("hr-staff-row-s1"));
    const drawer = await screen.findByTestId("hr-staff-drawer");
    const section = await within(drawer).findByTestId("hr-section-letters");
    expect(section).toHaveTextContent("Letters");
    expect(within(section).getByTestId("hr-letters-issue")).toBeTruthy();
    await waitFor(() => expect(within(section).getByTestId("hr-letter-l2")).toHaveTextContent("HR/APT/2026/0002"));
    expect(within(section).getByTestId("hr-letter-l1")).toHaveTextContent("HR/APT/2026/0001");
    expect(within(section).getByTestId("hr-letter-l1")).toHaveTextContent(/superseded/i);
    expect(within(section).getByTestId("hr-letter-l2")).not.toHaveTextContent(/superseded/i);
  });
});
