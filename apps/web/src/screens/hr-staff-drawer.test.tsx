import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { HrStaff } from "./hr-staff";

/** #1178 — the drawer's Edit details form and the Change form's department and manager pickers. */
const row = (id: string, fullName: string, over: Record<string, unknown> = {}) => ({
  id, staffCode: `EMP-${id}`, fullName, status: "active", employmentType: "permanent", departmentId: "d-med", departmentName: "General Medicine",
  designation: "Staff Nurse", grade: "staff_nurse", joiningDate: "2024-01-01", probationEndsOn: null, confirmedOn: null, lastWorkingDay: null,
  needsLogin: false, hasLogin: true, attendancePin: "701", mobile: "9800000001", ...over,
});
const record = {
  ...row("s1", "Asha Kumari"), gender: "female", dateOfBirth: null, email: "asha@example.org", emergencyName: null, emergencyPhone: null,
  lifecycle: "active", noticeGivenOn: null, exitReason: null, leftAt: null, contractEndsOn: null, asOf: "2026-01-01",
  job: { id: "j1", effectiveFrom: "2024-01-01", employmentType: "permanent", departmentId: "d-med", departmentName: "General Medicine", grade: "staff_nurse", designation: "Staff Nurse", managerStaffId: null, managerName: null, reason: "joined" },
  nextJob: null, checklist: [],
  links: { login: { userId: "u1", username: "asha.k", active: true }, attendancePin: "701", machine: null },
  suggestions: [],
};

const sent: { method: string; path: string; body: unknown }[] = [];
function stubApi(): void {
  sent.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const method = init?.method ?? "GET";
    sent.push({ method, path: `${url.pathname}${url.search}`, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "u-hr" }, permissions: { hospital: ["hr.staff.read", "hr.staff.manage"], scoped: { department: {}, floor: {} } } });
    if (url.pathname === "/api/hr/staff" && method === "GET") {
      const q = url.searchParams.get("q");
      const rows = q === "bim" ? [row("s2", "Bimal Das")] : [row("s1", "Asha Kumari"), row("s2", "Bimal Das")];
      return json({ asOf: "2026-01-01", total: rows.length, departments: [{ id: "d-med", name: "General Medicine" }, { id: "d-sur", name: "Surgery" }], rows });
    }
    if (url.pathname === "/api/hr/staff/s1") return json(record);
    if (url.pathname === "/api/hr/staff/s1/history") return json({ items: [] });
    if (url.pathname === "/api/hr/staff/s1/changes") return json(record);
    return json({});
  }));
}

async function openAsha(): Promise<HTMLElement> {
  renderWithRouter(<HrStaff />, "/hr/staff");
  await userEvent.click(await screen.findByTestId("hr-staff-row-s1"));
  const drawer = await screen.findByTestId("hr-staff-drawer");
  await within(drawer).findByTestId("hr-section-contact");
  return drawer;
}

describe("HR staff drawer — details and job change pickers (#1178)", () => {
  beforeEach(() => { setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("Edit details sends only what changed, a cleared box as null, to PATCH /hr/staff/:id", async () => {
    const user = userEvent.setup();
    const drawer = await openAsha();
    await user.click(within(drawer).getByTestId("hr-act-details"));
    const mobile = within(drawer).getByTestId("hr-details-mobile");
    await user.clear(mobile);
    await user.type(mobile, "9811111111");
    await user.clear(within(drawer).getByTestId("hr-details-email"));
    await user.click(within(drawer).getByTestId("hr-details-save"));
    await waitFor(() => expect(sent.find((s) => s.method === "PATCH")).toBeTruthy());
    const patch = sent.find((s) => s.method === "PATCH")!;
    expect(patch.path).toBe("/api/hr/staff/s1");
    expect(patch.body).toEqual({ mobile: "9811111111", email: null });
  });

  it("Change offers the list's departments and a manager found by search, and sends their ids", async () => {
    const user = userEvent.setup();
    const drawer = await openAsha();
    await user.click(within(drawer).getByTestId("hr-act-change"));
    const dept = within(drawer).getByTestId("hr-change-department") as HTMLSelectElement;
    expect([...dept.options].map((o) => o.value)).toEqual(["", "d-med", "d-sur"]);
    await user.selectOptions(dept, "d-sur");
    await user.type(within(drawer).getByTestId("hr-manager-search"), "bim");
    await user.click(await within(drawer).findByTestId("hr-manager-option-s2"));
    expect(within(drawer).getByTestId("hr-manager-picked").textContent).toContain("EMP-s2");
    expect(sent.some((s) => s.method === "GET" && s.path === "/api/hr/staff?q=bim")).toBe(true);
    await user.type(within(drawer).getByLabelText(/Why/), "moved to surgery");
    await user.click(within(drawer).getByTestId("hr-change-save"));
    await waitFor(() => expect(sent.find((s) => s.method === "POST")).toBeTruthy());
    const post = sent.find((s) => s.method === "POST")!;
    expect(post.path).toBe("/api/hr/staff/s1/changes");
    expect(post.body).toMatchObject({ reason: "moved to surgery", departmentId: "d-sur", managerStaffId: "s2" });
  });
});
