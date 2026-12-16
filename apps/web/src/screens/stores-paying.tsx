import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  billHolds, draftRun, holdsDryRun, keepHold, msmeDryRun, payablesByGroup, payingDesk, releaseHold, setPayingSwitch, submitRun, tdsDryRun,
} from "../lib/paying-api";
import { dateLocale } from "../lib/date-locale";
import { AuditFlags, MsmeObjections, MsmeReport, TallyLedgers, TaxTab } from "./stores-paying-tax";
import { AuthoriseSheet, BookBill, GreyRows, Notice, RecordPayment, btn, card, cut, gold, green, money, primary, red, row, runLine, useAct, word, wrap, input, field } from "./stores-pay-parts";
import "./stores.css";
import type { WirePayDue, WirePayHold, WirePayRun, WirePayToBook, WirePayingDesk } from "@hmis/contracts";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresTitleRow } from "../components/stores/stores-guide";

/**
 * STORES S6a (#1116, spec "## Screens") — `/stores/pay`, THE PAYING DESK (16:9, fits 1366 × 768) and, from a notice, the
 * owner's PHONE SHEET that authorises one run (`?run=`) in one tap at 390 px, and a bill's hold cards (`?bill=`).
 *
 * Tabs (one primary each): To book (Book bill: only the supplier's number and date are typed; the lines are prefilled from
 * the GRN or the service entry), Holds (hold cards: the rule as words, the documents behind it, Release with a reason or
 * Keep with a reason and a review date; a refusal names who to ask), Due (MSME bills due in ≤ 5 days on top with "Due
 * soon"; "Overdue" and "Interest accrues" past the date), Runs (Draft run; Submit; the owner's line), Payments (Record
 * payment: mode and UTR), Exports (payables by item group and by department, Download). The owner's switches sit under
 * the tabs: each Off / On, "See what changes" (the dry run) before "Switch on". Every status is a word; loading is grey
 * rows with no text; empty is "Nothing here".
 *
 * S6b (#1116): Book bill proposes per Stores or service line the GST credit mark (Eligible / Not available / Shared) and
 * Reverse charge, which the officer confirms; it takes the IRN, and says "IRN missing" for a supplier declared for
 * e-invoicing whose bill claims credit, and "TDS not checked" while no CA-signed TDS table exists. The owner's MSME
 * 15-day rule and TDS on goods switches work like the pharmacy-holds one (see what changes, then switch on).
 *
 * S6c (#1116): a Tax button beside the six tabs (the CA's TDS and GST-credit tables: in force, drafts, "Record signature"; certificates),
 * the Tally ledger names under Exports, MSME objections and the half-yearly MSME dues report under Due, and `?flags=1`, the
 * auditor's flags (`stores-paying-tax.tsx`).
 *
 * #1154 (R10): `/stores/pay` is now the board's Paying desk (`stores-pay.tsx`: one list, chips, a drawer per bill). This
 * desk BY STEP is one of its views ("Paying desk by step", under More) and keeps the six names spec #1116's locked D9 reads;
 * `StoresPaying` is that desk framed on its own, as D9 and D10 render it. Its pieces wear the house look and are shared with
 * the board's desk (`stores-pay-parts.tsx`).
 */
type Tab = "toBook" | "holds" | "due" | "runs" | "payments" | "exports" | "tax";
const TABS: Tab[] = ["toBook", "holds", "due", "runs", "payments", "exports"];
/** S6c (#1116): "Tax" holds the CA's tables and the certificates (the accounts officer's) — beside the spec's six tabs, not one of them. */
const ALL_TABS: Tab[] = [...TABS, "tax"];

const page: React.CSSProperties = {
  maxWidth: "100%", overflowX: "hidden", boxSizing: "border-box", padding: "16px 20px 24px", display: "flex", flexDirection: "column", gap: 12,
  background: "var(--paper, #f4f7f4)", minHeight: "100%",
};
/** The tabs wear the house's chips (pill, ink when chosen). */
const chip: React.CSSProperties = { ...btn, minHeight: 40, borderRadius: 999, fontWeight: 400 };
const chipOn: React.CSSProperties = { ...chip, background: "var(--ink, #132420)", borderColor: "var(--ink, #132420)", color: "#fff" };

