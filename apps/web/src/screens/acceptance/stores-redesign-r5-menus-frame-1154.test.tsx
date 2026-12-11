import { act, cleanup, configure, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { setToken } from "../../lib/api";
import { AuthProvider } from "../../lib/auth";
import { router } from "../../router";

/**
 * ACCEPTANCE — issue #1154, spec docs/specs/1154-stores-redesign.md (owner APPROVED 2026-12-10), slice R5: D1 and D7.
 *
 * D1: "For each role, the menu contains exactly the Stores entries in item 1, in that order, and none under Admin." Item 1
 * as built and ruled (coordinator, 2026-12-10): the store manager reads Requests before To pick (the seeded materials head
 * holds `materials.stock.issue`); the storekeeper keeps To pick second (R2's locked D2); the tower's other readers keep
 * Requests. Grants are the seeded roles' exactly (`apps/core/scripts/seed-roles.ts` ROLE_MODEL); a department's in-charge
 * and HOD hold theirs AT the department. The Paying desk is the one Stores path outside the group, under Billing.
 *
 * D7: "Every Stores route renders inside PaperScreen with a search box …" — here, the frame half: each Stores route's
 * heading sits in a paper-and-pine screen (`.pp` stamped with `data-lang`, as `PaperScreen` and `StoresScreen` stamp it),
 * the route has a search box, and the Stores agent is its foot. The widths half (1920 / 1366 / 390: no clipped text, no
 * sideways scroll, 44 px phone targets) is browser-walk evidence: /opt/hmis-context/stores-ux-audit-2026-12-07/shots/redesign/r5/d7/.
 */
const SEEDED: Record<string, string[]> = {
  materials_head: [
    "materials.bills.accept_difference", "materials.bills.manage", "materials.counts.manage", "materials.counts.perform", "materials.grn.capture", "materials.grn.qc",
    "materials.items.manage", "materials.items.merge", "materials.items.read", "materials.payments.prepare", "materials.payments.record", "materials.po.raise",
    "materials.recall.manage", "materials.returns.approve", "materials.returns.manage", "materials.stock.issue", "materials.stock.read", "materials.stock.receive",
    "materials.stores.manage", "materials.vendors.manage", "materials.vendors.read", "materials.writeoffs.manage", "stores.assets.condemn", "stores.assets.manage",
    "stores.assets.read", "stores.audit.read", "stores.award.sign", "stores.buying.manage", "stores.gatepass.raise", "stores.grn.qc", "stores.holds.release",
    "stores.masters.manage", "stores.planner.manage", "stores.spend.read", "stores.tower.read",
  ],
  storekeeper: [
    "materials.counts.perform", "materials.grn.capture", "materials.items.read", "materials.stock.issue", "materials.stock.read", "materials.stock.receive",
    "materials.vendors.read", "pharmacy.coldchain.record", "stores.gatepass.raise", "stores.tower.read",
  ],
  department_store_incharge: ["stores.purchase.request", "stores.ses.confirm", "stores.shelf.read", "stores.shelf.work"],
  department_head: ["stores.assets.condemn", "stores.award.sign", "stores.grn.qc", "stores.indents.approve", "stores.purchase.request", "stores.ses.confirm", "stores.shelf.read"],
  support_staff: ["stores.carry"],
  security_guard: ["stores.gatepass.scan"],
  owner: ["stores.assets.read", "stores.audit.read", "stores.budget.manage", "stores.holds.release", "stores.spend.read", "stores.tower.read"],
  duty_manager: ["stores.nightstore.issue", "stores.tower.read"],
};
const AT_DEPARTMENT = new Set(["department_store_incharge", "department_head"]);

let grants: { hospital: string[]; department: string[] } = { hospital: [], department: [] };

function mock(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(raw, "http://x").pathname.replace(/^.*\/api/, "");
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") {
      return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: grants.hospital, scoped: { department: grants.department.length === 0 ? {} : { d1: grants.department }, floor: {} } } });
    }
    if (path === "/copilot/notice") return json({ seen: true });
    if (path === "/ops/mode") return json({ mode: "commissioning" });
    if (path === "/alerts") return json({ items: [] });
    if (path === "/me/desk") return json({ cards: [] });
    // Every Stores read refuses: each screen must still stand in its frame, with its search, in its refusal.
    return new Response(JSON.stringify({ statusCode: 404, message: "Not Found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }));
}

async function load(path: string): Promise<void> {
  window.scrollTo = (): void => {};
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
  try { sessionStorage.clear(); } catch { /* none */ }
  setToken("t-1");
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider><RouterProvider router={router} history={createMemoryHistory({ initialEntries: [path] })} /></AuthProvider>
    </QueryClientProvider>,
  );
  await act(async () => { await router.navigate({ to: path as "/stores" }); });
}

async function storesMenu(): Promise<string[]> {
  await waitFor(() => expect(document.getElementById("shell-nav-stores")).not.toBeNull());
  return within(document.getElementById("shell-nav-stores")!).getAllByRole("link").map((a) => `${a.textContent ?? ""} → ${a.getAttribute("href") ?? ""}`);
}
function strayStoresLinks(): string[] {
  return screen.getAllByRole("link")
    .filter((a) => (a.getAttribute("href") ?? "").startsWith("/stores") && a.parentElement?.id !== "shell-nav-stores")
    .map((a) => `${a.parentElement?.id ?? "?"}: ${a.getAttribute("href") ?? ""}`);
}

configure({ asyncUtilTimeout: 5000 });
beforeEach(() => { window.innerWidth = 1366; mock(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

describe("the Stores menu per role and the frame of every Stores route (spec #1154)", () => {
  it("spec #1154 D1: each seeded role's Stores menu is exactly item 1's entries, in order; nothing under Admin; Paying sits under Billing", async () => {
    const expected: Record<string, string[]> = {
      materials_head: ["Today", "Requests", "To pick", "Stock", "Receive goods", "Counts", "Buying", "Assets", "Gate passes", "Setup"],
      storekeeper: ["Today", "To pick", "Requests", "Stock", "Receive goods", "Counts", "Gate passes"],
      department_store_incharge: ["My shelf", "Ask for stock", "Arriving", "Service to confirm", "Buying"],
      department_head: ["To approve", "My shelf", "Service to confirm", "Buying"],
      support_staff: ["In my hands"],
      security_guard: ["Gate"],
      owner: ["Home", "Requests", "Buying", "Assets", "Control tower"],
      duty_manager: ["Home", "To pick", "Requests", "Control tower"],
    };
    const billing = new Set(["materials_head", "owner"]);
    for (const [role, list] of Object.entries(SEEDED)) {
      grants = AT_DEPARTMENT.has(role) ? { hospital: [], department: list } : { hospital: list, department: [] };
      await load("/merge");
      const menu = await storesMenu();
      expect({ role, menu: menu.map((m) => m.split(" → ")[0]) }).toEqual({ role, menu: expected[role] });
      expect({ role, stray: strayStoresLinks() }).toEqual({ role, stray: billing.has(role) ? ["shell-nav-billing: /stores/pay"] : [] });
      expect(document.getElementById("shell-nav-admin")?.querySelector('a[href^="/stores"]') ?? null).toBeNull();
      cleanup();
    }
  }, 120_000);

  it("spec #1154 D7: every Stores route stands in the paper-and-pine frame with a search box and the Stores agent at its foot", async () => {
    grants = { hospital: [...new Set([...SEEDED.materials_head!, ...SEEDED.storekeeper!, ...SEEDED.owner!, "stores.carry", "stores.gatepass.scan", "stores.nightstore.issue", "stores.indents.approve", "stores.shelf.read", "stores.shelf.work", "stores.ses.confirm", "stores.purchase.request"])], department: [] };
    const ROUTES = [
      "/stores", "/stores/stock", "/stores/requests", "/stores/receive-goods", "/stores/counts", "/stores/buy", "/stores/setup", "/stores/bulk",
      "/stores/shelf/s1", "/stores/approve", "/stores/pick", "/stores/receive", "/stores/porter", "/stores/gate", "/stores/passes", "/stores/tower",
      "/stores/assets", "/stores/asset", "/stores/assets/tag", "/stores/assets/round", "/stores/condemn", "/stores/pay", "/stores/services",
      "/stores/topup", "/stores/par", "/stores/tickets/t1",
    ];
    const bad: string[] = [];
    for (const path of ROUTES) {
      await load(path);
      const ok = await waitFor(() => {
        const h1 = document.querySelector("main h1, [data-testid] h1, h1");
        const frame = h1?.closest(".pp[data-lang]") ?? null;
        const search = frame?.querySelector('input[type="search"], .sw-search input, .stw-search input, .bu-search input, .sf-find input') ?? null;
        const dock = document.querySelector('[data-testid="stores-dock"]');
        if (h1 === null || frame === null || search === null || dock === null) throw new Error(`${path}: h1 ${String(h1 !== null)} frame ${String(frame !== null)} search ${String(search !== null)} dock ${String(dock !== null)}`);
        return true;
      }).catch((e: unknown) => { bad.push(String(e instanceof Error ? e.message : e)); return false; });
      void ok;
      cleanup();
    }
    expect(bad).toEqual([]);
  }, 240_000);
});
