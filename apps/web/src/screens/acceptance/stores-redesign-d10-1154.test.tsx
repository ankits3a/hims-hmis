import { act, configure, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { setToken } from "../../lib/api";
import { AuthProvider } from "../../lib/auth";
import { router } from "../../router";
import type {
  SearchResponse, WireGoodsIn, WirePurchaseRequest, WireRequestBoard, WireRequestRow, WireStoresCount, WireStoresCounts, WireStoresToday, WireTicket,
  WireTodayTicket,
} from "@hmis/contracts";

/**
 * ACCEPTANCE — issue #1154, spec docs/specs/1154-stores-redesign.md (owner APPROVED 2026-12-10), slice R5: D10.
 *
 * "The eight audit jobs each take no more screens than the board's target, asserted as route walks (see the findings
 * page's job table)." The table ("The eight daily jobs, timed", counted from each role's home page, as walked on screen):
 *
 *   1 See what needs me now        store manager   1 screen, 0 taps
 *   2 Approve a department request HOD             2 taps
 *   3 Pick and issue               storekeeper     3 taps + print
 *   4 Receive goods from supplier  storekeeper     1 screen
 *   5 Receive at shelf, record use ward in-charge  2 taps
 *   6 Monthly count, central store storekeeper     1 screen
 *   7 Raise a purchase             store manager   1 screen, one line per purchase
 *   8 Where is item X / request Y  anyone          F8, 1 step
 *
 * A ROUTE WALK drives the whole app (router, shell, menu, screens) with real clicks and keys from the role's start and
 * records every distinct path the router resolves after the start (SCREENS) and every click, choice or key the person
 * makes (TAPS; text typed into a box is recorded apart, as `typed`). Each walk asserts the write its job exists for.
 * The people are the seeded roles' grants exactly (`apps/core/scripts/seed-roles.ts`): the store manager is the
 * materials head, the storekeeper the storekeeper; the HOD and the ward in-charge hold theirs at their department.
 * The server is a stub answering the reads in the real wire shapes and recording the writes. The walkthrough (D8) is
 * answered "seen" so it stays away. "+ print" is the issue slip reaching this computer's printer
 * (`printDocumentHere`), by itself or by one print tap on the screen the Issue was on.
 */
const MANAGER = [
  "approvals.requests.decide", "approvals.requests.read", "materials.bills.accept_difference", "materials.bills.manage", "materials.counts.manage",
  "materials.counts.perform", "materials.grn.capture", "materials.grn.qc", "materials.items.manage", "materials.items.merge", "materials.items.read",
  "materials.payments.prepare", "materials.payments.record", "materials.po.raise", "materials.recall.manage", "materials.returns.approve",
  "materials.returns.manage", "materials.stock.issue", "materials.stock.read", "materials.stock.receive", "materials.stores.manage",
  "materials.vendors.manage", "materials.vendors.read", "materials.writeoffs.manage", "pharmacy.coldchain.manage", "pharmacy.ndps.witness",
  "pharmacy.reports.margin", "pharmacy.reports.read", "stores.assets.condemn", "stores.assets.manage", "stores.assets.read", "stores.audit.read",
  "stores.award.sign", "stores.buying.manage", "stores.gatepass.raise", "stores.grn.qc", "stores.holds.release", "stores.masters.manage",
  "stores.planner.manage", "stores.spend.read", "stores.tower.read",
];
const KEEPER = [
  "materials.counts.perform", "materials.grn.capture", "materials.items.read", "materials.stock.issue", "materials.stock.read", "materials.stock.receive",
  "materials.vendors.read", "pharmacy.coldchain.record", "stores.gatepass.raise", "stores.tower.read",
];
const HOD = ["stores.assets.condemn", "stores.award.sign", "stores.grn.qc", "stores.indents.approve", "stores.purchase.request", "stores.ses.confirm", "stores.shelf.read"];
const WARD = ["stores.purchase.request", "stores.ses.confirm", "stores.shelf.read", "stores.shelf.work"];

type Person = { id: string; hospital: string[]; department: Record<string, string[]> };
const manager: Person = { id: "manager-1", hospital: MANAGER, department: {} };
const keeper: Person = { id: "keeper-1", hospital: KEEPER, department: {} };
const hod: Person = { id: "hod-1", hospital: [], department: { d1: HOD } };
const ward: Person = { id: "ward-1", hospital: [], department: { d1: WARD } };

// ── The store's day, in the wire shapes ──
const AT = "2026-12-10T04:30:00.000Z";
const CENTRAL = { id: "gen-main", code: "GEN-MAIN", name: "Central store", kind: "central" as const };

const ticket = (id: string, no: string, over: Partial<WireTicket> = {}): WireTicket => ({
  id, indentNo: no, status: "approved", stage: "to_pick", priority: "routine", channel: "phone", neededBy: null, deliverTo: null, emergencyReason: null, night: false,
  department: { id: "d1", code: "ICU", name: "ICU" }, shelf: { id: "s1", code: "ICU-S1", name: "ICU shelf" }, source: CENTRAL,
  requestedBy: { id: "ward-1", name: "Ward in-charge" }, requestedAt: AT, clockFrom: AT, origin: null,
  approval: { state: "approved", by: { id: "hod-1", name: "HOD" }, at: AT, forHod: false, reason: null }, review: null, claim: null, transfer: null,
  lines: [{ lineIdx: 0, itemId: "i-san", itemCode: "HK-SAN", itemName: "Hand sanitiser 500 ml", baseUom: "bottle", qtyBase: 12, qtyApproved: 12, qtyIssued: null }],
  custody: null, delivery: null, shorts: [], ...over,
});
const T19 = ticket("t19", "MIN2612100019", { priority: "emergency", department: { id: "d2", code: "MED4B", name: "Medicine ward 4B" } });
const T21 = ticket("t21", "MIN2612100021");
const T22 = ticket("t22", "MIN2612100022", { department: { id: "d3", code: "HK3", name: "Housekeeping floor 3" } });
const T23 = ticket("t23", "MIN2612100023", {
  status: "requested", stage: "to_approve", approval: { state: "pending", by: null, at: null, forHod: true, reason: null },
  lines: [{ lineIdx: 0, itemId: "i-glv", itemCode: "HK-GLV", itemName: "Gloves", baseUom: "pair", qtyBase: 100, qtyApproved: null, qtyIssued: null }],
});
const T1 = ticket("t1", "MIN2612100001", {
  status: "issued", stage: "to_receive", transfer: { id: "tr1", status: "in_transit" },
  lines: [{ lineIdx: 0, itemId: "i-bag", itemCode: "HK-BAG", itemName: "Biomedical waste bag, yellow", baseUom: "piece", qtyBase: 40, qtyApproved: 40, qtyIssued: 40 }],
  custody: { holder: { id: "p1", name: "Porter one" }, legs: 1, lastCustodian: { id: "p1", name: "Porter one" } },
});

const todayTicket = (t: WireTicket, under: WireTodayTicket["under"]): WireTodayTicket => ({
  indentNo: t.indentNo, department: t.department.name, priority: t.priority, lines: t.lines.map((l) => ({ name: l.itemName, qty: l.qtyBase, uom: l.baseUom })),
  holder: null, clock: null, under,
});
const TODAY: WireStoresToday = {
  at: AT, store: { id: CENTRAL.id, code: CENTRAL.code, name: CENTRAL.name },
  jobs: [
    { kind: "stuck", id: "stuck:t19", refId: "t19", minutes: 52, ticket: { ...todayTicket(T19, "approved"), clock: "pick" } },
    { kind: "to_pick", id: "to_pick:t21", refId: "t21", minutes: 18, ticket: todayTicket(T21, "approved") },
    { kind: "to_pick", id: "to_pick:t22", refId: "t22", minutes: 11, ticket: todayTicket(T22, "approved") },
  ],
  kinds: ["stuck", "to_pick", "to_approve", "on_the_way", "running_low", "arriving", "count_due"],
  tiles: { requestsToday: 31, runningLow: 0, givenAndReceivedPct: 100 },
  setup: null,
};
const boardRow = (t: WireTicket, minutes: number): WireRequestRow => ({ ticket: t, lane: "approved", under: "approved", minutes, clock: null, holder: null, floor: null });
const BOARD: WireRequestBoard = { at: AT, rows: [boardRow(T21, 18), boardRow(T22, 11)] };
const VOUCHER = { html: "<p>Issue slip</p>", title: "Issue slip · Request 0021", page: { widthMm: 210, heightMm: null } };

const GOODS: WireGoodsIn = {
  places: [CENTRAL], suppliers: [{ id: "v1", code: "V-SANJ", name: "Sanjivani Hygiene Supplies" }],
  orders: [{
    id: "po1", poNo: "PO2612100042", vendorId: "v1", vendorName: "Sanjivani Hygiene Supplies", storeId: CENTRAL.id, expectedDate: null,
    lines: [{ itemId: "bag", itemCode: "HK-BAG", itemName: "Biomedical waste bag, yellow", baseUom: "piece", orderedBase: 500, unitCostPaise: 1300, dated: false, lastCostPaise: 1300 }],
  }],
  grns: [], may: { capture: true, sign: false }, twoPerson: false,
};

const COUNT: WireStoresCount = {
  id: "c1", storeId: CENTRAL.id, storeCode: CENTRAL.code, storeName: CENTRAL.name, status: "counting", counter: { id: "keeper-1", name: "Storekeeper" },
  scheduledBy: "manager-1", frozenAt: AT, countedAt: null, submittedAt: null, closedAt: null, closeNote: null, cancelReason: null, recountOf: null,
};
const COUNTS: WireStoresCounts = { places: [CENTRAL], counts: [], mine: [COUNT], may: { start: false, count: true } };
const SHEET = {
  id: "c1", storeCode: CENTRAL.code, storeName: CENTRAL.name, frozenAt: AT,
  lines: [
    { lineId: "l1", itemCode: "HK-BAG", itemName: "Biomedical waste bag, yellow", baseUom: "piece", batchNo: "B1", expiryDate: null },
    { lineId: "l2", itemCode: "HK-GLV", itemName: "Gloves", baseUom: "pair", batchNo: "B2", expiryDate: null },
  ],
};

const PR: WirePurchaseRequest = {
  id: "pr1", prNo: "PR2612100007", source: "central", priority: "routine", note: null, status: "requested", department: null, shelfId: null,
  raisedBy: { id: "manager-1", name: "Store manager" }, raisedAt: AT,
  lines: [{
    lineIdx: 0, itemId: "i-glv", itemCode: "HK-GLV", itemName: "Gloves", baseUom: "pair", qtyBase: 1, unitEstimatePaise: 1200, estimateSource: "last",
    onContract: false, equipment: false, answers: null,
  }],
  estimatePaise: 1200, band: "A", split: null, budget: null, stamp: null,
};

const group = (entity: "stores_item" | "stores_request", provider: string, hit: SearchResponse["groups"][number]["hits"][number]): SearchResponse["groups"][number] => ({
  entity, provider, hits: [hit], total: 1, timedOut: false, errored: false,
});
const FOUND: Record<string, SearchResponse> = {
  gloves: {
    groups: [group("stores_item", "stores.item", {
      entity: "stores_item", id: "i-glv", title: "Gloves", subtitle: "HK-GLV · pair · Housekeeping", href: "/stores/setup?tab=items&q=HK-GLV",
    })], tookMs: 4, skipped: [],
  },
  "0019": {
    groups: [group("stores_request", "stores.request", {
      entity: "stores_request", id: "t19", title: "Request 0019", subtitle: "Medicine ward 4B · 10 Dec, 10:00", href: "/stores/tickets/t19",
    })], tookMs: 4, skipped: [],
  },
};

// ── The server stub: per-path answers, every write recorded ──
const printed = vi.hoisted(() => vi.fn(async (): Promise<"printed"> => "printed"));
vi.mock("../../lib/browser-print", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), printDocumentHere: printed }));

