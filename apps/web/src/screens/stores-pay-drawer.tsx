import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { addBillToRun, keepHold, payingBill, releaseHold, runVendors, submitRun } from "../lib/paying-api";
import { SubmitButton } from "../components/submit-button";
import { StoresEmpty } from "../components/stores/stores-guide";
import {
  AuthoriseSheet, BookBill, GreyRows, Notice, RecordPayment, amount, btn, ddmmyyyy, field, gold, green, hint, input, istDay, money, primary, red, runLine, rupees2, useAct,
  useRefusal, word, wrap,
} from "./stores-pay-parts";
import type { TFunction } from "i18next";
import type { WirePayBill, WirePayBillDifference, WirePayBooked, WirePayHold, WirePayPayment, WirePayRun, WirePaySource, WirePayToBook, WirePayingDesk } from "@hmis/contracts";

/**
 * #1154 (R10) — THE PAYING DESK'S DRAWERS (the board's Paying artboard): one record, its facts and the act its step needs.
 * A bill: amount, whether it matches its PO and receipt (yes, or the difference in words), GST, TDS, the MSME date, the
 * bank details, each hold in one sentence, and Release hold / Keep on hold (a reason; a date to look again), Add to a run,
 * or the run that carries it. A delivery or service to book: Book bill. A run: send it to the owner, the owner's
 * Authorise, then each supplier's payment with its UTR. A payment: what was paid. Every act is S6a–S6c's intent.
 */

type T = TFunction;

function Shell({ title, pill, sub, children, foot, onClose, testId }: {
  title: string; pill?: React.ReactNode; sub?: React.ReactNode; children: React.ReactNode; foot?: React.ReactNode; onClose: () => void; testId: string;
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <aside className="sw-drawer sp-drawer" aria-label={title} data-testid={testId}>
      <div className="dh">
        <div className="top"><h2>{title}</h2><button type="button" className="x" aria-label={t("stores.pay.close")} onClick={onClose}>×</button></div>
        {pill}
        {sub !== undefined && <span className="sp-sub">{sub}</span>}
      </div>
      <div className="db sp-db">{children}</div>
      {foot !== undefined && foot !== null && <div className="df">{foot}</div>}
    </aside>
  );
}

const sourceWord = (t: T, s: WirePaySource | undefined): string | null => (s === undefined ? null : t(`stores.pay.source.${s}`));
/** "SH/2291 · PO 0042 · Stores": the parts that exist, in the board's order. */
export const subParts = (t: T, parts: (string | null | undefined)[]): string => parts.filter((x): x is string => x !== null && x !== undefined && x !== "").join(" · ");
export const poWord = (t: T, po: string | null | undefined): string | null => (po === null || po === undefined ? null : t("stores.pay.po", { no: po }));

/* ═══════════════════════════════ a bill ═══════════════════════════════ */

const qty = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));
export function differenceWords(t: T, d: WirePayBillDifference): string {
  switch (d.kind) {
    case "not_received": return t("stores.pay.match.not_received", { item: d.item, billed: qty(d.billed) });
    case "qty_over": return t("stores.pay.match.qty_over", { item: d.item, billed: qty(d.billed), expected: qty(d.expected) });
    case "qty_under": return t("stores.pay.match.qty_under", { item: d.item, billed: qty(d.billed), expected: qty(d.expected) });
    case "rate": return t("stores.pay.match.rate", { item: d.item, billed: amount(d.billed), expected: amount(d.expected) });
    case "gst_rate": return t("stores.pay.match.gst_rate", { item: d.item, billed: String(d.billed / 100), expected: String(d.expected / 100) });
    case "value": return t("stores.pay.match.value", { item: d.item, billed: amount(d.billed), expected: amount(d.expected) });
    case "not_billed": return t("stores.pay.match.not_billed", { item: d.item });
  }
}

/** The hold in one sentence: what stopped the bill, and what to do. */
export function whyWords(t: T, h: WirePayHold, bill: WirePayBill): string {
  if (h.kind === "pay_after_grn") {
    const q = bill.match.differences.filter((d) => d.kind === "qty_over" || d.kind === "not_received");
    if (q.length === 1) return t("stores.pay.why.pay_after_grnQty", { billed: qty(q[0]!.billed), expected: qty(q[0]!.expected) });
  }
  if (h.kind === "bank_cooling_off") return t("stores.pay.why.bank_cooling_off", { date: h.endsAt === null ? "—" : ddmmyyyy(istDay(h.endsAt)) });
  return t(`stores.pay.why.${h.kind}`);
}

