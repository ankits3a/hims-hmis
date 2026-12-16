import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api";
import { bookBill, bookDraft, decideRun, recordPayment, runToAuthorise, runVendors } from "../lib/paying-api";
import { storesErrorCode } from "../lib/stores-api";
import { SubmitButton } from "../components/submit-button";
import type { WireGstCredit, WirePayBookDraft, WirePayBooked, WirePayRun, WirePayToBook, WireRunToAuthorise } from "@hmis/contracts";

/**
 * #1154 (R10) — THE PAYING DESK'S SHARED PIECES, in the house look (paper and pine): the owner's phone sheet that authorises
 * a run (spec #1116 D10, locked), recording a payment with its UTR (decision 0102's reference check is the server's and
 * stays), booking a bill from a delivery or a service (Stores lines and pharmacy lines under their own headings, labels
 * above every box), the act runner and its one outcome line. The board's desk (`stores-pay.tsx`) and the desk by step
 * (`stores-paying.tsx`, spec #1116 D9) both draw them, so neither can drift from the other. Every act is S6a–S6c's intent,
 * unchanged.
 */

/* ── the house's buttons and pills (paper and pine; inline, so a `.pp` reset cannot strip them) ── */
export const btn: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", justifyContent: "center", minHeight: 44, padding: "0 14px", borderRadius: 6, border: "1px solid var(--line, #dfe7e1)",
  background: "var(--card, #fff)", color: "var(--ink, #132420)",
  fontWeight: 500, flexShrink: 0, cursor: "pointer",
};
export const primary: React.CSSProperties = { ...btn, background: "var(--green, #0e6b4e)", borderColor: "var(--green, #0e6b4e)", color: "#fff", fontWeight: 600 };
export const word: React.CSSProperties = {
  flexShrink: 0, fontWeight: 600, padding: "3px 10px", borderRadius: 999, background: "var(--wash, #eef3ef)", color: "var(--dim, #5c6f66)", fontSize: 12, whiteSpace: "nowrap",
};
export const gold: React.CSSProperties = { ...word, background: "rgba(221, 143, 28, .12)", color: "#7a4c08" };
export const red: React.CSSProperties = { ...word, background: "var(--red-soft, rgba(178, 58, 48, .08))", color: "var(--red, #b23a30)" };
export const green: React.CSSProperties = { ...word, background: "rgba(14, 107, 78, .08)", color: "var(--green, #0e6b4e)" };
export const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "8px 0", borderBottom: "1px solid var(--line2, #ecf1ed)", minWidth: 0 };
export const cut: React.CSSProperties = { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
export const wrap: React.CSSProperties = { minWidth: 0, overflowWrap: "anywhere" };
export const input: React.CSSProperties = { minHeight: 44, minWidth: 0, boxSizing: "border-box", maxWidth: "100%" };
export const card: React.CSSProperties = {
  border: "1px solid var(--line, #dfe7e1)", borderRadius: 8, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8, minWidth: 0, background: "var(--card, #fff)",
};
/** A label above its box (the house rule): the words, then the field. */
export const field: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 5, fontSize: 13, fontWeight: 600, minWidth: 0 };
export const hint: React.CSSProperties = { fontSize: 12, fontWeight: 400, color: "var(--dim, #5c6f66)" };

