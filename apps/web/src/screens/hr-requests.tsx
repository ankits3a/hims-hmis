import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PaperScreen } from "../components/paper-screen";
import { useAuth } from "../lib/auth";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { applyCorrection, declineCorrection, fetchCorrections } from "../lib/hr-me-api";
import { HrTabs } from "./hr-training";
import { namedDate } from "./my-hr";
import type { HrCorrectionRow } from "../../../../packages/contracts/src/hr-me";
import "./admin-users.css";
import "./hr-staff.css";

/**
 * ═══ #1182 HR-4 — REQUESTS (`/hr/requests`, `hr.staff.manage`) ═══
 *
 * The open correction requests people filed about their own details: who, which field, what it is now
 * and what they ask for. Apply changes the record through the same path as editing it in the drawer
 * (same audit event, same history); Decline needs a note, which only the person reads.
 */
export function HrRequests(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const manage = can("hr.staff.manage");
  const list = useQuery({ queryKey: ["hr", "corrections", "open"], queryFn: () => fetchCorrections("open"), enabled: manage });
  const rows = list.data?.items ?? [];
  return (
    <PaperScreen testId="hr-requests" style={{ padding: "18px 22px 18px", gap: 16 }}>
      <div className="au hr" style={{ display: "contents" }}>
        <div className="au-head">
          <h1>{t("hrRequests.heading")}</h1>
          <HrTabs current="requests" />
          <span className="au-grow" />
        </div>
        {!manage && <p className="hr-msg" data-testid="hr-requests-forbidden">{t("hrRequests.forbidden")}</p>}
        {manage && list.isPending && <p className="hr-msg">{t("hrRequests.loading")}</p>}
        {manage && list.isError && <p className="hr-msg err" role="alert">{adminErrorMessage(list.error)}</p>}
        {manage && list.data !== undefined && rows.length === 0 && <p className="hr-msg" data-testid="hr-requests-none">{t("hrRequests.none")}</p>}
        {rows.map((r) => <RequestRow key={r.id} r={r} />)}
      </div>
    </PaperScreen>
  );
}

function RequestRow({ r }: { r: HrCorrectionRow }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const done = (): void => { setError(null); void qc.invalidateQueries({ queryKey: ["hr", "corrections"] }); void qc.invalidateQueries({ queryKey: ["hr", "staff"] }); };
  const fail = (e: unknown): void => {
    const code = adminErrorCode(e);
    setError(code !== null && t(`hrRequests.error.${code}`, { defaultValue: "" }) !== "" ? t(`hrRequests.error.${code}`) : adminErrorMessage(e));
  };
  const apply = useMutation({ mutationFn: () => applyCorrection(r.id), onSuccess: done, onError: fail });
  const decline = useMutation({ mutationFn: () => declineCorrection(r.id, note.trim()), onSuccess: done, onError: fail });
  const shown = (v: string | null): string => (v === null || v === "" ? "—" : r.field === "date_of_birth" ? namedDate(v) : v);
  return (
    <div className="box" data-testid={`hr-request-${r.id}`} style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 14px" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "baseline" }}>
        <b>{r.fullName}</b>
        <span className="au-sub">{r.staffCode}</span>
        <span className="au-pill">{t(`myHr.field.${r.field}`)}</span>
        <span className="au-sub">{namedDate(r.createdAt.slice(0, 10))}</span>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 13 }}>
        <span><span className="dim">{t("hrRequests.now")}</span> <span data-testid="hr-request-current">{shown(r.currentValue)}</span></span>
        <span>→</span>
        <span><span className="dim">{t("hrRequests.asked")}</span> <b data-testid="hr-request-new">{shown(r.newValue)}</b></span>
      </div>
      {r.note !== null && <span className="dim" style={{ fontSize: 13 }}>{r.note}</span>}
      {error !== null && <p role="alert" className="hr-msg err" style={{ padding: 0 }}>{error}</p>}
      {!declining && (
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="pri" data-testid="hr-request-apply" disabled={apply.isPending} onClick={() => apply.mutate()}>{t("hrRequests.apply")}</button>
          <button type="button" className="sec" data-testid="hr-request-decline" onClick={() => setDeclining(true)}>{t("hrRequests.decline")}</button>
        </div>
      )}
      {declining && (
        <form style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
          onSubmit={(e) => { e.preventDefault(); if (note.trim() !== "") decline.mutate(); }}>
          <input data-testid="hr-request-note" value={note} maxLength={200} placeholder={t("hrRequests.note")} aria-label={t("hrRequests.note")}
            onChange={(e) => setNote(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
          <button type="submit" className="pri" data-testid="hr-request-decline-send" disabled={decline.isPending || note.trim() === ""}>{t("hrRequests.declineSend")}</button>
          <button type="button" className="sec" onClick={() => { setDeclining(false); setNote(""); }}>{t("hrRequests.cancel")}</button>
        </form>
      )}
    </div>
  );
}
