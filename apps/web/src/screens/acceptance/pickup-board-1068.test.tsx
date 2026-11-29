import { act, fireEvent, screen, within } from "@testing-library/react";
import { setToken } from "../../lib/api";
import { renderWithProviders } from "../../test-utils";
import { PharmacyDisplay } from "../pharmacy-display";
import type { PickupBoard } from "@hmis/contracts";

/**
 * ACCEPTANCE — issue #1068, spec docs/specs/1068-pharmacy-pickup-board.md (owner APPROVED 2026-11-29): D6 and D7, the
 * waiting-area TV in the browser. The server ids (D1–D5) are `apps/core/src/modules/pharmacy/acceptance/pickup-board-1068*.test.ts`.
 * The clock is pinned with fake timers, so the screen and the poll read the same 10:00 IST.
 */
const NOW_ISO = "2026-11-29T04:30:00.000Z"; // 10:00 IST
const POLL_MS = 15_000;

type Reply = { status: number; body: unknown } | "network-down";
let reply: () => Reply = () => ({ status: 200, body: {} });

function mockServer(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (raw.split("?")[0] !== "/api/pharmacy/display") return new Response("{}", { status: 404 });
    const r = reply();
    if (r === "network-down") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
  }));
}
const boardCalls = (): number => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).split("?")[0] === "/api/pharmacy/display").length;

const column = (tokens: string[]): PickupBoard["ready"] => ({ tokens: tokens.map((token) => ({ token, source: "opd_token", balance: false })), more: 0 });
const board = (preparing: string[], ready: string[]): PickupBoard => ({ day: "2026-11-29", preparing: column(preparing), ready: column(ready) });

/** Advance the fake clock and let react-query's microtasks run. */
const flush = async (ms = 5): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

/** Start is clicked ONCE, as on the OPD board: browsers refuse speech without a gesture. */
async function startBoard(): Promise<void> {
  renderWithProviders(<PharmacyDisplay />);
  await flush();
  const start = screen.getByRole("button", { name: /Start/ });
  expect(boardCalls()).toBe(0); // nothing is read before Start
  fireEvent.click(start);
  await flush();
  await flush();
}

describe("the pharmacy pickup board on the TV (spec #1068)", () => {
  beforeEach(() => {
    setToken(null);
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    setToken(null);
    localStorage.clear();
  });

  it("spec #1068 D6: a token turning Ready is announced once in Hindi then English, and not again on the next poll", async () => {
    const speak = vi.fn();
    const cancel = vi.fn();
    vi.stubGlobal("speechSynthesis", { speak, cancel });
    vi.stubGlobal("SpeechSynthesisUtterance", class { text: string; lang = ""; constructor(t: string) { this.text = t; } });
    let current = board(["14"], []);
    reply = () => ({ status: 200, body: current });
    mockServer();

    await startBoard();
    expect(within(screen.getByTestId("pickup-preparing")).getByText("14")).toBeInTheDocument();
    expect(speak).not.toHaveBeenCalled();

    current = board([], ["14"]);
    await flush(POLL_MS);
    await flush();
    expect(within(screen.getByTestId("pickup-ready")).getByText("14")).toBeInTheDocument();
    expect(within(screen.getByTestId("pickup-preparing")).queryByText("14")).toBeNull();
    expect(speak).toHaveBeenCalledTimes(2);
    const [first, second] = speak.mock.calls.map(([u]) => u as { text: string; lang: string });
    expect(first!.lang).toBe("hi-IN");
    expect(first!.text).toContain("14");
    expect(first!.text).toMatch(/[ऀ-ॿ]/);
    expect(second!.lang).toBe("en-IN");
    expect(second!.text).toContain("14");
    expect(second!.text).toMatch(/^[\x20-\x7E]+$/);

    const polled = boardCalls();
    await flush(POLL_MS);
    await flush();
    expect(boardCalls()).toBeGreaterThan(polled); // the next poll came, with 14 still ready
    expect(within(screen.getByTestId("pickup-ready")).getByText("14")).toBeInTheDocument();
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it("spec #1068 D7: with the server unreachable the board shows Board offline and the last update time", async () => {
    reply = () => ({ status: 200, body: board(["15"], ["14"]) });
    mockServer();

    await startBoard();
    expect(within(screen.getByTestId("pickup-ready")).getByText("14")).toBeInTheDocument();
    expect(screen.getByTestId("pickup-board")).toHaveAttribute("data-stale", "false");
    expect(screen.queryByRole("alert")).toBeNull();

    // The last good answer was at 10:00; the server stops answering and the clock runs on past 10:01.
    reply = () => "network-down";
    for (let i = 0; i < 5; i++) await flush(POLL_MS);
    await flush();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Board offline");
    expect(alert).toHaveTextContent("बोर्ड बंद");
    expect(alert).toHaveTextContent("10:00");
    expect(alert).not.toHaveTextContent("10:01");
    // The tokens it last had are greyed, never shown as current.
    expect(screen.getByTestId("pickup-board")).toHaveAttribute("data-stale", "true");
  });
});