/** "₹2,80,000" (whole rupees) or "₹2,379.66": the desk's one money format (spec #1116 D10 reads it). */
export const money = (paise: number): string => `₹${(paise / 100).toLocaleString("en-IN", paise % 100 === 0 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "₹ 15,600.00": a bill's amount in its drawer, to the paisa (the board's drawer). */
export const rupees2 = (paise: number): string => `₹ ${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "15,600": the list's AMOUNT ₹ column (paise only when there are any). */
export const amount = (paise: number): string => (paise / 100).toLocaleString("en-IN", paise % 100 === 0 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "21-01-2027": the board's day. */
export const ddmmyyyy = (iso: string): string => { const [y, m, d] = iso.slice(0, 10).split("-"); return `${d ?? ""}-${m ?? ""}-${y ?? ""}`; };
export const istDay = (iso: string): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(iso));
export const today = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const rupeesToPaise = (s: string): number => Math.round(Number(s) * 100);

export function GreyRows({ n = 3 }: { n?: number }): React.ReactElement {
  return <div aria-busy="true">{Array.from({ length: n }, (_, i) => <div key={i} aria-hidden="true" style={{ height: 44, background: "var(--line2, #ecf1ed)", borderRadius: 6, marginBottom: 6 }} />)}</div>;
}

/** The one outcome line of an act: pine for done, red for a refusal (a word, never colour alone). */
export function Notice({ n }: { n: { text: string; ok: boolean } | null }): React.ReactElement | null {
  if (n === null) return null;
  return (
    <p role="status" data-tone={n.ok ? "ok" : "refused"} style={{
      margin: 0, fontWeight: 600, fontSize: 14, padding: "8px 12px", borderRadius: 6, color: n.ok ? "var(--green, #0e6b4e)" : "var(--red, #b23a30)",
      border: `1px solid ${n.ok ? "var(--green-line, rgba(14, 107, 78, .35))" : "var(--red-line, rgba(178, 58, 48, .4))"}`,
      background: n.ok ? "var(--green-soft, rgba(14, 107, 78, .08))" : "var(--red-soft, rgba(178, 58, 48, .08))",
    }}>{n.text}</p>
  );
}

/** A refusal in words: the desk's own (`stores.pay.err.*`), else Stores' (`stores.err.*`), else "Could not save". */
export function useRefusal(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    if (!(e instanceof ApiError)) return t("stores.ticket.offline");
    const code = storesErrorCode(e);
    if (code === null) return t("stores.err.failed");
    return t(`stores.pay.err.${code}`, { defaultValue: t(`stores.err.${code}`, { defaultValue: t("stores.err.failed") }) });
  };
}

export function useAct(): { busy: boolean; note: { text: string; ok: boolean } | null; setNote: (n: { text: string; ok: boolean } | null) => void; run: (f: () => Promise<unknown>, done: string) => Promise<boolean> } {
  const qc = useQueryClient();
  const refused = useRefusal();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  return {
    busy, note, setNote,
    run: async (f, done) => {
      setBusy(true);
      try { await f(); setNote({ text: done, ok: true }); await qc.invalidateQueries({ queryKey: ["stores-paying"] }); return true; }
      catch (e) { setNote({ text: refused(e), ok: false }); return false; }
      finally { setBusy(false); }
    },
  };
}

export function runLine(t: (k: string, o?: Record<string, unknown>) => string, r: { totalPaise: number; bills: number; msme: number; heldOut: number }): string {
  return [money(r.totalPaise), t("stores.paying.bills", { count: r.bills }), t("stores.paying.msmeCount", { count: r.msme }), t("stores.paying.heldOut", { count: r.heldOut })].join(" · ");
}

/* ─────────────── the owner's phone sheet: one run, Authorise in one tap (spec #1116 D10) ─────────────── */

