import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "../lib/auth";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { addHrCredential, grantHrPrivilege, hrCredentials, hrPrivileges, verifyHrCredential, withdrawHrPrivilege } from "../lib/hr-api";
import { HR_CREDENTIAL_KEYS_WEB, istToday, showDate } from "./hr-staff-model";
import type { HrCredentialView, HrCredentialsReply, HrPrivilegeView, HrPrivilegesReply } from "../../../../packages/contracts/src/hr-credentials";

/**
 * #1179 HR-1 — the drawer's Credentials and Privileges sections. The status word and the days left are
 * the server's (`GET /hr/staff/:id/credentials`); the screen only words them. Verify is hidden from the
 * login that added a credential and from its holder (the server refuses them too). Without
 * `hr.staff.manage` there is no Add, Verify, Grant or Withdraw.
 */
type T = (key: string, opts?: Record<string, unknown>) => string;

function useErrorText(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    const code = adminErrorCode(e);
    return code !== null && t(`hrStaff.error.${code}`, { defaultValue: "" }) !== "" ? t(`hrStaff.error.${code}`) : adminErrorMessage(e);
  };
}

export function statusWord(c: Pick<HrCredentialView, "status" | "daysLeft">, t: T): string {
  if (c.status === "expiring") return t("hrStaff.cred.expiresIn", { count: c.daysLeft ?? 0 });
  return t(`hrStaff.cred.status.${c.status}`);
}

export function CredentialsSection({ id, holderUserId, manage, open }: {
  id: string; holderUserId: string | null; manage: boolean; open: boolean;
}): React.ReactElement {
  const { t } = useTranslation();
  const { actor } = useAuth();
  const qc = useQueryClient();
  const errorText = useErrorText();
  const data = useQuery({ queryKey: ["hr", "credentials", id], queryFn: () => hrCredentials(id) });
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<HrCredentialsReply>): Promise<void> => {
    setError(null);
    try {
      qc.setQueryData(["hr", "credentials", id], await fn());
      setAdding(false);
      await qc.invalidateQueries({ queryKey: ["hr", "staff"] });
    } catch (e) { setError(errorText(e)); }
  };
  const reply = data.data;
  const needsLogin = reply?.needsLogin === true || holderUserId === null;
  const list = reply?.credentials ?? [];
  const me = actor?.id ?? null;
  return (
    <section data-testid="hr-section-credentials">
      <div className="shrow">
        <h3 className="sh">{t("hrStaff.section.credentials")}</h3>
        {manage && open && !needsLogin && !adding && (
          <button type="button" className="link" data-testid="hr-act-add-credential" onClick={() => { setError(null); setAdding(true); }}>{t("hrStaff.cred.add")}</button>
        )}
      </div>
      {needsLogin ? <p className="hint" data-testid="hr-cred-needs-login" style={{ margin: 0 }}>{t("hrStaff.cred.needsLogin")}</p> : (
        <>
          {reply?.missingRegistration === true && <p className="err" data-testid="hr-cred-missing" style={{ margin: 0 }}>{t("hrStaff.cred.missing")}</p>}
          {reply !== undefined && list.length === 0 && <p className="hint" style={{ margin: 0 }}>{t("hrStaff.cred.none")}</p>}
          {list.map((c) => (
            <div key={c.id} className="rolecard" data-testid={`hr-cred-${c.id}`} style={c.current === false ? { opacity: 0.6 } : undefined}>
              <span className="t">
                <b>{t(`hrStaff.cred.names.${c.credentialKey}`, { defaultValue: c.name })}</b>
                <span>{c.reference}{c.validTo === null ? "" : ` · ${t("hrStaff.cred.until", { date: showDate(c.validTo) })}`}</span>
              </span>
              <span className={`au-pill hr-cred-${c.status}`}>{statusWord(c, t)}</span>
              {manage && open && c.verifiedAt === null && c.status !== "expired" && me !== null && me !== c.addedBy?.userId && me !== holderUserId && (
                <button type="button" className="sec sm" data-testid={`hr-cred-verify-${c.id}`} onClick={() => { void run(() => verifyHrCredential(id, c.id)); }}>
                  {t("hrStaff.cred.verify")}
                </button>
              )}
            </div>
          ))}
          {adding && <CredentialForm onSubmit={(b) => run(() => addHrCredential(id, b))} onCancel={() => setAdding(false)} />}
        </>
      )}
      {data.isError && <p role="alert" className="err">{adminErrorMessage(data.error)}</p>}
      {error !== null && <p role="alert" data-testid="hr-cred-error" className="err">{error}</p>}
    </section>
  );
}

function CredentialForm({ onSubmit, onCancel }: {
  onSubmit: (b: Parameters<typeof addHrCredential>[1]) => Promise<void>; onCancel: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [key, setKey] = useState<(typeof HR_CREDENTIAL_KEYS_WEB)[number]>(HR_CREDENTIAL_KEYS_WEB[0]);
  const [reference, setReference] = useState("");
  const [from, setFrom] = useState(istToday());
  const [to, setTo] = useState("");
  return (
    <form className="hr-form" data-testid="hr-cred-form" onSubmit={(e) => {
      e.preventDefault();
      void onSubmit({ credentialKey: key, reference: reference.trim(), validFrom: from, ...(to === "" ? {} : { validTo: to }) });
    }}>
      <label className="lbl">{t("hrStaff.cred.kind")}
        <select className="in" data-testid="hr-cred-key" value={key} onChange={(e) => setKey(e.target.value as typeof key)}>
          {HR_CREDENTIAL_KEYS_WEB.map((k) => <option key={k} value={k}>{t(`hrStaff.cred.names.${k}`)}</option>)}
        </select>
      </label>
      <label className="lbl">{t("hrStaff.cred.reference")}<input className="in mo" data-testid="hr-cred-reference" required maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} /></label>
      <label className="lbl">{t("hrStaff.cred.validFrom")}<input type="date" className="in" required value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="lbl">{t("hrStaff.cred.validTo")}<input type="date" className="in" data-testid="hr-cred-valid-to" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      <FormButtons onCancel={onCancel} label={t("hrStaff.save")} testId="hr-cred-save" />
    </form>
  );
}

