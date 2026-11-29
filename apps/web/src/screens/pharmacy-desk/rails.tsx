import { useQuery } from "@tanstack/react-query";
import { fetchPatientRail } from "../../lib/pharmacy-api";
import { useTranslation } from "react-i18next";
import { MessagesChip } from "./messages";
import { FLOW_STEPS, draftsFirst, flowIndex, holdOf, isMyDraft, initialsOf, queuedDay, shelfFlag, stageOf, ticketLabel, waitLabel, waitTone, whoLabel } from "./model";
import { istToday } from "./work";
import type { WaitTone } from "./model";
import type { WireCounterSummary, WireDispense, WireMyShift, WireQueueRow } from "../../lib/pharmacy-api";
import { CreditChip } from "../../components/patient-credit";

const TONE: Record<WaitTone, string> = { calm: "var(--dim)", warm: "var(--gold)", late: "var(--red)" };
const rupees = (paise: number): string => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

/**
 * THE LEFT RAIL — nobody in hand: the pharmacist's day and the keys this desk binds; somebody in
 * hand: who they are, what they are allergic to, and how far the ticket has come. PD-D5: the
 * pharmacy's left rail is the PATIENT; spec #1055 — 296 px, Desk One's `.rail`.
 */
export function Dossier({
  inHand, me, summary, shift = null, queued, onClear, paletteBound,
}: {
  inHand: WireDispense | null;
  me: string | null;
  summary: WireCounterSummary | null;
  /** PARITY P1 — this pharmacist's own shift; null on an older server, and the counter's figures stand in. */
  shift?: WireMyShift | null;
  queued: number;
  onClear: () => void;
  paletteBound: boolean;
}): React.ReactElement {
  const { t } = useTranslation();
  /* Who is at the window — one read when the ticket opens, never polled: it records a PHI access. */
  const rail = useQuery({
    queryKey: ["pharmacy", "patient-rail", inHand?.id ?? ""],
    queryFn: () => fetchPatientRail(inHand!.id),
    enabled: inHand !== null,
    staleTime: 5 * 60_000,
    retry: false,
  });
  if (inHand === null) {
    /*
      PARITY P1 — "SALES TODAY", where the board's "your day" sits. The first two rows are the
      PERSON's (their hand-overs; the money they took, by tender); the drawer is their own, by the
      close's own formula; the last two stay the counter's, because the line is everybody's.
    */
    const byMode = shift?.byMode;
    const modes = byMode === undefined ? "" : (["cash", "upi", "card"] as const)
      .filter((m) => byMode[m] > 0).map((m) => `${t(`pharmacyDesk.bill.mode.${m}`, { defaultValue: m })} ${rupees(byMode[m])}`).join(" · ");
    const day: { label: string; value: string; sub?: string; testId?: string }[] = shift !== null ? [
      { label: t("pharmacyDesk.day.handedOverMine"), value: String(shift.handedOver), testId: "desk-shift-handed" },
      /* OWNER RULING 2026-09-28 — BLIND COUNT: the money she took is not sent while her drawer is uncounted, so the row is not drawn. */
      ...(shift.takenPaise === undefined ? [] : [{ label: t("pharmacyDesk.day.moneyMine"), value: rupees(shift.takenPaise), ...(modes === "" ? {} : { sub: modes }), testId: "desk-shift-money" }]),
      ...(shift.returns + shift.refunds > 0 ? [{ label: t("pharmacyDesk.day.returnsRefunds"), value: `${String(shift.returns)} · ${String(shift.refunds)}`, testId: "desk-shift-returns" }] : []),
      /* OWNER RULING 2026-09-28 — BLIND COUNT: before her count the server leaves the expected figure off; the float is what she may see. */
      ...(shift.drawer === null ? [] : shift.drawer.expectedCashPaise === undefined
        ? [{ label: t("pharmacyDesk.day.drawerFloat"), value: rupees(shift.drawer.openingFloatPaise), testId: "desk-shift-drawer-float" }]
        : [{ label: t("pharmacyDesk.day.drawerHolds"), value: rupees(shift.drawer.expectedCashPaise), testId: "desk-shift-drawer" }]),
      /* Spec #1073 D7 — QRs voided or lapsed today: the money may have come anyway; check the UPI app. Names only, no amounts. */
      ...((shift.upiNotConfirmed ?? []).length === 0 ? [] : [{
        label: t("pharmacyDesk.day.upiToCheck"), value: String(shift.upiNotConfirmed!.length),
        sub: shift.upiNotConfirmed!.map((q) => q.label).join(", "), testId: "desk-shift-upi",
      }]),
      ...(summary === null ? [] : [{ label: t("pharmacyDesk.day.declined"), value: String(summary.declinedLines) }]),
      { label: t("pharmacyDesk.day.inLine"), value: String(queued) },
    ] : summary === null ? [] : [
      { label: t("pharmacyDesk.day.handedOver"), value: String(summary.handedOver) },
      /* OWNER RULING 2026-09-28 — BLIND COUNT: absent while this reader's drawer is uncounted. */
      ...(summary.billedPaise === undefined ? [] : [{ label: t("pharmacyDesk.day.money"), value: rupees(summary.billedPaise) }]),
      { label: t("pharmacyDesk.day.declined"), value: String(summary.declinedLines) },
      { label: t("pharmacyDesk.day.inLine"), value: String(queued) },
    ];
    /* The board's legend. Each key is bound where it acts: S with a typed slip, B on a line with batches, 1-4 at the bill. */
    const keys = [
      { k: "Q", what: t("pharmacyDesk.keys.q") },
      ...(paletteBound ? [{ k: "F8", what: t("pharmacyDesk.keys.f8") }] : []),
      { k: "S", what: t("pharmacyDesk.keys.s") },
      { k: "B", what: t("pharmacyDesk.keys.b") },
      { k: "1-4", what: t("pharmacyDesk.keys.tender") },
      { k: "N", what: t("pharmacyDesk.keys.n") },
      /* Spec #1055 — `A` adds a medicine by hand on the ticket; owner 2026-11-13 — `P` the paper prescription at the find. */
      { k: "A", what: t("pharmacyDesk.keys.a") },
      { k: "P", what: t("pharmacyDesk.keys.p") },
      { k: "F2", what: t("pharmacyDesk.keys.f2") },
      { k: "Esc", what: t("pharmacyDesk.keys.esc") },
    ];
    return (
      <aside className="rail" data-testid="desk-dossier" style={{ padding: "20px 18px" }}>
        <div className="tag">{t("pharmacyDesk.nobody")}</div>
        <p style={{ margin: "9px 0 0 0", fontSize: 12.5, lineHeight: "18px", color: "var(--dim)" }}>{t("pharmacyDesk.nobodyHint")}</p>
        <div className="tag" style={{ marginTop: 22 }}>{t("pharmacyDesk.day.title")}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 7, marginTop: 10 }}>
          {day.map((d) => (
            <div key={d.label} data-testid={d.testId}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <span style={{ flexGrow: 1, fontSize: 12.5, color: "var(--dim)" }}>{d.label}</span>
                <span className="mo" style={{ fontSize: 14, fontWeight: 600 }}>{d.value}</span>
              </div>
              {d.sub === undefined ? null : <div className="mo" style={{ fontSize: 11, color: "var(--faint)", textAlign: "right", marginTop: 1 }}>{d.sub}</div>}
            </div>
          ))}
        </div>
        <div className="tag" style={{ marginTop: 22 }}>{t("pharmacyDesk.keys.title")}</div>
        <div data-testid="desk-keys" style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>
          {keys.map((k) => (
            <div key={k.k} style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="kb">{k.k}</span>
              <span style={{ fontSize: 11.5, color: "var(--dim)" }}>{k.what}</span>
            </div>
          ))}
        </div>
      </aside>
    );
  }

  const p = inHand.patient;
  const step = flowIndex(stageOf(inHand, me));
  return (
    <aside className="rail" data-testid="desk-dossier" style={{ padding: "18px 18px 26px 18px" }}>
      <div style={{ display: "flex", gap: 11 }}>
        <div style={{
          width: 44, height: 44, borderRadius: 6, background: "var(--wash)", border: "1px solid var(--line)", display: "flex",
          alignItems: "center", justifyContent: "center", fontSize: 14, fontWeight: 600, color: "var(--dim)", flexShrink: 0,
        }}>{initialsOf(p)}</div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{whoLabel(p)}</div>
          <div className="mo" style={{ fontSize: 11, color: "var(--dim)", marginTop: 2 }}>
            {[rail.data?.ageYears == null ? null : t("pharmacyDesk.years", { n: rail.data.ageYears }),
              rail.data?.sex == null ? null : t(`pharmacyDesk.sex.${rail.data.sex}`, { defaultValue: rail.data.sex }),
              p.uhid].filter((x) => x !== null).join(" · ")}
          </div>
          {p.restricted ? <span className="pill gd" style={{ marginTop: 5 }}>{t("pharmacyDesk.sealedRecord")}</span> : <div style={{ marginTop: 5 }}><CreditChip patientId={p.id} testId="desk-credit" /></div>}
        </div>
      </div>
      <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap" }} data-testid="desk-allergies">
        {inHand.allergies.length === 0
          ? <span className="pill">{t("pharmacyDesk.noAllergy")}</span>
          : inHand.allergies.map((a) => (
            <span key={a.substance} className="pill rd">{t("pharmacyDesk.allergy", { substance: a.substance })}</span>
          ))}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 18 }} aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span key={i} style={{
            flexGrow: 1, height: 5, borderRadius: 3,
            background: i < step ? "var(--green)" : i === step ? "var(--ink)" : "var(--line)",
          }} />
        ))}
      </div>
      {/* One stage holds both "money owed" and "money taken"; a paid ticket's next act is the hand-over (walk finding). */}
      <div className="tag" style={{ marginTop: 7 }} data-testid="desk-flow">
        {t(`pharmacyDesk.flow.${inHand.status === "billed" && FLOW_STEPS[step] === "money" ? "handOver" : FLOW_STEPS[step]!}`)}
      </div>

      {/* The board's "benefits & links" and "on their account" — SHOWN. The bill asks before it applies anything. */}
      {(rail.data?.benefits ?? []).length === 0 && (rail.data?.account?.outstandingPaise ?? 0) === 0 ? null : (
        <div data-testid="desk-benefits" style={{ marginTop: 18, display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(rail.data?.benefits ?? []).map((b) => (
            <span key={b.cardCode} className={b.usable ? "pill on" : "pill"}>
              {b.usable ? t("pharmacyDesk.benefitHeld", { plan: b.planTitle }) : t("pharmacyDesk.benefitLapsed", { plan: b.planTitle })}
            </span>
          ))}
          {(rail.data?.account?.outstandingPaise ?? 0) === 0 ? null : (
            <span className="pill gd">{t("pharmacyDesk.owes", { amount: rupees(rail.data!.account!.outstandingPaise) })}</span>
          )}
        </div>
      )}

      {/* PHARMACY P6 (patient messages) — the consent chip: reminders only with a yes, a stop for everything. */}
      <MessagesChip dispenseId={inHand.id} />

      {/* WHO IS AT THE WINDOW (the board's rail): the visits behind this one, and the courses still running. */}
      {(rail.data?.alreadyTaking.length ?? 0) === 0 ? null : (
        <div data-testid="desk-taking" style={{ marginTop: 20 }}>
          <div className="tag">{t("pharmacyDesk.alreadyTaking")}</div>
          {rail.data!.alreadyTaking.map((m) => (
            <div key={`${m.drug}-${m.since}`} style={{ marginTop: 6 }}>
              <div style={{ fontSize: 12.5 }}>{m.drug}</div>
              <div className="mo" style={{ fontSize: 11, color: "var(--dim)" }}>{m.sig} · {t("pharmacyDesk.sinceDay", { day: m.since })}</div>
            </div>
          ))}
        </div>
      )}
      {(rail.data?.visits.length ?? 0) === 0 ? null : (
        <div data-testid="desk-visits" style={{ marginTop: 20 }}>
          <div className="tag">{t("pharmacyDesk.visits")}</div>
          {rail.data!.visits.map((v) => (
            <div key={v.encounterId} style={{ display: "flex", gap: 9, alignItems: "baseline", marginTop: 7, borderTop: "1px solid var(--line2)", paddingTop: 7 }}>
              <span className="mo" style={{ fontSize: 11, color: "var(--dim)", width: 62, flexShrink: 0 }}>{v.serviceDate}</span>
              <span style={{ flexGrow: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 12 }}>{v.departmentName ?? "—"}</span>
                <span style={{ display: "block", fontSize: 11, color: "var(--dim)" }}>{v.doctorName ?? "—"}</span>
              </span>
              <span className="pill">{t("pharmacyDesk.rxLines", { count: v.prescriptionLineCount })}</span>
            </div>
          ))}
        </div>
      )}

      <button className="sec" style={{ width: "100%", marginTop: 22 }} onClick={onClear}>
        {t("pharmacyDesk.clear")} <span className="kb">Esc</span>
      </button>
    </aside>
  );
}

