import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  approveSupplierCategory, budgetsForMonth, bulkApprovePrs, buyContext, buyingDesk, delegate, delegationCandidates, grnsForQc, groupLines, myDelegations,
  myPrs, overBudget, postQcGrn, previewLine, prsToApprove, raisePr, setBudget, setSupplierFields, signQc, suppliers,
} from "../lib/buying-api";
import { listCategories, searchItems, storesErrorCode } from "../lib/stores-api";
import { PaperScreen } from "../components/paper-screen";
import { StoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresGuideFrame, StoresHelp } from "../components/stores/stores-guide";
import { SubmitButton } from "../components/submit-button";
import { AgentGroups, BuyingDeskTabs, AwardSheet, ExceptionSheet, PoSheet } from "./stores-buying";
import { CHIPS, WARN_CHIPS, buildPurchases, chipCounts, findPurchase, inChip, matches } from "./stores-buy-model";
import { Drawer, PurchaseDrawer, Steps, nextWord, pillTone, subOf, titleOf } from "./stores-buy-drawer";
import "./stores.css";
import "./stores-buy.css";
import type { Chip, Purchase } from "./stores-buy-model";
import type { BuyContext, LinePreview, PrLineBody } from "../lib/buying-api";
import type { StoresBand, WireBuyingDesk, WireStoresGrnForQc, WireStoresSupplier, WireSupplierKyc } from "@hmis/contracts";

/**
 * #1154 (R4, spec item 7; the board's Buying artboard) — `/stores/buy`, BUYING AS ONE SCREEN. It replaces the two the
 * audit found side by side: "Buying" (Ask to buy · To approve · My requests · Hand over · Budgets · Suppliers · QC, S5a)
 * and "Buying desk" (`/stores/buying`: Buy now · Grouping · RFQs · Comparisons · Awards · POs, S5b/S5c).
 *
 * One line per purchase through seven steps (Asked → Approved → Quotes → Supplier chosen → Ordered → Received → Billed),
 * search first (`/`), chips with live counts, "+ Ask to buy" the one primary. A purchase opens in a side drawer with what
 * its next step needs and that step's act (`stores-buy-drawer.tsx`); the derivation is `stores-buy-model.ts`. Ticking
 * asks on the list approves several in one tap (the materials head, the owner) or starts buying them together (the
 * buyer). Budgets, Suppliers, Quality check, Hand over and the old desk's six tabs ("Buying desk by step", which spec
 * #1115's locked D19 pins) are views under More. Old links land here: `?pr=` opens that ask, `?award=` / `?po=` /
 * `?exception=` the purchase holding it (or its sheet, for a reader who sees no purchases), `?tab=` the view or chip it
 * was. Every act is the S5 intent it was; the screen only moved.
 */
type View = "budgets" | "suppliers" | "qc" | "handover" | "desk";
const VIEWS: readonly View[] = ["budgets", "suppliers", "qc", "handover", "desk"];
type Opened = { kind: "purchase"; key: string; po?: string | undefined } | { kind: "sheet"; sheet: "award" | "po" | "exception"; id: string } | { kind: "ask" } | { kind: "agent" };
export type BuySearch = { pr?: string; tab?: string; month?: string; award?: string; po?: string; exception?: string; view?: string; chip?: string; item?: string };

/** Old tabs of `/stores/buy`: the view or chip each one is now. */
const TAB_TO: Record<string, { view?: View; chip?: Chip; ask?: true }> = {
  ask: { ask: true }, approve: { chip: "needsMe" }, mine: { chip: "all" }, handover: { view: "handover" }, budgets: { view: "budgets" },
  suppliers: { view: "suppliers" }, qc: { view: "qc" },
};

