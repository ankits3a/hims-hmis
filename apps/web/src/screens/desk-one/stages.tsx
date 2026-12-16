import { useEffect, useMemo, useRef, useState } from "react";
import { TeleHow, teleHowBody, teleHowFor, teleHowReady } from "../../components/tele-how";
import type { TeleHowValue } from "../../components/tele-how";
import { TeleDeskPay } from "../../components/tele-desk-pay";
import { TeleMark } from "../../components/tele-mark";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { abhaCapability, guardianRelationLabel, matchReasonKeys, matchReasonsDiscriminate, searchPatients } from "../../lib/patients-api";
import type { WirePatientHit } from "../../lib/patients-api";
import {
  cancelAppointment, checkInAppointment, getContinuity, getSlots, listDayAppointments, listDoctors,
  listPatientAppointments,
  opdErrorMessage,
  rescheduleAppointment,
} from "../../lib/opd-api";
import { DELAY_HIGHLIGHT_MINUTES, proposeWalkIn } from "../../lib/walk-in-routing";
import { listPrintJobs, printSummary, reprintJob, PRINT_DOCUMENT_LABEL } from "../../lib/print-api";
import { printsHere } from "../../lib/browser-print";
import { openPrintingPanel, usePrintSetting } from "../../components/printing-panel";
import { PrintHere } from "./print-here";
import { dayPartOf } from "../../lib/appointment-view";
import type { DayPart } from "../../lib/appointment-view";
import type { WireDoctorSummary, WireSlot } from "../../lib/opd-api";
import {
  ageOf, bookableToday, etaClock, initialsOf, rs, seatHasStage, sexLetter, tokenLabel, vitalsAhead, waitMinutes,
} from "./model";
import type { DeptQueue } from "./model";
import { dayMonthIst, fmtPaise, monthYearIst } from "../../lib/format";
import { fetchConsultTerms } from "../../lib/billing-api";
import { SubmitButton } from "../../components/submit-button";
import { Field, Fold, Picker, TogglePills, GRID3, GRID4 } from "../../components/desk-fields";
import { AbdmVerifyPanel } from "../../components/abdm-verify";
import { ScanSharePanel } from "../../components/abdm-scan-share";
import type { WireAbhaFlow, WireShare } from "../../lib/abdm-api";
import { EMPTY_COVERAGE, EMPTY_FORM, agePartsOf, ageOrDobText, ageReadingText, formAgeYears, formNeedsGuardian, parseAgeOrDob, useDesk } from "./session";
import { RebookingRail } from "./rebooking-rail";
import { InlinePreview } from "./search-preview";
import { MoveDepartmentForm } from "./move-department";
import { SendToCasualty } from "./send-to-casualty";
import { RegAllergies } from "./reg-allergies";
import { useAuth } from "../../lib/auth";
import type { CoverageDraft, Person } from "./session";
import { dateLocale } from "../../lib/date-locale";

/**
 * ═══ THE FIVE STAGES OF ONE SESSION ═══
 *
 * `find → register → appointment → bill → done`, and the person in hand does not move between
 * them: the dossier holds them, these render only the DECISION being made right now. That is the
 * owner's ruling in one sentence — *"the appointment is a STAGE, not a field"* — and its converse
 * matters as much: registration is a stage too, so the enrolment form has no department dropdown on
 * it. FD-8's own commit message records that the shipped counter still had one.
 */

/** §3 — the machine speaks on pine ink and nowhere else. There is no light variant of this chip. */
function AgentLine({
  children, action, onAct, busy, actionTestId,
}: {
  children: React.ReactNode;
  action?: string;
  onAct?: () => void;
  busy?: boolean;
  /** The dept cards carry an "assign" button too, so the PROPOSAL's needs to be addressable. */
  actionTestId?: string;
}): React.ReactElement {
  return (
    <div style={{ marginTop: 18, display: "flex" }}>
      <span className="agchip">
        <span style={{ width: 6, height: 6, borderRadius: 99, background: "var(--mint)", flexShrink: 0 }} />
        <span>{children}</span>
        {action === undefined ? null : (
          <button className="agdo" data-testid={actionTestId} onClick={onAct} disabled={busy === true}>{busy === true ? "…" : action}</button>
        )}
      </span>
    </div>
  );
}

export function Stage(): React.ReactElement {
  const { s } = useDesk();
  if (s.stage === "find") return <StageFind />;
  if (s.stage === "register") return <StageRegister />;
  if (s.stage === "appointment") return <StageAppointment />;
  if (s.stage === "bill") return <StageBill />;
  return <StageDone />;
}

/* ══════════════════════════════════════════════════════════════════════════════════════════════
   1 · FIND — "Search before you type a single form field"
   ══════════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * Owner 2026-10-23 — the guardian on a counter hit, the next thing a desk asks ("pita ka naam?").
 * Owner 2026-10-28 — on the SAME row as age, gender and mobile ("35 M · 9041463343 · Father: Sunil
 * Kumar"), not a line of its own. That row is one line, cut with an ellipsis rather than wrapped, so
 * every hit keeps one height and the UHID and the button stay in line down the list; the title holds
 * the whole name. A hit with none says so, as the area line does.
 */
function HitGuardian({ hit }: { hit: WirePatientHit }): React.ReactElement {
  const { t } = useTranslation();
  if (hit.guardian == null) {
    return (
      <span style={{ color: "var(--faint)" }} data-testid="hit-guardian">
        {t("registrationCounter.find.noGuardian")}
      </span>
    );
  }
  const relation = guardianRelationLabel(t, hit.guardian.relation, hit.administrativeGender);
  return (
    <span title={`${relation}: ${hit.guardian.name}`} data-testid="hit-guardian">
      <span style={{ color: "var(--dim)" }}>{relation}:</span>{" "}
      <span style={{ color: "var(--ink)", fontWeight: 500 }}>{hit.guardian.name}</span>
    </span>
  );
}

function personOf(hit: WirePatientHit): Person {
  return {
    id: hit.id,
    uhid: hit.uhid,
    name: hit.name,
    phone: hit.phone,
    gender: hit.administrativeGender,
    dob: hit.dob,
    hasAddress: true, // unknown from a search row; the detail read in `hold` settles it
    justRegistered: false,
    ...(hit.guardian === undefined ? {} : { guardian: hit.guardian }),
  };
}

/**
 * ABDM S1 — a new registration PRE-FILLED from a scan-and-share profile. The patient typed these
 * into their own ABHA app, so they are the patient's words; the clerk still sees and may correct
 * every field before registering, and the ABHA travels as `self_declared` until the link after the
 * UHID — where the server stamps it verified from ABDM's answer.
 */
function formFromShare(share: WireShare): typeof EMPTY_FORM {
  const p = share.profile;
  const sex = p.gender === "male" || p.gender === "female" || p.gender === "other" ? p.gender : "";
  const phone = p.mobile !== null && /^[6-9]\d{9}$/.test(p.mobile) ? p.mobile : "";
  const year = p.yearOfBirth;
  return {
    ...EMPTY_FORM,
    name: p.name ?? "",
    phone,
    sex,
    ...(p.dob !== null
      ? { ageMode: "dob" as const, dob: p.dob }
      : year !== null ? { ageMode: "age" as const, age: String(new Date().getFullYear() - year) } : {}),
    address: p.addressLine ?? "",
    district: p.district ?? "",
    stateName: p.stateName ?? "",
    pincode: p.pincode !== null && /^\d{6}$/.test(p.pincode) ? p.pincode : "",
    abhaNumber: p.abhaNumber ?? "",
    abhaAddress: p.abhaAddress ?? "",
    // The clerk pressed Register on a share: the form IS ABDM's details, accepted by that act.
    abdmLink: { kind: "share", shareId: share.id, accept: true },
  };
}

