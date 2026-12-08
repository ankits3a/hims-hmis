import { useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SubmitButton } from "../components/submit-button";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { linkPerson, mapPanelFor, unlinkPerson } from "../lib/attendance-links-api";
import type { WireAdminUser } from "../lib/admin-api";
import type { WireMapPerson } from "../lib/attendance-links-api";

const ERRORS = ["person_linked", "login_linked", "login_inactive", "no_match", "reason_has_number", "bad_body", "unknown_person", "not_linked"] as const;
/** The server's floor for a hand mapping's reason (`links.controller.ts` `linkBody`). */
export const MIN_REASON = 10;

/** `2026-12-07` → `7 Dec 2026`, without the browser's time zone moving the day. */
export function shortDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (y === undefined || m === undefined || d === undefined) return iso;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1] ?? "";
  return `${d} ${month} ${y}`;
}

/**
 * ═══ MAP THIS LOGIN TO ITS PERSON ON THE ATTENDANCE MACHINE (#1161) ═══
 *
 * In the Users drawer, under mobile and Aadhaar. Mapped: the person, their machine, how they were
 * mapped, and Unmap with a short reason. Not mapped: the machine people who MATCH this login by mobile
 * or Aadhaar come first (one click maps them), then a search of the whole list by name, pin,
 * department or post. Each person shows what tells two namesakes apart: pin, department, post, when
 * they joined, whether they have left, and the machine of their last punch with its date.
 *
 * A person who matches by neither key maps only with the administrator's reason (owner 2026-12-08,
 * decision 0105): the server records it, with who, in the audit event. The SERVER decides every map.
 */