// The house buttons and pills (paper and pine): these pieces open inside the one Buying screen's drawer and views.
const btn: React.CSSProperties = {
  minHeight: 44, padding: "0 14px", borderRadius: 6, border: "1px solid var(--line, #dfe7e1)", background: "var(--card, #fff)", color: "var(--ink, #132420)",
  fontWeight: 500, flexShrink: 0,
};
const primary: React.CSSProperties = { ...btn, background: "var(--green, #0e6b4e)", borderColor: "var(--green, #0e6b4e)", color: "#fff", fontWeight: 600 };
const word: React.CSSProperties = {
  flexShrink: 0, fontWeight: 600, padding: "2px 10px", borderRadius: 999, border: "1px solid var(--line, #dfe7e1)", background: "var(--wash, #eef3ef)",
  color: "var(--dim, #5c6f66)", fontSize: 12, whiteSpace: "nowrap",
};
const stack: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 };
const input: React.CSSProperties = { width: "100%", minHeight: 44 };
const card: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6, border: "1px solid var(--line, #dfe7e1)", borderRadius: 8, padding: "10px 12px" };
const line: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, minHeight: 32, overflow: "hidden" };
const cell: React.CSSProperties = { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const th: React.CSSProperties = { textAlign: "left", padding: "6px 8px", borderBottom: "1px solid var(--line, #dfe7e1)", whiteSpace: "nowrap", fontSize: 12, color: "var(--dim, #5c6f66)" };
const td: React.CSSProperties = { padding: "6px 8px", borderBottom: "1px solid var(--line2, #ecf1ed)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 260 };

const money = (paise: number): string => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const thisMonth = (): string => {
  const d = new Date();
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const dayOf = (iso: string, lang: string): string =>
  new Date(iso).toLocaleDateString(lang === "hi" ? "hi-IN" : "en-GB", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

function GreyRows({ n = 3 }: { n?: number }): React.ReactElement {
  return <div aria-busy="true">{Array.from({ length: n }, (_, i) => <div key={i} aria-hidden="true" style={{ height: 44, background: "var(--line2, #eee)", borderRadius: 4, marginBottom: 6 }} />)}</div>;
}

function Notice({ n }: { n: { text: string; ok: boolean } | null }): React.ReactElement | null {
  if (n === null) return null;
  return (
    <p role="status" data-tone={n.ok ? "ok" : "refused"} style={{
      margin: 0, fontWeight: 600, fontSize: 14, padding: "8px 12px", borderRadius: 6,
      background: n.ok ? "var(--green-soft, #e9f3ee)" : "var(--red-soft, #fbefed)", color: n.ok ? "var(--green, #0e6b4e)" : "var(--red, #b23a30)",
    }}>{n.text}</p>
  );
}

/** A refusal's few words: the server's code, "No connection" when the network failed, else "Could not save". */
function useRefusal(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    if (!(e instanceof ApiError)) return t("stores.ticket.offline");
    const code = storesErrorCode(e);
    if (code === "not_permitted") return t("stores.buy.nothingToAsk");
    return code === null ? t("stores.err.failed") : t(`stores.err.${code}`, { defaultValue: t("stores.err.failed") });
  };
}

export function BandWord({ band }: { band: StoresBand }): React.ReactElement {
  const { t } = useTranslation();
  return <span data-band={band} style={word}>{t(`stores.buy.band.${band}`)}</span>;
}

/* ═══════════════════════════════ the screen ═══════════════════════════════ */

const SEARCH_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
);

export function StoresBuy(): React.ReactElement {
  const search = useSearch({ strict: false }) as BuySearch;
  // A notice opened while this screen is already up is a new link: start from it (the drawer it names, its view or chip).
  const link = [search.pr, search.award, search.po, search.exception, search.tab, search.view, search.chip, search.month, search.item].join("|");
  return <BuyScreen key={link} search={search} />;
}

function BuyScreen({ search }: { search: BuySearch }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ctx = useQuery({ queryKey: ["stores", "buy", "context"], queryFn: buyContext, retry: false });
  const c = ctx.data;
  const canAsk = c !== undefined && (c.departments.some((d) => d.canAsk) || c.can.buying);
  const canApprove = c !== undefined && (c.departments.some((d) => d.canApprove) || c.can.masters);
  const toApprove = useQuery({ queryKey: ["stores", "buy", "to-approve"], queryFn: prsToApprove, enabled: canApprove, retry: false });
  const mine = useQuery({ queryKey: ["stores", "buy", "mine"], queryFn: myPrs, enabled: canAsk, retry: false });
  const desk = useQuery({ queryKey: ["stores-buying", "desk"], queryFn: buyingDesk, retry: false });
  const d: WireBuyingDesk | null = desk.data ?? null;
  const now = new Date();
  const list = useMemo(
    () => buildPurchases({ toApprove: toApprove.data?.requests ?? [], mine: mine.data?.requests ?? [], desk: d, now: new Date() }),
    [toApprove.data, mine.data, d],
  );
  const loaded = c !== undefined && !desk.isPending && !toApprove.isLoading && !mine.isLoading;
  const tabTo = search.tab === undefined ? undefined : TAB_TO[search.tab];
  const views = VIEWS.filter((v) => (v === "budgets" ? c?.can.budget === true : v === "suppliers" ? c?.can.buying === true : v === "qc" ? c?.can.qc === true
    : v === "handover" ? (c?.departments.some((x) => x.ownHod) ?? false) : d?.can.buy === true));
  const listRole = canAsk || canApprove || d?.can.buy === true || list.length > 0;

  const [view, setView] = useState<View | null>(() => (VIEWS.includes(search.view as View) ? search.view as View : tabTo?.view ?? null));
  const [chip, setChip] = useState<Chip | null>(() => (CHIPS.includes(search.chip as Chip) ? search.chip as Chip : tabTo?.chip ?? null));
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Opened | null>(() => (
    search.award !== undefined ? { kind: "sheet", sheet: "award", id: search.award }
      : search.po !== undefined ? { kind: "sheet", sheet: "po", id: search.po }
      : search.exception !== undefined ? { kind: "sheet", sheet: "exception", id: search.exception }
      // #1154 R2: Stock's "Ask to buy" arrives with `?item=` — the Ask to buy drawer, the item filled.
      : tabTo?.ask === true || search.item !== undefined ? { kind: "ask" } : null));
  const [ticked, setTicked] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const [rail, setRail] = useState<{ text: string; ok: boolean } | null>(null);
  const refusal = useRefusal();
  const searchBox = useRef<HTMLInputElement>(null);
  const linked = useRef(false);

  // An old link names an ask, a choice or an order: once the reads are in, open the purchase that holds it.
  useEffect(() => {
    if (!loaded || linked.current) return;
    linked.current = true;
    const p = findPurchase(list, { pr: search.pr, award: search.award, po: search.po });
    if (p !== undefined) setOpen({ kind: "purchase", key: p.key, po: search.po });
  }, [loaded, list, search.pr, search.award, search.po]);

  // `/` puts the cursor in the search box (unless the person is typing somewhere); Escape clears it.
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null;
      const typing = el !== null && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (e.key === "/" && !typing && open === null) { e.preventDefault(); searchBox.current?.focus(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);

  const found = list.filter((p) => matches(p, q));
  const counts = chipCounts(found, now);
  const shownChip: Chip = chip ?? (counts.needsMe > 0 ? "needsMe" : "all");
  const shown = found.filter((p) => inChip(p, shownChip, now));
  const shownView: View | null = view ?? (loaded && !listRole ? views[0] ?? null : null);
  const tickable = (p: Purchase): boolean => (p.next === "approve" && c?.can.bulk === true) || (p.next === "start" && d?.can.buy === true);
  const ticks = c?.can.bulk === true || d?.can.buy === true;
  const tickedRows = list.filter((p) => ticked.includes(p.key));
  const drafts = (d?.proposals ?? []).filter((x) => x.kind === "grouping" && x.status === "open");
  const openPurchase = open?.kind === "purchase" ? list.find((p) => p.key === open.key) : undefined;
  const close = (): void => setOpen(null);

  const bulk = async (f: () => Promise<string>): Promise<void> => {
    try {
      const text = await f();
      setTicked([]);
      setRail({ text, ok: true });
    } catch (e) {
      setRail({ text: refusal(e), ok: false });
    }
    await Promise.all([qc.invalidateQueries({ queryKey: ["stores", "buy"] }), qc.invalidateQueries({ queryKey: ["stores-buying"] })]);
  };

  return (
    <PaperScreen testId="stores-buy" style={{ padding: "22px clamp(16px, 2.4vw, 24px) 0", gap: 14, overflowX: "hidden", maxWidth: "100%", boxSizing: "border-box" }}>
      <StoresGuideFrame>
      <div className="bu" data-testid="buy-main">
        <div className="bu-head">
          <div className="bu-title">
            <h1>{t("stores.purchase.title")}</h1>
            <span>{t("stores.purchase.sub")}</span>
          </div>
          <div className="bu-grow" />
          {views.length > 0 && (
            <div className="bu-more">
              <button type="button" className="sec" aria-expanded={more} aria-haspopup="menu" data-testid="buy-more" onClick={() => setMore(!more)}>{t("stores.purchase.more")} ▾</button>
              {more && (
                <div className="bu-menu" role="menu">
                  {views.map((v) => (
                    <button key={v} type="button" role="menuitem" onClick={() => { setView(v); setMore(false); setOpen(null); }}>{t(`stores.purchase.view.${v}`)}</button>
                  ))}
                </div>
              )}
            </div>
          )}
          {canAsk && <button type="button" className="pri bu-new" data-testid="buy-new" data-tour="buy-new" onClick={() => setOpen({ kind: "ask" })}>{t("stores.purchase.ask")}</button>}
          <StoresHelp screen="buy" />
        </div>

        {shownView !== null ? (
          <section className="bu-view" data-testid={`buy-view-${shownView}`} aria-label={t(`stores.purchase.view.${shownView}`)}>
            {listRole && <button type="button" className="bu-back" onClick={() => setView(null)}>{`← ${t("stores.purchase.back")}`}</button>}
            <h2 style={{ margin: 0, fontSize: 18 }}>{t(`stores.purchase.view.${shownView}`)}</h2>
            {shownView === "budgets" && <BudgetsTab initialMonth={search.month} />}
            {shownView === "suppliers" && <SuppliersTab masters={c?.can.masters === true} />}
            {shownView === "qc" && <QcTab />}
            {shownView === "handover" && c !== undefined && <HandoverTab ctx={c} />}
            {shownView === "desk" && <BuyingDeskTabs />}
          </section>
        ) : (
          <>
            <label className="bu-search">
              {SEARCH_ICON}
              <input ref={searchBox} type="search" className="in" autoFocus aria-label={t("stores.purchase.search")} placeholder={t("stores.purchase.search")} value={q}
                onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setQ(""); }} />
              <span className="kb">/</span>
            </label>
            <div className="bu-chips" role="group" aria-label={t("stores.purchase.chipsLabel")}>
              {CHIPS.map((k) => (
                <button key={k} type="button" className={`bu-chip${WARN_CHIPS.includes(k) && counts[k] > 0 && shownChip !== k ? " warn" : ""}`} aria-pressed={shownChip === k}
                  data-testid={`chip-${k}`} onClick={() => setChip(k)}>
                  {t(`stores.purchase.chip.${k}`)} <b>{counts[k]}</b>
                </button>
              ))}
            </div>
            <section className="bu-list" aria-label={t("stores.purchase.title")} data-tour="buy-list">
              <div className={`bu-grid bu-colhead${ticks ? " tick" : ""}`} aria-hidden="true">
                {ticks && <span />}<span>{t("stores.purchase.col.purchase")}</span>
                <span title={["asked", "approved", "quotes", "chosen", "ordered", "received", "billed"].map((k) => t(`stores.purchase.step.${k}`)).join(" · ")}>{t("stores.purchase.col.steps")}</span>
                <span>{t("stores.purchase.col.next")}</span>
              </div>
              <div className="bu-rows" data-testid="buy-rows">
                {!loaded && <GreyRows n={4} />}
                {loaded && list.length === 0 && (
                  <StoresEmpty testId="buy-empty" text={canAsk ? t("stores.purchase.empty") : t("stores.purchase.emptyNoAsk")}
                    action={canAsk ? <button type="button" className="gd-empty-act" onClick={() => setOpen({ kind: "ask" })}>{t("stores.purchase.ask")}</button> : undefined} />
                )}
                {loaded && list.length > 0 && shown.length === 0 && (
                  <StoresEmpty testId="buy-empty" text={q.trim() === "" ? t("stores.purchase.noneInChip") : t("stores.purchase.noMatch")}
                    action={<button type="button" className="gd-empty-act" onClick={() => { setQ(""); setChip(null); }}>{t("stores.today.showAll")}</button>} />
                )}
                {loaded && shown.map((p) => {
                  const on = open?.kind === "purchase" && open.key === p.key;
                  const can = tickable(p);
                  const isTicked = ticked.includes(p.key);
                  return (
                    <div key={p.key} className={`bu-grid bu-row${ticks ? " tick" : ""}${on ? " open" : ""}`} data-testid={`buy-row-${p.key}`} onClick={() => setOpen({ kind: "purchase", key: p.key })}>
                      {ticks && (can ? (
                        <button type="button" role="checkbox" className="bu-tick" aria-checked={isTicked} aria-label={t("stores.purchase.tick", { name: titleOf(t, p) })}
                          onClick={(e) => { e.stopPropagation(); setTicked(isTicked ? ticked.filter((x) => x !== p.key) : [...ticked, p.key]); }}>
                          <span className="box">{isTicked ? "✓" : ""}</span>
                        </button>
                      ) : <span />)}
                      <button type="button" className="bu-what" onClick={(e) => { e.stopPropagation(); setOpen({ kind: "purchase", key: p.key }); }}>
                        <span className="nm">{titleOf(t, p)}</span>
                        <span className="sub">{subOf(t, p)}</span>
                      </button>
                      <Steps p={p} />
                      <span className={`bu-pill ${pillTone(p)}`} data-testid={`next-${p.key}`}>{nextWord(t, p)}</span>
                    </div>
                  );
                })}
              </div>
              {loaded && list.length > 0 && <div className="bu-foot">{t("stores.purchase.shown", { shown: shown.length, total: list.length })}</div>}
            </section>

            {tickedRows.length > 0 && (
              <div className="bu-bulk" data-testid="buy-bulk">
                <span>{t("stores.purchase.selected", { count: tickedRows.length })}</span>
                <div className="bu-grow" />
                {tickedRows.every((p) => p.next === "approve") && (
                  <SubmitButton plain type="button" className="pri" data-testid="buy-approve-all" onClick={() => bulk(async () => {
                    const r = await bulkApprovePrs(tickedRows.flatMap((p) => p.prIds));
                    return t("stores.buy.approvedAll", { n: r.requests.length });
                  })}>{t("stores.buy.approveAll")}</SubmitButton>
                )}
                {tickedRows.every((p) => p.next === "start") && (
                  <SubmitButton plain type="button" className="pri" data-testid="buy-together" onClick={() => bulk(async () => {
                    const g = await groupLines(tickedRows.flatMap((p) => (p.row?.lines ?? []).map((l) => ({ prId: l.prId, lineIdx: l.lineIdx }))));
                    setOpen({ kind: "purchase", key: `group:${g.id}` });
                    return t("stores.purchase.started");
                  })}>{t("stores.purchase.together")}</SubmitButton>
                )}
                <button type="button" className="lnk" onClick={() => setTicked([])}>{t("stores.purchase.clear")}</button>
              </div>
            )}

            {d?.can.buy === true && drafts.length > 0 && (
              <div className="bu-agent" data-testid="buy-agent">
                <span className="tg">{t("stores.purchase.agentTag")}</span>
                <span className="q">{t("stores.purchase.agentLine", { count: drafts.length })}</span>
                <button type="button" onClick={() => setOpen({ kind: "agent" })}>{t("stores.purchase.review")}</button>
              </div>
            )}
          </>
        )}
      </div>

      {open?.kind === "purchase" && openPurchase !== undefined && (
        <PurchaseDrawer key={openPurchase.key} p={openPurchase} desk={d} focusPo={open.po} onClose={close} onOpen={(key) => setOpen({ kind: "purchase", key })} />
      )}
      {open?.kind === "sheet" && (
        <Drawer title={t(`stores.purchase.sheet.${open.sheet}`)} onClose={close} testId="buy-sheet">
          {open.sheet === "award" && <AwardSheet id={open.id} heading={false} />}
          {open.sheet === "po" && <PoSheet id={open.id} heading={false} />}
          {open.sheet === "exception" && <ExceptionSheet id={open.id} heading={false} />}
        </Drawer>
      )}
      {open?.kind === "ask" && c !== undefined && (
        <Drawer title={t("stores.buy.askTitle")} sub={t("stores.purchase.askSub")} onClose={close} testId="buy-ask-drawer">
          <AskTab ctx={c} initialItem={search.item} />
        </Drawer>
      )}
      {open?.kind === "agent" && (
        <Drawer title={t("stores.purchase.agentTitle")} onClose={close} testId="buy-agent-drawer">
          <AgentGroups drafts={drafts} />
        </Drawer>
      )}

      {rail !== null && (
        <div className={`bu-rail${rail.ok ? " ok" : ""}`} role={rail.ok ? "status" : "alert"} data-testid="buy-rail">
          <span>{rail.text}</span>
          <button type="button" aria-label={t("stores.purchase.close")} onClick={() => setRail(null)}>×</button>
        </div>
      )}

      </StoresGuideFrame>
      <StoresDock />
    </PaperScreen>
  );
}

/* ─────────────── Ask to buy (the "+ Ask to buy" drawer; a phone at 390 px) ─────────────── */

type Draft = { preview: LinePreview; qty: string; estimate: string; why: string; replacesTag: string; usePerDay: string };

export function AskTab({ ctx, initialItem }: { ctx: BuyContext; initialItem?: string }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refusal = useRefusal();
  const askable = ctx.departments.filter((d) => d.canAsk);
  const central = askable.length === 0 && ctx.can.buying;
  const [deptId, setDeptId] = useState<string>(askable[0]?.id ?? "");
  const [q, setQ] = useState("");
  const [lines, setLines] = useState<Draft[]>([]);
  const [priority, setPriority] = useState<"routine" | "urgent" | "emergency">("routine");
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const found = useQuery({ queryKey: ["stores", "search", q.trim()], queryFn: () => searchItems(q), enabled: q.trim().length >= 2, retry: false });
  const dept = askable.find((d) => d.id === deptId);
  const pick = (itemId: string): void => {
    setQ("");
    previewLine(itemId, central ? null : deptId).then((p) => {
      if (p.stockItem && !central) { setNotice({ text: t("stores.buy.stockItem"), ok: false }); return; }
      if (lines.some((l) => l.preview.itemId === p.itemId)) return;
      setNotice(null);
      setLines([...lines, { preview: p, qty: "1", estimate: "", why: "", replacesTag: "", usePerDay: "" }]);
    }).catch((e: unknown) => setNotice({ text: refusal(e), ok: false }));
  };
  // #1154 R2: an item named by the link (Stock's "Ask to buy") is put on the request once, as if picked from the list.
  const filled = useRef<string | null>(null);
  useEffect(() => {
    if (initialItem === undefined || filled.current === initialItem) return;
    filled.current = initialItem;
    pick(initialItem);
  });
  const set = (i: number, patch: Partial<Draft>): void => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const ready = lines.length > 0 && lines.every((l) => Number(l.qty) > 0 && Number.isInteger(Number(l.qty))
    && (l.preview.unitEstimatePaise !== null || Number(l.estimate) > 0)
    && (!l.preview.equipment || central || (l.why.trim() !== "" && l.usePerDay.trim() !== "")));
  const send = (): void => {
    setBusy(true);
    const body: PrLineBody[] = lines.map((l) => ({
      itemId: l.preview.itemId, qtyBase: Number(l.qty),
      ...(l.preview.unitEstimatePaise === null ? { estimatePaise: Math.round(Number(l.estimate) * 100) } : {}),
      ...(l.preview.equipment ? { equipment: { why: l.why.trim(), replacesTag: l.replacesTag.trim() || null, usePerDay: l.usePerDay.trim() } } : {}),
    }));
    raisePr(central ? { source: "central", priority, lines: body } : { source: "department", departmentId: deptId, shelfId: dept?.shelves[0]?.id ?? null, priority, lines: body })
      .then((pr) => {
        setLines([]);
        setNotice({ text: `${t("stores.buy.sent")} · ${pr.prNo}`, ok: true });
        void qc.invalidateQueries({ queryKey: ["stores", "buy"] });
      })
      .catch((e: unknown) => setNotice({ text: refusal(e), ok: false }))
      .finally(() => setBusy(false));
  };
  return (
    <section data-testid="buy-ask" style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: 640 }}>
      <Notice n={notice} />
      {askable.length > 1 && (
        <label style={stack}>
          <span>{t("stores.buy.department")}</span>
          <select aria-label={t("stores.buy.department")} value={deptId} onChange={(e) => setDeptId(e.target.value)} style={input}>
            {askable.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
      )}
      {askable.length === 1 && <p style={{ margin: 0, fontWeight: 600 }}>{askable[0]!.name}</p>}
      <label style={stack}>
        <span>{t("stores.buy.item")}</span>
        <input aria-label={t("stores.buy.item")} placeholder={t("stores.buy.searchItem")} value={q} onChange={(e) => setQ(e.target.value)} style={input} />
      </label>
      {q.trim().length >= 2 && (
        <div data-testid="buy-results" style={{ display: "flex", flexDirection: "column" }}>
          {found.data === undefined ? <GreyRows n={2} />
            : found.data.items.length === 0 ? <p style={{ margin: 0 }}>{t("stores.buy.chooseFromList")}</p>
            : found.data.items.slice(0, 8).map((it) => (
              <button key={it.id} type="button" style={{ ...btn, textAlign: "left", borderWidth: 0, borderBottomWidth: 1, borderRadius: 0, display: "flex", gap: 8 }} onClick={() => pick(it.id)}>
                <span style={cell}>{it.name}</span><span style={{ color: "var(--dim, #5c6f66)" }}>{it.code.slice(-4)}</span>
              </button>
            ))}
        </div>
      )}
      {lines.map((l, i) => (
        <div key={l.preview.itemId} data-testid={`ask-line-${String(i)}`} style={card}>
          <div style={line}>
            <strong style={cell}>{l.preview.name}</strong>
            <button type="button" style={{ ...btn, minHeight: 36 }} onClick={() => setLines(lines.filter((_, j) => j !== i))}>{t("stores.buy.remove")}</button>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <label style={{ ...stack, flex: 1 }}>
              <span>{t("stores.buy.qty")}</span>
              <input aria-label={t("stores.buy.qty")} inputMode="numeric" value={l.qty} onChange={(e) => set(i, { qty: e.target.value.replace(/\D/g, "") })} style={input} />
            </label>
            {l.preview.unitEstimatePaise === null ? (
              <label style={{ ...stack, flex: 1 }}>
                <span>{t("stores.buy.estimate", { uom: l.preview.baseUom })}</span>
                <input aria-label={t("stores.buy.estimate", { uom: l.preview.baseUom })} inputMode="decimal" value={l.estimate} onChange={(e) => set(i, { estimate: e.target.value.replace(/[^\d.]/g, "") })} style={input} />
              </label>
            ) : (
              <div style={{ ...stack, flex: 1, justifyContent: "flex-end" }}>
                <span style={{ fontWeight: 600 }}>{t("stores.buy.each", { amount: money(l.preview.unitEstimatePaise) })}</span>
                <span style={{ fontSize: 13 }}>{t(`stores.buy.estimateFrom.${l.preview.estimateSource ?? "last"}`)}</span>
              </div>
            )}
          </div>
          {l.preview.equipment && !central && (
            <>
              <label style={stack}><span>{t("stores.buy.why")}</span>
                <input aria-label={t("stores.buy.why")} maxLength={200} value={l.why} onChange={(e) => set(i, { why: e.target.value })} style={input} /></label>
              <label style={stack}><span>{t("stores.buy.replacesTag")}</span>
                <input aria-label={t("stores.buy.replacesTag")} maxLength={40} value={l.replacesTag} onChange={(e) => set(i, { replacesTag: e.target.value })} style={input} /></label>
              <label style={stack}><span>{t("stores.buy.usePerDay")}</span>
                <input aria-label={t("stores.buy.usePerDay")} maxLength={60} value={l.usePerDay} onChange={(e) => set(i, { usePerDay: e.target.value })} style={input} /></label>
            </>
          )}
        </div>
      ))}
      {lines.length > 0 && (
        <div role="radiogroup" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(["routine", "urgent", "emergency"] as const).map((p) => (
            <button key={p} type="button" role="radio" aria-checked={priority === p} style={priority === p ? primary : btn} onClick={() => setPriority(p)}>{t(`stores.buy.priority.${p}`)}</button>
          ))}
        </div>
      )}
      <button type="button" data-testid="buy-send" style={{ ...primary, minHeight: 52 }} disabled={!ready || busy} onClick={send}>{t("stores.buy.send")}</button>
    </section>
  );
}

