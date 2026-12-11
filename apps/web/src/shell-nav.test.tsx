import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { AuthProvider } from "./lib/auth";
import { setToken } from "./lib/api";
import { router } from "./router";
import { stubFetch } from "./test-utils";
import i18next from "./lib/i18n";

/**
 * PLAN 11h T6 — the shell renders the navigation THIS PERSON CAN USE, and nothing else.
 *
 * Before this, sixteen links were rendered to every role alike and fourteen of them answered 403
 * to a cashier — the "dark screens" the 2026-08-24 synthetic smoke test reported. The fix is a
 * projection, not a guard: every route still carries its server-side `@RequirePermission`, and
 * these assertions are about what a person is OFFERED.
 */
function renderShell(hospital: string[], modules?: { dark: string[]; on: string[] }): void {
  stubFetch({
    "GET /api/auth/me": { actor: { type: "user", id: "u1" }, permissions: { hospital, scoped: { department: {}, floor: {} } }, ...(modules === undefined ? {} : { modules }) },
    "GET /api/ops/mode": { mode: "commissioning" },
    "GET /api/alerts": { items: [] },
    "GET /api/patients/search": { items: [] },
    "GET /api/opd/summary": { departments: [] },
    "GET /api/billing/session/current": { session: null },
    "GET /api/me/figures": { registered: 0, visits: 0, collected: 0, waiting: 0 },
  });
  setToken("t-1");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        {/*
          FD-9 — `/merge` and NOT `/registration`: that route is deleted with the old front-desk
          design. The route this mounts on is incidental to every assertion in this file — they are
          all about what the SHELL offers — but it has to be a route that exists, or the router
          renders `Not Found` and the nav under test is never drawn at all. `/merge` is chosen for
          being inert on mount: it fetches nothing until somebody types.
        */}
        <RouterProvider router={router} history={createMemoryHistory({ initialEntries: ["/merge"] })} />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => { setToken(null); });

