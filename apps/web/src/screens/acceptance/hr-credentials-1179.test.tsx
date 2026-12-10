import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { HrStaff } from "../hr-staff";

/**
 * SPEC #1179 D6 — the HR staff drawer shows Credentials (with the status words) and Privileges, and the
 * Expired chip on `/hr/staff` asks the server for `credentials=expired`.
 *
 * The stub answers the server's shapes (`packages/contracts/src/hr-credentials.ts`); the status words
 * and the days left come from the server, so nothing here reads the clock.
 */
const row = (id: string, fullName: string, over: Record<string, unknown> = {}) => ({
  id, staffCode: `EMP-${id}`, fullName, status: "active", employmentType: "permanent", departmentId: "d-med", departmentName: "General Medicine",
  designation: "Staff Nurse", grade: "staff_nurse", joiningDate: "2024-01-01", probationEndsOn: null, confirmedOn: null, lastWorkingDay: null,
  needsLogin: false, hasLogin: true, attendancePin: "701", mobile: "9800000001", ...over,
});
const record = {
  ...row("s1", "Asha Kumari"), gender: "female", dateOfBirth: "1990-04-02", email: "asha@example.org", emergencyName: "Ravi", emergencyPhone: "9899999999",
  lifecycle: "active", noticeGivenOn: null, exitReason: null, leftAt: null, contractEndsOn: null, asOf: "2026-01-01",
  job: { id: "j1", effectiveFrom: "2024-01-01", employmentType: "permanent", departmentId: "d-med", departmentName: "General Medicine", grade: "staff_nurse", designation: "Staff Nurse", managerStaffId: null, managerName: null, reason: "joined" },
  nextJob: null,
  checklist: [],
  links: { login: { userId: "u1", username: "asha.k", active: true }, attendancePin: "701", machine: null },
  suggestions: [],
};
const cred = (id: string, credentialKey: string, name: string, status: string, daysLeft: number | null) => ({
  id, credentialKey, name, reference: `REF-${id}`, validFrom: "2025-01-01", validTo: "2027-01-01", verifiedAt: status === "not_verified" ? null : "2025-01-02T00:00:00.000Z",
  verifiedBy: status === "not_verified" ? null : { userId: "u-hr2", name: "HR Two" }, addedBy: { userId: "u-hr", name: "HR Head" }, status, daysLeft, current: true,
});
const credentials = {
  asOf: "2026-01-01", needsLogin: false, clinicalGroup: "nurse", missingRegistration: false,
  credentials: [
    cred("c1", "nursing_council", "Nursing council registration", "valid", null),
    cred("c2", "bls", "BLS", "expiring", 30),
    cred("c3", "acls", "ACLS", "expired", null),
    cred("c4", "ventilator", "Ventilator certificate", "not_verified", null),
  ],
};
const privileges = {
  asOf: "2026-01-01",
  privileges: [{
    id: "p1", procedure: "Central line insertion", grantedOn: "2025-01-01", grantedBy: { userId: "u-hr", name: "HR Head" }, reviewDueOn: "2028-01-01",
    reviewDue: false, withdrawnOn: null, withdrawnReason: null, withdrawnBy: null,
  }],
};

const seen: string[] = [];
function stubApi(): void {
  seen.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    seen.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "u-hr" }, permissions: { hospital: ["hr.staff.read", "hr.staff.manage"], scoped: { department: {}, floor: {} } } });
    if (url.pathname === "/api/hr/staff" && (init?.method ?? "GET") === "GET") {
      return json({ asOf: "2026-01-01", total: 1, departments: [{ id: "d-med", name: "General Medicine" }], rows: [row("s1", "Asha Kumari")] });
    }
    if (url.pathname === "/api/hr/staff/s1") return json(record);
    if (url.pathname === "/api/hr/staff/s1/history") return json({ items: [] });
    if (url.pathname === "/api/hr/staff/s1/credentials") return json(credentials);
    if (url.pathname === "/api/hr/staff/s1/privileges") return json(privileges);
    return json({});
  }));
}
const lists = (): string[] => seen.filter((s) => s.startsWith("GET /api/hr/staff?") || s === "GET /api/hr/staff");

describe("HR credentials and privileges on the staff screen (spec #1179)", () => {
  beforeEach(() => { setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1179 D6: the drawer shows Credentials with the status words and Privileges; the Expired chip filters the list", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrStaff />, "/hr/staff");
    expect(await screen.findByTestId("hr-staff-row-s1")).toBeTruthy();

    await user.click(screen.getByTestId("hr-chip-expired"));
    await waitFor(() => expect(lists().some((s) => /[?&]credentials=expired/.test(s))).toBe(true));

    await user.click(screen.getByTestId("hr-staff-row-s1"));
    const drawer = await screen.findByTestId("hr-staff-drawer");
    const credSection = await within(drawer).findByTestId("hr-section-credentials");
    await waitFor(() => expect(within(credSection).getByText("Valid")).toBeTruthy());
    expect(within(credSection).getByText("Expires in 30 days")).toBeTruthy();
    expect(within(credSection).getByText("Expired")).toBeTruthy();
    expect(within(credSection).getByText("Not verified")).toBeTruthy();
    expect(within(credSection).getByText("Nursing council registration")).toBeTruthy();

    const privSection = within(drawer).getByTestId("hr-section-privileges");
    await waitFor(() => expect(within(privSection).getByText("Central line insertion")).toBeTruthy());
  });
});
