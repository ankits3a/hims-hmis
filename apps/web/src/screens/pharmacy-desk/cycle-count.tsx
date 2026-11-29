import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { baseUnits, fetchCycleSheet, fetchCycleToday, submitCycle } from "../../lib/cycle-count-api";
import { pharmacyErrorText } from "../../lib/pharmacy-api";
import type { CycleOutcome, WireCycleDay, WireCycleItem, WireCycleSheet } from "../../lib/cycle-count-api";

/**
 * ═══ #1066 — THE DAILY COUNT ON THE DESK: "Count 3 of 10", A FEW ITEMS, BLIND ═══
 *
 * The pill in the desk's top bar opens the day's list; an item opens its sheet: the shelf place, each batch with its
 * expiry, and a strip helper (strips × the pack + loose) that adds up to base units. Nothing on either carries a
 * book figure, because the server sends none (`lib/cycle-count-api.ts`). The count never stands in the way of the
 * counter: the pill only opens a sheet, and is hidden when there is nothing to count or the reader may not.
 */
export const CYCLE_TODAY_KEY = ["pharmacy", "cycle", "today"] as const;

export function useCycleToday(): ReturnType<typeof useQuery<WireCycleDay>> {
  return useQuery({ queryKey: CYCLE_TODAY_KEY, queryFn: fetchCycleToday, refetchInterval: 5 * 60_000, retry: false, staleTime: 60_000 });
}

export function CyclePill({ day, onOpen }: { day: WireCycleDay | undefined; onOpen: () => void }): React.ReactElement | null {
  const { t } = useTranslation();
  if (day === undefined || day.total === 0) return null;
  const left = day.total - day.done;
  return (
    <button className={left > 0 ? "pill gd" : "pill"} style={{ height: 24 }} data-testid="desk-cycle" onClick={onOpen}>
      {t("pharmacyDesk.cycle.pill", { done: day.done, total: day.total })}
    </button>
  );
}

const expiryLabel = (d: string | null): string => (d === null ? "—" : `${d.slice(5, 7)}/${d.slice(2, 4)}`);

function ItemRow({ item, onCount }: { item: WireCycleItem; onCount: () => void }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div className="drow" data-testid="cycle-item" style={{ flexWrap: "wrap", rowGap: 4 }}>
      <span style={{ flex: "1 1 140px", minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 13, fontWeight: 500 }}>{item.itemName}</span>
        <span className="mo" style={{ display: "block", fontSize: 11, color: "var(--dim)" }}>
          {item.itemCode}{item.shelfLocation === null ? "" : ` · ${t("pharmacyDesk.cycle.shelf", { place: item.shelfLocation })}`}
        </span>
      </span>
      {item.kind === "recount" ? <span className="pill gd">{t("pharmacyDesk.cycle.recount")}</span> : null}
      {item.carried && !item.done ? <span className="pill rd">{t("pharmacyDesk.cycle.lastDay")}</span> : null}
      {item.done
        ? <span style={{ fontSize: 12, color: "var(--dim)", width: 96, textAlign: "right" }}>✓ {t("pharmacyDesk.cycle.counted")}</span>
        : <button className="sec grn" style={{ height: 28, width: 96 }} onClick={onCount}>{t("pharmacyDesk.cycle.count")}</button>}
    </div>
  );
}

