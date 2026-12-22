import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { DeskModal } from "../components/desk-modal";
import { SubmitButton } from "../components/submit-button";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { adjustHrLeave, hrOpeningBalances, hrStaffLeave, myLeaveBalances, signedDays } from "../lib/hr-leave-api";
import { showDate } from "./hr-staff-model";
import type { HrLeaveBalance, HrLedgerKind, HrLeaveOpeningReply } from "../../../../packages/contracts/src/hr-leave";

/**
 * #1180 HR-2 — leave balances on the web: the HR drawer's Leave section (balances, the ledger newest first,
 * Adjust for `hr.staff.manage`), the header's Opening balances upload (check first, then apply), and the
 * balances box above My leave's request form. The figures are the server's; the screen only words them.
 */
const KINDS: readonly HrLedgerKind[] = ["EL", "CL", "ML", "academic", "comp_off"];

function useErrorText(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    const code = adminErrorCode(e);
    return code !== null && t(`hrLeave.error.${code}`, { defaultValue: "" }) !== "" ? t(`hrLeave.error.${code}`) : adminErrorMessage(e);
  };
}

function BalanceChip({ b, testId }: { b: HrLeaveBalance; testId: string }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <span className="rolecard" data-testid={testId} style={{ display: "inline-flex", gap: 6, alignItems: "baseline", padding: "6px 10px" }}>
      <span>{t(`hrLeave.kind.${b.kind}`, { defaultValue: b.name })}</span>
      <b style={b.balance < 0 ? { color: "var(--red)" } : undefined}>{b.balance}</b>
      {b.booked > 0 && <span className="dim">{t("hrLeave.booked", { days: b.booked })}</span>}
      {b.usableFrom !== null && <span className="dim">{t("hrLeave.usableFrom", { date: showDate(b.usableFrom) })}</span>}
    </span>
  );
}