let who: Person = keeper;
let calls: { method: string; path: string; body: unknown }[] = [];
let claimed = new Set<string>();
let raised: WirePurchaseRequest[] = [];
const posted = (path: string): { method: string; path: string; body: unknown } | undefined => calls.find((c) => c.method === "POST" && c.path === path);

function mock(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const path = url.pathname.replace(/^.*\/api/, "");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) as unknown : null });
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    const get = method === "GET";
    if (path === "/auth/me") return json({ actor: { type: "user", id: who.id }, permissions: { hospital: who.hospital, scoped: { department: who.department, floor: {} } } });
    if (path === "/copilot/notice") return get ? json({ seen: true }) : new Response(null, { status: 204 });
    if (path === "/me/desk") return json({ cards: [] });
    if (path === "/ops/mode") return json({ mode: "commissioning" });
    if (path === "/alerts") return json({ items: [] });
    // Today, Requests, the pick list
    if (path === "/stores/today") return json(TODAY);
    if (path === "/stores/request-board") return json(BOARD);
    if (path === "/stores/tickets/to-pick") return json({ tickets: [T21, T22].map((t) => (claimed.has(t.id) ? { ...t, claim: { by: { id: who.id, name: "Storekeeper" }, at: AT, lapsesAt: AT } } : t)) });
    if (path === "/stores/tickets/coming-back") return json({ tickets: [] });
    if (path === "/stores/returns/to-receive") return json({ returns: [] });
    if (path === "/stores/custody/late-scans") return json({ scans: [] });
    const claim = /^\/stores\/tickets\/(t\d+)\/claim$/.exec(path);
    if (claim !== null && method === "POST") { claimed.add(claim[1]!); return json({ ...T21, claim: { by: { id: who.id, name: "Storekeeper" }, at: AT, lapsesAt: AT } }); }
    if (/^\/stores\/tickets\/t\d+\/issue$/.test(path) && method === "POST") return json({ ...T21, status: "issued", stage: "to_receive", lines: T21.lines.map((l) => ({ ...l, qtyIssued: 12 })) });
    if (/^\/stores\/tickets\/t\d+\/slip$/.test(path)) return json(VOUCHER);
    if (/^\/print\/jobs\/[^/]+\/document$/.test(path)) return json(VOUCHER);
    // The HOD's approvals, the ward's arrivals
    if (path === "/stores/tickets/to-approve") return json({ tickets: [T23] });
    if (path === "/stores/tickets/t23/approve" && method === "POST") return json({ ...T23, status: "approved", stage: "to_pick" });
    if (path === "/stores/tickets/to-receive") return json({ tickets: [T1] });
    if (path === "/stores/tickets/t1/deliver" && method === "POST") return json({ ticket: { ...T1, stage: "delivered" }, duplicate: false, flag: null });
    const one = /^\/stores\/tickets\/(t\d+)$/.exec(path);
    if (one !== null && get) {
      const t = [T19, T21, T22, T23, T1].find((x) => x.id === one[1]) ?? T21;
      return json({ ticket: t, timeline: { indentId: t.id, indentNo: t.indentNo, steps: [] } });
    }
    // Receive goods, Counts
    if (path === "/stores/goods-in" && get) return json(GOODS);
    if (path === "/stores/goods-in" && method === "POST") return json({ grnId: "g1", grnNo: "GRN2612100001" });
    if (path === "/stores/counts" && get) return json(COUNTS);
    if (path === "/materials/counts/c1/sheet") return json(SHEET);
    if (path === "/materials/counts/c1/submit" && method === "POST") return json({ ...COUNT, status: "submitted", submittedAt: AT, countedAt: AT });
    // Buying
    if (path === "/stores/buy/context") return json({ departments: [], can: { buying: true, masters: true, budget: false, qc: true, bulk: true } });
    if (path === "/stores/purchase-requests/to-approve") return json({ requests: [] });
    if (path === "/stores/purchase-requests/mine") return json({ requests: raised });
    if (path === "/stores/buying/desk") return json({ can: { buy: true, approveAward: false, owner: false }, buyNow: [], groupable: [], groups: [], rfqs: [], awards: [], pos: [], proposals: [], exceptions: [] });
    if (path === "/stores/search") return json({ items: url.searchParams.get("q")?.toLowerCase().startsWith("glo") === true ? [{ id: "i-glv", code: "HK-GLV", name: "Gloves", baseUom: "pair", trackMode: "expensed" }] : [] });
    if (path === "/stores/purchase-requests/preview") {
      return json({ itemId: "i-glv", name: "Gloves", baseUom: "pair", unitEstimatePaise: 1200, estimateSource: "last", equipment: false, stockItem: false });
    }
    if (path === "/stores/purchase-requests" && method === "POST") { raised = [PR]; return json(PR); }
    // F8
    if (path === "/search") { const q = (url.searchParams.get("q") ?? "").trim().toLowerCase(); return json({ ...(FOUND[q] ?? { groups: [], tookMs: 1, skipped: [] }), auditId: "audit-1" }); }
    if (path === "/search/opened") return new Response(null, { status: 204 });
    return new Response("{}", { status: 404 });
  }));
}

