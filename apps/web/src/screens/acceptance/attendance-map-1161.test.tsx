import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithProviders } from "../../test-utils";
import { AdminUsers } from "../admin-users";

/**
 * SPEC #1161 — mobile and Aadhaar live IN the Users drawer (no separate dialog), and the New user
 * form takes an Aadhaar. What is asserted is what the screen sends and what it shows back.
 */
type Reply = { status: number; body: unknown };
type Handler = Reply | (() => Reply);

function mockRoutes(handlers: Record<string, Handler>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const handler = handlers[`${init?.method ?? "GET"} ${raw.split("?")[0]!}`];
    if (handler === undefined) return new Response("{}", { status: 404 });
    const reply = typeof handler === "function" ? handler() : handler;
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }));
}
function callsTo(method: string, path: string): { body: unknown }[] {
  return vi.mocked(fetch).mock.calls
    .filter(([input, init]) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return (init?.method ?? "GET") === method && raw.split("?")[0] === path;
    })
    .map(([, init]) => ({ body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined }));
}

const ASHA = {
  id: "u-asha", username: "asha", fullName: "Asha Verma", staffCode: "S-0001", active: true, hasPin: true,
  mustChangePassword: false, roles: [{ assignmentId: "a-1", roleKey: "front_office", scopeType: "hospital", scopeId: null }],
};
const ROSTER: Reply = { status: 200, body: { users: [ASHA], fullAdministrators: 2 } };
const CATALOGUE: Reply = { status: 200, body: { assignableScopes: ["hospital"], roles: [
  { key: "front_office", title: "Front Office", permissions: ["patients.read"], holders: 1, grantsAccessAuthority: false },
] } };

describe("Users drawer: mobile and Aadhaar in place (spec #1161)", () => {
  beforeEach(() => { setToken("tok-1"); });
  afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

  it("spec #1161 D7: mobile and Aadhaar save inside the drawer; the Aadhaar is shown back only as XXXX XXXX 1234", async () => {
    let mobile: string | null = null;
    let aadhaar: string | null = null;
    const view = () => ({ userId: "u-asha", mobile, aadhaar, attendance: mobile === null ? "not_linked" : "linked" });
    mockRoutes({
      "GET /api/admin/users": ROSTER,
      "GET /api/admin/roles": CATALOGUE,
      "GET /api/admin/users/identity": () => ({ status: 200, body: { aadhaarConfigured: true, todayShown: false, users: [view()] } }),
      "POST /api/admin/users/u-asha/identity": () => {
        const body = JSON.parse(vi.mocked(fetch).mock.calls.at(-1)![1]!.body as string) as { mobile?: string; aadhaar?: string };
        if (body.mobile !== undefined) mobile = body.mobile;
        if (body.aadhaar !== undefined) aadhaar = "XXXX XXXX 1234";
        return { status: 200, body: view() };
      },
    });
    renderWithProviders(<AdminUsers />);
    await userEvent.click(await screen.findByTestId("admin-open-asha"));
    const drawer = await screen.findByTestId("admin-user-drawer");

    // No dialog: the boxes are in the drawer itself.
    await userEvent.type(await within(drawer).findByTestId("admin-identity-mobile"), "9876501234");
    await userEvent.click(within(drawer).getByTestId("admin-identity-mobile-save"));
    await waitFor(() => expect(callsTo("POST", "/api/admin/users/u-asha/identity")).toEqual([{ body: { mobile: "9876501234" } }]));
    expect(screen.queryByTestId("admin-identity-panel")).not.toBeInTheDocument();

    await userEvent.type(within(drawer).getByTestId("admin-identity-aadhaar"), "2345 6789 1234");
    await userEvent.click(within(drawer).getByTestId("admin-identity-aadhaar-save"));
    await waitFor(() => expect(callsTo("POST", "/api/admin/users/u-asha/identity")[1]).toEqual({ body: { aadhaar: "2345 6789 1234" } }));
    expect(await within(drawer).findByTestId("admin-identity-aadhaar-masked")).toHaveTextContent("XXXX XXXX 1234");
    expect(within(drawer).queryByTestId("admin-identity-aadhaar")).not.toBeInTheDocument();
    expect(drawer.textContent).not.toContain("2345 6789 1234");
    expect(drawer.textContent).not.toContain("234567891234");
  });

  it("spec #1161 D8: a new user created with an Aadhaar has it saved through the identity route", async () => {
    mockRoutes({
      "GET /api/admin/users": ROSTER,
      "GET /api/admin/roles": CATALOGUE,
      "GET /api/admin/users/identity": { status: 200, body: { aadhaarConfigured: true, todayShown: false, users: [] } },
      "POST /api/admin/users": { status: 201, body: { id: "u-new" } },
      "POST /api/admin/users/u-new/identity": { status: 200, body: { userId: "u-new", mobile: "9876512345", aadhaar: "XXXX XXXX 1234", attendance: "not_linked" } },
      "POST /api/admin/users/u-new/roles": { status: 201, body: { assignmentId: "a-7" } },
    });
    renderWithProviders(<AdminUsers />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "New user" }));
    const drawer = screen.getByTestId("admin-new-user");
    await user.type(within(drawer).getByLabelText("Full name"), "Rekha Gupta");
    await user.type(within(drawer).getByLabelText("Mobile"), "9876512345");
    await user.type(await within(drawer).findByLabelText("Aadhaar"), "2345 6789 1234");
    await user.click(within(drawer).getByLabelText("Full name"));
    await user.keyboard("{Alt>}s{/Alt}");

    await waitFor(() => expect(callsTo("POST", "/api/admin/users/u-new/identity").map((c) => c.body)).toEqual([
      { mobile: "9876512345" }, { aadhaar: "2345 6789 1234" },
    ]));
    expect(await screen.findByTestId("admin-notice")).toHaveTextContent("rekha.gupta was added");
  });
});
