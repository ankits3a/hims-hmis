import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { joinHrStaff } from "../lib/hr-api";
import { CloseIcon } from "./admin-user-drawer";
import { HR_GRADES, HR_TYPES, istToday } from "./hr-staff-model";
import { earnsOvertimeByDefault } from "../../../../packages/contracts/src/hr-overtime";
import type { HrDuplicateMatch, HrJoinBody } from "../../../../packages/contracts/src/hr-staff";

/**
 * #1178 HR-0 — NEW STAFF, in one step: who, the first job, and whether a login is needed. The server
 * sets the probation default, creates the joining checklist and refuses a taken staff code or PIN.
 * A matching mobile comes back as `possible_duplicate`; the drawer lists the matches and asks once
 * more ("This is a different person"), which resends with `confirmDistinct`.
 */
export function NewStaffDrawer({ departments, onClose, onJoined }: {
  departments: { id: string; name: string }[]; onClose: () => void; onJoined: (id: string) => Promise<void>;
}): React.ReactElement {
  const { t } = useTranslation();
  const [f, setF] = useState({
    staffCode: "", fullName: "", mobile: "", email: "", joiningDate: istToday(), employmentType: "permanent",
    departmentId: "", designation: "", grade: "", contractEndsOn: "", attendancePin: "", needsLogin: true, overtime: "",
  });
  const [matches, setMatches] = useState<HrDuplicateMatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>): void => {
    const v = e.target instanceof HTMLInputElement && e.target.type === "checkbox" ? e.target.checked : e.target.value;
    setF((o) => ({ ...o, [k]: v }));
    if (k === "mobile") setMatches(null);
  };

  const submit = async (confirmDistinct: boolean): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const opt = (v: string): string | undefined => (v.trim() === "" ? undefined : v.trim());
    const body: HrJoinBody = {
      staffCode: f.staffCode.trim(), fullName: f.fullName.trim(), joiningDate: f.joiningDate,
      employmentType: f.employmentType as HrJoinBody["employmentType"], needsLogin: f.needsLogin,
      mobile: opt(f.mobile), email: opt(f.email), departmentId: opt(f.departmentId), designation: opt(f.designation),
      grade: opt(f.grade), contractEndsOn: opt(f.contractEndsOn), attendancePin: opt(f.attendancePin),
      ...(f.overtime === "" ? {} : { earnsOvertime: f.overtime === "yes" }),
      ...(confirmDistinct ? { confirmDistinct: true } : {}),
    };
    try {
      const r = await joinHrStaff(body);
      await onJoined(r.id);
    } catch (e) {
      const code = adminErrorCode(e);
      if (code === "possible_duplicate" && e instanceof ApiError) {
        setMatches(((e.body as { matches?: HrDuplicateMatch[] }).matches) ?? []);
      } else {
        setError(code !== null && t(`hrStaff.error.${code}`, { defaultValue: "" }) !== "" ? t(`hrStaff.error.${code}`) : adminErrorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="au-drawer wide" data-testid="hr-new-staff-drawer" aria-labelledby="hr-new-title"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="dh">
        <div className="t"><h2 id="hr-new-title" className="nm" style={{ margin: 0 }}>{t("hrStaff.newStaff")}</h2></div>
        <button type="button" className="x" aria-label={t("hrStaff.close")} onClick={onClose}><CloseIcon /></button>
      </div>
      <form className="au-new-form" onSubmit={(e) => { e.preventDefault(); void submit(false); }}>
        <div className="db">
          <section>
            <h3 className="sh">{t("hrStaff.section.person")}</h3>
            <label className="field"><span className="lbl">{t("hrStaff.fullName")}</span>
              <input className="in" data-testid="hr-new-name" required maxLength={120} value={f.fullName} onChange={set("fullName")} /></label>
            <div className="pair">
              <label className="field"><span className="lbl">{t("hrStaff.staffCode")}</span>
                <input className="in mo" data-testid="hr-new-code" required maxLength={20} value={f.staffCode} onChange={set("staffCode")} /></label>
              <label className="field"><span className="lbl">{t("hrStaff.mobile")}</span>
                <input className="in mo" data-testid="hr-new-mobile" inputMode="tel" maxLength={14} value={f.mobile} onChange={set("mobile")} /></label>
            </div>
            <label className="field"><span className="lbl">{t("hrStaff.email")}</span>
              <input className="in" type="email" maxLength={120} value={f.email} onChange={set("email")} /></label>
          </section>
          <section>
            <h3 className="sh">{t("hrStaff.section.job")}</h3>
            <div className="pair">
              <label className="field"><span className="lbl">{t("hrStaff.joined")}</span>
                <input className="in" type="date" required value={f.joiningDate} onChange={set("joiningDate")} /></label>
              <label className="field"><span className="lbl">{t("hrStaff.type")}</span>
                <select className="in" data-testid="hr-new-type" value={f.employmentType} onChange={set("employmentType")}>
                  {HR_TYPES.map((k) => <option key={k} value={k}>{t(`hrStaff.types.${k}`)}</option>)}
                </select></label>
            </div>
            {f.employmentType === "fixed_term" && (
              <label className="field"><span className="lbl">{t("hrStaff.contractEnds")}</span>
                <input className="in" type="date" required value={f.contractEndsOn} onChange={set("contractEndsOn")} /></label>
            )}
            <label className="field"><span className="lbl">{t("hrStaff.department")}</span>
              <select className="in" value={f.departmentId} onChange={set("departmentId")}>
                <option value="">{t("hrStaff.none")}</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select></label>
            <div className="pair">
              <label className="field"><span className="lbl">{t("hrStaff.designation")}</span>
                <input className="in" maxLength={80} value={f.designation} onChange={set("designation")} /></label>
              <label className="field"><span className="lbl">{t("hrStaff.grade")}</span>
                <select className="in" value={f.grade} onChange={set("grade")}>
                  <option value="">{t("hrStaff.none")}</option>
                  {HR_GRADES.map((g) => <option key={g} value={g}>{t(`hrStaff.grades.${g}`)}</option>)}
                </select></label>
            </div>
            <label className="field"><span className="lbl">{t("hrOvertime.earns")}</span>
              <select className="in" data-testid="hr-new-overtime" value={f.overtime} onChange={set("overtime")}>
                <option value="">{t(earnsOvertimeByDefault(f.grade || null, f.employmentType) ? "hrOvertime.defaultYes" : "hrOvertime.defaultNo")}</option>
                <option value="yes">{t("hrOvertime.yes")}</option>
                <option value="no">{t("hrOvertime.no")}</option>
              </select></label>
            <p className="hint" style={{ margin: 0 }}>{t("hrStaff.probationHint")}</p>
          </section>
          <section>
            <h3 className="sh">{t("hrStaff.section.links")}</h3>
            <label className="field"><span className="lbl">{t("hrStaff.pinLabel")}</span>
              <input className="in mo" maxLength={40} value={f.attendancePin} onChange={set("attendancePin")} /></label>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}>
              <input type="checkbox" data-testid="hr-new-needs-login" checked={f.needsLogin} onChange={set("needsLogin")} />
              {t("hrStaff.needsLoginBox")}
            </label>
          </section>
          {matches !== null && (
            <section data-testid="hr-new-duplicates">
              <p className="err">{t("hrStaff.duplicate")}</p>
              {matches.map((m) => (
                <div key={`${m.kind}-${m.id}`} className="rolecard"><span className="t"><b>{m.name}</b><span>{m.staffCode} · {t(`hrStaff.matchKind.${m.kind}`)}</span></span></div>
              ))}
            </section>
          )}
          {error !== null && <p role="alert" className="err" data-testid="hr-new-error">{error}</p>}
        </div>
        <div className="df">
          {matches === null ? (
            <button type="submit" className="pri" data-testid="hr-new-save" disabled={busy}>{t("hrStaff.join")}</button>
          ) : (
            <button type="button" className="pri" data-testid="hr-new-distinct" disabled={busy} onClick={() => void submit(true)}>{t("hrStaff.differentPerson")}</button>
          )}
          <button type="button" className="sec" onClick={onClose}>{t("hrStaff.cancel")}</button>
        </div>
      </form>
    </aside>
  );
}