type RowProps = { row: WireQueueRow; me: string | null; now: Date; yesterday: string; lang: string };

function rowMeta({ row, me, now, yesterday, lang }: RowProps): { who: string; label: string | null; hold: ReturnType<typeof holdOf>; wait: string; tone: string } {
  const day = queuedDay(row.queuedOn, now, lang);
  return {
    who: whoLabel(row.patient),
    /* Walk 2026-11-13 (#1055) — a ticket carried from an earlier day says its day beside its number ("P-3 · 13 Nov"):
       yesterday's P-3 and today's P-3 stand on one line. */
    label: ticketLabel(row.dispenseNo, istToday(), lang),
    hold: holdOf(row, me),
    /* An earlier day's ticket says its DAY: a count of hours past midnight reads as a wait it is not. */
    wait: day === null ? waitLabel(row.createdAt, now) : day.kind === "yesterday" ? yesterday : day.label,
    tone: TONE[day === null ? waitTone(row.createdAt, now) : "late"],
  };
}

/**
 * THE LINE (PD-6), SINCE SPEC #1055 IN THE WORK COLUMN. Every ticket at this counter today, listed under the search
 * while nobody is in hand (on a phone, behind its tab); `Q` opens the whole line at any time. A ticket somebody else
 * holds is DIMMED AND NAMED — the owner wants the line seen whole (PD-D9) — and a sealed patient's ticket says so before
 * anybody clicks it (PD-1, E3). Two acts per row, as the board draws them: take it here, or open it in its own tab.
 */