/** `compact`: inside the run's drawer, whose header already names the run, its line and its state — only the decision is drawn. */
export function AuthoriseSheet({ id, compact = false }: { id: string; compact?: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const refused = useRefusal();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["stores-paying", "run", id], queryFn: () => runToAuthorise(id) });
  const [after, setAfter] = useState<WireRunToAuthorise | null>(null);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [back, setBack] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const sheet: React.CSSProperties = { maxWidth: "100%", overflowX: "hidden", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 12 };
  if (q.isPending) return <div style={sheet}><GreyRows n={2} /></div>;
  if (q.isError) return <div data-testid="authorise-sheet" style={sheet}><Notice n={{ text: refused(q.error), ok: false }} /></div>;
  const r = after ?? q.data;
  const decide = async (approve: boolean): Promise<void> => {
    setBusy(true);
    // Done: the status word says it ("Authorised", "Draft" again when sent back); a notice would say it twice.
    try {
      const x = await decideRun(id, approve, approve ? undefined : reason);
      setAfter(x);
      setNote(approve ? null : { text: t("stores.paying.sentBack"), ok: true });
      await qc.invalidateQueries({ queryKey: ["stores-paying", "desk"] });
    } catch (e) { setNote({ text: refused(e), ok: false }); }
    finally { setBusy(false); }
  };
  const tone = r.status === "authorised" || r.status === "completed" ? green : r.status === "pending_authorisation" ? gold : word;
  return (
    <div data-testid="authorise-sheet" style={sheet}>
      {!compact && <h2 style={{ margin: 0, fontSize: 19, fontWeight: 700, overflowWrap: "anywhere" }}>{t("stores.paying.runToAuthorise")} · {r.runNo}</h2>}
      {!compact && <p style={{ margin: 0, fontSize: 18, fontWeight: 700, overflowWrap: "anywhere", fontFamily: "'IBM Plex Mono', monospace" }}>{runLine(t, r)}</p>}
      {(!compact || after !== null) && <span style={{ ...tone, alignSelf: "flex-start" }}>{t(`stores.paying.runStatus.${r.status}`)}</span>}
      <Notice n={note} />
      {r.canDecide && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" style={{ ...primary, minHeight: 48, flex: "1 1 160px" }} disabled={busy} onClick={() => void decide(true)}>{t("stores.paying.authorise")}</button>
          <button type="button" style={{ ...btn, minHeight: 48 }} disabled={busy} onClick={() => setBack(true)}>{t("stores.paying.sendBack")}</button>
        </div>
      )}
      {r.canDecide && back && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label style={{ ...field, flex: "1 1 200px" }}>{t("stores.paying.reason")}
            <input aria-label={t("stores.paying.reason")} style={input} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="button" style={primary} disabled={busy || reason.trim() === ""} onClick={() => void decide(false)}>{t("stores.paying.sendBack")}</button>
        </div>
      )}
    </div>
  );
}

/* ─────────────── record a payment: one row per supplier on an authorised run, with its UTR ─────────────── */

