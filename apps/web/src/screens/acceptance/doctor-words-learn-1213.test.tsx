import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { setToken } from "../../lib/api";
import { resetSuggestSignals } from "../../lib/suggest-signals";
import { renderWithProviders } from "../../test-utils";
import { DrugField } from "../../components/drug-field";
import type { WireMedicineHit } from "../../lib/formulary-api";

/**
 * ACCEPTANCE — issue #1213 D6 (added 2026-12-16 by the owner's ruling, decision 0110): a picked spelling correction is
 * told to the nickname pipeline as a word the catalogue did not answer — the word alone, no visit, no patient.
 */
const hit = (over: Partial<WireMedicineHit> & Pick<WireMedicineHit, "id" | "name">): WireMedicineHit => ({
  form: "Oral tablet", strength: "10 mg", code: null, routeClass: "systemic", salts: ["cetirizine"], prefix: false, reviewed: true, ...over,
});
const ITEMS = [
  hit({ id: "m-cetrz", name: "Cetrizine (cetirizine hydrochloride) 10 mg oral tablet", prefix: true }),
  { ...hit({ id: "m-cetz", name: "Cetzine (cetirizine) 10 mg oral tablet" }), respelled: "Cetirizine" },
];

function Prescribing(): React.ReactElement {
  const [value, setValue] = useState("");
  return <DrugField value={value} onText={setValue} onPick={(h) => { setValue(h.name); }} inputId="rx-drug" nicknames={{ surface: "consult_web", encounterId: "enc-1" }} />;
}

function stub(): { posted: unknown[] } {
  const posted: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/formulary/medicines/search")) return new Response(JSON.stringify({ items: ITEMS }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.includes("/opd/consult/signals") && init?.method === "POST") posted.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ misses: 0, suggestions: 0 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  return { posted };
}

describe("spec #1213 D6 — a picked correction teaches the learner", () => {
  beforeEach(() => { setToken("t"); resetSuggestSignals(); });
  afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

  it("spec #1213 D6: picking a 'Spelled differently' row logs the typed word as a medicine miss; an ordinary pick logs none", async () => {
    const user = userEvent.setup();
    const { posted } = stub();
    renderWithProviders(<Prescribing />);
    await user.type(screen.getByRole("textbox"), "cetrizine");
    await user.click(await screen.findByTestId("rx-drug-hit-m-cetz"));
    await waitFor(() => expect(posted).toContainEqual({ misses: [{ kind: "medicine", term: "cetrizine", stage: "search" }], suggestions: [] }));
  });

  it("spec #1213 D6: a pick from the ordinary rows logs no miss", async () => {
    const user = userEvent.setup();
    const { posted } = stub();
    renderWithProviders(<Prescribing />);
    await user.type(screen.getByRole("textbox"), "cetrizine");
    await user.click(await screen.findByTestId("rx-drug-hit-m-cetrz"));
    await new Promise((r) => setTimeout(r, 50));
    expect(posted.filter((b) => (b as { misses: unknown[] }).misses.length > 0)).toEqual([]);
  });
});