export function PrivilegesSection({ id, manage, open }: { id: string; manage: boolean; open: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorText = useErrorText();
  const data = useQuery({ queryKey: ["hr", "privileges", id], queryFn: () => hrPrivileges(id) });
  const [granting, setGranting] = useState(false);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<HrPrivilegesReply>): Promise<void> => {
    setError(null);
    try {
      qc.setQueryData(["hr", "privileges", id], await fn());
      setGranting(false);
      setWithdrawing(null);
      await qc.invalidateQueries({ queryKey: ["hr", "staff"] });
    } catch (e) { setError(errorText(e)); }
  };
  const list = data.data?.privileges ?? [];
  return (
    <section data-testid="hr-section-privileges">
      <div className="shrow">
        <h3 className="sh">{t("hrStaff.section.privileges")}</h3>
        {manage && open && !granting && (
          <button type="button" className="link" data-testid="hr-act-grant" onClick={() => { setError(null); setGranting(true); }}>{t("hrStaff.priv.grant")}</button>
        )}
      </div>
      {data.data !== undefined && list.length === 0 && <p className="hint" style={{ margin: 0 }}>{t("hrStaff.priv.none")}</p>}
      {list.map((p) => (
        <PrivilegeLine key={p.id} p={p} canWithdraw={manage && open && p.withdrawnOn === null} withdrawing={withdrawing === p.id}
          onWithdraw={() => { setError(null); setWithdrawing(p.id); }} onCancel={() => setWithdrawing(null)}
          onConfirm={(reason) => run(() => withdrawHrPrivilege(id, p.id, reason))} />
      ))}
      {granting && <GrantForm onSubmit={(b) => run(() => grantHrPrivilege(id, b))} onCancel={() => setGranting(false)} />}
      {data.isError && <p role="alert" className="err">{adminErrorMessage(data.error)}</p>}
      {error !== null && <p role="alert" data-testid="hr-priv-error" className="err">{error}</p>}
    </section>
  );
}

function PrivilegeLine({ p, canWithdraw, withdrawing, onWithdraw, onCancel, onConfirm }: {
  p: HrPrivilegeView; canWithdraw: boolean; withdrawing: boolean; onWithdraw: () => void; onCancel: () => void; onConfirm: (reason: string) => Promise<void>;
}): React.ReactElement {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const when = p.withdrawnOn !== null ? t("hrStaff.priv.withdrawnOn", { date: showDate(p.withdrawnOn) }) : t("hrStaff.priv.reviewOn", { date: showDate(p.reviewDueOn) });
  return (
    <div className="rolecard" data-testid={`hr-priv-${p.id}`} style={p.withdrawnOn !== null ? { opacity: 0.6 } : undefined}>
      <span className="t">
        <b>{p.procedure}</b>
        <span>{t("hrStaff.priv.grantedOn", { date: showDate(p.grantedOn) })} · {when}</span>
      </span>
      {p.reviewDue && <span className="au-pill hr-cred-expiring">{t("hrStaff.priv.reviewDue")}</span>}
      {canWithdraw && !withdrawing && <button type="button" className="sec sm" data-testid={`hr-priv-withdraw-${p.id}`} onClick={onWithdraw}>{t("hrStaff.priv.withdraw")}</button>}
      {withdrawing && (
        <form className="hr-form" data-testid="hr-priv-withdraw-form" onSubmit={(e) => { e.preventDefault(); if (reason.trim() !== "") void onConfirm(reason.trim()); }}>
          <label className="lbl">{t("hrStaff.reason")}<input className="in" data-testid="hr-priv-reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <FormButtons onCancel={onCancel} label={t("hrStaff.priv.withdraw")} testId="hr-priv-withdraw-save" danger />
        </form>
      )}
    </div>
  );
}

function GrantForm({ onSubmit, onCancel }: { onSubmit: (b: Parameters<typeof grantHrPrivilege>[1]) => Promise<void>; onCancel: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [procedure, setProcedure] = useState("");
  const [on, setOn] = useState(istToday());
  return (
    <form className="hr-form" data-testid="hr-priv-form" onSubmit={(e) => { e.preventDefault(); void onSubmit({ procedure: procedure.trim(), grantedOn: on }); }}>
      <label className="lbl">{t("hrStaff.priv.procedure")}<input className="in" data-testid="hr-priv-procedure" required maxLength={120} value={procedure} onChange={(e) => setProcedure(e.target.value)} /></label>
      <label className="lbl">{t("hrStaff.priv.grantedOnLabel")}<input type="date" className="in" required max={istToday()} value={on} onChange={(e) => setOn(e.target.value)} /></label>
      <FormButtons onCancel={onCancel} label={t("hrStaff.priv.grant")} testId="hr-priv-save" />
    </form>
  );
}

function FormButtons({ onCancel, label, testId, danger = false }: { onCancel: () => void; label: string; testId: string; danger?: boolean }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div style={{ display: "flex", gap: 8 }}>
      <button type="submit" className="pri" data-testid={testId} style={danger ? { background: "var(--red)", borderColor: "var(--red)" } : undefined}>{label}</button>
      <button type="button" className="sec" onClick={onCancel}>{t("hrStaff.cancel")}</button>
    </div>
  );
}