const Empty = (): React.ReactElement => { const { t } = useTranslation(); return <StoresEmpty text={t("stores.paying.empty")} hint={t("stores.paying.emptyHint")} />; };

export const StoresPaying = withStoresDock(function StoresPaying(): React.ReactElement {
  const search = useSearch({ strict: false }) as { run?: string; bill?: string; tab?: string; flags?: string | number };
  // S6c (#1116): the auditor's flags (the materials head's and the stores auditor's; the owner's monthly list), from the notice.
  if (search.flags !== undefined) return <AuditFlags />;
  if (search.run !== undefined) return <div className="stores-ui" data-testid="stores-paying" style={page}><AuthoriseSheet id={search.run} /></div>;
  if (search.bill !== undefined) return <div className="stores-ui" data-testid="stores-paying" style={page}><BillHolds billId={search.bill} /></div>;
  return <div className="stores-ui" data-testid="stores-paying" style={page}><PayingBySteps tab={search.tab} /></div>;
});

/** The desk by step: the six tabs spec #1116 D9 names (and Tax beside them). The board's desk shows it under More. */
export function PayingBySteps({ tab: initial, titled = true }: { tab?: string | undefined; titled?: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>(ALL_TABS.includes(initial as Tab) ? (initial as Tab) : "toBook");
  return (
    <>
      {titled && <StoresTitleRow screen="pay"><h1 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>{t("stores.paying.title")}</h1></StoresTitleRow>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <div role="tablist" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {TABS.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} style={tab === k ? chipOn : chip} onClick={() => setTab(k)}>{t(`stores.paying.tab.${k}`)}</button>
          ))}
        </div>
        <button type="button" aria-pressed={tab === "tax"} style={tab === "tax" ? chipOn : chip} onClick={() => setTab("tax")}>{t("stores.paying.tab.tax")}</button>
      </div>
      <Desk tab={tab} />
    </>
  );
}
function Desk({ tab }: { tab: Tab }): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores-paying", "desk"], queryFn: payingDesk });
  if (q.isPending) return <GreyRows />;
  if (q.isError) return <Notice n={{ text: t("stores.paying.notYours"), ok: false }} />;
  const d: WirePayingDesk = q.data;
  return (
    <>
      {tab === "toBook" && <ToBook rows={d.toBook} can={d.can.book} />}
      {tab === "holds" && (d.holds.length === 0 ? <Empty /> : <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 340px), 1fr))" }}>{d.holds.map((h) => <HoldCard key={h.id} h={h} />)}</div>)}
      {tab === "due" && <Due rows={d.due} />}
      {tab === "due" && <MsmeObjections docs={d.toBook} />}
      {tab === "due" && <MsmeReport />}
      {tab === "runs" && <Runs runs={d.runs} desk={d} />}
      {tab === "payments" && <Payments desk={d} />}
      {tab === "exports" && <Exports />}
      {tab === "exports" && d.can.export && <TallyLedgers />}
      {tab === "tax" && <TaxTab />}
      {d.can.owner && <Settings desk={d} />}
    </>
  );
}

/* ─────────────── To book ─────────────── */

