import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PaperScreen } from "../components/paper-screen";
import { SubmitButton } from "../components/submit-button";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  CAMP_ROLES, CAMP_THEMES, campOptions, createCamp, dayWords, listCamps,
} from "../lib/camps-api";
import type { CampRole, CampTheme } from "../lib/camps-api";
import "./camps.css";

/**
 * MEDICAL CAMPS #1156 — `/camps`: the camps list and, for a holder of `camps.manage`, the new-camp form
 * (D1). A camp opens its day page (`camp-day.tsx`). Desk One's paper and pine (`.pp`) throughout, so
 * the camp screens read like the OPD desk the staff already know.
 */
export function errorText(e: unknown, fallback: string): string {
  if (e instanceof ApiError && typeof e.body === "object" && e.body !== null) {
    const m = (e.body as { message?: unknown }).message;
    if (typeof m === "string" && m.trim() !== "") return m;
    if (Array.isArray(m)) return m.map((x) => (typeof x === "object" && x !== null && "message" in x ? String((x as { message: unknown }).message) : String(x))).join("; ");
  }
  return fallback;
}

export function CampsHome(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const camps = useQuery({ queryKey: ["camps"], queryFn: listCamps });

  return (
    <PaperScreen testId="camps-home">
      <div className="camps">
        <div className="camps-head">
          <h1>{t("camps.title")}</h1>
          {can("camps.manage") && !creating ? (
            <button type="button" className="pri" data-testid="camps-new" onClick={() => setCreating(true)}>{t("camps.new")}</button>
          ) : null}
        </div>
        {creating ? <NewCamp onDone={(id) => { setCreating(false); if (id !== null) void navigate({ to: "/camps/$campId", params: { campId: id } }); }} /> : null}
        {camps.isLoading ? <p className="muted">{t("camps.loading")}</p> : null}
        {camps.data !== undefined && camps.data.length === 0 ? <p className="muted">{t("camps.none")}</p> : null}
        <div className="camps-list">
          {(camps.data ?? []).map((c) => (
            <button
              key={c.id} type="button" className="box camps-card" data-testid="camp-card"
              onClick={() => void navigate({ to: "/camps/$campId", params: { campId: c.id } })}
            >
              <b>{c.title}</b>
              <span>{dayWords(c.campDate)} · {c.place}</span>
              <span className="pill">{t(`camps.theme.${c.theme}`)}</span>
            </button>
          ))}
        </div>
      </div>
    </PaperScreen>
  );
}

