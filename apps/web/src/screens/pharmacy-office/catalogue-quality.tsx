import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "../../lib/auth";
import { setMedicineSchedule } from "../../lib/formulary-api";
import { QUALITY_KEYS, fetchItemQuality } from "../../lib/item-approval-api";
import { patchItem } from "../../lib/materials-api";
import { pharmacyErrorText, setShelfLocation } from "../../lib/pharmacy-api";
import { setStockLevel } from "../../lib/purchase-api";
import { setGstSlab } from "../../lib/stock-entry-api";
import { Button } from "@/components/ui/button";
import type { QualityKey, WireQuality, WireQualityItem } from "../../lib/item-approval-api";

/**
 * ═══ #1069 — WHAT THE ITEM MASTER IS MISSING, COUNTED ═══
 *
 * Under the new-item queue on the items view: one chip per check (`catalogue-quality.ts` on the server) with its count
 * at the chosen store — no GST slab, no HSN, no counter pack, schedule not set, NDPS class and storage disagree, no MRP,
 * no shelf place here, no min/max here, near-duplicates. A zero chip is grey. A tap opens that check's list, and the
 * fix is in the row, through the act each field already has (and its own grant: a row shows the fix only to a person
 * who holds it). The pack and the MRP are fixed on the item master; a near-duplicate opens the merge sheet.
 */
const SLABS = [0, 500, 1200, 1800] as const;
const SCHEDULES = ["OTC", "H", "H1", "X"] as const;