function ToBook({ rows, can }: { rows: WirePayToBook[]; can: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  if (rows.length === 0) return <Empty />;
  return (
    <div>
      {rows.map((r) => (
        <div key={`${r.kind}:${r.id}`}>
          <div style={row} data-testid={`book-row-${r.id}`}>
            <span style={word}>{t(`stores.paying.${r.kind}`)}</span>
            <strong>{r.no}</strong>
            <span style={{ ...wrap, flex: "1 1 160px" }}>{r.vendorName}</span>
            {r.poNo !== null && <span>{r.poNo}</span>}
            <span>{new Date(r.at).toLocaleDateString(dateLocale())}</span>
            {can && <button type="button" style={primary} onClick={() => setOpen(open === r.id ? null : r.id)}>{t("stores.paying.bookBill")}</button>}
          </div>
          {open === r.id && <div style={{ ...card, margin: "6px 0" }}><BookBill doc={r} onBooked={(b) => { if (b.status === "accepted") setOpen(null); }} /></div>}
        </div>
      ))}
    </div>
  );
}

/* ─────────────── Holds ─────────────── */

function HoldCard({ h }: { h: WirePayHold }): React.ReactElement {
  const { t } = useTranslation();
  const act = useAct();
  const [mode, setMode] = useState<"release" | "keep" | null>(null);
  const [reason, setReason] = useState("");
  const [reviewOn, setReviewOn] = useState("");
  const refusal = h.refusal;
  const refusalText = refusal === null ? null : t(`stores.paying.refusal.${refusal.code}`, {
    who: refusal.ask ?? t("stores.paying.owner"), date: refusal.on === null ? "" : new Date(refusal.on).toLocaleDateString(dateLocale()),
  });
  const closed = h.status === "released" || h.status === "ended";
  return (
    <div style={card} data-testid={`hold-${h.id}`}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <strong>{t(`stores.paying.hold.${h.kind}`)}</strong>
        <span style={h.status === "open" ? gold : word}>{t(`stores.paying.holdStatus.${h.status}`)}</span>
        {h.msme && <span style={word}>{t("stores.paying.msme")}</span>}
      </div>
      <span style={wrap}>{h.vendorName}</span>
      <div style={row}><span>{h.billNo}</span><span style={{ marginLeft: "auto" }}>{money(h.totalPaise)}</span></div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {h.evidence.map((e) => <span key={`${e.type}:${e.id}`} style={{ ...word, fontWeight: 400 }}>{e.no === "" ? t(`stores.paying.doc.${e.type}`, { defaultValue: e.type }) : e.no}</span>)}
      </div>
      {h.kept !== null && <span>{t("stores.paying.keptTill", { date: new Date(`${h.kept.reviewOn}T00:00:00`).toLocaleDateString(dateLocale()) })} · {h.kept.reason}</span>}
      <Notice n={act.note} />
      {!closed && refusalText !== null && <span style={{ fontWeight: 600 }}>{refusalText}</span>}
      {!closed && h.canRelease && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" style={primary} onClick={() => setMode("release")}>{t("stores.paying.release")}</button>
          <button type="button" style={btn} onClick={() => setMode("keep")}>{t("stores.paying.keep")}</button>
        </div>
      )}
      {!closed && mode !== null && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label style={{ ...field, flex: "1 1 180px" }}>{t("stores.paying.reason")}
            <input style={input} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          {mode === "keep" && <label style={field}>{t("stores.paying.reviewOn")}
            <input style={input} type="date" value={reviewOn} onChange={(e) => setReviewOn(e.target.value)} /></label>}
          <button type="button" style={primary} disabled={act.busy || reason.trim() === "" || (mode === "keep" && reviewOn === "")} onClick={() => void act.run(
            () => (mode === "release" ? releaseHold(h.id, reason) : keepHold(h.id, reason, reviewOn)), t(mode === "release" ? "stores.paying.released" : "stores.paying.kept"),
          )}>{t("stores.paying.save")}</button>
        </div>
      )}
    </div>
  );
}

function BillHolds({ billId }: { billId: string }): React.ReactElement {
  const q = useQuery({ queryKey: ["stores-paying", "holds", billId], queryFn: () => billHolds(billId) });
  if (q.isPending) return <GreyRows />;
  if (q.isError) return <Notice n={{ text: "—", ok: false }} />;
  return q.data.length === 0 ? <Empty /> : <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{q.data.map((h) => <HoldCard key={h.id} h={h} />)}</div>;
}

/* ─────────────── Due ─────────────── */

function Due({ rows }: { rows: WirePayDue[] }): React.ReactElement {
  const { t } = useTranslation();
  if (rows.length === 0) return <Empty />;
  // MSME bills due in ≤ 5 days sit on top; the rest keep the desk's order (due date).
  const top = (r: WirePayDue): number => (r.msme && r.dueWord === "due_soon" ? 0 : 1);
  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => top(a.r) - top(b.r) || a.i - b.i).map((x) => x.r);
  return (
    <div>
      {sorted.map((r) => (
        <div key={r.billId} style={row} data-testid={`due-row-${r.billId}`}>
          {r.dueWord !== null && <span style={r.dueWord === "overdue" ? red : gold}>{t(`stores.paying.due.${r.dueWord}`)}</span>}
          {r.dueWord === "overdue" && r.msme && <span style={red}>{t("stores.paying.due.interest")}</span>}
          {r.msme && <span style={word}>{t("stores.paying.msme")}</span>}
          <strong>{r.billNo}</strong>
          <span style={{ ...wrap, flex: "1 1 160px" }}>{r.vendorName}</span>
          <span>{new Date(`${r.dueDate}T00:00:00`).toLocaleDateString(dateLocale())}</span>
          <span>{money(r.outstandingPaise)}</span>
          <span style={word}>{t(`stores.paying.status.${r.status}`)}</span>
        </div>
      ))}
    </div>
  );
}

