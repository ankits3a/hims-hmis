import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useAuth } from "../../lib/auth";
import {
  RATE_CLAIM_DROP_REASONS, dropRateClaim, fetchRateClaim, fetchRateClaims, materialsErrorText, sendRateClaim,
} from "../../lib/materials-api";
import { money, printReport } from "../../lib/reports-api";
import { OfficeHead, fieldCls, labelCls } from "./office-page";
import { CreditSheet } from "./pay-credits";
import { Sheet } from "./sheet";
import { openRatesOnVendor } from "./vendor-rates";
import type { RateClaimDropReason, RateClaimStatus, WireRateClaim, WireRateClaimView } from "../../lib/materials-api";
import "./claims.css";

/**
 * ═══ #1072 (ruling 0103) — SUPPLIER RATE CLAIMS, A PAGE OF RETURNS ═══
 *
 * `/pharmacy/office?view=returns&page=claims`. When a supplier bill is matched and its lines cost ₹50 or more above
 * the supplier's own contract (rate, trade discount, scheme), the server drafts ONE claim for the bill. Here a person
 * opens it, prints "Rate difference claim / दर अंतर दावा" (bill and GRN numbers, per line the billed and the contract
 * cost, the excess and its GST) or shares it from their phone, and marks it sent — or drops it with a reason;
 * "contract out of date" opens the vendor's rates to correct. Once sent, the next payment run pays the bill at the
 * contract rate; the supplier's credit note recorded against the claim closes it (Record credit note, the bills
 * right). One list, open claims first, no filter tabs (the office's Menu board).
 */
const rupees = (paise: number): string => `₹${money(paise)}`;
const OPEN_FIRST: Record<RateClaimStatus, number> = { draft: 0, sent: 1, part_credited: 2, credited: 3, dropped: 4 };
const perPack = (perBase: number, multiplier: number): string => `₹${((perBase * multiplier) / 100).toFixed(2)}`;

