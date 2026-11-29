import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { approveNewItems, correctNewItem, fetchNewItems, rejectNewItem, replaceWithExistingItem } from "../../lib/item-approval-api";
import { pharmacyErrorCode, pharmacyErrorText } from "../../lib/pharmacy-api";
import { ApiError } from "../../lib/api";
import { Button } from "@/components/ui/button";
import { Sheet } from "./sheet";
import type { NewItemCorrection, WireNewItem } from "../../lib/item-approval-api";

/**
 * ═══ #1069 — "NEW ITEMS": A NEW DRUG WAITS FOR A SECOND LOOK ═══
 *
 * The top of the office's items view (`items.tsx`), for the pharmacy in-charge and the materials head
 * (`pharmacy.items.approve`). Every drug item the new-drug sheet, the price-list import or the invoice grid made is
 * pending until somebody other than the person who asked decides it: oldest first, with who asked, the door it came
 * in by, how long it has waited, the stock already received ("Stock waiting: 30 tablet") and what approval still
 * lacks. A green row (nothing missing, not your own) has a tick; "Approve" takes every ticked row at once.
 *
 * A row opens the sheet: correct the name, slab, HSN, pack, MRP or schedule; Approve; Use the existing item (a
 * duplicate: retired when nothing is received, else the merge sheet moves its stock); or Reject with a reason (only
 * with no stock). The server asks every rule again.
 */
const SCHEDULES = ["OTC", "H", "H1", "X"] as const;
const SLABS = [0, 500, 1200, 1800] as const;

/** Waited, in the fewest words: "40 min", "5 h", "3 d". */
function ageWords(minutes: number, t: (k: string, o?: Record<string, unknown>) => string): string {
  if (minutes < 60) return t("pharmacyOffice.newItems.ageMin", { n: minutes });
  if (minutes < 48 * 60) return t("pharmacyOffice.newItems.ageHours", { n: Math.floor(minutes / 60) });
  return t("pharmacyOffice.newItems.ageDays", { n: Math.floor(minutes / 1440) });
}

