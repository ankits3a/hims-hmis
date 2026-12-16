import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { AuthProvider } from "../lib/auth";
import { setToken } from "../lib/api";
import { router } from "../router";

/**
 * #1168 — the header's search button advertised F8 on every screen, but F8 opens the search only where a screen binds
 * it (every Stores screen, the pharmacy office's Today, Desk One); the shell leaves F8 to each seat. Everywhere else
 * F8 did nothing. The keycap now names a key that works on the screen under it: F8 where the screen binds it, `/`
 * (the shell's own search key) everywhere else.
 */
type Perms = { hospital: string[]; scoped: { department: Record<string, string[]>; floor: Record<string, string[]> } };
const perms = (hospital: string[]): Perms => ({ hospital, scoped: { department: {}, floor: {} } });

function mock(routes: Record<string, unknown>, p: Perms): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const method = init?.method ?? "GET";
    const json = (b: unknown, status = 200): Response => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: p });
    const hit = routes[`${method} ${path}`];
    if (hit === undefined) return json(path.startsWith("/stores") ? { message: "nf" } : [], path.startsWith("/stores") ? 404 : 200);
    return json(hit);
  }));
}

function renderApp(path: string): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider><RouterProvider router={router} history={createMemoryHistory({ initialEntries: [path] })} /></AuthProvider>
    </QueryClientProvider>,
  );
}

/** The keycap inside the header's search button (`button.find`, the shell's markup before and after the fix). */
const keycap = (): HTMLElement | null => document.querySelector<HTMLElement>("header button.find .kb, button.find .kb");
const keycapReads = async (text: RegExp): Promise<void> => { await waitFor(() => expect(keycap()).toHaveTextContent(text), { timeout: 8000 }); };

beforeEach(() => {
  setToken("t");
  window.scrollTo = (): void => {}; // jsdom has none; the router calls it on every navigation
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("#1168 the header's search keycap names a key that works on the screen", () => {
  it("'/' on a screen that does not bind F8, F8 on a Stores screen (where F8 opens the finder), '/' again after leaving it", async () => {
    mock({ "GET /admin/users": { users: [] }, "GET /admin/users/identity": { people: [] }, "GET /admin/roles": { roles: [], assignableScopes: ["hospital"] }, "GET /stores/categories": { categories: [] }, "GET /stores/items": { items: [] } },
      perms(["auth.users.manage", "stores.masters.manage"]));
    renderApp("/admin/users");
    await keycapReads(/^\/$/);
    expect(screen.queryByText("F8")).toBeNull();

    await act(async () => { await router.navigate({ to: "/stores" }); });
    await screen.findByTestId("stores-dock", {}, { timeout: 8000 });
    await keycapReads(/^F8$/);

    await act(async () => { await router.navigate({ to: "/admin/users" }); });
    await waitFor(() => expect(screen.queryByTestId("stores-dock")).toBeNull(), { timeout: 8000 });
    await keycapReads(/^\/$/);
  }, 30_000);
});
