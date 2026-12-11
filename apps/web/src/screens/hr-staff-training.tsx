import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { hrStaffTraining, voidHrTrainingRecord } from "../lib/hr-training-api";
import { showDate } from "./hr-staff-model";
import type { HrTrainingRecordView, HrTrainingStatusView } from "../../../../packages/contracts/src/hr-training";

/**
 * #1181 HR-3 — the drawer's Training section: every active course with the person's status word and its
 * date (the server's, at today), the records newest first, and Void with a reason for `hr.staff.manage`.
 */
type T = (key: string, opts?: Record<string, unknown>) => string;

export function useTrainingErrorText(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    const code = adminErrorCode(e);
    return code !== null && t(`hrTraining.error.${code}`, { defaultValue: "" }) !== "" ? t(`hrTraining.error.${code}`) : adminErrorMessage(e);
  };
}

/** The date beside a status word: "valid until", "due", "ended", or nothing. */
export function statusDate(s: Pick<HrTrainingStatusView, "status" | "dueOn" | "validUntil">, t: T): string {
  if (s.status === "not_needed") return "";
  if (s.dueOn !== null) return t("hrTraining.dueOn", { date: showDate(s.dueOn) });
  if (s.validUntil === null) return s.status === "done" ? t("hrTraining.noEnd") : "";
  return t(s.status === "overdue" ? "hrTraining.ended" : "hrTraining.validUntil", { date: showDate(s.validUntil) });
}

export function TrainingSection({ id, manage, open }: { id: string; manage: boolean; open: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorText = useTrainingErrorText();
  const data = useQuery({ queryKey: ["hr", "training", "staff", id], queryFn: () => hrStaffTraining(id) });
  const [voiding, setVoiding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const doVoid = async (recordId: string, reason: string): Promise<void> => {
    setError(null);
    try {
      qc.setQueryData(["hr", "training", "staff", id], await voidHrTrainingRecord(recordId, reason));
      setVoiding(null);
      await qc.invalidateQueries({ queryKey: ["hr", "staff"] });
      await qc.invalidateQueries({ queryKey: ["hr", "training", "due"] });
    } catch (e) { setError(errorText(e)); }
  };
  const courses = data.data?.courses ?? [];
  return (
    <section data-testid="hr-section-training">
      <h3 className="sh">{t("hrTraining.section")}</h3>
      {data.data !== undefined && courses.length === 0 && <p className="hint" style={{ margin: 0 }}>{t("hrTraining.noCourses")}</p>}
      {courses.map((c) => (
        <div key={c.courseKey} className="rolecard" data-testid={`hr-training-course-${c.courseKey}`} style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }}>
          <span style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
            <b style={{ minWidth: 0 }}>{t(`hrTraining.course.${c.courseKey}`, { defaultValue: c.name })}</b>
            <span className={`au-pill hr-training-${c.status}`}>{t(`hrTraining.status.${c.status}`)}</span>
          </span>
          {statusDate(c, t) !== "" && <span className="hint">{statusDate(c, t)}</span>}
          {c.history.map((r) => (
            <RecordLine key={r.id} r={r} canVoid={manage && open && r.voidedAt === null} voiding={voiding === r.id}
              onVoid={() => { setError(null); setVoiding(r.id); }} onCancel={() => setVoiding(null)} onConfirm={(reason) => doVoid(r.id, reason)} />
          ))}
        </div>
      ))}
      {data.isError && <p role="alert" className="err">{adminErrorMessage(data.error)}</p>}
      {error !== null && <p role="alert" data-testid="hr-training-error" className="err">{error}</p>}
    </section>
  );
}

function RecordLine({ r, canVoid, voiding, onVoid, onCancel, onConfirm }: {
  r: HrTrainingRecordView; canVoid: boolean; voiding: boolean; onVoid: () => void; onCancel: () => void; onConfirm: (reason: string) => Promise<void>;
}): React.ReactElement {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const voided = r.voidedAt !== null;
  return (
    <div data-testid={`hr-training-record-${r.id}`} style={{ fontSize: 12.5, display: "flex", flexDirection: "column", gap: 4, opacity: voided ? 0.6 : 1 }}>
      <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <span style={voided ? { textDecoration: "line-through" } : undefined}>
          {t("hrTraining.doneOn", { date: showDate(r.doneOn) })}{r.trainerName === null ? "" : ` · ${r.trainerName}`}
        </span>
        {canVoid && !voiding && <button type="button" className="link" data-testid={`hr-training-void-${r.id}`} onClick={onVoid}>{t("hrTraining.void")}</button>}
      </span>
      {voided && <span className="hr-why">{t("hrTraining.voided", { reason: r.voidReason ?? "", name: r.voidedBy?.name ?? "" })}</span>}
      {voiding && (
        <form className="hr-form" data-testid="hr-training-void-form" onSubmit={(e) => { e.preventDefault(); if (reason.trim() !== "") void onConfirm(reason.trim()); }}>
          <label className="lbl">{t("hrTraining.reason")}
            <input className="in" data-testid="hr-training-void-reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" className="pri" data-testid="hr-training-void-save" style={{ background: "var(--red)", borderColor: "var(--red)" }}>{t("hrTraining.void")}</button>
            <button type="button" className="sec" onClick={onCancel}>{t("hrTraining.cancel")}</button>
          </div>
        </form>
      )}
    </div>
  );
}
