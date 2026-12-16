import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, ApiError } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { listDues } from "../../lib/billing-api";
import { dayMonthIst, fmtPaise } from "../../lib/format";
import { listPatientAppointments, patientTimeline, todayIst } from "../../lib/opd-api";
import { slotClock, upcomingOf } from "../../lib/appointment-view";
import { guardianRelationLabel } from "../../lib/patients-api";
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

/** A heading that is ALWAYS drawn, so nothing below it moves when its read lands. */
function Section({ title, compact, side = false, children }: {
  title: string; compact: boolean; children: React.ReactNode;
  /** #1212 — on the narrow row a short section sits BESIDE its label, one line instead of two. */
  side?: boolean;
}): React.ReactElement {
  if (compact && side) {
    return (
      <section style={{ display: "flex", flexWrap: "nowrap", gap: 10, alignItems: "baseline", marginTop: 10 }}>
        <div className="tag" style={{ color: "var(--dim)", width: 92, flexShrink: 0 }}>{title}</div>
        <div style={{ minWidth: 0, flex: "1 1 0" }}>{children}</div>
      </section>
    );
  }
  return (
    <section style={{ marginTop: compact ? 12 : 18 }}>
      <div className="tag" style={{ color: "var(--dim)" }}>{title}</div>
      <div style={{ marginTop: compact ? 5 : 7 }}>{children}</div>
    </section>
  );
}

/** Body text in this column: the size the clerk reads at a glance, never the faint grey. */
const body = { fontSize: 13, color: "var(--ink)", lineHeight: "19px" } as const;
const plain = { fontSize: 13, color: "var(--dim)", lineHeight: "19px" } as const;
/** A fetched section's placeholder: quiet, and the height of one row so the column does not jump. */
const quiet = { fontSize: 12, color: "var(--faint)", lineHeight: "19px" } as const;

/**
 * #1212 — ONE source for the preview's reads, used by the wide rail (`SearchPreview`) and by the
 * narrow desk's row (`InlinePreview`). Keyed and settled exactly as #1208 built it.
 */
function usePreviewData(hit: WirePatientHit) {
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

  const reading = t("registrationCounter.history.reading");
  const p = ready ? detail.data?.patient : undefined;
  const addressParts = p === undefined
    ? [hit.district]
    : [p.addressLine, p.district ?? hit.district, p.stateName, p.pincode];
  const address = addressParts.map((x) => (x ?? "").trim()).filter((x) => x !== "").join(", ");

  return {
    ready, takesMoney, mayBook, timeline, theirs, dues, credit, reading, address,
    refused: ready && timeline.error instanceof ApiError && timeline.error.status === 403,
    addressText: address !== "" ? address : ready && detail.isPending ? reading : t("registrationCounter.preview.noAddress"),
    /* ── history: newest first, three, date · department · doctor ── */
    visits: [...(timeline.data?.items ?? [])]
      .sort((a, b) => (b.openedAt || b.serviceDate).localeCompare(a.openedAt || a.serviceDate))
      .slice(0, VISITS),
    next: upcomingOf(theirs.data?.items, todayIst())[0],
    duesPaise: (dues.data?.items ?? []).reduce((sum, row) => sum + row.outstandingPaise, 0),
    doctorOf: (doctorId: string): string | undefined => d.summaries.find((x) => x.doctor.id === doctorId)?.doctor.displayName,
    deptOf: (deptId: string): string | undefined => d.departments.find((x) => x.id === deptId)?.name,
  };
}

type PreviewData = ReturnType<typeof usePreviewData>;

