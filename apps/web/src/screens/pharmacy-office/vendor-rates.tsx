import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { materialsErrorText } from "../../lib/materials-api";
import { OfficeHead, fieldCls } from "./office-page";

/**
 * ═══ A VENDOR'S RATES, AND AN ORDER AT THEM (owner 2026-10-04, step 2 of buying from Aptus Drugs) ═══
 *
 * Pick a vendor: its contracted items, each with the quoted rate (ex-GST, per pack), the MRP, the margin, and
 * what the hospital last paid for it. Type the packs wanted (and any free packs the vendor promised) and make a
 * DRAFT order: the server prices every line from the contract, never from this screen; the draft then goes
 * through the usual submit → approval → send. Whoever keeps vendors may also end a rate here.
 *
 * #1072 — a rate also carries the trade discount and the scheme (buy N, get M free) the vendor promised; a supplier
 * bill above them is a rate claim. Whoever keeps vendors corrects a rate and its terms here (Edit), and a claim dropped
 * as "contract out of date" opens this page on its vendor.
 */
type Vendor = { id: string; code: string; name: string };
type Line = {
  id: string; itemId: string; itemCode: string; itemName: string; baseUom: string; uom: string; multiplier: number;
  ratePaise: number; gstRateBps: number; mrpPaise: number | null; validFrom: string; validTo: string | null; source: string | null;
  lastPaidPaise: number | null; lastVendorId: string | null;
  /** #1072 — absent from an older server. */
  discountBps?: number; schemeBuy?: number | null; schemeFree?: number | null;
};
type Edit = { rate: string; discount: string; buy: string; free: string };
type RateResult = { itemId: string; ok: boolean; code?: string; message?: string };

/** #1072 — the claims page opens this page on a vendor ("contract out of date"); the next rates page starts on it. */
let pendingVendor: string | null = null;
export function openRatesOnVendor(vendorId: string): void { pendingVendor = vendorId; }
type Order = { id: string; poNo: string; totalPaise: number };

const rupees = (p: number | null): string => (p === null ? "—" : `₹${(p / 100).toFixed(2)}`);
const whole = (s: string): number => { const n = Number(s.replace(/\D/g, "")); return Number.isSafeInteger(n) ? n : 0; };
const smallField = (w: string): string => `h-9 ${w} rounded-md border bg-background px-2 text-sm`;
const paiseOf = (text: string): number | null => (/^\s*\d+(\.\d{1,2})?\s*$/.test(text) ? Math.round(Number(text) * 100) : null);
const bpsOf = (text: string): number | null => (text.trim() === "" ? 0 : /^\s*\d{1,2}(\.\d{1,2})?\s*$/.test(text) ? Math.round(Number(text) * 100) : null);
/** "10% off · 10 + 1", or nothing for a plain rate. */
export function termsOf(l: Pick<Line, "discountBps" | "schemeBuy" | "schemeFree">, off: (pct: string) => string): string {
  const parts: string[] = [];
  if ((l.discountBps ?? 0) > 0) parts.push(off(String((l.discountBps ?? 0) / 100)));
  if (l.schemeBuy != null && l.schemeFree != null) parts.push(`${String(l.schemeBuy)} + ${String(l.schemeFree)}`);
  return parts.join(" · ");
}

