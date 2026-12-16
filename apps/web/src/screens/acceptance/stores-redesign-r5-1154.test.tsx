import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { act, configure, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { setToken } from "../../lib/api";
import { AuthProvider } from "../../lib/auth";
import { router } from "../../router";
import en from "../../locales/en.json";
import hi from "../../locales/hi.json";
import type { WireStoresStock, WireStoresToday, WireTodayTicket } from "@hmis/contracts";

/**
 * ACCEPTANCE — issue #1154, spec docs/specs/1154-stores-redesign.md (owner APPROVED 2026-12-10), slice R5: D8 and D9.
 *
 * D8: "A first sign-in to a Stores screen starts that role's walkthrough once; skip or finish is remembered per user;
 * '?' replays it." The server is a stub that remembers per (user, walkthrough) exactly what the real one does
 * (`GET`/`POST /copilot/notice?key=`, the one-time notice store; its own half:
 * apps/core/src/modules/stores/acceptance/stores-redesign-r5-1154.test.ts). A new page load is a new query client.
 *
 * D9: "No glossary 'old word' appears in any Stores string, English or Hindi (locale scan)." The board's glossary
 * (Indent → Request, Par level → Usual stock, Claim → Start picking, GRN → Receive goods, RFQ → Ask for quotes,
 * Award → Choose supplier, SES → Service done, Condemn → Scrap, Kept and counted → Counted stock, Used on receipt →
 * Used straight away) and the brief's two more ("Type last 4", "Double-signed"). The scan reads every `stores.*` and
 * `nav.stores*` string and every key a Stores screen renders, in both languages. Four English strings stay because an
 * approved acceptance test reads them word for word; each is listed with the test that pins it.
 */
const KEEPER = [
  "materials.items.read", "materials.vendors.read", "materials.stock.read", "materials.grn.capture", "materials.stock.issue", "materials.stock.receive",
  "materials.counts.perform", "pharmacy.coldchain.record", "stores.gatepass.raise", "stores.tower.read",
];
const MANAGER = ["stores.masters.manage", "materials.stock.read", "materials.stock.issue", "stores.tower.read", "stores.gatepass.raise"];

const ticket = (no: string, department: string, name: string, qty: number, extra: Partial<WireTodayTicket> = {}): WireTodayTicket => ({
  indentNo: no, department, priority: "routine", lines: [{ name, qty, uom: "piece" }], holder: null, clock: null, under: "approved", ...extra,
});
const TODAY: WireStoresToday = {
  at: "2026-12-07T05:12:00.000Z",
  store: { id: "g1", code: "GEN-MAIN", name: "Central store" },
  jobs: [
    { kind: "stuck", id: "stuck:t19", refId: "t19", minutes: 52, ticket: ticket("MIN2612070019", "Medicine ward 4B", "Gloves", 100, { priority: "emergency", clock: "pick" }) },
    { kind: "to_pick", id: "to_pick:t21", refId: "t21", minutes: 18, ticket: ticket("MIN2612070021", "ICU", "Hand sanitiser 500 ml", 12) },
    { kind: "to_pick", id: "to_pick:t22", refId: "t22", minutes: 11, ticket: ticket("MIN2612070022", "Housekeeping floor 3", "Wet mop refill", 20) },
    { kind: "on_the_way", id: "on_the_way:t17", refId: "t17", minutes: 14, ticket: ticket("MIN2612070017", "Ward 2A", "Case sheet pad", 10, { under: "in_transit", holder: { id: "p1", name: "Porter one" } }) },
  ],
  kinds: ["stuck", "to_pick", "to_approve", "on_the_way", "running_low", "arriving", "count_due"],
  tiles: { requestsToday: 31, runningLow: 0, givenAndReceivedPct: 100 },
  setup: { categories: 3, centralStore: true, items: 0, shelves: { done: 0, of: 4 }, staff: { storekeepers: 1, shelfKeepers: 0 } },
};
const STOCK: WireStoresStock = {
  at: "2026-12-07T05:12:00.000Z", store: { id: "g1", code: "GEN-MAIN", name: "Central store" }, stores: [{ id: "g1", code: "GEN-MAIN", name: "Central store", kind: "central" }],
  groups: [], items: [], may: { setUsual: false, editItem: false, askToBuy: false, give: true },
};

/** The server's memory: `${user}|${key}` → dismissed. Survives a page load, as a database row does. */
const seen = new Set<string>();
let reads: string[] = [];
let writes: string[] = [];
let who: { id: string; grants: string[] } = { id: "keeper-1", grants: KEEPER };

function mock(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const path = url.pathname.replace(/^.*\/api/, "");
    const method = (init?.method ?? "GET").toUpperCase();
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: who.id }, permissions: { hospital: who.grants, scoped: { department: {}, floor: {} } } });
    if (path === "/copilot/notice") {
      const key = url.searchParams.get("key");
      if (key === null) return json({ seen: true }); // the copilot's own staff notice: dismissed long ago
      if (method === "POST") { writes.push(`${who.id}|${key}`); seen.add(`${who.id}|${key}`); return new Response(null, { status: 204 }); }
      reads.push(`${who.id}|${key}`);
      return json({ seen: seen.has(`${who.id}|${key}`) });
    }
    if (path === "/me/desk") return json({ cards: [] });
    if (path === "/ops/mode") return json({ mode: "commissioning" });
    if (path === "/alerts") return json({ items: [] });
    if (path === "/stores/today") return json(TODAY);
    if (path === "/stores/stock") return json(STOCK);
    return new Response("{}", { status: 404 });
  }));
}

