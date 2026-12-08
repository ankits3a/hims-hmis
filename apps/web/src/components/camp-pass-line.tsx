import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "../lib/auth";
import { dayWords, passStanding } from "../lib/camps-api";

/**
 * MEDICAL CAMPS #1156 D8 — what the front desk is told about a patient's camp pass, before the visit
 * opens: free till a date, or why it will not free this visit (used on / expired on). The server
 * frees the visit by itself; this line is so the desk can say it to the patient. Nothing when the
 * patient holds no pass, or the seat cannot open visits.
 */
export function CampPassLine({ patientId }: { patientId: string }): React.ReactElement | null {
  const { t } = useTranslation();
  const { can } = useAuth();
  const allowed = can("opd.visits.open");
  const q = useQuery({ queryKey: ["camps", "pass", patientId], queryFn: () => passStanding(patientId), enabled: allowed, staleTime: 30_000 });
  const s = q.data?.[0];
  if (!allowed || s === undefined || s.state === "none") return null;
  const text = s.state === "usable"
    ? t("camps.desk.usable", { code: s.code, day: dayWords(s.validTo ?? "") })
    : s.state === "used"
    ? t("camps.desk.used", { code: s.code, day: dayWords(s.usedOn ?? "") })
    : s.state === "expired"
    ? t("camps.desk.expired", { code: s.code, day: dayWords(s.validTo ?? "") })
    : t("camps.desk.notYet", { code: s.code });
  return (
    <div style={{ marginTop: 8 }} data-testid="camp-pass-line">
      <span className={s.state === "usable" ? "pill on" : "pill gd"}>{text}</span>
    </div>
  );
}
