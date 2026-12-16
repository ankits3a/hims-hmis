import { useTranslation } from "react-i18next";
import { ageParts, shortSentences } from "./stores-requests-model";
import type { CourierStep } from "./stores-requests-model";
import type { WireTicket } from "@hmis/contracts";

/**
 * #1154 (R3, shared in R7) — ONE REQUEST, TOLD ONE WAY: the courier-style timeline ("where it is · who had it") and
 * "what was asked, what was sent", drawn by the Requests drawer (`stores-requests.tsx`) and the request's own page
 * (`/stores/tickets/$indentId`, `stores-request-page.tsx`) from the same steps (`courierSteps`) in the same words and
 * the same request number. Styles: `stores-work.css` (`.sw-step`, `.sw-lines`), under `.pp.sw`.
 */
export const hhmm = (iso: string): string =>
  new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });

export function useAge(): (minutes: number) => string {
  const { t } = useTranslation();
  return (minutes: number) => {
    const a = ageParts(minutes);
    return a.key === "min" ? t("stores.requests.ageMin", { n: a.n }) : t("stores.requests.ageHours", { h: a.h, m: a.m });
  };
}

/** The steps, each a dot on the rail, what happened, who, and when (or "now" for the one the request waits on). */
export function RequestCourier({ steps }: { steps: readonly CourierStep[] }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <>
      {steps.map((s, i) => {
        const nextStep = steps[i + 1];
        const lineClass = nextStep === undefined ? "end" : s.state === "done" && nextStep.state === "done" ? "done" : s.state === "done" && nextStep.state === "now" ? "toNow" : "";
        return (
          <div key={s.key} className={`sw-step ${s.state}`} data-testid={`courier-${s.key}`} data-state={s.state}>
            <div className="rail"><span className={`dot ${s.state}`} /><span className={`line ${lineClass}`} /></div>
            <div className="txt">
              <span className="what">{t(`stores.requests.step.${s.what.key}`, s.what.values)}</span>
              {s.who !== null && (
                <span className="by">{t(`stores.requests.by.${s.who.key}`, {
                  ...s.who.values,
                  ...(typeof s.who.values?.via === "string" ? { via: t(`stores.requests.by.${s.who.values.via}`) } : {}),
                })}</span>
              )}
            </div>
            <span className="when">{s.now ? t("stores.requests.now") : s.at === null ? "" : hhmm(s.at)}</span>
          </div>
        );
      })}
    </>
  );
}

/** What was asked and what was sent, per line, and one plain sentence for every line that went short. */
export function RequestLines({ ticket }: { ticket: WireTicket }): React.ReactElement {
  const { t } = useTranslation();
  const sentences = shortSentences(ticket);
  return (
    <div className="sw-lines" data-testid="asked-sent">
      <span className="tag">{t("stores.requests.linesTag")}</span>
      <div className="g h"><span>{t("stores.requests.col.item")}</span><span style={{ textAlign: "right" }}>{t("stores.requests.col.asked")}</span><span style={{ textAlign: "right" }}>{t("stores.requests.col.sent")}</span></div>
      {ticket.lines.map((l) => {
        const want = l.qtyApproved ?? l.qtyBase;
        const sent = l.qtyIssued;
        const cls = sent === null ? "" : sent === 0 && want > 0 ? "none" : sent < l.qtyBase ? "short" : "";
        return (
          <div key={l.lineIdx} className="g l" data-testid={`line-${l.lineIdx}`}>
            <span>{l.itemName}</span><span className="n">{l.qtyBase}</span><span className={`n ${cls}`}>{sent === null ? "—" : sent}</span>
          </div>
        );
      })}
      {sentences.map((s, i) => <span key={i} className="sw-note" data-testid="short-sentence">{t(`stores.requests.sentence.${s.key}`, s.values)}</span>)}
    </div>
  );
}