export function CatalogueQualityView({ onOpenMerge }: { onOpenMerge: (pair: { survivorId: string; mergedId: string }) => void }): React.ReactElement {
  const { t } = useTranslation();
  const [storeId, setStoreId] = useState<string | null>(null);
  const [open, setOpen] = useState<QualityKey | null>(null);
  const q = useQuery({ queryKey: ["pharmacy", "office", "item-quality", storeId], queryFn: () => fetchItemQuality(storeId) });
  const d = q.data;
  const count = (k: QualityKey): number => d?.checks.find((c) => c.key === k)?.count ?? 0;

  return (
    <section className="space-y-3 rounded border p-3" data-testid="item-quality">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{t("pharmacyOffice.quality.title")}</h2>
        {d !== undefined && d.stores.length > 1 && (
          <select className="rounded border px-2 py-1 text-sm" aria-label={t("pharmacyOffice.quality.store")} value={d.store.id}
            onChange={(e) => { setStoreId(e.target.value); }}>
            {d.stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </div>
      {q.error !== null && <p role="alert" className="text-sm text-red-600">{pharmacyErrorText(q.error, t)}</p>}
      {d !== undefined && (
        <div className="flex flex-wrap gap-2" data-testid="quality-chips">
          {QUALITY_KEYS.filter((k) => k !== "near_duplicates" || d.pairs !== null).map((k) => {
            const n = count(k);
            const on = open === k;
            return (
              <button key={k} type="button" data-testid={`quality-chip-${k}`} data-zero={n === 0 ? "true" : "false"} aria-pressed={on}
                onClick={() => setOpen(on ? null : k)}
                className={`rounded-full border px-3 py-1 text-xs ${n === 0 ? "border-muted bg-muted text-muted-foreground" : on ? "border-amber-600 bg-amber-100 text-amber-950" : "border-amber-400 bg-amber-50 text-amber-900"}`}>
                <span className="font-semibold tabular-nums">{n}</span> {t(`pharmacyOffice.quality.check.${k}`)}
              </button>
            );
          })}
        </div>
      )}
      {d !== undefined && open !== null && <QualityList data={d} check={open} onOpenMerge={onOpenMerge} />}
    </section>
  );
}

function QualityList({ data, check, onOpenMerge }: { data: WireQuality; check: QualityKey; onOpenMerge: (pair: { survivorId: string; mergedId: string }) => void }): React.ReactElement {
  const { t } = useTranslation();
  if (check === "near_duplicates") {
    return (
      <ul className="divide-y rounded border" data-testid="quality-list">
        {(data.pairs ?? []).map((p) => (
          <li key={`${p.survivor.id}-${p.merged.id}`} data-testid={`quality-row-${p.merged.code}`}>
            <button type="button" className="flex w-full flex-wrap items-center gap-2 px-2 py-2 text-left text-sm hover:bg-muted"
              onClick={() => onOpenMerge({ survivorId: p.survivor.id, mergedId: p.merged.id })}>
              <span className="flex-1"><b>{p.survivor.name}</b> ← {p.merged.name}</span>
              <span className="text-xs text-muted-foreground">{t(`pharmacyOffice.items.why.${p.why}`)}</span>
            </button>
          </li>
        ))}
        {(data.pairs ?? []).length === 0 && <li className="px-2 py-2 text-sm text-muted-foreground">{t("pharmacyOffice.quality.nothing")}</li>}
      </ul>
    );
  }
  const ids = data.checks.find((c) => c.key === check)?.itemIds ?? [];
  const byId = new Map(data.items.map((i) => [i.itemId, i]));
  const rows = ids.map((id) => byId.get(id)).filter((i): i is WireQualityItem => i !== undefined);
  return (
    <ul className="divide-y rounded border" data-testid="quality-list">
      {rows.map((i) => <QualityRow key={i.itemId} item={i} check={check} storeId={data.store.id} />)}
      {rows.length === 0 && <li className="px-2 py-2 text-sm text-muted-foreground">{t("pharmacyOffice.quality.nothing")}</li>}
    </ul>
  );
}

function QualityRow({ item, check, storeId }: { item: WireQualityItem; check: QualityKey; storeId: string }): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [value, setValue] = useState("");
  const [levels, setLevels] = useState({ min: "", reorder: "", max: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const label = (field: string): string => `${t(`pharmacyOffice.quality.field.${field}`)} · ${item.code}`;
  const fix = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true); setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["pharmacy", "office", "item-quality"] });
    } catch (e) {
      setError(pharmacyErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const input = "min-w-0 rounded border px-2 py-1 text-sm";
  const save = (disabled: boolean, fn: () => Promise<unknown>): React.ReactElement => (
    <Button type="button" variant="outline" disabled={busy || disabled} onClick={() => void fix(fn)}>{t("pharmacyOffice.quality.save")}</Button>
  );

  let control: React.ReactElement | null = null;
  switch (check) {
    case "no_gst_slab":
      if (can("pharmacy.sale_items.manage")) {
        control = (
          <>
            <select className={input} aria-label={label("slab")} value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">—</option>
              {SLABS.map((rate) => <option key={rate} value={String(rate)}>{t(`pharmacyOffice.quality.slab.${String(rate)}`)}</option>)}
            </select>
            {save(value === "", () => setGstSlab(item.itemId, Number(value)))}
          </>
        );
      }
      break;
    case "no_hsn":
      if (can("materials.items.manage")) {
        control = <>{<input className={input} inputMode="numeric" aria-label={label("hsn")} value={value} onChange={(e) => setValue(e.target.value)} />}{save(!/^\d{4,8}$/.test(value.trim()), () => patchItem(item.itemId, { hsnCode: value.trim() }))}</>;
      }
      break;
    case "no_schedule":
      if (can("formulary.manage") && item.medicineId !== null) {
        const medicineId = item.medicineId;
        control = (
          <>
            <select className={input} aria-label={label("schedule")} value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">—</option>
              {SCHEDULES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            {save(value === "", () => setMedicineSchedule(medicineId, value as (typeof SCHEDULES)[number]))}
          </>
        );
      }
      break;
    case "ndps_storage_mismatch":
      if (can("materials.items.manage")) {
        const to = item.ndpsClass !== null ? "narcotic" : "ambient";
        control = <Button type="button" variant="outline" disabled={busy} onClick={() => void fix(() => patchItem(item.itemId, { storageClass: to }))}>{t(`pharmacyOffice.quality.storageTo.${to}`)}</Button>;
      }
      break;
    case "no_shelf_location":
      if (can("pharmacy.sale_items.manage")) {
        control = <>{<input className={`${input} w-24`} aria-label={label("shelf")} value={value} onChange={(e) => setValue(e.target.value)} />}{save(value.trim() === "", () => setShelfLocation(item.itemId, storeId, value.trim()))}</>;
      }
      break;
    case "no_min_max":
      if (can("materials.po.raise")) {
        const n = (s: string): number => Number(s);
        const ok = [levels.min, levels.reorder, levels.max].every((s) => /^\d+$/.test(s)) && n(levels.min) <= n(levels.reorder) && n(levels.reorder) < n(levels.max);
        control = (
          <>
            {(["min", "reorder", "max"] as const).map((k) => (
              <input key={k} className={`${input} w-[4.5rem]`} inputMode="numeric" aria-label={label(k)} placeholder={t(`pharmacyOffice.quality.field.${k}`)}
                value={levels[k]} onChange={(e) => setLevels((l) => ({ ...l, [k]: e.target.value }))} />
            ))}
            {save(!ok, () => setStockLevel({ itemId: item.itemId, storeResourceId: storeId, minBase: n(levels.min), reorderBase: n(levels.reorder), maxBase: n(levels.max) }))}
          </>
        );
      }
      break;
    case "no_counter_pack": case "no_mrp":
      control = <a className="text-sm text-sky-800 underline" href="/pharmacy/office?view=items&page=master">{t("pharmacyOffice.quality.editItem")}</a>;
      break;
    default:
      control = null;
  }

  const fact = ((): string => {
    switch (check) {
      case "ndps_storage_mismatch": return t("pharmacyOffice.quality.ndpsFact", { ndps: item.ndpsClass ?? "—", storage: item.storageClass });
      case "no_min_max": case "no_shelf_location": return t("pharmacyOffice.quality.onHand", { qty: item.onHandBase, uom: item.baseUom });
      default: return item.medicineName ?? "";
    }
  })();

  return (
    <li className="flex flex-wrap items-center gap-2 px-2 py-2 text-sm" data-testid={`quality-row-${item.code}`}>
      <span className="min-w-40 flex-1">
        <span className="block font-medium">{item.name} <span className="font-mono text-xs text-muted-foreground">{item.code}</span></span>
        {fact !== "" && <span className="block text-xs text-muted-foreground">{fact}</span>}
        {item.pending === true && <span className="rounded bg-sky-50 px-1 text-xs text-sky-900">{t("pharmacyOffice.quality.pending")}</span>}
      </span>
      {control !== null && <span className="flex flex-wrap items-center gap-1">{control}</span>}
      {error !== null && <span role="alert" className="w-full text-xs text-red-600">{error}</span>}
    </li>
  );
}
