import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { approvePr, comparative, declinePr, groupLines, poFromAward, proposeAward, scorecard, sendPo, submitPo } from "../lib/buying-api";
import { dateLocale } from "../lib/date-locale";
import { storesErrorCode } from "../lib/stores-api";
import { SubmitButton } from "../components/submit-button";
import {
  AdvanceForm, AwardSheet, BandAQuote, Comparative, ExceptionMaker, ExceptionSheet, PoSheet, QuoteRead, RfqCard, RfqMaker,
} from "./stores-buying";
import { dots } from "./stores-buy-model";
import type { Purchase } from "./stores-buy-model";
import type { TFunction } from "i18next";
import type { WireAgentProposal, WireBuyingDesk, WireCmpSupplier, WireComparative } from "@hmis/contracts";

/**
 * #1154 (R4, spec item 7) — ONE PURCHASE, ONE DRAWER, holding what its next step needs and that step's one act: the ask
 * to approve (band, budget, split), Start buying, the quote request, the quotes side by side with the suggestion and its
 * reason, the choice's approval, the order (made, sent for approval, approved, sent), the delivery and the bill. Every
 * act is the S5 intent it was on the old tabs (`lib/buying-api.ts`), refused or allowed by the server as before; the
 * drawer only offers an act to whoever the server said may take it (the asks to approve, `can.buy`, a seat's
 * `canSign`, a PO row's `mayApprove`). A refusal is said inside the drawer, in the server's words.
 */