/* ─────────────── Hand over (the HOD) ─────────────── */

function HandoverTab({ ctx }: { ctx: BuyContext }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const refusal = useRefusal();
  const own = ctx.departments.filter((d) => d.ownHod);
  const meId = useAuth().actor?.id ?? "";
  const [deptId, setDeptId] = useState(own[0]?.id ?? "");
  const people = useQuery({ queryKey: ["stores", "buy", "candidates", deptId], queryFn: () => delegationCandidates(deptId), enabled: deptId !== "", retry: false });
  const mine = useQuery({ queryKey: ["stores", "buy", "delegations"], queryFn: myDelegations, retry: false });
  const [to, setTo] = useState("");
  const [until, setUntil] = useState(() => new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  useEffect(() => { setTo(people.data?.people[0]?.id ?? ""); }, [people.data]);
  const max = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const go = (): void => {
    const now = new Date();
    delegate({ toUserId: to, scope: "hod_approval", departmentId: deptId, from: now.toISOString(), to: new Date(`${until}T23:59:00+05:30`).toISOString() })
      .then(() => { setNotice({ text: t("stores.buy.handedOver"), ok: true }); void qc.invalidateQueries({ queryKey: ["stores", "buy", "delegations"] }); })
      .catch((e: unknown) => setNotice({ text: refusal(e), ok: false }));
  };
  return (
    <section data-testid="buy-handover" style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: 640 }}>
      <h2 style={{ margin: 0, fontSize: 16 }}>{t("stores.buy.handoverTitle")}</h2>
      <Notice n={notice} />
      {own.length > 1 && (
        <label style={stack}><span>{t("stores.buy.department")}</span>
          <select aria-label={t("stores.buy.department")} value={deptId} onChange={(e) => setDeptId(e.target.value)} style={input}>
            {own.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select></label>
      )}
      {people.data !== undefined && people.data.people.length === 0 ? <p style={{ margin: 0 }}>{t("stores.buy.noColleagues")}</p> : (
        <>
          <label style={stack}><span>{t("stores.buy.to")}</span>
            <select aria-label={t("stores.buy.to")} value={to} onChange={(e) => setTo(e.target.value)} style={input}>
              {(people.data?.people ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>
          <label style={stack}><span>{t("stores.buy.until")}</span>
            <input aria-label={t("stores.buy.until")} type="date" value={until} max={max} onChange={(e) => setUntil(e.target.value)} style={input} /></label>
          <button type="button" style={{ ...primary, minHeight: 48 }} disabled={to === "" || until === ""} onClick={go}>{t("stores.buy.handOver")}</button>
        </>
      )}
      {(mine.data?.delegations ?? []).map((d) => (
        <div key={d.id} style={{ ...line, minHeight: 44, borderBottom: "1px solid var(--rule, #e3e3e3)" }}>
          <span style={cell}>{d.from.id === meId
            ? t("stores.buy.delegationTo", { name: d.to.name, day: dayOf(d.toAt, i18n.language) })
            : t("stores.buy.delegationFrom", { name: d.from.name, day: dayOf(d.toAt, i18n.language) })}</span>
          <span style={{ ...word, borderStyle: d.live ? "solid" : "dashed" }}>{d.live ? t("stores.buy.live") : t("stores.buy.ended")}</span>
        </div>
      ))}
    </section>
  );
}

/* ─────────────── Budgets (finance, 16:9) ─────────────── */

function BudgetsTab({ initialMonth }: { initialMonth?: string | undefined }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refusal = useRefusal();
  const [month, setMonth] = useState(initialMonth !== undefined && /^\d{4}-\d{2}$/.test(initialMonth) ? initialMonth : thisMonth());
  const q = useQuery({ queryKey: ["stores", "buy", "budgets", month], queryFn: () => budgetsForMonth(month), retry: false });
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [year, setYear] = useState(false);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const save = (departmentId: string): void => {
    const rupees = Number(typed[departmentId] ?? "");
    setBudget({ departmentId, month, amountPaise: Math.round(rupees * 100), annual: year })
      .then(() => { setNotice({ text: t("stores.buy.saved"), ok: true }); setTyped({ ...typed, [departmentId]: "" }); void qc.invalidateQueries({ queryKey: ["stores", "buy", "budgets"] }); })
      .catch((e: unknown) => setNotice({ text: refusal(e), ok: false }));
  };
  const rows = q.data?.departments ?? [];
  return (
    <section data-testid="buy-budgets" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <Notice n={notice} />
      <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
        <label style={stack}><span>{t("stores.buy.month")}</span>
          <input aria-label={t("stores.buy.month")} type="month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ minHeight: 44 }} /></label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", minHeight: 44 }}>
          <input type="checkbox" checked={year} onChange={(e) => setYear(e.target.checked)} style={{ width: 22, height: 22 }} />
          <span>{t("stores.buy.wholeYear")}</span></label>
      </div>
      {q.data === undefined && !q.isError ? <GreyRows n={4} />
        : q.isError ? <p style={{ margin: 0, fontWeight: 700 }}>{refusal(q.error)}</p>
        : rows.length === 0 ? <p style={{ margin: 0 }}>{t("stores.buy.noDepartments")}</p> : (
          // One card per department, so the row fits a phone as well as the desk (the walk found Save off-screen at 390 px).
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 380px), 1fr))", gap: 12 }}>
            {rows.map((d) => (
              <article key={d.departmentId} data-testid={`budget-${d.code}`} style={card}>
                <div style={line}>
                  <strong style={cell}>{d.name}</strong>
                  {d.pct === null ? <span style={{ ...word, borderStyle: "dashed" }}>{t("stores.buy.noBudget")}</span>
                    : <span style={{ ...word, borderStyle: d.pct >= 100 ? "dashed" : "solid" }}>{d.pct >= 100 ? t("stores.buy.overBudget") : t("stores.buy.budgetUsed", { pct: d.pct })}</span>}
                </div>
                <div style={line}>
                  <span style={cell}>{`${t("stores.buy.spent")} ${money(d.spentPaise)}`}</span>
                  {(d.committedPaise ?? 0) > 0 && <span style={word}>{`${t("stores.buy.onOrder")} ${money(d.committedPaise)}`}</span>}
                  {(d.gstNotCreditedPaise ?? 0) > 0 && <span style={word} data-testid={`gst-not-credited-${d.code}`}>{`${t("stores.paying.tax.gstNotCredited")} ${money(d.gstNotCreditedPaise ?? 0)}`}</span>}
                  {d.equipment.requests.length > 0 && <span style={word}>{`${t("stores.buy.equipment")} ${money(d.equipment.requests.reduce((a, r) => a + r.estimatePaise, 0))}`}</span>}
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                  <label style={{ ...stack, flex: 1 }}><span>{t("stores.buy.budget")}</span>
                    <input aria-label={`${t("stores.buy.budget")} ${d.name}`} inputMode="decimal" placeholder={d.budgetPaise === null ? t("stores.buy.noBudget") : money(d.budgetPaise)}
                      value={typed[d.departmentId] ?? ""} onChange={(e) => setTyped({ ...typed, [d.departmentId]: e.target.value.replace(/[^\d.]/g, "") })} style={input} /></label>
                  <button type="button" style={primary} disabled={(typed[d.departmentId] ?? "") === ""} onClick={() => save(d.departmentId)}>{t("stores.buy.save")}</button>
                </div>
              </article>
            ))}
          </div>
        )}
      <OverBudgetList month={month} />
    </section>
  );
}