/** Visits, the next booking, and dues with credit — or, on a refused history, a line saying so (D7). */
function PreviewSections({ data, compact }: { data: PreviewData; compact: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const { ready, timeline, theirs, dues, credit, reading, visits, next, duesPaise, doctorOf, deptOf } = data;
  if (data.refused) {
    return <div data-testid="preview-refused" style={{ ...plain, marginTop: compact ? 10 : 18 }}>{t("registrationCounter.preview.refused")}</div>;
  }
  return (
    <>
      {/* A list stacks under its label; "no visits yet" (or a placeholder) sits beside it, one line. */}
      <Section compact={compact} side={!ready || timeline.isPending || visits.length === 0} title={t(compact ? "registrationCounter.preview.short.visits" : "registrationCounter.preview.visits")}>
        {!ready || timeline.isPending ? <div style={quiet}>{reading}</div>
          : timeline.isError ? <div style={plain}>{t("registrationCounter.preview.unavailable")}</div>
          : visits.length === 0 ? <div data-testid="preview-visits-none" style={plain}>{t("registrationCounter.preview.noVisits")}</div>
          : (
            <div data-testid="preview-visit-list">
              {visits.map((v, i) => (
                <div
                  key={v.encounterId}
                  data-testid="preview-visit"
                  style={{ display: "flex", flexWrap: "nowrap", gap: 10, alignItems: "baseline", padding: compact ? "3px 0" : "5px 0", borderTop: i === 0 ? "none" : "1px solid var(--line2)" }}
                >
                  <span className="mo" style={{ fontSize: 12, color: "var(--dim)", width: 46, flexShrink: 0 }}>{dayMonthIst(v.serviceDate)}</span>
                  <span style={{ ...body, minWidth: 0, flex: "1 1 0", overflowWrap: "anywhere" }}>
                    {v.departmentName ?? t("registrationCounter.history.unknownDept")}
                    {v.doctorName === null ? null : <span style={{ color: "var(--dim)" }}> · {v.doctorName.replace(/^Dr\.\s+/, "Dr.\u00a0")}</span>}
                  </span>
                </div>
              ))}
            </div>
          )}
      </Section>

      {data.mayBook ? (
        <Section compact={compact} side title={t(compact ? "registrationCounter.preview.short.upcoming" : "registrationCounter.preview.upcoming")}>
          {!ready || theirs.isPending ? <div style={quiet}>{reading}</div>
            : theirs.isError ? <div style={plain}>{t("registrationCounter.preview.unavailable")}</div>
            : next === undefined ? <div data-testid="preview-upcoming-none" style={plain}>{t("registrationCounter.preview.noneBooked")}</div>
            : (
              <div data-testid="preview-upcoming" style={body}>
                <span className="mo" style={{ fontWeight: 700, color: "var(--green)" }}>{dayMonthIst(next.serviceDate)} · {slotClock(next.slotStart)}</span>
                {[doctorOf(next.doctorId), deptOf(next.departmentId)].some((x) => x !== undefined) ? (
                  <div style={{ color: "var(--dim)" }}>{[doctorOf(next.doctorId), deptOf(next.departmentId)].filter((x) => x !== undefined && x !== "").join(" · ")}</div>
                ) : null}
              </div>
            )}
        </Section>
      ) : null}

      {data.takesMoney ? (
        <Section compact={compact} side title={t(compact ? "registrationCounter.preview.short.money" : "registrationCounter.preview.money")}>
          {!ready || dues.isPending ? <div style={quiet}>{reading}</div> : dues.isError ? null : duesPaise > 0 ? (
            <div data-testid="preview-dues" style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              <span className="mo" style={{ fontSize: compact ? 17 : 19, fontWeight: 700, color: "var(--gold)" }}>{rs(duesPaise)}</span>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--gold)" }}>{t("registrationCounter.preview.dueWord")}</span>
            </div>
          ) : (
            <div data-testid="preview-dues" style={plain}>{t("registrationCounter.preview.noDues")}</div>
          )}
          {ready && credit !== undefined ? (
            <div data-testid="preview-credit" style={{ ...body, marginTop: 3, color: credit.totalAvailablePaise > 0 ? "var(--green)" : "var(--dim)", fontWeight: credit.totalAvailablePaise > 0 ? 600 : 400 }}>
              {t("profile.credit.chip", { amount: fmtPaise(credit.totalAvailablePaise) })}
            </div>
          ) : null}
        </Section>
      ) : null}
    </>
  );
}

