// A runtime value, so the source file itself (the house way: `components/waiting-for-me.tsx`); the package entry is built CJS.
import { storesRequestLabel } from "../../../../packages/contracts/src/stores-request-no";

/**
 * #1154 (D6) — a Stores request is named one way on every screen: "Request 0019" / "अनुरोध 0019", in the reader's
 * language. The one formatter is `storesRequestLabel` in contracts (the server's notices, Now cards, slip and F8 hits
 * use it too); the full number shows on the request's own timeline only.
 */
export function requestLabel(indentNo: string, language: string): string {
  return storesRequestLabel(indentNo, language.startsWith("hi") ? "hi" : "en");
}
