import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api";
import { dateLocale } from "../lib/date-locale";
import { confirmService, reverseService, serviceDepartments, serviceSheets, servicesToConfirm } from "../lib/paying-api";
import { storesErrorCode } from "../lib/stores-api";
import type { WireServiceEntryRow, WireServiceToConfirm } from "@hmis/contracts";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresFind } from "../components/stores/stores-guide";
import { Qty, WARD_ROOT, WARD_STYLE, WardHead, WardLoading, WardSearch, matchesWords, unitWord, wardLang } from "./stores-ward-kit";

/**
 * #1154 phase 2, slice R6 — SERVICE TO CONFIRM (`/stores/services`), the department's phone: the service months (or a
 * contract's term) waiting for this department to say the work was done. One card per order: who did it (the supplier),
 * for which month, what was done (each line with its quantity and unit). Tapping it opens the sheet: Confirm (the primary,
 * the quantities from the order), "Less was done" (each line's quantity, and why, in one line), "Term started" for a
 * contract billed at the start of its term. Under the list, the department's confirmed sheets, each with Reverse and a
 * reason while it is on no bill (S6c). Every act is as built (S6a #1116); the departments are the reader's
 * `stores.ses.confirm` grants (department scope, or any department for a hospital-scope holder such as biomedical).
 */
const monthOf = (iso: string): string => new Date(`${iso}T00:00:00`).toLocaleDateString(dateLocale(), { month: "short", year: "numeric" });

export const StoresServices = withStoresDock(function StoresServices(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["stores-services", "departments"], queryFn: serviceDepartments });
  const [dept, setDept] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const depts = q.data ?? [];
  const chosen = dept ?? depts[0]?.id ?? null;
  const one = depts.length === 1 ? depts[0]! : null;
  return (
    <div data-testid="stores-services" className={WARD_ROOT} data-lang={wardLang(i18n.language)} style={WARD_STYLE}>
      <WardHead screen="services" title={t("stores.services.title")} sub={one === null ? null : one.name} tour="services-title" />
      {depts.length > 1 && (
        <label className="swd-field">
          <span>{t("stores.services.department")}</span>
          <select className="in" aria-label={t("stores.services.department")} value={chosen ?? ""} onChange={(e) => setDept(e.target.value)}>
            {depts.map((d) => <option key={d.id} value={d.id}>{`${d.code} · ${d.name}`}</option>)}
          </select>
        </label>
      )}
      {/* Audit fix F4: no department at all is said as such; "Not your department" is for a refusal at one. */}
      {q.isPending ? <WardLoading />
        : q.isError ? <><StoresFind /><p role="alert" className="swd-said no" style={{ margin: 0 }}>{t(q.error instanceof ApiError ? "stores.err.loadFailed" : "stores.ticket.offline")}</p></>
          : chosen === null ? <><StoresFind /><p className="swd-said no" style={{ margin: 0 }}>{t("stores.services.noDepartment")}</p></>
            : (
              <>
                <WardSearch value={query} onChange={setQuery} label={t("stores.ward.svc.search")} placeholder={t("stores.ward.svc.search")} testId="services-search" />
                <List departmentId={chosen} query={query} />
                <Sheets departmentId={chosen} query={query} />
              </>
            )}
    </div>
  );
});

function List({ departmentId, query }: { departmentId: string; query: string }): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores-services", departmentId], queryFn: () => servicesToConfirm(departmentId) });
  const [open, setOpen] = useState<string | null>(null);
  if (q.isPending) return <WardLoading />;
  if (q.isError) return <p role="alert" className="swd-said no" style={{ margin: 0 }}>{t(storesErrorCode(q.error) === "not_permitted" ? "stores.services.notYourDept" : q.error instanceof ApiError ? "stores.err.loadFailed" : "stores.ticket.offline")}</p>;
  if (q.data.length === 0) {
    return <StoresEmpty text={t("stores.services.empty")} hint={t("stores.services.emptyHint")} action={<Link to="/stores" className="gd-empty-act">{t("stores.ticket.emptyHome")}</Link>} />;
  }
  const shown = q.data.filter((s) => matchesWords(query, s.vendorName, s.poNo, s.department.code, s.lines.map((l) => l.itemName).join(" ")));
  const single = q.data.length === 1 ? q.data[0]!.purchaseOrderId : null;
  const opened = open ?? single;
  return (
    <div data-tour="services-list" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {shown.length === 0 && <p className="dim" style={{ margin: 0 }}>{t("stores.ward.noMatch")}</p>}
      {shown.map((s) => (
        <Service key={s.purchaseOrderId} s={s} open={opened === s.purchaseOrderId} onToggle={() => setOpen(opened === s.purchaseOrderId ? "" : s.purchaseOrderId)} />
      ))}
    </div>
  );
}

