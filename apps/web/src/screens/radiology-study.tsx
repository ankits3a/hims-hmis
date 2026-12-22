import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  decideOverrideRequest, fetchOverrideRequests, fetchPrepStudy, fetchReadiness, fetchStudy, openImages, overrideGate,
  radiologyErrorText, recordAcquired, satisfyGate, startAcquisition, waiveGate,
} from "../lib/radiology-api";
import { useAuth } from "../lib/auth";
import { GateEvidenceForm } from "../components/radiology/prep-gate-forms";
import { DOSE_UNITS, fetchCumulativeDose } from "../lib/aerb-api";
import { fmtIstWhen } from "../lib/format";
import { Button } from "@/components/ui/button";
import { RadiologyStation } from "./radiology-station";

/**
 * PLAN 18a T9 — **THE STUDY CONSOLE: the ten gates, the override lane, and the acquisition.**
 *
 * ═══ THE SCREEN DOES NOT KNOW WHICH GATES ARE WAIVABLE ═══
 *
 * `waivable` arrives ON THE ROW, snapshotted at check-in from `gates.ts`'s own constant, so this
 * component renders a waive button where the server says one exists and nowhere else. A client-side
 * list of waivable kinds would be a second copy of a statutory rule — and `form_f` would be the
 * entry somebody eventually added to it.
 *
 * Every refusal is shown with its own code, verbatim. `form_f_missing` tells a technologist to go
 * and open the register; "could not proceed" tells them to try again, which is the wrong action.
 *
 * #1087 (IM8) — NO ROUTE MOUNTS THIS SCREEN NOW: `/radiology/studies/$studyId` opens the same study in the
 * rooms (`/radiology/room?study=`). The override asks it decided are decided in the reading room
 * (`?view=asks`); the prep bay satisfies and waives; the console acquires and sends.
 */
