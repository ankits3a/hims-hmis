import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, ApiError } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { listDues } from "../../lib/billing-api";
import { dayMonthIst, fmtPaise } from "../../lib/format";
import { listPatientAppointments, patientTimeline, todayIst } from "../../lib/opd-api";
import { slotClock, upcomingOf } from "../../lib/appointment-view";
import { guardianRelationKey } from "../../lib/patients-api";
import type { WirePatientHit } from "../../lib/patients-api";
import { usePatientCredit } from "../../components/patient-credit";
import { ageOf, rs } from "./model";
import { useDesk } from "./session";

/**
 * ═══ #1208 — THE PREVIEW: WHO THE SELECTED ROW IS, BEFORE ANYBODY IS HELD ═══
 *
 * Owner 2026-12-16: *"when I click on the second or third patient, a small description is shown on
 * the left side column, so that the user could decide which patient is the right patient."* A wrong
 * "this is them" is how a second record for a person already on file was made at the front desk.
 *
 * WHAT IT READS, AND WHY NOTHING IS NEW. Every read here is one the opened file's rail already makes,
 * through the same route and therefore the same permission check: `GET /patients/:id` (the detail
 * `hold` reads, for the address), the timeline, the booked appointments, the dues and the credit —
 * under the dossier's own query keys, so "this is them" after a preview finds them cached.
 *
 * WHAT IT DOES NOT DO. It does not hold the person: `s.person` stays null and the column still says
 * "nobody in hand". A visit line says when, where and with whom — never the diagnosis, which is on
 * the wire and stays off a screen that faces the counter queue (the dossier's FD-16 rule).
 *
 * D7 — a refused history (403) means this seat may not see this patient's visits; the preview then
 * keeps to who they are, and draws no visit, booking or money at all, whatever the other reads said.
 */

const VISITS = 3;
/** Arrow-key travel through eight rows must not fire five reads per row passed over. */
const SETTLE_MS = 150;

type Detail = { patient: { addressLine?: string | null; district?: string | null; stateName?: string | null; pincode?: string | null } };

function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

function Section({ title, children }: { title: string; children: React.ReactNode }): React.ReactElement {
  return (
    <>
      <div className="tag" style={{ marginTop: 16 }}>{title}</div>
      <div style={{ marginTop: 6 }}>{children}</div>
    </>
  );
}

const plain = { fontSize: 12, color: "var(--dim)", lineHeight: "17px" } as const;

