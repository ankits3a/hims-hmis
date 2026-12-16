import en from "../../locales/en.json";
import hi from "../../locales/hi.json";
import { ONE_TIME_NOTICES } from "../../../../../packages/contracts/src/one-time-notices";
import { STORES_HELP, STORES_TOURS } from "./stores-guide-data";
import { storesTourRole } from "./stores-guide";

/**
 * #1154 (spec item 9) — the registry is data: every key it names must be a string in BOTH languages (a missing one
 * would show its key on a coach card), every walkthrough must be one the server remembers, and each role has 4–6 steps.
 */
function leaf(bundle: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>((o, k) => (o !== null && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), bundle);
}

describe("the Stores walkthroughs and help (registry)", () => {
  it("every key a tour or a help entry names is a string in English and Hindi", () => {
    const keys: string[] = [];
    for (const tour of Object.values(STORES_TOURS)) {
      keys.push(tour.label);
      for (const s of tour.steps) keys.push(s.tag, s.title, s.body, s.short);
    }
    for (const h of Object.values(STORES_HELP)) {
      keys.push(h.title, h.purpose, h.ask, ...h.words, ...h.steps.flatMap((s) => [s.lead, s.rest]));
    }
    for (const k of ["stepAria", "step", "skip", "back", "next", "finish", "replayHint", "helpOpen", "helpName", "helpTag", "close", "words", "ask", "replay", "num.5"]) keys.push(`guide.${k}`);
    const missing = keys.filter((k) => typeof leaf(en, k) !== "string" || typeof leaf(hi, k) !== "string");
    expect(missing).toEqual([]);
    expect(keys.length).toBeGreaterThan(300);
  });

  it("each role's walkthrough is a one-time notice the server knows, with 4 to 6 steps; the storekeeper's are the board's five", () => {
    for (const [role, tour] of Object.entries(STORES_TOURS)) {
      expect(Object.keys(ONE_TIME_NOTICES)).toContain(tour.notice);
      expect(tour.notice).toBe(`tour.stores.${role}`);
      expect(tour.steps.length).toBeGreaterThanOrEqual(4);
      expect(tour.steps.length).toBeLessThanOrEqual(6);
    }
    expect(STORES_TOURS.storekeeper.steps.map((s) => leaf(en, s.title))).toEqual([
      "Today is your work list", "Wards waiting for you", "Pick, pack, print the slip", "Hand to the porter with a scan", "Receive a supplier delivery",
    ]);
    for (const h of Object.values(STORES_HELP)) expect(h.steps).toHaveLength(3);
  });

  it("the role is read off the grants, first match wins: manager, storekeeper, HOD, ward, porter, guard", () => {
    const role = (hospital: string[], anywhere: string[] = []): string | null =>
      storesTourRole((p) => hospital.includes(p), (p) => hospital.includes(p) || anywhere.includes(p));
    expect(role(["stores.masters.manage", "materials.stock.issue"])).toBe("manager");
    expect(role(["materials.stock.issue"])).toBe("storekeeper");
    expect(role([], ["stores.indents.approve", "stores.shelf.work"])).toBe("hod");
    expect(role([], ["stores.shelf.read"])).toBe("ward");
    expect(role([], ["stores.carry"])).toBe("porter");
    expect(role([], ["stores.gatepass.scan"])).toBe("guard");
    expect(role(["patients.read"])).toBeNull();
  });
});
