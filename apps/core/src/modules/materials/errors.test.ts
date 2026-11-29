import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { MaterialsError, materialsHttpStatus } from "./errors";
import type { MaterialsErrorCode } from "./errors";

/**
 * PLAN 14 CLOSE, REVIEW FINDING M8 — **THE FILE `errors.ts` PROMISED AND NOBODY WROTE.**
 *
 * `errors.ts` said, in its header, *"Both directions are asserted by `errors.test.ts` at T8, when
 * every thrower exists."* There was no `errors.test.ts`. The sentence was written at T2, read by
 * every later task and by the reviewer of the task meant to write it, and believed by all of them —
 * which is the failure mode worth naming: **a claim about the test suite, made in the file the test
 * was supposed to protect, is indistinguishable from the test until somebody goes looking.**
 *
 * Behind it the union had drifted in BOTH directions at once:
 *
 *   · five declared codes had ZERO throw sites (`batch_required`, `expiry_required`, `expired`,
 *     `mrp_below_cost`, `mrp_above_ceiling`) — every one of them a `qc.ts` `RuleCode`, a DIFFERENT
 *     union recorded on a GRN line as a verdict and never thrown as an error;
 *   · `not_in_transit` was declared for `receiveStock`, made unreachable there by a ternary whose
 *     true branch sat inside a guard that excluded it, and BORROWED by `postGrn` to mean "gate QC
 *     has not run" — the exact practice `errors.ts` forbids two paragraphs above the promise.
 *
 * ═══ WHY THIS TEST READS SOURCE TEXT INSTEAD OF EXERCISING THE CODE ═══
 *
 * The property is *"every declared code has a reachable thrower and every thrower is declared"*,
 * and it is a property of the MODULE, not of any one call. A behavioural suite proves it only for
 * the paths it happens to walk — which is precisely how five codes stayed in the union for nine
 * tasks. Scanning the source is the only form that fails when a code is added with no thrower, or a
 * thrower is added with no code, without anybody remembering to come here.
 *
 * The `billing-purity.test.ts` and `guardrails.test.ts` precedent, both of which read source as
 * text for a property no fixture can express. TypeScript already guarantees direction 2 at compile
 * time for LITERAL arguments; the scan is what catches the direction TypeScript cannot see.
 */

const MODULE_DIR = __dirname;
const REPO_ROOT = resolve(__dirname, "..", "..", "..", "..", "..");
const LOCALES = resolve(REPO_ROOT, "apps", "web", "src", "locales");

