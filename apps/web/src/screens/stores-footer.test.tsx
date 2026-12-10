import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { AuthProvider } from "../lib/auth";
import { setToken } from "../lib/api";
import { ShortcutLegend, useScreenKeys } from "../lib/keyboard";
import { router } from "../router";
import { renderWithRouter } from "../test-utils";
import { AgentDock } from "../components/agent-dock";
import * as assets from "./stores-assets";
import * as bulk from "./stores-bulk";
import * as buy from "./stores-buy";
import * as buying from "./stores-buying";
import * as desk from "./stores-desk";
import * as gate from "./stores-gate";
import * as par from "./stores-par";
import * as paying from "./stores-paying";
import * as services from "./stores-services";
import * as shelf from "./stores-shelf";
import * as stock from "./stores-stock";
import * as tickets from "./stores-tickets";
import * as today from "./stores-today";
import * as topup from "./stores-topup";
import * as tower from "./stores-tower";
import * as requests from "./stores-requests";
import * as goodsIn from "./stores-goods-in";
import * as counts from "./stores-counts";
import * as pay from "./stores-pay";
import type { WireTowerView } from "@hmis/contracts";

/**
 * #1154, owner 2026-12-08: "fix the footer", then "agent desk becomes the only footer". Every Stores screen showed the
 * front desk's legend ("F4 New patient · F7 Appointments · Ctrl+⏎ Confirm"), and on a phone it still took a row for
 * keys nobody has. Now every Stores route mounts the Stores copilot as the house dock (dark pine, `.pp` tokens), pinned
 * as the page's last element; wherever an `AgentDock` is mounted the shell's legend is not drawn; any other screen
 * keeps the desk legend; and below the shell's phone breakpoint (700 px) there is no legend anywhere.
 */
type Perms = { hospital: string[]; scoped: { department: Record<string, string[]>; floor: Record<string, string[]> } };
const perms = (hospital: string[], department: Record<string, string[]> = {}): Perms => ({ hospital, scoped: { department, floor: {} } });
/** Holds the desk's grants too, so the desk legend would show all four of its keys if it were drawn. */
const DESK_GRANTS = ["patients.register", "opd.appointments.read"];
const DESK_LEGEND = ["/ — Search", "F4 New patient", "F7 Appointments", "Ctrl+⏎ Confirm"];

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

/** The shell's key legend (either variant) or null: the one `<footer>` that carries "/ — Search". */
const legend = (): HTMLElement | null => [...document.querySelectorAll("footer")].find((f) => f.textContent?.includes("/ — Search")) ?? null;
const entries = (el: HTMLElement | null): (string | null)[] => (el === null ? [] : within(el).getAllByText(/./).map((s) => s.textContent));
const dock = (): React.ReactElement => <AgentDock answer={null} log={[]} onAsk={() => undefined} placeholder="ask" idle="idle" />;

const W = window.innerWidth;
const H = window.innerHeight;
beforeEach(() => {
  setToken("t");
  window.scrollTo = (): void => {}; // jsdom has none; the router calls it on every navigation
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); window.innerWidth = W; window.innerHeight = H; });

describe("where an agent dock is mounted, the dock is the only footer", () => {
  it("no legend while a dock is mounted; the desk's legend comes back, unchanged, once it is gone", () => {
    const { rerender } = render(<>{dock()}<ShortcutLegend can={() => true} /></>);
    expect(screen.getByTestId("agent-dock")).toBeInTheDocument();
    expect(legend()).toBeNull();
    expect(screen.queryByText("F4 New patient")).toBeNull();
    rerender(<ShortcutLegend can={() => true} />);
    expect(entries(legend())).toEqual(DESK_LEGEND);
  });

  it("the dock carries the keys that work there itself: F2 by the ask box and '/ — Search' (hidden on a phone)", () => {
    render(dock());
    const bar = screen.getByTestId("agent-dock");
    expect(within(bar).getByText("F2")).toBeInTheDocument();
    expect(within(bar).getByTestId("agent-dock-search")).toHaveTextContent("/ — Search");
    expect(within(bar).getByTestId("agent-dock-search")).toHaveClass("agent-dock-keys");
  });
});