it("offers only the screens the signed-in person holds a permission for", async () => {
  /*
    ═══ FD-9 — THE SAME GRANT, AND ONE FEWER LINK, WHICH IS THE FINDING RATHER THAN A FIXTURE EDIT ═══

    The grant is unchanged: `patients.register` + `billing.invoice.issue`. What changed is that
    `patients.register` now opens NO NAV ROW. `/registration` is deleted, and the front-desk row
    that replaced it — `{ to: "/counter", permission: "opd.visits.open" }`, matching
    `opdManifest.menu`, which `nav-parity.test.ts` compares — rides the VISIT permission, because
    the desk it points at opens visits.

    `front_office` holds both, so the counter clerk this suite describes is unaffected. Two roles
    are: `lab_reception` and `radiology_receptionist` hold `patients.register` WITHOUT
    `opd.visits.open`, and their nav no longer carries a registration door. Their door is the
    command palette's `/counter` command, which is declared on `patients.register` for exactly that
    reason (`components/command-palette.tsx`). Asserted below so the gap is a recorded decision
    rather than something a later reader has to rediscover.

    ═══ FD-25 — AND THAT GAP IS NOW CLOSED, WHICH IS WHY THIS TEST CHANGED ═══

    `patients.register` opens a nav row again, because `/registration` is a real route again for a
    real second seat. Read the paragraph above as history: `lab_reception` and
    `radiology_receptionist` were the two roles it named as having no registration door but the
    command palette, and they are the two roles that get one back here — WITHOUT gaining
    `opd.visits.open`, which they should not have and still do not.

    That is the second time this file has recorded a real access consequence of a nav decision
    rather than a fixture edit, and it is worth keeping both halves: the deletion cost two roles a
    door, and restoring the route gave it back to exactly those two.
  */
  renderShell(["patients.register", "billing.invoice.issue"]);

  // The billing counter (`nav.billing` = "Counter") is this person's one screen.
  await waitFor(() => expect(screen.getByRole("link", { name: "Counter" })).toBeInTheDocument());

  // The fourteen that would have answered 403 are simply not offered.
  expect(screen.queryByRole("link", { name: "Users" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Merge review" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "OPD desk" })).not.toBeInTheDocument();
  // PLAN 16a T7 — the formulary desk is `formulary.manage`, held by `pharmacy` alone (DD10). A
  // clerk with a counter permission is not offered it, which is also why the link is invisible on
  // the live deployment today: that role exists and has no holders.
  expect(screen.queryByRole("link", { name: "Formulary" })).not.toBeInTheDocument();
  // FD-25 — `patients.register` reaches the REGISTRATION seat, and this is the assertion that
  // records the reversal: it read `not.toBeInTheDocument()` while the route was deleted.
  expect(screen.getByRole("link", { name: "Registration" })).toBeInTheDocument();
  // `/appointment` is still deleted, so it is still offered by nobody under any grant.
  expect(screen.queryByRole("link", { name: "Appointment" })).not.toBeInTheDocument();
  // …and it still does NOT reach Desk One. `opd.visits.open` is what does, and these two roles do
  // not hold it — a seat offered to somebody who would 403 on arrival is worse than no seat.
  expect(screen.queryByRole("link", { name: "Desk One" })).not.toBeInTheDocument();
});

/**
 * ═══ FD-25 — TWO SEATS, EACH OFFERED ONCE. THE GUARD IS "ONCE", NOT "ONE ROW" ═══
 *
 * FD-9 asserted that Desk One was the ONLY front-desk row, because the hospital staffed one person
 * and three names for one job is what put the owner on the wrong counter in FD-1.
 *
 * The hospital now staffs three seats and `/registration` is a real route again. That does NOT
 * re-open FD-1's defect, and the difference is worth stating precisely because it is the thing a
 * future reader will get wrong: FD-1's defect was two names for ONE SCREEN. These are two screens
 * for two staffing shapes — `/counter` on `opd.visits.open` is one person doing registration,
 * appointment and billing as stages of one session; `/registration` on `patients.register` is a
 * clerk who registers and routes and holds no drawer.
 *
 * So the invariant that survives is EXACTLY-ONCE-EACH, and it is the one that would actually catch
 * a regression: a duplicated row, or a row appearing under a permission its holder does not have.
 */
/**
 * ═══ FD-25 — NO TWO NAV ROWS MAY READ THE SAME ═══
 *
 * FOUND BY LOOKING, not by this suite: `/appointment` and `/opd/appointments` both rendered the
 * label "Appointments", one under DESK and one under OPD, a centimetre apart. Both rows were
 * correct in their own file; the defect only exists in the relationship between them, which is why
 * nothing failed.
 *
 * A nav is a list of PLACES. Two places a person cannot tell apart is FD-1's defect — the one that
 * put the owner on the wrong counter and had them report the right screen as broken — and it will
 * recur every time a screen is named after its noun instead of its job. So it is mechanical now:
 * whatever a person holds, no two links they are offered may carry the same words.
 */
it("FD-25: no two nav rows a person can see read the same", async () => {
  /* An owner-shaped grant list: the widest nav anybody gets, which is where collisions surface. */
  renderShell([
    "opd.visits.open", "patients.register", "opd.appointments.manage", "opd.appointments.read",
    "patients.merge", "billing.invoice.issue", "opd.masters.manage", "opd.vitals.record",
    "staff.reports.read", "approvals.requests.read",
  ]);
  /*
    Waits on a row this test does NOT make a claim about. Anchoring the wait on "Booking desk" —
    the label the first version of this guard was written to protect — made the test fail on the
    WAIT rather than on the duplicate assertion when that label regressed, which is a proof of
    nothing. A guard must fail on its own claim.
  */
  await waitFor(() => expect(screen.getByRole("link", { name: "Registration" })).toBeInTheDocument());
  const labels = screen.getAllByRole("link").map((a) => a.textContent?.trim() ?? "");
  const seen = new Map<string, number>();
  for (const label of labels) seen.set(label, (seen.get(label) ?? 0) + 1);
  const duplicated = [...seen.entries()].filter(([, n]) => n > 1).map(([label]) => label);
  expect(duplicated, `these nav labels appear more than once, so a clerk cannot tell the places apart: ${duplicated.join(", ")}`).toEqual([]);
});

it("a clerk holding all three seat grants is offered each seat exactly once, and Desk One once, leading them", async () => {
  /*
    ALL THREE GRANTS, and the third one is the point of the fixture: `/appointment` rides
    `opd.appointments.manage`, which is a DIFFERENT key from the other two. The first version of
    this test asserted the appointment row while granting only the counter clerk's three, and it
    failed — correctly. A row must appear for the grant that opens it and for no other, so a test
    asserting a row must hold that row's key or it is asserting a privacy defect.
  */
  renderShell(["opd.visits.open", "patients.register", "opd.appointments.manage", "billing.invoice.issue"]);
  await waitFor(() => expect(screen.getByRole("link", { name: "Registration" })).toBeInTheDocument());
  const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
  /*
    FD-25 — AND DESK ONE IS NOT A FOURTH DOOR. The owner ruled on 2026-09-05 that `/counter` keeps
    working and leaves the nav: the row is a recommendation ("here is where you work") and offering
    four front-desk entries to a clerk who works at one is how a nav stops being read. The ROUTE
    still serves — a one-person desk wants exactly that screen — and the command palette still
    offers it by name, which is a search rather than a menu.

    2026-10-01 — AND THE OWNER REVERSED IT, from staging: the front desk's dashboard had no menu
    item that opened `/counter`. The paragraph above is history. Desk One is a row again, once, and
    it leads the desk group; this assertion read `not.toContain("/counter")` until then.
  */
  expect(hrefs.filter((h) => h === "/counter")).toHaveLength(1);
  expect(hrefs.indexOf("/counter")).toBeLessThan(hrefs.indexOf("/registration"));
  expect(hrefs.filter((h) => h === "/registration")).toHaveLength(1);
  /*
    FD-25 — and `/appointment` too, now that its screen exists. THREE SEATS, EACH OFFERED ONCE, is
    the invariant that survives FD-9's "only one front-desk row": that ruling was about three NAMES
    for one job, and these are three screens for three staffing shapes. A duplicated row, or a row
    offered to somebody who would 403 on arrival, still fails here.
  */
  expect(hrefs.filter((h) => h === "/appointment")).toHaveLength(1);
});

/**
 * THE HALF THAT MATTERS MORE: a seat is offered to the grant that opens it AND TO NOBODY ELSE. A
 * registration clerk holding no `opd.visits.open` must not be shown Desk One — being offered a
 * screen that 403s on arrival is how a clerk learns to distrust the nav.
 */
it("FD-25: the registration clerk is offered the registration seat and NOT Desk One", async () => {
  renderShell(["patients.register"]);
  await waitFor(() => expect(screen.getByRole("link", { name: "Registration" })).toBeInTheDocument());
  const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
  expect(hrefs.filter((h) => h === "/registration")).toHaveLength(1);
  expect(hrefs).not.toContain("/counter");
});

/**
 * PLAN 17b T8 — THE LABORATORY'S FOUR, AND THE SEPARATION THAT MATTERS AT THE SHELL.
 *
 * DD16 splits `lab.results.enter` from `lab.results.verify` so a technologist can key numbers all
 * day and sign none. The shell has to honour that: a bench technologist is offered the bench and
 * NOT the signing screen, and offering it would put a person one click from a 403 on the one screen
 * whose whole purpose they may not act on.
 */
it("17b: the bench technologist is offered the bench and NOT verify-and-report", async () => {
  renderShell(["lab.accession.operate", "lab.results.enter", "lab.worklist.read"]);
  await waitFor(() => expect(screen.getByRole("link", { name: "Bench" })).toBeInTheDocument());
  expect(screen.queryByRole("link", { name: "Verify & report" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Lab desk" })).not.toBeInTheDocument();
});

it("17b: the pathologist is offered verify-and-report", async () => {
  renderShell(["lab.results.verify"]);
  await waitFor(() => expect(screen.getByRole("link", { name: "Verify & report" })).toBeInTheDocument());
  expect(screen.queryByRole("link", { name: "Bench" })).not.toBeInTheDocument();
});

it("16a → B3: the formulary desk's permission opens the pharmacy office, where the formulary is a page", async () => {
  // GAP-CLOSURE B3 — the formulary is a page of the office's Items side now, not a nav row of its own.
  // The grant that guarded the row is what shows the office link to its holder.
  renderShell(["formulary.manage"]);
  await waitFor(() => expect(screen.getByRole("link", { name: "Pharmacy office" })).toBeInTheDocument());
  expect(screen.queryByRole("link", { name: "Formulary" })).not.toBeInTheDocument();
  // `formulary.read` is a PRESCRIBER's permission (the consult autocomplete) and opens no desk.
  expect(screen.queryByRole("link", { name: "Desk One" })).not.toBeInTheDocument();
});

/**
 * GAP-CLOSURE B3 — THE STORES GROUP IS TWO LINKS. The office used to be offered on `materials.po.raise`
 * alone, so a pharmacist whose only reach is the law (the H1 register) had no door to the screen its
 * pages now live on. Any grant that shows a side or an entry of the office shows its link.
 */
it("B3: a pharmacist holding only the H1 register's grant is offered the office, and no folded row", async () => {
  renderShell(["pharmacy.register.read"]);
  await waitFor(() => expect(screen.getByRole("link", { name: "Pharmacy office" })).toBeInTheDocument());
  expect(screen.queryByRole("link", { name: "H1 register" })).not.toBeInTheDocument();
});

it("B3: an owner-shaped grant sees the stores group as the office alone — no folded leaf", async () => {
  renderShell([
    "materials.po.raise", "materials.items.manage", "materials.vendors.manage", "materials.stock.read", "materials.counts.perform",
    "pharmacy.sale_items.manage", "pharmacy.pharmacists.manage", "pharmacy.dispense.read", "pharmacy.reports.read",
    "pharmacy.register.read", "pharmacy.retail.manage", "pharmacy.downtime.enter", "formulary.manage",
  ]);
  await waitFor(() => expect(screen.getByRole("link", { name: "Pharmacy office" })).toBeInTheDocument());
  const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
  for (const gone of ["/formulary/admin", "/materials/items", "/materials/vendors", "/materials/grn", "/materials/counts", "/materials/transfers",
    "/pharmacy/items", "/pharmacy/pharmacists", "/pharmacy/reorder", "/pharmacy/office/reports", "/pharmacy/registers/h1", "/pharmacy/retail-licence", "/pharmacy/downtime"]) {
    expect(hrefs, gone).not.toContain(gone);
  }
  expect(hrefs.filter((h) => h === "/pharmacy/office")).toHaveLength(1);
  expect(hrefs).toContain("/pharmacy/desk");
});

it("B3: a grant that reaches no side of the office is not offered it", async () => {
  // The other half: `anyOf` must not make the office everybody's.
  renderShell(["patients.merge"]);
  await waitFor(() => expect(screen.getByText("Merge review")).toBeInTheDocument());
  expect(screen.queryByRole("link", { name: "Pharmacy office" })).not.toBeInTheDocument();
});

it("a person whose role holds nothing is TOLD SO rather than shown a blank bar", async () => {
  renderShell([]);

  // "The app is broken" and "my account has no access" go to different people; the shell must
  // not make the second look like the first.
  await waitFor(() =>
    expect(screen.getByText(/No screens are available to your role/i)).toBeInTheDocument(),
  );
  expect(screen.queryByRole("link", { name: "Desk One" })).not.toBeInTheDocument();
});

/**
 * PLAN 07b T8 — THE ROW IS GROUPED, AND THE COUNTER LEADS IT.
 *
 * Twenty-seven links in one undifferentiated row is a list a person re-reads every time rather than
 * a place they know their way around, and holding three roles bought MORE of that row rather than a
 * better one. The group labels are the structure; the counter leading is the point, because that is
 * where a one-person desk actually works.
 */
it("07b T8: the nav is grouped, and a counter clerk's Desk group comes before the rest", async () => {
  /*
    FD-9 — THE GRANT LIST GREW BY ONE AND THE ASSERTION MOVED WITH IT.

    It used to grant exactly the counter clerk's three (`opd.visits.open`, `patients.register`,
    `billing.invoice.issue`) and then assert that `/counter` came before `/registration`. The
    owner's 03-Sep ruling DELETED `/registration` — Desk One at `/counter` registers, seats and
    bills as three stages of one session — which left `patients.register` with no nav row at all
    and this test asserting an order between one link and nothing.

    `patients.merge` is added so the Patients group has a member to be ordered AFTER, and the claim
    the test exists to make is unchanged: the desk group leads the row, because the counter is where
    a one-person desk works and it must not be the ninth similar-looking word.
  */
  renderShell(["opd.visits.open", "patients.register", "patients.merge", "billing.invoice.issue"]);
  await waitFor(() => { expect(screen.getByText("Merge review")).toBeInTheDocument(); });

  const nav = screen.getByRole("navigation");
  expect(nav).toHaveTextContent("Desk");
  expect(nav).toHaveTextContent("Patients");
  expect(nav).toHaveTextContent("Billing");

  // Reading order is the order a desk WORKS in: the counter first, not the ninth similar-looking word.
  const text = nav.textContent ?? "";
  expect(text.indexOf("Desk")).toBeLessThan(text.indexOf("Patients"));

  /**
   * ═══ FD-2 — THIS ASSERTION IS ABOUT LINK ORDER, NOT SUBSTRING POSITIONS ═══
   *
   * It used to read `text.indexOf("Counter") < text.indexOf("Registration")` over the nav's whole
   * `textContent`, and that only worked while the desk link was called "Counter" and nothing else
   * in the row contained the word "Registration". FD-2 renamed the desk link and the old form
   * promptly asserted something it never meant. The claim is about ORDER OF LINKS, so it is made
   * against the links themselves — immune to a rename, which is the point: a label is a product
   * decision and should not be able to break a structural test.
   */
  const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
  /*
    FD-25 — DESK ONE IS NO LONGER A ROW, on the owner's 2026-09-05 ruling: keep it working, keep it
    out of the nav. So the desk group's leading row is `/registration`, and this test's claim is
    unchanged — the group a front desk works in reads before the patient-record rows. The absence is
    asserted below rather than left implied, because "the row quietly came back" is exactly the
    regression a ruling like this suffers.

    2026-10-01 — the owner reversed that ruling (see `router.tsx`'s NAV). Desk One leads the group
    again, which is this test's original claim: the counter first, not the ninth similar word.
  */
  expect(hrefs.indexOf("/counter")).toBeGreaterThanOrEqual(0);
  expect(hrefs.indexOf("/counter")).toBeLessThan(hrefs.indexOf("/registration"));
  expect(hrefs.indexOf("/registration")).toBeGreaterThanOrEqual(0);
  expect(hrefs.indexOf("/registration")).toBeLessThan(hrefs.indexOf("/merge"));
  /*
    FD-25 — `/registration` is asserted here and `/appointment` is NOT, and the difference is the
    fixture rather than an oversight: this person holds `patients.register` but not
    `opd.appointments.manage`, so the appointment row correctly does not appear for them. The claim
    this test makes is about GROUP ORDER, and one desk row proves it. Widening the grant to force a
    third row in would be changing the fixture to suit the assertion.
  */
  expect(hrefs).not.toContain("/appointment");
});

/** A group with nothing in it must not render its label — an empty heading is furniture. */
it("07b T8: a group the person holds nothing in does not render at all", async () => {
  /*
    FD-9 — `patients.merge` replaces `patients.register` as the one grant here. The claim is about
    EMPTY GROUPS, and it needs a person who holds something in exactly one group.

    FD-25 — AND IT STILL HAS TO BE `patients.merge`, FOR A NEW REASON. FD-9's reason was that
    `patients.register` opened no nav row at all once `/registration` was deleted, so the old
    fixture would have tested the "no screens available" sentence instead. That reason has expired:
    `/registration` is back and `patients.register` opens it. The grant is still correct because
    `/registration` sits in the DESK group, so `patients.register` would populate TWO groups and
    this test needs exactly one. `patients.merge` populates Patients alone and leaves DESK empty,
    which is still the assertion being made.
  */
  renderShell(["patients.merge"]);
  await waitFor(() => { expect(screen.getByText("Merge review")).toBeInTheDocument(); });
  const nav = screen.getByRole("navigation");
  expect(nav).toHaveTextContent("Patients");
  expect(nav).not.toHaveTextContent("Desk");
  expect(nav).not.toHaveTextContent("Stores");
  expect(nav).not.toHaveTextContent("Billing");
});

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-11 — DESK ONE OWNS THE VIEWPORT, AND "COVERED" IS NOT "GONE"
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Found by driving the real screen and reading the DOM, not by a failing test. `.d1` is
 * `position: fixed; inset: 0; z-index: 40` over an opaque ground, and the shell was still rendering
 * its header, its sixteen nav links, the bell, language, theme and log out UNDERNEATH it. Measured:
 * `elementFromPoint()` at the "Counter" link's centre returned the desk's cash-float pill, and Tab
 * from the desk walked into eight links whose focus ring is painted under an opaque layer.
 *
 * Every assertion here is a ROLE and not a class, because the defect was never visual — the pixels
 * were always right. It was a landmark and a tab stop that a sighted mouse user could not reach and
 * a keyboard or screen-reader user could not escape.
 */
it("FD-11: the shell renders no chrome under Desk One — not hidden, not present", async () => {
  renderShell(["opd.visits.open", "patients.register", "billing.invoice.issue"]);
  /*
    `router` is a MODULE SINGLETON and `RouterProvider`'s `history` only takes on the first mount in
    a file, so a test that merely asks to start at `/counter` silently renders whatever the previous
    test left behind — which is how this assertion passed alone and failed in the suite. Navigate.
  */
  await act(async () => { await router.navigate({ to: "/counter" }); });
  await waitFor(() => expect(screen.getByTestId("desk-one")).toBeInTheDocument());

  expect(screen.queryByRole("banner")).not.toBeInTheDocument();
  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  expect(screen.queryByRole("contentinfo")).not.toBeInTheDocument();
  // The doors FD-9 deleted were still being offered by the covered nav.
  expect(screen.queryByRole("link", { name: "Desk One" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Log out" })).not.toBeInTheDocument();
});

/**
 * The other half of the same ruling: suppressing the chrome must be scoped to routes that ASK for
 * it. A ternary is trivially invertible and every assertion above would still pass if it were —
 * they would pass on every screen in the application.
 */
it("FD-11: an ordinary route still gets the whole shell", async () => {
  renderShell(["opd.visits.open", "patients.register", "billing.invoice.issue"]);
  await act(async () => { await router.navigate({ to: "/merge" }); });

  await waitFor(() => expect(screen.getByRole("banner")).toBeInTheDocument());
  expect(screen.getByRole("navigation")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Log out" })).toBeInTheDocument();
});

/**
 * FD-11 — the desk stamps the script on its own root, exactly as the sign-in screen does.
 *
 * `desk-one.css` fixes `.tag`'s three Latin assumptions under `.d1[data-lang="hi"]`, so the
 * ATTRIBUTE is the fix: without it the override cannot match and every Devanagari label on the desk
 * silently falls back to whatever face the terminal happens to have. Asserted here rather than left
 * to a reviewer noticing a missing attribute — it has no pixels of its own to go wrong visibly.
 */
it("FD-11: Desk One stamps the script on its root so the Devanagari type rules can apply", async () => {
  renderShell(["opd.visits.open", "patients.register", "billing.invoice.issue"]);
  await act(async () => { await router.navigate({ to: "/counter" }); });
  await waitFor(() => expect(screen.getByTestId("desk-one")).toBeInTheDocument());
  expect(screen.getByTestId("desk-one")).toHaveAttribute("data-lang", "en");

  await act(async () => { await i18next.changeLanguage("hi"); });
  await waitFor(() => expect(screen.getByTestId("desk-one")).toHaveAttribute("data-lang", "hi"));
  await act(async () => { await i18next.changeLanguage("en"); });
});

/**
 * SHELL-UX (audit 2026-09-28) — BELOW 1100 px THE PLACES FOLD INTO A "Menu" BUTTON.
 *
 * jsdom applies no media query, so this pins the half the CSS cannot: the button owns the panel
 * (`aria-controls`), says whether it is open (`aria-expanded`), and opening it is what adds the
 * `open` class the narrow-screen rule shows. Following a link closes it — a panel left open over
 * the screen a person just asked for is the next thing they would have to dismiss.
 */
it("SHELL-UX: the Menu button opens the places and a navigation closes them", async () => {
  renderShell(["patients.merge", "billing.invoice.read"]);
  await act(async () => { await router.navigate({ to: "/merge" }); }); // the router is a singleton: a prior test left it on Desk One
  const menu = await screen.findByRole("button", { name: "Menu" });
  const nav = screen.getByRole("navigation");
  expect(menu).toHaveAttribute("aria-controls", nav.id);
  expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(nav).not.toHaveClass("open");

  act(() => { menu.click(); });
  expect(menu).toHaveAttribute("aria-expanded", "true");
  expect(nav).toHaveClass("open");

  act(() => { screen.getByRole("link", { name: "Dues" }).click(); });
  await waitFor(() => { expect(nav).not.toHaveClass("open"); });
  expect(menu).toHaveAttribute("aria-expanded", "false");
});

/**
 * A PHONE'S HEADER IS ONE ROW (owner's phone, 2026-10-05: the header took two rows, then a banner and
 * the patient strip, a quarter of the screen before the work). At ≤700 px the identity row keeps the
 * mark, Menu, search and the bell; who is signed in, the language, the theme and Log out show at the
 * top of the opened Menu. jsdom lays nothing out, so this pins the three things the stylesheet hangs
 * on — the header's `menu-open` class, the search button's name once its sentence is hidden, and the
 * rules themselves — and the browser walk is what looked.
 */
it("phone header: the opened Menu is marked on the header, where the account controls show", async () => {
  renderShell(["patients.merge", "billing.invoice.read"]);
  await act(async () => { await router.navigate({ to: "/merge" }); });
  const menu = await screen.findByRole("button", { name: "Menu" });
  const header = menu.closest("header");
  expect(header).not.toBeNull();
  expect(header).not.toHaveClass("menu-open");
  // One of each, in the identity row — the Menu shows these, it does not copy them.
  expect(screen.getAllByRole("button", { name: "Log out" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "हिन्दी" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Theme" })).toHaveLength(1);

  act(() => { menu.click(); });
  expect(header).toHaveClass("menu-open");
  act(() => { menu.click(); });
  expect(header).not.toHaveClass("menu-open");
});

it("phone header: the search button keeps its name when only its icon is drawn", async () => {
  renderShell(["patients.merge"]);
  await act(async () => { await router.navigate({ to: "/merge" }); });
  const find = await screen.findByRole("button", { name: "Search — the cursor starts here" });
  expect(find).toHaveAttribute("aria-label", "Search — the cursor starts here");
  expect(find.querySelector("svg.ico")).not.toBeNull();
});

it("phone header: the stylesheet folds the account controls into the Menu at 700 px, and only there", () => {
  const css = readFileSync(join(__dirname, "styles", "shell.css"), "utf8");
  const at = css.indexOf("@media (max-width: 700px)");
  expect(at).toBeGreaterThan(-1);
  const phone = css.slice(at);
  expect(phone).toMatch(/\.shell \.top \.util[^{]*\{[^}]*display: none/);
  expect(phone).toMatch(/\.shell\.menu-open \.top \.util[^{]*\{[^}]*display: inline-flex/);
  expect(phone).toMatch(/\.shell\.menu-open \.top \.util[^{]*\{[^}]*min-height: 44px/);
  // Nothing above the phone block hides them: a desktop keeps its row.
  expect(css.slice(0, at)).not.toMatch(/\.util[^{]*\{[^}]*display: none/);
});

/**
 * SHELL-UX (audit 2026-09-28) — THE FOOTER TEACHES ONLY KEYS THAT GO SOMEWHERE THIS PERSON MAY GO.
 *
 * A cashier's /billing/session read "F4 New patient · F7 Appointments · Esc Release the patient":
 * F4 opens the registration desk and F7 the appointment book, neither of which a cashier holds, and
 * no shell listener binds Esc to a release at all.
 */
it("SHELL-UX: the key legend drops F4/F7 for a person who cannot open them, and never advertises Esc", async () => {
  renderShell(["billing.invoice.read"]);
  await act(async () => { await router.navigate({ to: "/merge" }); }); // the router is a singleton: a prior test left it on Desk One
  await screen.findByRole("link", { name: "Dues" });
  const legend = screen.getByRole("contentinfo");
  expect(legend).toHaveTextContent("/ — Search");
  expect(legend).not.toHaveTextContent("F4");
  expect(legend).not.toHaveTextContent("F7");
  expect(legend).not.toHaveTextContent("Esc");
});

/**
 * IPD walk 2026-10-14 — the OPD desk's legend ("/ Search · F4 · F7 · Ctrl+⏎") sat under every IPD and diet screen.
 * It belongs to the desk: the shell gives it the path, and an inpatient or diet screen draws none.
 */
it("IPD walk: no OPD key legend under an inpatient screen, and it comes back on the desk", async () => {
  renderShell(["patients.register", "opd.appointments.read", "ipd.beds.view"]);
  await act(async () => { await router.navigate({ to: "/ipd/beds" }); });
  await screen.findByTestId("ipd-beds");
  // The beds board has its own <footer> (its live line); the desk's legend is the one that must be gone.
  expect(screen.queryByTestId("shortcut-legend")).not.toBeInTheDocument();
  expect(screen.queryByText("F4 New patient")).not.toBeInTheDocument();
  await act(async () => { await router.navigate({ to: "/merge" }); });
  expect(await screen.findByTestId("shortcut-legend")).toHaveTextContent("F4 New patient");
});

it("SHELL-UX: the registration clerk who holds the book still sees F4 and F7", async () => {
  renderShell(["patients.register", "opd.appointments.read"]);
  await act(async () => { await router.navigate({ to: "/merge" }); }); // the router is a singleton: a prior test left it on Desk One
  await screen.findByRole("link", { name: "Appointments" });
  const legend = screen.getByRole("contentinfo");
  expect(legend).toHaveTextContent("F4 New patient");
  expect(legend).toHaveTextContent("F7 Appointments");
});

/**
 * 2026-10-01 — THE BAR FOLDS FOR A PERSON HOLDING MANY PLACES, AND NOT FOR A FRONT DESK.
 *
 * An owner-shaped grant drew fifty links over seven lines above every screen. Past `NAV_FOLD_AT` each
 * group is one button that opens its places; a clerk's seven stay a flat row, one click from each.
 */
it("the bar folds into group buttons past ten places, and a front desk's row stays flat", async () => {
  renderShell([
    "opd.visits.open", "patients.register", "opd.appointments.manage", "opd.appointments.read", "patients.update",
    "opd.masters.manage", "opd.vitals.record", "opd.consult", "billing.invoice.issue", "billing.invoice.read", "billing.session.own",
    "patients.merge",
  ]);
  await act(async () => { await router.navigate({ to: "/merge" }); });
  const opd = await screen.findByRole("button", { name: "OPD" });
  expect(opd).toHaveAttribute("aria-expanded", "false");
  act(() => { opd.click(); });
  expect(opd).toHaveAttribute("aria-expanded", "true");
  expect(document.getElementById(opd.getAttribute("aria-controls") ?? "")).toContainElement(screen.getByRole("link", { name: "Vitals" }));
  // One group open at a time: opening Billing closes OPD.
  const billing = screen.getByRole("button", { name: "Billing" });
  act(() => { billing.click(); });
  expect(opd).toHaveAttribute("aria-expanded", "false");
  // A group of one is a place, not a list — Merge review stays a link with no button over it.
  expect(screen.queryByRole("button", { name: /Patients/ })).not.toBeInTheDocument();
  // A navigation closes whatever was open.
  await act(async () => { await router.navigate({ to: "/approvals" }); });
  await waitFor(() => { expect(billing).toHaveAttribute("aria-expanded", "false"); });
});

it("a front desk's seven places are a flat row with no group buttons", async () => {
  renderShell(["opd.visits.open", "patients.register", "opd.appointments.manage", "opd.appointments.read", "patients.update", "membership.instrument.read"]);
  await act(async () => { await router.navigate({ to: "/merge" }); });
  await waitFor(() => expect(screen.getByRole("link", { name: "Desk One" })).toBeInTheDocument());
  // HR-4 (#1182): "My HR" sits in the header beside Log out for every login; it is not one of the desk's places.
  expect(screen.getAllByRole("link").map((a) => a.getAttribute("href")).filter((h) => h !== "/" && h !== "/me/hr")).toHaveLength(7);
  expect(screen.queryByRole("button", { name: "OPD" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Desk" })).not.toBeInTheDocument();
});

/**
 * 2026-10-01 — OPD IS OPD. Imaging, the laboratory, the theatre and the pharmacy each have their own
 * group; under one word an owner-shaped grant read thirty-two places in a single panel.
 */
it("imaging, lab, theatre and pharmacy places sit in their own groups, not under OPD", async () => {
  renderShell([
    "opd.visits.open", "opd.vitals.record", "radiology.schedule", "radiology.worklist.read", "lab.desk.operate",
    "lab.collection.operate", "ot.cases.read", "ot.cases.book", "pharmacy.dispense.read", "materials.po.raise",
  ]);
  await act(async () => { await router.navigate({ to: "/merge" }); });
  await waitFor(() => expect(screen.getByRole("link", { name: "Lab desk" })).toBeInTheDocument());
  const groupOf = (name: string): string | undefined => screen.getByRole("link", { name }).parentElement?.id;
  expect(groupOf("Vitals")).toBe("shell-nav-opd");
  expect(groupOf("Imaging reception")).toBe("shell-nav-imaging");
  expect(groupOf("Lab desk")).toBe("shell-nav-lab");
  expect(groupOf("Theatre list")).toBe("shell-nav-theatre");
  expect(groupOf("Pharmacy desk")).toBe("shell-nav-pharmacy");
  // The office sits beside the desk it serves; the one-place "Stores" group is gone.
  expect(groupOf("Pharmacy office")).toBe("shell-nav-pharmacy");
  const order = ["OPD", "Imaging", "Lab", "Theatre", "Pharmacy"].map((n) => (screen.getByRole("navigation").textContent ?? "").indexOf(n));
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

/**
 * HOSPITAL NUMBERS (owner 2026-10-13, #777) — one row for the three tabs, shown to a holder of ANY
 * of the three grants (`anyOf`), and to nobody else. The old Lab numbers row is gone with its screen.
 */
it("#777: Hospital numbers is one row for a holder of any numbers grant, and absent without one", async () => {
  for (const grant of ["lab.metrics.read", "radiology.metrics.read", "pharmacy.metrics.read"]) {
    renderShell([grant]);
    await waitFor(() => expect(screen.getByRole("link", { name: "Hospital numbers" })).toHaveAttribute("href", "/reports/numbers"));
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).not.toContain("/lab/metrics");
    cleanup();
  }
  renderShell(["pharmacy.register.read"]);
  await waitFor(() => expect(screen.getByRole("link", { name: "Pharmacy office" })).toBeInTheDocument());
  expect(screen.queryByRole("link", { name: "Hospital numbers" })).not.toBeInTheDocument();
});

/*
 * WALK 2026-10-14 — the shell's clock read "WED 14 OCT · 22:15 IST" on every Hindi screen. Its date
 * follows the language like every other label in the header.
 */
it("the shell clock's date follows the language", async () => {
  renderShell(["opd.visits.open"]);
  const clock = (): HTMLElement => document.querySelector<HTMLElement>("header.shell .clock")!;
  await waitFor(() => expect(clock()).not.toBeNull());
  expect(clock()).toHaveTextContent(/(MON|TUE|WED|THU|FRI|SAT|SUN) \d/);
  await act(async () => { await i18next.changeLanguage("hi"); });
  try {
    await waitFor(() => expect(clock()).not.toHaveTextContent(/(MON|TUE|WED|THU|FRI|SAT|SUN) \d/));
    expect(clock().textContent).toMatch(/[ऀ-ॿ]/);
  } finally {
    await act(async () => { await i18next.changeLanguage("en"); });
  }
});

/**
 * Decision 0085 invariant 1, dark by default — the workflow definitions board is an IPD go-live screen. With `ipd` off
 * (production) its link is not drawn even for a holder of `workflow.definitions.read`; with `ipd` on it is.
 */
it("decision 0085: the Workflows link is absent while ipd is off, and drawn once it is on", async () => {
  const dark = ["tasks", "ipd", "bmw", "linen", "housekeeping", "maintenance", "passes", "transport", "diet", "emergency"];
  renderShell(["auth.users.manage", "workflow.definitions.read"], { dark, on: [] });
  await waitFor(() => expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toContain("/admin/users"));
  expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).not.toContain("/admin/workflows");
  cleanup();
  renderShell(["auth.users.manage", "workflow.definitions.read"], { dark, on: ["ipd"] });
  await waitFor(() => expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toContain("/admin/workflows"));
});