function NewCamp({ onDone }: { onDone: (campId: string | null) => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const options = useQuery({ queryKey: ["camps", "options"], queryFn: campOptions });
  const [title, setTitle] = useState("");
  const [campDate, setCampDate] = useState("");
  const [place, setPlace] = useState("");
  const [theme, setTheme] = useState<CampTheme>("general");
  const [doctorIds, setDoctorIds] = useState<string[]>([]);
  const [doctorFilter, setDoctorFilter] = useState("");
  const [team, setTeam] = useState<{ userId: string; role: CampRole }[]>([]);
  const [pickUser, setPickUser] = useState("");
  const [pickRole, setPickRole] = useState<CampRole>("registration");
  const [validity, setValidity] = useState("15");
  const [discount, setDiscount] = useState("0");
  const [error, setError] = useState<string | null>(null);

  const doctors = useMemo(() => {
    const f = doctorFilter.trim().toLowerCase();
    return (options.data?.doctors ?? []).filter((d) => f === "" || d.displayName.toLowerCase().includes(f));
  }, [options.data, doctorFilter]);
  const staffName = (id: string) => {
    const s = options.data?.staff.find((u) => u.id === id);
    return s === undefined ? id : (s.fullName.trim() !== "" ? s.fullName : s.username);
  };
  const ready = title.trim() !== "" && /^\d{4}-\d{2}-\d{2}$/.test(campDate) && place.trim() !== "";

  async function save(key: string): Promise<void> {
    setError(null);
    try {
      const camp = await createCamp({
        title: title.trim(), campDate, place: place.trim(), theme, team, doctorIds,
        passValidityDays: Number(validity) || 15, testDiscountPercent: Number(discount) || 0,
      }, key);
      await qc.invalidateQueries({ queryKey: ["camps"] });
      onDone(camp.id);
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }

  return (
    <div className="box camps-form" data-testid="camps-new-form">
      <h2>{t("camps.newTitle")}</h2>
      <label>{t("camps.field.title")}<input className="in" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("camps.field.titleHint")} /></label>
      <div className="camps-row">
        <label>{t("camps.field.date")}<input className="in" type="date" value={campDate} onChange={(e) => setCampDate(e.target.value)} /></label>
        <label>{t("camps.field.theme")}
          <select className="in" value={theme} onChange={(e) => setTheme(e.target.value as CampTheme)}>
            {CAMP_THEMES.map((th) => <option key={th} value={th}>{t(`camps.theme.${th}`)}</option>)}
          </select>
        </label>
      </div>
      <label>{t("camps.field.place")}<input className="in" value={place} onChange={(e) => setPlace(e.target.value)} placeholder={t("camps.field.placeHint")} /></label>

      <fieldset>
        <legend>{t("camps.field.doctors")}</legend>
        <input className="in" value={doctorFilter} onChange={(e) => setDoctorFilter(e.target.value)} placeholder={t("camps.field.doctorFilter")} />
        <div className="camps-checks">
          {doctors.slice(0, 40).map((d) => (
            <label key={d.id} className="camps-check">
              <input
                type="checkbox" checked={doctorIds.includes(d.id)}
                onChange={(e) => setDoctorIds((prev) => e.target.checked ? [...prev, d.id] : prev.filter((x) => x !== d.id))}
              />
              {d.displayName}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>{t("camps.field.team")}</legend>
        <div className="camps-row">
          <select className="in" value={pickUser} onChange={(e) => setPickUser(e.target.value)} data-testid="camps-team-user">
            <option value="">{t("camps.field.pickStaff")}</option>
            {(options.data?.staff ?? []).map((u) => <option key={u.id} value={u.id}>{u.fullName.trim() !== "" ? u.fullName : u.username}</option>)}
          </select>
          <select className="in" value={pickRole} onChange={(e) => setPickRole(e.target.value as CampRole)}>
            {CAMP_ROLES.map((r) => <option key={r} value={r}>{t(`camps.role.${r}`)}</option>)}
          </select>
          <button
            type="button" className="sec" disabled={pickUser === ""}
            onClick={() => { setTeam((prev) => prev.some((m) => m.userId === pickUser && m.role === pickRole) ? prev : [...prev, { userId: pickUser, role: pickRole }]); setPickUser(""); }}
          >{t("camps.add")}</button>
        </div>
        {team.map((m) => (
          <div key={`${m.userId}|${m.role}`} className="drow">
            <span>{staffName(m.userId)} · {t(`camps.role.${m.role}`)}</span>
            <button type="button" className="sec" onClick={() => setTeam((prev) => prev.filter((x) => x !== m))}>{t("camps.remove")}</button>
          </div>
        ))}
      </fieldset>

      <div className="camps-row">
        <label>{t("camps.field.validity")}<input className="in mo" inputMode="numeric" value={validity} onChange={(e) => setValidity(e.target.value.replace(/\D/g, ""))} /></label>
        <label>{t("camps.field.discount")}<input className="in mo" inputMode="numeric" value={discount} onChange={(e) => setDiscount(e.target.value.replace(/\D/g, ""))} /></label>
      </div>
      {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
      <div className="camps-row">
        <SubmitButton plain type="button" className="pri" data-testid="camps-create" disabled={!ready} onClick={save}>{t("camps.create")}</SubmitButton>
        <button type="button" className="sec" onClick={() => onDone(null)}>{t("camps.cancel")}</button>
      </div>
    </div>
  );
}
