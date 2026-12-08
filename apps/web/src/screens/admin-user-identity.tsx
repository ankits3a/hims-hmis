import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SubmitButton } from "../components/submit-button";
import { adminErrorCode, adminErrorMessage, setUserIdentity } from "../lib/admin-api";
import type { AttendanceLinkState, WireAdminUser, WireUserIdentity } from "../lib/admin-api";

/** The state is a WORD first; the colour only repeats it. */
export const LINK_COLOUR: Record<AttendanceLinkState, string> = { linked: "var(--green)", not_linked: "var(--dim)", two_matches: "var(--gold)" };

/**
 * ═══ MOBILE AND AADHAAR, IN THE DRAWER (owner 2026-10-09; in place since #1161) ═══
 *
 * The two things the attendance machine's list is matched to a login by. They used to sit behind an
 * "Edit" dialog; the owner asked for them in the same box as the roles (2026-12-08), so they are
 * edited here, in the drawer's "Attendance & ID" section.
 *
 * The mobile is shown and edited as it is. The Aadhaar is typed ONCE and is never shown again: the
 * server validates it, keeps a keyed hash and the last four digits, and answers `XXXX XXXX 0124` — so
 * this box holds the number only while it is typed, and empties the moment it is saved or cancelled.
 *
 * With no linking key on the server an Aadhaar cannot be hashed and so cannot be taken: the box is
 * disabled and one line says why. The mobile works regardless.
 */
export function IdentityFields({ user, identity, aadhaarConfigured, onChanged }: {
  user: WireAdminUser;
  identity: WireUserIdentity | null;
  aadhaarConfigured: boolean;
  onChanged: (next: WireUserIdentity, said: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [mobile, setMobile] = useState("");
  const [aadhaar, setAadhaar] = useState("");
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A different person, or the same person after a save: the boxes start from what the server holds.
  useEffect(() => {
    setMobile(identity?.mobile ?? "");
    setAadhaar("");
    setChanging(false);
    setError(null);
  }, [user.id, identity?.mobile, identity?.aadhaar]);

  const refusal = (e: unknown): string => {
    const code = adminErrorCode(e);
    if (code === "mobile_invalid" || code === "aadhaar_invalid" || code === "aadhaar_key_not_configured") return t(`adminUsers.identity.error.${code}`);
    if (code === "user_not_found") return t("adminUsers.error.user_not_found");
    return adminErrorMessage(e);
  };

  const send = async (body: { mobile?: string | null; aadhaar?: string | null }, said: string): Promise<void> => {
    setError(null);
    try {
      const next = await setUserIdentity(user.id, body);
      setAadhaar("");
      setChanging(false);
      onChanged(next, t(said, { username: user.username }));
    } catch (e) {
      setError(refusal(e));
    }
  };

  const aadhaarSet = identity?.aadhaar ?? null;
  const typing = aadhaarConfigured && (aadhaarSet === null || changing);
  const row: React.CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 };
  const small: React.CSSProperties = { padding: "0 10px", height: 30, fontSize: 11.5 };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="admin-identity-fields">
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label className="tag" htmlFor={`identity-mobile-${user.id}`}>{t("adminUsers.identity.mobile")}</label>
        <div style={row}>
          <input
            id={`identity-mobile-${user.id}`} data-testid="admin-identity-mobile" className="in mo" inputMode="numeric" autoComplete="off" maxLength={16}
            style={{ flex: "1 1 160px", minWidth: 0, height: 32, fontSize: 13 }}
            value={mobile} onChange={(e) => setMobile(e.target.value)}
          />
          <SubmitButton plain type="button" className="pri" style={small} data-testid="admin-identity-mobile-save"
            disabled={mobile.trim() === "" || mobile.trim() === (identity?.mobile ?? "")}
            onClick={() => send({ mobile: mobile.trim() }, "adminUsers.identity.mobileSaved")}>
            {t("adminUsers.identity.save")}
          </SubmitButton>
          {identity?.mobile != null && (
            <SubmitButton plain type="button" className="sec" style={small} data-testid="admin-identity-mobile-remove"
              onClick={() => send({ mobile: null }, "adminUsers.identity.mobileRemoved")}>
              {t("adminUsers.identity.remove")}
            </SubmitButton>
          )}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label className="tag" htmlFor={`identity-aadhaar-${user.id}`}>{t("adminUsers.identity.aadhaar")}</label>
        {aadhaarSet !== null && !changing && (
          <div style={row}>
            <span className="mo" data-testid="admin-identity-aadhaar-masked" style={{ flex: "1 1 160px", fontSize: 13.5, fontWeight: 600, letterSpacing: ".04em" }}>{aadhaarSet}</span>
            <button type="button" className="sec" style={small} disabled={!aadhaarConfigured} data-testid="admin-identity-aadhaar-change"
              onClick={() => { setError(null); setChanging(true); }}>
              {t("adminUsers.identity.change")}
            </button>
            <SubmitButton plain type="button" className="sec" style={small} data-testid="admin-identity-aadhaar-remove"
              onClick={() => send({ aadhaar: null }, "adminUsers.identity.aadhaarRemoved")}>
              {t("adminUsers.identity.remove")}
            </SubmitButton>
          </div>
        )}
        {(aadhaarSet === null || changing) && (
          <div style={row}>
            <input
              id={`identity-aadhaar-${user.id}`} data-testid="admin-identity-aadhaar" className="in mo" inputMode="numeric" maxLength={14}
              /* Never offered back by the browser, never remembered by it. */
              autoComplete="off" disabled={!typing} placeholder={typing ? "0000 0000 0000" : ""}
              style={{ flex: "1 1 160px", minWidth: 0, height: 32, fontSize: 13, opacity: typing ? 1 : 0.55 }}
              value={aadhaar} onChange={(e) => setAadhaar(e.target.value)}
            />
            <SubmitButton plain type="button" className="pri" style={small} data-testid="admin-identity-aadhaar-save" disabled={!typing || aadhaar.trim() === ""}
              onClick={() => send({ aadhaar: aadhaar.trim() }, "adminUsers.identity.aadhaarSaved")}>
              {t("adminUsers.identity.save")}
            </SubmitButton>
            {changing && (
              <button type="button" className="sec" style={small} onClick={() => { setAadhaar(""); setChanging(false); setError(null); }}>
                {t("adminUsers.identity.cancel")}
              </button>
            )}
          </div>
        )}
        <p data-testid="admin-identity-aadhaar-hint" style={{ margin: 0, fontSize: 11, color: aadhaarConfigured ? "var(--dim)" : "var(--gold)", fontWeight: aadhaarConfigured ? 400 : 600 }}>
          {t(aadhaarConfigured ? "adminUsers.identity.aadhaarHint" : "adminUsers.identity.aadhaarNotConfigured")}
        </p>
      </div>

      {error !== null && (
        <p role="alert" data-testid="admin-identity-error" style={{ margin: 0, fontSize: 12.5, fontWeight: 600, color: "var(--red)" }}>{error}</p>
      )}
    </div>
  );
}
