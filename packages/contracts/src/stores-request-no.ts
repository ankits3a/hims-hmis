/**
 * #1154 (spec item 5, D6) — ONE REQUEST NUMBER FORMAT EVERYWHERE: "Request 0019".
 *
 * A Stores request IS a materials indent, numbered `MIN` + yymmdd + 4 digits (`MIN2612060019`). The audit found three
 * shapes of it on screen (`MIN2612060019` on the home card, `0019` on the lists, `0019 · OT` on the tower). People
 * say and type the last four digits (the porter's and the guard's typed fallback is the same four), so every Stores
 * screen, slip and notice shows "Request" and those four, and the full number lives on the request's timeline only.
 *
 * One formatter for both sides: the web (`lib/stores-request.ts`) and the server (notices, Now cards, the issue slip,
 * the F8 hit). Pure: no zod, no i18n — the phone app may import it.
 */
export const STORES_REQUEST_WORD = { en: "Request", hi: "अनुरोध" } as const;
export type StoresRequestLang = keyof typeof STORES_REQUEST_WORD;

/** The four digits people read and type: `MIN2612060019` → `0019`. A number with fewer digits is padded. */
export function storesRequestNo(indentNo: string): string {
  const digits = indentNo.replace(/\D/g, "");
  return digits.slice(-4).padStart(4, "0");
}

/** "Request 0019" / "अनुरोध 0019" — the one way a request is named on a screen, a slip or a notice. */
export function storesRequestLabel(indentNo: string, lang: StoresRequestLang = "en"): string {
  return `${STORES_REQUEST_WORD[lang]} ${storesRequestNo(indentNo)}`;
}