/**
 * #1212 — THE NARROW DESK'S PREVIEW, under the tapped row and inside its card (no card of its own).
 * The row above it already says name, UHID, age, gender, phone and guardian, so this adds only what
 * the row cannot: the address, the visits, the next booking and the money. No key hint — a phone
 * is tapped. A tap inside it must not reach the row (which would close it).
 */
export function InlinePreview({ hit }: { hit: WirePatientHit }): React.ReactElement {
  const { t } = useTranslation();
  const data = usePreviewData(hit);
  return (
    <div
      data-testid="inline-preview"
      onClick={(e) => e.stopPropagation()}
      style={{ flex: "1 1 100%", width: "100%", minWidth: 0, marginTop: 4, paddingTop: 10, borderTop: "1px solid var(--line2)", cursor: "default" }}
    >
      <section style={{ display: "flex", flexWrap: "nowrap", gap: 10, alignItems: "baseline" }}>
        <div className="tag" style={{ color: "var(--dim)", width: 92, flexShrink: 0 }}>{t("registrationCounter.preview.address")}</div>
        <div data-testid="preview-address" style={{ ...(data.address === "" ? plain : body), minWidth: 0, flex: "1 1 0" }}>{data.addressText}</div>
      </section>
      <PreviewSections data={data} compact />
    </div>
  );
}

export function SearchPreview({ hit }: { hit: WirePatientHit }): React.ReactElement {
  const { t } = useTranslation();
  const data = usePreviewData(hit);
  const { address, addressText } = data;

  /* ── identity: from the hit at once, the address when the detail read lands ── */
  const age = ageOf(hit.dob);
  const sex = t(`registrationCounter.preview.sex.${hit.administrativeGender.toLowerCase()}`, { defaultValue: hit.administrativeGender });
  const who = [age === "" ? null : /^\d+$/.test(age) ? t("registrationCounter.preview.years", { n: age }) : age, sex, hit.phone ?? t("registrationCounter.preview.noMobile")]
    .filter((x) => x !== null).join(" · ");
  const relation = hit.guardian == null ? null
    : guardianRelationLabel(t, hit.guardian.relation, hit.administrativeGender);

  /*
    #1208, REVISED 2026-12-16 — the preview OWNS the left column, edge to edge: no card inside the
    rail, no day figures under it. The column is a flex stack so the key hint sits at its foot.
  */
  return (
    <div data-testid="search-preview" style={{ display: "flex", flexDirection: "column", minHeight: "100%", padding: "18px 18px 14px", boxSizing: "border-box" }}>
      <div className="tag" style={{ color: "var(--green)" }}>{t("registrationCounter.preview.title")}</div>
      <div data-testid="preview-name" style={{ fontSize: 17, fontWeight: 700, lineHeight: "22px", marginTop: 8, letterSpacing: "-.005em" }}>{hit.name}</div>
      <div className="mo" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink)", marginTop: 2 }}>{hit.uhid}</div>
      <div data-testid="preview-who" style={{ ...body, marginTop: 10 }}>{who}</div>
      <div data-testid="preview-guardian" style={{ ...body, marginTop: 2 }}>
        {relation === null || hit.guardian == null ? <span style={{ color: "var(--dim)" }}>{t("registrationCounter.find.noGuardian")}</span> : (
          <><span style={{ color: "var(--dim)" }}>{relation}:</span> <span style={{ fontWeight: 600 }}>{hit.guardian.name}</span></>
        )}
      </div>
      <div data-testid="preview-address" style={{ ...(address === "" ? plain : body), marginTop: 2 }}>{addressText}</div>

      <PreviewSections data={data} compact={false} />

      <div style={{ marginTop: "auto", paddingTop: 16 }}>
        <div style={{ fontSize: 11, color: "var(--dim)", lineHeight: "16px", borderTop: "1px solid var(--line2)", paddingTop: 9 }}>
          <span className="kb">↑</span> <span className="kb">↓</span> {t("registrationCounter.preview.move")} · <span className="kb">⏎</span> {t("registrationCounter.preview.hold")}
        </div>
      </div>
    </div>
  );
}