/**
 * One page load for `who`: a fresh query client, the server's stub, the whole app. The app's router is ONE object for
 * the file, so a later render keeps the location the last test left it at: the load then sends it to the path. The
 * check runs before the sign-in read answers, so a landing (`StoresLanding`, after `/auth/me`) is never undone by it.
 */
let unmount: (() => void) | null = null;
async function load(path: "/" | "/stores"): Promise<void> {
  window.scrollTo = (): void => {};
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
  try { sessionStorage.clear(); localStorage.clear(); } catch { /* none */ }
  setToken(`t-${who.id}`);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  unmount = render(
    <QueryClientProvider client={qc}>
      <AuthProvider><RouterProvider router={router} history={createMemoryHistory({ initialEntries: [path] })} /></AuthProvider>
    </QueryClientProvider>,
  ).unmount;
  if (router.state.location.pathname !== path) await act(async () => { await router.navigate({ to: path }); });
}

/** A route walk from where the person stands now: the screens the router resolves after the start, and the taps. */
type Walk = {
  start: string; taps: string[]; typed: string[]; prints: string[];
  screens: () => string[];
  tap: (el: Element, what: string) => Promise<void>;
  key: (keys: string, what: string) => Promise<void>;
  choose: (el: Element, value: string, what: string) => Promise<void>;
  type: (el: Element, text: string) => Promise<void>;
  print: (el: Element, what: string) => Promise<void>;
  stop: () => void;
};
/** The walks of the running test: printed with `D10_WALKS=1` (the measured screens and taps), and always unsubscribed. */
let walks: Walk[] = [];
function walkFrom(start: string): Walk {
  const user = userEvent.setup();
  const seen: string[] = [];
  const off = router.subscribe("onResolved", (e) => { seen.push(e.toLocation.pathname); });
  const note = (): void => { seen.push(router.state.location.pathname); };
  const w: Walk = {
    start, taps: [], typed: [], prints: [],
    screens: () => [...new Set([...seen, router.state.location.pathname])].filter((p) => p !== start),
    tap: async (el, what) => { w.taps.push(what); await user.click(el); note(); },
    key: async (keys, what) => { w.taps.push(what); await user.keyboard(keys); note(); },
    choose: async (el, value, what) => { w.taps.push(what); await user.selectOptions(el, value); note(); },
    type: async (el, text) => { w.typed.push(text); await user.type(el, text); note(); },
    print: async (el, what) => { w.prints.push(what); await user.click(el); note(); },
    stop: off,
  };
  walks.push(w);
  return w;
}

