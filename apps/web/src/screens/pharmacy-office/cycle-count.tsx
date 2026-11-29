import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "../../lib/auth";
import { fetchCycleTracker, saveCyclePerDay } from "../../lib/cycle-count-api";
import { money } from "../../lib/reports-api";
import { OfficeHead } from "./office-page";
import "./cycle-count.css";

/**
 * ═══ #1066 — THE CYCLE COUNT TRACKER: Stock → Cycle count ═══
 *
 * `/pharmacy/office?view=stock&page=cycle&month=YYYY-MM`. Per store this month: items with stock, how many were
 * counted at least once (the %), mismatches and the variance the recounts confirmed. Per person: items given,
 * counted, missed, miscounts and the confirmed variance of the items they counted first. The server decides whose
 * rows come back (the owner all, the pharmacist in charge the team, anybody else their own) and the page says whose
 * they are. The items-a-day setting shows to a holder of `pharmacy.licences.manage`.
 */
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const rupees = (paise: number): string => `₹${money(paise)}`;
const signed = (paise: number): string => (paise === 0 ? rupees(0) : `${paise < 0 ? "−" : "+"}${rupees(Math.abs(paise))}`);

export function CycleCountView(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const month = typeof search.month === "string" && MONTH_RE.test(search.month) ? search.month : null;
  const q = useQuery({ queryKey: ["pharmacy", "cycle", "tracker", month], queryFn: () => fetchCycleTracker(month), retry: false });
  const d = q.data;
  const [perDay, setPerDay] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const setMonth = (next: string): void => {
    if (!MONTH_RE.test(next)) return;
    void navigate({ to: "/pharmacy/office", search: { view: "stock", page: "cycle", month: next } });
  };
  const save = async (): Promise<void> => {
    const n = Number(perDay);
    if (perDay === null || !Number.isInteger(n) || n < 0 || n > 30) return;
    await saveCyclePerDay(n);
    setSaved(true);
    void qc.invalidateQueries({ queryKey: ["pharmacy", "cycle"] });
  };

  return (
    <div className="space-y-3 cc" data-testid="cc-page">
      <OfficeHead title={t("pharmacyOffice.cycle.title")} lead={t("pharmacyOffice.cycle.lead")}>
        <label className="cc-month">
          <span>{t("pharmacyOffice.cycle.month")}</span>
          <Input type="month" value={d?.month ?? month ?? ""} onChange={(e) => setMonth(e.target.value)} aria-label={t("pharmacyOffice.cycle.month")} className="w-48" />
        </label>
      </OfficeHead>

      {q.isLoading && <p className="text-sm text-muted-foreground">{t("pharmacyOffice.cycle.loading")}</p>}
      {q.isError && <p role="alert" className="text-sm text-destructive">{t("pharmacyOffice.cycle.failed")}</p>}

      {d !== undefined && (
        <>
          <div className="cc-stores">
            {d.stores.map((s) => (
              <div key={s.storeCode} className="cc-store" data-testid="cc-store">
                <div className="cc-store-head">
                  <span className="cc-code">{s.storeCode}</span>
                  <span className="cc-name">{s.storeName}</span>
                </div>
                <div className="cc-pct" data-testid="cc-pct">{s.countedPct}%</div>
                <div className="cc-sub">{t("pharmacyOffice.cycle.countedOf", { counted: s.itemsCounted, total: s.itemsWithStock })}</div>
                <div className="cc-facts">
                  <span>{t("pharmacyOffice.cycle.mismatches")} <b>{s.mismatches}</b></span>
                  <span>{t("pharmacyOffice.cycle.confirmed")} <b>{rupees(s.confirmedAbsPaise)}</b></span>
                  <span className="cc-net">{t("pharmacyOffice.cycle.net")} {signed(s.confirmedNetPaise)}</span>
                </div>
              </div>
            ))}
          </div>

          <section className="ofp-box">
            <div className="ofp-group">
              <span className="ofp-label" data-testid="cc-scope">{t(`pharmacyOffice.cycle.scope.${d.scope}`)}</span>
            </div>
            <ol className="cc-people">
              {d.people.map((p) => (
                <li key={p.userId} className="cc-person" data-testid="cc-person">
                  <span className="cc-who">{p.name}</span>
                  <span className="cc-fig"><span className="cc-k">{t("pharmacyOffice.cycle.given")}</span>{p.assigned}</span>
                  <span className="cc-fig"><span className="cc-k">{t("pharmacyOffice.cycle.counted")}</span>{p.counted}</span>
                  <span className="cc-fig" data-testid="cc-missed"><span className="cc-k">{t("pharmacyOffice.cycle.missed")}</span>{p.missed}</span>
                  <span className="cc-fig"><span className="cc-k">{t("pharmacyOffice.cycle.miscounts")}</span>{p.miscounts}</span>
                  <span className="cc-fig cc-money" data-testid="cc-variance">
                    <span className="cc-k">{t("pharmacyOffice.cycle.variance")}</span>{rupees(p.varianceAbsPaise)}
                  </span>
                </li>
              ))}
            </ol>
          </section>

          {can("pharmacy.licences.manage") && (
            <form className="cc-setting" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <label htmlFor="cc-per-day">{t("pharmacyOffice.cycle.perDay")}</label>
              <Input
                id="cc-per-day" type="number" min={0} max={30} className="w-20"
                value={perDay ?? String(d.perDay ?? 10)} onChange={(e) => { setPerDay(e.target.value); setSaved(false); }}
              />
              <Button type="submit" variant="outline" size="sm">{t("pharmacyOffice.cycle.save")}</Button>
              {saved && <span className="cc-saved" role="status">{t("pharmacyOffice.cycle.saved")}</span>}
            </form>
          )}
        </>
      )}
    </div>
  );
}