export function SearchPreview({ hit }: { hit: WirePatientHit }): React.ReactElement {
  const d = useDesk();
  const { t } = useTranslation();
  const { can } = useAuth();
  const settledId = useSettled(hit.id, SETTLE_MS);
  /* Reads are keyed by the SETTLED id; nothing they return is drawn until it is this row's. */
  const ready = settledId === hit.id;
  const id = settledId;
  /* FD-26 — the money reads belong to the seats that take money, exactly as on the opened file. */
  const takesMoney = d.seat === "counter" || d.seat === "billing";
  const mayBook = can("opd.appointments.read");

  const detail = useQuery({
    queryKey: ["d1", "patient-detail", id],
    queryFn: () => api<Detail>("GET", `/patients/${encodeURIComponent(id)}`),
    enabled: ready,
    staleTime: 60_000,
    retry: false,
  });
  const timeline = useQuery({
    queryKey: ["d1", "timeline", id],
    queryFn: () => patientTimeline(id),
    enabled: ready,
    staleTime: 60_000,
    retry: false,
  });
  const theirs = useQuery({
    queryKey: ["d1", "their-appointments", id],
    queryFn: () => listPatientAppointments(id),
    enabled: ready && mayBook,
    staleTime: 30_000,
    retry: false,
  });
  const dues = useQuery({
    queryKey: ["d1", "dues", id],
    queryFn: () => listDues(id),
    enabled: ready && takesMoney,
    staleTime: 30_000,
    retry: false,
  });
  const credit = usePatientCredit(ready && takesMoney ? id : null);

  const refused = ready && timeline.error instanceof ApiError && timeline.error.status === 403;
  const reading = t("registrationCounter.history.reading");

  /* ── identity: from the hit at once, the address when the detail read lands ── */
  const age = ageOf(hit.dob);
  const sex = t(`registrationCounter.preview.sex.${hit.administrativeGender.toLowerCase()}`, { defaultValue: hit.administrativeGender });
  const who = [age === "" ? null : /^\d+$/.test(age) ? t("registrationCounter.preview.years", { n: age }) : age, sex, hit.phone ?? t("registrationCounter.preview.noMobile")]
    .filter((x) => x !== null).join(" · ");
  const p = ready ? detail.data?.patient : undefined;
  const addressParts = p === undefined
    ? [hit.district]
    : [p.addressLine, p.district ?? hit.district, p.stateName, p.pincode];
  const address = addressParts.map((x) => (x ?? "").trim()).filter((x) => x !== "").join(", ");
  const addressText = address !== "" ? address : ready && detail.isPending ? reading : t("registrationCounter.preview.noAddress");

  const relation = hit.guardian == null ? null
    : t(guardianRelationKey(hit.guardian.relation, hit.administrativeGender), { defaultValue: hit.guardian.relation ?? "" });

  /* ── history: newest first, three, date · department · doctor ── */
  const visits = [...(timeline.data?.items ?? [])]
    .sort((a, b) => (b.openedAt || b.serviceDate).localeCompare(a.openedAt || a.serviceDate))
    .slice(0, VISITS);
  const next = upcomingOf(theirs.data?.items, todayIst())[0];
  const duesPaise = (dues.data?.items ?? []).reduce((sum, row) => sum + row.outstandingPaise, 0);

  return (
    <div data-testid="search-preview" className="box" style={{ marginTop: 12, padding: "12px 13px" }}>
      <div className="tag">{t("registrationCounter.preview.title")}</div>
      <div data-testid="preview-name" style={{ fontSize: 15, fontWeight: 600, lineHeight: "19px", marginTop: 6 }}>{hit.name}</div>
      <div className="mo" style={{ fontSize: 11, color: "var(--dim)", marginTop: 1 }}>{hit.uhid}</div>
      <div data-testid="preview-who" style={{ fontSize: 12, color: "var(--ink)", marginTop: 6, lineHeight: "17px" }}>{who}</div>
      <div data-testid="preview-guardian" style={{ ...plain, marginTop: 3 }}>
        {relation === null || hit.guardian == null ? t("registrationCounter.find.noGuardian") : (
          <><span>{relation}:</span> <span style={{ color: "var(--ink)", fontWeight: 500 }}>{hit.guardian.name}</span></>
        )}
      </div>
      <div data-testid="preview-address" style={{ ...plain, marginTop: 3 }}>{addressText}</div>

      {refused ? (
        <div data-testid="preview-refused" style={{ ...plain, marginTop: 14 }}>{t("registrationCounter.preview.refused")}</div>
      ) : (
        <>
          <Section title={t("registrationCounter.preview.visits")}>
            {!ready || timeline.isPending ? <div style={plain}>{reading}</div>
              : timeline.isError ? <div style={plain}>{t("registrationCounter.preview.unavailable")}</div>
              : visits.length === 0 ? <div data-testid="preview-visits-none" style={plain}>{t("registrationCounter.preview.noVisits")}</div>
              : (
                <div data-testid="preview-visit-list">
                  {visits.map((v) => (
                    <div key={v.encounterId} data-testid="preview-visit" style={{ display: "flex", gap: 8, alignItems: "baseline", padding: "4px 0", borderBottom: "1px solid var(--line2)" }}>
                      <span className="mo" style={{ fontSize: 11, color: "var(--dim)", width: 50, flexShrink: 0 }}>{dayMonthIst(v.serviceDate)}</span>
                      <span style={{ fontSize: 12, minWidth: 0, lineHeight: "16px" }}>
                        {v.departmentName ?? t("registrationCounter.history.unknownDept")}
                        {v.doctorName === null ? null : <span style={{ color: "var(--dim)" }}> · {v.doctorName.replace(/^Dr\.\s*/, "")}</span>}
                      </span>
                    </div>
                  ))}
                </div>
              )}
          </Section>

          {mayBook ? (
            <Section title={t("registrationCounter.preview.upcoming")}>
              {!ready || theirs.isPending ? <div style={plain}>{reading}</div>
                : theirs.isError ? <div style={plain}>{t("registrationCounter.preview.unavailable")}</div>
                : next === undefined ? <div data-testid="preview-upcoming-none" style={plain}>{t("registrationCounter.preview.noneBooked")}</div>
                : (
                  <div data-testid="preview-upcoming" style={{ fontSize: 12, lineHeight: "17px" }}>
                    <span className="mo" style={{ fontWeight: 700, color: "var(--green)" }}>{dayMonthIst(next.serviceDate)} · {slotClock(next.slotStart)}</span>
                    <div style={{ color: "var(--dim)" }}>
                      {[d.summaries.find((x) => x.doctor.id === next.doctorId)?.doctor.displayName, d.departments.find((x) => x.id === next.departmentId)?.name]
                        .filter((x) => x !== undefined && x !== "").join(" · ")}
                    </div>
                  </div>
                )}
            </Section>
          ) : null}

          {takesMoney ? (
            <Section title={t("registrationCounter.preview.money")}>
              {!ready || dues.isPending ? <div style={plain}>{reading}</div> : dues.isError ? null : (
                <div data-testid="preview-dues" style={{ fontSize: 12, lineHeight: "17px", color: duesPaise > 0 ? "var(--gold)" : "var(--dim)", fontWeight: duesPaise > 0 ? 600 : 400 }}>
                  {duesPaise > 0 ? t("registrationCounter.preview.due", { amount: rs(duesPaise) }) : t("registrationCounter.preview.noDues")}
                </div>
              )}
              {ready && credit !== undefined ? (
                <div data-testid="preview-credit" style={{ fontSize: 12, lineHeight: "17px", marginTop: 2, color: credit.totalAvailablePaise > 0 ? "var(--green)" : "var(--dim)" }}>
                  {t("profile.credit.chip", { amount: fmtPaise(credit.totalAvailablePaise) })}
                </div>
              ) : null}
            </Section>
          ) : null}
        </>
      )}

      <div style={{ fontSize: 11, color: "var(--dim)", marginTop: 12, lineHeight: "16px" }}>
        <span className="kb">↑</span> <span className="kb">↓</span> {t("registrationCounter.preview.move")} · <span className="kb">⏎</span> {t("registrationCounter.preview.hold")}
      </div>
    </div>
  );
}