export function ClaimsView(): React.ReactElement {
  const { t } = useTranslation();
  const C = (k: string, o?: Record<string, unknown>): string => t(`pharmacyOffice.claims.${k}`, o);
  const q = useQuery({ queryKey: ["materials", "rate-claims"], queryFn: () => fetchRateClaims() });
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const rows: WireRateClaim[] = [...(q.data ?? [])].sort((a, b) => OPEN_FIRST[a.status] - OPEN_FIRST[b.status] || b.createdAt.localeCompare(a.createdAt));

  return (
    <div className="space-y-3 rc" data-testid="claims-page">
      <OfficeHead title={C("title")} lead={C("lead")} />
      {notice !== null && <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-900" role="status" data-testid="claims-notice">{notice}</p>}
      {q.isLoading && <p className="text-sm text-muted-foreground">{C("loading")}</p>}
      {q.isError && <p role="alert" className="text-sm text-destructive">{materialsErrorText(q.error, t)}</p>}
      {q.data !== undefined && rows.length === 0 && <p className="ofp-box rc-none" data-testid="claims-none">{C("none")}</p>}
      {rows.length > 0 && (
        <ol className="ofp-box rc-list" data-testid="claims-list">
          {rows.map((c) => (
            <li key={c.id}>
              <button type="button" className="rc-row" data-testid={`claim-row-${c.billNo}`} onClick={() => setOpen(c.id)}>
                <span className="rc-main">
                  <span className="rc-vendor">{c.vendorName}</span>
                  <span className="rc-meta"><span>{c.billNo}</span><span>{c.vendorBillNo}</span><span>{c.billDate}</span></span>
                </span>
                <span className="rc-side">
                  <span className="rc-paise">{rupees(c.totalPaise)}</span>
                  <span className={`rc-pill rc-${c.status}`} data-testid="claim-status">{C(`status.${c.status}`)}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {open !== null && <ClaimSheet id={open} onClose={() => setOpen(null)} onDone={(m) => { setNotice(m); }} />}
    </div>
  );
}

/** The words a phone shares: the claim in a few lines, as a supplier's accounts desk reads it. */
function shareText(c: WireRateClaimView, t: (k: string, o?: Record<string, unknown>) => string): string {
  const lines = c.lines.map((l) => t("pharmacyOffice.claims.shareLine", {
    item: l.itemName, billed: perPack(l.billedPerBase, l.multiplier), contract: perPack(l.contractPerBase, l.multiplier), uom: l.uom, excess: rupees(l.excessPaise),
  }));
  return [
    t("pharmacyOffice.claims.printTitle"),
    t("pharmacyOffice.claims.shareHead", { vendor: c.vendorName, invoice: c.vendorBillNo, date: c.billDate, bill: c.billNo, grns: c.grnNos.join(", ") }),
    ...lines,
    t("pharmacyOffice.claims.shareTotal", { excess: rupees(c.excessPaise), gst: rupees(c.gstPaise), total: rupees(c.totalPaise) }),
  ].join("\n");
}

function ClaimSheet({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const C = (k: string, o?: Record<string, unknown>): string => t(`pharmacyOffice.claims.${k}`, o);
  const { can } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ["materials", "rate-claim", id], queryFn: () => fetchRateClaim(id) });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [code, setCode] = useState<RateClaimDropReason | "">("");
  const [words, setWords] = useState("");
  const [crediting, setCrediting] = useState(false);
  const c = q.data;
  const manage = can("materials.returns.manage");
  const refresh = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: ["materials", "rate-claims"] });
    await qc.invalidateQueries({ queryKey: ["materials", "rate-claim", id] });
    await qc.invalidateQueries({ queryKey: ["pharmacy", "office"] });
  };
  const act = async (run: () => Promise<WireRateClaimView>, message: (c: WireRateClaimView) => string, after?: (c: WireRateClaimView) => void): Promise<void> => {
    setBusy(true); setError(null);
    try {
      const done = await run();
      await refresh();
      onDone(message(done));
      after?.(done);
    } catch (e) {
      setError(materialsErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const print = (): void => {
    if (c === undefined) return;
    const ok = printReport(
      C("printTitle"),
      C("printSub", { vendor: c.vendorName, gstin: c.vendorGstin ?? "—", invoice: c.vendorBillNo, date: c.billDate, bill: c.billNo, grns: c.grnNos.join(", ") }),
      [C("col.item"), C("col.packs"), C("col.billed"), C("col.contract"), C("col.excess"), C("col.gstRate"), C("col.gst")],
      c.lines.map((l) => [
        `${l.itemName} (${l.itemCode})`, packsText(l.qtyPacks, l.freeBase, l.multiplier, l.uom), perPack(l.billedPerBase, l.multiplier), perPack(l.contractPerBase, l.multiplier),
        rupees(l.excessPaise), `${String(l.gstRateBps / 100)}%`, rupees(l.gstPaise),
      ]),
      [C("total"), "", "", "", rupees(c.excessPaise), "", `${rupees(c.gstPaise)} = ${rupees(c.totalPaise)}`],
      [false, false, true, true, true, true, true],
    );
    if (!ok) setError(C("printFailed"));
  };
  const share = async (): Promise<void> => {
    if (c === undefined) return;
    const text = shareText(c, t);
    try {
      if (typeof navigator.share === "function") await navigator.share({ title: C("printTitle"), text });
      else { await navigator.clipboard.writeText(text); onDone(C("copied")); }
    } catch { /* the person closed the share sheet */ }
  };
  const ready = code !== "" && (code !== "other" || words.trim() !== "");

  return (
    <>
    <Sheet title={c === undefined ? C("title") : C("sheetTitle", { vendor: c.vendorName, bill: c.billNo })} testId="claim-sheet" onClose={onClose}>
      {q.isLoading && <p className="text-sm text-muted-foreground">{C("loading")}</p>}
      {error !== null && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      {c !== undefined && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className={`rc-pill rc-${c.status}`} data-testid="claim-sheet-status">{C(`status.${c.status}`)}</span>
            <span className="text-muted-foreground">{C("head", { invoice: c.vendorBillNo, date: c.billDate, grns: c.grnNos.join(", ") })}</span>
          </div>
          <div className="rc-paper" data-testid="claim-paper">
            <p className="rc-paper-title">{C("printTitle")}</p>
            <p className="text-xs text-muted-foreground">{C("printSub", { vendor: c.vendorName, gstin: c.vendorGstin ?? "—", invoice: c.vendorBillNo, date: c.billDate, bill: c.billNo, grns: c.grnNos.join(", ") })}</p>
            <div className="overflow-x-auto">
              <table className="rc-table" data-testid="claim-lines">
                <thead><tr>
                  <th>{C("col.item")}</th><th>{C("col.packs")}</th><th className="n">{C("col.billed")}</th><th className="n">{C("col.contract")}</th>
                  <th className="n">{C("col.excess")}</th><th className="n">{C("col.gst")}</th>
                </tr></thead>
                <tbody>{c.lines.map((l) => (
                  <tr key={l.id}>
                    <td><b>{l.itemName}</b><div className="text-muted-foreground">{termsText(l.contract, t)}</div></td>
                    <td className="whitespace-nowrap" data-label={C("col.packs")}>{packsText(l.qtyPacks, l.freeBase, l.multiplier, l.uom)}</td>
                    <td className="n" data-label={C("col.billed")}>{perPack(l.billedPerBase, l.multiplier)}</td>
                    <td className="n" data-label={C("col.contract")}>{perPack(l.contractPerBase, l.multiplier)}</td>
                    <td className="n" data-label={C("col.excess")}>{rupees(l.excessPaise)}</td>
                    <td className="n" data-label={C("col.gst")}><span>{rupees(l.gstPaise)} <span className="text-muted-foreground">({String(l.gstRateBps / 100)}%)</span></span></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <p className="rc-total" data-testid="claim-total">{C("totalLine", { excess: rupees(c.excessPaise), gst: rupees(c.gstPaise), total: rupees(c.totalPaise) })}</p>
            {c.creditedPaise > 0 && <p className="text-sm" data-testid="claim-credited">{C("credited", { credited: rupees(c.creditedPaise), open: rupees(c.openPaise) })}</p>}
          </div>

          {c.credits.length > 0 && (
            <ul className="text-sm" data-testid="claim-credits">
              {c.credits.map((n) => <li key={n.id}>{n.creditNo} · {n.vendorCreditNoteNo} · {n.creditNoteDate} · {rupees(n.amountPaise)}{n.status === "cancelled" ? ` · ${C("cancelled")}` : ""}</li>)}
            </ul>
          )}
          {c.status === "dropped" && <p className="text-sm" data-testid="claim-dropped">{C("droppedWhy", { reason: C(`drop.${c.dropReasonCode ?? "other"}`), words: c.dropReason ?? "" })}</p>}
          {(c.status === "sent" || c.status === "part_credited") && <p className="text-xs text-muted-foreground">{C("withheld", { open: rupees(c.openPaise) })}</p>}

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={print} data-testid="claim-print">{C("print")}</Button>
            <Button type="button" variant="outline" onClick={() => void share()} data-testid="claim-share">{C("share")}</Button>
            {manage && c.status === "draft" && (
              <Button type="button" disabled={busy} data-testid="claim-send"
                onClick={() => void act(() => sendRateClaim(id), (d) => C("sentDone", { bill: d.billNo }))}>{C("markSent")}</Button>
            )}
            {can("materials.bills.manage") && (c.status === "sent" || c.status === "part_credited") && (
              <Button type="button" variant="outline" data-testid="claim-credit" onClick={() => setCrediting(true)}>{C("recordCredit")}</Button>
            )}
            {manage && (c.status === "draft" || c.status === "sent" || c.status === "part_credited") && !dropping && (
              <Button type="button" variant="ghost" data-testid="claim-drop" onClick={() => setDropping(true)}>{C("dropOpen")}</Button>
            )}
          </div>

          {dropping && (
            <div className="space-y-2 rounded border p-3" data-testid="claim-drop-form">
              <label className={labelCls}>{C("dropWhy")}
                <select className={fieldCls} value={code} data-testid="claim-drop-code" onChange={(e) => setCode(e.target.value as RateClaimDropReason | "")}>
                  <option value="">{C("dropPick")}</option>
                  {RATE_CLAIM_DROP_REASONS.map((r) => <option key={r} value={r}>{C(`drop.${r}`)}</option>)}
                </select>
              </label>
              <label className={labelCls}>{C("dropWords")}
                <input className={fieldCls} value={words} maxLength={500} data-testid="claim-drop-words" onChange={(e) => setWords(e.target.value)} />
              </label>
              {code === "contract_out_of_date" && <p className="text-xs text-muted-foreground">{C("dropOpensRates")}</p>}
              <div className="flex gap-2">
                <Button type="button" disabled={!ready || busy} data-testid="claim-drop-confirm"
                  onClick={() => void act(
                    () => dropRateClaim(id, { code: code as RateClaimDropReason, text: words.trim() === "" ? null : words.trim() }),
                    (d) => C("droppedDone", { bill: d.billNo }),
                    (d) => {
                      if (d.dropReasonCode !== "contract_out_of_date") return;
                      onClose();
                      openRatesOnVendor(d.vendorId);
                      void navigate({ to: "/pharmacy/office", search: { view: "buy", page: "rates" } });
                    },
                  )}>{C("dropConfirm")}</Button>
                <Button type="button" variant="ghost" onClick={() => setDropping(false)}>{C("dropCancel")}</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Sheet>
    {/* A sibling, not a child: its Esc closes it alone. */}
    {crediting && c !== undefined && (
      <CreditSheet
        preset={{ vendorId: c.vendorId, claimId: c.id, taxablePaise: c.openPaise - gstOpenOf(c), gstPaise: gstOpenOf(c), label: `${c.billNo} · ${rupees(c.openPaise)}` }}
        onClose={() => setCrediting(false)}
        onSaved={async (creditNo) => { setCrediting(false); await refresh(); onDone(t("pharmacyOffice.pay.credits.recorded", { creditNo })); }}
      />
    )}
    </>
  );
}

/** The GST share of what the claim still claims, as the supplier's note will print it. */
const gstOpenOf = (c: WireRateClaim): number => (c.totalPaise === 0 ? 0 : Math.round((c.gstPaise * c.openPaise) / c.totalPaise));

function packsText(qtyPacks: number, freeBase: number, multiplier: number, uom: string): string {
  const free = multiplier > 0 && freeBase % multiplier === 0 ? `${String(freeBase / multiplier)}` : `${String(freeBase)}/${String(multiplier)}`;
  return freeBase > 0 ? `${String(qtyPacks)} + ${free} ${uom}` : `${String(qtyPacks)} ${uom}`;
}

function termsText(c: WireRateClaimView["lines"][number]["contract"], t: (k: string, o?: Record<string, unknown>) => string): string {
  const parts = [t("pharmacyOffice.claims.terms.rate", { rate: rupees(c.ratePaise) })];
  if (c.discountBps > 0) parts.push(t("pharmacyOffice.claims.terms.discount", { pct: String(c.discountBps / 100) }));
  if (c.schemeBuy !== null && c.schemeFree !== null) parts.push(t("pharmacyOffice.claims.terms.scheme", { buy: c.schemeBuy, free: c.schemeFree }));
  return parts.join(" · ");
}