function StageFind(): React.ReactElement {
  const d = useDesk();
  const { t } = useTranslation();
  const { s } = d;
  const [debounced, setDebounced] = useState(s.query);
  /* ABDM S1 — the scan-and-share list, offered only on a chair that registers and only when ABDM is on. */
  const [sharesOpen, setSharesOpen] = useState(false);
  const abha = useQuery({ queryKey: ["abha-capability"], queryFn: abhaCapability, staleTime: 5 * 60 * 1000, retry: false });
  const canScanShare = abha.data?.canScanShare === true && seatHasStage(d.seat, "register");

  useEffect(() => {
    const id = setTimeout(() => setDebounced(s.query), 180);
    return () => clearTimeout(id);
  }, [s.query]);

  const term = debounced.trim();
  const hits = useQuery({
    queryKey: ["d1", "search", term],
    queryFn: () => searchPatients(term, 8),
    enabled: term.length >= 2,
  });
  const rows = hits.data ?? [];
  /*
    FD-11 — computed ONCE for the whole result set and not per row, because the question it asks
    is about the set: do these reasons tell the rows apart, or does every row say the same word?
  */
  const reasonsTellApart = matchReasonsDiscriminate(rows);
  const searched = term.length >= 2 && !hits.isFetching;
  /*
    #1208 — THE SELECTED ROW. Tied to the result set it was chosen in, so a new or changed set starts
    on its top row again without an effect lagging one render behind. Clicking a row's body, or ↑ ↓
    in the box, moves it; Enter and the ⏎ hint follow it; the left column previews it.
  */
  const [picked, setPicked] = useState<{ set: unknown; i: number }>({ set: undefined, i: 0 });
  const selected = picked.set === hits.data && picked.i < rows.length ? picked.i : 0;
  const select = (i: number): void => setPicked({ set: hits.data, i });
  /* A click on a row hands focus back to the box, so ↑ ↓ and Enter go on working from there. */
  const box = useRef<HTMLInputElement>(null);
  const selectedHit = rows[selected] ?? null;
  /*
    #1212 — ON THE NARROW DESK the preview opens UNDER A TAPPED ROW, and only there: nothing opens by
    itself when results arrive, a tap on another row moves it, a tap on the open row closes it. The
    selection above still drives Enter and the ⏎ hint for a keyboard; it previews nothing here.
  */
  const [opened, setOpened] = useState<{ set: unknown; i: number } | null>(null);
  const openIndex = opened !== null && opened.set === hits.data && opened.i < rows.length ? opened.i : null;
  const previewHit = d.phone ? (openIndex === null ? null : rows[openIndex] ?? null) : selectedHit;
  const previewId = previewHit?.id ?? null;
  useEffect(() => {
    if ((d.s.preview?.id ?? null) !== previewId) d.patch({ preview: previewHit });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the id; the hit object is re-created per fetch
  }, [previewId]);

  return (
    <div style={{ maxWidth: 860 }}>
      <div style={{ fontSize: 19, fontWeight: 700, letterSpacing: "-.01em" }}>Who is in front of you?</div>
      <div style={{ fontSize: 12.5, color: "var(--dim)", marginTop: 4 }}>
        Search before you type a single form field — a duplicate stopped here costs nothing.
      </div>

      <input
        ref={box}
        autoFocus
        className="in"
        style={{ height: 52, marginTop: 16, fontSize: 16 }}
        placeholder="mobile · name · UHID"
        value={s.query}
        onChange={(e) => d.patch({ query: e.target.value })}
        onKeyDown={(e) => {
          if (rows.length === 0) return;
          if (e.key === "ArrowDown") { e.preventDefault(); select(Math.min(rows.length - 1, selected + 1)); return; }
          if (e.key === "ArrowUp") { e.preventDefault(); select(Math.max(0, selected - 1)); return; }
          if (e.key === "Enter" && selectedHit !== null) { e.preventDefault(); d.hold(personOf(selectedHit)); }
        }}
      />

      <div style={{ display: "flex", gap: 7, marginTop: 11, alignItems: "center", flexWrap: "wrap" }}>
        <span className="tag">{term.length < 2 ? "not on file?" : rows.length === 0 ? "no match" : "not one of these?"}</span>
        <button
          className="pill"
          style={{ borderColor: "var(--green)", color: "var(--green)", fontWeight: 700 }}
          onClick={d.startEnrolment}
        >
          new walk-in <span className="kb">F4</span>
        </button>
        {canScanShare ? (
          <button className="pill" data-testid="abdm-scan-share-open" onClick={() => setSharesOpen((o) => !o)}>
            {t("abdm.share.open")}
          </button>
        ) : null}
        <span style={{ fontSize: 11, color: "var(--faint)" }}>
          {term.length >= 2
            ? `${String(rows.length)} on file for “${term}”`
            : "three lanes are searched at once: UHID, mobile and name"}
        </span>
      </div>

      {canScanShare && sharesOpen ? (
        <ScanSharePanel
          onClose={() => setSharesOpen(false)}
          onRegister={(share) => {
            setSharesOpen(false);
            d.startEnrolment();
            d.patch({ form: formFromShare(share) });
            d.note(`scan and share — token ${String(share.tokenNumber)} opened for registration`);
          }}
        />
      ) : null}

      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 18 }}>
        {rows.map((hit, i) => (
          <div
            key={hit.id}
            className="box"
            data-testid="hit-row"
            aria-selected={i === selected}
            onClick={() => {
              select(i);
              /* On a phone, focusing the box would raise the keyboard over the preview just opened. */
              if (d.phone) { setOpened(openIndex === i ? null : { set: hits.data, i }); return; }
              box.current?.focus();
            }}
            style={{
              display: "flex", alignItems: "center", gap: 13, padding: "12px 15px", cursor: "pointer",
              ...(i === selected ? { borderColor: "var(--green)", boxShadow: "0 0 0 3px var(--green-soft)" } : {}),
            }}
          >
            <div style={{
              width: 38, height: 38, borderRadius: 6, background: "var(--wash)", display: "flex",
              alignItems: "center", justifyContent: "center", fontWeight: 600, color: "var(--dim)", flexShrink: 0,
            }}>
              {initialsOf(hit.name)}
            </div>
            {/* 300, not 210: the age · mobile · guardian row needs the room, and the reasons column gives it up. */}
            <div style={{ width: 300, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>
                {hit.name}
                {hit.isConfidential ? <span className="pill rd" style={{ height: 19, marginLeft: 6 }}>restricted</span> : null}
              </div>
              <div
                style={{ fontSize: 11.5, color: "var(--dim)", marginTop: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                data-testid="hit-who"
              >
                <span className="mo" style={{ fontSize: 11 }}>
                  {ageOf(hit.dob) === "" ? "" : `${ageOf(hit.dob)} `}{sexLetter(hit.administrativeGender)} · {hit.phone ?? "no mobile"}
                </span>
                {" \u00b7 "}
                <HitGuardian hit={hit} />
              </div>
              {/*
                FD-11 — THE LINE THAT TELLS TWO RAMESH KUMARS APART.

                What this desk actually returned for "Ramesh": eight rows of the same name, two of
                them (`U00110217` and `U00110012`) with the same age, sex AND mobile, and the first
                pre-selected with Enter bound to it. Every field a clerk had to choose between two
                different human beings with was identical on both.

                These are the two questions a counter asks when the number matches too — "kahan se
                aaye hain?" and "pehle kab aaye the?" — and both were already columns of `patients`,
                dropped at the type boundary rather than missing from the database.
              */}
              <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 1 }} data-testid="hit-tell-apart">
                {hit.district ?? t("registrationCounter.find.noDistrict")}
                {" \u00b7 "}
                {t("registrationCounter.find.onFileSince", { since: monthYearIst(hit.registeredOn) })}
              </div>
            </div>
            <span className="mo" style={{ fontSize: 12, fontWeight: 600, width: 120 }}>{hit.uhid}</span>
            {/*
              §3 — MATCH REASONS, NEVER A SCORE. "a clerk can act on a reason, not on 87%." The
              reasons are the SERVER's: `matchedOn` is derived from the same SQL fragments the WHERE
              was built from, per row, so it cannot drift from what actually matched.

              FD-11 — and they are hidden when EVERY row carries the same set. A chip on all eight
              rows discriminates nothing and reads as corroboration. D6's "no unexplained row beside
              an explained one" is preserved because the rule is all-or-none, never some.
            */}
            <div style={{ display: "flex", gap: 5, flexGrow: 1, flexWrap: "wrap" }}>
              {reasonsTellApart ? matchReasonKeys(hit.matchedOn).map((key) => (
                <span key={key} className={hit.matchedOn.length > 0 ? "pill on" : "pill"} style={{ height: 20 }}>
                  {t(key)}
                </span>
              )) : null}
            </div>
            <button className={i === selected ? "sec grn" : "sec"} onClick={(e) => { e.stopPropagation(); d.hold(personOf(hit)); }}>
              this is them{i === selected ? <span className="kb">⏎</span> : null}
            </button>
            {d.phone && openIndex === i ? <InlinePreview hit={hit} /> : null}
          </div>
        ))}

        {hits.isFetching ? (
          <div className="box" style={{ padding: 20, textAlign: "center", color: "var(--faint)", borderStyle: "dashed" }}>
            searching three lanes…
          </div>
        ) : null}

        {searched && rows.length === 0 ? (
          <div className="box" style={{ padding: 22, textAlign: "center", color: "var(--dim)", borderStyle: "dashed" }}>
            No one on file matches “{term}”.{" "}
            <button style={{ color: "var(--green)", fontWeight: 700, textDecoration: "underline" }} onClick={d.startEnrolment}>
              Register them
            </button>{" "}
            — and the search you just did is what makes that safe.
          </div>
        ) : null}

        {hits.error === null ? null : (
          <div className="box" style={{ padding: 16, color: "var(--red)", borderColor: "var(--red-line)" }}>
            {opdErrorMessage(hits.error)}
          </div>
        )}
      </div>

      <AgentLine>
        {d.waiting === 0
          ? "Nothing waiting on the board right now. Nobody is queued anywhere in the building."
          : <><b>{d.waiting} waiting</b> across the building right now. Press <b>Q</b> and I will show you every line, doctor by doctor.</>}
      </AgentLine>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════════════════════════
   2 · REGISTER — "Four fields, one UHID"
   ══════════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-12 — SMALL FIELD PRIMITIVES, so twenty-five inputs do not become twenty-five bespoke layouts
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 */

/*
  FD-25 T0 — `Field`, `Picker`, `Fold`, `GRID3` and `GRID4` MOVED to `components/desk-fields.tsx`.
  They were written here when Desk One was the only screen with a form; the registration,
  appointment and billing seats draw the same three controls, and `desk-one.css`'s "one definition"
  rule applies to the components as much as to the classes that paint them. Nothing about them
  changed in the move — the additions (`Segmented`, `TogglePills`, the optional `id` for a real
  <label htmlFor>) are new controls the artboards need, not edits to these three.
*/

function StageRegister(): React.ReactElement {
  const d = useDesk();
  const { t } = useTranslation();
  const { s } = d;
  const f = s.form;
  const set = (next: Partial<typeof f>): void => d.patch({ form: { ...f, ...next }, duplicates: null });
  /* "1 y 6 m", "3 m 9 d", "0 d" — a baby is never read back as "0 y". */
  const ageWords = (a: { years: number; months: number; days: number }): string => {
    const parts = ([["y", a.years], ["m", a.months], ["d", a.days]] as const).filter(([, n]) => n > 0);
    return (parts.length === 0 ? [["d", 0] as const] : parts)
      .map(([unit, n]) => t(`registrationCounter.register.ageUnit.${unit}`, { n })).join(" ");
  };
  const canRecordAllergy = useAuth().can("patients.update");

  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (k: string): void => { setOpen((p) => ({ ...p, [k]: p[k] !== true })); };

  /**
   * ═══ THE PAEDIATRIC WALK-IN THAT COULD NOT BE REGISTERED AT ALL ═══
   *
   * `registerPatient` has always refused a known minor with no guardian (D-31, DPDP §9) and this
   * form had no guardian fields — so every child arriving at this desk came back a 400. Proved
   * against the running preview before it was fixed: age 5 refused, age 35 registered.
   *
   * So the block is not merely another optional fold. It OPENS ITSELF the moment the entered age
   * says minor, and `ready` will not let the clerk submit into a refusal the screen could see
   * coming. An unknown age is deliberately not a minor — the server takes the same position, and
   * demanding a guardian from every adult who cannot recall a birth year would be its own trap.
   */
  const needsGuardian = formNeedsGuardian(f);
  const guardianReady = f.guardianName.trim() !== "" && f.guardianRelationship !== "";
  /*
    FD-25 — AND THE SAME DISCIPLINE FOR THE ALIAS. `registration.ts` refuses `alias_required` for a
    confidential registration with no alias, so the screen will not let a clerk submit into a
    refusal it can already see — which is the rule this line was written for when the guardian block
    arrived, applied to the second server rule that has the same shape.
  */
  const aliasReady = !f.isConfidential || f.alias.trim() !== "";
  /*
    DESK-FIXES E (2026-09-28) — AGE OR DATE OF BIRTH IS MANDATORY (DECIDED: standard Indian hospital
    practice; an ESTIMATED age is enough). The walk registered a patient with neither and every slip
    after printed "Age: —". The server refuses `age_or_dob_required`; the form will not submit into it.
  */
  const ageKnown = formAgeYears(f) !== null;
  const ready = f.name.trim() !== "" && f.sex !== "" && ageKnown && (!needsGuardian || guardianReady) && aliasReady;
  useEffect(() => {
    if (needsGuardian) setOpen((p) => (p["guardian"] === true ? p : { ...p, guardian: true }));
  }, [needsGuardian]);

  /* Asked once, before the ABHA buttons are drawn — never discovered from a failed request. */
  const abha = useQuery({
    queryKey: ["abha-capability"],
    queryFn: abhaCapability,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  /* ABDM S1 — which ABDM panel is open under the ABHA fold, if any. */
  const [abdmPanel, setAbdmPanel] = useState<"verify" | "create" | "find_aadhaar" | null>(null);
  /*
    Taking ABDM's answer onto the form. DECIDED (NHA's M1 workbook): ABDM-verified NAME, BIRTH and
    GENDER are authoritative, so the form takes them — the clerk saw the differences and accepted them
    before pressing Use — and they will be locked on the record once linked. Mobile and address are
    the hospital's: filled from ABDM only where the form is still blank.
  */
  const takeAbdm = (flow: WireAbhaFlow, accept: boolean): void => {
    const p = flow.profile;
    if (p === null) return;
    const blank = (v: string): boolean => v.trim() === "";
    const sex = p.gender === "male" || p.gender === "female" || p.gender === "other" ? p.gender : "";
    const birth = p.dob !== null
      ? { ageMode: "dob" as const, dob: p.dob }
      : p.yearOfBirth !== null ? { ageMode: "age" as const, age: String(new Date().getFullYear() - p.yearOfBirth), dob: "" } : {};
    set({
      abhaNumber: p.abhaNumber ?? f.abhaNumber,
      abhaAddress: p.abhaAddress ?? f.abhaAddress,
      abdmLink: { kind: "abha", transactionId: flow.transactionId, accept },
      ...(p.name !== null ? { name: p.name } : {}),
      ...(sex !== "" ? { sex } : {}),
      ...birth,
      ...(blank(f.phone) && p.mobile !== null && /^[6-9]\d{9}$/.test(p.mobile) ? { phone: p.mobile } : {}),
      ...(blank(f.address) && p.addressLine !== null ? { address: p.addressLine } : {}),
    });
    setAbdmPanel(null);
  };
  const typedYears = f.ageMode === "age" ? formAgeYears(f) : null;
  const againstForm = {
    name: f.name.trim() === "" ? null : f.name,
    dob: f.ageMode === "dob" ? (f.dob === "" ? null : f.dob) : (typedYears === null ? null : String(new Date().getFullYear() - typedYears)),
    gender: f.sex === "" ? null : f.sex,
    phone: f.phone.trim() === "" ? null : f.phone,
  };

  /*
    The age box's own text. The form holds what the text MEANS (`age` or `dob`); the text itself is
    kept here so a half-typed date is not wiped on each keystroke. When the form's meaning changes
    from outside the box — an ABHA or a pre-registration filling it — the text follows.
  */
  const [ageText, setAgeText] = useState(() => ageOrDobText(f));
  const ageRead = parseAgeOrDob(ageText);
  const bornAge = ageRead?.kind === "dob" ? agePartsOf(ageRead.iso) : null;
  const formText = ageOrDobText(f);
  useEffect(() => {
    const read = parseAgeOrDob(ageText);
    const same = read === null ? formText === "" : read.kind === "age" ? f.ageMode === "age" && f.age === ageReadingText(read) : f.ageMode === "dob" && f.dob.slice(0, 10) === read.iso;
    if (!same) setAgeText(formText);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the FORM; the text changing is not a reason to run
  }, [formText, f.ageMode]);

  const addCoverage = (): void => { set({ coverages: [...f.coverages, { ...EMPTY_COVERAGE }] }); };
  const setCoverage = (i: number, next: Partial<CoverageDraft>): void => {
    set({ coverages: f.coverages.map((c, idx) => (idx === i ? { ...c, ...next } : c)) });
  };

  return (
    <div style={{ maxWidth: 980 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 11 }}>
        <span style={{ fontSize: 19, fontWeight: 700, letterSpacing: "-.01em" }}>
          {t("registrationCounter.register.heading")}
        </span>
        <span style={{ fontSize: 12, color: "var(--dim)" }}>
          {t("registrationCounter.register.subheading")}
        </span>
      </div>

      {/* ═══ THE FOUR FIELDS. UNCHANGED, AND STILL THE ONLY ONES THE FAST PATH FILLS. ═══ */}
      <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1.1fr .7fr 1fr", gap: 11, marginTop: 15 }}>
        <div>
          <div className="tag" style={{ marginBottom: 5 }}>{t("registrationCounter.register.fullName")}</div>
          <input autoFocus className="in" data-testid="reg-name" value={f.name} onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div>
          <div className="tag" style={{ marginBottom: 5 }}>{t("registrationCounter.register.mobile")}</div>
          <input className="in mo" data-testid="reg-phone" inputMode="numeric" value={f.phone} onChange={(e) => set({ phone: e.target.value })} />
        </div>
        <div>
          {/*
            AGE OR DATE OF BIRTH IN ONE BOX (owner, 2026-10-01) — `parseAgeOrDob` reads what was typed
            and decides which travels; the server still refuses both together (`dob_or_age`), and
            only one is ever set. The line under the box says back what was understood, so a clerk
            who typed 14/03/1986 sees "born 14 Mar 1986 · 40 y" before pressing register.
          */}
          <div className="tag" style={{ marginBottom: 5 }}>{t("registrationCounter.register.ageOrDob")}</div>
          <input
            className="in mo" data-testid="reg-age" inputMode="text" autoComplete="off"
            placeholder={t("registrationCounter.register.ageOrDobHint")}
            value={ageText}
            onChange={(e) => {
              const raw = e.target.value;
              setAgeText(raw);
              const read = parseAgeOrDob(raw);
              set(read === null ? { ageMode: "age", age: "", dob: "" }
                : read.kind === "age" ? { ageMode: "age", age: ageReadingText(read), dob: "" }
                : { ageMode: "dob", age: "", dob: read.iso });
            }}
          />
          {ageRead === null ? (
            ageText.trim() === "" ? null : (
              <div data-testid="reg-age-unread" style={{ fontSize: 11, color: "var(--gold)", marginTop: 4 }}>{t("registrationCounter.register.ageOrDobUnread")}</div>
            )
          ) : ageRead.kind === "dob" ? (
            <div data-testid="reg-age-read" style={{ fontSize: 11, color: "var(--green)", marginTop: 4 }}>
              {t("registrationCounter.register.ageOrDobBorn", {
                date: new Date(`${ageRead.iso}T00:00:00Z`).toLocaleDateString(dateLocale(), { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }),
                age: ageWords(bornAge !== null && bornAge.years >= 1 ? { ...bornAge, months: 0, days: 0 } : bornAge ?? { years: 0, months: 0, days: 0 }),
              })}
            </div>
          ) : ageRead.months !== undefined || ageRead.days !== undefined ? (
            <div data-testid="reg-age-read" style={{ fontSize: 11, color: "var(--green)", marginTop: 4 }}>
              {t("registrationCounter.register.ageOrDobAge", {
                age: ageWords({ years: ageRead.years, months: ageRead.months ?? 0, days: ageRead.days ?? 0 }),
              })}
            </div>
          ) : null}
        </div>
        <div>
          <div className="tag" style={{ marginBottom: 5 }}>{t("registrationCounter.register.sex")}</div>
          <div style={{ display: "flex", gap: 5, height: 40 }}>
            {([["male", "M"], ["female", "F"], ["other", "O"]] as const).map(([value, letter]) => (
              <button
                key={value}
                data-testid={`reg-sex-${value}`}
                onClick={() => set({ sex: value })}
                style={{
                  flexGrow: 1, borderRadius: 6,
                  border: `1px solid ${f.sex === value ? "var(--green)" : "var(--line)"}`,
                  background: f.sex === value ? "var(--green)" : "var(--card)",
                  color: f.sex === value ? "#fff" : "var(--dim)",
                  textAlign: "center", fontWeight: f.sex === value ? 700 : 400,
                }}
              >
                {letter}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/*
        ═══ WHERE THEY LIVE — OPEN, IN THE ADDRESS BOX'S PLACE (owner, 2026-10-01) ═══

        *"Instead of putting Address text box under Full Name, Mobile, Age, Sex … unhide the 'Where
        they live' and show it there as a replacement of one text box for Address."* The one box asked
        for "street, area, district" in a single line and the four fields that take them apart sat
        folded shut further down, so district, state and PIN were almost never filled.

        The first field IS the address line (`addressLine`, still `reg-address`). The fold's own
        "area / landmark" box was bound to `area`, which no request ever carried — what a clerk typed
        there was dropped. It is gone with the fold.
      */}
      <div className="box" data-testid="reg-where" style={{ marginTop: 12, padding: "10px 13px 12px", background: "var(--wash)" }}>
        <div className="tag">{t("registrationCounter.register.where.title")}</div>
        <div style={{ ...GRID4, gridTemplateColumns: "1.9fr 1.1fr 1fr .7fr" }}>
          <Field label={t("registrationCounter.register.where.area")} testId="reg-address" value={f.address} onChange={(v) => set({ address: v })} />
          <Field label={t("registrationCounter.register.where.district")} testId="reg-district" value={f.district} onChange={(v) => set({ district: v })} />
          <Field label={t("registrationCounter.register.where.state")} testId="reg-state" value={f.stateName} onChange={(v) => set({ stateName: v })} />
          <Field label={t("registrationCounter.register.where.pincode")} testId="reg-pincode" mono value={f.pincode} onChange={(v) => set({ pincode: v })} />
        </div>
      </div>

      {/* Allergies — only for a seat that may record one (`patients.update`, the POST's own gate). */}
      {canRecordAllergy && (
        <RegAllergies
          list={f.allergies} pending={f.allergyPending}
          onChange={(next) => { set(next); }}
        />
      )}

      {/* ═══ THE GUARDIAN — opened by the age, not by the clerk remembering ═══ */}
      <Fold
        title={t("registrationCounter.register.guardian.title")}
        hint={needsGuardian ? t("registrationCounter.register.guardian.required") : t("registrationCounter.register.optional")}
        open={open["guardian"] === true}
        onToggle={() => { toggle("guardian"); }}
        testId="fold-guardian"
        accent={needsGuardian && !guardianReady}
      >
        {needsGuardian ? (
          <p data-testid="guardian-why" style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: "16px", margin: "8px 0 0" }}>
            {t("registrationCounter.register.guardian.why")}
          </p>
        ) : null}
        <div style={GRID4}>
          <Field label={t("registrationCounter.register.guardian.name")} testId="guardian-name" value={f.guardianName} onChange={(v) => set({ guardianName: v })} />
          <Picker
            label={t("registrationCounter.register.guardian.relationship")}
            testId="guardian-relationship"
            value={f.guardianRelationship}
            onChange={(v) => set({ guardianRelationship: v as typeof f.guardianRelationship })}
            options={[
              ["father", t("registrationCounter.register.guardian.father")],
              ["mother", t("registrationCounter.register.guardian.mother")],
              ["spouse", t("registrationCounter.register.guardian.spouse")],
              ["sibling", t("registrationCounter.register.guardian.sibling")],
              ["legal_guardian", t("registrationCounter.register.guardian.legal")],
              ["other", t("registrationCounter.register.guardian.other")],
            ]}
          />
          <Field label={t("registrationCounter.register.mobile")} testId="guardian-phone" mono value={f.guardianPhone} onChange={(v) => set({ guardianPhone: v })} />
          <Field label={t("registrationCounter.register.guardian.idNumber")} testId="guardian-id" mono value={f.guardianIdNumber} onChange={(v) => set({ guardianIdNumber: v })} />
        </div>
        {/*
          ═══ FD-25 — WHAT THE GUARDIAN MAY DO, ASKED RATHER THAN DEFAULTED ═══

          The server has stored these four since the guardians table existed and NOTHING HAS EVER
          SENT ONE, so every guardian on file holds the column defaults — and the defaults answer a
          DPDP §9 question nobody was asked: `consents` defaults TRUE. Consent to treat a child is
          not the same authority as paying their bill, and a form that collapses them has decided
          the harder one by omission. Four switches, and all four travel on every registration.
        */}
        <div style={{ marginTop: 11 }}>
          <TogglePills
            label={t("registrationCounter.register.guardian.authority")}
            testId="guardian-authority"
            value={{
              messages: f.guardianAuthorityMessages,
              bills: f.guardianAuthorityBills,
              consents: f.guardianAuthorityConsents,
              records: f.guardianAuthorityRecords,
            }}
            onChange={(k, next) => {
              set(k === "messages" ? { guardianAuthorityMessages: next }
                : k === "bills" ? { guardianAuthorityBills: next }
                : k === "consents" ? { guardianAuthorityConsents: next }
                : { guardianAuthorityRecords: next });
            }}
            options={[
              ["messages", t("registrationCounter.register.guardian.authorityMessages")],
              ["bills", t("registrationCounter.register.guardian.authorityBills")],
              ["consents", t("registrationCounter.register.guardian.authorityConsents")],
              ["records", t("registrationCounter.register.guardian.authorityRecords")],
            ] as const}
          />
          <p style={{ fontSize: 11, color: "var(--dim)", lineHeight: "15px", margin: "8px 0 0" }}>
            {t("registrationCounter.register.guardian.authorityWhy")}
          </p>
        </div>
      </Fold>

      {/* ═══ ABHA ═══ */}
      <Fold
        title={t("registrationCounter.register.abha.title")}
        hint={t("registrationCounter.register.abha.hint")}
        open={open["abha"] === true}
        onToggle={() => { toggle("abha"); }}
        testId="fold-abha"
      >
        <div style={GRID3}>
          <Field label={t("registrationCounter.register.abha.number")} testId="abha-number" mono placeholder="12-3456-7890-1234" value={f.abhaNumber} onChange={(v) => set({ abhaNumber: v })} />
          <Field label={t("registrationCounter.register.abha.address")} testId="abha-address" mono placeholder="name@abdm" value={f.abhaAddress} onChange={(v) => set({ abhaAddress: v })} />
        </div>
        {/*
          THE BUTTONS SAY WHAT THIS HOSPITAL CAN ACTUALLY DO, and the capability call is what decides.
          Recording a number the patient reads off their phone needs no gateway and works today.
          CREATING an ABHA, or VERIFYING one, is ABDM's to answer and nobody else's — so those two are
          disabled with the reason in plain words rather than shown live and failing in a clerk's face
          with a patient waiting. Nothing here may ever stamp `verified` locally: that is a claim about
          a national registry, and `abha_number` is a field a re-rendered document reprints.
        */}
        <div style={{ display: "flex", alignItems: "center", gap: 9, marginTop: 12, flexWrap: "wrap" }}>
          <button
            type="button"
            className="sec"
            data-testid="abha-link"
            onClick={() => { toggle("abha"); }}
            disabled={f.abhaNumber.trim() === "" && f.abhaAddress.trim() === ""}
          >
            {t("registrationCounter.register.abha.link")}
          </button>
          {/*
            ABDM S1 — DRAWN ONLY WHEN THEY WORK. Verify is on whenever ABDM (and its ABHA service) is;
            create is on only when the hospital has switched Aadhaar-OTP creation on, which it has not
            (owner ruling pending) — so today the button does not exist rather than sitting greyed out.
          */}
          {abha.data?.canCreate === true ? (
            <button type="button" className="sec" data-testid="abha-create" onClick={() => setAbdmPanel(abdmPanel === "create" ? null : "create")}>
              {t("registrationCounter.register.abha.create")}
            </button>
          ) : null}
          {abha.data?.canVerify === true ? (
            <button type="button" className="sec" data-testid="abha-verify" onClick={() => setAbdmPanel(abdmPanel === "verify" ? null : "verify")}>
              {t("registrationCounter.register.abha.verify")}
            </button>
          ) : null}
          {/* VRFY_ABHA_401 — "find ABHA" by Aadhaar rides the same switch as creation: off until ruled. */}
          {abha.data?.canCreate === true ? (
            <button type="button" className="sec" data-testid="abha-find-aadhaar" onClick={() => setAbdmPanel(abdmPanel === "find_aadhaar" ? null : "find_aadhaar")}>
              {t("abdm.find.open")}
            </button>
          ) : null}
        </div>
        {f.abdmLink !== null ? (
          <p data-testid="abdm-pending-link" style={{ fontSize: 11.5, color: "var(--green)", lineHeight: "16px", marginTop: 9 }}>
            {t("abdm.verify.pendingLink")}
          </p>
        ) : null}
        {abdmPanel !== null ? (
          <AbdmVerifyPanel
            key={abdmPanel}
            mode={abdmPanel}
            initialIdentifier={f.abhaNumber.trim() !== "" ? f.abhaNumber : f.abhaAddress}
            against={againstForm}
            onUse={takeAbdm}
            onClose={() => setAbdmPanel(null)}
          />
        ) : null}
        {abha.data !== undefined && !abha.data.configured ? (
          <p data-testid="abha-not-configured" style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: "16px", marginTop: 9 }}>
            {t("registrationCounter.register.abha.notConfigured")}
          </p>
        ) : null}
      </Fold>

      {/* ═══ THE REST OF THE PERSON ═══ */}
      <Fold
        title={t("registrationCounter.register.more.title")}
        hint={t("registrationCounter.register.optional")}
        open={open["more"] === true}
        onToggle={() => { toggle("more"); }}
        testId="fold-more"
      >
        <div style={GRID4}>
          <Field label={t("registrationCounter.register.more.title_")} testId="reg-title" value={f.title} onChange={(v) => set({ title: v })} />
          <Field label={t("registrationCounter.register.more.fatherHusband")} testId="reg-father" value={f.fatherHusbandName} onChange={(v) => set({ fatherHusbandName: v })} />
          <Picker
            label={t("registrationCounter.register.more.marital")}
            testId="reg-marital"
            value={f.maritalStatus}
            onChange={(v) => set({ maritalStatus: v })}
            options={[
              ["single", t("registrationCounter.register.more.single")],
              ["married", t("registrationCounter.register.more.married")],
              ["widowed", t("registrationCounter.register.more.widowed")],
              ["divorced", t("registrationCounter.register.more.divorced")],
              ["separated", t("registrationCounter.register.more.separated")],
            ]}
          />
          <Picker
            label={t("registrationCounter.register.more.bloodGroup")}
            testId="reg-blood"
            value={f.bloodGroup}
            onChange={(v) => set({ bloodGroup: v })}
            options={(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const).map((g) => [g, g] as const)}
          />
        </div>
        <div style={GRID4}>
          <Field label={t("registrationCounter.register.more.altPhone")} testId="reg-altphone" mono value={f.altPhone} onChange={(v) => set({ altPhone: v })} />
          <Field label={t("registrationCounter.register.more.religion")} testId="reg-religion" value={f.religion} onChange={(v) => set({ religion: v })} />
          <Field label={t("registrationCounter.register.more.occupation")} testId="reg-occupation" value={f.occupation} onChange={(v) => set({ occupation: v })} />
          <Field label={t("registrationCounter.register.more.income")} testId="reg-income" mono value={f.monthlyIncome} onChange={(v) => set({ monthlyIncome: v })} />
        </div>
      </Fold>


      {/* ═══ THE DOCUMENT THE CLERK WAS HANDED ═══ */}
      <Fold
        title={t("registrationCounter.register.id.title")}
        hint={t("registrationCounter.register.id.hint")}
        open={open["id"] === true}
        onToggle={() => { toggle("id"); }}
        testId="fold-id"
      >
        <div style={GRID3}>
          <Field label={t("registrationCounter.register.id.nationality")} testId="reg-nationality" value={f.nationality} onChange={(v) => set({ nationality: v })} />
          <Picker
            label={t("registrationCounter.register.id.type")}
            testId="reg-idtype"
            value={f.nationalIdType}
            onChange={(v) => set({ nationalIdType: v })}
            options={[
              ["aadhaar", t("registrationCounter.register.id.aadhaar")],
              ["pan", "PAN"],
              ["voter_id", t("registrationCounter.register.id.voter")],
              ["passport", t("registrationCounter.register.id.passport")],
              ["driving_licence", t("registrationCounter.register.id.dl")],
              ["other", t("registrationCounter.register.id.other")],
            ]}
          />
          <Field label={t("registrationCounter.register.id.number")} testId="reg-idnumber" mono value={f.nationalIdNumber} onChange={(v) => set({ nationalIdNumber: v })} />
        </div>
        {/* Said out loud, because a clerk typing a full Aadhaar deserves to know what is kept. */}
        <p style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: "16px", marginTop: 9 }}>
          {t("registrationCounter.register.id.lastFour")}
        </p>
      </Fold>

      {/* ═══ HOW IT GETS PAID FOR ═══ */}
      <Fold
        title={t("registrationCounter.register.cover.title")}
        hint={f.coverages.length === 0 ? t("registrationCounter.register.optional") : String(f.coverages.length)}
        open={open["cover"] === true}
        onToggle={() => { toggle("cover"); }}
        testId="fold-cover"
      >
        {f.coverages.map((c, i) => (
          <div key={i} className="box" style={{ marginTop: 11, padding: "10px 12px", background: "var(--wash)" }}>
            <div style={GRID4}>
              <Picker
                label={t("registrationCounter.register.cover.kind")}
                testId={`cover-kind-${String(i)}`}
                value={c.kind}
                onChange={(v) => { setCoverage(i, { kind: v as CoverageDraft["kind"] }); }}
                options={[
                  ["pmjay", t("registrationCounter.register.cover.pmjay")],
                  ["insurance", t("registrationCounter.register.cover.insurance")],
                  ["tpa", t("registrationCounter.register.cover.tpa")],
                  ["corporate", t("registrationCounter.register.cover.corporate")],
                  ["cghs", "CGHS"],
                  ["esic", "ESIC"],
                  ["other", t("registrationCounter.register.cover.other")],
                ]}
              />
              <Field label={t("registrationCounter.register.cover.payer")} testId={`cover-payer-${String(i)}`} value={c.payerName} onChange={(v) => { setCoverage(i, { payerName: v }); }} />
              <Field label={t("registrationCounter.register.cover.tpaName")} testId={`cover-tpa-${String(i)}`} value={c.tpaName} onChange={(v) => { setCoverage(i, { tpaName: v }); }} />
              <Field label={t("registrationCounter.register.cover.plan")} testId={`cover-plan-${String(i)}`} value={c.planClass} onChange={(v) => { setCoverage(i, { planClass: v }); }} />
            </div>
            <div style={GRID4}>
              <Field label={t("registrationCounter.register.cover.policy")} testId={`cover-policy-${String(i)}`} mono value={c.policyNumber} onChange={(v) => { setCoverage(i, { policyNumber: v }); }} />
              <Field label={t("registrationCounter.register.cover.card")} testId={`cover-card-${String(i)}`} mono value={c.cardNumber} onChange={(v) => { setCoverage(i, { cardNumber: v }); }} />
              <Field label={t("registrationCounter.register.cover.beneficiary")} testId={`cover-beneficiary-${String(i)}`} mono value={c.beneficiaryId} onChange={(v) => { setCoverage(i, { beneficiaryId: v }); }} />
              <Field label={t("registrationCounter.register.cover.employee")} testId={`cover-employee-${String(i)}`} mono value={c.employeeId} onChange={(v) => { setCoverage(i, { employeeId: v }); }} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 9, marginTop: 10 }}>
              {/*
                WAS THE CARD ACTUALLY SEEN? A coverage the hospital may extend credit against must
                never be indistinguishable from one somebody mentioned in passing.
              */}
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--dim)" }}>
                <input
                  type="checkbox"
                  data-testid={`cover-seen-${String(i)}`}
                  checked={c.verificationStatus === "card_seen"}
                  onChange={(e) => { setCoverage(i, { verificationStatus: e.target.checked ? "card_seen" : "self_declared" }); }}
                />
                {t("registrationCounter.register.cover.cardSeen")}
              </label>
              <button
                type="button"
                className="sec"
                data-testid={`cover-remove-${String(i)}`}
                onClick={() => { set({ coverages: f.coverages.filter((_, idx) => idx !== i) }); }}
              >
                {t("registrationCounter.register.cover.remove")}
              </button>
            </div>
          </div>
        ))}
        <button type="button" className="sec" data-testid="cover-add" style={{ marginTop: 11 }} onClick={addCoverage}>
          {t("registrationCounter.register.cover.add")}
        </button>
      </Fold>

      {/* ═══ WHO SENT THEM ═══ */}
      <Fold
        title={t("registrationCounter.register.ref.title")}
        hint={t("registrationCounter.register.optional")}
        open={open["ref"] === true}
        onToggle={() => { toggle("ref"); }}
        testId="fold-ref"
      >
        <div style={GRID4}>
          <Picker
            label={t("registrationCounter.register.ref.source")}
            testId="reg-refsource"
            value={f.referredBySource}
            onChange={(v) => set({ referredBySource: v })}
            options={[
              ["self", t("registrationCounter.register.ref.self")],
              ["doctor", t("registrationCounter.register.ref.doctor")],
              ["hospital", t("registrationCounter.register.ref.hospital")],
              ["camp", t("registrationCounter.register.ref.camp")],
              ["employer", t("registrationCounter.register.ref.employer")],
              ["online", t("registrationCounter.register.ref.online")],
              ["partner", t("registrationCounter.register.ref.partner")],
              ["other", t("registrationCounter.register.ref.other")],
            ]}
          />
          <Field label={t("registrationCounter.register.ref.name")} testId="reg-refname" value={f.referredByName} onChange={(v) => set({ referredByName: v })} />
          <Field label={t("registrationCounter.register.ref.speciality")} testId="reg-refspeciality" value={f.referredBySpeciality} onChange={(v) => set({ referredBySpeciality: v })} />
          <Field label={t("registrationCounter.register.mobile")} testId="reg-refphone" mono value={f.referredByPhone} onChange={(v) => set({ referredByPhone: v })} />
        </div>
      </Fold>

      {/* ═══ THE TWO FLAGS THAT ARE DECISIONS, NOT DATA ═══ */}
      <Fold
        title={t("registrationCounter.register.flags.title")}
        hint={t("registrationCounter.register.optional")}
        open={open["flags"] === true}
        onToggle={() => { toggle("flags"); }}
        testId="fold-flags"
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 9, marginTop: 11 }}>
          <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12 }}>
            <input
              type="checkbox"
              data-testid="reg-confidential"
              checked={f.isConfidential}
              onChange={(e) => set({ isConfidential: e.target.checked })}
            />
            <span>
              {t("registrationCounter.register.flags.confidential")}
              <span style={{ display: "block", fontSize: 11, color: "var(--dim)" }}>
                {t("registrationCounter.register.flags.confidentialWhy")}
              </span>
            </span>
          </label>
          {/*
            ═══ FD-25 — THE ALIAS, WITHOUT WHICH THIS TICK WAS A GUARANTEED REFUSAL ═══

            `registration.ts` throws `alias_required` when the flag arrives without one. This screen
            sent the flag and never an alias, and `WireRegisterBody` did not declare the field, so
            every clerk who ever ticked this box got a 400 with nothing on screen to satisfy it.

            It appears only when the box is ticked, because an alias on an ordinary record is a
            public name nobody asked for. The copy says what the alias DOES — it replaces the name
            on the strip, the board and the queue display, for everyone — because a clerk choosing
            "Patient 44" over "Mr Sharma" is choosing what a waiting room will see.
          */}
          {f.isConfidential ? (
            <div style={{ paddingLeft: 24 }}>
              <Field
                label={t("registrationCounter.register.flags.alias")}
                testId="reg-alias"
                value={f.alias}
                onChange={(v) => set({ alias: v })}
                placeholder={t("registrationCounter.register.flags.aliasPlaceholder")}
              />
              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12, marginTop: 9 }}>
                <input
                  type="checkbox"
                  data-testid="reg-sensitive-context"
                  checked={f.sensitiveContext}
                  onChange={(e) => set({ sensitiveContext: e.target.checked })}
                />
                <span>
                  {t("registrationCounter.register.flags.sensitiveContext")}
                  <span style={{ display: "block", fontSize: 11, color: "var(--dim)" }}>
                    {t("registrationCounter.register.flags.sensitiveContextWhy")}
                  </span>
                </span>
              </label>
            </div>
          ) : null}
          {/*
            DPDP D9 — OPT-IN MEANS THE PATIENT ACTED. Never pre-checked, and the label says what is
            being consented to rather than "promotional messages?" with a box beside it.
          */}
          <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12 }}>
            <input
              type="checkbox"
              data-testid="reg-promotional"
              checked={f.promotionalOptIn}
              onChange={(e) => set({ promotionalOptIn: e.target.checked })}
            />
            <span>
              {t("registrationCounter.register.flags.promotional")}
              <span style={{ display: "block", fontSize: 11, color: "var(--dim)" }}>
                {t("registrationCounter.register.flags.promotionalWhy")}
              </span>
            </span>
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 11 }}>
            <Field label={t("registrationCounter.register.flags.legacyUhid")} testId="reg-legacy" mono value={f.legacyUhid} onChange={(v) => set({ legacyUhid: v })} />
            <Picker
              label={t("registrationCounter.register.flags.language")}
              testId="reg-language"
              value={f.language}
              onChange={(v) => set({ language: v as typeof f.language })}
              options={[["hi", "हिन्दी"], ["en", "English"]]}
            />
          </div>
        </div>
      </Fold>

      {/*
        ═══ THE DUPLICATE WARNING — A WARNING A HUMAN MAY OVERRIDE, NEVER A GATE ═══

        `POST /patients` refuses once with `duplicate_suspected` and hands back the near matches,
        each carrying the SAME `matchedOn` reasons the search row renders. A real second Asha Devi on
        a shared family phone must still be registrable: a system that refuses her teaches the desk
        to invent phone numbers, which is worse than the duplicate. So there are two doors here and
        the safe one is on the left.
      */}
      {s.duplicates === null ? null : (
        <div className="box" style={{ marginTop: 14, borderColor: "var(--gold-line)", background: "var(--gold-soft)", overflow: "hidden" }}>
          <div style={{ padding: "12px 14px" }}>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--gold)" }}>
              {s.duplicates.length} {s.duplicates.length === 1 ? "person" : "people"} on file look like this one
            </div>
            <div style={{ fontSize: 11.5, color: "var(--dim)", marginTop: 3, lineHeight: "16px" }}>
              Ask the one question that settles it, then pick. Registering anyway is allowed and recorded as your judgement.
            </div>
          </div>
          {s.duplicates.map((hit) => (
            <div key={hit.id} className="drow" style={{ background: "var(--card)" }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, width: 170 }}>{hit.name}</span>
              <span className="mo" style={{ fontSize: 11, color: "var(--dim)", width: 96 }}>{hit.phone ?? "no mobile"}</span>
              <span className="mo" style={{ fontSize: 11.5, fontWeight: 600, width: 120 }}>{hit.uhid}</span>
              <div style={{ display: "flex", gap: 5, flexGrow: 1 }}>
                {matchReasonKeys(hit.matchedOn).map((key) => (
                  <span key={key} className="pill gd" style={{ height: 20 }}>{t(key)}</span>
                ))}
              </div>
              <button className="sec grn" onClick={() => d.hold(personOf(hit))}>this is them</button>
            </div>
          ))}
          <div style={{ display: "flex", gap: 9, padding: "12px 14px", background: "var(--card)", borderTop: "1px solid var(--line2)" }}>
            <button className="sec" onClick={() => void d.enrol(true)} disabled={s.busy === "enrol"}>
              none of these — register a new file anyway
            </button>
          </div>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 13, marginTop: 22, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
        <button className="pri" data-testid="reg-submit" onClick={() => void d.enrol(false)} disabled={!ready || s.busy === "enrol"}>
          {s.busy === "enrol" ? "allocating a UHID…" : "register → appointment"}
          <span className="kb dk">⏎</span>
        </button>
        <span style={{ fontSize: 11, color: "var(--dim)", maxWidth: 400, lineHeight: "15px" }}>
          The UHID is allocated and the person stays in the left column — the session never drops between stages.
        </span>
      </div>

      {/*
        THE REFUSAL THE SCREEN CAN SEE COMING, SAID BEFORE THE SERVER SAYS IT. Without this the
        clerk presses register with a child in front of them and gets a 400 they cannot act on.
      */}
      {needsGuardian && !guardianReady ? (
        <AgentLine>{t("registrationCounter.register.guardian.blocked")}</AgentLine>
      ) : null}

      {!ageKnown && f.name.trim() !== "" ? (
        <div data-testid="reg-age-required">
          <AgentLine>Age or date of birth is needed to register — an estimate is fine (&ldquo;about 60&rdquo;). Doses, lab ranges and the guardian rule all read it.</AgentLine>
        </div>
      ) : null}

      {f.phone.replace(/\s/g, "").length > 0 && f.phone.replace(/\s/g, "").length < 10 ? (
        <AgentLine>That mobile is {f.phone.replace(/\s/g, "").length} digits. The server wants a full one, or none at all — a half number is worse than blank.</AgentLine>
      ) : null}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════════════════════════
   3 · APPOINTMENT — the complaint, in the patient's own words, and the live board
   ══════════════════════════════════════════════════════════════════════════════════════════════ */