export function VendorRatesView(): React.ReactElement {
  const { t } = useTranslation();
  const R = (k: string, o?: Record<string, unknown>): string => t(`pharmacyOffice.rates.${k}`, o);
  const { can } = useAuth();
  const qc = useQueryClient();
  const [vendorId, setVendorId] = useState(() => pendingVendor ?? "");
  useEffect(() => { pendingVendor = null; }, []);
  const [editing, setEditing] = useState<{ itemId: string; edit: Edit } | null>(null);
  const [qty, setQty] = useState<Record<string, { packs: string; free: string }>>({});
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<Order | null>(null);

  const vendors = useQuery({ queryKey: ["pharmacy", "office", "po-vendors"], queryFn: () => api<{ vendors: Vendor[] }>("GET", "/materials/purchase-vendors") });
  const sheet = useQuery({
    queryKey: ["pharmacy", "office", "vendor-rates", vendorId], enabled: vendorId !== "",
    queryFn: () => api<{ lines: Line[] }>("GET", `/pharmacy/office/vendor-rates/${vendorId}`),
  });
  const lines = (sheet.data?.lines ?? []).filter((l) => filter === "" || `${l.itemName} ${l.itemCode}`.toLowerCase().includes(filter.toLowerCase()));
  const wanted = (sheet.data?.lines ?? []).filter((l) => whole(qty[l.itemId]?.packs ?? "") > 0);
  const subtotal = wanted.reduce((s, l) => s + whole(qty[l.itemId]!.packs) * l.ratePaise, 0);
  const gst = wanted.reduce((s, l) => s + Math.floor((whole(qty[l.itemId]!.packs) * l.ratePaise * l.gstRateBps + 5_000) / 10_000), 0);

  const order = async (): Promise<void> => {
    setBusy(true); setError(null);
    try {
      const res = await api<{ order: Order }>("POST", "/pharmacy/office/order-from-rates", {
        vendorId, lines: wanted.map((l) => ({ itemId: l.itemId, qtyPacks: whole(qty[l.itemId]!.packs), ...(whole(qty[l.itemId]!.free) > 0 ? { freePacks: whole(qty[l.itemId]!.free) } : {}) })),
      });
      setMade(res.order); setQty({});
      await qc.invalidateQueries({ queryKey: ["pharmacy", "office"] });
    } catch (e) {
      setError(materialsErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const editLine = editing === null ? undefined : (sheet.data?.lines ?? []).find((x) => x.itemId === editing.itemId);
  const setEd = (patch: Partial<Edit>): void => { if (editing !== null) setEditing({ itemId: editing.itemId, edit: { ...editing.edit, ...patch } }); };
  const saveTerms = async (l: Line, e: Edit): Promise<void> => {
    const ratePaise = paiseOf(e.rate);
    const discountBps = bpsOf(e.discount);
    const buy = e.buy.trim() === "" ? null : whole(e.buy);
    const free = e.free.trim() === "" ? null : whole(e.free);
    if (ratePaise === null || discountBps === null || (buy === null) !== (free === null) || buy === 0 || free === 0) { setError(R("termsInvalid")); return; }
    setError(null);
    try {
      const res = await api<{ results: RateResult[] }>("POST", `/materials/vendors/${vendorId}/rates`, {
        source: R("termsSource"),
        rates: [{ itemId: l.itemId, uom: l.uom, ratePaise, gstRateBps: l.gstRateBps, mrpPaise: l.mrpPaise, validTo: l.validTo, discountBps, schemeBuy: buy, schemeFree: free }],
      });
      const r = res.results[0];
      if (r !== undefined && !r.ok) { setError(r.message ?? R("termsInvalid")); return; }
      setEditing(null);
      await qc.invalidateQueries({ queryKey: ["pharmacy", "office", "vendor-rates", vendorId] });
    } catch (err) { setError(materialsErrorText(err, t)); }
  };
  const end = async (l: Line): Promise<void> => {
    setError(null);
    try {
      await api("POST", `/materials/vendor-rates/${l.id}/end`, {});
      await qc.invalidateQueries({ queryKey: ["pharmacy", "office", "vendor-rates", vendorId] });
    } catch (e) { setError(materialsErrorText(e, t)); }
  };

  return (
    <div className="space-y-4" data-testid="vendor-rates">
      <OfficeHead title={R("title")} lead={R("lead")} />
      {error !== null && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs">{R("vendor")}
          <select className={fieldCls} data-testid="rates-vendor" value={vendorId} onChange={(e) => { setVendorId(e.target.value); setQty({}); setMade(null); }}>
            <option value="">{R("pickVendor")}</option>
            {(vendors.data?.vendors ?? []).map((v) => <option key={v.id} value={v.id}>{v.name} ({v.code})</option>)}
          </select>
        </label>
        {vendorId !== "" && (
          <label className="flex flex-col gap-1 text-xs">{R("search")}
            <input className={fieldCls} value={filter} onChange={(e) => setFilter(e.target.value)} data-testid="rates-search" />
          </label>
        )}
      </div>

      {made !== null && <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-900" data-testid="rates-made">{R("made", { poNo: made.poNo, total: rupees(made.totalPaise) })}</p>}

      {vendorId !== "" && sheet.data !== undefined && sheet.data.lines.length === 0 && (
        <p className="text-sm text-muted-foreground" data-testid="rates-empty">{R("empty")}</p>
      )}
      {lines.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs [&_td]:px-1.5 [&_td]:py-1 [&_th]:px-1.5 [&_th]:text-left" data-testid="rates-lines">
            <thead><tr className="text-muted-foreground">
              <th>{R("col.item")}</th><th>{R("col.pack")}</th><th className="text-right">{R("col.rate")}</th><th className="text-right">GST</th>
              <th className="text-right">{R("col.mrp")}</th><th className="text-right">{R("col.margin")}</th><th className="text-right">{R("col.lastPaid")}</th>
              <th>{R("col.terms")}</th><th>{R("col.valid")}</th><th>{R("col.packs")}</th><th>{R("col.free")}</th><th />
            </tr></thead>
            <tbody>{lines.map((l) => {
              // Margin on MRP, against the rate WITH GST: what the hospital pays, against what the patient pays.
              const withGst = l.ratePaise + Math.floor((l.ratePaise * l.gstRateBps + 5_000) / 10_000);
              const margin = l.mrpPaise === null || l.mrpPaise === 0 ? null : Math.round((100 * (l.mrpPaise - withGst)) / l.mrpPaise);
              const dearer = l.lastPaidPaise !== null && l.ratePaise > l.lastPaidPaise;
              const ed = editing?.itemId === l.itemId ? editing.edit : null;
              return (
                <tr key={l.id} className={`border-t align-top ${ed === null ? "" : "bg-amber-50"}`} data-testid={`rates-row-${l.itemCode}`}>
                  <td><b>{l.itemName}</b><div className="text-muted-foreground">{l.itemCode}{l.source === null ? "" : ` · ${l.source}`}</div></td>
                  <td className="whitespace-nowrap">{R("pack", { uom: l.uom, count: l.multiplier, base: l.baseUom })}</td>
                  <td className="text-right tabular-nums">{rupees(l.ratePaise)}</td>
                  <td className="text-right tabular-nums">{l.gstRateBps / 100}%</td>
                  <td className="text-right tabular-nums">{rupees(l.mrpPaise)}</td>
                  <td className="text-right tabular-nums">{margin === null ? "—" : `${String(margin)}%`}</td>
                  <td className={`text-right tabular-nums ${dearer ? "text-amber-700" : ""}`} title={dearer ? R("dearer") : undefined}>{rupees(l.lastPaidPaise)}</td>
                  <td className="whitespace-nowrap" data-testid={`rates-terms-${l.itemCode}`}>{termsOf(l, (pct) => R("off", { pct })) || "—"}</td>
                  <td className="whitespace-nowrap">{l.validTo === null ? R("open") : R("until", { date: l.validTo })}</td>
                  <td><input className={`${fieldCls} w-16`} inputMode="numeric" aria-label={R("packsOf", { item: l.itemName })} data-testid={`rates-packs-${l.itemCode}`}
                    value={qty[l.itemId]?.packs ?? ""} onChange={(e) => setQty({ ...qty, [l.itemId]: { packs: e.target.value.replace(/\D/g, ""), free: qty[l.itemId]?.free ?? "" } })} /></td>
                  <td><input className={`${fieldCls} w-14`} inputMode="numeric" aria-label={R("freeOf", { item: l.itemName })} data-testid={`rates-free-${l.itemCode}`}
                    value={qty[l.itemId]?.free ?? ""} onChange={(e) => setQty({ ...qty, [l.itemId]: { packs: qty[l.itemId]?.packs ?? "", free: e.target.value.replace(/\D/g, "") } })} /></td>
                  <td className="whitespace-nowrap">{can("materials.vendors.manage") && <>
                    <Button type="button" size="sm" variant="ghost" data-testid={`rates-edit-open-${l.itemCode}`} onClick={() => setEditing({ itemId: l.itemId, edit: {
                      rate: (l.ratePaise / 100).toFixed(2), discount: (l.discountBps ?? 0) === 0 ? "" : String((l.discountBps ?? 0) / 100),
                      buy: l.schemeBuy == null ? "" : String(l.schemeBuy), free: l.schemeFree == null ? "" : String(l.schemeFree),
                    } })}>{R("edit")}</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => void end(l)} data-testid={`rates-end-${l.itemCode}`}>{R("end")}</Button>
                  </>}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      {editLine !== undefined && editing !== null && (
        <div className="space-y-2 rounded border bg-amber-50/40 p-3" data-testid={`rates-edit-${editLine.itemCode}`}>
          <p className="text-sm font-semibold">{editLine.itemName} · {R("pack", { uom: editLine.uom, count: editLine.multiplier, base: editLine.baseUom })}</p>
          <div className="flex flex-wrap items-end gap-2 text-xs">
            <label className="flex flex-col gap-1">{R("col.rate")}
              <input className={smallField("w-24")} inputMode="decimal" value={editing.edit.rate} data-testid="rates-edit-rate" onChange={(e) => setEd({ rate: e.target.value })} /></label>
            <label className="flex flex-col gap-1">{R("discount")}
              <input className={smallField("w-20")} inputMode="decimal" value={editing.edit.discount} placeholder="0" data-testid="rates-edit-discount" onChange={(e) => setEd({ discount: e.target.value })} /></label>
            <label className="flex flex-col gap-1">{R("schemeBuy")}
              <input className={smallField("w-16")} inputMode="numeric" value={editing.edit.buy} data-testid="rates-edit-buy" onChange={(e) => setEd({ buy: e.target.value.replace(/\D/g, "") })} /></label>
            <label className="flex flex-col gap-1">{R("schemeFree")}
              <input className={smallField("w-16")} inputMode="numeric" value={editing.edit.free} data-testid="rates-edit-free" onChange={(e) => setEd({ free: e.target.value.replace(/\D/g, "") })} /></label>
            <Button type="button" size="sm" data-testid="rates-edit-save" onClick={() => void saveTerms(editLine, editing.edit)}>{R("save")}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>{R("cancel")}</Button>
          </div>
        </div>
      )}
      {vendorId !== "" && (sheet.data?.lines.length ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm tabular-nums" data-testid="rates-total">{R("total", { count: wanted.length, subtotal: rupees(subtotal), gst: rupees(gst), total: rupees(subtotal + gst) })}</span>
          <Button type="button" data-testid="rates-order" disabled={busy || wanted.length === 0 || !can("materials.po.raise")} onClick={() => void order()}>{busy ? R("working") : R("order")}</Button>
          <span className="text-xs text-muted-foreground">{R("orderNote")}</span>
        </div>
      )}
    </div>
  );
}