const STATE_TONE: Record<string, React.CSSProperties> = { on_hold: gold, accepted: green, in_run: word, paid: green, difference: gold, booked: word, matched: word, cancelled: red };
const stateKey = (s: WirePayBill["status"]): string => (s === "on_hold" ? "onHold" : s === "accepted" ? "ready" : s === "in_run" ? "inRun" : s);

export function BillDrawer({ billId, desk, onClose, onRun }: { billId: string; desk: WirePayingDesk; onClose: () => void; onRun: (runId: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores-paying", "bill", billId], queryFn: () => payingBill(billId), retry: false });
  const refused = useRefusal();
  if (q.isPending) return <Shell title="…" onClose={onClose} testId="pay-bill-drawer"><GreyRows n={4} /></Shell>;
  if (q.isError) return <Shell title={t("stores.pay.title")} onClose={onClose} testId="pay-bill-drawer"><Notice n={{ text: refused(q.error), ok: false }} /></Shell>;
  const b = q.data;
  const open = b.holds.filter((h) => h.status === "open" || h.status === "kept");
  const pillText = `${t(`stores.pay.state.${stateKey(b.status)}`, { defaultValue: t(`stores.paying.status.${b.status}`) })}${open.length > 0 ? ` · ${t(`stores.paying.hold.${open[0]!.kind}`)}` : ""}`;
  return (
    <Shell title={`${b.vendorName} · ${b.vendorBillNo}`} onClose={onClose} testId="pay-bill-drawer"
      pill={<span style={{ ...(STATE_TONE[b.status] ?? word), alignSelf: "flex-start" }} data-testid="pay-bill-state">{pillText}</span>}
      sub={subParts(t, [b.billNo, poWord(t, b.poNo), sourceWord(t, b.source)])}
      foot={<BillActs bill={b} desk={desk} onRun={onRun} />}>
      <BillFacts bill={b} />
      {open.map((h) => (
        <div key={h.id} className="sp-why" data-testid={`pay-why-${h.kind}`}>
          <span>{whyWords(t, h, b)}</span>
          {h.kept !== null && <span className="sp-why-sub">{t("stores.pay.keptTill", { date: ddmmyyyy(h.kept.reviewOn), reason: h.kept.reason })}</span>}
        </div>
      ))}
    </Shell>
  );
}

function BillFacts({ bill: b }: { bill: WirePayBill }): React.ReactElement {
  const { t } = useTranslation();
  const diffs = b.match.differences;
  const match = b.match.ok ? <span style={{ color: "var(--green, #0e6b4e)" }}>{t("stores.pay.match.yes")}</span>
    : <span style={{ color: "#7a4c08" }}>{t("stores.pay.match.no", { what: diffs.slice(0, 2).map((d) => differenceWords(t, d)).join("; ") })}{diffs.length > 2 ? ` ${t("stores.pay.match.more", { count: diffs.length - 2 })}` : ""}</span>;
  const gst = b.gst.paise === 0 && b.gst.ratesBps.every((r) => r === 0) ? t("stores.pay.gstNone")
    : `${t("stores.pay.gst", { rates: b.gst.ratesBps.map((r) => `${String(r / 100)}%`).join(", "), amount: rupees2(b.gst.paise) })}${b.gst.reverseChargeLines > 0 ? ` · ${t("stores.pay.gstRc", { count: b.gst.reverseChargeLines })}` : ""}`;
  const tds = b.tds.paise !== null && b.tds.paise > 0 ? t("stores.pay.tds.deducted", { amount: rupees2(b.tds.paise) }) : b.tds.checked ? t("stores.pay.tds.none") : t("stores.pay.tds.notChecked");
  const due = b.dueDate === null ? null : ddmmyyyy(b.dueDate);
  const msme = b.msme ? (due === null ? t("stores.pay.msmeYes") : t("stores.pay.msmePayBy", { date: due })) : (due === null ? t("stores.pay.msmeNo") : t("stores.pay.msmeNoDue", { date: due }));
  const bank = b.bank.state === "checked" ? <span style={{ color: "var(--green, #0e6b4e)" }}>{t("stores.pay.bank.checked")}</span>
    : b.bank.state === "cooling_off" ? <span style={{ color: "#7a4c08" }}>{b.bank.until === null ? t("stores.pay.bank.coolingNoDate") : t("stores.pay.bank.cooling", { date: ddmmyyyy(istDay(b.bank.until)) })}</span>
    : <span style={{ color: "var(--red, #b23a30)" }}>{t("stores.pay.bank.missing")}</span>;
  return (
    <div className="sp-kv" data-testid="pay-bill-facts">
      <span>{t("stores.pay.kv.amount")}</span><span className="mo">{rupees2(b.totalPaise)}</span>
      {b.outstandingPaise !== b.totalPaise && b.status !== "paid" && <><span>{t("stores.pay.kv.toPay")}</span><span className="mo">{rupees2(b.outstandingPaise)}</span></>}
      <span>{t("stores.pay.kv.match")}</span>{match}
      {b.match.acceptedReason !== null && <><span>{t("stores.pay.kv.accepted")}</span><span style={wrap}>{b.match.acceptedReason}</span></>}
      <span>{t("stores.pay.kv.gst")}</span><span>{gst}</span>
      <span>{t("stores.pay.kv.tds")}</span><span>{tds}</span>
      <span>{t("stores.pay.kv.msme")}</span><span>{msme}</span>
      <span>{t("stores.pay.kv.bank")}</span>{bank}
    </div>
  );
}

function BillActs({ bill: b, desk, onRun }: { bill: WirePayBill; desk: WirePayingDesk; onRun: (runId: string) => void }): React.ReactElement | null {
  const { t } = useTranslation();
  const act = useAct();
  const [mode, setMode] = useState<"release" | "keep" | null>(null);
  const [reason, setReason] = useState("");
  const [reviewOn, setReviewOn] = useState("");
  const open = b.holds.filter((h) => h.status === "open" || h.status === "kept");
  const hold = open.find((h) => h.canRelease) ?? null;
  const draft = desk.runs.find((r) => r.status === "draft") ?? null;

  if (b.status === "on_hold") {
    if (hold === null) {
      const r = open[0]?.refusal ?? null;
      return r === null ? null : (
        <span style={{ fontWeight: 600 }} data-testid="pay-refusal">
          {t(`stores.paying.refusal.${r.code}`, { who: r.ask ?? t("stores.paying.owner"), date: r.on === null ? "" : ddmmyyyy(istDay(r.on)) })}
        </span>
      );
    }
    if (mode === null) {
      return (
        <>
          <Notice n={act.note} />
          <button type="button" style={primary} data-testid="pay-release" onClick={() => { setMode("release"); act.setNote(null); }}>{t("stores.pay.release")}</button>
          <button type="button" style={btn} data-testid="pay-keep" onClick={() => { setMode("keep"); act.setNote(null); }}>{t("stores.pay.keep")}</button>
        </>
      );
    }
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%" }} data-testid="pay-hold-form">
        <span style={{ fontSize: 13, color: "var(--dim, #5c6f66)" }}>{t(`stores.paying.hold.${hold.kind}`)}</span>
        <label style={field}>{t("stores.pay.reason")}
          <input style={input} value={reason} onChange={(e) => setReason(e.target.value)} />
          <span style={hint}>{t(mode === "release" ? "stores.pay.releaseHint" : "stores.pay.keepHint")}</span>
        </label>
        {mode === "keep" && (
          <label style={field}>{t("stores.pay.reviewOn")}
            <input style={input} type="date" value={reviewOn} onChange={(e) => setReviewOn(e.target.value)} />
          </label>
        )}
        <Notice n={act.note} />
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <SubmitButton plain type="button" style={primary} data-testid="pay-hold-save" disabled={act.busy || reason.trim() === "" || (mode === "keep" && reviewOn === "")} onClick={async () => {
            const ok = await act.run(() => (mode === "release" ? releaseHold(hold.id, reason.trim()) : keepHold(hold.id, reason.trim(), reviewOn)), t(mode === "release" ? "stores.pay.released" : "stores.pay.kept"));
            if (ok) { setMode(null); setReason(""); setReviewOn(""); }
          }}>{t(mode === "release" ? "stores.pay.release" : "stores.pay.keep")}</SubmitButton>
          <button type="button" style={btn} onClick={() => { setMode(null); act.setNote(null); }}>{t("stores.pay.cancel")}</button>
        </div>
      </div>
    );
  }
  if (b.status === "accepted") {
    if (!desk.can.prepare) return <><Notice n={act.note} /><span style={hint}>{t("stores.pay.readyNotYours")}</span></>;
    return (
      <>
        <Notice n={act.note} />
        <SubmitButton plain type="button" style={primary} data-testid="pay-add-run" disabled={act.busy} onClick={async () => {
          let no = "";
          await act.run(async () => { no = (await addBillToRun(b.billId, b.outstandingPaise, draft?.id ?? null)).runNo; }, t("stores.pay.addedToRun", { no: "" }));
          if (no !== "") act.setNote({ text: t("stores.pay.addedToRun", { no }), ok: true });
        }}>{draft === null ? t("stores.pay.addToNewRun") : t("stores.pay.addToRun", { no: draft.runNo })}</SubmitButton>
      </>
    );
  }
  if (b.status === "in_run" && b.run !== null) {
    const run = b.run;
    return (
      <>
        <Notice n={act.note} />
        <span style={{ flex: "1 1 200px" }}>{t("stores.pay.onRun", { no: run.runNo, state: t(`stores.pay.state.${run.status}`) })}</span>
        <button type="button" style={btn} data-testid="pay-open-run" onClick={() => onRun(run.id)}>{t("stores.pay.openRun")}</button>
      </>
    );
  }
  if (b.status === "difference") return <span style={hint}>{t("stores.pay.differenceWait")}</span>;
  return null;
}

/* ═══════════════════════════════ a delivery or a service to book ═══════════════════════════════ */

export function DocDrawer({ doc, can, onClose, onBill }: { doc: WirePayToBook; can: boolean; onClose: () => void; onBill: (billId: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const [booked, setBooked] = useState<WirePayBooked | null>(null);
  const outcome = booked === null ? null
    : booked.status === "accepted" ? t("stores.pay.booked.accepted")
    : booked.status === "on_hold" ? t("stores.pay.booked.on_hold", { why: booked.holds.map((k) => t(`stores.paying.hold.${k}`)).join(", ") })
    : booked.status === "difference" ? t("stores.pay.booked.difference") : t("stores.pay.booked.other");
  return (
    <Shell title={`${doc.vendorName} · ${doc.invoiceNo ?? doc.no}`} onClose={onClose} testId="pay-doc-drawer"
      pill={<span style={{ ...(booked === null ? word : green), alignSelf: "flex-start" }}>{booked === null ? t("stores.pay.state.toBook") : t("stores.pay.state.booked")}</span>}
      sub={subParts(t, [doc.no, poWord(t, doc.poNo), sourceWord(t, doc.source), t("stores.pay.receivedOn", { date: ddmmyyyy(istDay(doc.at)) })])}
      foot={booked === null ? undefined : <button type="button" style={primary} data-testid="pay-open-bill" onClick={() => onBill(booked.billId)}>{t("stores.pay.openBill")}</button>}>
      {booked !== null ? <Notice n={{ text: outcome!, ok: booked.status !== "difference" }} />
        : can ? <BookBill doc={doc} onBooked={setBooked} />
        : <span style={hint}>{t("stores.pay.bookNotYours")}</span>}
    </Shell>
  );
}

/** "+ Book a bill": which delivery or service is the paper for? */
export function NewBillDrawer({ docs, onPick, onClose }: { docs: WirePayToBook[]; onPick: (d: WirePayToBook) => void; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = docs.filter((d) => needle === "" || [d.vendorName, d.no, d.poNo, d.invoiceNo].some((x) => x != null && x.toLowerCase().includes(needle)));
  return (
    <Shell title={t("stores.pay.bookTitle")} onClose={onClose} testId="pay-new-drawer">
      <label style={field}>{t("stores.pay.bookPick")}
        <input style={input} value={q} placeholder={t("stores.pay.bookFind")} onChange={(e) => setQ(e.target.value)} data-testid="pay-new-find" />
      </label>
      {docs.length === 0 ? <StoresEmpty text={t("stores.pay.bookNone")} hint={t("stores.pay.bookNoneHint")} />
        : shown.length === 0 ? <StoresEmpty text={t("stores.pay.noMatch")} />
        : (
          <div className="sp-picks">
            {shown.map((d) => (
              <button key={`${d.kind}:${d.id}`} type="button" className="sp-pick" data-testid={`pay-pick-${d.id}`} onClick={() => onPick(d)}>
                <b>{d.vendorName}</b>
                <span className="sp-sub">{subParts(t, [d.invoiceNo ?? d.no, poWord(t, d.poNo), sourceWord(t, d.source)])}</span>
                <span className="sp-sub">{t("stores.pay.receivedOn", { date: ddmmyyyy(istDay(d.at)) })}</span>
              </button>
            ))}
          </div>
        )}
    </Shell>
  );
}

/* ═══════════════════════════════ a payment run ═══════════════════════════════ */

const RUN_TONE: Record<WirePayRun["status"], React.CSSProperties> = { draft: word, pending_authorisation: gold, authorised: green, completed: green, cancelled: red };

export function RunDrawer({ run, desk, onClose }: { run: WirePayRun; desk: WirePayingDesk; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const act = useAct();
  const paid = desk.payments.filter((p) => p.runNo === run.runNo);
  return (
    <Shell title={t("stores.pay.runTitle", { no: run.runNo })} onClose={onClose} testId="pay-run-drawer"
      pill={<span style={{ ...RUN_TONE[run.status], alignSelf: "flex-start" }} data-testid="pay-run-state">{t(`stores.pay.state.${run.status}`)}</span>}
      sub={runLine(t, run)}
      foot={run.status === "draft" && desk.can.prepare ? (
        <>
          <Notice n={act.note} />
          <SubmitButton plain type="button" style={primary} data-testid="pay-run-send" disabled={act.busy} onClick={async () => { await act.run(() => submitRun(run.id), t("stores.paying.submitted")); }}>
            {t("stores.pay.sendToOwner")}
          </SubmitButton>
        </>
      ) : undefined}>
      {run.status === "draft" && <span style={hint}>{t("stores.pay.draftHint")}</span>}
      {run.status === "draft" && desk.can.book && <RunSuppliers runId={run.id} />}
      {run.status === "pending_authorisation" && <span style={hint}>{t("stores.pay.waitingOwner")}</span>}
      {run.status === "pending_authorisation" && <AuthoriseSheet id={run.id} compact />}
      {run.status === "authorised" && (desk.can.record ? <RecordPayment run={run} bare /> : <span style={hint}>{t("stores.pay.recordNotYours")}</span>)}
      {paid.length > 0 && (
        <section style={{ display: "flex", flexDirection: "column" }}>
          <h3 className="sp-tag">{t("stores.pay.paidOnRun")}</h3>
          {paid.map((p) => <PaidLine key={p.id} p={p} />)}
        </section>
      )}
    </Shell>
  );
}

function RunSuppliers({ runId }: { runId: string }): React.ReactElement | null {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores-paying", "run-vendors", runId], queryFn: () => runVendors(runId), retry: false });
  if (q.isPending) return <GreyRows n={2} />;
  if (q.isError) return null;
  return (
    <section style={{ display: "flex", flexDirection: "column" }} data-testid="pay-run-suppliers">
      <h3 className="sp-tag">{t("stores.pay.suppliers")}</h3>
      {q.data.map((v) => (
        <div key={v.vendorId} className="sp-line"><span style={wrap}>{v.vendorName}{v.msme ? ` · ${t("stores.paying.msme")}` : ""}</span><span className="mo">{money(v.payPaise)}</span></div>
      ))}
    </section>
  );
}

function PaidLine({ p }: { p: WirePayPayment }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div className="sp-line">
      <span style={wrap}>{p.vendorName}<span className="sp-sub" style={{ display: "block" }}>{subParts(t, [p.paymentNo, t(`stores.paying.modes.${p.mode}`), p.reference])}</span></span>
      <span className="mo">{money(p.amountPaise)}</span>
    </div>
  );
}

/* ═══════════════════════════════ a payment ═══════════════════════════════ */

export function PaymentDrawer({ payment: p, onClose }: { payment: WirePayPayment; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <Shell title={`${p.vendorName} · ${p.paymentNo}`} onClose={onClose} testId="pay-payment-drawer"
      pill={<span style={{ ...green, alignSelf: "flex-start" }}>{t("stores.pay.state.paid")}</span>}>
      <div className="sp-kv">
        <span>{t("stores.pay.kv.amountPaid")}</span><span className="mo">{rupees2(p.amountPaise)}</span>
        <span>{t("stores.pay.kv.paidOn")}</span><span>{ddmmyyyy(p.paidOn)}</span>
        <span>{t("stores.pay.mode")}</span><span>{t(`stores.paying.modes.${p.mode}`)}</span>
        <span>{t("stores.pay.utr")}</span><span className="mo" style={wrap}>{p.reference ?? "—"}</span>
        <span>{t("stores.pay.kv.run")}</span><span className="mo">{p.runNo}</span>
      </div>
    </Shell>
  );
}