/** S5c (#1115, decision 15) — the owner's monthly over-budget list: departments past 100 % and the approvals marked "over budget". */
function OverBudgetList({ month }: { month: string }): React.ReactElement | null {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "buy", "over", month], queryFn: () => overBudget(month), retry: false });
  if (q.isError) return null;
  if (q.data === undefined) return <GreyRows n={2} />;
  return (
    <section data-testid="over-budget-list" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <h2 style={{ margin: 0, fontSize: 16 }}>{t("stores.buy.overList")}</h2>
      {q.data.departments.length === 0 ? <p style={{ margin: 0 }}>{t("stores.buy.overListNone")}</p> : q.data.departments.map((d) => (
        <article key={d.departmentId} style={card}>
          <div style={line}>
            <strong style={cell}>{d.name}</strong>
            <span style={{ ...word, borderStyle: "dashed" }}>{t("stores.buy.overBudget")}</span>
          </div>
          <div style={line}><span style={cell}>{`${t("stores.buy.spent")} ${money(d.spentPaise)} / ${money(d.budgetPaise)} · ${String(d.pct)}%`}</span></div>
          {d.marks.length > 0 && <div style={{ ...line, flexWrap: "wrap" }}><span style={{ overflowWrap: "anywhere" }}>{`${t("stores.buy.overMarks")}: ${d.marks.map((m) => m.no).join(", ")}`}</span></div>}
        </article>
      ))}
    </section>
  );
}