export const money = (paise: number): string => `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
const money2 = (paise: number): string => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
export const dayWord = (iso: string, lang: string): string =>
  new Date(iso.length === 10 ? `${iso}T06:30:00Z` : iso).toLocaleDateString(dateLocale(lang), { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

/** "Hand sanitiser 500 ml × 300", "+ 2 more" when the purchase buys several items. */
export function titleOf(t: TFunction, p: Purchase): string {
  const first = p.items[0];
  if (first === undefined) return p.exception !== null ? t(`stores.buying.exception.${p.exception.kind}`) : t("stores.purchase.title");
  const head = `${first.name} × ${first.qty.toLocaleString("en-IN")}`;
  return p.items.length > 1 ? `${head} ${t("stores.purchase.andMore", { count: p.items.length - 1 })}` : head;
}

/** Who it is for: the departments, the central store, or (a choice seen by a committee member) its suppliers. */
export function whereOf(t: TFunction, p: Purchase): string {
  if (p.kind === "award" && p.award !== null) return [...new Set(p.award.lines.map((l) => l.vendorName))].join(", ");
  if (p.central) return t("stores.purchase.central");
  const names = p.departments.map((d) => d.name);
  return names.length <= 2 ? names.join(", ") : t("stores.purchase.deptsMore", { names: names.slice(0, 2).join(", "), count: names.length - 2 });
}

export function subOf(t: TFunction, p: Purchase): string {
  return [
    whereOf(t, p), money(p.estimatePaise), p.priority === "routine" ? null : t(`stores.buy.priority.${p.priority}`), p.band === "C" ? t("stores.buy.band.C") : null,
  ].filter((x): x is string => x !== null && x !== "").join(" · ");
}

export function nextWord(t: TFunction, p: Purchase): string {
  if (p.next === "late") return t("stores.purchase.next.late", { count: p.lateDays });
  if (p.next === "waitException" && p.exception?.mine != null) return t(`stores.buying.exception.do.${p.exception.mine}`);
  return t(`stores.purchase.next.${p.next}`);
}

export function pillTone(p: Purchase): string {
  if (p.refused) return "rd";
  if (p.needsMe || p.lateDays > 0) return "gd";
  return "";
}

export function Steps({ p }: { p: Purchase }): React.ReactElement {
  const { t } = useTranslation();
  const states = dots(p);
  const words = ["asked", "approved", "quotes", "chosen", "ordered", "received", "billed"].map((k) => t(`stores.purchase.step.${k}`));
  const label = `${words.slice(0, p.done).join(" · ")}${p.done > 0 ? " · " : ""}${p.done < 7 ? t("stores.purchase.nowAt", { step: words[p.done] }) : ""}`;
  return (
    <span className="bu-steps" role="img" aria-label={label} title={words.join(" · ")} data-testid={`steps-${p.key}`} data-done={p.done}>
      {states.map((s, i) => <i key={i} className={s} data-state={s} />)}
    </span>
  );
}

/** A refusal's few words: the server's code, "No connection" when the network failed, else "Could not save". */
function useRefusal(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    if (!(e instanceof ApiError)) return t("stores.ticket.offline");
    const code = storesErrorCode(e);
    return code === null ? t("stores.err.failed") : t(`stores.err.${code}`, { defaultValue: t("stores.err.failed") });
  };
}

/** One act: runs the intent, says the outcome in the drawer, refreshes both reads the list is made from. */
function useDrawerAct(): { note: { text: string; ok: boolean } | null; run: (f: () => Promise<unknown>, done: string) => Promise<boolean> } {
  const qc = useQueryClient();
  const refused = useRefusal();
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  return {
    note,
    run: async (f, done) => {
      try {
        await f();
        setNote({ text: done, ok: true });
        await Promise.all([qc.invalidateQueries({ queryKey: ["stores", "buy"] }), qc.invalidateQueries({ queryKey: ["stores-buying"] })]);
        return true;
      } catch (e) {
        setNote({ text: refused(e), ok: false });
        return false;
      }
    },
  };
}

function Note({ n }: { n: { text: string; ok: boolean } | null }): React.ReactElement | null {
  if (n === null) return null;
  return <p className={`note${n.ok ? "" : " rd"}`} role={n.ok ? "status" : "alert"} data-testid="drawer-note">{n.text}</p>;
}

/** The drawer's frame: title, one dim line, a state pill; the body scrolls; acts at the foot. Escape closes it. */
export function Drawer({ title, sub, pill, tone = "", children, footer, onClose, testId = "buy-drawer" }: {
  title: string; sub?: string | null; pill?: string | null; tone?: string; children: React.ReactNode; footer?: React.ReactNode; onClose: () => void; testId?: string;
}): React.ReactElement {
  const { t } = useTranslation();
  useEffect(() => {
    const key = (e: KeyboardEvent): void => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <aside className="bu-drawer" data-testid={testId} aria-label={title}>
      <div className="dh">
        <div className="t">
          <h2>{title}</h2>
          <button type="button" className="x" aria-label={t("stores.purchase.close")} onClick={onClose}>×</button>
        </div>
        {sub != null && sub !== "" && <span className="bu-dim">{sub}</span>}
        {pill != null && <span className={`bu-pill ${tone}`} data-testid="drawer-pill">{pill}</span>}
      </div>
      <div className="db">{children}</div>
      {footer !== undefined && footer !== null && <div className="df">{footer}</div>}
    </aside>
  );
}

const Kv = ({ k, v }: { k: string; v: React.ReactNode }): React.ReactElement => <div className="kv"><span>{k}</span><span>{v}</span></div>;

/** The money rule that applies, in plain words (decisions 0099 and 0101): bands, who chooses, who approves. */
function Rule({ p }: { p: Purchase }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <section>
      <p className="sh">{t("stores.purchase.sec.rule")}</p>
      <p className="rule" data-testid="buy-rule">{t(`stores.purchase.rule.${p.band}`)}</p>
    </section>
  );
}

function Asked({ p }: { p: Purchase }): React.ReactElement {
  const { t } = useTranslation();
  const lines = p.pr?.lines.map((l) => ({ key: String(l.lineIdx), name: l.itemName, qty: l.qtyBase, uom: l.baseUom, paise: l.qtyBase * l.unitEstimatePaise }))
    ?? p.row?.lines.map((l) => ({ key: String(l.lineIdx), name: l.itemName, qty: l.qtyBase, uom: l.baseUom, paise: l.estimatePaise }))
    ?? p.group?.lines.map((l) => ({ key: `${l.prId}:${String(l.lineIdx)}`, name: l.itemName, qty: l.qtyBase, uom: l.baseUom, paise: l.estimatePaise }))
    ?? p.award?.lines.map((l) => ({ key: `${l.itemId}:${l.vendorId}`, name: l.itemName, qty: l.qtyBase, uom: "", paise: l.landedPaise }))
    ?? [];
  const asks = p.group?.asks ?? [];
  return (
    <section data-testid="buy-asked">
      <p className="sh">{t("stores.purchase.sec.asked")}</p>
      {lines.map((l) => (
        <div key={l.key} className="line">
          <span className="nm">{l.name}</span>
          <span className="mo">{`× ${String(l.qty)}`}</span>
          <span className="mo" style={{ minWidth: 80, textAlign: "right" }}>{money(l.paise)}</span>
        </div>
      ))}
      {p.pr?.lines.filter((l) => l.answers !== null).map((l) => (
        <span key={`a${String(l.lineIdx)}`} className="bu-dim" data-testid="equipment-answers">
          {[l.answers!.why, l.answers!.replacesTag === null ? null : `${t("stores.buy.replacesTag")} ${l.answers!.replacesTag}`, `${t("stores.buy.usePerDay")}: ${l.answers!.usePerDay}`]
            .filter((x): x is string => x !== null && x !== "").join(" · ")}
        </span>
      ))}
      {asks.length > 0 && (
        <span className="bu-dim">{t("stores.purchase.asks", { list: asks.map((a) => `${a.prNo.slice(-4)}${a.department === null ? "" : ` ${a.department.name}`}`).join(", ") })}</span>
      )}
      {p.pr !== null && <span className="bu-dim">{t("stores.purchase.askedBy", { name: p.pr.raisedBy.name, no: p.pr.prNo.slice(-4) })}</span>}
    </section>
  );
}

/* ═══════════════════════════════ the purchase drawer ═══════════════════════════════ */

export function PurchaseDrawer({ p, desk, focusPo, onClose, onOpen }: {
  p: Purchase; desk: WireBuyingDesk | null; focusPo?: string | undefined; onClose: () => void; onOpen: (key: string) => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const act = useDrawerAct();
  const buyer = desk?.can.buy === true;
  const [declining, setDeclining] = useState(false);
  const [why, setWhy] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  const [notBest, setNotBest] = useState("");
  const [oneSupplier, setOneSupplier] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [advanceFor, setAdvanceFor] = useState<string | null>(null);
  const cmp = useQuery({
    queryKey: ["stores-buying", "cmp", p.rfq?.id ?? ""], queryFn: () => comparative(p.rfq!.id), enabled: p.next === "choose" && p.rfq !== null, retry: false,
  });
  const best = cmp.data === undefined ? null : bestOf(cmp.data);
  const chosen = pick ?? best?.vendorId ?? null;
  const chosenName = cmp.data?.suppliers.find((s) => s.vendorId === chosen)?.name ?? "";

  let pill = nextWord(t, p);
  if (p.next === "quotesOut") pill = t("stores.purchase.quotesIn", { n: p.quotesIn, m: p.invited });
  if (p.next === "choose" && p.rfq !== null) pill = t("stores.purchase.readyToChoose", { n: p.quotesIn });

  const g = p.group;
  const rfq = p.rfq;
  const award = p.award;
  const reads = (desk?.proposals ?? []).filter((x: WireAgentProposal) => x.kind === "quote_read" && rfq !== null && x.rfqId === rfq.id && x.status === "open");
  const bought = p.exception !== null && ["approved", "confirmed", "overdue"].includes(p.exception.status);

  let body: React.ReactNode = null;
  let footer: React.ReactNode = null;
  if (reading !== null) {
    body = <QuoteRead id={reading} narrow onClose={() => setReading(null)} />;
  } else if (p.kind === "ask" && p.pr !== null) {
    const pr = p.pr;
    body = (
      <section data-testid="buy-approve">
        <p className="sh">{p.approvable ? t("stores.purchase.sec.toApprove") : t("stores.purchase.sec.state")}</p>
        <Kv k={t("stores.buying.band")} v={t(`stores.buy.band.${pr.band}`)} />
        {pr.budget !== null && <Kv k={t("stores.buy.budget")} v={<span data-testid="budget-line">{pr.budget.noBudget ? t("stores.buy.noBudget") : pr.budget.over ? t("stores.buy.overBudget") : t("stores.buy.budgetUsed", { pct: pr.budget.pct ?? 0 })}</span>} />}
        {pr.split !== null && <Kv k={t("stores.buy.split")} v={t("stores.purchase.splitWith", { list: pr.split.prNos.map((n) => n.slice(-4)).join(", ") })} />}
        {pr.lines.some((l) => l.equipment) && <Kv k={t("stores.buy.equipment")} v={t("stores.buy.band.C")} />}
        {pr.stamp !== null && <Kv k={t(`stores.buy.status.${pr.stamp.decision}`)} v={`${pr.stamp.by.name}${pr.stamp.reason === null ? "" : ` · ${pr.stamp.reason}`}`} />}
        {declining && (
          <label className="field">
            <span className="lbl">{t("stores.purchase.declineWhy")}</span>
            <input aria-label={t("stores.buy.reason")} maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} autoFocus />
          </label>
        )}
      </section>
    );
    if (p.approvable && pr.status === "requested") {
      footer = declining ? (
        <>
          <SubmitButton plain type="button" className="pri" disabled={why.trim() === ""} onClick={async () => { await act.run(() => declinePr(pr.id, why.trim()), t("stores.buy.declined")); }}>{t("stores.buy.decline")}</SubmitButton>
          <button type="button" className="sec" onClick={() => setDeclining(false)}>{t("stores.assets.cancel")}</button>
        </>
      ) : (
        <>
          <SubmitButton plain type="button" className="pri" data-testid={`approve-${pr.id}`} onClick={async () => { await act.run(() => approvePr(pr.id), t("stores.buy.approved")); }}>{t("stores.buy.approve")}</SubmitButton>
          <button type="button" className="sec" onClick={() => setDeclining(true)}>{t("stores.buy.decline")}</button>
        </>
      );
    }
  } else if (p.next === "start" && p.row !== null) {
    const row = p.row;
    body = <p className="rule">{buyer ? t("stores.purchase.startHelp") : t("stores.purchase.next.withBuyer")}</p>;
    if (buyer) {
      footer = (
        <SubmitButton plain type="button" className="pri" data-testid="buy-start" onClick={async () => {
          let made: string | null = null;
          const ok = await act.run(async () => { made = (await groupLines(row.lines.map((l) => ({ prId: l.prId, lineIdx: l.lineIdx })))).id; }, t("stores.purchase.started"));
          if (ok && made !== null) onOpen(`group:${made}`);
        }}>{t("stores.purchase.next.start")}</SubmitButton>
      );
    }
  } else if (g !== null && award === null && rfq === null) {
    if (p.exception !== null && !bought) body = <ExceptionSheet id={p.exception.id} heading={false} />;
    else if (!buyer) body = <p className="rule">{t("stores.purchase.next.withBuyer")}</p>;
    else if (g.band === "A" || bought) body = <BandAQuote g={g} onlyVendor={bought ? p.exception!.vendorId : null} />;
    else {
      body = (
        <>
          <section data-testid="buy-ask-quotes">
            <p className="sh">{t("stores.purchase.sec.askQuotes")}</p>
            <RfqMaker g={g} />
          </section>
          {p.exception === null && (
            <section>
              <button type="button" className="lnk" aria-expanded={oneSupplier} onClick={() => setOneSupplier(!oneSupplier)}>{t("stores.purchase.oneSupplier")}</button>
              {oneSupplier && <ExceptionMaker g={g} onDone={() => setOneSupplier(false)} />}
            </section>
          )}
        </>
      );
    }
  } else if (rfq !== null && award === null && p.next !== "choose") {
    body = (
      <section data-testid="buy-quotes-out">
        <p className="sh">{t("stores.purchase.sec.quotesOut")}</p>
        {p.sealed && <p className="rule">{t("stores.purchase.sealed", { day: dayWord(rfq.replyBy, i18n.language) })}</p>}
        {reads.map((r) => (
          <div key={r.id} className="line">
            <span className="nm">{t("stores.purchase.readToConfirm", { name: r.vendorName ?? "—" })}</span>
            <button type="button" className="sec" onClick={() => setReading(r.id)}>{t("stores.buying.open")}</button>
          </div>
        ))}
        {buyer ? <RfqCard r={rfq} onRead={setReading} /> : <p className="rule">{t("stores.purchase.next.withBuyer")}</p>}
      </section>
    );
  } else if (rfq !== null && award === null) {
    body = cmp.data === undefined ? <p className="bu-dim">{cmp.isError ? t("stores.buying.notYours") : t("stores.purchase.loading")}</p> : (
      <QuotesSideBySide c={cmp.data} p={p} chosen={chosen} onPick={buyer ? setPick : null} reason={notBest} onReason={setNotBest} best={best} />
    );
    if (buyer && cmp.data !== undefined && chosen !== null) {
      const needsWhy = best !== null && chosen !== best.vendorId;
      footer = (
        <SubmitButton plain type="button" className="pri" data-testid="buy-choose" disabled={needsWhy && notBest.trim() === ""}
          onClick={async () => { await act.run(() => proposeAward({ rfqId: rfq.id, vendorId: chosen, reason: notBest.trim() || null }), t("stores.buying.proposed")); }}>
          {t("stores.purchase.chooseName", { name: chosenName })}
        </SubmitButton>
      );
    }
  } else if (award !== null && award.status !== "approved") {
    body = <AwardSheet id={award.id} heading={false} />;
  } else if (award !== null) {
    const drafts = p.pos.filter((o) => o.status === "draft");
    const approved = p.pos.filter((o) => o.status === "approved");
    const pending = p.pos.filter((o) => o.status === "pending_approval");
    body = (
      <>
        {pending.filter((o) => o.mayApprove === true).map((o) => <PoSheet key={o.id} id={o.id} heading={false} />)}
        {p.next === "waitOrder" && <p className="rule">{t("stores.purchase.waitTier", { who: t(pending[0]?.tier === "owner" ? "stores.buying.ownerTier" : "stores.buying.headTier") })}</p>}
        {p.next === "makeOrder" && <p className="rule">{buyer ? t("stores.purchase.makeOrderHelp") : t("stores.purchase.next.withBuyer")}</p>}
        {(p.next === "receiving" || p.next === "late") && <p className="rule">{t("stores.purchase.receiveHelp")}</p>}
        {p.next === "toBill" && (
          <p className="rule">
            {t("stores.purchase.billHelp")}{" "}
            {can("materials.bills.manage") && <Link to="/stores/pay" className="lnk">{t("nav.storesPaying")}</Link>}
          </p>
        )}
        {p.next === "done" && p.billedOn !== null && <p className="rule">{t("stores.purchase.billedOn", { day: dayWord(p.billedOn, i18n.language) })}</p>}
        {advanceFor !== null && <AdvanceForm poId={advanceFor} onDone={() => setAdvanceFor(null)} />}
      </>
    );
    if (buyer && p.next === "makeOrder") {
      footer = <SubmitButton plain type="button" className="pri" data-testid="buy-make-order" onClick={async () => { await act.run(() => poFromAward(award.id), t("stores.buying.poMade")); }}>{t("stores.purchase.makeOrder")}</SubmitButton>;
    } else if (buyer && p.next === "submitOrder") {
      footer = (
        <SubmitButton plain type="button" className="pri" data-testid="buy-submit-order" onClick={async () => {
          await act.run(async () => { for (const o of drafts) await submitPo(o.id); }, t("stores.buying.submitted"));
        }}>{t("stores.purchase.submitOrder")}</SubmitButton>
      );
    } else if (buyer && p.next === "sendOrder") {
      footer = (
        <>
          <SubmitButton plain type="button" className="pri" data-testid="buy-send-order" onClick={async () => {
            await act.run(async () => { for (const o of approved) await sendPo(o.id); }, t("stores.buying.poSent"));
          }}>{t("stores.purchase.sendOrder")}</SubmitButton>
          {award.equipment && approved[0] !== undefined && <button type="button" className="sec" onClick={() => setAdvanceFor(advanceFor === null ? approved[0]!.id : null)}>{t("stores.purchase.askAdvance")}</button>}
        </>
      );
    }
  }

  const focus = focusPo !== undefined && p.pos.some((o) => o.id === focusPo) && !(p.pos.find((o) => o.id === focusPo)?.mayApprove === true && p.next === "approveOrder") ? focusPo : null;
  return (
    <Drawer title={titleOf(t, p)} sub={subOf(t, p)} pill={pill} tone={p.refused ? "rd" : p.lateDays > 0 ? "gd" : "gr"} onClose={onClose}
      footer={footer === null && act.note === null ? null : <>{footer}{act.note !== null && <div style={{ flexBasis: "100%" }}><Note n={act.note} /></div>}</>}>
      <Steps p={p} />
      {focus !== null && <PoSheet id={focus} heading={false} />}
      {body}
      {reading === null && <Asked p={p} />}
      {reading === null && p.kind !== "award" && <Rule p={p} />}
      {reading === null && p.pos.length > 0 && <Orders p={p} />}
    </Drawer>
  );
}

function Orders({ p }: { p: Purchase }): React.ReactElement {
  const { t, i18n } = useTranslation();
  return (
    <section data-testid="buy-orders">
      <p className="sh">{t("stores.purchase.sec.orders")}</p>
      {p.pos.map((o) => (
        <div key={o.id} className="kv">
          <span className="mo">{o.poNo}</span>
          <span>
            {[o.vendorName, money(o.totalPaise), t(`stores.buying.poStatus.${o.status}`, { defaultValue: o.status }),
              o.expectedDate == null ? null : t("stores.purchase.expected", { day: dayWord(o.expectedDate, i18n.language) }),
              o.billedOn == null ? null : t("stores.purchase.billedOn", { day: dayWord(o.billedOn, i18n.language) })]
              .filter((x): x is string => x !== null).join(" · ")}
          </span>
        </div>
      ))}
      <span className="bu-dim">{t("stores.purchase.payAfter")}</span>
    </section>
  );
}

/* ─────────────── the quotes side by side ─────────────── */

/** The suggestion: L1 on the whole (the comparative's own rank: landed price, then delivery days, then the scorecard). */
function bestOf(c: WireComparative): WireCmpSupplier | null {
  return [...c.suppliers].filter((s) => s.wholeRank !== null).sort((a, b) => a.wholeRank! - b.wholeRank!)[0] ?? null;
}

function useScore(vendorId: string | null) {
  return useQuery({ queryKey: ["stores-buying", "score", vendorId ?? ""], queryFn: () => scorecard(vendorId!), enabled: vendorId !== null, retry: false, staleTime: 300_000 });
}

function QuotesSideBySide({ c, p, chosen, onPick, reason, onReason, best }: {
  c: WireComparative; p: Purchase; chosen: string | null; onPick: ((v: string) => void) | null; reason: string; onReason: (s: string) => void; best: WireCmpSupplier | null;
}): React.ReactElement {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const one = c.lines.length === 1 ? c.lines[0]! : null;
  const order = [...c.suppliers].sort((a, b) => (a.wholeRank ?? 99) - (b.wholeRank ?? 99));
  const unit = one?.baseUom ?? "";
  const line = p.group?.lines.length === 1 ? p.group.lines[0]! : null;
  const score = useScore(best?.vendorId ?? null);
  const s = score.data;
  const reasons = [
    t("stores.purchase.because.lowest", { count: c.suppliers.filter((x) => x.wholeRank !== null).length }),
    best?.deliveryDays == null ? null : t("stores.purchase.because.days", { count: best.deliveryDays }),
    s === undefined || s.onTime.den === 0 ? null : t("stores.purchase.because.onTime", { on: s.onTime.num, of: s.onTime.den }),
  ].filter((x): x is string => x !== null);
  return (
    <section data-testid="buy-quotes">
      <p className="sh">{t("stores.purchase.sec.quotes")}</p>
      {line !== null && line.estimateSource !== undefined && (
        <span className="bu-dim" data-testid="buy-last-paid">{t(`stores.purchase.anchor.${line.estimateSource}`, { amount: money2(line.estimatePaise / line.qtyBase), uom: line.baseUom })}</span>
      )}
      <div className="qgrid qhead">
        <span>{t("stores.purchase.col.supplier")}</span>
        <span>{one === null ? t("stores.purchase.col.total") : t("stores.purchase.col.per", { uom: unit })}</span>
        <span>{t("stores.purchase.col.days")}</span>
        <span>{t("stores.buying.rank")}</span>
      </div>
      <div role="radiogroup" aria-label={t("stores.purchase.sec.quotes")} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {order.map((x) => {
          const cell = one?.cells.find((k) => k.vendorId === x.vendorId);
          const price = one === null ? money(x.totals.landedPaise) : cell === undefined ? "·" : money2(cell.landedPaise / one.qtyBase);
          return (
            <button key={x.vendorId} type="button" role="radio" aria-checked={chosen === x.vendorId} className="quote qgrid" data-testid={`quote-${x.vendorId}`}
              disabled={onPick === null || x.wholeRank === null} onClick={() => onPick?.(x.vendorId)}>
              <span className="nm"><b>{x.name}</b><SupplierNote s={x} best={best?.vendorId === x.vendorId} /></span>
              <span className="mo pr">{price}</span>
              <span className="mo">{x.deliveryDays ?? "·"}</span>
              <span className="mo">{x.wholeRank === null ? "—" : `L${String(x.wholeRank)}`}</span>
            </button>
          );
        })}
      </div>
      <span className="bu-dim">{t("stores.purchase.landedNote")}</span>
      {best !== null && (
        <div className="why" data-testid="buy-why"><span className="tg">{t("stores.purchase.whyTag", { name: best.name })} · </span>{reasons.join("; ")}.</div>
      )}
      {best !== null && chosen !== null && chosen !== best.vendorId && (
        <label className="field">
          <span className="lbl">{t("stores.purchase.whyNot", { name: best.name })}</span>
          <input aria-label={t("stores.purchase.whyNot", { name: best.name })} maxLength={300} value={reason} onChange={(e) => onReason(e.target.value)} />
        </label>
      )}
      <button type="button" className="lnk" aria-expanded={all} onClick={() => setAll(!all)}>{t("stores.purchase.everyLine")}</button>
      {all && <Comparative rfqId={c.rfqId} pick={false} />}
    </section>
  );
}

function SupplierNote({ s, best }: { s: WireCmpSupplier; best: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const score = useScore(s.wholeRank === null ? null : s.vendorId);
  if (best) return <small className="gr">{t("stores.purchase.note.suggested")}</small>;
  if (s.late && !s.admitted) return <small className="gd">{t("stores.purchase.note.late")}</small>;
  if (s.technical === "no") return <small className="gd">{t("stores.purchase.note.technicalNo")}</small>;
  if (s.technical === "pending") return <small className="gd">{t("stores.purchase.note.technicalPending")}</small>;
  if (s.wholeRank === null) return <small className="gd">{t("stores.purchase.note.notAll")}</small>;
  const d = score.data;
  if (d === undefined) return <small>{" "}</small>;
  if (d.onTime.den === 0) return <small>{t("stores.purchase.note.new")}</small>;
  const lateShare = (d.onTime.den - d.onTime.num) / d.onTime.den;
  return <small className={lateShare > 0.3 ? "gd" : ""}>{t("stores.purchase.note.onTime", { on: d.onTime.num, of: d.onTime.den })}</small>;
}
