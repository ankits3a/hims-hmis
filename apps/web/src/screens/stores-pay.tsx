import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresHelp } from "../components/stores/stores-guide";
import { useAuth } from "../lib/auth";
import { draftRun, payingDesk } from "../lib/paying-api";
import { storesErrorCode } from "../lib/stores-api";
import { SubmitButton } from "../components/submit-button";
import { AuditFlags, MsmeObjections, MsmeReport, TallyLedgers, TaxTab } from "./stores-paying-tax";
import { Exports, PayingBySteps, Settings } from "./stores-paying";
import { AuthoriseSheet, Notice, amount, ddmmyyyy, istDay, primary, useAct } from "./stores-pay-parts";
import { BillDrawer, DocDrawer, NewBillDrawer, PaymentDrawer, RunDrawer, poWord, subParts } from "./stores-pay-drawer";
import { DUE_SOON_DAYS, PAY_CHIPS, PAY_WARN, chipCounts, fromTab, inChip, matches, payRows, shown } from "./stores-pay-model";
import { useSlashFocus } from "./stores-today";
import type { TFunction } from "i18next";
import type { PayChip, PayRow, PayShow, PayView } from "./stores-pay-model";
import type { WirePayToBook, WirePayingDesk } from "@hmis/contracts";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-work.css";
import "./stores-pay.css";

/**
 * #1154 (R10, the board's Paying artboard) — `/stores/pay`, THE PAYING DESK: one book for pharmacy and Stores (decision
 * 0099 Q4), under Billing. "Paying desk" and its line, "Exports for Tally", "+ Book a bill"; search first (supplier, bill
 * no., PO); chips with live counts (To book · On hold · Due in 5 days · Ready to pay · Payment runs · Paid this month);
 * "Show" Stores and pharmacy / Stores only / Pharmacy only; one row per bill (supplier and bill · PO · Stores or pharmacy,
 * the amount, the due day with its MSME word, the state). A row opens its drawer (`stores-pay-drawer.tsx`) with the facts
 * and the act its step needs. Payment runs and their authorisation are records in the same list; Exports, the MSME clock,
 * tax tables and settings, the auditor's flags and the desk by step (spec #1116's six tabs) are views under More, not tabs.
 *
 * Old links land here: `?bill=` opens that bill (the hold notice, Today's held row), `?run=` the owner's sheet for one
 * run (the "Run to authorise" notice, spec #1116 D10), `?tab=` the chip or view it was (`?tab=due` from the MSME notice),
 * `?flags=1` the auditor's flags. Every act is S6a–S6c's intent, unchanged; only the surface moved.
 */
type Open =
  | { kind: "bill"; id: string } | { kind: "doc"; doc: WirePayToBook } | { kind: "run"; id: string } | { kind: "payment"; id: string } | { kind: "new" } | null;

export const StoresPayDesk = withStoresDock(function StoresPayDesk(): React.ReactElement {
  const search = useSearch({ strict: false }) as { run?: string; bill?: string; tab?: string; flags?: string | number };
  // S6c (#1116): the auditor's flags, from their notice.
  if (search.flags !== undefined) return <AuditFlags />;
  if (search.run !== undefined) return <OwnerSheet id={search.run} />;
  return <Desk bill={search.bill} tab={search.tab} />;
});

/** The owner's phone sheet for one run (its notice), on the desk's paper, with the way back to the desk. */
function OwnerSheet({ id }: { id: string }): React.ReactElement {
  const { t, i18n } = useTranslation();
  return (
    <div className="pp sw sp" data-lang={i18n.language.startsWith("hi") ? "hi" : "en"} data-testid="stores-pay">
      <main className="sw-main sp-sheet">
        <Link to="/stores/pay" className="sp-back">{`← ${t("stores.pay.back")}`}</Link>
        <AuthoriseSheet id={id} />
      </main>
    </div>
  );
}

function stateOf(t: TFunction, r: PayRow): { word: string; tone: "" | "gd" | "on" | "rd" } {
  if (r.kind === "doc") return { word: t("stores.pay.state.toBook"), tone: "" };
  if (r.kind === "bill") return { word: t(`stores.pay.state.${r.state}`), tone: r.state === "onHold" ? "gd" : r.state === "ready" ? "on" : "" };
  if (r.kind === "run") return { word: t(`stores.pay.state.${r.run.status}`), tone: r.run.status === "pending_authorisation" ? "gd" : r.run.status === "authorised" ? "on" : "" };
  return { word: t("stores.pay.state.paid"), tone: "on" };
}