/** `bare`: inside the run's drawer (the drawer is the card and names the run): a tag, then one block per supplier. */
export function RecordPayment({ run, bare = false }: { run: Pick<WirePayRun, "id" | "runNo">; bare?: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores-paying", "run-vendors", run.id], queryFn: () => runVendors(run.id) });
  const act = useAct();
  const [form, setForm] = useState<Record<string, { mode: string; utr: string }>>({});
  if (q.isPending) return <GreyRows n={1} />;
  if (q.isError) return <Notice n={{ text: t("stores.err.loadFailed"), ok: false }} />;
  const toPay = q.data.filter((v) => v.payment === null);
  return (
    <div style={bare ? { display: "flex", flexDirection: "column", gap: 8, minWidth: 0 } : { ...card, marginBottom: 8 }} data-testid={`record-${run.id}`}>
      {bare ? <h3 className="sp-tag" style={{ margin: 0 }}>{t("stores.pay.recordTitle")}</h3> : <strong>{t("stores.paying.recordPayment")} · {run.runNo}</strong>}
      <Notice n={act.note} />
      {toPay.length === 0 && <span style={hint}>{t("stores.pay.allPaid")}</span>}
      {toPay.map((v) => {
        const f = form[v.vendorId] ?? { mode: "neft", utr: "" };
        return (
          <div key={v.vendorId} style={{ display: "flex", flexDirection: "column", gap: 8, padding: "8px 0", borderBottom: "1px solid var(--line2, #ecf1ed)" }} data-testid={`pay-vendor-${v.vendorId}`}>
            <div style={{ display: "flex", gap: 8, alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap" }}>
              <b style={wrap}>{v.vendorName}</b><span style={{ fontFamily: "'IBM Plex Mono', monospace" }}>{money(v.payPaise)}</span>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-start" }}>
              <label style={{ ...field, flex: "0 1 140px" }}>{t("stores.pay.mode")}
                <select style={input} value={f.mode} onChange={(e) => setForm({ ...form, [v.vendorId]: { ...f, mode: e.target.value } })}>
                  {["neft", "rtgs", "upi", "cheque", "cash"].map((m) => <option key={m} value={m}>{t(`stores.paying.modes.${m}`)}</option>)}
                </select>
              </label>
              <label style={{ ...field, flex: "1 1 200px" }}>{t("stores.pay.utr")}
                <input style={{ ...input, fontFamily: "'IBM Plex Mono', monospace" }} value={f.utr} onChange={(e) => setForm({ ...form, [v.vendorId]: { ...f, utr: e.target.value } })} />
                <span style={hint}>{t("stores.pay.utrHint")}</span>
              </label>
            </div>
            <div>
              <SubmitButton plain type="button" style={primary} disabled={act.busy} onClick={async () => {
                await act.run(() => recordPayment(run.id, { vendorId: v.vendorId, mode: f.mode, reference: f.utr.trim() === "" ? null : f.utr.trim(), paidOn: today() }), t("stores.paying.recorded"));
              }}>{t("stores.pay.record")}</SubmitButton>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ─────────────── book a bill from a delivery or a service ─────────────── */

/**
 * Book bill: only what is on the paper is typed (the supplier's number and date; a line's quantity or rate when the
 * paper differs; the IRN when it carries one). Stores lines and pharmacy lines sit under their own headings: a drug line
 * never reads as a Stores line. A Stores or service line carries the GST credit mark and reverse charge (S6b).
 */
export function BookBill({ doc, onBooked }: { doc: Pick<WirePayToBook, "kind" | "id">; onBooked: (r: WirePayBooked) => void }): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores-paying", "book", doc.kind, doc.id], queryFn: () => bookDraft(doc.kind, doc.id) });
  const act = useAct();
  const [no, setNo] = useState("");
  const [date, setDate] = useState("");
  const [lines, setLines] = useState<Record<string, { qty: string; rate: string }>>({});
  const [marks, setMarks] = useState<Record<string, { credit: WireGstCredit; rc: boolean }>>({});
  const [irn, setIrn] = useState("");
  if (q.isPending) return <GreyRows n={3} />;
  if (q.isError) return <Notice n={{ text: t("stores.err.loadFailed"), ok: false }} />;
  const d: WirePayBookDraft = q.data;
  const billNo = no === "" ? d.vendorBillNo : no;
  const billDate = date === "" ? d.billDate : date;
  const markOf = (l: (typeof d.lines)[number]): { credit: WireGstCredit; rc: boolean } => marks[l.itemId] ?? { credit: l.gstCredit ?? "not_available", rc: l.reverseCharge };
  const claims = d.lines.some((l) => l.storesLine && markOf(l).credit !== "not_available");
  const irnMissing = d.einvoiceApplicable && claims && irn.trim() === "";
  const group = (stores: boolean): React.ReactElement | null => {
    const mine = d.lines.filter((l) => l.storesLine === stores);
    if (mine.length === 0) return null;
    return (
      <section style={{ display: "flex", flexDirection: "column", gap: 0 }} data-testid={stores ? "book-stores-lines" : "book-pharmacy-lines"}>
        <h3 className="sp-tag" style={{ margin: "0 0 4px" }}>{t(stores ? "stores.pay.storesLines" : "stores.pay.pharmacyLines")}</h3>
        {mine.map((l) => {
          const v = lines[l.itemId] ?? { qty: String(l.qtyPacks), rate: String(l.ratePaise / 100) };
          return (
            <div key={l.itemId} style={{ display: "flex", flexDirection: "column", gap: 8, padding: "10px 0", borderBottom: "1px solid var(--line2, #ecf1ed)" }} data-testid={`book-line-${l.itemId}`}>
              <div style={{ display: "flex", gap: 8, alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap" }}>
                <b style={{ ...wrap, fontWeight: 500 }}>{l.itemName}</b>
                <span style={hint}>{t("stores.pay.gstRate", { rate: String(l.gstRateBps / 100) })}</span>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
                <label style={{ ...field, flex: "1 1 110px" }}>{t("stores.pay.qty", { uom: l.uom })}
                  <input style={{ ...input, fontFamily: "'IBM Plex Mono', monospace" }} inputMode="numeric" value={v.qty} onChange={(e) => setLines({ ...lines, [l.itemId]: { ...v, qty: e.target.value } })} />
                </label>
                <label style={{ ...field, flex: "1 1 120px" }}>{t("stores.pay.rate", { uom: l.uom })}
                  <input style={{ ...input, fontFamily: "'IBM Plex Mono', monospace" }} inputMode="decimal" value={v.rate} onChange={(e) => setLines({ ...lines, [l.itemId]: { ...v, rate: e.target.value } })} />
                </label>
                {l.storesLine && (
                  <label style={{ ...field, flex: "1 1 150px" }}>{t("stores.pay.credit")}
                    <select style={input} value={markOf(l).credit} onChange={(e) => setMarks({ ...marks, [l.itemId]: { ...markOf(l), credit: e.target.value as WireGstCredit } })}>
                      {(["not_available", "eligible", "shared"] as const).map((c) => <option key={c} value={c}>{t(`stores.paying.tax.${c}`)}</option>)}
                    </select>
                  </label>
                )}
                {l.storesLine && (
                  <label style={{ display: "flex", gap: 6, alignItems: "center", minHeight: 44, fontSize: 13 }}>
                    <input type="checkbox" checked={markOf(l).rc} onChange={(e) => setMarks({ ...marks, [l.itemId]: { ...markOf(l), rc: e.target.checked } })} />
                    {t("stores.paying.tax.reverseCharge")}
                  </label>
                )}
              </div>
            </div>
          );
        })}
      </section>
    );
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }} data-testid="book-bill">
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <label style={{ ...field, flex: "1 1 160px" }}>{t("stores.paying.billNo")}
          <input style={{ ...input, fontFamily: "'IBM Plex Mono', monospace", borderColor: "var(--green, #0e6b4e)" }} value={billNo} onChange={(e) => setNo(e.target.value)} />
        </label>
        <label style={{ ...field, flex: "1 1 150px" }}>{t("stores.paying.billDate")}
          <input style={input} type="date" value={billDate} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label style={{ ...field, flex: "1 1 100%" }}>{t("stores.pay.irn")}
          <input style={{ ...input, fontFamily: "'IBM Plex Mono', monospace" }} value={irn} onChange={(e) => setIrn(e.target.value)} />
          <span style={hint}>{t("stores.pay.irnHint")}</span>
        </label>
      </div>
      {(!d.tdsChecked || irnMissing) && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {!d.tdsChecked && <span style={word}>{t("stores.paying.tax.tdsNotChecked")}</span>}
          {irnMissing && <span style={gold}>{t("stores.paying.tax.irnMissing")}</span>}
        </div>
      )}
      {group(true)}
      {group(false)}
      <Notice n={act.note} />
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontFamily: "'IBM Plex Mono', monospace" }}>{t("stores.paying.expected")} {money(d.expectedTotalPaise)}</span>
        <span style={{ flex: 1 }} />
        <SubmitButton plain type="button" style={primary} data-testid="book-save" disabled={act.busy || billNo.trim() === ""} onClick={async () => {
          let booked: WirePayBooked | null = null;
          const ok = await act.run(async () => {
            const body = {
              kind: doc.kind, id: doc.id, vendorBillNo: billNo.trim(), billDate, lines: d.lines.map((l) => {
                const v = lines[l.itemId];
                const m = markOf(l);
                return {
                  itemId: l.itemId, qtyPacks: v === undefined ? l.qtyPacks : Number(v.qty), ratePaise: v === undefined ? l.ratePaise : rupeesToPaise(v.rate),
                  ...(l.storesLine ? { gstCredit: m.credit, reverseCharge: m.rc } : {}),
                };
              }), ...(irn.trim() === "" ? {} : { irn: irn.trim() }),
            };
            booked = await bookBill(body);
          }, t("stores.paying.booked"));
          if (ok && booked !== null) onBooked(booked);
        }}>{t("stores.pay.bookBill")}</SubmitButton>
      </div>
    </div>
  );
}
