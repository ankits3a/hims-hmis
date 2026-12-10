import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { HrStaff } from "../hr-staff";
import { HrTraining } from "../hr-training";

/**
 * SPEC #1181 D6 (web) — the HR Training tab shows a card per course with its overdue and due-soon counts,
 * records a session for the people ticked, and the staff drawer has a Training section.
 *
 * The stub answers the server's shapes (`packages/contracts/src/hr-training.ts`). Every status comes from
 * the server, so nothing here reads the clock.
 */
const courses = [
  { key: "induction", name: "Induction (fire safety, biomedical waste, infection control, hand hygiene, patient rights, emergency codes, POSH awareness, data privacy)", audience: "everyone", validityMonths: null, dueAfterJoiningDays: 7, active: true },
  { key: "bls", name: "Basic Life Support", audience: "clinical", validityMonths: 24, dueAfterJoiningDays: 30, active: true },
  { key: "fire_drill", name: "Fire drill", audience: "everyone", validityMonths: 12, dueAfterJoiningDays: 30, active: true },
  { key: "nursing_competency", name: "Nursing competency assessment", audience: "nurses", validityMonths: 12, dueAfterJoiningDays: 30, active: true },
];
const dueReply = {
  asOf: "2026-11-01",
  rows: [
    { staffId: "s1", fullName: "Asha Kumari", staffCode: "EMP-s1", departmentName: "General Medicine", courseKey: "bls", status: "overdue", dueOn: null, validUntil: "2026-10-01" },
    { staffId: "s2", fullName: "Ravi Prasad", staffCode: "EMP-s2", departmentName: "General Medicine", courseKey: "bls", status: "due_soon", dueOn: null, validUntil: "2026-11-20" },
  ],
  counts: [
    { courseKey: "induction", overdue: 0, dueSoon: 0 },
    { courseKey: "bls", overdue: 3, dueSoon: 5 },
    { courseKey: "fire_drill", overdue: 0, dueSoon: 2 },
    { courseKey: "nursing_competency", overdue: 1, dueSoon: 0 },
  ],
};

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
const rec = { id: "r1", courseKey: "bls", doneOn: "2024-10-01", validUntil: "2026-10-01", sessionId: "ses1", trainerName: "Sister Mary", note: null, recordedBy: { userId: "u-hr", name: "HR Head" }, voidedAt: null, voidedBy: null, voidReason: null };
const staffTraining = {
  staffId: "s1", asOf: "2026-11-01",
  courses: [
    { courseKey: "induction", name: courses[0]!.name, status: "done", dueOn: null, validUntil: null, last: { ...rec, id: "r0", courseKey: "induction", validUntil: null }, history: [] },
    { courseKey: "bls", name: "Basic Life Support", status: "overdue", dueOn: null, validUntil: "2026-10-01", last: rec, history: [rec] },
    { courseKey: "fire_drill", name: "Fire drill", status: "due_soon", dueOn: "2026-11-10", validUntil: null, last: null, history: [] },
    { courseKey: "nursing_competency", name: "Nursing competency assessment", status: "not_needed", dueOn: null, validUntil: null, last: null, history: [] },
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
    if (url.pathname === "/api/hr/training/courses") return json({ courses });
    if (url.pathname === "/api/hr/training/due") return json(dueReply);
    if (url.pathname === "/api/hr/training/sessions" && method === "POST") return json({ sessionId: "ses9", records: [] }, 201);
    if (url.pathname === "/api/hr/staff" && method === "GET") {
      return json({ asOf: "2026-11-01", total: rows.length, departments: [{ id: "d-med", name: "General Medicine" }], rows });
    }
    if (url.pathname === "/api/hr/staff/s1") return json(record);
    if (url.pathname === "/api/hr/staff/s1/history") return json({ items: [] });
    if (url.pathname === "/api/hr/staff/s1/credentials") return json({ asOf: "2026-01-01", needsLogin: false, clinicalGroup: "nurse", missingRegistration: false, credentials: [] });
    if (url.pathname === "/api/hr/staff/s1/privileges") return json({ asOf: "2026-01-01", privileges: [] });
    if (url.pathname === "/api/hr/staff/s1/leave") return json({ staffId: "s1", asOf: "2026-11-01", balances: [], ledger: [] });
    if (url.pathname === "/api/hr/staff/s1/training") return json(staffTraining);
    return json({});
  }));
}

describe("HR-3 training register on the web (spec #1181)", () => {
  beforeEach(() => { setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1181 D6: the Training tab shows a card per course with its overdue and due-soon counts, and the due list", async () => {
    renderWithRouter(<HrTraining />, "/hr/training");
    const bls = await screen.findByTestId("hr-training-card-bls");
    expect(bls).toHaveTextContent("Basic Life Support");
    await waitFor(() => expect(within(bls).getByTestId("hr-training-card-overdue")).toHaveTextContent("3"));
    expect(within(bls).getByTestId("hr-training-card-due-soon")).toHaveTextContent("5");
    expect(screen.getByTestId("hr-training-card-nursing_competency")).toHaveTextContent("Nursing competency assessment");
    expect(screen.getByTestId("hr-training-card-induction")).toBeTruthy();
    expect(screen.getByTestId("hr-training-card-fire_drill")).toBeTruthy();
    expect(await screen.findByTestId("hr-training-due-s1-bls")).toHaveTextContent("Asha Kumari");
    expect(screen.getByTestId("hr-training-due-s2-bls")).toHaveTextContent("Ravi Prasad");
  });

  it("spec #1181 D6: Record a session sends the course, the date, the trainer and the people ticked", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrTraining />, "/hr/training");
    await user.click(await screen.findByTestId("hr-training-record"));
    const form = await screen.findByTestId("hr-training-session");
    await user.selectOptions(within(form).getByTestId("hr-training-session-course"), "bls");
    const date = within(form).getByTestId("hr-training-session-date");
    await user.clear(date);
    await user.type(date, "2026-10-30");
    await user.type(within(form).getByTestId("hr-training-session-trainer"), "Sister Mary");
    await user.click(await within(form).findByTestId("hr-training-pick-s1"));
    await user.click(within(form).getByTestId("hr-training-pick-s2"));
    await user.click(within(form).getByTestId("hr-training-session-save"));
    await waitFor(() => expect(posted.find((p) => p.path === "/api/hr/training/sessions")).toBeTruthy());
    expect(posted.find((p) => p.path === "/api/hr/training/sessions")!.body).toEqual(expect.objectContaining({
      courseKey: "bls", heldOn: "2026-10-30", trainerName: "Sister Mary", staffIds: expect.arrayContaining(["s1", "s2"]),
    }));
  });

  it("spec #1181 D6: the staff drawer has a Training section with each course's status, and the list has a Training overdue chip", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrStaff />, "/hr/staff");
    expect(await screen.findByTestId("hr-chip-training-overdue")).toBeTruthy();
    await user.click(await screen.findByTestId("hr-staff-row-s1"));
    const drawer = await screen.findByTestId("hr-staff-drawer");
    const training = await within(drawer).findByTestId("hr-section-training");
    await waitFor(() => expect(within(training).getByTestId("hr-training-course-bls")).toHaveTextContent("Overdue"));
    expect(within(training).getByTestId("hr-training-course-fire_drill")).toHaveTextContent("Due soon");
    expect(within(training).getByTestId("hr-training-course-induction")).toHaveTextContent("Done");
    expect(within(training).getByTestId("hr-training-course-nursing_competency")).toHaveTextContent("Not needed");
  });
});
