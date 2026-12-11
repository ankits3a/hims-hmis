import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { HrCases } from "../hr-cases";

/**
 * SPEC #1184 D6 (web) — `/hr/cases`: the list of the kinds the viewer may open (number, kind, opened on, status,
 * the next clock date, "Due soon" in red), a New case form, and a case view with its step log and "Add step",
 * which offers only the allowed next steps. The stub answers the contract's shapes
 * (`packages/contracts/src/hr-cases.ts`); nothing here reads the clock.
 */
const row = (id: string, kind: string, number: string, status: string, nextDue: { clock: string; date: string } | null, dueSoon: boolean) => ({
  id, kind, number, status, openedOn: "2026-11-01", incidentOn: "2026-10-20", closedOn: null, nextDue, dueSoon,
});
const cases: Record<string, unknown[]> = {
  grievance: [row("g1", "grievance", "GR/2026/0001", "received", { clock: "decide_by", date: "2026-12-01" }, true)],
  discipline: [row("d1", "discipline", "DC/2026/0001", "charge_issued", { clock: "reply_due", date: "2026-11-08" }, false)],
  posh: [row("p1", "posh", "IC/2026/0001", "received", { clock: "inquiry_by", date: "2027-01-30" }, false)],
};
const g1View = {
  ...cases.grievance![0] as object,
  subject: { staffId: "s1", fullName: "Subject Person", staffCode: "EMP-1" },
  complainant: { staffId: "s2", fullName: "Complainant Person", staffCode: "EMP-2" },
  decideBy: "2026-12-01", inquiryBy: null, actionBy: null, replyDue: null, appealUntil: null, lateReason: null,
  nextSteps: ["acknowledged"],
  steps: [{ id: "st1", step: "received", onDate: "2026-11-01", by: { userId: "u-hr", name: "Meena Sinha" }, text: "Shift swaps refused", createdAt: "2026-11-01T05:00:00.000Z" }],
};
const people = { people: [{ id: "s1", fullName: "Subject Person", staffCode: "EMP-1" }, { id: "s2", fullName: "Complainant Person", staffCode: "EMP-2" }] };

let posted: { path: string; body: unknown }[] = [];
let held: string[] = [];

function stubApi(): void {
  posted = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const method = init?.method ?? "GET";
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (method !== "GET") posted.push({ path: url.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
    if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "u-hr" }, permissions: { hospital: held, scoped: { department: {}, floor: {} } } });
    if (url.pathname === "/api/hr/cases" && method === "GET") return json({ asOf: "2026-11-25", cases: cases[url.searchParams.get("kind") ?? ""] ?? [] });
    if (url.pathname === "/api/hr/cases" && method === "POST") return json({ ...g1View, id: "g2", number: "GR/2026/0002" }, 201);
    if (url.pathname === "/api/hr/cases/people") return json(people);
    if (url.pathname === "/api/hr/cases/g1" && method === "GET") return json(g1View);
    if (url.pathname === "/api/hr/cases/g1/steps") return json({ ...g1View, status: "acknowledged", nextSteps: ["decided"] }, 201);
    return json({});
  }));
}

describe("HR-6 case files on the web (spec #1184)", () => {
  beforeEach(() => { setToken("tok-1"); held = ["hr.staff.read", "hr.staff.manage", "hr.grievance.manage", "hr.discipline.manage"]; stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1184 D6: the case screen renders only the kinds the viewer may open, with the next clock and Due soon", async () => {
    renderWithRouter(<HrCases />, "/hr/cases");
    expect(await screen.findByTestId("hr-tab-cases")).toBeTruthy();
    await screen.findByTestId("hr-cases-kind-grievance");
    expect(screen.getByTestId("hr-cases-kind-discipline")).toBeTruthy();
    expect(screen.queryByTestId("hr-cases-kind-posh")).toBeNull();
    const r = await screen.findByTestId("hr-case-row-g1");
    expect(r).toHaveTextContent("GR/2026/0001");
    expect(r).toHaveTextContent("Received");
    expect(r).toHaveTextContent("1 December 2026");
    expect(within(r).getByTestId("hr-case-due-soon")).toHaveTextContent("Due soon");
  });

  it("spec #1184 D6: a POSH committee member sees POSH cases only", async () => {
    held = ["hr.posh.manage"];
    renderWithRouter(<HrCases />, "/hr/cases");
    await screen.findByTestId("hr-case-row-p1");
    expect(screen.getByTestId("hr-cases-kind-posh")).toBeTruthy();
    expect(screen.queryByTestId("hr-cases-kind-grievance")).toBeNull();
    expect(screen.queryByTestId("hr-cases-kind-discipline")).toBeNull();
    expect(screen.queryByTestId("hr-case-row-g1")).toBeNull();
  });

  it("spec #1184 D6: New case opens a case", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrCases />, "/hr/cases");
    await screen.findByTestId("hr-case-row-g1");
    await user.click(screen.getByTestId("hr-case-new"));
    const form = await screen.findByTestId("hr-case-form");
    await waitFor(() => expect(within(form).getAllByRole("option", { name: /Subject Person/ }).length).toBeGreaterThan(0));
    await user.selectOptions(within(form).getByTestId("hr-case-subject"), "s1");
    await user.selectOptions(within(form).getByTestId("hr-case-complainant"), "s2");
    await user.type(within(form).getByTestId("hr-case-incident"), "2026-10-20");
    await user.type(within(form).getByTestId("hr-case-text"), "Shift swaps refused");
    await user.click(within(form).getByTestId("hr-case-open"));
    await waitFor(() => expect(posted).toContainEqual({ path: "/api/hr/cases", body: {
      kind: "grievance", subjectStaffId: "s1", complainantStaffId: "s2", incidentOn: "2026-10-20", text: "Shift swaps refused",
    } }));
  });

  it("spec #1184 D6: a case view shows the step log and Add step offers only the allowed next steps", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrCases />, "/hr/cases");
    await user.click(await screen.findByTestId("hr-case-row-g1"));
    const v = await screen.findByTestId("hr-case-view");
    await waitFor(() => expect(within(v).getByTestId("hr-case-steps")).toHaveTextContent("Shift swaps refused"));
    expect(v).toHaveTextContent("Subject Person");
    const select = within(v).getByTestId("hr-case-step-select");
    expect(within(select).getAllByRole("option").map((o) => (o as HTMLOptionElement).value).filter((x) => x !== "")).toEqual(["acknowledged"]);
    await user.selectOptions(select, "acknowledged");
    await user.type(within(v).getByTestId("hr-case-step-text"), "Told the person in writing");
    await user.click(within(v).getByTestId("hr-case-step-add"));
    await waitFor(() => expect(posted.find((p) => p.path === "/api/hr/cases/g1/steps")?.body).toEqual(expect.objectContaining({
      step: "acknowledged", text: "Told the person in writing",
    })));
  });
});
