import { api } from "./api";
import type { HrLetterDocument, HrLetterIssueBody, HrLetterIssueReply, HrLettersReply } from "../../../../packages/contracts/src/hr-letters";

/**
 * #1183 HR-5 — HR letters (`/hr/staff/:id/letters`, `/hr/letters/:id/print`). The register reads with
 * `hr.staff.read`; issuing and printing need `hr.staff.manage`.
 */
const staffPath = (id: string): string => `/hr/staff/${encodeURIComponent(id)}`;

export const hrLetters = (id: string): Promise<HrLettersReply> => api("GET", `${staffPath(id)}/letters`);
export const issueHrLetter = (id: string, body: HrLetterIssueBody): Promise<HrLetterIssueReply> => api("POST", `${staffPath(id)}/letters`, body);
export const hrLetterDocument = (letterId: string): Promise<HrLetterDocument> =>
  api("GET", `/hr/letters/${encodeURIComponent(letterId)}/print?format=pdf`);

/**
 * A window for the letter, opened IN THE CLICK (before any `await`), so a pop-up blocker lets it through —
 * the `openReportPdf` pattern (`opd-reports-api.ts`). Null when the browser refused it.
 */
export function openLetterWindow(): Window | null {
  const w = window.open("", "_blank", "width=900,height=960") ?? null;
  if (w !== null) w.document.write(`<!doctype html><title>…</title><p style="font:14px system-ui;padding:24px;color:#5c6f66">…</p>`);
  return w;
}

/** Writes the letter into the window and raises the print dialog (print or save as PDF) once it has laid out. */
export async function printLetterInto(w: Window, letterId: string): Promise<void> {
  try {
    const doc = await hrLetterDocument(letterId);
    w.document.open();
    w.document.write(doc.html);
    w.document.close();
    const go = (): void => { w.focus(); w.print(); };
    if (w.document.readyState === "complete") setTimeout(go, 50);
    else w.addEventListener("load", go, { once: true });
  } catch (e) {
    w.close();
    throw e;
  }
}