function dueOf(t: TFunction, r: PayRow): { word: string; gold: boolean } {
  if (r.kind === "doc") return { word: t("stores.pay.receivedOn", { date: ddmmyyyy(istDay(r.doc.at)) }), gold: false };
  if (r.kind === "run") return { word: t("stores.paying.bills", { count: r.run.bills }), gold: false };
  if (r.kind === "payment") return { word: ddmmyyyy(r.payment.paidOn), gold: false };
  const b = r.bill;
  const day = b.daysLeft < 0 ? t("stores.pay.late", { count: -b.daysLeft }) : b.daysLeft === 0 ? t("stores.pay.today") : b.daysLeft <= DUE_SOON_DAYS ? t("stores.pay.inDays", { count: b.daysLeft }) : ddmmyyyy(b.dueDate);
  return { word: b.msme ? `${day} · ${t("stores.paying.msme")}` : day, gold: b.daysLeft <= DUE_SOON_DAYS };
}

function rowText(t: TFunction, r: PayRow): { who: string; sub: string; amount: string } {
  const src = (s: string | undefined): string | null => (s === undefined ? null : t(`stores.pay.source.${s}`));
  if (r.kind === "doc") return { who: r.doc.vendorName, sub: subParts(t, [r.doc.invoiceNo ?? r.doc.no, poWord(t, r.doc.poNo), src(r.doc.source)]), amount: "—" };
  if (r.kind === "bill") return { who: r.bill.vendorName, sub: subParts(t, [r.bill.vendorBillNo, poWord(t, r.bill.poNo), src(r.bill.source)]), amount: amount(r.bill.outstandingPaise) };
  if (r.kind === "run") return { who: t("stores.pay.runTitle", { no: r.run.runNo }), sub: subParts(t, [t("stores.paying.msmeCount", { count: r.run.msme }), t("stores.paying.heldOut", { count: r.run.heldOut })]), amount: amount(r.run.totalPaise) };
  return { who: r.payment.vendorName, sub: subParts(t, [r.payment.paymentNo, t(`stores.paying.modes.${r.payment.mode}`), r.payment.reference]), amount: amount(r.payment.amountPaise) };
}

const VIEWS: readonly Exclude<PayView, "book">[] = ["msme", "settings", "steps"];