function Service({ s, open, onToggle }: { s: WireServiceToConfirm; open: boolean; onToggle: () => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [short, setShort] = useState(false);
  const [term, setTerm] = useState(false);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [why, setWhy] = useState("");
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const period = term ? t("stores.services.termStarted") : monthOf(s.period.start);
  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      const fy = (() => { const y = Number(s.period.end.slice(0, 4)); const m = Number(s.period.end.slice(5, 7)); const a = m >= 4 ? y : y - 1; return `${String(a)}-${String((a + 1) % 100).padStart(2, "0")}`; })();
      await confirmService({
        purchaseOrderId: s.purchaseOrderId, departmentId: s.department.id,
        period: term ? { kind: "term_start", key: fy, start: s.period.start, end: s.period.end } : s.period, source: term ? "term_start" : s.source,
        lines: s.lines.map((l) => {
          const v = qty[l.itemId];
          const n = v === undefined || v === "" ? l.qtyBase : Number(v);
          return { itemId: l.itemId, qtyBase: n, shortReason: n < l.qtyBase ? why : null };
        }),
      });
      setNote({ text: t("stores.services.confirmed"), ok: true });
      await qc.invalidateQueries({ queryKey: ["stores-services"] });
    } catch (e) {
      const code = e instanceof ApiError ? storesErrorCode(e) : null;
      setNote({ text: code === "ses_exists" ? t("stores.services.already") : code === "not_permitted" ? t("stores.services.notYourDept") : t(`stores.err.${code ?? "failed"}`, { defaultValue: t("stores.err.failed") }), ok: false });
    } finally { setBusy(false); }
  };
  const lessDone = short && s.lines.some((l) => { const v = qty[l.itemId]; return v !== undefined && v !== "" && Number(v) < l.qtyBase; });
  return (
    <section className="swd-card" data-testid={`service-${s.purchaseOrderId}`} data-open={open ? "true" : undefined}>
      <div className="ch">
        {/* The whole card opens it (a tap on a phone); "Check" is the keyboard's way in. */}
        <div className="main" onClick={open ? undefined : onToggle} style={{ cursor: open ? undefined : "pointer" }}>
          <span className="top"><span className="swd-pill gd">{period}</span><span className="dim" style={{ fontSize: 13 }}>{s.poNo}</span></span>
          <span className="who">{t("stores.ward.svc.doneBy", { name: s.vendorName })}</span>
          <span className="items">{s.lines.map((l) => `${l.itemName} × ${String(l.qtyBase)} ${unitWord(l.qtyBase, l.baseUom, i18n.language)}`).join(", ")}</span>
          <span className="s">{s.department.name}</span>
        </div>
        {!open && <button type="button" className="swd-pri" aria-expanded={false} onClick={onToggle}>{t("stores.ward.svc.check")}</button>}
      </div>
      {open && (
        <>
          <div className="cb">
            <span className="tag">{t("stores.ward.svc.whatDone")}</span>
            <div className="swd-list">
              {s.lines.map((l) => (
                <div key={l.itemId} className="swd-row" style={{ minHeight: 56 }}>
                  <span className="main"><span className="nm">{l.itemName}</span></span>
                  {short
                    ? (
                      <label className="swd-field" style={{ alignItems: "flex-end" }}>
                        <span className="with-unit">
                          <input className="in swd-num" aria-label={t("stores.services.qty")} inputMode="numeric" value={qty[l.itemId] ?? String(l.qtyBase)}
                            onChange={(e) => setQty({ ...qty, [l.itemId]: e.target.value.replace(/\D/g, "") })} />
                          <span className="u">{unitWord(2, l.baseUom, i18n.language)}</span>
                        </span>
                      </label>
                    )
                    : <Qty n={l.qtyBase} uom={l.baseUom} />}
                </div>
              ))}
            </div>
            {short && (
              <label className="swd-field">
                <span>{t("stores.ward.svc.why")}</span>
                <input className="in" aria-label={t("stores.services.why")} value={why} onChange={(e) => setWhy(e.target.value)} />
                {lessDone && why.trim() === "" && <span className="hint">{t("stores.ward.svc.whyHint")}</span>}
              </label>
            )}
            {note !== null && <p role="status" className={note.ok ? "swd-said" : "swd-said no"} style={{ margin: 0 }}>{note.text}</p>}
          </div>
          {note?.ok !== true && (
            <div className="cf">
              <button type="button" className="swd-pri" disabled={busy || (lessDone && why.trim() === "")} onClick={() => void save()}>{t("stores.services.confirm")}</button>
              <button type="button" className="swd-sec" onClick={() => setShort(!short)} aria-pressed={short}>{t("stores.ward.svc.less")}</button>
              <button type="button" className="swd-sec" onClick={() => setTerm(!term)} aria-pressed={term}>{t("stores.services.termStarted")}</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Sheets({ departmentId, query }: { departmentId: string; query: string }): React.ReactElement | null {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores-services", "sheets", departmentId], queryFn: () => serviceSheets(departmentId) });
  if (q.isPending || q.isError) return null;
  const rows = q.data.filter((s) => !s.reversal && matchesWords(query, s.sesNo, s.poNo, s.vendorName));
  if (rows.length === 0) return null;
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="service-sheets">
      <h2 className="swd-sec-title">{t("stores.services.sheets")}</h2>
      {rows.map((s) => <Sheet key={s.id} s={s} />)}
    </section>
  );
}

function Sheet({ s }: { s: WireServiceEntryRow }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const status = s.reversed ? t("stores.services.reversed") : s.billNo !== null ? t("stores.services.billed") : t("stores.services.confirmed");
  const reverse = async (): Promise<void> => {
    setBusy(true);
    try { await reverseService(s.id, why.trim()); setNote({ text: t("stores.services.reversed"), ok: true }); await qc.invalidateQueries({ queryKey: ["stores-services"] }); }
    catch (e) {
      const code = e instanceof ApiError ? storesErrorCode(e) : null;
      setNote({ text: code === "not_permitted" ? t("stores.services.notYourDept") : t(`stores.err.${code ?? "failed"}`, { defaultValue: t("stores.err.failed") }), ok: false });
    } finally { setBusy(false); }
  };
  return (
    <div className="swd-card" data-testid={`sheet-${s.id}`}>
      <div className="ch"><div className="main">
        <span className="top"><span className="no">{s.sesNo}</span><span className={`swd-pill ${s.reversed ? "" : s.billNo !== null ? "" : "on"}`}>{status}</span></span>
        <span className="who">{s.vendorName}</span>
        <span className="s">{`${monthOf(s.period.start)} · ${s.poNo}`}</span>
      </div></div>
      {note !== null && <div className="cb"><p role="status" className={note.ok ? "swd-said" : "swd-said no"} style={{ margin: 0 }}>{note.text}</p></div>}
      {!s.reversed && s.billNo === null && note?.ok !== true && (open ? (
        <div className="cb">
          <label className="swd-field"><span>{t("stores.paying.reason")}</span>
            <input className="in" aria-label={t("stores.paying.reason")} value={why} onChange={(e) => setWhy(e.target.value)} />
          </label>
          <div className="swd-actions">
            <button type="button" className="swd-sec red" disabled={busy || why.trim() === ""} onClick={() => void reverse()}>{t("stores.services.reverse")}</button>
            <button type="button" className="swd-sec" onClick={() => { setOpen(false); setWhy(""); }}>{t("stores.ticket.cancel")}</button>
          </div>
        </div>
      ) : <div className="cf"><button type="button" className="swd-sec" onClick={() => setOpen(true)}>{t("stores.services.reverse")}</button></div>)}
    </div>
  );
}
