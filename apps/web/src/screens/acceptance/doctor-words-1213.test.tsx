import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { setToken } from "../../lib/api";
import { renderWithProviders, stubFetch } from "../../test-utils";
import { DrugField } from "../../components/drug-field";
import type { WireMedicineHit } from "../../lib/formulary-api";

/**
 * ACCEPTANCE — issue #1213, spec docs/specs/1213-medicine-search-doctor-words.md (owner APPROVED 2026-12-16): the screen
 * half of D4. The server marks the rows it found through a spelling correction; the doctor's field shows each group under
 * its own line, and the rows stay ordinary picks.
 */
const hit = (over: Partial<WireMedicineHit> & Pick<WireMedicineHit, "id" | "name">): WireMedicineHit => ({
  form: "Oral tablet", strength: "10 mg", code: null, routeClass: "systemic", salts: ["cetirizine"], prefix: false, reviewed: true, ...over,
});

function Prescribing(): React.ReactElement {
  const [value, setValue] = useState("");
  return <DrugField value={value} onText={setValue} onPick={(h) => { setValue(h.name); }} inputId="rx-drug" nicknames={{ surface: "consult_web", encounterId: "enc-1" }} />;
}

describe("spec #1213 — web", () => {
  beforeEach(() => { setToken("t"); });
  afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

  it("spec #1213 D4 (screen): each corrected group sits under its own 'Spelled differently' line, and its rows are picked as usual", async () => {
    const user = userEvent.setup();
    stubFetch({
      "GET /api/formulary/medicines/search": {
        items: [
          hit({ id: "m-cetrz", name: "Cetrizine (cetirizine hydrochloride) 10 mg oral tablet", prefix: true }),
          { ...hit({ id: "m-cetz", name: "Cetzine (cetirizine) 10 mg oral tablet" }), respelled: "Cetirizine" },
          { ...hit({ id: "m-cetg", name: "Cetirizine 10 mg oral tablet", code: "D0500" }), respelled: "Cetirizine" },
          { ...hit({ id: "m-cefa", name: "Cefatrizine 500 mg oral capsule", form: "Oral capsule", salts: ["cefatrizine"] }), respelled: "Cefatrizine" },
        ],
      },
    });
    renderWithProviders(<Prescribing />);
    await user.type(screen.getByRole("textbox"), "cetrizine");

    const list = await screen.findByTestId("rx-drug-hits");
    const lines = within(list).getAllByTestId(/^rx-drug-respelled-/);
    expect(lines.map((l) => l.textContent)).toEqual(["Spelled differently: Cetirizine", "Spelled differently: Cefatrizine"]);
    // The line stands right above its group's first row, and the uncorrected row has no line above it.
    const order = Array.from(list.querySelectorAll("[data-testid^='rx-drug-respelled-'], [data-testid^='rx-drug-hit-']")).map((e) => e.getAttribute("data-testid"));
    expect(order).toEqual([
      "rx-drug-hit-m-cetrz", "rx-drug-respelled-Cetirizine", "rx-drug-hit-m-cetz", "rx-drug-hit-m-cetg", "rx-drug-respelled-Cefatrizine", "rx-drug-hit-m-cefa",
    ]);
    await user.click(screen.getByTestId("rx-drug-hit-m-cetg"));
    expect(screen.getByRole("textbox")).toHaveValue("Cetirizine 10 mg oral tablet");
  });
});
