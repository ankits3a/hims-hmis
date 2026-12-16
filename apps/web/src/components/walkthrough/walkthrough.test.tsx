import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18n from "../../lib/i18n";
import { EmptyState, GuideFrame, HelpButton } from "./help";
import type { HelpEntry, Tour } from "./types";

/**
 * #1154 (spec item 9) — the shared walkthrough and help, without any module: a step whose element is not on the
 * screen is skipped (the count says so), Escape is Skip, a server that cannot be read starts nothing, the help is a
 * sheet on a phone, and an empty list names its next act with one button.
 */
const TOUR: Tour = {
  notice: "tour.stores.storekeeper", label: "guide.helpName", home: "/",
  steps: [
    { id: "a", targets: ["t-a"], tag: "guide.next", title: "guide.ask", body: "guide.words", short: "guide.skip" },
    { id: "b", targets: ["t-missing"], tag: "guide.next", title: "guide.close", body: "guide.words", short: "guide.skip" },
    { id: "c", targets: ["t-gone", "t-c"], tag: "guide.next", title: "guide.replay", body: "guide.words", short: "guide.skip" },
  ],
};
const HELP: HelpEntry = { title: "guide.helpName", purpose: "guide.replayHint", steps: [{ lead: "guide.next", rest: "guide.back" }], words: ["guide.next"], ask: "guide.ask" };

function serve(seen: boolean | "error"): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${String(input)}`);
    if (seen === "error") return new Response("{}", { status: 500 });
    if ((init?.method ?? "GET") === "POST") return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ seen }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}

function mount(): void {
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
  render(
    <QueryClientProvider client={new QueryClient()}>
      <GuideFrame tour={TOUR} help={(s) => (s === "here" ? HELP : undefined)}>
        <h1>Screen</h1><HelpButton screen="here" /><HelpButton screen="elsewhere" />
        <span data-tour="t-a">A</span><span data-tour="t-c">C</span>
      </GuideFrame>
    </QueryClientProvider>,
  );
}

beforeEach(() => { void i18n.changeLanguage("en"); window.innerWidth = 1366; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the shared walkthrough", () => {
  it("skips a step whose element is absent, takes the next of a step's ids, and remembers Escape as a skip", async () => {
    const user = userEvent.setup();
    const calls = serve(false);
    mount();
    const one = await screen.findByRole("dialog", { name: "Walkthrough step 1 of 2" }, { timeout: 3000 });
    expect(within(one).getByText("Ask the agent")).toBeInTheDocument();
    expect(screen.getByText("A")).toHaveAttribute("data-walkthrough", "current");
    await user.click(within(one).getByRole("button", { name: "Next" }));
    const two = screen.getByRole("dialog", { name: "Walkthrough step 2 of 2" });
    expect(within(two).getByText("Show me the walkthrough again")).toBeInTheDocument();
    expect(screen.getByText("C")).toHaveAttribute("data-walkthrough", "current");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(calls).toContain("POST /api/copilot/notice?key=tour.stores.storekeeper"));
  });

  it("starts nothing when the server cannot be read, and a '?' with no help for its screen is not drawn", async () => {
    serve("error");
    mount();
    await new Promise((r) => setTimeout(r, 900));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Help for this screen" })).toHaveLength(1);
  });

  it("on a phone the help is a sheet (a dialog) that closes with ×", async () => {
    const user = userEvent.setup();
    serve(true);
    window.innerWidth = 390;
    mount();
    await user.click(screen.getByRole("button", { name: "Help for this screen" }));
    const sheet = screen.getByRole("dialog", { name: "Help" });
    expect(within(sheet).getByText("Words on this screen")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Close help" }));
    expect(screen.queryByRole("dialog", { name: "Help" })).toBeNull();
  });

  it("an empty list names what happens next and its one act", () => {
    render(<EmptyState text="No requests yet." hint="Departments ask from their phone." action={<button type="button" className="gd-empty-act">Ask for stock</button>} />);
    expect(screen.getByText("No requests yet.")).toBeInTheDocument();
    expect(screen.getByText("Departments ask from their phone.")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});
