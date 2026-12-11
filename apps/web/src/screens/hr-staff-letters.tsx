import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { hrLetters, issueHrLetter, openLetterWindow, printLetterInto } from "../lib/hr-letters-api";
import { showDate } from "./hr-staff-model";
import type { HrLetterKind } from "../../../../packages/contracts/src/hr-letters";
import type { HrStaffRecord } from "../../../../packages/contracts/src/hr-staff";

/**
 * #1183 HR-5 — the drawer's Letters section: the register (number, kind, issued on, by whom, "Replaced"
 * once superseded) and, for `hr.staff.manage`, Issue and Print. The kind picker offers only what the
 * record's state allows (the server refuses the rest anyway); appointment asks for the monthly gross.
 * After issuing, the letter opens in a new window for printing or saving as PDF.
 */
const KINDS: readonly HrLetterKind[] = ["appointment", "confirmation", "relieving", "experience"];
const NO_APPOINTMENT = ["outsourced", "to_confirm"];

/** The kinds the record's state allows: the server's own rules, mirrored for the picker. */
export function allowedKinds(r: Pick<HrStaffRecord, "employmentType" | "confirmedOn" | "lifecycle">): HrLetterKind[] {
  return KINDS.filter((k) => {
    if (k === "appointment") return r.employmentType !== null && !NO_APPOINTMENT.includes(r.employmentType);
    if (k === "confirmation") return r.confirmedOn !== null;
    return r.lifecycle === "on_notice" || r.lifecycle === "left";
  });
}

export function LettersSection({ id, manage, record }: { id: string; manage: boolean; record: HrStaffRecord }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ["hr", "letters", id], queryFn: () => hrLetters(id) });
  const [issuing, setIssuing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kinds = allowedKinds(record);
  const errorText = (e: unknown): string => {
    const code = adminErrorCode(e);
    return code !== null && t(`hrLetters.error.${code}`, { defaultValue: "" }) !== "" ? t(`hrLetters.error.${code}`) : adminErrorMessage(e);
  };

  /** The window is opened in the click; the letter is written into it once the server answers. */
  const print = async (letterId: string, w: Window | null = openLetterWindow()): Promise<void> => {
    if (w === null) { setError(t("hrLetters.blocked")); return; }
    try { await printLetterInto(w, letterId); } catch (e) { setError(errorText(e)); }
  };
  const issue = async (kind: HrLetterKind, monthlyGross: number | null): Promise<void> => {
    setError(null);
    const w = openLetterWindow();
    try {
      const r = await issueHrLetter(id, { kind, ...(monthlyGross === null ? {} : { monthlyGross }) });
      setIssuing(false);
      await qc.invalidateQueries({ queryKey: ["hr", "letters", id] });
      await qc.invalidateQueries({ queryKey: ["hr", "history", id] });
      await print(r.id, w);
    } catch (e) {
      w?.close();
      setError(errorText(e));
    }
  };

  const list = data.data?.letters ?? [];
  return (
    <section data-testid="hr-section-letters">
      <div className="shrow">
        <h3 className="sh">{t("hrLetters.section")}</h3>
        {manage && !issuing && (
          <button type="button" className="link" data-testid="hr-letters-issue" disabled={kinds.length === 0}
            title={kinds.length === 0 ? t("hrLetters.noneAllowed") : undefined}
            onClick={() => { setError(null); setIssuing(true); }}>{t("hrLetters.issue")}</button>
        )}
      </div>
      {data.data !== undefined && list.length === 0 && <p className="hint" style={{ margin: 0 }}>{t("hrLetters.none")}</p>}
      {list.map((l) => (
        <div key={l.id} className="rolecard" data-testid={`hr-letter-${l.id}`} style={l.supersededBy !== null ? { opacity: 0.6 } : undefined}>
          <span className="t">
            <b className="mo">{l.number}</b>
            <span>{t(`hrLetters.kind.${l.kind}`)} · {showDate(l.issuedOn)}{l.issuedBy === null ? "" : ` · ${l.issuedBy.name}`}</span>
          </span>
          {l.supersededBy !== null && <span className="au-pill">{t("hrLetters.replaced")}</span>}
          {manage && (
            <button type="button" className="sec sm" data-testid={`hr-letter-print-${l.id}`} onClick={() => { setError(null); void print(l.id); }}>
              {t("hrLetters.print")}
            </button>
          )}
        </div>
      ))}
      {issuing && <IssueForm kinds={kinds} onSubmit={issue} onCancel={() => setIssuing(false)} />}
      {data.isError && <p role="alert" className="err">{adminErrorMessage(data.error)}</p>}
      {error !== null && <p role="alert" data-testid="hr-letters-error" className="err">{error}</p>}
    </section>
  );
}

function IssueForm({ kinds, onSubmit, onCancel }: {
  kinds: HrLetterKind[]; onSubmit: (kind: HrLetterKind, monthlyGross: number | null) => Promise<void>; onCancel: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [kind, setKind] = useState<HrLetterKind | "">(kinds[0] ?? "");
  const [gross, setGross] = useState("");
  return (
    <form className="hr-form" data-testid="hr-letters-form" onSubmit={(e) => {
      e.preventDefault();
      if (kind === "") return;
      void onSubmit(kind, kind === "appointment" ? Number(gross) : null);
    }}>
      <label className="lbl">{t("hrLetters.kindLabel")}
        <select className="in" data-testid="hr-letters-kind" required value={kind} onChange={(e) => setKind(e.target.value as HrLetterKind)}>
          {kinds.map((k) => <option key={k} value={k}>{t(`hrLetters.kind.${k}`)}</option>)}
        </select>
      </label>
      {kind === "appointment" && (
        <label className="lbl">{t("hrLetters.gross")}
          <input className="in mo" data-testid="hr-letters-gross" type="number" inputMode="numeric" min={1} step={1} required value={gross} onChange={(e) => setGross(e.target.value)} />
          <span className="hint">{t("hrLetters.grossHint")}</span>
        </label>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit" className="pri" data-testid="hr-letters-save" disabled={kind === ""}>{t("hrLetters.save")}</button>
        <button type="button" className="sec" onClick={onCancel}>{t("hrLetters.cancel")}</button>
      </div>
    </form>
  );
}