export function NewItemsQueue({ onOpenMerge }: { onOpenMerge: (pair: { survivorId: string; mergedId: string }) => void }): React.ReactElement | null {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["pharmacy", "office", "new-items"], queryFn: fetchNewItems });
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<WireNewItem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = q.data ?? [];
  const green = (r: WireNewItem): boolean => r.missing.length === 0 && !r.own;
  const chosen = rows.filter((r) => ticked.has(r.itemId) && green(r)).map((r) => r.itemId);

  const refresh = async (): Promise<void> => { await qc.invalidateQueries({ queryKey: ["pharmacy", "office"] }); };
  const approve = async (ids: string[]): Promise<void> => {
    setBusy(true); setError(null);
    try {
      const r = await approveNewItems(ids);
      setNotice(t("pharmacyOffice.newItems.approved", { count: r.approved.length }));
      setTicked(new Set());
      await refresh();
    } catch (e) {
      setError(pharmacyErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded border p-3" data-testid="new-items">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {t("pharmacyOffice.newItems.title")} <span className="tabular-nums">({rows.length})</span>
        </h2>
        {rows.length > 0 && (
          <Button type="button" disabled={busy || chosen.length === 0} onClick={() => void approve(chosen)} data-testid="new-items-approve">
            {chosen.length === 0 ? t("pharmacyOffice.newItems.approve") : t("pharmacyOffice.newItems.approveTicked", { count: chosen.length })}
          </Button>
        )}
      </div>
      {q.error !== null && <p role="alert" className="text-sm text-red-600">{pharmacyErrorText(q.error, t)}</p>}
      {notice !== null && <p role="status" className="text-sm text-green-700">{notice}</p>}
      {error !== null && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {q.data !== undefined && rows.length === 0 && <p className="text-sm text-muted-foreground">{t("pharmacyOffice.newItems.none")}</p>}
      {rows.length > 0 && (
        <ul className="divide-y rounded border">
          {rows.map((r) => (
            <li key={r.itemId} className="flex items-start gap-2 px-2 py-2 text-sm" data-testid={`new-item-${r.code}`}>
              <input type="checkbox" className="mt-1 h-4 w-4" disabled={!green(r)} checked={ticked.has(r.itemId)}
                aria-label={t("pharmacyOffice.newItems.tick", { name: r.name })}
                onChange={(e) => setTicked((s) => { const n = new Set(s); if (e.target.checked) n.add(r.itemId); else n.delete(r.itemId); return n; })} />
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setNotice(null); setOpen(r); }}>
                <span className="block font-medium">{r.name} <span className="font-mono text-xs text-muted-foreground">{r.code}</span></span>
                <span className="block text-xs text-muted-foreground">
                  {t(`pharmacyOffice.newItems.source.${r.source ?? "new_drug_sheet"}`)} · {r.askedBy.name ?? "—"} · {ageWords(r.ageMinutes, t)}
                </span>
                {r.stockWaitingBase > 0 && (
                  <span className="block text-xs text-amber-800">{t("pharmacyOffice.newItems.stockWaiting", { qty: r.stockWaitingBase, uom: r.baseUom })}</span>
                )}
                {r.missing.length > 0 && (
                  <span className="mt-1 flex flex-wrap gap-1">
                    {r.missing.map((m) => <span key={m} className="rounded bg-red-50 px-1 text-xs text-red-800">{t(`pharmacyOffice.newItems.missing.${m}`)}</span>)}
                  </span>
                )}
                {r.own && <span className="block text-xs text-muted-foreground">{t("pharmacyOffice.newItems.own")}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open !== null && (
        <NewItemSheet row={open} onClose={() => setOpen(null)}
          onDone={async (msg) => { setNotice(msg); setOpen(null); await refresh(); }}
          onMerge={(pair) => { setOpen(null); onOpenMerge(pair); }} />
      )}
    </section>
  );
}

function NewItemSheet({ row, onClose, onDone, onMerge }: {
  row: WireNewItem; onClose: () => void; onDone: (msg: string) => Promise<void>; onMerge: (pair: { survivorId: string; mergedId: string }) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [name, setName] = useState(row.name);
  const [slab, setSlab] = useState(row.gstRateBps === null ? "" : String(row.gstRateBps));
  const [hsn, setHsn] = useState(row.hsnCode ?? "");
  const [packSize, setPackSize] = useState(row.pack === null ? "" : String(row.pack.multiplier));
  const [mrp, setMrp] = useState(row.mrpPaise === null ? "" : (row.mrpPaise / 100).toFixed(2));
  const [schedule, setSchedule] = useState(row.schedule ?? "");
  const [existing, setExisting] = useState(row.twins[0]?.itemId ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const patch = (): NewItemCorrection => {
    const out: NewItemCorrection = {};
    if (name.trim() !== row.name) out.name = name.trim();
    if (slab !== "" && Number(slab) !== row.gstRateBps) out.gstRateBps = Number(slab);
    if (hsn.trim() !== "" && hsn.trim() !== (row.hsnCode ?? "")) out.hsnCode = hsn.trim();
    const size = Number(packSize);
    if (packSize !== "" && Number.isInteger(size) && size >= 2 && size !== row.pack?.multiplier) out.pack = { uom: row.pack?.uom ?? "strip", multiplier: size };
    const paise = Math.round(Number(mrp) * 100);
    if (mrp !== "" && Number.isFinite(paise) && paise > 0 && paise !== row.mrpPaise) out.mrpPerPackPaise = paise;
    if (schedule !== "" && schedule !== row.schedule) out.schedule = schedule as NewItemCorrection["schedule"];
    return out;
  };
  const run = async (fn: () => Promise<unknown>, msg: string): Promise<void> => {
    setBusy(true); setError(null);
    try {
      await fn();
      await onDone(msg);
    } catch (e) {
      const detail = e instanceof ApiError ? (e.body as { detail?: { mergeSheet?: { survivorItemId: string; mergedItemId: string } } } | undefined)?.detail : undefined;
      if (pharmacyErrorCode(e) === "item_has_stock" && detail?.mergeSheet !== undefined) {
        onMerge({ survivorId: detail.mergeSheet.survivorItemId, mergedId: detail.mergeSheet.mergedItemId });
        return;
      }
      setError(pharmacyErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const save = async (): Promise<void> => { const p = patch(); if (Object.keys(p).length > 0) await correctNewItem(row.itemId, p); };
  const field = "w-full rounded border px-2 py-1";

  return (
    <Sheet title={t("pharmacyOffice.newItems.sheetTitle", { name: row.name })} onClose={onClose} testId="new-item-sheet">
      <div className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          {t(`pharmacyOffice.newItems.source.${row.source ?? "new_drug_sheet"}`)} · {row.askedBy.name ?? "—"}
          {row.medicine !== null && ` · ${row.medicine.name}${row.medicine.strength === null ? "" : ` ${row.medicine.strength}`}`}
          {row.stockWaitingBase > 0 && ` · ${t("pharmacyOffice.newItems.stockWaiting", { qty: row.stockWaitingBase, uom: row.baseUom })}`}
        </p>
        {row.own && <p className="rounded bg-muted p-2 text-xs" data-testid="new-item-own">{t("pharmacyOffice.newItems.own")}</p>}
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="sm:col-span-2">{t("pharmacyOffice.newItems.field.name")}<input className={field} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>{t("pharmacyOffice.newItems.field.slab")}
            <select className={field} value={slab} onChange={(e) => setSlab(e.target.value)}>
              <option value="">—</option>
              {SLABS.map((rate) => <option key={rate} value={String(rate)}>{t(`pharmacyOffice.quality.slab.${String(rate)}`)}</option>)}
            </select>
          </label>
          <label>{t("pharmacyOffice.newItems.field.hsn")}<input className={field} inputMode="numeric" value={hsn} onChange={(e) => setHsn(e.target.value)} /></label>
          <label>{t("pharmacyOffice.newItems.field.pack", { uom: row.pack?.uom ?? "strip", base: row.baseUom })}
            <input className={field} inputMode="numeric" value={packSize} onChange={(e) => setPackSize(e.target.value)} />
          </label>
          <label>{t("pharmacyOffice.newItems.field.mrp")}<input className={field} inputMode="decimal" value={mrp} onChange={(e) => setMrp(e.target.value)} /></label>
          <label>{t("pharmacyOffice.newItems.field.schedule")}
            <select className={field} value={schedule} onChange={(e) => setSchedule(e.target.value)}>
              <option value="">—</option>
              {SCHEDULES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        </div>
        {row.missing.length > 0 && (
          <p className="text-xs text-red-800">{t("pharmacyOffice.newItems.stillMissing")}: {row.missing.map((m) => t(`pharmacyOffice.newItems.missing.${m}`)).join(" · ")}</p>
        )}
        {error !== null && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={busy || row.own} onClick={() => void run(save, t("pharmacyOffice.newItems.saved"))}>{t("pharmacyOffice.newItems.save")}</Button>
          <Button type="button" disabled={busy || row.own} data-testid="new-item-approve"
            onClick={() => void run(async () => { await save(); await approveNewItems([row.itemId]); }, t("pharmacyOffice.newItems.approved", { count: 1 }))}>
            {t("pharmacyOffice.newItems.approve")}
          </Button>
        </div>
        <section className="space-y-2 rounded border p-2">
          <h3 className="font-medium">{t("pharmacyOffice.newItems.useExisting")}</h3>
          {row.twins.length === 0 ? <p className="text-xs text-muted-foreground">{t("pharmacyOffice.newItems.noTwins")}</p> : (
            <div className="flex flex-wrap gap-2">
              <select className="min-w-0 flex-1 rounded border px-2 py-1" value={existing} onChange={(e) => setExisting(e.target.value)} aria-label={t("pharmacyOffice.newItems.useExisting")}>
                {row.twins.map((w) => <option key={w.itemId} value={w.itemId}>{w.name} ({w.code})</option>)}
              </select>
              <Button type="button" variant="outline" disabled={busy || row.own || existing === ""}
                onClick={() => void run(() => replaceWithExistingItem(row.itemId, existing), t("pharmacyOffice.newItems.replaced"))}>{t("pharmacyOffice.newItems.useThis")}</Button>
            </div>
          )}
        </section>
        <section className="space-y-2 rounded border border-red-200 p-2">
          <h3 className="font-medium">{t("pharmacyOffice.newItems.reject")}</h3>
          <div className="flex flex-wrap gap-2">
            <input className="min-w-0 flex-1 rounded border px-2 py-1" value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder={t("pharmacyOffice.newItems.reason")} aria-label={t("pharmacyOffice.newItems.reason")} />
            <Button type="button" variant="outline" disabled={busy || row.own || reason.trim().length < 3}
              onClick={() => void run(() => rejectNewItem(row.itemId, reason.trim()), t("pharmacyOffice.newItems.rejected"))}>{t("pharmacyOffice.newItems.reject")}</Button>
          </div>
          {row.stockWaitingBase > 0 && <p className="text-xs text-muted-foreground">{t("pharmacyOffice.newItems.rejectHasStock")}</p>}
        </section>
      </div>
    </Sheet>
  );
}
