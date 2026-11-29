import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { GUARDIAN_RELATIONS, SELF_RELATION, todayIst } from "../lib/opd-api";
import { getPatientDocument } from "../lib/patients-api";
import { correctPharmacyBill, fetchBillForCorrection, pharmacyErrorText } from "../lib/pharmacy-api";
import type { BillCorrectionBody, WireBillForCorrection } from "../lib/pharmacy-api";
import "./pharmacy-retail.css";

/**
 * ═══ SPEC #1070 — CORRECT A POSTED BILL WITHOUT CANCELLING IT ═══
 *
 * Either counter's bill, found by its number: the outside prescriber (name, registration number, address, date),
 * the collected-by attendant, a remark printed on the bill, the phone the bill's message goes to. Never money,
 * lines or the patient — those stay a cancel or a return. A reason is always asked. On a bill with a Schedule
 * H/H1 line the prescriber is the in-charge's to correct, with the filed prescription beside the form.
 * The server is the gate (`bill-correction.ts`); this sheet sends only what changed.
 */
const BILL_REMARK_MAX = 120;
const ATTENDANT_RELATIONS = GUARDIAN_RELATIONS.filter((r) => r !== SELF_RELATION);
/** `2026-08-16` ⇄ `16/08/2026`, the way the prescription prints its date. */
const toDmy = (iso: string | null): string => (iso === null || !/^\d{4}-\d{2}-\d{2}$/.test(iso) ? "" : `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`);
const fromDmy = (text: string): string | null => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  return m === null ? null : `${m[3]!}-${m[2]!}-${m[1]!}`;
};
const ddmm = (iso: string): string => toDmy(todayIst(new Date(iso)));

type Form = { name: string; regNo: string; address: string; rxDate: string; collectorName: string; relation: string; remark: string; phone: string };
const formOf = (b: WireBillForCorrection): Form => ({
  name: b.prescriber?.name ?? "", regNo: b.prescriber?.regNo ?? "", address: b.prescriber?.address ?? "", rxDate: toDmy(b.prescriber?.rxDate ?? null),
  collectorName: b.collector?.name ?? "", relation: b.collector?.relation ?? "", remark: b.remark ?? "", phone: b.phone ?? "",
});

/** What the form asks to change, against the bill as it reads now. Empty when nothing changed. */
export function correctionBody(bill: WireBillForCorrection, f: Form, reason: string): BillCorrectionBody | null {
  const was = formOf(bill);
  const body: BillCorrectionBody = { reason: reason.trim() };
  if (bill.prescriberEditable !== null && bill.prescriber !== null && bill.prescriber.doctorId === null) {
    const p: NonNullable<BillCorrectionBody["prescriber"]> = {};
    if (f.name.trim() !== was.name) p.name = f.name.trim();
    if (f.regNo.trim() !== was.regNo) p.regNo = f.regNo.trim();
    if (f.address.trim() !== was.address) p.address = f.address.trim();
    if (bill.kind !== "counter" && f.rxDate.trim() !== was.rxDate) p.rxDate = fromDmy(f.rxDate) ?? f.rxDate.trim();
    if (Object.keys(p).length > 0) body.prescriber = p;
  }
  if (bill.collector !== null) {
    const c: NonNullable<BillCorrectionBody["collector"]> = {};
    if (f.collectorName.trim() !== was.collectorName) c.name = f.collectorName.trim();
    if (f.relation !== was.relation) c.relation = f.relation;
    if (Object.keys(c).length > 0) body.collector = c;
  }
  if (f.remark.trim() !== was.remark) body.remark = f.remark.trim();
  if (f.phone.replace(/\s/g, "") !== was.phone) body.phone = f.phone.replace(/\s/g, "");
  return Object.keys(body).length > 1 ? body : null;
}

/** The filed prescription photo, beside the form (opening it is a logged PHI read on the server). */
function FiledPrescription({ documentId }: { documentId: string }): React.ReactElement | null {
  const { t } = useTranslation();
  const doc = useQuery({ queryKey: ["patients", "document", documentId], queryFn: () => getPatientDocument(documentId), retry: false, staleTime: 5 * 60_000 });
  if (doc.data === undefined) return null;
  return (
    <figure className="bc-photo" data-testid="correction-photo">
      <figcaption className="tag">{t("pharmacyCorrection.photo")}</figcaption>
      <img src={`data:${doc.data.mimeType};base64,${doc.data.imageBase64}`} alt={t("pharmacyCorrection.photo")} />
    </figure>
  );
}