function Sheet({ sheet, onDone, onBack }: { sheet: WireCycleSheet; onDone: (o: CycleOutcome) => void; onBack: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [typed, setTyped] = useState<Record<string, { strips: string; loose: string }>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const size = sheet.pack?.size ?? null;
  const totals = sheet.lines.map((l) => baseUnits(typed[l.lineId]?.strips ?? "", typed[l.lineId]?.loose ?? "", size));
  const ready = totals.every((n) => n !== null);
  const set = (lineId: string, field: "strips" | "loose", v: string): void => {
    setTyped((p) => ({ ...p, [lineId]: { strips: p[lineId]?.strips ?? "", loose: p[lineId]?.loose ?? "", [field]: v.replace(/[^\d]/g, "") } }));
  };
  const save = async (): Promise<void> => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await submitCycle(sheet.countId, sheet.lines.map((l, i) => ({ lineId: l.lineId, countedQty: totals[i]! })));
      onDone(r.outcome);
    } catch (e) {
      setError(pharmacyErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} data-testid="cycle-sheet">
      <div style={{ padding: "12px 18px 4px" }}>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{sheet.itemName}</div>
        <div className="mo" style={{ fontSize: 11.5, color: "var(--dim)" }}>
          {sheet.itemCode} · {sheet.storeCode}{sheet.shelfLocation === null ? "" : ` · ${t("pharmacyDesk.cycle.shelf", { place: sheet.shelfLocation })}`}
          {sheet.kind === "recount" ? ` · ${t("pharmacyDesk.cycle.recount")}` : ""}
        </div>
        <p style={{ fontSize: 12, color: "var(--dim)", margin: "6px 0 0" }}>{t("pharmacyDesk.cycle.how")}</p>
      </div>
      {sheet.lines.map((l, i) => (
        <div key={l.lineId} className="drow" data-testid="cycle-line" style={{ flexWrap: "wrap", rowGap: 6 }}>
          <span style={{ flex: "1 1 130px", minWidth: 0 }}>
            <span className="mo" style={{ display: "block", fontSize: 13, fontWeight: 600 }}>{l.batchNo}</span>
            <span className="mo" style={{ display: "block", fontSize: 11, color: "var(--dim)" }}>{t("pharmacyDesk.cycle.expiry", { date: expiryLabel(l.expiryDate) })}</span>
          </span>
          {size !== null ? (
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                className="in" inputMode="numeric" style={{ width: 64 }} value={typed[l.lineId]?.strips ?? ""}
                aria-label={t("pharmacyDesk.cycle.stripsOf", { batch: l.batchNo })} onChange={(e) => set(l.lineId, "strips", e.target.value)}
              />
              <span>× {size}</span>
            </label>
          ) : null}
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <span>{size !== null ? "+" : ""}</span>
            <input
              className="in" inputMode="numeric" style={{ width: 64 }} value={typed[l.lineId]?.loose ?? ""}
              aria-label={size !== null ? t("pharmacyDesk.cycle.looseOf", { batch: l.batchNo }) : t("pharmacyDesk.cycle.unitsOf", { batch: l.batchNo })}
              onChange={(e) => set(l.lineId, "loose", e.target.value)}
            />
            <span style={{ color: "var(--dim)" }}>{size !== null ? t("pharmacyDesk.cycle.loose") : sheet.baseUom}</span>
          </label>
          <span className="mo" style={{ width: 70, textAlign: "right", fontSize: 13, fontWeight: 600 }} data-testid="cycle-total">
            {totals[i] === null ? "" : `= ${String(totals[i])}`}
          </span>
        </div>
      ))}
      {error === null ? null : <p role="alert" style={{ color: "var(--red)", fontSize: 12, padding: "6px 18px", margin: 0 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", padding: "12px 18px", borderTop: "1px solid var(--line2)" }}>
        <button type="button" className="pill" onClick={onBack}>{t("pharmacyDesk.cycle.back")}</button>
        <button type="submit" className="pri" style={{ height: 32, padding: "0 16px" }} disabled={!ready || busy} data-testid="cycle-submit">
          {busy ? t("pharmacyDesk.cycle.saving") : t("pharmacyDesk.cycle.submit")}
        </button>
      </div>
    </form>
  );
}

export function CycleCountOverlay({ onClose }: { onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const day = useCycleToday();
  const [open, setOpen] = useState<string | null>(null);
  const [said, setSaid] = useState<CycleOutcome | null>(null);
  const sheet = useQuery({ queryKey: ["pharmacy", "cycle", "sheet", open], queryFn: () => fetchCycleSheet(open ?? ""), enabled: open !== null, retry: false });
  const d = day.data;
  return (
    <div className="ovl" role="dialog" aria-modal="true" aria-label={t("pharmacyDesk.cycle.title")} onClick={onClose}>
      <div className="box" style={{ width: "min(600px, calc(100vw - 32px))", maxHeight: "80vh", display: "flex", flexDirection: "column", overflow: "hidden", boxShadow: "0 24px 70px rgba(19,36,32,.35)" }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "15px 18px", borderBottom: "1px solid var(--line2)" }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, flexGrow: 1 }}>
            {t("pharmacyDesk.cycle.title")}{d === undefined ? "" : ` · ${t("pharmacyDesk.cycle.pill", { done: d.done, total: d.total })}`}
          </h2>
          <button className="pill" onClick={onClose}>{t("pharmacyDesk.close")} <span className="kb">Esc</span></button>
        </div>
        <div style={{ overflowY: "auto" }}>
          {said === null ? null : (
            <p role="status" data-testid="cycle-said" style={{ margin: 0, padding: "10px 18px", fontSize: 13, background: "var(--wash)" }}>{t(`pharmacyDesk.cycle.outcome.${said}`)}</p>
          )}
          {open !== null ? (
            sheet.data === undefined
              ? <p style={{ padding: "12px 18px", fontSize: 13, color: "var(--dim)" }}>{sheet.isError ? pharmacyErrorText(sheet.error, t) : t("pharmacyDesk.cycle.loading")}</p>
              : (
                <Sheet
                  sheet={sheet.data}
                  onBack={() => setOpen(null)}
                  onDone={(o) => { setSaid(o); setOpen(null); void qc.invalidateQueries({ queryKey: CYCLE_TODAY_KEY }); }}
                />
              )
          ) : d === undefined ? (
            <p style={{ padding: "12px 18px", fontSize: 13, color: "var(--dim)" }}>{day.isError ? t("pharmacyDesk.cycle.failed") : t("pharmacyDesk.cycle.loading")}</p>
          ) : d.items.length === 0 ? (
            <p style={{ padding: "12px 18px", fontSize: 13, color: "var(--dim)" }}>{t("pharmacyDesk.cycle.none")}</p>
          ) : (
            d.items.map((i) => <ItemRow key={i.countId} item={i} onCount={() => { setSaid(null); setOpen(i.countId); }} />)
          )}
        </div>
      </div>
    </div>
  );
}