export function LeaveSection({ id, manage, open }: { id: string; manage: boolean; open: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorText = useErrorText();
  const data = useQuery({ queryKey: ["hr", "leave", id], queryFn: () => hrStaffLeave(id) });
  const [adjusting, setAdjusting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<HrLedgerKind>("EL");
  const [days, setDays] = useState("");
  const [reason, setReason] = useState("");
  const n = Number(days);
  const valid = days.trim() !== "" && Number.isFinite(n) && n !== 0 && Number.isInteger(n * 2) && reason.trim() !== "";
  const save = async (): Promise<void> => {
    setError(null);
    try {
      qc.setQueryData(["hr", "leave", id], await adjustHrLeave(id, { kind, days: n, reason: reason.trim() }));
      setAdjusting(false); setDays(""); setReason("");
    } catch (e) { setError(errorText(e)); }
  };
  // A reply without lists (an older server, a stub) reads as empty rather than breaking the drawer.
  const balances = data.data?.balances ?? [];
  const ledger = data.data?.ledger ?? [];
  return (
    <section data-testid="hr-section-leave">
      <div className="shrow">
        <h3 className="sh">{t("hrLeave.section")}</h3>
        {manage && open && !adjusting && (
          <button type="button" className="link" data-testid="hr-leave-adjust" onClick={() => { setError(null); setAdjusting(true); }}>{t("hrLeave.adjust")}</button>
        )}
      </div>
      {data.data !== undefined && balances.length === 0 && <p className="hint" style={{ margin: 0 }}>{t("hrLeave.none")}</p>}
      {balances.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {balances.map((b) => <BalanceChip key={b.kind} b={b} testId={`hr-leave-balance-${b.kind}`} />)}
        </div>
      )}
      {adjusting && (
        <form className="hr-form" data-testid="hr-leave-adjust-form" onSubmit={(e) => { e.preventDefault(); if (valid) void save(); }}>
          <label className="lbl">{t("hrLeave.kindLabel")}
            <select className="in" data-testid="hr-leave-adjust-kind" value={kind} onChange={(e) => setKind(e.target.value as HrLedgerKind)}>
              {KINDS.map((k) => <option key={k} value={k}>{t(`hrLeave.kind.${k}`)}</option>)}
            </select>
          </label>
          <label className="lbl">{t("hrLeave.days")}
            <input className="in mo" type="number" step="0.5" data-testid="hr-leave-adjust-days" required value={days} onChange={(e) => setDays(e.target.value)} placeholder={t("hrLeave.daysHint")} />
          </label>
          <label className="lbl">{t("hrLeave.reason")}
            <input className="in" data-testid="hr-leave-adjust-reason" required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" className="pri" data-testid="hr-leave-adjust-save" disabled={!valid}>{t("hrLeave.save")}</button>
            <button type="button" className="sec" onClick={() => setAdjusting(false)}>{t("hrLeave.cancel")}</button>
          </div>
        </form>
      )}
      {ledger.map((e) => (
        <div key={e.id} className="rolecard" data-testid={`hr-leave-entry-${e.id}`}>
          <span className="t">
            <b>{t(`hrLeave.source.${e.source}`)} · {t(`hrLeave.kind.${e.kind}`)}</b>
            <span>{showDate(e.onDate)}{e.by === null ? "" : ` · ${e.by.name}`}{e.reason === null ? "" : ` · ${e.reason}`}</span>
          </span>
          <b className="mo">{signedDays(e.days)}</b>
        </div>
      ))}
      {data.isError && <p role="alert" className="err">{adminErrorMessage(data.error)}</p>}
      {error !== null && <p role="alert" data-testid="hr-leave-error" className="err">{error}</p>}
    </section>
  );
}

/** Opening balances: paste or choose a CSV (`staff code,kind,days[,reason]`), Check, then Apply. */
export function OpeningBalancesModal({ open, onClose }: { open: boolean; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorText = useErrorText();
  const [csv, setCsv] = useState("");
  const [checked, setChecked] = useState<HrLeaveOpeningReply | null>(null);
  const [written, setWritten] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = (): void => { setCsv(""); setChecked(null); setWritten(null); setError(null); onClose(); };
  return (
    <DeskModal open={open} onClose={close} titleId="hr-opening-title" testId="hr-opening" width={520} title={t("hrLeave.opening.title")}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p style={{ margin: 0, fontSize: 13 }}>{t("hrLeave.opening.why")}</p>
        <textarea className="in mo" rows={6} data-testid="hr-opening-csv" value={csv} placeholder="EMP-001,EL,12"
          onChange={(e) => { setCsv(e.target.value); setChecked(null); setWritten(null); }} />
        <input type="file" accept=".csv,text/csv,text/plain" data-testid="hr-opening-file"
          onChange={(e) => { const f = e.target.files?.[0]; if (f !== undefined) void f.text().then((s) => { setCsv(s); setChecked(null); setWritten(null); }); }} />
        {checked !== null && (
          <div data-testid="hr-opening-checked" style={{ fontSize: 13 }}>
            <p style={{ margin: 0 }}>{t("hrLeave.opening.planned", { count: checked.planned.length })}</p>
            {(checked.errors ?? []).map((x) => (
              <p key={`${String(x.line)}-${x.code}`} className="err" style={{ margin: 0 }}>{t("hrLeave.opening.lineError", { line: x.line, what: t(`hrLeave.opening.code.${x.code}`) })}</p>
            ))}
          </div>
        )}
        {written !== null && <p role="status" style={{ margin: 0, fontWeight: 600, color: "var(--green)" }}>{t("hrLeave.opening.done", { count: written })}</p>}
        {error !== null && <p role="alert" className="hr-msg err">{error}</p>}
        <div style={{ display: "flex", gap: 8 }}>
          <SubmitButton plain type="button" className={checked === null ? "pri" : "sec"} data-testid="hr-opening-check" disabled={csv.trim() === ""}
            onClick={async () => { setError(null); setWritten(null); try { setChecked(await hrOpeningBalances({ csv, dryRun: true })); } catch (e) { setError(errorText(e)); } }}>
            {t("hrLeave.opening.check")}
          </SubmitButton>
          {checked !== null && checked.errors.length === 0 && checked.planned.length > 0 && written === null && (
            <SubmitButton plain type="button" className="pri" data-testid="hr-opening-apply"
              onClick={async () => {
                setError(null);
                try { setWritten((await hrOpeningBalances({ csv, dryRun: false })).written); await qc.invalidateQueries({ queryKey: ["hr", "leave"] }); } catch (e) { setError(errorText(e)); }
              }}>
              {t("hrLeave.opening.apply", { count: checked.planned.length })}
            </SubmitButton>
          )}
          <button type="button" className="sec" onClick={close}>{t("hrLeave.close")}</button>
        </div>
      </div>
    </DeskModal>
  );
}

/** My leave: the person's own balances. Nothing when the login has no staff record (or no balances). */
export function MyBalances(): React.ReactElement | null {
  const { t } = useTranslation();
  const data = useQuery({ queryKey: ["leave", "balances"], queryFn: myLeaveBalances });
  const balances = data.data?.linked === true ? data.data.balances ?? [] : [];
  if (balances.length === 0) return null;
  return (
    <section className="box" data-testid="leave-balances" style={{ display: "flex", flexDirection: "column", gap: 8, padding: "13px 15px" }}>
      <h2 className="tag" style={{ margin: 0 }}>{t("hrLeave.myBalances")}</h2>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {balances.map((b) => <BalanceChip key={b.kind} b={b} testId={`leave-balance-${b.kind}`} />)}
      </div>
    </section>
  );
}

/** "N days beyond balance: unpaid" — said, never a block. */
export function BeyondLine({ days, testId }: { days: number | undefined; testId: string }): React.ReactElement | null {
  const { t } = useTranslation();
  if (days === undefined || !(days > 0)) return null;
  return <span className="err" data-testid={testId} style={{ flexBasis: "100%", fontSize: 13, margin: 0 }}>{t("hrLeave.beyond", { count: days })}</span>;
}