export function AttendanceMap({ user, onDone }: { user: WireAdminUser; onDone: (said: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [unmapping, setUnmapping] = useState(false);
  const [unmapReason, setUnmapReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const key = ["admin", "attendance-map", user.id] as const;
  const panel = useQuery({ queryKey: [...key, q.trim()], queryFn: () => mapPanelFor(user.id, q), placeholderData: keepPreviousData, retry: false });

  const said = (e: unknown): string => {
    const code = adminErrorCode(e);
    return code !== null && (ERRORS as readonly string[]).includes(code) ? t(`adminUsers.map.error.${code}`) : adminErrorMessage(e);
  };
  const settle = async (message: string): Promise<void> => {
    setPicked(null); setReason(""); setUnmapping(false); setUnmapReason(""); setError(null);
    onDone(message);
    await Promise.all([
      qc.invalidateQueries({ queryKey: key }),
      qc.invalidateQueries({ queryKey: ["admin", "users", "identity"] }),
      qc.invalidateQueries({ queryKey: ["attendance", "links"] }),
    ]);
  };
  const map = async (p: WireMapPerson, why?: string): Promise<void> => {
    setError(null);
    try {
      await linkPerson(p.pin, user.id, why);
      await settle(t("adminUsers.map.mappedSaid", { username: user.username, name: p.name, pin: p.pin }));
    } catch (e) { setError(said(e)); }
  };
  const unmap = async (p: WireMapPerson): Promise<void> => {
    setError(null);
    try {
      const out = await unlinkPerson(p.pin, unmapReason.trim());
      await settle(`${t("adminUsers.map.unmappedSaid", { username: user.username, pin: p.pin })}${out.relinksOnSync ? ` ${t("adminUsers.map.relinks")}` : ""}`);
    } catch (e) { setError(said(e)); }
  };

  const data = panel.data;
  const small: React.CSSProperties = { padding: "0 10px", height: 30, fontSize: 11.5 };
  const errorLine = error !== null && <p role="alert" data-testid="admin-map-error" style={{ margin: 0, fontSize: 12.5, fontWeight: 600, color: "var(--red)" }}>{error}</p>;

  if (panel.isError) return <p className="hint" style={{ margin: 0 }}>{adminErrorMessage(panel.error)}</p>;
  if (data === undefined) return <p className="hint" style={{ margin: 0 }}>{t("adminUsers.map.loading")}</p>;

  if (data.mapped !== null) {
    const p = data.mapped;
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div className="box" data-testid="admin-mapped-card" style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: "var(--green)", textTransform: "uppercase", letterSpacing: ".04em" }}>
            {t("adminUsers.map.mappedTo")} · {t(`adminUsers.map.by.${p.login?.source ?? "mobile"}`)}
          </span>
          <PersonLines p={p} own />
        </div>
        {!unmapping ? (
          <div><button type="button" className="sec" style={small} data-testid="admin-unmap" onClick={() => { setError(null); setUnmapping(true); }}>{t("adminUsers.map.unmap")}</button></div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <input className="in" data-testid="admin-unmap-reason" aria-label={t("adminUsers.map.unmapReason")} placeholder={t("adminUsers.map.unmapReason")} maxLength={200}
              style={{ flex: "1 1 180px", minWidth: 0, height: 32, fontSize: 12.5 }} value={unmapReason} onChange={(e) => setUnmapReason(e.target.value)} />
            <SubmitButton plain type="button" className="sec danger" style={small} data-testid="admin-unmap-confirm" disabled={unmapReason.trim() === ""} onClick={() => unmap(p)}>
              {t("adminUsers.map.unmap")}
            </SubmitButton>
            <button type="button" className="sec" style={small} onClick={() => { setUnmapping(false); setUnmapReason(""); setError(null); }}>{t("adminUsers.map.cancel")}</button>
          </div>
        )}
        {errorLine}
      </div>
    );
  }

  const matching = data.people.filter((p) => p.match !== null);
  const searched = data.people.filter((p) => p.match === null);
  const row = (p: WireMapPerson): React.ReactElement => {
    const taken = p.login !== null;
    const open = picked === p.pin;
    return (
      <li key={p.pin} data-testid={`admin-map-row-${p.pin}`} className="box" style={{ listStyle: "none", padding: "9px 11px", display: "flex", flexDirection: "column", gap: 6, opacity: taken ? 0.6 : 1 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0 }}><PersonLines p={p} /></div>
          {!taken && (p.match !== null ? (
            <SubmitButton plain type="button" className="pri" style={small} data-testid={`admin-map-go-${p.pin}`} onClick={() => map(p)}>{t("adminUsers.map.map")}</SubmitButton>
          ) : (
            <button type="button" className="sec" style={small} data-testid={`admin-map-go-${p.pin}`} aria-expanded={open}
              onClick={() => { setError(null); setReason(""); setPicked(open ? null : p.pin); }}>
              {t("adminUsers.map.map")}…
            </button>
          ))}
        </div>
        {open && (
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <p style={{ margin: 0, fontSize: 11.5, color: "var(--ink)" }}>{t("adminUsers.map.reasonWhy")}</p>
            <input className="in" data-testid="admin-map-reason" aria-label={t("adminUsers.map.reasonLabel")} placeholder={t("adminUsers.map.reasonPlaceholder")} maxLength={200}
              style={{ height: 32, fontSize: 12.5 }} value={reason} onChange={(e) => setReason(e.target.value)} />
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <SubmitButton plain type="button" className="pri" style={small} data-testid="admin-map-confirm" disabled={reason.trim().length < MIN_REASON} onClick={() => map(p, reason.trim())}>
                {t("adminUsers.map.mapAnyway")}
              </SubmitButton>
              <button type="button" className="sec" style={small} onClick={() => { setPicked(null); setReason(""); }}>{t("adminUsers.map.cancel")}</button>
              <span style={{ fontSize: 11, color: "var(--dim)" }}>{t("adminUsers.map.reasonHint")}</span>
            </div>
          </div>
        )}
      </li>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }} data-testid="admin-map-panel">
      <span className="tag">{t("adminUsers.map.matchesTitle")}</span>
      {matching.length === 0
        ? <p className="hint" style={{ margin: 0 }} data-testid="admin-map-no-matches">{t("adminUsers.map.noMatches")}</p>
        : <ul style={{ margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>{matching.map(row)}</ul>}
      <input className="in" data-testid="admin-map-search" aria-label={t("adminUsers.map.search")} placeholder={t("adminUsers.map.search")}
        style={{ height: 32, fontSize: 12.5 }} value={q} onChange={(e) => { setQ(e.target.value); setPicked(null); }} />
      {q.trim().length >= 2 && searched.length === 0 && <p className="hint" style={{ margin: 0 }}>{t("adminUsers.map.noneFound")}</p>}
      {searched.length > 0 && <ul style={{ margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>{searched.map(row)}</ul>}
      {errorLine}
    </div>
  );
}

/** What tells two people of one name apart. No mobile and no Aadhaar: only the last four that MATCH. */
function PersonLines({ p, own = false }: { p: WireMapPerson; own?: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const chip: React.CSSProperties = { fontSize: 10.5, fontWeight: 700, padding: "1px 7px", borderRadius: 9, whiteSpace: "nowrap" };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
      <span style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        <b style={{ fontSize: 13 }}>{p.name}</b>
        <span className="mo" style={{ fontSize: 11.5, color: "var(--dim)" }}>{t("adminUsers.map.pin", { pin: p.pin })}</span>
        {p.status !== "active" && <span style={{ ...chip, background: "var(--line)", color: "var(--ink)" }}>{t("adminUsers.map.left")}</span>}
        {p.match === "mobile" && <span style={{ ...chip, background: "rgba(14,107,78,.12)", color: "var(--green)" }}>{t("adminUsers.map.mobileMatches", { last4: p.last4 ?? "" })}</span>}
        {p.match === "aadhaar" && <span style={{ ...chip, background: "rgba(14,107,78,.12)", color: "var(--green)" }}>{t("adminUsers.map.aadhaarMatches")}</span>}
      </span>
      <span style={{ fontSize: 12, color: "var(--ink)" }}>{[p.dept, p.post].filter((x) => x !== null && x !== "").join(" · ") || "—"}</span>
      <span style={{ fontSize: 11.5, color: "var(--dim)" }}>
        {p.lastPunch === null ? t("adminUsers.map.noPunch") : t("adminUsers.map.lastPunch", { device: p.lastPunch.device ?? "—", day: shortDay(p.lastPunch.day) })}
        {p.joiningDate !== null && ` · ${t("adminUsers.map.joined", { date: shortDay(p.joiningDate) })}`}
      </span>
      {p.login === null && p.needsAttention !== null && <span style={{ fontSize: 11.5, color: "var(--gold)" }}>{t(`attendanceLinks.reason.${p.needsAttention}`)}</span>}
      {p.login !== null && !own && <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--gold)" }}>{t("adminUsers.map.takenBy", { username: p.login.username })}</span>}
    </div>
  );
}
