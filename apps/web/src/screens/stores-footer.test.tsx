import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { AuthProvider } from "../lib/auth";
import { setToken } from "../lib/api";
import { ShortcutLegend } from "../lib/keyboard";
import { router } from "../router";
import { renderWithRouter } from "../test-utils";
import { AgentDock } from "../components/agent-dock";
import { StoresDesk } from "./stores-desk";
import { StoresShelf } from "./stores-shelf";
import { StoresTower } from "./stores-tower";
import type { WireTowerView } from "@hmis/contracts";

/**
 * #1154, owner 2026-12-08: "fix the footer", then "agent desk becomes the only footer". Every Stores screen showed the
 * front desk's legend — "F4 New patient · F7 Appointments · Ctrl+⏎ Confirm" — under the agent dock where there was
 * one, and on a phone the legend still took a row for keys nobody has. Now: wherever an `AgentDock` is mounted the
 * dock is the only footer (it carries F2 and `/` itself); a Stores screen without a dock lists only `/ — Search`; any
 * other screen without a dock keeps the desk legend; and below the shell's phone breakpoint (700 px) neither the
 * legend nor the dock's `/` hint is drawn.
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

describe("where the agent dock is mounted, the dock is the only footer", () => {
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

  it("/stores/shelf/<id>: the Stores copilot is docked, so no legend is drawn under it", async () => {
    const VIEW = {
      shelf: { id: "s1", code: "4B-SH1", name: "Ward 4B shelf", kind: "shelf", parentId: "f4", departmentId: "d1", suppliedBy: "g1", custodianRoles: [], departmentCode: "MED", departmentName: "Medicine ward 4B", floorName: "Fourth floor" },
      items: [], arriving: [], may: { work: true },
    };
    mock({ "GET /stores/shelves/s1": VIEW }, perms(DESK_GRANTS, { d1: ["stores.shelf.read", "stores.shelf.work"] }));
    renderWithRouter(<><StoresShelf shelfId="s1" /><ShortcutLegend can={() => true} /></>);
    expect(await screen.findByTestId("shelf-copilot")).toBeInTheDocument();
    await waitFor(() => expect(legend()).toBeNull());
    expect(screen.queryByText("F4 New patient")).toBeNull();
    expect(screen.queryByText("Ctrl+⏎ Confirm")).toBeNull();
  });

  it("/stores/tower at 1366: '/ — Search' alone until Ask opens the copilot, then no legend; Hide brings it back", async () => {
    window.innerWidth = 1366;
    window.innerHeight = 768;
    const VIEW: WireTowerView = {
      at: "2026-12-07T06:30:00.000Z",
      lanes: { requested: [], approved: [], picking: [], in_transit: [], delivered: [], stuck: [] },
      redCards: [], floors: [],
      numbers: { ticketsToday: 0, medianApprovalMin: null, medianDeliverMin: null, doubleSignedPct: null, openShorts: 0 },
    };
    mock({ "GET /stores/tower": VIEW }, perms(["stores.tower.read", ...DESK_GRANTS]));
    const user = userEvent.setup();
    renderWithRouter(<><StoresTower /><ShortcutLegend can={() => true} /></>);
    const ask = await screen.findByRole("button", { name: "Ask" });
    await waitFor(() => expect(entries(legend())).toEqual(["/ — Search"]));
    await user.click(ask);
    expect(await screen.findByTestId("agent-dock")).toBeInTheDocument();
    await waitFor(() => expect(legend()).toBeNull());
    await user.click(screen.getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(entries(legend())).toEqual(["/ — Search"]));
  });
});

describe("a Stores screen without a dock lists only the keys that work there", () => {
  it("/stores (through the real shell): '/ — Search' and nothing of the front desk's, even for a person who holds the desk's grants", async () => {
    mock({ "GET /stores/categories": { categories: [] }, "GET /stores/items": { items: [] } }, perms(["stores.masters.manage", ...DESK_GRANTS]));
    renderApp("/stores");
    expect(await screen.findByTestId("stores-desk")).toBeInTheDocument();
    await waitFor(() => expect(entries(legend())).toEqual(["/ — Search"]));
    expect(screen.queryByTestId("agent-dock")).toBeNull();
  });
});

describe("a screen with no dock, off Stores, keeps the desk legend", () => {
  it("with no screen keys and no dock, the legend reads the desk's four keys, in order", () => {
    render(<ShortcutLegend can={() => true} />);
    expect(entries(legend())).toEqual(DESK_LEGEND);
  });

  it("a Stores screen swaps it for its own; once the screen is gone the desk's four come back", async () => {
    mock({}, perms([]));
    const app = renderWithRouter(<><StoresDesk /><ShortcutLegend can={() => true} /></>);
    await waitFor(() => expect(entries(legend())).toEqual(["/ — Search"]));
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

  it("the Stores variant carries it too", async () => {
    mock({}, perms([]));
    renderWithRouter(<><StoresDesk /><ShortcutLegend /></>);
    await waitFor(() => expect(screen.getByTestId("shortcut-legend-screen")).toHaveClass("shortcut-legend"));
  });
});

/**
 * THE CENSUS. A Stores route that forgets the hook shows the front desk's keys again (where it has no dock), and
 * nothing else would notice; so the list is read off `router.tsx`'s own imports from `./screens/stores-*` (every name
 * imported there is a route component), and each one's body must call `useStoresKeys(`. A new Stores screen fails
 * here by name.
 */
describe("every Stores route registers its keys", () => {
  const src = join(__dirname, "..");
  const routes: { file: string; name: string }[] = [];
  for (const m of readFileSync(join(src, "router.tsx"), "utf8").matchAll(/import\s*\{([^}]+)\}\s*from\s*"\.\/screens\/(stores-[a-z-]+)"/g)) {
    for (const name of m[1]!.split(",").map((s) => s.trim()).filter((s) => s !== "" && !s.startsWith("type "))) routes.push({ file: m[2]!, name });
  }

  it("found the Stores route components in router.tsx", () => {
    expect(routes.length).toBeGreaterThanOrEqual(20);
  });

  it.each(routes)("$name in $file calls useStoresKeys", ({ file, name }) => {
    const text = readFileSync(join(src, "screens", `${file}.tsx`), "utf8");
    const start = text.indexOf(`export function ${name}(`);
    expect(start, `export function ${name}( not found in ${file}.tsx`).toBeGreaterThanOrEqual(0);
    const end = text.indexOf("\n}\n", start);
    expect(text.slice(start, end)).toContain("useStoresKeys(");
  });
});