/** A link in the top bar's Stores group; a folded bar costs the tap that opens the group. */
async function menu(w: Walk, label: string): Promise<void> {
  await waitFor(() => expect(document.getElementById("shell-nav-stores")).not.toBeNull());
  const fold = document.querySelector('button[aria-controls="shell-nav-stores"]');
  if (fold !== null && fold.getAttribute("aria-expanded") !== "true") await w.tap(fold, "menu: Stores");
  await w.tap(within(document.getElementById("shell-nav-stores")!).getByRole("link", { name: label }), `menu: ${label}`);
}

/** The one button among several that belongs to this request (its nearest ancestor naming a request names only it). */
function forRequest(buttons: HTMLElement[], label: string): HTMLElement {
  const mine = buttons.filter((b) => {
    for (let el = b.parentElement; el !== null; el = el.parentElement) {
      const named = (el.textContent ?? "").match(/Request \d{4}/g) ?? [];
      if (named.length > 0) return named.every((x) => x === label);
    }
    return false;
  });
  expect(mine).toHaveLength(1);
  return mine[0]!;
}

const at = (): string => router.state.location.pathname;

/** The whole app mounts on each load (router, shell, menu): give it the time a cold first render takes. */
configure({ asyncUtilTimeout: 5000 });

beforeEach(() => { window.innerWidth = 1366; calls = []; claimed = new Set(); raised = []; walks = []; printed.mockClear(); mock(); });
afterEach(({ task }) => {
  for (const w of walks) {
    if (process.env.D10_WALKS === "1") {
      console.info(`D10 ${task.name.slice(15, 20)} from ${w.start}: screens ${JSON.stringify(w.screens())} · taps ${JSON.stringify(w.taps)} · typed ${JSON.stringify(w.typed)} · prints ${JSON.stringify(w.prints)}`);
    }
    w.stop();
  }
  unmount?.(); unmount = null; vi.unstubAllGlobals(); setToken(null);
});