export function RadiologyStudy(): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { studyId } = useParams({ from: "/authed/radiology/studies/$studyId" });
  const [error, setError] = useState<string | null>(null);
  /** 18-S RS5 — the gate whose evidence FORM is open (the JSON textarea is gone). */
  const [formFor, setFormFor] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const { can, actor } = useAuth();
  /**
   * 18b T2 / D8 — the console chooses the image source, and for `pacs` carries the Study Instance
   * UID. The field is PRE-FILLED with the value the server minted (the one the worklist export
   * offered the modality) and is editable only for a machine that did not read the worklist.
   * `outside` is not offered here: it belongs to 18a-iii's outside-study register.
   */
  const [source, setSource] = useState<"pacs" | "no_pacs_images">("pacs");
  const [typedUid, setTypedUid] = useState<string | null>(null);

  const study = useQuery({ queryKey: ["radiology", "study", studyId], queryFn: () => fetchStudy(studyId) });
  const gates = useQuery({ queryKey: ["radiology", "gates", studyId], queryFn: () => fetchReadiness(studyId) });
  /**
   * PLAN 18c T3 — the patient's twelve-month ionising history, for the nudge below. `enabled` on the
   * study's own `ionising` flag: an ultrasound accumulates nothing, and asking would be a PHI read
   * with no question behind it. A reader without `aerb.doses.read` gets a 403 the screen swallows.
   */
  const cumulative = useQuery({
    queryKey: ["aerb", "cumulative", study.data?.study?.patientId],
    queryFn: () => fetchCumulativeDose(study.data!.study!.patientId),
    enabled: study.data?.study?.ionising === true,
    retry: false,
  });
  /**
   * 18-S RS5 — the evidence forms read the prep bay's view of the patient (allergies, the lab's
   * creatinine, guardians, staff). Only a gate-satisfier asks for it; a reader without the grant
   * gets no forms, and the server would refuse their satisfy anyway.
   */
  const prep = useQuery({
    queryKey: ["radiology", "prep", "study", studyId],
    queryFn: () => fetchPrepStudy(studyId),
    enabled: can("radiology.gates.satisfy"),
    retry: false,
  });
  /** 18-S RS5 T2 — the bay's "please override" requests on this study, for the radiologist. */
  const requests = useQuery({
    queryKey: ["radiology", "override-requests", studyId],
    queryFn: () => fetchOverrideRequests(studyId),
    enabled: can("radiology.gates.override"),
    retry: false,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["radiology", "study", studyId] });
    void qc.invalidateQueries({ queryKey: ["radiology", "gates", studyId] });
    void qc.invalidateQueries({ queryKey: ["radiology", "prep"] });
    void qc.invalidateQueries({ queryKey: ["radiology", "override-requests", studyId] });
  };
  /**
   * Each mutation is declared with its own `useMutation` call rather than through a shared factory.
   * A factory that called the hook would break the rules of hooks — it worked only because the
   * calls happened to be unconditional and in a fixed order, which is the kind of thing that stays
   * true until somebody adds a branch. `eslint-plugin-react-hooks` caught it; this is the fix.
   */
  const onError = (e: unknown) => { setError(radiologyErrorText(e)); };
  const onSuccess = () => { setError(null); refresh(); };

  const satisfy = useMutation({
    mutationFn: ({ kind, evidence }: { kind: string; evidence: Record<string, unknown> }) => satisfyGate(studyId, kind, evidence),
    onSuccess: () => { setFormFor(null); onSuccess(); }, onError,
  });
  const decide = useMutation({
    mutationFn: ({ approvalId, verdict }: { approvalId: string; verdict: "grant" | "refuse" }) =>
      decideOverrideRequest(approvalId, verdict, decisionReason),
    onSuccess: () => { setDecisionReason(""); onSuccess(); }, onError,
  });
  const waive = useMutation({
    mutationFn: (kind: string) => waiveGate(studyId, kind, reason), onSuccess, onError,
  });
  const override = useMutation({
    mutationFn: (kind: string) => overrideGate(studyId, kind, reason), onSuccess, onError,
  });
  /**
   * F52 — neither call sends a date any more. Both used to send
   * `new Date().toISOString().slice(0, 10)` — the BROWSER's UTC day, which between 00:00 and 05:30
   * IST is yesterday — and the start call's date decided whether the machine's PCPNDT registration
   * was live. A registration expiring 31 March passed at 02:00 IST on 1 April: the plan's own
   * decisive E1 scenario, hour for hour. The server derives its own IST day now.
   */
  const start = useMutation({ mutationFn: () => startAcquisition(studyId), onSuccess, onError });
  const s = study.data?.study ?? null;
  const r = gates.data;
  const uid = typedUid ?? s?.mintedStudyInstanceUid ?? "";

  /**
   * 18b T3 / D6 — the server decides whether there are images and where the viewer is, records the
   * view, and only then returns a URL; this screen opens it in a new tab. A link built here would
   * open the images with nothing recorded.
   */
  const open = useMutation({
    mutationFn: () => openImages(studyId),
    onSuccess: (r) => { setError(null); window.open(r.url, "_blank", "noopener,noreferrer"); refresh(); },
    onError,
  });
  const acquire = useMutation({
    mutationFn: () => recordAcquired(
      studyId,
      // Close review C12 — a cleared field means "the minted one", so nothing is sent and the server defaults.
      source === "pacs"
        ? { imageSource: "pacs", ...(uid.trim() === "" ? {} : { studyInstanceUid: uid.trim() }) }
        : { imageSource: "no_pacs_images" },
    ),
    onSuccess, onError,
  });

  return (
    <RadiologyStation
      station="worklist"
      title={s === null ? t("radiology.study.unknown") : `${s.accessionNo} — ${s.patientName}`}
      place={t("radiology.station.studyPlace")}
      stats={[]}
    >
    <div className="space-y-4">
      {/* 18-S RS6 — the room console works this study step by step; this page stays the full record. */}
      {s !== null && s.acquiredAt === null
        ? (
          <p className="text-sm">
            <a
              href={`/radiology/room?study=${encodeURIComponent(studyId)}`} className="font-medium underline" data-testid="to-room-console"
              onClick={(e) => { e.preventDefault(); void navigate({ to: "/radiology/room", search: { study: studyId } }); }}
            >
              {t("radiology.study.toRoom")}
            </a>
          </p>
        )
        : null}
      {s !== null
        ? (
          <p className="text-sm">
            {s.studyTypeName ?? s.studyTypeCode} · {t(`radiology.room.state.${s.status}`, { defaultValue: s.status.replace(/_/g, " ") })}
            {s.formFRequired
              ? (
                /**
                 * ═══ F49 (CLOSE REVIEW) — THIS BADGE USED TO BE THE END OF THE ROAD ═══
                 *
                 * `/pcpndt/form-f/$studyId` is routed and unlisted (pcpndtManifest declares no
                 * menu), and NOTHING in the application navigated to it: a grep for the path
                 * outside the router and the api client returned only the screen's own `useParams`.
                 * So the statutory form could be opened only by hand-typing a URL containing a ULID
                 * — while this badge told the technologist the form was required and
                 * `recordAcquired` refused the scan without one. The UI dead-ended between a
                 * requirement and its only remedy.
                 */
                <button
                  type="button"
                  className="ml-2 rounded bg-amber-100 px-1 underline"
                  onClick={() => {
                    void navigate({ to: "/pcpndt/form-f/$studyId", params: { studyId } });
                  }}
                >
                  {t("radiology.study.openFormF")}
                </button>
              )
              : null}
            {s.ionising ? <span className="ml-2 rounded bg-slate-200 px-1">{t("radiology.study.ionising")}</span> : null}
          </p>
        )
        : null}

      {/*
        * PLAN 18c T3 / D8 / O4 — **THE CUMULATIVE-DOSE NUDGE, AND IT IS A NUDGE.**
        *
        * The brainstorm's O4 is the young patient with six CTs in a year, and its ruling is
        * explicit: it *"surfaces to the radiologist at protocolling; nudge, not block"*. So this is
        * a line of text beside the study and there is no refusal anywhere behind it — the decision
        * belongs to the radiologist holding the referral, and a system that silently refused the
        * seventh CT would be making it for them.
        *
        * It renders only for an IONISING study, because an ultrasound has no dose to accumulate,
        * and only when there is something to say. `aerb.doses.read` gates the route; a reader who
        * lacks it sees no line rather than an error, because a permission they do not have is not
        * a problem they can fix.
        */}
      {cumulative.data !== undefined && cumulative.data.studyCount > 0
        ? (
          <p data-testid="dose-cumulative" className="rounded bg-amber-50 border border-amber-300 px-2 py-1 text-sm">
            {(() => {
              /**
               * CLOSE REVIEW — this printed `totalDlp` alone and a dash for everything else, so a
               * patient with six fluoroscopy procedures and no CT read "6 examinations — —". The
               * server sums DAP and fluoroscopy time too, and D5's whole point is that the cath lab
               * (63) writes this register through the same `recordDose`. Every total that exists is
               * shown, each with the unit `units.ts` names for it.
               */
              const parts: string[] = [];
              if (cumulative.data.totalDlp !== null) parts.push(`${cumulative.data.totalDlp} ${DOSE_UNITS.dlp ?? ""}`);
              if (cumulative.data.totalDap !== null) parts.push(`${cumulative.data.totalDap} ${DOSE_UNITS.dap ?? ""}`);
              if (cumulative.data.totalFluoroSeconds !== null) {
                parts.push(`${String(cumulative.data.totalFluoroSeconds)} ${DOSE_UNITS.fluoro_seconds ?? ""}`);
              }
              const total = parts.length === 0 ? "—" : parts.join(" · ");
              const args = {
                count: cumulative.data.studyCount, months: cumulative.data.months,
                over: cumulative.data.overDrlCount, total,
              };
              return cumulative.data.overDrlCount > 0
                ? t("aerb.dose.cumulativeOver", args)
                : t("aerb.dose.cumulative", args);
            })()}
          </p>
        )
        : null}

      {error !== null ? <p role="alert" className="text-red-600">{error}</p> : null}

      <section>
        <h2 className="font-semibold">{t("radiology.study.gates")}</h2>
        {r !== undefined && r.open.length === 0
          ? <p role="status">{t("radiology.study.ready")}</p>
          : <p>{t("radiology.study.openGates", { count: r?.open.length ?? 0 })}</p>}

        <label className="flex flex-col text-sm">
          {t("radiology.study.reason")}
          <input className="border px-2 py-1" value={reason} onChange={(e) => { setReason(e.target.value); }} />
        </label>

        <ul>
          {(r?.gates ?? []).map((g) => {
            const pgate = prep.data?.view.gates.find((x) => x.kind === g.kind);
            const ask = (requests.data?.requests ?? []).find((q) => q.kind === g.kind);
            return (
              <li key={g.id} data-testid={`gate-${g.kind}`} className="py-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-56">{t(`radiology.gate.${g.kind}`, { defaultValue: g.kind })}</span>
                  <span className="w-24">{g.state}</span>
                  {g.state === "open"
                    ? (
                      <>
                        {g.kind === "form_f"
                          /** The register is the evidence: the button asks the server to read it. */
                          ? <Button onClick={() => { satisfy.mutate({ kind: g.kind, evidence: {} }); }}>{t("radiology.bay.formF.check")}</Button>
                          : <Button onClick={() => { setFormFor(formFor === g.kind ? null : g.kind); }}>{t("radiology.study.satisfy")}</Button>}
                        {/** The button exists because the SERVER said the row is waivable. */}
                        {g.waivable
                          ? <Button variant="outline" onClick={() => { waive.mutate(g.kind); }}>
                              {t("radiology.study.waive")}
                            </Button>
                          : null}
                        <Button variant="outline" onClick={() => { override.mutate(g.kind); }}>
                          {t("radiology.study.override")}
                        </Button>
                      </>
                    )
                    : null}
                </div>
                {g.state === "open" && formFor === g.kind && g.kind !== "form_f" && (
                  <div className="mt-2 rounded border p-2" data-testid={`gate-form-${g.kind}`}>
                    {prep.data !== undefined && pgate !== undefined
                      ? <GateEvidenceForm gate={pgate} ctx={prep.data.view} busy={satisfy.isPending} actorId={actor?.id ?? null}
                          onSubmit={(evidence) => { satisfy.mutate({ kind: g.kind, evidence }); }} />
                      : <p className="m-0 text-sm text-muted-foreground">{t("radiology.study.noForm")}</p>}
                  </div>
                )}
                {g.state === "open" && ask !== undefined && (
                  <div className="mt-2 space-y-1 rounded border border-sky-300 bg-sky-50 p-2 text-sm" data-testid={`override-request-${g.kind}`}>
                    <p className="m-0">{t("radiology.study.askedBy", { who: ask.requesterName ?? "—", note: ask.note ?? "" })}</p>
                    <label className="flex flex-col text-xs">
                      {t("radiology.study.decisionReason")}
                      <input className="border px-2 py-1 text-sm" value={decisionReason} onChange={(e) => { setDecisionReason(e.target.value); }} />
                    </label>
                    <div className="flex gap-2">
                      <Button disabled={decisionReason.trim() === ""} onClick={() => { decide.mutate({ approvalId: ask.approvalId, verdict: "grant" }); }}>
                        {t("radiology.study.grantOverride")}
                      </Button>
                      <Button variant="outline" disabled={decisionReason.trim() === ""} onClick={() => { decide.mutate({ approvalId: ask.approvalId, verdict: "refuse" }); }}>
                        {t("radiology.study.refuseOverride")}
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {/** 18-S RS5 T5 — the contrast record and the reaction live in the prep bay's patient view. */}
        <button type="button" className="mt-2 text-sm underline" data-testid="open-contrast"
          onClick={() => { void navigate({ to: "/radiology/prep", search: { study: studyId } } as never); }}>
          {t("radiology.study.openContrast")}
        </button>
      </section>

      <section className="space-y-2">
        {s === null
          ? null
          : s.acquiredAt !== null
          ? (
            /** Close review C5 — keyed on ACQUISITION, so a no-DICOM study shows its state, not the radio. */
            <div className="space-y-1 text-sm" data-testid="study-uid-recorded">
              {s.studyInstanceUid !== null
                ? <p>{t("radiology.study.studyUidRecorded")}: <code className="break-all">{s.studyInstanceUid}</code></p>
                : <p>{t("radiology.study.sourceNoImages")}</p>}
              {/** 18-S RS12 — the archive's own word, when it has spoken: the counts are Orthanc's, not ours. */}
              {s.studyInstanceUid !== null && (
                <p className="text-xs text-muted-foreground" data-testid="archive-state">
                  {s.archive == null
                    ? t("radiology.study.archiveNone")
                    : t("radiology.study.archiveHeld", { series: s.archive.seriesCount, images: s.archive.instanceCount, at: fmtIstWhen(s.archive.arrivedAt) })}
                </p>
              )}
              {s.studyInstanceUid !== null
                ? (
                  <p className="flex items-center gap-2">
                    {/** Close review B4 — the button exists because the SERVER said this reader may open images. */}
                    {s.canOpenImages
                      ? <Button variant="outline" onClick={() => { open.mutate(); }}>{t("radiology.study.openImages")}</Button>
                      : null}
                    <span data-testid="image-views">
                      {s.views.length === 0
                        ? t("radiology.study.imagesNeverOpened")
                        : t("radiology.study.imagesOpened", { count: s.views.length, by: s.views[0]!.viewerName })}
                    </span>
                  </p>
                )
                : null}
            </div>
          )
          : (
            <fieldset className="space-y-1 text-sm">
              <legend className="font-semibold">{t("radiology.study.imageSource")}</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="imageSource" value="pacs" checked={source === "pacs"}
                  onChange={() => { setSource("pacs"); }} />
                {t("radiology.study.sourcePacs")}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="imageSource" value="no_pacs_images" checked={source === "no_pacs_images"}
                  onChange={() => { setSource("no_pacs_images"); }} />
                {t("radiology.study.sourceNoImages")}
              </label>
              {source === "pacs"
                ? (
                  <label className="flex flex-col">
                    {t("radiology.study.studyUid")}
                    <input className="border px-2 py-1 font-mono" value={uid} aria-describedby="study-uid-hint"
                      onChange={(e) => { setTypedUid(e.target.value); }} />
                    <span id="study-uid-hint" className="text-xs text-slate-600">{t("radiology.study.studyUidHint")}</span>
                  </label>
                )
                : null}
            </fieldset>
          )}
        <div className="flex gap-2">
          <Button onClick={() => { start.mutate(); }}>{t("radiology.study.start")}</Button>
          <Button onClick={() => { acquire.mutate(); }}>{t("radiology.study.acquired")}</Button>
        </div>
      </section>
    </div>
    </RadiologyStation>
  );
}
