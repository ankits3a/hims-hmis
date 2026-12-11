import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { HrStaff } from "../hr-staff";

/**
 * SPEC #1178 D10 — the web screen `/hr/staff`: the list from the API, search and every chip as a
 * query to the server, a person's drawer with its five sections, and the New staff drawer.
 *
 * The stub answers the server's shapes (`packages/contracts/src/hr-staff.ts`); nothing here pins a date
 * the screen reads from the clock.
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
  checklist: [{ list: "joining", itemKey: "documents", status: "open", doneBy: null, doneAt: null, note: null }],
  links: { login: { userId: "u1", username: "asha.k", active: true }, attendancePin: "701", machine: { pin: "701", name: "Asha K", dept: "General Medicine", status: "active" } },
  suggestions: [],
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
      return json({ asOf: "2026-01-01", total: 2, departments: [{ id: "d-med", name: "General Medicine" }], rows: [row("s1", "Asha Kumari"), row("s2", "Bimal Das", { status: "on_notice", employmentType: "to_confirm", hasLogin: false, attendancePin: null })] });
    }
    if (url.pathname === "/api/hr/staff/s1") return json(record);
    if (url.pathname === "/api/hr/staff/s1/history") return json({ items: [{ kind: "joined", at: "2024-01-01T04:30:00.000Z", effectiveFrom: "2024-01-01", who: { userId: "u-hr", name: "HR Head" }, why: "joined" }] });
    return json({});
  }));
}
const lists = (): string[] => seen.filter((s) => s.startsWith("GET /api/hr/staff?") || s === "GET /api/hr/staff");

describe("HR staff screen (spec #1178)", () => {
  beforeEach(() => { setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1178 D10: the list renders from the API; search and each chip ask the server; a person's drawer shows Job, Contact, Links, Checklist and History; New staff opens its drawer", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrStaff />, "/hr/staff");
    expect(await screen.findByTestId("hr-staff-row-s1")).toBeTruthy();
    expect(screen.getByTestId("hr-staff-row-s2")).toBeTruthy();
    expect(within(screen.getByTestId("hr-staff-row-s1")).getByText("Asha Kumari")).toBeTruthy();

    await user.type(screen.getByTestId("hr-staff-search"), "asha");
    await waitFor(() => expect(lists().some((s) => /[?&]q=asha/.test(s))).toBe(true));

    await user.selectOptions(screen.getByTestId("hr-filter-type"), "fixed_term");
    await waitFor(() => expect(lists().some((s) => /[?&]type=fixed_term/.test(s))).toBe(true));
    await user.selectOptions(screen.getByTestId("hr-filter-status"), "on_notice");
    await waitFor(() => expect(lists().some((s) => /[?&]status=on_notice/.test(s))).toBe(true));
    await waitFor(() => expect(within(screen.getByTestId("hr-filter-department")).getAllByRole("option").length).toBeGreaterThan(1));
    await user.selectOptions(screen.getByTestId("hr-filter-department"), "d-med");
    await waitFor(() => expect(lists().some((s) => /[?&]departmentId=d-med/.test(s))).toBe(true));
    await user.click(screen.getByTestId("hr-chip-needs-login"));
    await waitFor(() => expect(lists().some((s) => /[?&]needsLogin=true/.test(s))).toBe(true));
    await user.click(screen.getByTestId("hr-chip-no-pin"));
    await waitFor(() => expect(lists().some((s) => /[?&]noPin=true/.test(s))).toBe(true));
    await user.click(screen.getByTestId("hr-chip-to-confirm"));
    await waitFor(() => expect(lists().some((s) => /[?&]toConfirm=true/.test(s))).toBe(true));
    await user.click(screen.getByTestId("hr-chip-probation"));
    await waitFor(() => expect(lists().some((s) => /[?&]probationDueDays=30/.test(s))).toBe(true));

    await user.click(screen.getByTestId("hr-staff-row-s1"));
    const drawer = await screen.findByTestId("hr-staff-drawer");
    await waitFor(() => expect(seen.some((s) => s.startsWith("GET /api/hr/staff/s1"))).toBe(true));
    for (const section of ["job", "contact", "links", "checklist", "history"]) {
      expect(within(drawer).getByTestId(`hr-section-${section}`)).toBeTruthy();
    }
    await waitFor(() => expect(within(drawer).getByText("asha.k")).toBeTruthy());
    expect(within(drawer).getByText("asha@example.org")).toBeTruthy();

    await user.click(screen.getByTestId("hr-new-staff"));
    expect(await screen.findByTestId("hr-new-staff-drawer")).toBeTruthy();
  });
});