describe("the eight daily jobs, walked against the board's targets (spec #1154)", () => {
  it("spec #1154 D10 job 1, see what needs me now: the store manager opening / is on Today's work list — 1 screen, 0 taps", async () => {
    who = manager;
    const w = walkFrom("/");
    await load("/");
    await waitFor(() => expect(at(), "the store manager opening / lands on Today").toBe("/stores"));
    expect(await screen.findByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
    const list = screen.getByTestId("today-rows");
    expect(within(list).getByText(/Request 0019/)).toBeInTheDocument();
    expect(within(list).getByText(/Request 0021/)).toBeInTheDocument();
    w.stop();
    expect(w.taps).toEqual([]);
    expect(w.screens()).toEqual(["/stores"]);
  }, 40_000);

  it("spec #1154 D10 job 2, approve a department request: the HOD from home — the menu's To approve, then Approve — 2 taps", async () => {
    who = hod;
    await load("/");
    expect(await screen.findByRole("heading", { level: 1, name: "My desk" })).toBeInTheDocument();
    const w = walkFrom(at());
    await menu(w, "To approve");
    await waitFor(() => expect(at()).toBe("/stores/approve"));
    const card = await screen.findByTestId("approve-t23");
    await w.tap(within(card).getByRole("button", { name: "Approve" }), "Approve");
    await waitFor(() => expect(posted("/stores/tickets/t23/approve")).toBeDefined());
    expect(posted("/stores/tickets/t23/approve")!.body).toEqual({ lines: [{ lineIdx: 0, qtyBase: 100 }] });
    w.stop();
    expect(w.taps.length, w.taps.join(" → ")).toBeLessThanOrEqual(2);
    expect(w.screens()).toEqual(["/stores/approve"]);
  }, 40_000);

  it("spec #1154 D10 job 3, pick and issue: the storekeeper from Today — the to-pick row, Start picking, Issue — 3 taps, and the issue slip prints", async () => {
    who = keeper;
    await load("/stores");
    const row = await screen.findByTestId("today-row-to_pick:t21");
    const w = walkFrom(at());
    await w.tap(row, "Today: the to-pick row");
    await w.tap(await waitFor(() => forRequest(screen.getAllByRole("button", { name: "Start picking" }), "Request 0021")), "Start picking");
    await waitFor(() => expect(posted("/stores/tickets/t21/claim")).toBeDefined());
    await w.tap(await waitFor(() => forRequest(screen.getAllByRole("button", { name: "Issue" }), "Request 0021")), "Issue");
    await waitFor(() => expect(posted("/stores/tickets/t21/issue")).toBeDefined());
    expect(w.taps.length, w.taps.join(" → ")).toBeLessThanOrEqual(3);

    // + print: the slip reaches this computer's printer by itself, or by one print tap on the screen the Issue was on.
    const byItself = await waitFor(() => expect(printed).toHaveBeenCalled(), { timeout: 1500 }).then(() => true, () => false);
    if (!byItself) {
      const slip = screen.queryAllByRole("button", { name: /slip/i }).filter((b) => b.closest("header") === null);
      expect(slip.map((b) => b.textContent), `after Issue on ${at()} the issue slip neither printed nor offered one print tap`).toHaveLength(1);
      await w.print(slip[0]!, slip[0]!.textContent ?? "print");
      await waitFor(() => expect(printed).toHaveBeenCalled());
    }
    expect(printed.mock.calls[0]).toEqual([expect.objectContaining({ title: VOUCHER.title })]);
    w.stop();
    expect(w.taps.length).toBeLessThanOrEqual(3);
    expect(w.prints.length).toBeLessThanOrEqual(1);
  }, 40_000);

  it("spec #1154 D10 job 4, receive goods from a supplier: the storekeeper from Today's + Receive goods — supplier, lines, counted, receive on 1 screen", async () => {
    who = keeper;
    await load("/stores");
    await screen.findByTestId("today-row-to_pick:t21");
    const w = walkFrom(at());
    await w.tap(screen.getByTestId("today-receive"), "Today: + Receive goods");
    await w.choose(await screen.findByTestId("goods-supplier"), "v1", "supplier");
    await w.choose(screen.getByTestId("goods-order"), "po1", "against order");
    await w.type(screen.getByTestId("goods-note"), "DC/1187");
    const bag = await screen.findByTestId("goods-line-bag");
    await w.type(within(bag).getByTestId("goods-counted"), "500");
    await w.tap(within(bag).getByTestId("goods-check"), "checked for damage");
    const receive = screen.getByTestId("goods-receive");
    await waitFor(() => expect(receive).toBeEnabled());
    await w.tap(receive, "Receive into Central store");
    await waitFor(() => expect(posted("/stores/goods-in")).toBeDefined());
    expect(posted("/stores/goods-in")!.body).toMatchObject({
      storeId: CENTRAL.id, vendorId: "v1", purchaseOrderId: "po1", challanNo: "DC/1187", lines: [{ itemId: "bag", uom: "piece", qtyInUom: 500, unitCostPaise: 1300 }],
    });
    w.stop();
    expect(w.screens()).toEqual(["/stores/receive-goods"]);
  }, 40_000);

  it("spec #1154 D10 job 5, receive at shelf: the ward in-charge from home — the menu's Arriving, then Confirm — 2 taps", async () => {
    who = ward;
    await load("/");
    expect(await screen.findByRole("heading", { level: 1, name: "My desk" })).toBeInTheDocument();
    const w = walkFrom(at());
    await menu(w, "Arriving");
    await waitFor(() => expect(at()).toBe("/stores/receive"));
    const card = await screen.findByTestId("receive-t1");
    await w.tap(within(card).getByRole("button", { name: "Confirm" }), "Confirm");
    await waitFor(() => expect(posted("/stores/tickets/t1/deliver")).toBeDefined());
    expect(posted("/stores/tickets/t1/deliver")!.body).toMatchObject({ lines: [{ lineIdx: 0, accepted: 40 }] });
    w.stop();
    expect(w.taps.length, w.taps.join(" → ")).toBeLessThanOrEqual(2);
    expect(w.screens()).toEqual(["/stores/receive"]);
  }, 40_000);

  it("spec #1154 D10 job 6, monthly count of the central store: the storekeeper from Today's Count the store — the sheet counted and submitted on 1 screen", async () => {
    who = keeper;
    await load("/stores");
    await screen.findByTestId("today-row-to_pick:t21");
    const w = walkFrom(at());
    await w.tap(screen.getByTestId("today-count"), "Today: Count the store");
    await w.tap(await screen.findByTestId("mine-c1"), "Count now");
    const sheet = await screen.findByTestId("count-sheet");
    await w.type(await within(sheet).findByTestId("sheet-l1"), "480");
    await w.type(within(sheet).getByTestId("sheet-l2"), "96");
    const submit = within(sheet).getByTestId("sheet-submit");
    await waitFor(() => expect(submit).toBeEnabled());
    await w.tap(submit, "Submit the count");
    await waitFor(() => expect(posted("/materials/counts/c1/submit")).toBeDefined());
    expect(posted("/materials/counts/c1/submit")!.body).toMatchObject({ lines: [{ lineId: "l1", countedQty: 480 }, { lineId: "l2", countedQty: 96 }] });
    w.stop();
    expect(w.screens()).toEqual(["/stores/counts"]);
  }, 40_000);

  it("spec #1154 D10 job 7, raise a purchase: the store manager from Today — Buying, + Ask to buy, send — 1 screen, and the purchase is one line", async () => {
    who = manager;
    await load("/stores");
    expect(await screen.findByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
    const w = walkFrom(at());
    await menu(w, "Buying");
    await w.tap(await screen.findByTestId("buy-new"), "+ Ask to buy");
    const ask = await screen.findByTestId("buy-ask-drawer");
    await w.type(within(ask).getByRole("textbox", { name: "Item" }), "glov");
    await w.tap(await within(ask).findByRole("button", { name: /Gloves/ }), "Gloves");
    await within(ask).findByTestId("ask-line-0");
    const send = within(ask).getByTestId("buy-send");
    await waitFor(() => expect(send).toBeEnabled());
    await w.tap(send, "Send");
    await waitFor(() => expect(posted("/stores/purchase-requests")).toBeDefined());
    expect(posted("/stores/purchase-requests")!.body).toMatchObject({ source: "central", priority: "routine", lines: [{ itemId: "i-glv", qtyBase: 1 }] });
    // One line per purchase: the new purchase is one row of the list.
    const rows = await screen.findByTestId("buy-rows");
    await waitFor(() => expect(within(rows).getAllByTestId(/^buy-row-/).map((r) => r.getAttribute("data-testid"))).toEqual(["buy-row-ask:pr1"]));
    w.stop();
    expect(w.screens()).toEqual(["/stores/buy"]);
  }, 40_000);

  it("spec #1154 D10 job 8, where is item X / request Y: F8 finds an item by name and a request by its 4 digits — 1 step each", async () => {
    who = manager;
    await load("/stores");
    await screen.findByTestId("today-row-stuck:t19");

    // Item X: F8, the name, and it is listed — still on the screen the person was on.
    const w = walkFrom(at());
    await w.key("{F8}", "F8");
    const palette = await screen.findByRole("dialog", { name: "Search" });
    await w.type(within(palette).getByRole("textbox", { name: "Search" }), "gloves");
    expect(await within(palette).findByRole("button", { name: /Gloves/ })).toBeInTheDocument();
    expect(w.taps).toEqual(["F8"]);
    expect(w.screens()).toEqual([]);
    await w.key("{Enter}", "Enter");
    await waitFor(() => expect(at()).toBe("/stores/setup"));
    w.stop();
    expect(w.screens()).toEqual(["/stores/setup"]);

    // Request Y: F8, its last 4 digits, and it is listed; Enter opens it.
    const r = walkFrom(at());
    await r.key("{F8}", "F8");
    const again = await screen.findByRole("dialog", { name: "Search" });
    await r.type(within(again).getByRole("textbox", { name: "Search" }), "0019");
    expect(await within(again).findByRole("button", { name: /Request 0019/ })).toBeInTheDocument();
    expect(r.taps).toEqual(["F8"]);
    expect(r.screens()).toEqual([]);
    await r.key("{Enter}", "Enter");
    await waitFor(() => expect(at()).toBe("/stores/tickets/t19"));
    r.stop();
    expect(r.screens()).toEqual(["/stores/tickets/t19"]);
  }, 40_000);
});