function QueueBar({ doc }: { doc: WireDoctorSummary }): React.ReactElement {
  const wait = waitMinutes(doc);
  /* §3 — marigold past six waiting, which is the artifact's threshold, not a computed one. */
  const heavy = doc.waitingCount > 6;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, width: 150 }}>
      <div style={{ height: 8, borderRadius: 2, flexGrow: 1, background: "var(--wash)", overflow: "hidden" }}>
        <div style={{
          height: "100%", width: `${String(Math.min(100, doc.waitingCount * 11))}%`,
          background: heavy ? "var(--gold)" : "var(--green)", opacity: .75,
        }} />
      </div>
      <span className="mo" style={{ fontSize: 10.5, color: "var(--dim)" }}>{doc.waitingCount}</span>
      <span className="mo" style={{ fontSize: 10.5, color: "var(--faint)" }}>{wait}m</span>
    </div>
  );
}

function StageAppointment(): React.ReactElement {
  const d = useDesk();
  const { s } = d;
  const { t } = useTranslation();
  /*
    Owner 2026-10-05: the visit-type box must say what the visit will actually cost. It reads the
    consultation terms (the Fees switch and the prices in force) on the desk's own door; while they
    are unknown — loading, refused, or failed — it names the visit type and makes NO fee claim,
    because "no fee" or "chargeable" said wrongly is worse than saying nothing.
  */
  const mayOpenVisits = useAuth().can("opd.visits.open");
  const terms = useQuery({ queryKey: ["billing", "consult-terms"], queryFn: fetchConsultTerms, enabled: mayOpenVisits, staleTime: 60_000, retry: false });
  const feeOff = terms.data?.consultFeeOff ?? false;
  const revisitPaise = terms.data?.paise.revisit ?? null;
  const revisitCharged = terms.data !== undefined && !feeOff && revisitPaise !== null && revisitPaise > 0;
  const revisitLabel = terms.data === undefined ? "revisitNeutral" : revisitCharged ? "revisitCharged" : "revisit";
  const renewalLabel = terms.data === undefined ? "renewalNeutral" : feeOff ? "renewalFree" : "renewal";

  /*
    THE RANKING IS THE SERVER'S, BROKEN ONLY BY THE SHORTEST OPEN LINE.

    `triage.departmentIds` is the order the server returned; departments it did not name keep their
    own order, which `deptQueues` already sorted by department. Within an equal triage rank the tie
    is broken by wait, because that is the only thing the desk can improve for the patient. When
    there is no complaint typed yet, the whole list is simply the board — never a guess.

    Hooks run before the future-tab branch below: a hook after a conditional return is a hook that
    changes order between renders, which React forbids and the linter catches.
  */
  const ranked = useMemo(() => {
    const ids = s.triage?.departmentIds ?? [];
    if (ids.length === 0) return d.queues;
    const rank = new Map(ids.map((id, i) => [id, i]));
    return [...d.queues].sort((a, b) => {
      const ra = rank.get(a.departmentId) ?? 99;
      const rb = rank.get(b.departmentId) ?? 99;
      if (ra !== rb) return ra - rb;
      return a.poolWaitMinutes - b.poolWaitMinutes;
    });
  }, [d.queues, s.triage]);

  /**
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   * FD-13 — RULE 1 AND THE 20-MINUTE RULE, FINALLY ASKED FOR
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   *
   * `proposeWalkIn` and `GET /opd/continuity` were built and tested in FD-7 T2 and then imported by
   * NOTHING. The FD-9 rebuild collapsed three routes into this one screen and left the routing rail
   * behind, so this stage picked the shortest line and no more — a patient who saw Dr Sharma last
   * month was sent to whoever happened to be free, every time, and the owner's own 20-minute ruling
   * had no renderer.
   *
   * The hook sits ABOVE the future-tab return because a hook after a conditional return changes hook
   * order between renders. `topDeptId` therefore has to be read off `ranked` here rather than from
   * `pick` below, which is the same value computed before the branch instead of after it.
   *
   * The read is narrow BY DESIGN and the narrowness is the privacy design (see `continuity.ts`): the
   * clerk names the department they are already routing to, and the server answers about THAT
   * department only. It never enumerates where a patient has been — "she has been to Psychiatry" is
   * a clinical fact, and 07a/07b were spent closing exactly that class of leak.
   */
  const topDeptId = ranked[0]?.departmentId ?? null;
  const personId = s.person?.id ?? null;
  const continuity = useQuery({
    queryKey: ["continuity", personId, topDeptId],
    queryFn: () => getContinuity(personId ?? "", topDeptId ?? ""),
    enabled: personId !== null && topDeptId !== null,
    staleTime: 60_000,
    retry: false,
  });

  if (s.tab === "future") return <FutureTab />;

  const pick = ranked[0] ?? null;
  /*
    THE PROPOSAL IS THE PURE FUNCTION'S, NOT THIS COMPONENT'S. What used to live here was
    `open.reduce(shortest wait)` — rule 2 alone, with rules 1 and 3 missing and the delay rule
    unrenderable. Every ordering decision now belongs to `walk-in-routing.ts`, where each rule is
    killed by its own test; this file only draws the answer and never re-derives it.
  */
  const proposal = pick === null ? null : proposeWalkIn(pick.departmentId, pick.doctors, continuity.data?.anchor ?? null);
  const pickDoctor = proposal?.doctor ?? null;
  const suggested = (s.triage?.departmentIds ?? []).length > 0;

  return (
    <div style={{ maxWidth: 900 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button className="pill on" style={{ height: 27 }}>walk-in now</button>
        <button className="pill" style={{ height: 27 }} onClick={() => d.patch({ tab: "future" })}>future appointment</button>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>a future booking never drops today's session</span>
      </div>

      <OpenVisits />

      <div style={{ marginTop: 16 }}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>
          What brings {s.person === null ? "them" : s.person.name.split(" ")[0]} in?
        </div>
        {/*
          FD-8 — THE COMPLAINT IS TYPED IN THE PATIENT'S OWN WORDS AND RANKED SERVER-SIDE.
          Hindi, English or Hinglish. The model call is on the server because the gateway credential
          must never reach a bundle every user of the hospital can read; `source` comes back saying
          whether a model or the keyword table answered, and the chip below says which — advice
          whose origin is hidden gets trusted too much.
        */}
        <input
          data-testid="complaint"
          className="in complaint"
          style={{ height: 46, marginTop: 10, fontSize: 15 }}
          /*
            The examples are ORDINARY OPD complaints on purpose. This read "seene mein dard · fever
            · knee pain · sugar-BP · बुखार" until red flags landed — that is, it invited the clerk to
            practise on a cardiac emergency, and every demo of this screen taught somebody that
            chest pain is a thing you book an appointment for. It is now the first thing the brake
            stops, so it has no business being the placeholder.
          */
          placeholder="bukhar · khansi · ghutne mein dard · aankh mein dard · sugar-BP…"
          value={s.complaint}
          onChange={(e) => { d.patch({ complaint: e.target.value }); d.runTriage(e.target.value); }}
        />
        <div style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
          {["bukhar", "khansi", "ghutne mein dard", "aankh mein dard", "sugar BP"].map((x) => (
            <button key={x} className="pill" onClick={() => { d.patch({ complaint: x }); d.runTriage(x); }}>{x}</button>
          ))}
          {s.triageBusy ? <span className="tag">ranking…</span> : null}
          {s.triage === null ? null : (
            <span className="pill" title="Where the ranking came from">
              ranked by {s.triage.source === "model" ? "the triage model" : s.triage.source === "prior" ? "this hospital's past visits" : "the keyword table"}
            </span>
          )}
        </div>

        {/*
          ═══════════════════════════════════════════════════════════════════════════════════════
          THE BRAKE, AND IT COMES BEFORE EVERY OTHER OUTCOME ON THIS STAGE
          ═══════════════════════════════════════════════════════════════════════════════════════

          Owner, 2026-09-17: *"my front desk staff are non medico background and so they would rely
          on the operating system to suggest them doctor/department."* A doctor overrides a bad
          suggestion; a clerk with no clinical training follows it, because following it is the
          point of the tool.

          So when the server flags an emergency there is NO proposal, NO doctor, and NO assign
          button — `suggestions` comes back empty by construction and this branch renders instead of
          all of them. It is deliberately not a red-tinted version of the normal card with the
          button still on it: a button that is present is a button that gets pressed.
        */}
        {s.triage?.redFlag != null ? (
          <AgentLine>
            <b>{t(s.triage.redFlag.reasonKey)}</b>{" "}
            {t("opdTriage.redFlag.action")}
            {/* ER lane 2 (#809, E9) — one tap puts the patient on the ER board as Expected from OPD. */}
            {s.person !== null ? <>{" "}<SendToCasualty patientId={s.person.id} complaint={s.complaint} reasonKey={s.triage.redFlag.reasonKey} /></> : null}
          </AgentLine>
        ) : d.openVisits.length > 0 && s.complaint.trim() === "" ? (
          /*
            DESK-FIXES B — with a visit already open today (a referral above all), the one-click
            "Seen here before — assign" proposal is the wrong headline: it offered the walk's patient
            a fresh GM seating beside the Ophthalmology referral they were holding. The board stays
            for a genuine second problem, and the proposal returns the moment a complaint is typed.
          */
          <AgentLine>
            <span data-testid="open-visit-first">
              <b>They already have a visit open today</b> — it is above. Seat them again only for a second problem: type it and I will propose a doctor.
            </span>
          </AgentLine>
        ) : pick === null ? (
          <AgentLine>
            No department has a doctor on today's board. Nothing can be seated until the supervisor opens a session.
          </AgentLine>
        ) : pickDoctor === null ? (
          <AgentLine>
            {/*
              ═══ THREE OUTCOMES, BECAUSE THE OLD TWO BLAMED THE ROSTER FOR A ROUTING FAILURE ═══

              Owner, 2026-09-17, on the live screen: he typed "aankh me dard" and was told *"Nobody
              in the shortest department is on today's board"*. The roster was fine — Ophthalmology
              had doctors. The complaint had simply matched nothing, the seat fell back to the
              shortest department, and then reported on THAT. A clerk reading it goes looking for a
              roster fault that does not exist.

              The fix in the table (`triage.ts`, all twelve departments) makes the empty ranking
              rarer; it does not make it impossible, and a sentence that lies whenever routing fails
              is a defect on its own. So the three cases are now separate: a department WAS
              suggested; a complaint was typed and matched NOTHING; or no complaint was typed at all
              and the shortest line is simply empty.
            */}
            {suggested ? (
              <><b>{pick.departmentName}</b> fits the complaint, but nobody there is on today's board.</>
            ) : s.complaint.trim() !== "" ? (
              <>I could not match <b>{s.complaint.trim()}</b> to a department — pick one above. (<b>{pick.departmentName}</b> has the shortest line and nobody on today's board either.)</>
            ) : (
              "Nobody in the shortest department is on today's board — try another."
            )}
          </AgentLine>
        ) : (
          <>
            <AgentLine
              action="assign"
              actionTestId="propose-assign"
              busy={s.busy === "assign"}
              onAct={() => void d.assign(pick.departmentId, pickDoctor.doctor.id)}
            >
              {/*
                RULE 1 SAYS WHO AND WHEN, not merely "you have been here before". A clerk who can say
                "Dr Sharma saw you on 14 March" is making a promise the desk can keep; "you have been
                here before" is small talk.
              */}
              {proposal?.rule === "continuity" && proposal.anchor?.via === "referral" ? (
                <><b data-testid="continuity-anchor">Referred here</b> — by {proposal.anchor.referredBy ?? "a doctor here"} on {proposal.anchor.seenOn}. To {proposal.anchor.doctorName}, the doctor they were sent to.</>
              ) : proposal?.rule === "continuity" && proposal.anchor !== null ? (
                <><b data-testid="continuity-anchor">Seen here before</b> — {proposal.anchor.doctorName} on {proposal.anchor.seenOn}. Back to the same doctor.</>
              ) : suggested ? (
                <><b>{s.complaint}</b> → {pick.departmentName}.</>
              ) : (
                <><b>Shortest open line</b> is {pick.departmentName}.</>
              )}{" "}
              {pickDoctor.doctor.displayName} has {pickDoctor.waitingCount} waiting, about {proposal?.waitMinutes ?? waitMinutes(pickDoctor)} min — called around {etaClock(proposal?.waitMinutes ?? waitMinutes(pickDoctor))}.
            </AgentLine>

            {/*
              ═══ THE 20-MINUTE RULE — A HIGHLIGHT, NEVER A RE-ROUTE ═══

              Owner, 2026-09-03: *"If the wait time exceeds 20 minutes, highlight the user about the
              delay and suggest lower wait time based doctor."* Continuity still WINS: the clerk is
              told the line is long, shown who is genuinely quicker, and decides. Switching the
              patient away from the doctor who knows them, silently, would be rule 2 wearing rule 1's
              name — so the alternative is a second button and never a replacement for the first.
            */}
            {/*
              ═══ FD-17 — NEW, REVISIT OR RENEWAL, SAID BEFORE THE PATIENT IS SEATED ═══

              Owner: *"where is type of the appointment… is it new or revisit… Usually if the patient
              is visiting same department under set revisit tenure, the patient would not be charged."*

              The rule has always existed — `classifyVisit` against the last COMPLETED consultation in
              the SAME department, inside the tenure that consult's own doctor prescribed — and it was
              invisible until after seating, because `openVisitInTx` stamps `visitType` when the
              encounter is created and the fee quote explains it only then. The clerk learned a visit
              was free once the patient was already in a queue, which is after they asked.

              IT SAYS "WOULD BE" AND MEANS IT. `openVisitInTx` re-derives at seating and its answer
              wins; a patient seated tomorrow morning may have crossed the window overnight. A desk
              that promised "free" and then charged would be worse than one that said nothing.
            */}
            {proposal?.anchor == null ? null : (
              <div
                data-testid="visit-type"
                className="box"
                style={{
                  marginTop: 10, padding: "9px 13px",
                  borderColor: proposal.anchor.wouldBe === "revisit" ? "var(--green-line)" : "var(--line)",
                  background: proposal.anchor.wouldBe === "revisit" ? "var(--green-soft)" : "var(--wash)",
                }}
              >
                <span style={{ fontSize: 12.5, fontWeight: 700, color: proposal.anchor.wouldBe === "revisit" ? "var(--green)" : "var(--ink)" }}>
                  {proposal.anchor.wouldBe === "revisit"
                    ? t(`registrationCounter.visitType.${revisitLabel}`, { price: revisitPaise === null ? "" : fmtPaise(revisitPaise) })
                    : t(`registrationCounter.visitType.${renewalLabel}`)}
                </span>
                <span style={{ fontSize: 11.5, color: "var(--dim)", marginLeft: 7, lineHeight: "16px" }}>
                  {proposal.anchor.via === "referral"
                    ? t(revisitCharged || terms.data === undefined ? "registrationCounter.visitType.referralWhyCharged" : "registrationCounter.visitType.referralWhy", { until: proposal.anchor.windowEndsOn })
                    : proposal.anchor.wouldBe === "revisit"
                    ? t("registrationCounter.visitType.revisitWhy", {
                      days: proposal.anchor.followUpDays, until: proposal.anchor.windowEndsOn,
                    })
                    : t("registrationCounter.visitType.renewalWhy", {
                      days: proposal.anchor.followUpDays, ended: proposal.anchor.windowEndsOn,
                    })}
                </span>
              </div>
            )}

            {proposal?.delayed === true ? (
              <div
                className="box"
                data-testid="delay-highlight"
                style={{ marginTop: 10, padding: "10px 13px", borderColor: "var(--gold-line)", background: "var(--gold-soft)" }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--gold)" }}>
                  About {proposal.waitMinutes} minutes — longer than {DELAY_HIGHLIGHT_MINUTES}. Tell them before they sit down.
                </div>
                {proposal.alternative === null ? (
                  <div style={{ fontSize: 11.5, color: "var(--dim)", marginTop: 3, lineHeight: "16px" }}>
                    Nobody in {pick.departmentName} is quicker right now — this is already the shortest line.
                  </div>
                ) : (
                  <div style={{ display: "flex", alignItems: "center", gap: 9, marginTop: 7, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: "16px" }}>
                      {proposal.alternative.doctor.displayName} could see them in about {proposal.alternativeWaitMinutes} min.
                    </span>
                    <button
                      className="sec grn"
                      data-testid="take-alternative"
                      disabled={s.busy === "assign"}
                      onClick={() => void d.assign(pick.departmentId, proposal.alternative!.doctor.id)}
                    >
                      seat with {proposal.alternative.doctor.displayName.replace(/^Dr\.\s*/, "")} instead
                    </button>
                  </div>
                )}
              </div>
            ) : null}

            {/* The anchor doctor exists but is not on the board — say the TRUE reason, not the vague one. */}
            {proposal?.anchorUnavailable === true && proposal.anchor !== null ? (
              <div style={{ fontSize: 11.5, color: "var(--dim)", marginTop: 8, lineHeight: "16px" }} data-testid="anchor-unavailable">
                {proposal.anchor.doctorName} saw them on {proposal.anchor.seenOn} but is{" "}
                {proposal.anchorOnLeave ? "on leave today" : "not on today's board"} — so this is the shortest line instead.
              </div>
            ) : null}
          </>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 14 }}>
          {ranked.map((q, i) => <DeptCard key={q.departmentId} q={q} first={i === 0 && suggested} second={i === 1 && suggested} />)}
          {d.queues.length === 0 ? (
            <div className="box" style={{ padding: 22, textAlign: "center", color: "var(--dim)", borderStyle: "dashed" }}>
              No doctor has a session on today's board.
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * DESK-FIXES A/B — TODAY'S OPEN VISITS COME BEFORE ANY NEW SEATING
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Walk, 2026-09-28: a patient reopened with MED-1 printed UNPAID was offered a fresh seating and
 * "Nothing to bill yet"; a patient the GM doctor had just referred to Ophthalmology was offered
 * "Revisit — Dr … assign" in GM. Each open visit is drawn here with its department, doctor, token
 * and the LEDGER's money verdict (the quote's `feeStatus` / `alreadyBilled`, never the draft), and a
 * referral says so in words — where it came from and, where the server priced it, free until when.
 *
 * The board below stays: owner ruling 2026-09-13, a second problem IS a second visit with its own
 * token and receipt. What changed is that it is no longer the only thing on offer.
 */
function OpenVisits(): React.ReactElement | null {
  const d = useDesk();
  if (d.openVisits.length === 0) return null;
  const takesMoney = d.seat === "counter" || d.seat === "billing";
  return (
    <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 8 }} data-testid="open-visits">
      {d.openVisits.map(({ visit: v, quote: q }) => {
        const code = q?.visit?.departmentCode ?? d.departments.find((x) => x.id === v.departmentId)?.code ?? null;
        const token = q?.visit?.tokenNo ?? null;
        const feeStatus = q?.visit?.feeStatus ?? null;
        const billed = q !== null && (q.alreadyBilled != null || feeStatus === "settled" || feeStatus === "credit");
        const free = q !== null && !billed && q.free;
        const money = q === null ? null : billed ? (feeStatus === "credit" ? "CREDIT" : "PAID") : free ? "₹0" : "UNPAID";
        const referralFree = q?.freeReason?.kind === "referral_window" ? q.freeReason.windowEndsOn : null;
        return (
          <div
            key={v.encounterId}
            data-testid="open-visit"
            className="box"
            style={{
              padding: "12px 14px",
              borderColor: v.referral !== null ? "var(--green-line)" : money === "UNPAID" ? "var(--gold-line)" : "var(--line)",
              background: v.referral !== null ? "var(--green-soft)" : money === "UNPAID" ? "var(--gold-soft)" : "var(--card)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
              {v.referral !== null ? (
                <span data-testid="open-visit-referral" className="pill on" style={{ fontWeight: 700, letterSpacing: ".06em" }}>REFERRAL</span>
              ) : (
                <span className="tag">open visit today</span>
              )}
              <span style={{ fontSize: 13.5, fontWeight: 700 }}>{v.departmentName ?? "—"}</span>
              <span style={{ fontSize: 12.5 }}>· {v.doctorName ?? "no doctor named"}</span>
              <span className="mo" data-testid="open-visit-token" style={{ fontSize: 14, fontWeight: 700, marginLeft: "auto" }}>
                {token === null ? (q === null && takesMoney ? "…" : "no token yet") : tokenLabel(code, token)}
              </span>
              {money === null ? null : (
                <span data-testid="open-visit-money" className={money === "UNPAID" ? "stamp un" : "stamp pd"}>{money}</span>
              )}
            </div>
            {v.referral === null ? null : (
              <div style={{ fontSize: 12, marginTop: 6, lineHeight: "17px" }}>
                Referred from <b>{v.referral.fromDepartmentName ?? "another department"}</b>
                {v.referral.fromDoctorName === null ? "" : <> by {v.referral.fromDoctorName}</>}
                {referralFree === null ? "." : <> — <b>free until {referralFree}</b>.</>}
              </div>
            )}
            <div className="mo" style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 5 }}>
              visit {v.visitNo} · {v.status.replace(/_/g, " ")}
            </div>
            {takesMoney ? (
              <button
                className={money === "UNPAID" ? "pri" : "sec grn"}
                data-testid="open-visit-bill"
                style={{ marginTop: 9, height: 34 }}
                disabled={q === null}
                onClick={() => d.adoptVisit(v.encounterId)}
              >
                {q === null ? "reading the bill…" : billed ? "open this visit — already billed" : free ? "confirm ₹0 for this visit" : "bill this visit"}
              </button>
            ) : (
              <div style={{ fontSize: 11, color: "var(--dim)", marginTop: 7 }}>
                The billing chair takes this visit's money — it is already open, so do not seat them again for it.
              </div>
            )}
          </div>
        );
      })}
      <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: "16px" }}>
        Seating them again below opens a SECOND visit with its own token and fee — only for a second problem.
      </div>
    </div>
  );
}

function DeptCard({ q, first, second }: { q: DeptQueue; first: boolean; second: boolean }): React.ReactElement {
  const d = useDesk();
  const open = q.doctors.filter(bookableToday);
  return (
    <div className="box" style={first ? { borderColor: "var(--green)" } : {}}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 13px" }}>
        <span style={{ fontSize: 13.5, fontWeight: 700 }}>{q.departmentName}</span>
        {first ? <span className="pill on" style={{ height: 19 }}>agent's pick</span> : null}
        {second ? <span className="pill" style={{ height: 19 }}>also fits</span> : null}
        <div style={{ flexGrow: 1 }} />
        <span className="mo" style={{ fontSize: 10.5, color: "var(--dim)" }}>
          {open.length === 0
            ? "nobody on the board today"
            : `${q.waiting} for a doctor${q.atVitals > 0 ? ` · ${q.atVitals} at vitals` : ""} · pool ~${q.poolWaitMinutes} min`}
        </span>
        <button
          className="sec"
          style={{ height: 29 }}
          disabled={open.length === 0 || d.s.busy === "assign"}
          onClick={() => void d.assign(q.departmentId, null)}
        >
          first free doctor
        </button>
      </div>
      {/*
        20-U U7 — WHICH UNIT'S DAY IT IS, from the roster's published calendar. Read-only: the doctors'
        rows below are still the doctor-day board. Nothing at all for a department that runs no units.
      */}
      {(d.opdUnits.get(q.departmentId) ?? []).map((u) => (
        <div
          key={u.teamId} data-testid={`opd-unit-${q.departmentId}`}
          style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: "16px", padding: "0 13px 9px", marginTop: -3 }}
        >
          <b style={{ color: "var(--ink)", fontWeight: 600 }}>{u.short}</b> holds today's OPD
          {u.doctors.length === 0 ? null : <> · <span>{u.doctors.map((x) => x.name).join(", ")}</span></>}
        </div>
      ))}
      {q.doctors.map((doc) => {
        const away = !bookableToday(doc);
        return (
          <div key={doc.doctor.id} className="drow d1-docrow">
            <span style={{ fontSize: 12.5, fontWeight: 500, width: 160, lineHeight: "15px" }}>
              {doc.doctor.displayName}
              {/* 2026-10-04 (owner) — the unit (or "Guest Faculty") beside the name, one quiet line under it. */}
              {(() => { const tag = d.doctorLabel(doc.doctor); return tag === null ? null : <span data-testid={`doctor-tag-${doc.doctor.id}`} style={{ display: "block", fontSize: 11, fontWeight: 400, color: "var(--dim)" }}>{tag}</span>; })()}
            </span>
            <span className="mo" style={{ fontSize: 10.5, color: "var(--faint)", width: 56 }}>{doc.roomCode ?? "—"}</span>
            {away ? (
              /*
                FD-7 T8 — WHY a doctor is not on the board, because "not scheduled" and "away today"
                are different sentences to say to a patient who asked for him by name.
              */
              <span className="pill gd" style={{ height: 20 }}>{doc.onLeaveToday ? "on leave today" : "not scheduled today"}</span>
            ) : (
              <>
                <QueueBar doc={doc} />
                <span className="mo" style={{ fontSize: 11.5, fontWeight: 600, width: 132 }}>
                  ~{waitMinutes(doc)} min · {etaClock(waitMinutes(doc))}
                </span>
                {/*
                  Its own figure, never folded into the wait above: these people are at the VITALS
                  BAY and will reach the doctor before a walk-in seated now. See `model.ts`
                  (`vitalsAhead`) for why the two are not added together.
                */}
                {vitalsAhead(doc) > 0 ? (
                  <span className="pill" style={{ height: 19 }} title="waiting for the vitals bay, not for the doctor">
                    +{vitalsAhead(doc)} at vitals
                  </span>
                ) : null}
                {doc.nowServing === null ? null : (
                  <span className="mo" style={{ fontSize: 10.5, color: "var(--faint)" }}>now #{doc.nowServing}</span>
                )}
              </>
            )}
            <div style={{ flexGrow: 1 }} />
            <button
              className="sec grn"
              style={{ height: 29 }}
              disabled={away || d.s.busy === "assign"}
              onClick={() => void d.assign(q.departmentId, doc.doctor.id)}
            >
              assign
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** The future lane. A held slot sits BESIDE today's session and never replaces it. */
/**
 * A slot's clock face in IST. One helper for the chips, the confirm button and the day's book, so
 * the time a clerk clicks, the time the button promises and the time the book lists cannot differ.
 */
function slotClock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

/**
 * ═══ MORNING, NOON OR EVENING FIRST — THEN THE SLOTS (owner, 2026-10-01) ═══
 *
 * *"Instead of showing all the slots, we should first ask user if they want to book slot of the
 * morning or noon or evening, having beautiful icon showing sunset, sunrise and sun on top. Once
 * user taps any one of the three, the slots should be visible accordingly."* A full day is forty
 * times on one board, and the patient's answer to "when?" is never a time — it is "morning".
 *
 * The parts are cut on the IST clock the slot buttons print: morning before 12:00, noon from 12:00,
 * evening from 17:00. Each card says how many of its slots are free, so a full morning is seen
 * before it is opened, and a part with no session cannot be tapped.
 */
const DAY_PARTS: readonly { part: DayPart; label: string; hours: string }[] = [
  { part: "morning", label: "Morning", hours: "before 12:00" },
  { part: "noon", label: "Noon", hours: "12:00 – 17:00" },
  { part: "evening", label: "Evening", hours: "after 17:00" },
];
/** Sunrise, the sun overhead, sunset: one sun, a horizon and which way it is going. */
function DayPartIcon({ part }: { part: DayPart }): React.ReactElement {
  const sun = part === "evening" ? "#e0662d" : part === "morning" ? "#f0a321" : "#f2b705";
  const rays = [0, 45, 90, 135, 180, 225, 270, 315];
  if (part === "noon") {
    return (
      <svg width="46" height="46" viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="9" fill={sun} />
        {rays.map((deg) => (
          <line key={deg} x1="24" y1="6" x2="24" y2="11" stroke={sun} strokeWidth="2.6" strokeLinecap="round" transform={`rotate(${String(deg)} 24 24)`} />
        ))}
      </svg>
    );
  }
  return (
    <svg width="46" height="46" viewBox="0 0 48 48" aria-hidden="true">
      {/* the half sun on the horizon, its upper rays, and the arrow that says rising or setting */}
      <path d="M13 32a11 11 0 0 1 22 0Z" fill={sun} />
      {[-60, -30, 30, 60].map((deg) => (
        <line key={deg} x1="24" y1="14" x2="24" y2="18" stroke={sun} strokeWidth="2.4" strokeLinecap="round" transform={`rotate(${String(deg)} 24 32)`} />
      ))}
      <line x1="6" y1="32" x2="42" y2="32" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <line x1="13" y1="38" x2="35" y2="38" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" opacity=".45" />
      <path d={part === "morning" ? "M24 15V5M20 9l4-4 4 4" : "M24 5v10M20 11l4 4 4-4"} fill="none" stroke={sun} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function FutureTab(): React.ReactElement {
  const d = useDesk();
  const { s } = d;
  const { t } = useTranslation();
  /**
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   * FD-22 — A FUTURE BOOKING MUST SEE EVERY DOCTOR, NOT ONLY TODAY'S BOARD
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   *
   * Owner, 2026-09-04: *"when trying to book for future appointment, I can see doctor and date
   * selection but no Department drop down selection. Is it because we don't have doctors in other
   * department in the database?"*
   *
   * Partly yes — the dev database has three active doctors and ALL THREE ARE IN CARDIOLOGY, so a
   * department picker would have had one usable option. But asking the question exposed a real bug
   * underneath: this list was `d.summaries`, which is `GET /opd/queues/summary` FOR TODAY. A doctor
   * who is not sitting today therefore could not be booked for next week — the one thing a future
   * booking is for. The list now comes from the doctor MASTER, and the department picker filters it.
   *
   * `summaries` is still consulted for today's wait figures elsewhere; it is simply not the right
   * source for "who can be booked on a date that is not today".
   */
  const doctors = useQuery({ queryKey: ["d1", "all-doctors"], queryFn: listDoctors, staleTime: 5 * 60 * 1000 });
  const [departmentId, setDepartmentId] = useState("");
  const allActive = (doctors.data?.items ?? []).filter((x) => x.active);
  // #914 — a doctor covering this department as their second one is bookable here too.
  const bookable = (departmentId === "" ? allActive : allActive.filter((x) => x.departmentId === departmentId || x.secondary?.departmentId === departmentId))
    .map((doctor) => ({ doctor }));
  const [doctorId, setDoctorId] = useState("");
  const [date, setDate] = useState(() => {
    const t = new Date(Date.now() + 86_400_000);
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(t);
  });

  /*
    The picker never points at a doctor the current department filter has hidden: an id left over
    from another department would silently book into it. Falling back to the first of the filtered
    list keeps the two controls telling one story, and every query below keys off the RESOLVED
    doctor rather than the raw picker state.
  */
  const chosen = bookable.find((x) => x.doctor.id === doctorId) ?? bookable[0] ?? null;
  const activeDoctorId = chosen?.doctor.id ?? "";
  const slots = useQuery({
    queryKey: ["d1", "slots", activeDoctorId, date, departmentId],
    queryFn: () => getSlots(activeDoctorId, date, departmentId),
    enabled: activeDoctorId !== "",
  });
  /** FD-16 — the day's book for the doctor and date in the pickers, from a route nothing called. */
  const dayBook = useQuery({
    queryKey: ["d1", "day-book", activeDoctorId, date],
    queryFn: () => listDayAppointments(activeDoctorId, date),
    enabled: activeDoctorId !== "",
    staleTime: 30_000,
    retry: false,
  });
  /** The slot the clerk has SELECTED and not yet committed — the artboard's "yours". */
  const [picked, setPicked] = useState<string | null>(null);
  /* Owner 2026-10-09 — a NEW booking asks how the patient is seen; the control is the appointments screen's own. */
  const [how, setHow] = useState<TeleHowValue>(teleHowFor(null));
  const personPhone = s.person?.phone ?? null;
  useEffect(() => { setHow(teleHowFor(personPhone)); }, [picked, personPhone]);
  /** Morning, noon or evening — asked before any slot is drawn. Null until the clerk taps one. */
  const [part, setPart] = useState<DayPart | null>(null);

  /**
   * ═══ FD-17 — WHAT THIS PATIENT ALREADY HAS BOOKED ═══
   *
   * Owner, 2026-09-04: *"in future appointment, there's no warning for same patient booking another
   * slot in the same day."*
   *
   * `listPatientAppointments` has existed since the seat was built and its own comment calls it
   * "the seat's third door, and its duplicate-booking guard". Nothing called it. A clerk could book
   * the same person twice into the same morning and the desk said nothing — and the day's book,
   * which now renders them, would show one patient occupying two slots another patient wanted.
   */
  const theirs = useQuery({
    queryKey: ["d1", "their-appointments", s.person?.id ?? null],
    queryFn: () => listPatientAppointments(s.person!.id),
    enabled: s.person !== null,
    staleTime: 30_000,
    retry: false,
  });
  const sameDay = (theirs.data?.items ?? []).filter((a) => a.serviceDate === date);

  /**
   * ═══ FD-19 — THE BOOKING BEING MOVED ═══
   *
   * Owner, 2026-09-04: *"if patient decides to reschedule the future appointment then the operating
   * system must allow the user to edit the future booking … 1st is to search the patient and look at
   * the history & scheduled appointment … Second way is to search the doctor and change the patient
   * schedule from there."*
   *
   * `POST /opd/appointments/:id/reschedule` has existed since D7 and its only caller was the
   * standalone `/opd/appointments` screen — the desk, where the patient actually says "can we make
   * it Thursday", could not do it. Both of the owner's routes are the SAME act with a different way
   * in, so they share one mechanism: mark a booking as the one being moved, then pick a slot. The
   * grid and its confirmation are the ones already on screen; only the verb changes.
   */
  /* `doctorId` is the booking's own doctor: a move to a doctor of ANOTHER department is the owner's
     "wrong department" case (2026-10-05) and asks why before it is made. */
  const [moving, setMoving] = useState<{ id: string; who: string; was: string; doctorId: string } | null>(null);
  const [moveReason, setMoveReason] = useState("");

  /**
   * ═══ FD-22 — A REFUSAL BELONGS WHERE THE ACTION WAS, NOT AT THE TOP OF THE SCREEN ═══
   *
   * Owner, 2026-09-04: *"When I tried to check in from the appointment screen, the error message
   * 'The server refused: appointment is for 2026-09-05, not 2026-09-04' appeared on top instead of
   * inline. Claude, the error message should always be inline for any screen."*
   *
   * These actions were routing their refusals into `s.error`, the desk's page-level banner. That
   * banner is right for something that happened to the WHOLE SCREEN, and wrong for a row: the clerk
   * pressed a button beside one patient's name and the answer appeared somewhere else entirely,
   * with nothing tying it back to which of the day's bookings it was about.
   *
   * The refusal in the owner's report is also a GOOD one — a booking for the 5th cannot be checked
   * in on the 4th — which makes the placement the only thing wrong with it. Held per appointment id
   * so two rows cannot show each other's answer.
   */
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);

  /** A booked patient arriving. The booking BECOMES the visit rather than a second encounter. */
  const [arriving, setArriving] = useState<string | null>(null);
  /**
   * The move itself. `doctorId` travels whenever the chosen slot belongs to a doctor other than the
   * booking's own — which is exactly the owner's second route, "search the doctor and change the
   * patient schedule from there", reaching the same endpoint as the first.
   */
  const move = async (appointmentId: string, slotStart: string, reason?: string): Promise<void> => {
    d.patch({ busy: "future", error: null });
    try {
      await rescheduleAppointment(appointmentId, slotStart, chosen?.doctor.id, reason, departmentId);
      await Promise.all([dayBook.refetch(), theirs.refetch()]);
      d.patch({ busy: null });
      d.note(`appointment moved to ${slotClock(slotStart)}`, "ok");
      setMoving(null);
      setMoveReason("");
      setPicked(null);
    } catch (e) {
      d.patch({ busy: null });
      setRowError({ id: appointmentId, message: opdErrorMessage(e) });
    }
  };

  const arrive = async (appointmentId: string): Promise<void> => {
    setArriving(appointmentId);
    setRowError(null);
    try {
      await checkInAppointment(appointmentId);
      await Promise.all([dayBook.refetch(), theirs.refetch()]);
      d.note("appointment checked in — the booking is now a visit", "ok");
    } catch (e) {
      setRowError({ id: appointmentId, message: opdErrorMessage(e) });
    } finally {
      setArriving(null);
    }
  };

  /**
   * FD-22 — CANCEL, BEHIND A CONFIRMATION. Owner: *"there's no 'Cancel' button followed by confirm
   * dialog box."* A cancellation frees a slot somebody else can take and the patient is not in the
   * room to be asked again, so it is two deliberate acts and never one click — and the server wants
   * a reason, which is also what makes the confirmation worth having rather than a bare "are you
   * sure".
   */
  const [cancelling, setCancelling] = useState<{ id: string; who: string } | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const doCancel = async (): Promise<void> => {
    if (cancelling === null) return;
    const reason = cancelReason.trim();
    if (reason === "") { setRowError({ id: cancelling.id, message: t("registrationCounter.book.cancelReasonRequired") }); return; }
    setRowError(null);
    try {
      await cancelAppointment(cancelling.id, reason);
      await Promise.all([dayBook.refetch(), theirs.refetch()]);
      d.note(`appointment cancelled — ${reason}`, "warn");
      setCancelling(null);
      setCancelReason("");
    } catch (e) {
      setRowError({ id: cancelling.id, message: opdErrorMessage(e) });
    }
  };

  // #914 — the picked department when there is one: a covering doctor books into it, not their own.
  const deptName = d.departments.find((x) => x.id === (departmentId === "" ? chosen?.doctor.departmentId : departmentId))?.name ?? "";
  /* Owner 2026-10-05 — the booking's department, and whether the picked doctor is in ANOTHER one. */
  const movingFromDept = moving === null ? null : d.summaries.find((x) => x.doctor.id === moving.doctorId)?.doctor.departmentId ?? null;
  const crossDept = moving !== null && chosen !== null && movingFromDept !== null
    && movingFromDept !== (departmentId === "" ? chosen.doctor.departmentId : departmentId);
  const movingFromName = d.departments.find((x) => x.id === movingFromDept)?.name ?? "";
  const all = slots.data?.slots ?? [];
  const free = all.filter((x) => !x.booked && !x.past);
  /* A cancelled or no-show booking is not somebody the desk should expect at that hour. */
  const booked = (dayBook.data?.items ?? [])
    .filter((a) => a.status === "booked" || a.status === "checked_in")
    .sort((a, b) => a.slotStart.localeCompare(b.slotStart));

  return (
    <div style={{ maxWidth: 900 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button className="pill" style={{ height: 27 }} onClick={() => d.patch({ tab: "now" })}>walk-in now</button>
        <button className="pill on" style={{ height: 27 }}>future appointment</button>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>asked mid-walk-in — hold the slot, then fall straight back to today</span>
      </div>

      {/*
        FD-26 — THE BOOKING CHAIR'S OWN RAIL, and the only thing FD-25's `/appointment` had that this
        stage did not. It is here rather than on `/counter` for the reason its own file gives, and it
        drives the controls already on this tab: a click sets the doctor and the day and marks the
        booking as the one being moved, so the grid below is the confirmation. See `rebooking-rail.tsx`.
      */}
      {d.seat !== "appointment" ? null : (
        <RebookingRail
          onMove={(row) => {
            setDepartmentId("");
            setDoctorId(row.doctorId);
            setDate(row.serviceDate);
            /*
              THE HELD SLOT DIES WITH THE DAY IT BELONGED TO. Every other road that moves this board
              clears it, and this row moves the doctor AND the day in one click — a pick carried
              across belongs to a board nobody is looking at any more.
            */
            setPicked(null);
            setMoving({ id: row.id, who: row.who, was: slotClock(row.slotStart), doctorId: row.doctorId });
            d.note(`moving ${row.who}'s booking — pick a new time`, "warn");
          }}
        />
      )}

      <div style={{ marginTop: 16, display: "flex", gap: 11, alignItems: "flex-end" }}>
        <div style={{ width: 200 }}>
          <div className="tag" style={{ marginBottom: 5 }}>department</div>
          <select
            className="in"
            data-testid="book-department"
            value={departmentId}
            onChange={(e) => { setDepartmentId(e.target.value); setDoctorId(""); }}
          >
            <option value="">all departments</option>
            {d.departments.map((dep) => (
              <option key={dep.id} value={dep.id}>{dep.code} · {dep.name}</option>
            ))}
          </select>
        </div>
        <div style={{ width: 240 }}>
          <div className="tag" style={{ marginBottom: 5 }}>doctor</div>
          <select
            className="in"
            data-testid="book-doctor"
            value={chosen?.doctor.id ?? ""}
            onChange={(e) => setDoctorId(e.target.value)}
          >
            {bookable.length === 0 ? <option value="">nobody in this department</option> : null}
            {bookable.map((x) => (
              <option key={x.doctor.id} value={x.doctor.id}>{x.doctor.displayName}{(() => { const tag = d.doctorLabel(x.doctor); return tag === null ? "" : ` · ${tag}`; })()}</option>
            ))}
          </select>
        </div>
        <div style={{ width: 170 }}>
          <div className="tag" style={{ marginBottom: 5 }}>date</div>
          <input className="in mo" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <span style={{ fontSize: 11.5, color: "var(--dim)", paddingBottom: 12 }}>
          {deptName === "" ? "" : `${deptName} · `}the server refuses a slot it has already passed
        </span>
      </div>

      {/*
        ═══════════════════════════════════════════════════════════════════════════════════════════
        FD-16 — THE WHOLE DIARY, NOT ONLY ITS GAPS, AND A BOOKING IS CONFIRMED RATHER THAN TRIPPED
        ═══════════════════════════════════════════════════════════════════════════════════════════

        Owner, 2026-09-04, against the artboard: *"the main panel shows slot booking coloring, free
        slot, not free slot. Color of the selected slot and a confirmation button."*

        This drew ONLY the free slots, so a full morning and a doctor with no session looked
        identical — an empty box — and the clerk could not tell "all taken, try the afternoon" from
        "this doctor is not in that day". A diary that hides what is taken cannot be read as a diary.

        AND CLICKING A CHIP BOOKED IMMEDIATELY. One mis-aimed click on a dense grid of times put a
        promise about a time into the record with no confirm step. Now a click SELECTS — the chip
        turns pine, the legend says what the colours mean, and one button commits it.
      */}
      {/*
        ═══ FD-19 — THE OWNER'S FIRST ROUTE: FIND THE PATIENT, SEE WHAT THEY HAVE, MOVE IT ═══

        *"1st is to search the patient and look at the history & scheduled appointment and select the
        the appointment the patient want to reschedule and do it."*

        The patient is already in hand — the left column has held them since the search — so their
        bookings belong here beside the diary, not behind another lookup. Every upcoming one, not
        only today's: a patient who rings to move next Tuesday's slot is the ordinary case.

        Selecting one arms the SAME move the day's book arms, and the grid above becomes the picker.
        One mechanism, two ways in, so the two cannot drift apart.
      */}
      {(theirs.data?.items ?? []).length === 0 ? null : (
        <div className="box" data-testid="their-bookings" style={{ marginTop: 14, overflow: "hidden" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 9, padding: "10px 14px", borderBottom: "1px solid var(--line2)" }}>
            <span style={{ fontSize: 12.5, fontWeight: 700 }}>
              {t("registrationCounter.book.theirs", { name: s.person?.name ?? "" })}
            </span>
            <span style={{ fontSize: 11, color: "var(--dim)" }}>{t("registrationCounter.book.theirsHint")}</span>
          </div>
          {(theirs.data?.items ?? []).map((a) => (
            <div key={a.id} className="drow" style={{ background: "var(--card)" }}>
              <span className="mo" style={{ fontSize: 11.5, fontWeight: 600, width: 74 }}>{dayMonthIst(a.serviceDate)}</span>
              <span className="mo" style={{ fontSize: 11.5, width: 52 }}>{slotClock(a.slotStart)}</span>
              <TeleMark mode={a.mode} size={13} />
              <TeleDeskPay appointment={a} compact />
              <span style={{ fontSize: 11.5, color: "var(--dim)", flexGrow: 1, minWidth: 0 }}>
                {d.summaries.find((x) => x.doctor.id === a.doctorId)?.doctor.displayName ?? ""}
              </span>
              <button
                className="sec"
                data-testid={`move-theirs-${a.id}`}
                onClick={() => {
                  setMoving({ id: a.id, who: s.person?.name ?? "this patient", was: slotClock(a.slotStart), doctorId: a.doctorId });
                  setPicked(null);
                }}
              >
                {t("registrationCounter.book.move")}
              </button>
            </div>
          ))}
        </div>
      )}

      {/*
        ═══ FD-22 — CANCELLING IS TWO DELIBERATE ACTS ═══

        A cancellation frees a slot somebody else immediately takes, and the patient is usually not
        in the room to be asked twice. So it confirms — and the confirmation asks for the REASON the
        server already requires, which makes it a useful pause rather than an "are you sure" nobody
        reads. The refusal, if the server has one, lands on the row below like every other.
      */}
      {cancelling === null ? null : (
        <div
          className="box"
          data-testid="cancel-confirm"
          style={{ marginTop: 14, padding: "12px 14px", borderColor: "var(--red-line)", background: "var(--red-soft)" }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--red)" }}>
            {t("registrationCounter.book.cancelTitle", { who: cancelling.who })}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--dim)", marginTop: 3, lineHeight: "16px" }}>
            {t("registrationCounter.book.cancelWhy")}
          </div>
          <input
            className="in"
            data-testid="cancel-reason"
            style={{ marginTop: 9 }}
            placeholder={t("registrationCounter.book.cancelReasonHint")}
            value={cancelReason}
            onChange={(e) => { setCancelReason(e.target.value); }}
          />
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button className="pri" data-testid="cancel-confirm-submit" onClick={() => void doCancel()}>
              {t("registrationCounter.book.cancelConfirm")}
            </button>
            <button
              className="sec"
              data-testid="cancel-abort"
              onClick={() => { setCancelling(null); setCancelReason(""); setRowError(null); }}
            >
              {t("registrationCounter.book.cancelAbort")}
            </button>
          </div>
        </div>
      )}

      {/* The banner that says what the grid is now FOR — otherwise "book" silently became "move". */}
      {moving === null ? null : (
        <div
          className="box"
          data-testid="moving-banner"
          style={{ marginTop: 14, padding: "11px 14px", borderColor: "var(--green-line)", background: "var(--green-soft)" }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--green)" }}>
            {t("registrationCounter.book.moving", { who: moving.who, was: moving.was })}
          </span>
          <span style={{ fontSize: 11.5, color: "var(--dim)", marginLeft: 7 }}>
            {t("registrationCounter.book.movingHint")}
          </span>
        </div>
      )}

      {/*
        A WARNING, NOT A GATE — the same discipline the duplicate-registration warning follows. A
        second slot on one day is usually a mistake and is occasionally deliberate (two departments,
        a procedure and a review), so the desk says what it knows and the clerk decides.
      */}
      {sameDay.length === 0 ? null : (
        <div
          className="box"
          data-testid="already-booked"
          style={{ marginTop: 14, padding: "11px 14px", borderColor: "var(--gold-line)", background: "var(--gold-soft)" }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--gold)" }}>
            {t("registrationCounter.book.alreadyBooked", { count: sameDay.length, name: s.person?.name ?? "" })}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--dim)", marginTop: 3, lineHeight: "16px" }}>
            {sameDay.map((a) => `${slotClock(a.slotStart)}${a.doctorId === doctorId ? "" : " (another doctor)"}`).join(" · ")}
            {" — "}{t("registrationCounter.book.alreadyBookedHint")}
          </div>
        </div>
      )}

      <div className="box" style={{ marginTop: 14, padding: "13px 15px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 13, marginBottom: 10 }}>
          <span className="tag">the day's slots</span>
          <div style={{ display: "flex", gap: 11, marginLeft: "auto" }}>
            {/*
              FD-26 — TAKEN IS DASHED, and that is an accessibility fix carried over from
              `components/slot-board.tsx` rather than a preference. Free and taken differed only in
              FILL, by one wash step: invisible on a dim counter monitor and invisible to a clerk
              with any red-green deficiency. Dashed is a difference in SHAPE, which survives both —
              and "a greyed slot that might be either is how a desk double-books" is this file's own
              sentence about why the three states must look like three states.
            */}
            {([["free", "var(--card)", "var(--line)", "solid"], ["taken", "var(--wash)", "var(--line)", "dashed"], ["yours", "var(--green)", "var(--green)", "solid"]] as const).map(
              ([label, bg, border, style]) => (
                <span key={label} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 10.5, color: "var(--dim)" }}>
                  <span style={{ width: 11, height: 11, borderRadius: 3, background: bg, border: `1px ${style} ${border}` }} />
                  {label}
                </span>
              ),
            )}
          </div>
        </div>

        {slots.isFetching ? <span style={{ color: "var(--faint)", fontSize: 12 }}>reading the diary…</span> : null}
        {!slots.isFetching && all.length === 0 ? (
          <span data-testid="no-session" style={{ color: "var(--dim)", fontSize: 12 }}>
            No session that day — this doctor is not sitting, so there is nothing to book. Try another day or another doctor.
          </span>
        ) : !slots.isFetching && free.length === 0 ? (
          <span data-testid="day-full" style={{ color: "var(--gold)", fontSize: 12 }}>
            Every slot that day is taken. The times below show who has them — try another day.
          </span>
        ) : null}

        <div data-testid="dayparts" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10, margin: "4px 0 12px" }}>
          {DAY_PARTS.map(({ part: p, label, hours }) => {
            const inPart = all.filter((x) => dayPartOf(x.start) === p);
            const freeInPart = inPart.filter((x) => !x.booked && !x.past).length;
            const on = part === p;
            const none = inPart.length === 0;
            return (
              <button
                key={p}
                type="button"
                data-testid={`daypart-${p}`}
                aria-pressed={on}
                disabled={none}
                onClick={() => { setPart(p); if (picked !== null && dayPartOf(picked) !== p) setPicked(null); }}
                style={{
                  display: "flex", flexDirection: "column", alignItems: "center", gap: 3, padding: "12px 8px 11px", borderRadius: 10,
                  border: `1.5px solid ${on ? "var(--green)" : "var(--line)"}`,
                  background: on ? "var(--green-soft)" : "var(--card)",
                  color: none ? "var(--faint)" : "var(--ink)", opacity: none ? 0.55 : 1,
                  cursor: none ? "not-allowed" : "pointer",
                }}
              >
                <DayPartIcon part={p} />
                <span style={{ fontSize: 14.5, fontWeight: 700 }}>{label}</span>
                <span className="mo" style={{ fontSize: 10.5, color: "var(--dim)" }}>{hours}</span>
                <span data-testid={`daypart-${p}-count`} style={{ fontSize: 11.5, fontWeight: 600, color: none ? "var(--faint)" : freeInPart === 0 ? "var(--gold)" : "var(--green)" }}>
                  {none ? "no session" : freeInPart === 0 ? "full" : `${String(freeInPart)} free`}
                </span>
              </button>
            );
          })}
        </div>

        {part === null && all.length > 0 ? (
          <span data-testid="daypart-ask" style={{ fontSize: 12, color: "var(--dim)" }}>Morning, noon or evening? Tap one to see its times.</span>
        ) : null}

        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {all.filter((slot) => part !== null && dayPartOf(slot.start) === part).map((slot: WireSlot) => {
            const unavailable = slot.booked || slot.past;
            const isPicked = picked === slot.start;
            return (
              <button
                key={slot.start}
                data-testid={`slot-${unavailable ? "taken" : isPicked ? "picked" : "free"}`}
                title={slot.past ? "already gone" : slot.booked ? "taken" : "free"}
                className="mo"
                style={{
                  height: 30, fontSize: 11.5, padding: "0 10px", borderRadius: 6,
                  /* Dashed for a slot nobody can take — see the legend's note above. */
                  border: `1px ${unavailable && !isPicked ? "dashed" : "solid"} ${isPicked ? "var(--green)" : "var(--line)"}`,
                  background: isPicked ? "var(--green)" : unavailable ? "var(--wash)" : "var(--card)",
                  color: isPicked ? "#fff" : unavailable ? "var(--faint)" : "var(--ink)",
                  fontWeight: isPicked ? 700 : 400,
                  textDecoration: slot.past ? "line-through" : undefined,
                  cursor: unavailable ? "not-allowed" : "pointer",
                }}
                disabled={unavailable || chosen === null}
                onClick={() => { setPicked(slot.start); }}
              >
                {slotClock(slot.start)}
              </button>
            );
          })}
        </div>

        {/* THE CONFIRMATION. A booking is a promise about a time; it is made deliberately or not at all. */}
        {picked === null || !crossDept ? null : (
          <div className="box" data-testid="move-appt-crossdept" style={{ marginTop: 13, padding: "10px 12px", background: "var(--wash)" }}>
            <div style={{ fontSize: 12, fontWeight: 700 }}>
              {t("registrationCounter.move.apptCross", { from: movingFromName, to: deptName })}
            </div>
            <input
              className="in"
              data-testid="move-appt-reason"
              style={{ marginTop: 7 }}
              placeholder={t("registrationCounter.move.reasonHint")}
              value={moveReason}
              onChange={(e) => { setMoveReason(e.target.value); }}
            />
            {moving !== null && rowError?.id === moving.id ? (
              <div role="alert" data-testid="move-appt-error" style={{ fontSize: 11, color: "var(--red)", marginTop: 6 }}>{rowError.message}</div>
            ) : null}
          </div>
        )}
        {picked === null || moving !== null ? null : (
          <div style={{ marginTop: 13, paddingTop: 12, borderTop: "1px solid var(--line2)", maxWidth: 360 }}>
            <TeleHow value={how} onChange={setHow} disabled={s.busy === "future"} />
          </div>
        )}
        {picked === null ? null : (
          <div style={{ display: "flex", alignItems: "center", gap: 11, marginTop: 13, paddingTop: 12, borderTop: "1px solid var(--line2)", flexWrap: "wrap" }}>
            <button
              className="pri"
              data-testid={moving === null ? "confirm-slot" : "confirm-move"}
              disabled={s.busy === "future" || chosen === null || (moving === null && !teleHowReady(how))}
              onClick={() => {
                const slot = all.find((x) => x.start === picked);
                if (slot === undefined || chosen === null) return;
                if (moving !== null) {
                  if (crossDept && moveReason.trim() === "") {
                    setRowError({ id: moving.id, message: t("registrationCounter.move.reasonRequired") });
                    return;
                  }
                  void move(moving.id, slot.start, crossDept ? moveReason.trim() : undefined);
                  return;
                }
                void d.holdFutureSlot(chosen.doctor.id, slot, deptName, chosen.doctor.displayName, {
                  ...teleHowBody(how), ...(departmentId === "" ? {} : { departmentId }),
                });
                setPicked(null);
              }}
            >
              {s.busy === "future"
                ? "holding…"
                : moving === null
                  ? `book ${slotClock(picked)} with ${chosen?.doctor.displayName ?? ""}`
                  : `move ${moving.who} to ${slotClock(picked)}`}
              <span className="kb dk">⏎</span>
            </button>
            <button
              className="sec"
              data-testid="clear-slot"
              onClick={() => { setPicked(null); setMoving(null); setMoveReason(""); }}
            >
              {moving === null ? "pick another" : "leave it where it is"}
            </button>
          </div>
        )}
      </div>

      {/*
        ═══ THE DAY'S BOOK — who else is expected, which is the question the patient asks next ═══

        Owner: *"I want panel to shows list of patient that have booked slot on that future date."*
        `GET /opd/appointments?doctorId&serviceDate` already answered this and nothing called it. The
        rows carry the SERVER'S patient summaries, so a confidential patient arrives `restricted`
        with an alias and this screen renders what it was handed rather than deciding for itself.
      */}
      <div className="box" style={{ marginTop: 14, overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 9, padding: "11px 14px", borderBottom: "1px solid var(--line2)" }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>The day&apos;s book</span>
          <span style={{ fontSize: 11, color: "var(--dim)" }}>
            {dayMonthIst(date)}{chosen === null ? "" : ` · ${chosen.doctor.displayName}`}
          </span>
          <span className="mo" data-testid="book-count" style={{ marginLeft: "auto", fontSize: 11, color: "var(--dim)" }}>
            {booked.length} booked
          </span>
        </div>
        {booked.length === 0 ? (
          <div data-testid="book-empty" style={{ padding: "14px", fontSize: 11.5, color: "var(--faint)" }}>
            Nobody booked with {chosen?.doctor.displayName ?? "this doctor"} that day yet.
          </div>
        ) : (
          booked.map((a) => (
            /* The row and ITS refusal are one unit, so the error can never attach to another row. */
            <div key={a.id}>
            <div data-testid="book-row" className="drow" style={{ background: "var(--card)" }}>
              <span className="mo" style={{ fontSize: 11.5, fontWeight: 600, width: 56 }}>{slotClock(a.slotStart)}</span>
              <TeleMark mode={a.mode} size={13} />
              <TeleDeskPay appointment={a} compact />
              <span style={{ fontSize: 12, flexGrow: 1, minWidth: 0 }}>
                {a.patient?.restricted === true
                  ? <span style={{ color: "var(--dim)" }}>{a.patient.alias ?? "restricted record"}</span>
                  : a.patient?.name ?? "—"}
              </span>
              <span className="mo" style={{ fontSize: 10.5, color: "var(--faint)", width: 96 }}>{a.patient?.uhid ?? ""}</span>
              <span className="tag" style={{ width: 78, color: a.status === "checked_in" ? "var(--green)" : "var(--dim)" }}>
                {a.status.replace(/_/g, " ")}
              </span>
              {/*
                THE ARTBOARD'S ACTION COLUMN. `checkInAppointment` is another client nothing called:
                a booked patient could arrive at the counter and there was no way to turn their
                booking into a visit — the clerk had to open a walk-in instead, which is a different
                encounter and loses the booking. Only offered on a booking still waiting to arrive.
              */}
              {a.status === "booked" ? (
                <>
                  <button
                    className="sec"
                    data-testid={`move-${a.id}`}
                    onClick={() => {
                      setMoving({
                        id: a.id,
                        who: a.patient?.restricted === true ? (a.patient.alias ?? "this patient") : (a.patient?.name ?? "this patient"),
                        was: slotClock(a.slotStart),
                        doctorId: a.doctorId,
                      });
                      setPicked(null);
                    }}
                  >
                    {t("registrationCounter.book.move")}
                  </button>
                  <button
                    className="sec"
                    data-testid={`cancel-${a.id}`}
                    onClick={() => {
                      setCancelling({
                        id: a.id,
                        who: a.patient?.restricted === true ? (a.patient.alias ?? "this patient") : (a.patient?.name ?? "this patient"),
                      });
                      setCancelReason("");
                      setRowError(null);
                    }}
                  >
                    {t("registrationCounter.book.cancel")}
                  </button>
                  {/* A tele-call is not checked in at a desk: the row says its slot and its pay state, and the visit opens itself. */}
                  {a.mode === "tele" ? null : (
                    <button
                      className="sec grn"
                      data-testid={`check-in-${a.id}`}
                      disabled={arriving !== null}
                      onClick={() => void arrive(a.id)}
                    >
                      {arriving === a.id ? "…" : t("registrationCounter.book.checkIn")}
                    </button>
                  )}
                </>
              ) : <span style={{ width: 74 }} />}
            </div>
            {/* INLINE, under the row it belongs to — see the block comment on `rowError`. */}
            {rowError?.id === a.id ? (
              <div
                role="alert"
                data-testid={`row-error-${a.id}`}
                style={{
                  padding: "7px 14px 9px", fontSize: 11.5, color: "var(--red)",
                  background: "var(--red-soft)", borderTop: "1px solid var(--red-line)", lineHeight: "16px",
                }}
              >
                {rowError.message}
              </div>
            ) : null}
            </div>
          ))
        )}
      </div>

      {s.future === null ? null : (
        <AgentLine>
          Held: <b>{s.future.doctorName}</b> on{" "}
          {new Date(s.future.slotStart).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}.
          Today's visit is untouched — go back to <b>walk-in now</b> and finish it.
        </AgentLine>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════════════════════════
   4 · BILL — "Nothing to compute — it's computed"
   ══════════════════════════════════════════════════════════════════════════════════════════════ */

function StageBill(): React.ReactElement {
  const d = useDesk();
  const { s } = d;
  const { t } = useTranslation();
  const [coupon, setCoupon] = useState("");
  const [slip, setSlip] = useState(s.attributionCode);
  const [moveOpen, setMoveOpen] = useState(false);

  if (s.visit === null) {
    return (
      <div style={{ maxWidth: 700 }}>
        <div style={{ fontSize: 19, fontWeight: 700 }}>Nothing to bill yet</div>
        <div style={{ fontSize: 12.5, color: "var(--dim)", marginTop: 4 }}>
          The consultation fee is charged against the visit, so the department comes first.
        </div>
        <button className="pri" style={{ marginTop: 16 }} onClick={() => d.goto("appointment")}>back to the appointment</button>
      </div>
    );
  }

  const { bill } = d;
  /*
    ═══ NO DRAWER, NO TENDER — AND THAT IS ALL THREE OF THEM, NOT JUST CASH ═══

    MEASURED against the server rather than assumed: `invoices.ts:1057` calls
    `requireOpenSession(tx, actor)` for ANY `receipt` block, whatever the tender mode — the drawer
    is the acting cashier's money record, and a UPI collection is recorded against it exactly as a
    cash one is. The first version of this screen disabled only CASH, which would have offered UPI
    and CARD to a clerk with no session and answered a refusal after the patient had already tapped
    their phone. So the whole row is dark, the header pill says why, and the way to fix it is on
    screen instead of in an error message.
  */
  const noDrawer = d.cashSession !== null && !d.cashSession.open;

  return (
    /*
      ═══════════════════════════════════════════════════════════════════════════════════════════
      FD-14 — THE BILLING SCREEN GETS THE ARTBOARD'S TWO RAILS
      ═══════════════════════════════════════════════════════════════════════════════════════════

      Owner, 2026-09-04, pointing at the "Three Seats, One Desk" artboard's `/billing`: *"check the
      left sidebar and right sidebar."* The artboard's billing body is three columns — a 290px rail
      of WHO IS PAYING and WHAT THEY OWE, the bill and the tender in the middle, and a 296px rail of
      SCHEMES.

      Desk One already HAS the left rail: the dossier is that column, on every stage rather than
      only this one, and FD-14 gave it the outstanding-dues panel the artboard puts there. So what
      was missing was the right one, and it is built here inside the bill stage rather than as a
      fourth column on the shell — the schemes rail is about the money being taken RIGHT NOW, and a
      rail that stood empty through find, register and appointment would be furniture.

      Owner ruling, same message: this stays inside Desk One rather than resurrecting a standalone
      `/billing` route. FD-9 deleted the separate front-desk routes deliberately.
    */
    <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
      <div style={{ flexGrow: 1, minWidth: 0, maxWidth: 720 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 11 }}>
        <span style={{ fontSize: 19, fontWeight: 700, letterSpacing: "-.01em" }}>Nothing to compute — it's computed</span>
        <span style={{ fontSize: 12, color: "var(--dim)" }}>the left column has been pricing this since the assignment</span>
      </div>

      {d.quote?.freeReason === null || d.quote === null ? null : (
        <div className="box" style={{
          marginTop: 14, padding: "12px 14px", borderColor: "var(--green-line)",
          background: "var(--green-soft)", display: "flex", gap: 11, alignItems: "center",
        }}>
          <span className="stamp pd">₹0</span>
          <span style={{ fontSize: 12, lineHeight: "17px" }}>
            {d.quote.freeReason.kind === "referral_window" ? (
              <><b>Referral visit.</b> {d.quote.freeReason.doctorName ?? "A doctor here"} referred them on {d.quote.freeReason.seenOn};
              free here until {d.quote.freeReason.windowEndsOn}.</>
            ) : d.quote.freeReason.kind === "camp_pass" ? (
              <><b>Camp pass.</b> Seen at the medical camp on {d.quote.freeReason.seenOn}
              {d.quote.freeReason.doctorName === null ? "" : ` by ${d.quote.freeReason.doctorName}`}; one free consult until {d.quote.freeReason.windowEndsOn}.</>
            ) : (
              <><b>Review visit.</b> {d.quote.freeReason.doctorName ?? "The doctor"} saw them on {d.quote.freeReason.seenOn};
              the window runs to {d.quote.freeReason.windowEndsOn}.</>
            )} Nothing to collect — the server decided that, not this screen.
          </span>
        </div>
      )}

      {d.quote?.intendedPayer !== undefined && d.quote.intendedPayer !== "self" ? (
        <div className="box" style={{ marginTop: 14, padding: "12px 14px", borderColor: "var(--gold-line)", background: "var(--gold-soft)", fontSize: 12 }}>
          <b>Payer is “{d.quote.intendedPayer}”, not self.</b> Benefits stop at the self-pay share, which is why no card or
          coupon chip discounts this bill.
        </div>
      ) : null}

      <div className="box" style={{ marginTop: 14, overflow: "hidden" }}>
        {bill.lines.map((line, i) => (
          <div
            key={`${line.label}-${String(i)}`}
            style={{
              display: "flex", justifyContent: "space-between", padding: "11px 16px",
              borderTop: i > 0 ? "1px solid var(--line2)" : undefined, fontSize: 12.5,
            }}
          >
            <span style={{ color: line.credit ? "var(--green)" : "var(--ink)" }}>{line.label}</span>
            <span className="mo" style={{ fontWeight: 600, color: line.credit ? "var(--green)" : "var(--ink)" }}>
              {line.paise < 0 ? "−" : ""}{rs(Math.abs(line.paise))}
            </span>
          </div>
        ))}
        <div style={{
          display: "flex", justifyContent: "space-between", alignItems: "center",
          padding: "13px 16px", borderTop: "2px solid var(--ink)", background: "var(--wash)",
        }}>
          <span style={{ fontSize: 13.5, fontWeight: 700 }}>{d.moneyTaken ? "collected" : "to collect"}</span>
          <span className="mo" style={{ fontSize: 21, fontWeight: 700 }}>{rs(bill.totalPaise)}</span>
        </div>
      </div>

      {d.quoteError === null ? null : (
        <div className="box" style={{ marginTop: 12, padding: "11px 14px", borderColor: "var(--red-line)", color: "var(--red)", fontSize: 12 }}>
          The fee could not be quoted: {d.quoteError}
        </div>
      )}

      {/* ── the settle row ── */}
      {d.moneyTaken ? (
        <div className="box" style={{ marginTop: 14, padding: "13px 16px", borderColor: "var(--green-line)", background: "var(--green-soft)", display: "flex", alignItems: "center", gap: 11 }}>
          <span className="stamp pd">SETTLED</span>
          <span style={{ fontSize: 12.5 }}>
            {s.issued === null
              ? (d.quote?.alreadyBilled != null
                ? <>Already billed on <b className="mo">{d.quote.alreadyBilled.invoiceNo}</b> — nothing more to collect for this visit's fee.</>
                : "Nothing was owed on this visit.")
              : <>Invoice <b className="mo">{s.issued.invoiceNo}</b>{s.issued.receiptNo === null ? null : <> · receipt <b className="mo">{s.issued.receiptNo}</b></>}</>}
          </span>
          <button className="pri" style={{ marginLeft: "auto", height: 34 }} onClick={() => d.goto("done")}>hand over →</button>
        </div>
      ) : bill.free ? (
        <button className="pri" style={{ marginTop: 14, height: 48, fontSize: 14 }} onClick={() => void d.settle("free")}>
          confirm ₹0 · release the token <span className="kb dk">⏎</span>
        </button>
      ) : noDrawer ? (
        <div className="box" style={{
          marginTop: 14, padding: "14px 16px", borderColor: "var(--gold-line)", background: "var(--gold-soft)",
        }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--gold)" }}>No cash drawer is open on your account</div>
          <div style={{ fontSize: 12, color: "var(--ink)", marginTop: 4, lineHeight: "17px" }}>
            Every collection — cash, UPI and card alike — is recorded against the acting cashier's drawer, so the server
            refuses all three until one is open. Count your float and open the session, then come back: the patient stays
            in hand and this bill is still here.
          </div>
          <button className="pri" style={{ marginTop: 12, height: 36 }} onClick={d.openDrawer}>
            open my drawer — count the float
          </button>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            {([["cash", "CASH", "1"], ["upi", "UPI", "2"], ["card", "CARD", "3"]] as const).map(([mode, label, key]) => {
              const armed = s.armedTender === mode;
              return (
                <button
                  key={mode}
                  className={armed ? "sec grn" : "sec"}
                  style={{
                    flexGrow: 1, height: 50, justifyContent: "center", fontSize: 13.5, fontWeight: 700,
                    letterSpacing: ".04em",
                    ...(armed ? { background: "var(--green-soft)" } : {}),
                  }}
                  disabled={s.busy === "settle" || d.quote?.draft === null}
                  onClick={() => {
                    // Cash settles on the press. The other two ARM: the server refuses a non-cash
                    // tender with no settlement reference, so asking for it is part of the act.
                    if (mode === "cash") { void d.settle("cash"); return; }
                    d.patch({ armedTender: mode, tenderRef: "" });
                    setTimeout(() => document.getElementById("d1-tender-ref")?.focus(), 0);
                  }}
                >
                  {label} <span className="kb">{key}</span>
                </button>
              );
            })}
          </div>

          {s.armedTender === null ? (
            <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 7 }}>
              {s.busy === "settle"
                ? "issuing the invoice and recording the receipt in one transaction…"
                : "CASH settles on one key; UPI and CARD ask for the settlement reference first"}
            </div>
          ) : (
            /*
              ═══ THE REFERENCE IS NOT PAPERWORK — IT IS HOW THE MONEY IS FOUND AGAIN ═══

              `recon.ts:159` matches a bank statement row to a receipt by this exact string. A
              cashier who types a placeholder here has settled the bill and lost the reconciliation,
              so the field says what it is for rather than just demanding a value. Enter settles;
              Escape puts the three keys back.
            */
            <div className="box" style={{ marginTop: 10, padding: "12px 14px", borderColor: "var(--green-line)", background: "var(--green-soft)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span className="tag" style={{ color: "var(--green)" }}>{s.armedTender} reference</span>
                <input
                  id="d1-tender-ref"
                  className="in mo"
                  style={{ height: 38, flexGrow: 1, maxWidth: 300 }}
                  placeholder={s.armedTender === "upi" ? "UTR / transaction id" : "approval code / last 4"}
                  value={s.tenderRef}
                  onChange={(e) => d.patch({ tenderRef: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && s.tenderRef.trim() !== "") {
                      e.preventDefault();
                      void d.settle(s.armedTender!, s.tenderRef);
                    }
                    if (e.key === "Escape") { e.preventDefault(); d.patch({ armedTender: null, tenderRef: "" }); }
                  }}
                />
                <button
                  className="pri"
                  style={{ height: 38 }}
                  disabled={s.tenderRef.trim() === "" || s.busy === "settle"}
                  onClick={() => void d.settle(s.armedTender!, s.tenderRef)}
                >
                  {s.busy === "settle" ? "taking…" : `take ${rs(bill.totalPaise)} by ${s.armedTender.toUpperCase()}`}
                  <span className="kb dk">⏎</span>
                </button>
                <button className="sec" style={{ height: 38 }} onClick={() => d.patch({ armedTender: null, tenderRef: "" })}>
                  cancel
                </button>
              </div>
              <div style={{ fontSize: 10.5, color: "var(--dim)", marginTop: 7, lineHeight: "14px" }}>
                The settlement upload matches the bank's row to this receipt by this reference. A placeholder here settles
                the bill and loses the reconciliation — read it off the terminal.
              </div>
            </div>
          )}
        </>
      )}

      {/* ── attach late; the bill re-quotes in place ── */}
      {d.moneyTaken ? null : (
        <div style={{ marginTop: 22, paddingTop: 13, borderTop: "1px solid var(--line)" }}>
          <span style={{ fontSize: 12.5, fontWeight: 700 }}>Missed at registration?</span>
          <span style={{ fontSize: 11, color: "var(--faint)", marginLeft: 8 }}>
            attach it here — the quote is re-asked with it and the bill reprices in place
          </span>
          <div style={{ display: "flex", gap: 8, marginTop: 9, flexWrap: "wrap", alignItems: "center" }}>
            <input
              className="in mo"
              style={{ height: 32, width: 160 }}
              placeholder="coupon code"
              value={coupon}
              onChange={(e) => setCoupon(e.target.value)}
            />
            <button className="sec" style={{ height: 32 }} onClick={() => { d.presentCoupon(coupon); setCoupon(""); }}>present coupon</button>
            <input
              className="in mo"
              style={{ height: 32, width: 160 }}
              placeholder="partner slip code"
              value={slip}
              onChange={(e) => setSlip(e.target.value)}
            />
            <button className="sec" style={{ height: 32 }} onClick={() => d.presentSlip(slip)}>present slip</button>
          </div>
          {(d.recognition?.memberships ?? []).length === 0 ? null : (
            <div style={{ fontSize: 11, color: "var(--dim)", marginTop: 8 }}>
              {d.recognition?.disclosure}
            </div>
          )}
        </div>
      )}

      {/*
        ═══════════════════════════════════════════════════════════════════════════════════════════
        FD-18 — THE OVERRIDE, WHEN THE DESK KNOWS SOMETHING THE CLASSIFIER DID NOT
        ═══════════════════════════════════════════════════════════════════════════════════════════

        Owner, 2026-09-04: *"there should be a manual override button or something in case of AI
        agent failure or system failure in case billing the patient in revisit."* — and then the
        ruling on how: *"re-classify the visit, not the price"*, *"cashier alone, fully audited"*.

        `classifyVisit` is right about the data it has and can be wrong about the world: it needs the
        previous consultation to be `completed` with a timestamp, so a doctor who never closed one
        leaves no anchor, the visit reads `new`, and a patient plainly on a revisit is charged. The
        arithmetic is correct on a wrong premise, so the premise is what the clerk corrects. The
        quote then re-derives free ON ITS OWN — no discount, no category, and nothing that would book
        this mistake as charity and overstate charity forever after.

        ONLY ONCE AN INVOICE EXISTS IS IT HIDDEN. An issued invoice is immutable; correcting the type
        afterwards changes the next quote and leaves that bill untouched, so offering it then would
        let a clerk believe they had fixed something they had not. Unwinding money is a credit note.

        THE TEST IS `s.issued`, NOT `d.moneyTaken`, and a surviving mutant is what forced the
        distinction. `moneyTaken` is TRUE FOR ANY FREE QUOTE — `s.issued !== null || bill.free` —
        so gating on it would hide the override on precisely the visits that are already free. That
        breaks the mirror image of the owner's case: a visit the classifier wrongly marked `revisit`
        would be uncorrectable, and the hospital would silently not charge for it. A free quote has
        no invoice and nothing settled; correcting it then is exactly right.
      */}
      {s.issued !== null ? null : <ReclassifyControl />}

      {/*
        ═══ FD-15 — CHANGE THE DOCTOR FROM HERE, INSTEAD OF CLEARING THE DESK ═══

        Owner: *"imagine the patient at the billing screen to change the doctor then the user has no
        option rather he has to clear desk restart the process again."* Clearing the desk loses the
        person, the complaint and the schemes already attached, and on the registration side it went
        on to mint a second UHID. `changeDoctor` abandons the seating ON THE SERVER — the token is
        cancelled on the board and `visit.abandoned` records why — and returns to the appointment
        stage with the patient still in hand.

        It disappears the moment money has moved, because that is a credit note and not a desk
        correction. Saying so on the button is better than offering it and refusing.

        FD-23 CLOSE REVIEW — IT WAS DISAPPEARING ON FREE VISITS, WHICH IS MOST OF THEM.
        This gate read `d.moneyTaken`, which is true for ANY free quote (it is how the dossier stamps
        a ₹0 visit "collected"). So on a review visit inside the follow-up window — the commonest
        thing an OPD desk handles — the whole seating card the owner asked for was replaced by
        *"Settled against Dr X … a credit note, not a desk correction"*, about a bill that had never
        been issued. The clerk could not even see who the patient was seeing, and Esc was the only
        way out. An ISSUED INVOICE is what makes this a credit note; nothing else is.
      */}
      {s.issued !== null ? (
        <>
        <div data-testid="change-doctor-locked" style={{ fontSize: 11, color: "var(--faint)", marginTop: 14, lineHeight: "15px" }}>
          {t("registrationCounter.changeDoctor.locked", { doctor: s.visit.doctorName })}
        </div>
        {/*
          OWNER 2026-10-05 — A BILL NO LONGER STOPS A DEPARTMENT MOVE. The money moves with the visit
          (the four rules in billing's `visit-move.ts`); the panel's preview says which rule applies,
          and the server refuses only what the Billing office has to handle.
        */}
        {moveOpen ? <MoveDepartmentPanel onClose={() => { setMoveOpen(false); }} /> : (
          <button className="sec" data-testid="move-dept-open" style={{ height: 32, marginTop: 8 }} onClick={() => { setMoveOpen(true); }}>
            {t("registrationCounter.move.open")}
          </button>
        )}
        </>
      ) : (
        <>
        {/*
          ═══ FD-19 — THE SEATING IS A DECISION THE SCREEN SHOULD SHOW, NOT A LINK UNDER THE BILL ═══

          Owner, 2026-09-04: *"at the billing page 'Change the doctor' button should be on better and
          highlighted way. should have Better UX."*

          It was a grey secondary button in a row of small print, below the tender keys — the same
          weight as "dismiss". But WHO the patient is seeing is the second most consequential thing
          on this screen after the money, and it is the one a patient changes their mind about while
          standing there. So it states the seating as a fact, in a card of its own, with the doctor
          and the token the patient is holding, and the change beside it as a real action.
        */}
        <div
          className="box d1-seating"
          data-testid="seating-card"
          style={{ marginTop: 16, padding: "12px 14px", display: "flex", alignItems: "center", gap: 13, flexWrap: "wrap" }}
        >
          <div style={{ minWidth: 0, flexGrow: 1 }}>
            <div className="tag" style={{ marginBottom: 3 }}>{t("registrationCounter.changeDoctor.seeing")}</div>
            <div style={{ fontSize: 14, fontWeight: 700, lineHeight: "18px" }}>{s.visit.doctorName}</div>
            <div style={{ fontSize: 11.5, color: "var(--dim)", marginTop: 2 }}>
              {s.visit.departmentName}
              {s.visit.roomCode === null ? "" : ` · ${s.visit.roomCode}`}
              {/*
                FD-23 CLOSE REVIEW — `tokenLabel`, like every other place a token is shown. This
                printed a bare `token 4` while the dossier three inches left said `MED-4` and the
                hand-over script read out `MED-4`. `model.ts`'s own doc: "ONE function for every
                place a token is shown … A token the screen prints one way and the clerk says
                another is a patient standing in front of the wrong door." Since FD-20 made the
                series per-department, `MED-4` and `PED-4` exist at the same moment by design, so a
                bare `4` is genuinely ambiguous rather than merely inconsistent.
              */}
              {s.visit.tokenNo === null
                ? ""
                : ` · ${tokenLabel(d.departments.find((x) => x.id === s.visit?.departmentId)?.code ?? null, s.visit.tokenNo)}`}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", flexShrink: 0 }}>
            <button
              className="sec grn"
              data-testid="change-doctor"
              style={{ height: 36 }}
              disabled={s.busy === "assign"}
              onClick={() => void d.changeDoctor("doctor changed at the desk before billing")}
            >
              {s.busy === "assign" ? t("registrationCounter.changeDoctor.busy") : t("registrationCounter.changeDoctor.button")}
            </button>
            <button
              className="sec"
              data-testid="move-dept-open"
              style={{ height: 36 }}
              disabled={s.busy === "assign" || moveOpen}
              onClick={() => { setMoveOpen(true); }}
            >
              {t("registrationCounter.move.open")}
            </button>
          </div>
        </div>
        <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: "15px", marginTop: 6, maxWidth: 460 }}>
          {t("registrationCounter.changeDoctor.hint")}
        </div>
        {moveOpen ? <MoveDepartmentPanel onClose={() => { setMoveOpen(false); }} /> : null}
        </>
      )}

      {!d.moneyTaken && d.lane === "F1" && s.visit.tokenNo !== null ? (
        <AgentLine>
          Token <b>{tokenLabel(d.departments.find((x) => x.id === s.visit?.departmentId)?.code ?? null, s.visit.tokenNo)}</b> is already on the board stamped UNPAID. Settling here flips the stamp — it is derived from the fee status, so it flips the moment the money lands.
        </AgentLine>
      ) : null}
      </div>

      <SchemesRail />
    </div>
  );
}

/**
 * Owner 2026-10-05 — the move panel at the bill: the shared `MoveDepartmentForm`, fed the visit this
 * desk holds and the desk's own `moveDepartment`, which re-seats the patient in hand on the new visit.
 */
function MoveDepartmentPanel({ onClose }: { onClose: () => void }): React.ReactElement | null {
  const d = useDesk();
  const visit = d.s.visit;
  if (visit === null) return null;
  return (
    <MoveDepartmentForm
      visit={{
        encounterId: visit.encounterId, departmentId: visit.departmentId, departmentName: visit.departmentName,
        doctorName: visit.doctorName, tokenNo: visit.tokenNo,
        departmentCode: d.departments.find((x) => x.id === visit.departmentId)?.code ?? null,
      }}
      queues={d.queues}
      doctorLabel={d.doctorLabel}
      onMove={(input) => d.moveDepartment(input.departmentId, input.doctorId, input.reason, input.tenders)}
      onClose={onClose}
    />
  );
}

/**
 * The correction, opt-in and reason-first: a button, then what it should be and why, then the write.
 * Never one click — this changes what a patient pays.
 */
function ReclassifyControl(): React.ReactElement {
  const d = useDesk();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState<"new" | "revisit" | "renewal">("revisit");
  const [error, setError] = useState<string | null>(null);
  const current = d.quote?.visitType ?? "";

  if (!open) {
    return (
      <div style={{ marginTop: 12 }}>
        <button className="sec" data-testid="reclassify-open" onClick={() => { setOpen(true); setError(null); }}>
          {t("registrationCounter.reclassify.open", { current: current === "" ? "?" : current })}
        </button>
      </div>
    );
  }
  return (
    <div className="box" data-testid="reclassify-form" style={{ marginTop: 12, padding: "11px 14px", background: "var(--wash)" }}>
      <div style={{ fontSize: 12.5, fontWeight: 700 }}>{t("registrationCounter.reclassify.title")}</div>
      <div style={{ fontSize: 11.5, color: "var(--dim)", marginTop: 3, lineHeight: "16px" }}>
        {t("registrationCounter.reclassify.explain")}
      </div>
      <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
        {(["revisit", "new", "renewal"] as const).map((v) => (
          <button
            key={v}
            data-testid={`reclassify-${v}`}
            onClick={() => { setTarget(v); }}
            className="pill"
            style={{
              borderColor: target === v ? "var(--green)" : "var(--line)",
              background: target === v ? "var(--green)" : "var(--card)",
              color: target === v ? "#fff" : "var(--dim)",
              fontWeight: target === v ? 700 : 400,
            }}
          >
            {v}{v === "revisit" ? " · free" : ""}
          </button>
        ))}
      </div>
      <input
        className="in"
        data-testid="reclassify-reason"
        style={{ marginTop: 9 }}
        placeholder={t("registrationCounter.reclassify.reasonHint")}
        value={reason}
        onChange={(e) => { setReason(e.target.value); }}
      />
      {error === null ? null : (
        <div role="alert" data-testid="reclassify-error" style={{ fontSize: 11, color: "var(--red)", marginTop: 6 }}>{error}</div>
      )}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <SubmitButton
          data-testid="reclassify-submit"
          onClick={async () => {
            if (reason.trim() === "") { setError(t("registrationCounter.reclassify.reasonRequired")); return; }
            setError(null);
            await d.reclassify(target, reason.trim());
            setOpen(false);
            setReason("");
          }}
        >
          {t("registrationCounter.reclassify.submit")}
        </SubmitButton>
        <button className="sec" data-testid="reclassify-cancel" onClick={() => { setOpen(false); setError(null); }}>
          {t("registrationCounter.reclassify.cancel")}
        </button>
      </div>
    </div>
  );
}

/**
 * ═══ THE SCHEMES RAIL — "attach before you take the money" ═══
 *
 * The artboard's own words, and they are the design: every one of these changes the figure, and
 * every one of them is useless the second after the receipt prints. A card the patient produces
 * while the clerk is counting change is a refund, an amendment and an apology; the same card thirty
 * seconds earlier is just a smaller number. So the rail sits BESIDE the tender keys, where it is
 * read while there is still time to act on it.
 *
 * ═══ EVERY STATE HERE IS THE SERVER'S RECOGNITION, NEVER THIS SCREEN'S GUESS ═══
 *
 * `usable` and `unusableReason` come from `GET /membership/recognition`. A card that is on file but
 * cannot be used TODAY is shown saying so, rather than hidden: "expired 2 March" is something the
 * clerk can tell the patient, and a card that silently vanished would be reported as a bug by the
 * patient holding it. The disclosure sentence is the SERVER'S string (E-32) and is rendered rather
 * than composed here, because what a member is told when the hospital honours a card is a decision
 * of the system and not of whichever screen happens to be drawing it.
 */
function SchemesRail(): React.ReactElement {
  const d = useDesk();
  const { t } = useTranslation();
  const memberships = d.recognition?.memberships ?? [];
  const coupons = d.recognition?.coupons ?? [];
  const freeReason = d.quote?.freeReason ?? null;
  const nothing = memberships.length === 0 && coupons.length === 0 && freeReason === null;

  return (
    <aside data-testid="schemes-rail" style={{ width: 296, flexShrink: 0 }}>
      <div className="box" style={{ padding: "12px 14px" }}>
        <div style={{ fontSize: 13, fontWeight: 700 }}>{t("registrationCounter.schemes.title")}</div>
        <div style={{ fontSize: 11, color: "var(--dim)", marginTop: 2 }}>{t("registrationCounter.schemes.hint")}</div>

        {freeReason === null ? null : (
          <div className="box" data-testid="scheme-free" style={{ marginTop: 11, padding: "9px 11px", borderColor: "var(--green-line)", background: "var(--green-soft)" }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: "var(--green)" }}>{t("registrationCounter.schemes.review")}</div>
            <div style={{ fontSize: 11, color: "var(--dim)", marginTop: 2, lineHeight: "15px" }}>
              {t("registrationCounter.schemes.reviewUntil", { date: freeReason.windowEndsOn })}
            </div>
          </div>
        )}

        {memberships.map((m) => (
          <div
            key={m.instanceId}
            data-testid={`scheme-card-${m.instanceId}`}
            className="box"
            style={{
              marginTop: 11, padding: "9px 11px",
              borderColor: m.usable ? "var(--green-line)" : "var(--line)",
              background: m.usable ? "var(--green-soft)" : "var(--wash)",
            }}
          >
            <div style={{ display: "flex", alignItems: "baseline", gap: 7 }}>
              <span style={{ fontSize: 12, fontWeight: 700 }}>{m.planTitle}</span>
              <span className="tag" style={{ marginLeft: "auto", color: m.usable ? "var(--green)" : "var(--faint)" }}>
                {m.usable ? t("registrationCounter.schemes.active") : t("registrationCounter.schemes.notUsable")}
              </span>
            </div>
            {m.usable
              ? m.benefits.map((b) => (
                <div key={b.title} style={{ fontSize: 11, color: "var(--dim)", marginTop: 3, lineHeight: "15px" }}>{b.title}</div>
              ))
              : (
                /*
                  A card on file that cannot be used TODAY says WHY from the fields the server
                  actually sends — `status` and `validTo`. There is no `unusableReason` on a
                  membership (coupons have one; cards do not), and inventing a sentence for it would
                  be this screen asserting something the server never said.
                */
                <div style={{ fontSize: 11, color: "var(--gold)", marginTop: 3, lineHeight: "15px" }}>
                  {t(`registrationCounter.schemes.status.${m.status}`)}
                  {m.status === "expired" ? ` · ${m.validTo.slice(0, 10)}` : ""}
                  {m.verified ? "" : ` · ${t("registrationCounter.schemes.unverified")}`}
                </div>
              )}
          </div>
        ))}

        {coupons.map((c) => (
          <div
            key={c.code}
            data-testid={`scheme-coupon-${c.code}`}
            className="box"
            style={{
              marginTop: 11, padding: "9px 11px",
              borderColor: c.unusableReason === null ? "var(--green-line)" : "var(--gold-line)",
              background: c.unusableReason === null ? "var(--green-soft)" : "var(--gold-soft)",
            }}
          >
            <div className="mo" style={{ fontSize: 12, fontWeight: 700 }}>{c.code}</div>
            <div style={{ fontSize: 11, color: c.unusableReason === null ? "var(--dim)" : "var(--gold)", marginTop: 3, lineHeight: "15px" }}>
              {c.unusableReason ?? t("registrationCounter.schemes.couponReady")}
            </div>
          </div>
        ))}

        {nothing ? (
          <div data-testid="schemes-none" style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 11, lineHeight: "16px" }}>
            {t("registrationCounter.schemes.none")}
          </div>
        ) : null}

        {/*
          THE CONTEST IS SHOWN, AND THE LOSER IS NAMED. Only the best single benefit applies and they
          do not stack — so a clerk asked "why didn't my card work" can answer from the screen instead
          of guessing. A hidden loser is how a patient comes to believe the hospital dropped their card.
        */}
        <div style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 13, lineHeight: "14px", borderTop: "1px solid var(--line2)", paddingTop: 9 }}>
          {t("registrationCounter.schemes.noStack")}
        </div>
        {d.recognition?.disclosure === undefined || memberships.length === 0 ? null : (
          <div style={{ fontSize: 10.5, color: "var(--dim)", marginTop: 7, lineHeight: "14px" }}>
            {d.recognition.disclosure}
          </div>
        )}
      </div>
    </aside>
  );
}

/* ══════════════════════════════════════════════════════════════════════════════════════════════
   5 · DONE — the sentence Ramesh says out loud, then the slip
   ══════════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-24 T5 — DID THE PAPER ACTUALLY COME OUT?
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * The line above this one tells the clerk to "hand the slip". Until FD-24 that instruction was a
 * LIE: nothing printed anywhere in this screen, and it said so anyway. This is the half that makes
 * it true — and, when the printer is jammed, the half that says so IN TIME.
 *
 * Owner ruling R7 makes a print failure ADVISORY: the visit is open, the token is allocated and the
 * money is taken, none of which waited on a printer. **Advisory is not silent.** A hospital that
 * finds out about a jam from the patient at the vitals desk has a hidden failure wearing an advisory
 * label. So the bad news is loud, it is HERE — where the clerk is looking, with the patient still at
 * the window — and it arrives with the one action that helps.
 *
 * THERE IS NO PRINT BUTTON, deliberately. Opening the visit queued the paper inside the visit's own
 * transaction, so a token and its slip are ONE event. A button would invite a second slip and imply
 * the first had never been sent.
 *
 * It polls rather than subscribing: this lives for the few seconds a clerk spends on the hand-over
 * screen, and a socket for that is more moving parts than the question deserves.
 */
function PrintStatus({ encounterId }: { encounterId: string }): React.ReactElement | null {
  const jobs = useQuery({
    queryKey: ["print", "jobs", encounterId],
    queryFn: () => listPrintJobs(encounterId),
    refetchInterval: 3000,
  });
  const [asked, setAsked] = useState<string[]>([]);
  const setting = usePrintSetting();
  const { t } = useTranslation();
  const summary = printSummary(jobs.data?.jobs ?? []);
  if (summary.state === "none") return null;
  /*
    BROWSER PRINTING (owner 2026-10-07) — no relay serves this counter (or this computer was told to
    print its own paper): hand-over prints here, and this line says so. Everything below this
    return is the relay's road, unchanged.
  */
  if (printsHere(setting, jobs.data?.jobs ?? [])) {
    return <PrintHere jobs={jobs.data?.jobs ?? []} setting={setting} onChanged={() => { void jobs.refetch(); }} />;
  }

  const tone = summary.state === "failed" ? "var(--red)" : summary.state === "printed" ? "var(--green)" : "var(--dim)";
  return (
    <div data-testid="print-status" style={{ marginTop: 9, fontSize: 12, color: tone, display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
      <span data-testid="print-status-text">{summary.text}</span>
      {summary.failed.map((job) => (
        <button
          key={job.id}
          className="sec"
          data-testid={`print-reprint-${job.document}`}
          disabled={asked.includes(job.id)}
          onClick={() => {
            setAsked((prev) => [...prev, job.id]);
            void reprintJob(job.id).then(() => jobs.refetch());
          }}
        >
          {asked.includes(job.id) ? "sent again" : `print the ${PRINT_DOCUMENT_LABEL[job.document] ?? job.document} again`}
        </button>
      ))}
      <button type="button" className="sec" data-testid="print-settings" style={{ height: 24 }} onClick={openPrintingPanel}>{t("printHere.status.settings")}</button>
    </div>
  );
}

function StageDone(): React.ReactElement {
  const d = useDesk();
  const { s } = d;
  const p = s.person;
  const v = s.visit;
  /* FD-20 — the same label the dossier shows, so the slip and the sentence cannot disagree. */
  const deptCode = d.departments.find((x) => x.id === v?.departmentId)?.code ?? null;
  if (p === null) {
    return (
      <div style={{ maxWidth: 700 }}>
        <div style={{ fontSize: 19, fontWeight: 700 }}>The desk is empty</div>
        <button className="pri" style={{ marginTop: 16 }} onClick={d.clearDesk}>find the next person</button>
      </div>
    );
  }
  const minutes = s.startedAt === null ? null : Math.max(1, Math.round((Date.now() - s.startedAt) / 60_000));
  const token = v?.tokenNo ?? null;

  return (
    <div style={{ maxWidth: 780 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 13 }}>
        <span style={{
          width: 34, height: 34, borderRadius: 99, background: "var(--green)", color: "#fff",
          display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16,
        }}>✓</span>
        <div>
          <div style={{ fontSize: 18, fontWeight: 700 }}>{p.name} is done at this desk</div>
          <div className="mo" style={{ fontSize: 11.5, color: "var(--dim)" }}>
            {minutes === null ? "" : `${minutes} min · `}
            {/* DESK-FIXES C — what THIS desk took, which is only ever an invoice it issued. */}
            {s.issued === null ? "nothing collected" : `took ${rs(d.bill.totalPaise)}${s.tender === null ? "" : ` by ${s.tender.toUpperCase()}`}`}
            {v === null ? " · no visit opened" : token === null ? " · no token yet" : ` · token ${tokenLabel(deptCode, token)} ${d.moneyTaken ? "PAID" : "UNPAID"}`}
          </div>
        </div>
      </div>

      {/*
        ═══ §5 · VOICE — "The screen hands Ramesh the Hindi sentence to say out loud, then its meaning" ═══
        Devanagari for the sentence, its English gloss underneath. The room and the wait are the
        server's own figures; if the token is not out yet the sentence says so instead of inventing one.
      */}
      {v === null ? null : token === null ? (
        <div className="box" style={{ marginTop: 18, padding: "15px 18px", borderColor: "var(--gold-line)", background: "var(--gold-soft)", fontSize: 13 }}>
          {d.moneyTaken
            ? "The bill is settled but the queue join has not answered yet — no token number to read out. It appears in the left column the moment it lands."
            : "Seated, not billed yet — the token is released when the money is in, so there is no number to read out."}
        </div>
      ) : (
        <>
          <div className="dev" style={{
            fontSize: 19, marginTop: 18, padding: "15px 18px", border: "2px solid var(--ink)",
            borderRadius: 8, background: "var(--card)",
          }}>
            आपका टोकन <b className="mo">{tokenLabel(deptCode, token)}</b> है। {v.roomCode === null ? "" : <>कक्ष <b className="mo">{v.roomCode}</b>, </>}
            लगभग <b className="mo">{v.waitMinutes}</b> मिनट में नंबर आएगा।
          </div>
          <div style={{ fontSize: 11.5, color: "var(--dim)", marginTop: 7 }}>
            “Your token is {tokenLabel(deptCode, token)}.{v.roomCode === null ? "" : ` Room ${v.roomCode}.`} Your turn in about {v.waitMinutes} minutes.” Say it, then hand the slip.
          </div>
          <PrintStatus encounterId={v.encounterId} />
        </>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10, marginTop: 18 }}>
        <div className="box" style={{ padding: "12px 13px" }}>
          <div className="tag" style={{ marginBottom: 5 }}>the visit</div>
          <div style={{ fontSize: 12.5, fontWeight: 600 }}>{v === null ? "—" : v.doctorName}</div>
          <div className="mo" style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 2 }}>
            {v === null ? "" : `${v.departmentName} · visit ${v.visitNo}`}
          </div>
        </div>
        <div className="box" style={{ padding: "12px 13px" }}>
          <div className="tag" style={{ marginBottom: 5 }}>money</div>
          <div style={{ fontSize: 12.5, fontWeight: 600 }}>
            {s.issued !== null
              ? s.issued.invoiceNo
              : v === null
                ? "nothing to settle"
                : d.quote?.alreadyBilled != null
                  ? d.quote.alreadyBilled.invoiceNo
                  : d.bill.free ? "₹0 — nothing owed" : "not settled"}
          </div>
          <div className="mo" style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 2 }}>
            {s.issued?.receiptNo ?? (v === null
              ? "no visit, so no bill"
              : d.quote?.alreadyBilled != null ? "billed earlier — not collected again" : d.bill.free ? "no invoice — there was no charge" : "")}
          </div>
        </div>
        {s.future !== null ? (
          <div className="box" style={{ padding: "12px 13px", borderColor: "var(--green-line)" }}>
            <div className="tag" style={{ marginBottom: 5, color: "var(--green)" }}>also held</div>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>
              {new Date(s.future.slotStart).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}
            </div>
            <div style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 2 }}>{s.future.doctorName}</div>
          </div>
        ) : (
          <div className="box" style={{
            padding: "12px 13px",
            ...(p.hasAddress ? {} : { borderColor: "var(--gold-line)", background: "var(--gold-soft)" }),
          }}>
            <div className="tag" style={{ marginBottom: 5, ...(p.hasAddress ? {} : { color: "var(--gold)" }) }}>
              {p.hasAddress ? "on file" : "still missing"}
            </div>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>{p.hasAddress ? "address recorded" : "address"}</div>
            <div style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 2 }}>
              {p.hasAddress ? "nothing owed on this record" : "amend it from the left column when they next come in"}
            </div>
          </div>
        )}
      </div>

      {/*
        STATE, NOT THE LANE'S BROCHURE. This line used to print `LANE_TEXT[lane].stage` — "the slip
        is out with an outlined UNPAID stamp" — on a completed visit whose stamp had just flipped to
        PAID, which is a screen describing a moment that has passed. What a clerk needs here is what
        is TRUE now and what is left to do.
      */}
      <AgentLine>
        {/*
          DESK-FIXES C (2026-09-28 walk) — a REGISTER-ONLY act reached this line and was told
          "Settled, and the queue join has not come back yet" when nothing was settled and no visit
          existed. Three truths, three sentences: no visit at all; a visit not billed yet; and only
          then the settled-but-no-token case this line was written for.
        */}
        {v === null
          ? <>Registered — {p.uhid} is on file. No visit was opened here and nothing was settled; the appointment desk seats them{p.justRegistered ? " and the bill follows the visit" : ""}.</>
          : token === null && !d.moneyTaken
          ? <>Seated with {v.doctorName}, not billed yet — the billing desk takes the money and the token is released then.</>
          : token === null
          ? <>Settled, and the queue join has not come back yet. Nothing to hand over until it does — it lands in the left column.</>
          : d.lane === "F3"
            ? <>Paid first, so <b>{tokenLabel(deptCode, token)}</b> left the printer PAID and the position was taken at settlement. Hand over the slip.</>
            : d.lane === "F2"
              ? <>The position was taken at assignment and the slip released on payment — <b>T-{token}</b>, stamped PAID. Hand it over.</>
              : <>The board flipped <b>T-{token}</b> from UNPAID to PAID when the money landed. The stamp is derived from the fee status, so it is right on every screen that draws it.</>}
      </AgentLine>

      <div style={{ display: "flex", gap: 10, marginTop: 20, paddingTop: 13, borderTop: "1px solid var(--line)" }}>
        <button className="pri" onClick={d.clearDesk}>next patient <span className="kb dk">Esc</span></button>
        {/*
          ═══ FD-27 — A DOOR TO THE PAPER, ON THE STAGE WHERE THE PAPER IS HANDED OVER ═══

          Owner, 2026-09-06: *"A user with appointment priviledge don't have a way to print the
          token."* They were right, and `PrintStatus` above is why: it reports, and it offers an
          action ONLY when a job has FAILED. Everything else — a slip that jammed after printing, a
          patient who wants a second copy, a clerk who is not sure it came out — had no control.
          This is not a second print mechanism; it opens the same papers sheet the history rows do,
          for the visit in hand.
        */}
        {v === null ? null : (
          <button
            className="sec"
            data-testid="done-papers"
            onClick={() => d.patch({ overlay: "papers", papersFor: null })}
          >
            print the paper again
          </button>
        )}
        <span style={{ marginLeft: "auto", fontSize: 10.5, color: "var(--faint)", alignSelf: "center" }}>
          Esc scrubs the desk — nothing bleeds into the next person
        </span>
      </div>
    </div>
  );
}