/**
 * One page load: a fresh query client and router history, the server's memory kept. The app's router is one object
 * for the whole file, so a later load also navigates it to the path (it would otherwise stay where the last left it).
 */
async function load(path: "/stores" | "/stores/stock"): Promise<() => void> {
  window.scrollTo = (): void => {};
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
  try { sessionStorage.clear(); } catch { /* none */ }
  setToken(`t-${who.id}`);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const r = render(
    <QueryClientProvider client={qc}>
      <AuthProvider><RouterProvider router={router} history={createMemoryHistory({ initialEntries: [path] })} /></AuthProvider>
    </QueryClientProvider>,
  );
  if (router.state.location.pathname !== path) await act(async () => { await router.navigate({ to: path }); });
  return r.unmount;
}

/** The whole app mounts on each load (router, shell, menu): give it the time a cold first render takes. */
configure({ asyncUtilTimeout: 5000 });

const walkthrough = (): HTMLElement | null => screen.queryByRole("dialog", { name: /^Walkthrough step \d+ of \d+$/ });

beforeEach(() => { window.innerWidth = 1366; seen.clear(); reads = []; writes = []; who = { id: "keeper-1", grants: KEEPER }; mock(); });
afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

describe("onboarding: the walkthrough and the '?' help (spec #1154)", () => {
  it("spec #1154 D8: the first visit to a Stores screen starts that role's walkthrough once; skip is remembered per user on the server", async () => {
    const user = userEvent.setup();
    let unmount = await load("/stores");

    // First visit: the storekeeper's walkthrough starts on Today, at its first step, with the board's five steps.
    const card = await screen.findByRole("dialog", { name: "Walkthrough step 1 of 5" });
    expect(within(card).getByText("Today is your work list")).toBeInTheDocument();
    expect(reads).toContain("keeper-1|tour.stores.storekeeper");
    const steps = screen.getByRole("list", { name: "The five steps for a storekeeper" });
    expect(within(steps).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "1. Today is your work list", "2. Wards waiting for you", "3. Pick, pack, print the slip", "4. Hand to the porter with a scan", "5. Receive a supplier delivery",
    ]);

    // Step 2 spotlights the real "To pick" chip; Back returns.
    await user.click(within(card).getByRole("button", { name: "Next" }));
    const two = await screen.findByRole("dialog", { name: "Walkthrough step 2 of 5" });
    expect(within(two).getByText("Wards waiting for you")).toBeInTheDocument();
    expect(screen.getByTestId("today-chip-to_pick")).toHaveAttribute("data-walkthrough", "current");
    await user.click(within(two).getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("dialog", { name: "Walkthrough step 1 of 5" })).toBeInTheDocument();

    // Skip: the card goes, and the server is told — once, for this user and this walkthrough.
    await user.click(screen.getByRole("button", { name: "Skip tour" }));
    await waitFor(() => expect(walkthrough()).toBeNull());
    await waitFor(() => expect(writes).toEqual(["keeper-1|tour.stores.storekeeper"]));
    expect(screen.getByTestId("today-chip-to_pick")).not.toHaveAttribute("data-walkthrough");

    // Another Stores screen in the same visit: it does not start again.
    await act(async () => { await router.navigate({ to: "/stores/stock" }); });
    expect(await screen.findByRole("heading", { level: 1, name: "Stock" })).toBeInTheDocument();
    expect(walkthrough()).toBeNull();
    unmount();

    // A new sign-in (another computer, the same person): the server remembers, so Today opens without it.
    unmount = await load("/stores");
    expect(await screen.findByTestId("today-row-to_pick:t21")).toBeInTheDocument();
    await waitFor(() => expect(reads.filter((r) => r === "keeper-1|tour.stores.storekeeper").length).toBeGreaterThanOrEqual(2));
    expect(walkthrough()).toBeNull();
    unmount();

    // Per user: a second storekeeper still meets it on their first visit.
    who = { id: "keeper-2", grants: KEEPER };
    unmount = await load("/stores");
    expect(await screen.findByRole("dialog", { name: "Walkthrough step 1 of 5" })).toBeInTheDocument();
    unmount();

    // That ROLE's walkthrough: the store manager's first visit starts the manager's, not the storekeeper's.
    who = { id: "manager-1", grants: MANAGER };
    unmount = await load("/stores");
    const mgr = await screen.findByRole("dialog", { name: /^Walkthrough step 1 of \d$/ });
    expect(within(mgr).getByText("Today is the store's work list")).toBeInTheDocument();
    expect(reads).toContain("manager-1|tour.stores.manager");
    unmount();
  }, 40_000);

  it("spec #1154 D8: '?' opens the help beside the work, and 'Show me the walkthrough again' replays it; Finish is remembered too", async () => {
    const user = userEvent.setup();
    seen.add("keeper-1|tour.stores.storekeeper");
    const unmount = await load("/stores/stock");
    expect(await screen.findByRole("heading", { level: 1, name: "Stock" })).toBeInTheDocument();
    await waitFor(() => expect(reads).toContain("keeper-1|tour.stores.storekeeper"));
    expect(walkthrough()).toBeNull();

    // "?" in the title row opens the help for THIS screen, beside the work (a region, not a dialog over it).
    await user.click(screen.getByRole("button", { name: "Help for this screen" }));
    const help = await screen.findByRole("complementary", { name: "Help" });
    expect(within(help).getByText("Words on this screen")).toBeInTheDocument();
    expect(within(help).getByText("Ask the agent")).toBeInTheDocument();
    expect(within(help).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("heading", { level: 1, name: "Stock" })).toBeVisible();

    // Replay: the walkthrough's steps live on Today, so it goes there and starts at step 1.
    await user.click(within(help).getByRole("button", { name: "Show me the walkthrough again" }));
    const card = await screen.findByRole("dialog", { name: "Walkthrough step 1 of 5" });
    expect(router.state.location.pathname).toBe("/stores");
    expect(within(card).getByText("Today is your work list")).toBeInTheDocument();
    for (let i = 1; i < 5; i += 1) await user.click(within(screen.getByRole("dialog", { name: `Walkthrough step ${String(i)} of 5` })).getByRole("button", { name: "Next" }));
    const last = screen.getByRole("dialog", { name: "Walkthrough step 5 of 5" });
    expect(within(last).getByText("Receive a supplier delivery")).toBeInTheDocument();
    await user.click(within(last).getByRole("button", { name: "Finish" }));
    await waitFor(() => expect(walkthrough()).toBeNull());
    unmount();

    // On Today, "?" opens Today's own help (a different screen, different words) and replays in place.
    const again = await load("/stores");
    expect(await screen.findByTestId("today-row-to_pick:t21")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Help for this screen" }));
    const todayHelp = await screen.findByRole("complementary", { name: "Help" });
    await user.click(within(todayHelp).getByRole("button", { name: "Show me the walkthrough again" }));
    expect(await screen.findByRole("dialog", { name: "Walkthrough step 1 of 5" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/stores");
    again();
  }, 40_000);

  it("spec #1154 D9: no glossary old word appears in any Stores string, English or Hindi (locale scan)", () => {
    type Bundle = Record<string, unknown>;
    const flat = (o: unknown, p = "", out = new Map<string, string>()): Map<string, string> => {
      if (typeof o === "string") { out.set(p, o); return out; }
      if (o !== null && typeof o === "object") for (const [k, v] of Object.entries(o as Bundle)) flat(v, p === "" ? k : `${p}.${k}`, out);
      return out;
    };
    const EN = flat(en);
    const HI = flat(hi);

    // The keys a Stores screen renders: every stores.* and nav.stores* string, and every key named in a Stores source file.
    const src = join(__dirname, "..", "..");
    const files = [
      ...readdirSync(join(src, "screens")).filter((f) => /^stores-.*\.tsx?$/.test(f) && !/\.test\./.test(f)).map((f) => join(src, "screens", f)),
      ...readdirSync(join(src, "components", "stores")).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f)).map((f) => join(src, "components", "stores", f)),
      ...readdirSync(join(src, "lib")).filter((f) => /^stores-.*\.ts$/.test(f) && !/\.test\./.test(f)).map((f) => join(src, "lib", f)),
    ];
    const named = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/["'`]([a-zA-Z][\w]*(?:\.[\w]+)+)["'`]/g)) if (EN.has(m[1]!)) named.add(m[1]!);
    const keys = [...EN.keys()].filter((k) => k.startsWith("stores.") || k.startsWith("nav.stores") || named.has(k));
    expect(keys.length).toBeGreaterThan(1500);

    // Old words. English on word boundaries; Hindi on spaces and punctuation (Devanagari has no \b).
    const OLD_EN: [string, RegExp][] = [
      ["Indent", /\bindents?\b/i], ["Par level", /\bpar\b/i], ["Claim", /\bclaim(s|ed|ing)?\b/i], ["GRN", /\bGRNs?\b/i], ["RFQ", /\bRFQs?\b/i],
      ["Award", /\bawards?(ed)?\b/i], ["SES", /\bSES\b/], ["Condemn", /\bcondemn/i], ["Kept and counted", /kept and counted/i], ["Used on receipt", /used on receipt/i],
      ["Type last 4", /type last 4/i], ["Double-signed", /double[- ]signed/i],
    ];
    const word = (w: string): RegExp => new RegExp(`(^|[\\s\\p{P}])${w}($|[\\s\\p{P}])`, "u");
    const OLD_HI: [string, RegExp][] = [
      ["Indent", /इंडेंट|इन्डेंट/], ["Par level", word("पार")], ["Claim", /क्लेम/], ["GRN", /GRN|जीआरएन/i], ["RFQ", /RFQ|आरएफक्यू/i],
      ["Award", /आवंटन|आवंटित|अवार्ड|अवॉर्ड/], ["SES", /\bSES\b/], ["Condemn", /नाकारा|कंडम|कंडेम/], ["Kept and counted", /रखा और गिना/],
      ["Used on receipt", /मिलते ही खर्च/], ["Double-signed", /दो हस्ताक्षर/],
    ];

    // Pinned word for word by an approved acceptance test (English only; their Hindi follows the glossary).
    const LOCKED_EN: Record<string, string> = {
      "stores.gate.typeLast4": "stores-gate-1119 and stores-assets-1114 type into the field labelled \"Type last 4\"",
      "stores.assets.tab.condemnation": "stores-assets-1114 D20 names the tab \"Condemnation\"",
      "stores.buying.tab.rfqs": "stores-buying-1115 D19 names the desk's tabs",
      "stores.buying.tab.awards": "stores-buying-1115 D19 names the desk's tabs",
    };

    const hits: string[] = [];
    for (const k of keys) {
      const e = EN.get(k) ?? "";
      const h = HI.get(k) ?? "";
      for (const [old, re] of OLD_EN) if (re.test(e) && LOCKED_EN[k] === undefined) hits.push(`en ${k} (${old}): ${e}`);
      for (const [old, re] of OLD_HI) if (re.test(h)) hits.push(`hi ${k} (${old}): ${h}`);
    }
    expect(hits).toEqual([]);
  });
});