export function BillCorrectionSheet({ onClose, initialNo }: { onClose: () => void; initialNo?: string }): React.ReactElement {
  const { t } = useTranslation();
  const [billNo, setBillNo] = useState(initialNo ?? "");
  const [bill, setBill] = useState<WireBillForCorrection | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const find = async (no: string): Promise<void> => {
    setError(null); setDone(null); setBill(null); setForm(null);
    try {
      const found = await fetchBillForCorrection(no.trim());
      setBill(found); setForm(formOf(found)); setReason("");
    } catch (e) {
      setError(pharmacyErrorText(e, t));
    }
  };
  useEffect(() => {
    if (initialNo !== undefined && initialNo !== "") void find(initialNo);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the bill the sheet was opened on
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const body = bill === null || form === null ? null : correctionBody(bill, form, reason);
  const valid = body !== null && reason.trim().length >= 3 && form !== null && form.remark.trim().length <= BILL_REMARK_MAX;
  const save = async (): Promise<void> => {
    if (bill === null || body === null || !valid) return;
    setBusy(true); setError(null); setDone(null);
    try {
      const r = await correctPharmacyBill(bill.invoiceId, body);
      const fresh = await fetchBillForCorrection(bill.invoiceNo);
      setBill(fresh); setForm(formOf(fresh)); setReason("");
      setDone(r.message?.id != null && body.phone !== undefined
        ? `${t("pharmacyCorrection.saved")} ${t("pharmacyCorrection.messageQueued", { phone: body.phone })}`
        : t("pharmacyCorrection.saved"));
    } catch (e) {
      setError(pharmacyErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>): void => {
    if (form !== null) setForm({ ...form, [k]: e.target.value });
  };
  const outside = bill !== null && bill.prescriberEditable !== null && bill.prescriber !== null && bill.prescriber.doctorId === null;

  return (
    <div className="ovl rt-ovl" role="dialog" aria-modal="true" aria-label={t("pharmacyCorrection.title")} onClick={onClose}>
      <div className="box rt-sheet" onClick={(e) => e.stopPropagation()} data-testid="bill-correction">
        <div className="rt-sheet-head">
          <h2 className="rt-h2">{t("pharmacyCorrection.title")}</h2>
          <button type="button" className="sec" onClick={onClose}>{t("pharmacyRetail.close")} <span className="kb">Esc</span></button>
        </div>
        <p className="rt-note">{t("pharmacyCorrection.intro")}</p>
        <form className="rt-row" onSubmit={(e) => { e.preventDefault(); if (billNo.trim() !== "") void find(billNo); }}>
          <input className="in mo" aria-label={t("pharmacyCorrection.billNo")} placeholder={t("pharmacyCorrection.billNo")} value={billNo} onChange={(e) => setBillNo(e.target.value)} autoFocus={initialNo === undefined} />
          <button type="submit" className="sec grn">{t("pharmacyCorrection.find")}</button>
        </form>
        {error !== null && <p role="alert" className="rt-err">{error}</p>}
        {bill !== null && form !== null && (
          <div className="rt-stack">
            <p className="rt-strong" data-testid="correction-bill">{t("pharmacyCorrection.bill", { no: bill.invoiceNo, name: bill.patient.name, when: ddmm(bill.issuedAt) })}</p>
            {!bill.open ? <p className="rt-err">{t("pharmacyCorrection.closed")}</p> : (
              <div className={bill.documentId !== null && outside ? "bc-split" : undefined}>
                {bill.documentId !== null && outside && <FiledPrescription documentId={bill.documentId} />}
                <div className="rt-stack">
                  <p className="tag">{t("pharmacyCorrection.prescriber")}</p>
                  {bill.prescriber === null ? <p className="rt-note">{t("pharmacyCorrection.noRx")}</p>
                    : !outside ? <p className="rt-note">{bill.prescriber.name}{bill.prescriber.regNo === null ? "" : ` · ${bill.prescriber.regNo}`}{bill.prescriberEditable === null ? ` · ${t("pharmacyCorrection.doctorSigned")}` : ""}</p>
                      : (
                        <>
                          {bill.prescriberNeedsInCharge && <p className="pill rd bc-pill">{t("pharmacyCorrection.inChargeOnly")}</p>}
                          <div className="rt-grid2">
                            <label className="rt-field"><span className="tag">{t("pharmacyCorrection.name")}</span>
                              <input className="in" aria-label={t("pharmacyCorrection.name")} value={form.name} onChange={set("name")} /></label>
                            <label className="rt-field"><span className="tag">{t("pharmacyCorrection.regNo")}</span>
                              <input className="in mo" aria-label={t("pharmacyCorrection.regNo")} value={form.regNo} onChange={set("regNo")} /></label>
                            <label className="rt-field"><span className="tag">{t("pharmacyCorrection.address")}</span>
                              <input className="in" aria-label={t("pharmacyCorrection.address")} value={form.address} onChange={set("address")} /></label>
                            {bill.kind !== "counter" && (
                              <label className="rt-field"><span className="tag">{t("pharmacyCorrection.rxDate")}</span>
                                <input className="in mo" aria-label={t("pharmacyCorrection.rxDate")} inputMode="numeric" value={form.rxDate} onChange={set("rxDate")} /></label>
                            )}
                          </div>
                        </>
                      )}
                  {bill.collector !== null && (
                    <>
                      <p className="tag">{t("pharmacyCorrection.collector")}</p>
                      <div className="rt-grid2">
                        <label className="rt-field"><span className="tag">{t("pharmacyCorrection.collectorName")}</span>
                          <input className="in" aria-label={t("pharmacyCorrection.collectorName")} value={form.collectorName} onChange={set("collectorName")} /></label>
                        <label className="rt-field"><span className="tag">{t("pharmacyCorrection.relation")}</span>
                          <select className="in" aria-label={t("pharmacyCorrection.relation")} value={form.relation} onChange={set("relation")}>
                            {ATTENDANT_RELATIONS.map((r) => <option key={r} value={r}>{t(`patientAbsent.relation.${r}`)}</option>)}
                          </select></label>
                      </div>
                    </>
                  )}
                  <div className="rt-grid2">
                    <label className="rt-field"><span className="tag">{t("pharmacyCorrection.remark")}</span>
                      <input className="in" aria-label={t("pharmacyCorrection.remark")} maxLength={BILL_REMARK_MAX} value={form.remark} onChange={set("remark")} />
                      <span className="rt-note">{t("pharmacyCorrection.remarkLeft", { count: BILL_REMARK_MAX - form.remark.trim().length })}</span></label>
                    <label className="rt-field"><span className="tag">{t("pharmacyCorrection.phone")}</span>
                      <input className="in mo" aria-label={t("pharmacyCorrection.phone")} inputMode="tel" value={form.phone} onChange={set("phone")} /></label>
                  </div>
                  <label className="rt-field"><span className="tag">{t("pharmacyCorrection.reason")}</span>
                    <input className="in" aria-label={t("pharmacyCorrection.reason")} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
                  <div><button type="button" className="pri" disabled={!valid || busy} onClick={() => { void save(); }}>{t("pharmacyCorrection.submit")}</button></div>
                  {done !== null && <p className="rt-ok" data-testid="correction-saved">{done}</p>}
                </div>
              </div>
            )}
            {bill.corrections.length > 0 && (
              <div className="rt-stack" data-testid="correction-history">
                <p className="tag">{t("pharmacyCorrection.history")}</p>
                <ul className="bc-history">
                  {bill.corrections.map((c) => (
                    <li key={c.id}>{t("pharmacyCorrection.historyRow", {
                      when: ddmm(c.correctedAt), name: c.correctedByName, field: t(`pharmacyCorrection.field.${c.field}`, { defaultValue: c.field }),
                      from: c.oldValue ?? "—", to: c.newValue ?? "—",
                    })} · {c.reason}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