/**
 * EVERY STORES ROUTE. The list is read off `router.tsx`'s own imports from `./screens/stores-*` (every name imported
 * there is a route component), so a new Stores screen is in this table the day it is routed. Each one, rendered with
 * nothing loaded, shows the Stores dock in the house palette and no legend under it.
 */
describe("every Stores route mounts the Stores dock and draws no legend", () => {
  const MODULES: Record<string, Record<string, unknown>> = {
    "stores-assets": assets, "stores-bulk": bulk, "stores-buy": buy, "stores-buying": buying, "stores-desk": desk, "stores-gate": gate, "stores-par": par,
    "stores-paying": paying, "stores-services": services, "stores-shelf": shelf, "stores-tickets": tickets, "stores-topup": topup, "stores-tower": tower,
    "stores-today": today, "stores-stock": stock,
    // #1154 (R3): Requests, Receive goods, Counts.
    "stores-requests": requests, "stores-goods-in": goodsIn, "stores-counts": counts,
    // #1154 (R10): the board's Paying desk (`/stores/pay`).
    "stores-pay": pay,
  };
  const routes: { file: string; name: string }[] = [];
  for (const m of readFileSync(join(__dirname, "..", "router.tsx"), "utf8").matchAll(/import\s*\{([^}]+)\}\s*from\s*"\.\/screens\/(stores-[a-z-]+)"/g)) {
    for (const name of m[1]!.split(",").map((s) => s.trim()).filter((s) => s !== "" && !s.startsWith("type "))) routes.push({ file: m[2]!, name });
  }

  it("found every Stores route component in router.tsx, and this file imports each module", () => {
    expect(routes.length).toBeGreaterThanOrEqual(21);
    const missing = [...new Set(routes.map((r) => r.file))].filter((f) => MODULES[f] === undefined);
    expect(missing, `import these modules into MODULES above: ${missing.join(", ")}`).toEqual([]);
  });

  it.each(routes)("$name ($file): the dock in `.pp`, no legend", async ({ file, name }) => {
    const Screen = MODULES[file]?.[name] as React.ComponentType<{ shelfId?: string; indentId?: string }> | undefined;
    expect(Screen, `${name} is not exported by ${file}`).toBeTypeOf("function");
    if (Screen === undefined) return;
    mock({}, perms([]));
    renderWithRouter(<><Screen shelfId="s1" indentId="t1" /><ShortcutLegend can={() => true} /></>);
    const docked = await screen.findByTestId("stores-dock");
    expect(docked).toHaveClass("pp");
    expect(within(docked).getByTestId("agent-dock")).toBeInTheDocument();
    expect(screen.getAllByTestId("agent-dock")).toHaveLength(1);
    await waitFor(() => expect(legend()).toBeNull());
  });

  it("the dock's idle line says what the Stores copilot answers, and that nothing changes before Send", async () => {
    mock({}, perms([]));
    renderWithRouter(<desk.StoresDesk />);
    const ticker = within(await screen.findByTestId("stores-dock")).getByTestId("agent-ticker");
    expect(ticker).toHaveTextContent(/where a ticket is/i);
    expect(ticker).toHaveTextContent(/low/i);
    expect(ticker).toHaveTextContent(/Send/);
  });

  it("the dock is the page's last element: after the screen, before nothing", async () => {
    mock({ "GET /stores/categories": { categories: [] }, "GET /stores/items": { items: [] } }, perms(["stores.masters.manage", ...DESK_GRANTS]));
    renderApp("/stores");
    const docked = await screen.findByTestId("stores-dock");
    // #1154 R2: the materials head's `/stores` is Today.
    expect(screen.getByTestId("stores-today").contains(docked)).toBe(true);
    expect(within(screen.getByTestId("stores-today")).getByRole("heading", { level: 1, name: "Today" }).compareDocumentPosition(docked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(docked.nextElementSibling).toBeNull();
    expect(docked.style.position).toBe("sticky");
    expect(docked.style.bottom).toBe("0px");
    await waitFor(() => expect(legend()).toBeNull());
    expect(screen.queryByText("F4 New patient")).toBeNull();
  });

  it("the tower's wall carries the dock as its own last row (the wall covers the shell), with no second copilot", async () => {
    window.innerWidth = 1366;
    window.innerHeight = 768;
    const VIEW: WireTowerView = {
      at: "2026-12-07T06:30:00.000Z",
      lanes: { requested: [], approved: [], picking: [], in_transit: [], delivered: [], stuck: [] },
      redCards: [], floors: [],
      numbers: { ticketsToday: 0, medianApprovalMin: null, medianDeliverMin: null, doubleSignedPct: null, openShorts: 0 },
    };
    mock({ "GET /stores/tower": VIEW }, perms(["stores.tower.read"]));
    renderWithRouter(<tower.StoresTower />);
    const wall = await screen.findByTestId("stores-tower");
    const docked = within(wall).getByTestId("stores-dock");
    expect(wall.lastElementChild).toBe(docked);
    expect(screen.getAllByTestId("agent-dock")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Ask" })).toBeNull();
  });

  it("the paper-and-pine palette that `.pp` scopes holds the dock's tokens", () => {
    const css = readFileSync(join(__dirname, "..", "styles", "paper-pine.css"), "utf8");
    const block = /((?:\.[a-z0-9]+,\s*)*\.pp(?:,\s*\.[a-z0-9]+)*)\s*\{([^}]*)\}/.exec(css);
    expect(block, "no rule in paper-pine.css whose selector list includes .pp").not.toBeNull();
    expect(block![2]).toMatch(/--agent:\s*#132420/);
    expect(block![2]).toMatch(/--agent-fg:/);
    expect(block![2]).toMatch(/--mint:/);
  });
});

describe("a screen with no dock keeps the desk legend", () => {
  it("with no screen keys and no dock, the legend reads the desk's four keys, in order", () => {
    render(<ShortcutLegend can={() => true} />);
    expect(entries(legend())).toEqual(DESK_LEGEND);
  });

  it("a Stores screen (it has the dock) hides it; once the screen is gone the desk's four come back", async () => {
    mock({}, perms([]));
    const app = renderWithRouter(<><desk.StoresDesk /><ShortcutLegend can={() => true} /></>);
    expect(await screen.findByTestId("stores-dock")).toBeInTheDocument();
    await waitFor(() => expect(legend()).toBeNull());
    app.unmount();
    render(<ShortcutLegend can={() => true} />);
    expect(entries(legend())).toEqual(DESK_LEGEND);
  });
});

describe("on a phone there is no legend", () => {
  /** Every `@media (max-width: 700px)` block in the shell's stylesheet, braces matched (the blocks nest rules). */
  function phoneBlocks(): string {
    const css = readFileSync(join(__dirname, "..", "styles", "shell.css"), "utf8");
    const out: string[] = [];
    for (const m of css.matchAll(/@media\s*\(max-width:\s*700px\)\s*\{/g)) {
      let depth = 1;
      let i = m.index + m[0].length;
      for (; i < css.length && depth > 0; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
      out.push(css.slice(m.index + m[0].length, i - 1));
    }
    if (out.length === 0) throw new Error("no 700 px block in shell.css — the parser, not the shell, is out of date");
    return out.join("\n");
  }
  /** The selector list of the phone-block rule that sets `display: none`, split on commas. */
  const hiddenOnPhone = (): string[] =>
    [...phoneBlocks().replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{[^}]*display:\s*none/g)].flatMap((m) => m[1]!.split(",").map((s) => s.trim()));

  it("the desk legend carries `shortcut-legend`, and the shell's 700 px (phone) block hides it and the dock's '/' hint", () => {
    render(<ShortcutLegend />);
    expect(legend()).toHaveClass("shortcut-legend");
    expect(hiddenOnPhone()).toEqual(expect.arrayContaining(["footer.shortcut-legend", ".agent-dock-keys"]));
  });

  it("a screen's own key legend (`useScreenKeys`) carries it too", () => {
    function Keys(): null { useScreenKeys(["⏎ open"]); return null; }
    render(<><Keys /><ShortcutLegend /></>);
    expect(screen.getByTestId("shortcut-legend-screen")).toHaveClass("shortcut-legend");
  });
});