/* ─────────────── Suppliers (the buyer, 16:9) ─────────────── */

function KycWord({ kyc }: { kyc: WireSupplierKyc }): React.ReactElement {
  const { t } = useTranslation();
  const missing = kyc.missing.map((m) => t(`stores.buy.missing.${m}`, { defaultValue: m })).join(", ");
  return (
    <span data-kyc={kyc.level} title={missing} style={{ ...word, borderStyle: kyc.level === "complete" ? "solid" : "dashed", whiteSpace: "normal" }}>
      {kyc.level === "complete" ? t("stores.buy.kyc.complete") : `${t(`stores.buy.kyc.${kyc.level}`)} · ${t("stores.buy.kycIncomplete", { missing })}`}
    </span>
  );
}

function SuppliersTab({ masters }: { masters: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refusal = useRefusal();
  const q = useQuery({ queryKey: ["stores", "buy", "suppliers"], queryFn: suppliers, retry: false });
  const cats = useQuery({ queryKey: ["stores", "categories"], queryFn: listCategories, enabled: masters, retry: false });
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [cat, setCat] = useState<Record<string, string>>({});
  const done = (): void => { setNotice({ text: t("stores.buy.saved"), ok: true }); void qc.invalidateQueries({ queryKey: ["stores", "buy", "suppliers"] }); };
  const fail = (e: unknown): void => setNotice({ text: refusal(e), ok: false });
  const rows: WireStoresSupplier[] = q.data?.suppliers ?? [];
  const tops = (cats.data?.categories ?? []).filter((c) => c.parentId === null);
  return (
    <section data-testid="buy-suppliers" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <Notice n={notice} />
      {q.data === undefined && !q.isError ? <GreyRows n={4} />
        : q.isError ? <p style={{ margin: 0, fontWeight: 700 }}>{refusal(q.error)}</p>
        : rows.length === 0 ? <p style={{ margin: 0 }}>{t("stores.buy.noSuppliers")}</p> : (
          <div style={{ overflowX: "auto", maxWidth: "100%" }}>
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead><tr>
                <th style={th}>{t("stores.buy.supplier")}</th><th style={th}>KYC</th><th style={th}>{t("stores.buy.msmeActivity")}</th>
                <th style={th}>{t("stores.buy.einvoice")}</th><th style={th}>{t("stores.buy.categories")}</th>
              </tr></thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id}>
                    <td style={td}>{s.name}</td>
                    <td style={{ ...td, maxWidth: 360, whiteSpace: "normal" }}><KycWord kyc={s.kyc} /></td>
                    <td style={td}>
                      <select aria-label={`${t("stores.buy.msmeActivity")} ${s.name}`} value={s.msmeActivity ?? ""} onChange={(e) =>
                        setSupplierFields(s.id, { msmeActivity: e.target.value === "" ? null : e.target.value as "maker" | "service" | "trader" }).then(done).catch(fail)}>
                        <option value="">—</option>
                        {(["maker", "service", "trader"] as const).map((a) => <option key={a} value={a}>{t(`stores.buy.activity.${a}`)}</option>)}
                      </select>
                    </td>
                    <td style={td}>
                      <input type="checkbox" aria-label={`${t("stores.buy.einvoice")} ${s.name}`} checked={s.einvoiceApplicable === true}
                        onChange={(e) => setSupplierFields(s.id, { einvoiceApplicable: e.target.checked }).then(done).catch(fail)} style={{ width: 22, height: 22 }} />
                    </td>
                    <td style={{ ...td, maxWidth: 420 }}>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        {s.categories.map((c) => <span key={c.id} style={word}>{c.name}</span>)}
                        {masters && (
                          <>
                            <select aria-label={`${t("stores.buy.approveCategory")} ${s.name}`} value={cat[s.id] ?? ""} onChange={(e) => setCat({ ...cat, [s.id]: e.target.value })}>
                              <option value="">—</option>
                              {tops.filter((c) => !s.categories.some((x) => x.id === c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                            <button type="button" style={btn} disabled={(cat[s.id] ?? "") === ""}
                              onClick={() => approveSupplierCategory(s.id, cat[s.id]!).then(done).catch(fail)}>{t("stores.buy.approveCategory")}</button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  );
}

/* ─────────────── QC (non-drug deliveries, 16:9) ─────────────── */

function QcTab(): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refusal = useRefusal();
  const q = useQuery({ queryKey: ["stores", "buy", "qc"], queryFn: grnsForQc, retry: false });
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const done = (text: string): void => { setNotice({ text, ok: true }); void qc.invalidateQueries({ queryKey: ["stores", "buy", "qc"] }); };
  const fail = (e: unknown): void => setNotice({ text: refusal(e), ok: false });
  const rows: WireStoresGrnForQc[] = q.data?.grns ?? [];
  return (
    <section data-testid="buy-qc" style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: 900 }}>
      <h2 style={{ margin: 0, fontSize: 16 }}>{t("stores.buy.qcTitle")}</h2>
      <Notice n={notice} />
      {q.data === undefined && !q.isError ? <GreyRows n={3} />
        : q.isError ? <p style={{ margin: 0, fontWeight: 700 }}>{refusal(q.error)}</p>
        : rows.length === 0 ? <p style={{ margin: 0 }}>{t("stores.buy.nothingToCheck")}</p>
        : rows.map((g) => (
          <article key={g.id} data-testid={`grn-${g.id}`} style={card}>
            <div style={line}>
              <strong style={cell}>{`${g.vendorName} · ${g.challanNo}`}</strong>
              <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 13 }}>{g.grnNo.slice(-4)}</span>
              <span style={word}>{t(`stores.buy.grnStatus.${g.status}`, { defaultValue: g.status })}</span>
            </div>
            {g.lines.map((l, i) => (
              <div key={`${l.itemId}-${String(i)}`} style={line}>
                <span style={cell}>{l.itemName}</span>
                <span style={{ fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{`${String(l.qtyBase)} ${l.baseUom}`}</span>
                <span style={{ fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{money(l.unitCostPaise)}</span>
                {l.priceFlag && <span style={{ ...word, borderStyle: "dashed" }}>{t("stores.buy.priceAbove")}</span>}
              </div>
            ))}
            {g.status === "gate_qc"
              ? <button type="button" style={{ ...primary, minHeight: 48 }} onClick={() => signQc(g.id).then(() => done(t("stores.buy.qcSigned"))).catch(fail)}>{t("stores.buy.signQc")}</button>
              : <button type="button" style={{ ...primary, minHeight: 48 }} onClick={() => postQcGrn(g.id).then(() => done(t("stores.buy.posted"))).catch(fail)}>{t("stores.buy.post")}</button>}
          </article>
        ))}
    </section>
  );
}