/* ─────────────── Runs ─────────────── */

function Runs({ runs, desk }: { runs: WirePayRun[]; desk: WirePayingDesk }): React.ReactElement {
  const { t } = useTranslation();
  const act = useAct();
  return (
    <div>
      <Notice n={act.note} />
      {desk.can.prepare && <button type="button" style={primary} disabled={act.busy} onClick={() => void act.run(() => draftRun(), t("stores.paying.drafted"))}>{t("stores.paying.draftRun")}</button>}
      {runs.length === 0 ? <Empty /> : runs.map((r) => (
        <div key={r.id} style={row} data-testid={`run-row-${r.id}`}>
          <strong>{r.runNo}</strong>
          <span style={word}>{t(`stores.paying.runStatus.${r.status}`)}</span>
          <span style={{ ...cut, flex: "1 1 200px" }}>{runLine(t, r)}</span>
          {r.status === "draft" && desk.can.prepare && (
            <button type="button" style={btn} disabled={act.busy} onClick={() => void act.run(() => submitRun(r.id), t("stores.paying.submitted"))}>{t("stores.paying.submit")}</button>
          )}
        </div>
      ))}
    </div>
  );
}

/* ─────────────── Payments ─────────────── */

function Payments({ desk }: { desk: WirePayingDesk }): React.ReactElement {
  const { t } = useTranslation();
  const authorised = desk.runs.filter((r) => r.status === "authorised");
  return (
    <div>
      {desk.can.record && authorised.map((r) => <RecordPayment key={r.id} run={r} />)}
      {desk.payments.length === 0 ? <Empty /> : desk.payments.map((p) => (
        <div key={p.id} style={row}>
          <strong>{p.paymentNo}</strong>
          <span>{p.runNo}</span>
          <span style={{ ...cut, flex: "1 1 160px" }}>{p.vendorName}</span>
          <span style={word}>{t(`stores.paying.modes.${p.mode}`)}</span>
          <span>{p.reference ?? ""}</span>
          <span>{money(p.amountPaise)}</span>
          <span style={green}>{t("stores.paying.status.paid")}</span>
        </div>
      ))}
    </div>
  );
}

/* ─────────────── Exports ─────────────── */

export function Exports(): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores-paying", "by-group"], queryFn: payablesByGroup });
  if (q.isPending) return <GreyRows />;
  if (q.isError) return <Notice n={{ text: t("stores.paying.notYours"), ok: false }} />;
  const d = q.data;
  const csv = (): void => {
    const lines = ["kind,code,name,paise", ...d.byGroup.map((g) => `group,${g.group},"${g.name}",${String(g.paise)}`), ...d.byDepartment.map((x) => `department,${x.costCentre},"${x.name}",${String(x.paise)}`)];
    const a = document.createElement("a");
    a.href = `data:text/csv;charset=utf-8,${encodeURIComponent(`${lines.join("\n")}\n`)}`;
    a.download = `payables-${d.asOf}.csv`;
    a.click();
  };
  const block = (title: string, rows: { k: string; name: string; paise: number }[]): React.ReactElement => (
    <div style={{ flex: "1 1 300px", minWidth: 0 }}>
      <strong>{title}</strong>
      {rows.length === 0 ? <Empty /> : rows.map((r) => <div key={r.k} style={row}><span style={{ ...cut, flex: "1 1 120px" }}>{r.name}</span><span>{money(r.paise)}</span></div>)}
    </div>
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span>{t("stores.paying.total")} {money(d.totalPaise)}</span>
        <button type="button" style={primary} onClick={csv}>{t("stores.paying.download")}</button>
      </div>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        {block(t("stores.paying.byGroup"), d.byGroup.map((g) => ({ k: g.group, name: g.group === "drugs" ? t("stores.paying.drugs") : g.name, paise: g.paise })))}
        {block(t("stores.paying.byDept"), d.byDepartment.map((x) => ({ k: x.costCentre, name: `${x.costCentre} · ${x.name}`, paise: x.paise })))}
      </div>
    </div>
  );
}