export function QueueList({
  rows, me, now, inHandId, onTake, onOpenTab,
}: {
  rows: WireQueueRow[];
  me: string | null;
  now: Date;
  inHandId: string | null;
  onTake: (dispenseId: string, who: string, mine: boolean) => void;
  /** The board's per-row second act: the ticket in its own tab, the queue left where it is. */
  onOpenTab: (dispenseId: string, who: string, mine: boolean) => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  /* A carried ticket's number says its day ("P-3 · 13 Nov"); the number column widens for every row, so the names align. */
  const carried = rows.some((r) => queuedDay(r.queuedOn, now, i18n.language) !== null);
  return (
    <section data-testid="desk-queue" className="pd-line" aria-label={t("pharmacyDesk.line", { count: rows.length })}>
      <div className="pd-line-head">
        <span className="tag">{t("pharmacyDesk.line", { count: rows.length })}</span>
        <span style={{ fontSize: 12.5, color: "var(--dim)" }}>{t("pharmacyDesk.lineHint")} · <span className="kb">Q</span> {t("pharmacyDesk.keys.q")}</span>
      </div>
      <div className={carried ? "box pd-line-box carried" : "box pd-line-box"}>
        {rows.length === 0 ? (
          <p style={{ margin: 0, padding: "14px 16px", fontSize: 12.5, color: "var(--dim)" }}>{t("pharmacyDesk.lineEmpty")}</p>
        ) : null}
        {draftsFirst(rows, me).map((row, i) => {
          const m = rowMeta({ row, me, now, yesterday: t("pharmacyDesk.queuedYesterday"), lang: i18n.language });
          const theirs = m.hold.kind === "theirs";
          const draft = isMyDraft(row, me);
          const here = row.dispenseId === inHandId;
          return (
            <div key={row.dispenseId} className={`pd-line-row${theirs ? " theirs" : ""}${here ? " here" : ""}`} style={i === 0 ? { borderTop: "none" } : undefined}>
              <button
                type="button"
                className="pd-line-take"
                data-testid={`queue-row-${row.dispenseId}`}
                disabled={theirs}
                aria-current={here ? "true" : undefined}
                onClick={() => onTake(row.dispenseId, m.who, m.hold.kind === "mine")}
              >
                <strong className="mo pd-line-no">{m.label ?? ""}</strong>
                <span className="pd-line-who">
                  <strong style={{ display: "block", fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.who}</strong>
                  {(row.drugs ?? []).length === 0 ? null : (
                    <span data-testid={`queue-row-${row.dispenseId}-drugs`} className="pd-line-drugs">{(row.drugs ?? []).join(", ")}</span>
                  )}
                  <span style={{ display: "flex", gap: 5, marginTop: 4, flexWrap: "wrap" }}>
                    {m.hold.kind === "theirs" ? <span className="pill">{t("pharmacyDesk.heldBy", { name: m.hold.name })}</span> : null}
                    {draft ? <span className="pill on" data-testid={`queue-row-${row.dispenseId}-draft`}>{t("pharmacyDesk.draftResume")}</span>
                      : m.hold.kind === "mine" ? <span className="pill on">{t("pharmacyDesk.yours")}</span> : null}
                    {row.patient.restricted ? <span className="pill gd">{t("pharmacyDesk.sealedRecord")}</span> : null}
                    <ShelfPill row={row} />
                    {row.transcribedBy !== null && row.transcribedBy !== undefined && row.slipConfirmedBy === null
                      ? <span className="pill gd">{t("pharmacyDesk.slipToConfirm")}</span> : null}
                  </span>
                </span>
                <span className="mo pd-line-wait" style={{ color: m.tone }}>{m.wait}</span>
                {theirs ? null : (
                  <span className={i === 0 && !draft ? "sec grn pd-line-go" : "sec pd-line-go"} aria-hidden="true">
                    {draft ? t("pharmacyDesk.resume") : t("pharmacyDesk.take")}
                  </span>
                )}
              </button>
              {theirs ? null : (
                <button
                  type="button"
                  className="pd-line-tab"
                  data-testid={`queue-row-${row.dispenseId}-tab`}
                  aria-label={t("pharmacyDesk.openInTabFor", { who: m.who })}
                  title={t("pharmacyDesk.openInTab")}
                  onClick={() => onOpenTab(row.dispenseId, m.who, m.hold.kind === "mine")}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
      </div>
      <p style={{ margin: "8px 0 0 0", fontSize: 12, color: "var(--dim)", lineHeight: "17px" }}>{t("pharmacyDesk.lineFoot")}</p>
    </section>
  );
}

/**
 * `Q` — the whole line in one sheet. "Open in a tab" CLAIMS here and opens the ticket in a new tab,
 * so this window keeps the patient it already has; a held ticket cannot be opened and says who has it.
 */
export function QueueOverlay({
  rows, me, now, onOpen, onResume, onClose,
}: {
  rows: WireQueueRow[];
  me: string | null;
  now: Date;
  onOpen: (dispenseId: string, who: string, mine: boolean) => void;
  /** A draft of mine reopens HERE, on this desk, where it was left. */
  onResume: (dispenseId: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  /* PD-2: tickets are numbered when queued. Only a line made wholly of pre-PD-2 tickets has no numbers — then no column of dashes. */
  const numbered = rows.some((r) => r.dispenseNo !== null);
  return (
    <div className="ovl" role="dialog" aria-modal="true" aria-label={t("pharmacyDesk.overlayTitle")} onClick={onClose}>
      <div className="box" style={{ width: 680, maxHeight: "80vh", display: "flex", flexDirection: "column", overflow: "hidden", boxShadow: "0 24px 70px rgba(19,36,32,.35)" }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "15px 18px", borderBottom: "1px solid var(--line2)" }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, flexGrow: 1 }}>{t("pharmacyDesk.overlayTitle")}</h2>
          <button className="pill" onClick={onClose}>{t("pharmacyDesk.close")} <span className="kb">Esc</span></button>
        </div>
        <div style={{ overflowY: "auto" }}>
          {draftsFirst(rows, me).map((row) => {
            const m = rowMeta({ row, me, now, yesterday: t("pharmacyDesk.queuedYesterday"), lang: i18n.language });
            return (
              <div key={row.dispenseId} className="drow" style={{ alignItems: "flex-start" }} data-testid={`overlay-row-${row.dispenseId}`}>
                {numbered ? <span className="mo" style={{ minWidth: 58, flexShrink: 0, fontSize: 12, fontWeight: 600, paddingTop: 2, whiteSpace: "nowrap" }}>{m.label ?? ""}</span> : null}
                <span style={{ flexGrow: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 13, fontWeight: 500 }}>{m.who}</span>
                  <span className="mo" style={{ display: "block", fontSize: 11, color: "var(--dim)" }}>{row.patient.uhid}</span>
                  <span style={{ display: "flex", marginTop: 4 }}><ShelfPill row={row} /></span>
                </span>
                <span className="mo" style={{ fontSize: 11.5, color: m.tone, width: 52, textAlign: "right", paddingTop: 3 }}>{m.wait}</span>
                {isMyDraft(row, me) ? (
                  <button className="sec grn" style={{ height: 26, width: 124 }} onClick={() => onResume(row.dispenseId)}>{t("pharmacyDesk.draftResume")}</button>
                ) : m.hold.kind === "theirs" ? (
                  <span style={{ fontSize: 11, color: "var(--dim)", width: 124, textAlign: "right", paddingTop: 3 }}>{t("pharmacyDesk.heldBy", { name: m.hold.name })}</span>
                ) : (
                  <button className="sec grn" style={{ height: 26, width: 124 }} onClick={() => onOpen(row.dispenseId, m.who, m.hold.kind === "mine")}>
                    {m.hold.kind === "mine" ? t("pharmacyDesk.openMine") : t("pharmacyDesk.openInTab")}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <div style={{ padding: "12px 18px", borderTop: "1px solid var(--line2)", fontSize: 11.5, color: "var(--dim)", lineHeight: "17px" }}>
          {t("pharmacyDesk.overlayFoot")}
        </div>
      </div>
    </div>
  );
}

/** PD-7 / C1 — the shelf's verdict on a WAITING ticket, before it is claimed. */
function ShelfPill({ row }: { row: WireQueueRow }): React.ReactElement | null {
  const { t } = useTranslation();
  const flag = shelfFlag(row.shelf);
  if (flag === null) return null;
  return (
    <span className={`pill ${flag.tone}`} data-testid={`shelf-${row.dispenseId}`}>
      {t(`pharmacyDesk.shelf.${flag.key}`, { names: flag.names, count: flag.n })}
    </span>
  );
}