/**
 * ═══ COMMENTS ARE STRIPPED BEFORE ANYTHING IS PARSED, AND BOTH DIRECTIONS NEEDED IT ═══
 *
 * This test was written without this step and failed twice on its own prose, which is worth
 * recording because the failures were opposite and both were the scanner's fault, not the code's:
 *
 *   · **A false NEGATIVE.** `declaredCodes` ended the union at the first `;`. A docstring inside
 *     the union — *"The item was found; it is the unit in the request that is wrong"* — cut the
 *     list at eight of twenty-four codes, and direction 1 ("no orphans") then passed VACUOUSLY on a
 *     list it had truncated. A scan that under-reports fails GREEN, which is the dangerous way.
 *   · **A false POSITIVE.** The `not_in_transit` guard searched `transfers.ts` for the string, and
 *     found it in the comment that explains why the code was REMOVED. The better the explanation,
 *     the louder the false alarm.
 *
 * This module documents itself heavily on purpose, so prose is the majority of most of these files
 * — a source scan here is parsing prose unless it says otherwise. It says otherwise.
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
}

/** Every shipped `.ts` in the module — tests excluded, since a test may name any code it likes. */
function shippedSources(): { file: string; text: string }[] {
  return readdirSync(MODULE_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((file) => ({ file, text: stripComments(readFileSync(resolve(MODULE_DIR, file), "utf8")) }));
}

/**
 * The union, read off `errors.ts` itself.
 *
 * Parsed from the SOURCE rather than duplicated as an array here, because a hand-maintained copy of
 * the union in its own test is the §2.54 defect — two copies of one fact, and the copy that drifts
 * is always the one nothing checks.
 */
function declaredCodes(): string[] {
  const text = stripComments(readFileSync(resolve(MODULE_DIR, "errors.ts"), "utf8"));
  const union = text.split("export type MaterialsErrorCode =")[1] ?? "";
  const body = union.split(";")[0] ?? "";
  const codes = [...body.matchAll(/\|\s*"([a-z_]+)"/g)].map((m) => m[1] as string);
  // A truncated parse must fail LOUDLY rather than vacuously satisfy every filter below it.
  expect(codes.length).toBeGreaterThan(20);
  return codes;
}

/**
 * Throw sites, matched across line breaks.
 *
 * **The `[\s\S]*?` is load-bearing and it is finding F8's lesson in miniature.** House style breaks
 * a long `new MaterialsError(` over three lines, so a single-line regex reports ZERO throwers for a
 * code thrown four times — and a scan that under-reports would make this test PASS while the union
 * rotted, which is worse than not having it.
 */
function throwSites(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const { file, text } of shippedSources()) {
    if (file === "errors.ts") continue;
    for (const m of text.matchAll(/new MaterialsError\(\s*"([a-z_]+)"/g)) {
      const code = m[1] as string;
      const set = found.get(code) ?? new Set<string>();
      set.add(file);
      found.set(code, set);
    }
  }
  return found;
}

describe("the materials error union (Plan 14 CLOSE, M8)", () => {
  it("direction 1: every DECLARED code has at least one throw site in shipped module source", () => {
    const thrown = throwSites();
    const orphans = declaredCodes().filter((c) => !thrown.has(c));
    /**
     * The message names the two ways an orphan happens, because both have now been seen in this
     * module and they need opposite fixes: a code that belongs to `qc.ts`'s `RuleCode` union was
     * transcribed here by mistake (remove it), or a refusal was designed and never implemented
     * (write the thrower). Guessing wrong turns a missing feature into a deleted one.
     */
    expect({ orphans }).toEqual({ orphans: [] });
  });

  it("direction 2: every THROWN code is declared in the union", () => {
    const declared = new Set(declaredCodes());
    const undeclared = [...throwSites().keys()].filter((c) => !declared.has(c));
    expect({ undeclared }).toEqual({ undeclared: [] });
  });

  /**
   * The one the reviewer actually caught, pinned so it cannot come back by a different name.
   *
   * `qc.ts` owns `RuleCode` — a GRN line's VERDICT, written to `grn_lines.reject_reason` and
   * rendered by the screen. Five of its members were also declared as thrown errors. The two unions
   * may legitimately OVERLAP (`batch_frozen` and `agreement_missing` are genuinely both: a rule the
   * gate applies AND a refusal the ledger raises), so this is not a no-overlap assertion — it is
   * the sharper one that a member of both unions must actually be thrown somewhere.
   */
  it("a RuleCode may also be an error code — but only if something THROWS it", () => {
    const ruleCodeText = readFileSync(resolve(MODULE_DIR, "qc.ts"), "utf8");
    const union = ruleCodeText.split("export type RuleCode =")[1]?.split(";")[0] ?? "";
    const ruleCodes = new Set([...union.matchAll(/\|\s*"([a-z_]+)"/g)].map((m) => m[1] as string));
    const declared = declaredCodes();
    const thrown = throwSites();

    const inBoth = declared.filter((c) => ruleCodes.has(c));
    expect(inBoth.sort()).toEqual(["agreement_missing", "batch_frozen"]);
    for (const c of inBoth) expect({ code: c, thrownIn: [...(thrown.get(c) ?? [])] }).not.toEqual({ code: c, thrownIn: [] });

    // And the five M8 removed are gone: RuleCodes only, never error codes.
    for (const c of ["batch_required", "expiry_required", "expired", "mrp_below_cost", "mrp_above_ceiling"]) {
      expect({ code: c, declaredAsError: declared.includes(c), isRuleCode: ruleCodes.has(c) })
        .toEqual({ code: c, declaredAsError: false, isRuleCode: true });
    }
  });

  /**
   * `not_in_transit` is gone, and the guard is written against the STRING rather than the type so
   * that re-adding it — which is the tempting fix for a future wrong-status refusal — has to
   * confront this test and its reason rather than sliding past a typecheck.
   */
  it("`not_in_transit` is not resurrected: `receiveStock` could never throw it and `postGrn` borrowed it", () => {
    expect(declaredCodes()).not.toContain("not_in_transit");
    const byFile = new Map(shippedSources().map((f) => [f.file, f.text]));
    // CODE only: the comment in `transfers.ts` that explains the removal names the string, and must.
    expect(byFile.get("transfers.ts")).not.toContain("not_in_transit");
    // `postGrn` now says what it means.
    expect(byFile.get("grn.ts")).toContain('"qc_not_run"');
  });

  /**
   * ═══ SECOND-PASS FINDING F7 — THE TWO DIRECTIONS ABOVE CANNOT SEE A **BORROW** ═══
   *
   * A code raised for a subject it was not defined for satisfies *declared ⇒ thrown* and
   * *thrown ⇒ declared* perfectly. That is how `not_in_transit` survived nine tasks meaning "gate
   * QC has not run", and the same sweep that removed it found `already_received` raised from SEVEN
   * sites with six different subjects while its docstring named one.
   *
   * **A test cannot read intent, so it pins the CENSUS instead.** The set of files that raise a
   * shared code is a fact; a new file joining it is a decision. Pinning the set turns that decision
   * into a diff somebody has to justify, which is the most a mechanical guard can do here — and it
   * is strictly more than nothing, which is what guarded it before.
   *
   * `already_received` is deliberately shared: `errors.ts` widens its definition to "an action
   * already taken on a row that is now terminal", on the grounds that the REMEDY is identical for
   * every one of them. That argument is in the union; this is the tripwire under it.
   */
  it("F7: `already_received` is SHARED on purpose — its throw-site census is pinned", () => {
    const sites = throwSites().get("already_received") ?? new Set<string>();
    expect([...sites].sort()).toEqual(["grn.ts", "ledger.ts", "transfers.ts", "vendors.ts"]);
  });

  /**
   * ═══ EVERY CODE RAISED FROM THREE OR MORE FILES, ENUMERATED WITH ITS REASON ═══
   *
   * The first draft of this leg asserted *"no other code is shared across more than two files"* and
   * failed immediately on four healthy ones. **File count does not imply a borrow** — `unknown_batch`
   * means "no such batch" in all three of its files, and a module-wide vocabulary is the entire
   * point of a shared union. The heuristic was wrong, and a guard that cries wolf on correct code
   * gets deleted by the third person who trips it.
   *
   * So the census is EXPLICIT instead. Each row below is a claim somebody made once, and a new file
   * joining any of these sets — or a new code reaching three files — fails here and has to be
   * argued in the diff. That is the honest limit of a mechanical check on a semantic property:
   * **it cannot tell a borrow from a vocabulary, but it can make every instance visible.**
   */
  it("the shared codes are enumerated, each with a reason — a new sharer must argue in the diff", () => {
    const shared: Record<string, string[]> = {};
    for (const [code, files] of throwSites()) {
      if (files.size > 2) shared[code] = [...files].sort();
    }
    expect(shared).toEqual({
      // "an action already taken on a row that is now terminal" — six subjects, ONE remedy (F7).
      already_received: ["grn.ts", "ledger.ts", "transfers.ts", "vendors.ts"],
      // "this batch exists and disagrees with what the caller believes" — one meaning throughout.
      batch_mismatch: ["consumption.ts", "grn.ts", "transfers.ts"],
      // "no such batch". The id is wrong, wherever it came from. Parity P4: a return's, a write-off's
      // or a recall's batch — the same wrong id.
      // A5: the stock ledger statement's batch filter — the same wrong id.
      unknown_batch: ["consumption.ts", "ledger.ts", "recalls.ts", "stock-ledger-view.ts", "supplier-returns.ts", "transfers.ts", "write-offs.ts"],
      // Parity P4 — "the store cannot give this much": the ledger's own refusal, and the same number
      // asked before a return or a write-off is written (on hand less reserved, frozen and what other
      // live documents hold), so the person learns it at the draft rather than at dispatch.
      insufficient_stock: ["ledger.ts", "supplier-returns.ts", "transfers.ts", "write-offs.ts"],
      // Parity P4 — "that resource is not a store": the store guard's own 404, asked by a return's
      // and a write-off's line as it is by a transfer.
      unknown_store: ["stores.ts", "supplier-returns.ts", "transfers.ts", "write-offs.ts"],
      // "the id names no row of this kind" — GRN, transfer, lot, bank change. `errors.ts`'s F5
      // clause argues this one at length; it is the module's generic 404 by design.
      // Parity P3: a supplier bill naming a GRN that is not there — the same "no such document".
      // #1047: a credit note without a return that is not there — the same "no such document".
      unknown_document: ["consumption.ts", "grn.ts", "ledger.ts", "materials.controller.ts", "supplier-bills.ts", "supplier-returns.ts", "transfers.ts", "vendors.ts"],
      // "no such item".
      // PHARMACY P6: either item of a merge not found — the same "no such item".
      // PHARMACY GAP A6b: an item on an indent that is not there — the same "no such item".
      // A5: the item the stock ledger statement is asked for — the same "no such item".
      // #635: a rate quoted for an item that is not there — the same "no such item".
      unknown_item: ["grn.ts", "indents.ts", "item-merge.ts", "items.ts", "materials.controller.ts", "purchase-orders.ts", "stock-ledger-view.ts", "supplier-bills.ts", "vendor-rates.ts"],
      // Parity P2 — the act's own grant check, answered as the route guard would (403): counts,
      // adjustments, and the purchase order's raise/read. One meaning: you do not hold the grant.
      // Parity P3: the supplier bill's and the payment run's own grant checks — the same meaning.
      // Parity P4: the return's, the write-off's and the recall's own grant checks — the same meaning.
      // PHARMACY P6: the item merge's own grant check (raise, merge, the duplicates list) — the same meaning.
      // PHARMACY GAP A6b: the indent's own grant checks (raise, issue, reject, cancel) — the same meaning.
      // A5: the stock ledger statement's own `materials.stock.read` check — the same meaning.
      // OWNER RULING 2026-09-30: only a person changes a stores setting (`settings.ts`) — the same meaning.
      // #635: a vendor's rate contract set or ended without `materials.vendors.manage` — the same meaning.
      // #1072: a rate claim read without a returns or paying grant, or sent or dropped without `materials.returns.manage` — the same meaning.
      permission_denied: ["adjustments.ts", "counts.ts", "indents.ts", "item-merge.ts", "payments.ts", "purchase-orders.ts", "rate-claims.ts", "recalls.ts", "settings.ts", "stock-ledger-view.ts", "supplier-bills.ts", "supplier-returns.ts", "vendor-rates.ts", "write-offs.ts"],
      // "say why": a count closed, an order, a bill or a run cancelled, a bill's difference accepted —
      // every one is a free-text reason the act refuses to take empty. One meaning, one remedy.
      // Parity P4: a return cancelled or closed, a credit note cancelled, a recall raised — the same.
      // PHARMACY GAP A6b: an indent rejected or cancelled — the same.
      // #1047: a captured GRN cancelled — the same.
      // #1072: a rate claim dropped — the same (a reason code, and words for "other").
      reason_required: ["counts.ts", "grn.ts", "indents.ts", "payments.ts", "purchase-orders.ts", "rate-claims.ts", "recalls.ts", "supplier-bills.ts", "supplier-returns.ts"],
      // #1066 — "no such count": the count's own 404, asked by a count's adjustment and by the cycle count's settle
      // (`cycle-counts.ts`) — the same id addressed, the same meaning.
      unknown_count: ["adjustments.ts", "counts.ts", "cycle-counts.ts"],
      // "no such vendor": the master's own 404, reached from a bill, a payment and a ledger.
      // Parity P4: the vendor a return is drafted to — the same master's 404.
      // #635: the vendor a rate contract is quoted by — the same master's 404.
      unknown_vendor: ["materials.controller.ts", "payments.ts", "supplier-bills.ts", "supplier-returns.ts", "vendor-rates.ts", "vendors.ts"],
    });
  });

  it("NOTHING in the union answers 5xx — the Plan 09 / Plan 13 / M1 lesson, asserted", () => {
    const statuses = declaredCodes().map((c) => materialsHttpStatus(c as MaterialsErrorCode));
    expect(statuses.every((s) => s >= 400 && s < 500)).toBe(true);
    // 14c: `permission_denied` answers 403, the route guard's own status, for the act's own check.
    expect([...new Set(statuses)].sort()).toEqual([403, 404, 409]);
  });

  /**
   * m8 — `unknown_uom` is the one `unknown_*` that is NOT a 404, and the asymmetry is deliberate
   * enough to pin. Every other `unknown_*` names a row the caller addressed and we could not find.
   * `unknown_uom` means the item WAS found and the unit in the request body is wrong.
   */
  it("m8: `unknown_uom` answers 409, and every other `unknown_*` answers 404", () => {
    expect(materialsHttpStatus("unknown_uom")).toBe(409);
    const others = declaredCodes().filter((c) => c.startsWith("unknown_") && c !== "unknown_uom");
    expect(others.length).toBeGreaterThan(0);
    for (const c of others) expect({ c, s: materialsHttpStatus(c as MaterialsErrorCode) }).toEqual({ c, s: 404 });
  });

  /**
   * m6 — a code with no locale key reaches a Hindi storekeeper as an English sentence.
   *
   * This lives HERE rather than in `apps/web` on purpose: the union is authored in this directory,
   * so the test that fails when it grows must be in this directory too. A parity test on the web
   * side would only fail after somebody thought to look.
   */
  it("m6: every declared code has a sentence in BOTH locales", () => {
    const en = JSON.parse(readFileSync(resolve(LOCALES, "en.json"), "utf8")) as Record<string, Record<string, string>>;
    const hi = JSON.parse(readFileSync(resolve(LOCALES, "hi.json"), "utf8")) as Record<string, Record<string, string>>;
    const codes = declaredCodes();
    expect({ missingEn: codes.filter((c) => en.materialsErrors?.[c] === undefined) }).toEqual({ missingEn: [] });
    expect({ missingHi: codes.filter((c) => hi.materialsErrors?.[c] === undefined) }).toEqual({ missingHi: [] });
    // No key without a code either — a stale sentence for a code that no longer exists is dead
    // weight a translator will keep maintaining.
    expect(Object.keys(en.materialsErrors ?? {}).filter((k) => !codes.includes(k))).toEqual([]);
    // And the Hindi is actually Hindi, not a copy of the English (the parity test cannot see this).
    const same = codes.filter((c) => en.materialsErrors?.[c] === hi.materialsErrors?.[c]);
    expect({ untranslated: same }).toEqual({ untranslated: [] });
  });

  it("a MaterialsError carries its code, its message and its detail unchanged", () => {
    const e = new MaterialsError("insufficient_stock", "not enough", { available: 3 });
    expect({ name: e.name, code: e.code, message: e.message, detail: e.detail })
      .toEqual({ name: "MaterialsError", code: "insufficient_stock", message: "not enough", detail: { available: 3 } });
    // The message defaults to the code rather than to an empty string.
    expect(new MaterialsError("negative_stock").message).toBe("negative_stock");
  });
});
