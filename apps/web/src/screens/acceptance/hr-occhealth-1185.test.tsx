import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { HrOccHealth } from "../hr-occhealth";

/**
 * SPEC #1185 D6 (web) — the occupational health register (`/hr/occhealth`, the staff health doctor's only):
 * the four due lists, and one person's register where the doctor records a hepatitis B dose, an exposure's
 * PEP start and a health check. The stub answers the server's shapes (`packages/contracts/src/hr-occhealth.ts`);
 * every status and due date comes from the server, so nothing here reads the clock.
 */
const person = (staffId: string, fullName: string) => ({ staffId, fullName, staffCode: `EMP-${staffId}`, departmentName: "General Medicine" });
const dueReply = {
  asOf: "2026-11-01",
  hepbDue: [{ ...person("s1", "Asha Kumari"), dose: "2", dueOn: "2026-10-20" }],
  titreDue: [{ ...person("s2", "Ravi Prasad"), dueOn: "2026-10-25" }],
  exposureFollowUpsDue: [{ ...person("s1", "Asha Kumari"), exposureId: "e1", followUp: "6w", dueOn: "2026-10-30" }],
  checksOverdue: [{ ...person("s3", "Mohan Lal"), dueOn: "2026-09-01" }],
};
const registerReply = {
  ...person("s1", "Asha Kumari"), asOf: "2026-11-01",
  hepb: {
    status: "in_progress", nextDueOn: "2026-10-20",
    schedule: [
      { dose: "1", dueOn: "2026-09-20", givenOn: "2026-09-20" },
      { dose: "2", dueOn: "2026-10-20", givenOn: null },
      { dose: "3", dueOn: "2027-03-20", givenOn: null },
    ],
    doses: [{ id: "d1", dose: "1", givenOn: "2026-09-20" }],
    titres: [],
  },
  exposures: [{
    id: "e1", occurredAt: "2026-09-18T04:30:00.000Z", kind: "needle_stick", sourceKnown: null, pepStartedAt: null,
    pepDelayMinutes: null, pepBand: null, reportedAt: "2026-09-18T04:40:00.000Z",
    followUps: [
      { key: "6w", dueOn: "2026-10-30", doneOn: null },
      { key: "3m", dueOn: "2026-12-18", doneOn: null },
      { key: "6m", dueOn: "2027-03-18", doneOn: null },
    ],
  }],
  checks: { nextDueOn: "2026-02-01", overdue: true, items: [] },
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
    if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "u-doc" }, permissions: { hospital: ["hr.occhealth.manage"], scoped: { department: {}, floor: {} } } });
    if (url.pathname === "/api/hr/occhealth/due") return json(dueReply);
    if (url.pathname === "/api/hr/occhealth/staff/s1" && method === "GET") return json(registerReply);
    if (url.pathname.startsWith("/api/hr/occhealth/staff/s1/") && method === "POST") return json(registerReply, 201);
    if (url.pathname === "/api/hr/occhealth/exposures/e1" && method === "POST") return json(registerReply);
    return json({});
  }));
}

describe("HR-7 occupational health register on the web (spec #1185)", () => {
  beforeEach(() => { setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1185 D6: the register screen shows the four due lists", async () => {
    renderWithRouter(<HrOccHealth />, "/hr/occhealth");
    expect(await screen.findByTestId("hr-occhealth-hepb-due-s1")).toHaveTextContent("Asha Kumari");
    expect(screen.getByTestId("hr-occhealth-hepb-due-s1")).toHaveTextContent("EMP-s1");
    expect(screen.getByTestId("hr-occhealth-titre-due-s2")).toHaveTextContent("Ravi Prasad");
    expect(screen.getByTestId("hr-occhealth-fu-due-e1-6w")).toHaveTextContent("Asha Kumari");
    expect(screen.getByTestId("hr-occhealth-check-overdue-s3")).toHaveTextContent("Mohan Lal");
  });

  it("spec #1185 D6: a person's register records a dose, an exposure's PEP start and a health check", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrOccHealth />, "/hr/occhealth");
    await user.click(await screen.findByTestId("hr-occhealth-open-s1"));
    const panel = await screen.findByTestId("hr-occhealth-person");
    expect(await within(panel).findByTestId("hr-occhealth-hepb-status")).toHaveTextContent(/In progress/);

    // A hepatitis B dose.
    await user.selectOptions(within(panel).getByTestId("hr-occhealth-dose-select"), "2");
    const doseDate = within(panel).getByTestId("hr-occhealth-dose-date");
    await user.clear(doseDate);
    await user.type(doseDate, "2026-10-21");
    await user.click(within(panel).getByTestId("hr-occhealth-dose-save"));
    await waitFor(() => expect(posted.find((p) => p.path === "/api/hr/occhealth/staff/s1/hepb-doses")).toBeTruthy());
    expect(posted.find((p) => p.path === "/api/hr/occhealth/staff/s1/hepb-doses")!.body).toEqual({ dose: "2", givenOn: "2026-10-21" });

    // The exposure: PEP started at 11:30 IST on the day.
    const exposure = within(panel).getByTestId("hr-occhealth-exposure-e1");
    const pep = within(exposure).getByTestId("hr-occhealth-pep-at");
    await user.clear(pep);
    await user.type(pep, "2026-09-18T11:30");
    await user.click(within(exposure).getByTestId("hr-occhealth-pep-save"));
    await waitFor(() => expect(posted.find((p) => p.path === "/api/hr/occhealth/exposures/e1")).toBeTruthy());
    const sent = posted.find((p) => p.path === "/api/hr/occhealth/exposures/e1")!.body as { pepStartedAt: string };
    expect(new Date(sent.pepStartedAt).toISOString()).toBe("2026-09-18T06:00:00.000Z");

    // A health check.
    const checkDate = within(panel).getByTestId("hr-occhealth-check-date");
    await user.clear(checkDate);
    await user.type(checkDate, "2026-10-31");
    await user.selectOptions(within(panel).getByTestId("hr-occhealth-check-outcome"), "fit_with_advice");
    await user.click(within(panel).getByTestId("hr-occhealth-check-save"));
    await waitFor(() => expect(posted.find((p) => p.path === "/api/hr/occhealth/staff/s1/checks")).toBeTruthy());
    expect(posted.find((p) => p.path === "/api/hr/occhealth/staff/s1/checks")!.body).toEqual({ doneOn: "2026-10-31", outcome: "fit_with_advice" });
  });
});