function Desk({ bill, tab }: { bill: string | undefined; tab: string | undefined }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const initial = fromTab(tab);
  const [view, setView] = useState<PayView>(initial.view);
  const [chip, setChip] = useState<PayChip | null>(initial.chip);
  const [show, setShow] = useState<PayShow>("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Open>(bill === undefined ? null : { kind: "bill", id: bill });
  const [more, setMore] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef);
  const drawerH = useDrawerHeight();
  const q = useQuery({ queryKey: ["stores-paying", "desk"], queryFn: payingDesk, refetchInterval: 60_000, retry: false });

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") { if (open !== null) setOpen(null); else if (more) setMore(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, more]);

  const desk: WirePayingDesk | undefined = q.data;
  const all = useMemo(() => (desk === undefined ? [] : payRows(desk)), [desk]);
  const found = all.filter((r) => matches(r, query) && shown(r, show));
  const counts = chipCounts(found);
  const rows = found.filter((r) => inChip(r, chip));
  const lang = i18n.language.startsWith("hi") ? "hi" : "en";
  const pick = (c: PayChip): void => { setChip(chip === c ? null : c); setOpen(null); };
  const isOpen = (r: PayRow): boolean => open !== null && (
    (open.kind === "bill" && r.kind === "bill" && r.bill.billId === open.id) || (open.kind === "doc" && r.kind === "doc" && r.doc.id === open.doc.id)
    || (open.kind === "run" && r.kind === "run" && r.run.id === open.id) || (open.kind === "payment" && r.kind === "payment" && r.payment.id === open.id));
  const openRow = (r: PayRow): void => {
    setOpen(r.kind === "bill" ? { kind: "bill", id: r.bill.billId } : r.kind === "doc" ? { kind: "doc", doc: r.doc } : r.kind === "run" ? { kind: "run", id: r.run.id } : { kind: "payment", id: r.payment.id });
  };
  const toView = (v: PayView): void => { setView(v); setMore(false); setOpen(null); };

  return (
    <div className="pp sw sp" data-lang={lang} data-testid="stores-pay" style={drawerH.height === null ? undefined : { ["--sp-dh" as string]: `${String(drawerH.height)}px` }}>
      <div className="sw-body" ref={drawerH.ref}>
        <main className="sw-main">
          <div className="sp-head">
            <div className="sp-title">
              <h1>{t("stores.pay.title")}</h1>
              <span>{t("stores.pay.sub")}</span>
            </div>
            <span className="grow" />
            <button type="button" className={`sw-btn${view === "exports" ? " on" : ""}`} data-testid="pay-exports" onClick={() => toView(view === "exports" ? "book" : "exports")}>{t("stores.pay.exports")}</button>
            <div className="sp-more">
              <button type="button" className="sw-btn" aria-expanded={more} aria-haspopup="menu" data-testid="pay-more" onClick={() => setMore(!more)}>{`${t("stores.pay.more")} ▾`}</button>
              {more && (
                <div className="sp-menu" role="menu">
                  {VIEWS.map((v) => (
                    <button key={v} type="button" role="menuitem" data-testid={`pay-view-${v}`} onClick={() => toView(v)}>{t(`stores.pay.view.${v}`)}</button>
                  ))}
                  {can("stores.audit.read") && <Link to="/stores/pay" search={{ flags: "1" }} role="menuitem" onClick={() => setMore(false)}>{t("stores.pay.view.flags")}</Link>}
                </div>
              )}
            </div>
            {desk?.can.book === true && (
              <button type="button" className="sw-btn pri" data-testid="pay-new" data-tour="pay-book" onClick={() => { setView("book"); setOpen({ kind: "new" }); }}>{`+ ${t("stores.pay.book")}`}</button>
            )}
            <StoresHelp screen="pay" />
          </div>

          {view !== "book" ? (
            <section className="sp-view" data-testid={`pay-view-${view}`} aria-label={t(`stores.pay.view.${view}`)}>
              <div className="sp-view-head">
                <button type="button" className="sp-back" onClick={() => toView("book")}>{`← ${t("stores.pay.back")}`}</button>
                <h2>{t(`stores.pay.view.${view}`)}</h2>
              </div>
              {view === "exports" && <><Exports />{desk?.can.export === true && <TallyLedgers />}</>}
              {view === "msme" && <>{desk !== undefined && <MsmeObjections docs={desk.toBook} />}<MsmeReport /></>}
              {view === "settings" && <><TaxTab />{desk?.can.owner === true && <Settings desk={desk} />}</>}
              {view === "steps" && <PayingBySteps titled={false} />}
            </section>
          ) : (
            <>
              <label className="sw-search" data-testid="pay-search-box">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5c6f66" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
                <input ref={searchRef} className="in" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("stores.pay.search")}
                  aria-label={t("stores.pay.search")} data-testid="pay-search" />
                <span className="kb" aria-hidden="true">/</span>
              </label>

              <div className="sp-filters">
                <div className="sw-chips" role="group" aria-label={t("stores.pay.chipsLabel")}>
                  {PAY_CHIPS.map((c) => (
                    <button key={c} type="button" data-testid={`pay-chip-${c}`} data-tour={`pay-chip-${c}`} aria-pressed={chip === c}
                      className={`sw-chip${PAY_WARN.has(c) && counts[c] > 0 && chip !== c ? " warn" : ""}`} onClick={() => pick(c)}>
                      {t(`stores.pay.chip.${c}`)}<b>{desk === undefined ? "" : counts[c]}</b>
                    </button>
                  ))}
                </div>
                <span className="grow" />
                <label className="sp-show">
                  <span>{t("stores.pay.show")}</span>
                  <select className="in" value={show} onChange={(e) => setShow(e.target.value as PayShow)} data-testid="pay-show">
                    {(["all", "stores", "pharmacy"] as const).map((s) => <option key={s} value={s}>{t(`stores.pay.showOpt.${s}`)}</option>)}
                  </select>
                </label>
              </div>

              {chip === "runs" && desk?.can.prepare === true && <MakeRun />}

              <section className="sw-list sp-list" aria-label={t("stores.pay.title")} data-tour="pay-list">
                <div className="sp-grid sp-colhead" aria-hidden="true">
                  <span>{t("stores.pay.col.bill")}</span><span>{t("stores.pay.col.amount")}</span><span>{t("stores.pay.col.due")}</span><span>{t("stores.pay.col.state")}</span>
                </div>
                <div data-testid="pay-rows">
                  {q.isError ? (
                    <div className="sw-empty" role="alert">{t(storesErrorCode(q.error) === "not_permitted" ? "stores.pay.notYours" : "stores.err.loadFailed")}</div>
                  ) : desk === undefined ? (
                    <div className="sw-empty">{t("stores.pay.loading")}</div>
                  ) : rows.length === 0 ? (
                    all.filter((r) => inChip(r, null)).length === 0 && chip === null && query === "" ? (
                      <StoresEmpty testId="pay-empty" text={t("stores.pay.empty")} hint={t("stores.pay.emptyHint")} />
                    ) : (
                      <StoresEmpty testId="pay-empty" text={query !== "" ? t("stores.pay.noMatch") : t(`stores.pay.none.${chip ?? "book"}`)}
                        action={(chip !== null || query !== "" || show !== "all") ? <button type="button" className="gd-empty-act" onClick={() => { setQuery(""); setChip(null); setShow("all"); }}>{t("stores.pay.showAll")}</button> : undefined} />
                    )
                  ) : rows.map((r) => {
                    const s = stateOf(t, r);
                    const d = dueOf(t, r);
                    const x = rowText(t, r);
                    return (
                      <button key={r.key} type="button" className="sp-grid sp-row" data-testid={`pay-row-${r.key}`} aria-current={isOpen(r)} onClick={() => openRow(r)}>
                        <span className="who"><span className="w">{x.who}</span><span className="i">{x.sub}</span></span>
                        <span className="amt">{x.amount}</span>
                        <span className={`due${d.gold ? " gd" : ""}`}>{d.word}</span>
                        <span><span className={`sw-pill ${s.tone}`}>{s.word}</span></span>
                      </button>
                    );
                  })}
                </div>
                {desk !== undefined && rows.length > 0 && <div className="sw-foot" data-testid="pay-foot">{t("stores.pay.shown", { n: rows.length, total: all.filter((r) => inChip(r, chip)).length })}</div>}
              </section>
            </>
          )}
        </main>
        {desk !== undefined && open !== null && <Drawer open={open} desk={desk} setOpen={setOpen} setChip={setChip} />}
      </div>
    </div>
  );
}