/* ─────────────── Settings (the owner's) ─────────────── */

type DryRow = { id: string; no: string; vendor: string; paise: number | null; words: string[] };
type SwitchKey = "holds" | "msme" | "tds";

export function Settings({ desk }: { desk: WirePayingDesk }): React.ReactElement {
  const { t } = useTranslation();
  const act = useAct();
  const [dry, setDry] = useState<{ key: SwitchKey; at: string; rows: DryRow[] } | null>(null);
  const s = desk.settings;
  const onOff = (on: boolean): React.ReactElement => <span style={word}>{t(on ? "stores.paying.settings.on" : "stores.paying.settings.off")}</span>;
  const day = (d: string): string => new Date(`${d}T00:00:00`).toLocaleDateString(dateLocale());
  const see = async (key: SwitchKey): Promise<void> => {
    if (key === "holds") { const r = await holdsDryRun(); setDry({ key, at: r.at, rows: r.bills.map((b) => ({ id: b.billId, no: b.billNo, vendor: b.vendorName, paise: b.totalPaise, words: b.kinds.map((k) => t(`stores.paying.hold.${k}`)) })) }); }
    if (key === "msme") { const r = await msmeDryRun(); setDry({ key, at: r.at, rows: r.bills.map((b) => ({ id: b.billId, no: b.billNo, vendor: b.vendorName, paise: null, words: [`${day(b.dueDate)} → ${day(b.actDueDate)}`] })) }); }
    if (key === "tds") { const r = await tdsDryRun(); setDry({ key, at: r.at, rows: r.bills.map((b) => ({ id: b.billId, no: b.billNo, vendor: b.vendorName, paise: b.tdsPaise, words: ["TDS"] })) }); }
  };
  const rows: { key: SwitchKey; label: string; on: boolean; body: (on: boolean, at: string) => Parameters<typeof setPayingSwitch>[0] }[] = [
    { key: "holds", label: t("stores.paying.settings.holdsPharmacy"), on: s.holdsCoverPharmacy, body: (on, at) => ({ holdsCoverPharmacy: on, dryRunAt: at }) },
    { key: "msme", label: t("stores.paying.settings.msme"), on: s.msmeRule === "act", body: (on, at) => ({ msmeRule: on ? "act" : "as_today", dryRunAt: at }) },
    { key: "tds", label: t("stores.paying.settings.tdsGoods"), on: s.tdsGoods === true, body: (on, at) => ({ tdsGoods: on, dryRunAt: at }) },
  ];
  return (
    <section style={{ ...card, marginTop: 12 }} data-testid="paying-settings">
      <strong>{t("stores.paying.settings.title")}</strong>
      <Notice n={act.note} />
      {rows.map((r) => (
        <div key={r.key}>
          <div style={row} data-testid={`switch-${r.key}`}>
            <span style={{ flex: "1 1 200px" }}>{r.label}</span>
            {onOff(r.on)}
            <button type="button" style={btn} disabled={act.busy} onClick={() => void act.run(() => see(r.key), t("stores.paying.settings.seen"))}>{t("stores.paying.settings.see")}</button>
            {dry !== null && dry.key === r.key && (
              <button type="button" style={primary} disabled={act.busy} onClick={() => void act.run(async () => { await setPayingSwitch(r.body(!r.on, dry.at)); setDry(null); }, t("stores.paying.settings.saved"))}>
                {t(r.on ? "stores.paying.settings.switchOff" : "stores.paying.settings.switchOn")}
              </button>
            )}
          </div>
          {dry !== null && dry.key === r.key && (dry.rows.length === 0 ? <span>{t("stores.paying.settings.nothing")}</span> : dry.rows.map((b) => (
            <div key={b.id} style={row}><span>{b.no}</span><span style={{ ...wrap, flex: "1 1 120px" }}>{b.vendor}</span>{b.paise !== null && <span>{money(b.paise)}</span>}
              {b.words.map((w) => <span key={w} style={word}>{w}</span>)}</div>
          )))}
        </div>
      ))}
    </section>
  );
}