function Drawer({ open, desk, setOpen, setChip }: { open: NonNullable<Open>; desk: WirePayingDesk; setOpen: (o: Open) => void; setChip: (c: PayChip | null) => void }): React.ReactElement | null {
  const close = (): void => setOpen(null);
  if (open.kind === "bill") return <BillDrawer key={open.id} billId={open.id} desk={desk} onClose={close} onRun={(id) => { setChip("runs"); setOpen({ kind: "run", id }); }} />;
  if (open.kind === "doc") return <DocDrawer key={open.doc.id} doc={open.doc} can={desk.can.book} onClose={close} onBill={(id) => setOpen({ kind: "bill", id })} />;
  if (open.kind === "new") return <NewBillDrawer docs={desk.toBook} onClose={close} onPick={(doc) => setOpen({ kind: "doc", doc })} />;
  if (open.kind === "run") {
    const run = desk.runs.find((r) => r.id === open.id);
    return run === undefined ? null : <RunDrawer key={run.id} run={run} desk={desk} onClose={close} />;
  }
  const p = desk.payments.find((x) => x.id === open.id);
  return p === undefined ? null : <PaymentDrawer payment={p} onClose={close} />;
}

/**
 * The drawer is one viewport tall beside the list (its act always in sight above the Stores dock, as the board draws it):
 * what is left of the viewport below the shell and above the dock, measured (the offset chain, as `StoresScreen` measures).
 */
function useDrawerHeight(): { ref: React.RefObject<HTMLDivElement | null>; height: number | null } {
  const ref = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const measure = (): void => {
      let y = 0;
      for (let n: HTMLElement | null = ref.current; n !== null; n = n.offsetParent as HTMLElement | null) y += n.offsetTop;
      const dock = (document.querySelector('[data-testid="stores-dock"]') as HTMLElement | null)?.offsetHeight ?? 0;
      const h = window.innerHeight - y - dock;
      setHeight(h > 240 ? Math.round(h) : null);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  return { ref, height };
}

/** "Make a run from what is due": the agent's plan as a draft (S6a's Draft run; the holds are checked again first). */
function MakeRun(): React.ReactElement {
  const { t } = useTranslation();
  const act = useAct();
  return (
    <div className="sp-bar" data-testid="pay-make-run">
      <span>{t("stores.pay.makeRunHint")}</span>
      <span className="grow" />
      <Notice n={act.note} />
      <SubmitButton plain type="button" style={primary} disabled={act.busy} onClick={async () => { await act.run(() => draftRun(), t("stores.paying.drafted")); }}>{t("stores.pay.makeRun")}</SubmitButton>
    </div>
  );
}
