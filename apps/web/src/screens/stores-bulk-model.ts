// Runtime values from the shared package come in by path (the `to-collect`, `rx-line` precedent): its package entry is
// the built `dist`, which the web does not build.
import {
  STORES_SHEET_FIELDS, storesSheetColumnNames, storesSheetHeadField, storesSheetLines, storesSheetMap,
} from "../../../../packages/contracts/src/stores-sheet";
import type { XlsxSheet } from "../lib/xlsx";
import type { StoresSheetField, StoresSheetLine, StoresSheetMap } from "../../../../packages/contracts/src/stores-sheet";
import type { WireBulkLine, WireBulkMatch } from "@hmis/contracts";

/**
 * #1164 (decision 0106 Q5) — ANY SHEET, ON THE SCREEN. The column placing itself is shared and caller-neutral
 * (`packages/contracts/src/stores-sheet.ts`: the GRN's "fill from the supplier's sheet" uses the same rules); this file
 * gives it the screen's names and adds what only the screen needs (the template, a line's state and default tick).
 */
export const BULK_FIELDS = STORES_SHEET_FIELDS;
export type BulkField = StoresSheetField;
export type ColumnMap = StoresSheetMap;
export type BulkSheetLine = StoresSheetLine;
export const headField = storesSheetHeadField;
export const mapColumns = storesSheetMap;
export const linesFromGrid = storesSheetLines;
export const columnNames = storesSheetColumnNames;

/** The template a store can fill in: the headings the agent reads best, and three example rows. */
export function templateSheet(): XlsxSheet {
  return {
    name: "Items",
    header: ["Item name", "Unit", "Quantity", "Rate (Rs)", "GST %", "Category code", "Code (optional)", "Batch", "Expiry"],
    rows: [
      ["Phenyl 5 L can", "can", 12, 340, 18, "HSK", null, null, null],
      ["Examination gloves (box of 100)", "box", 36, 210, 12, "PCC", null, "GL2411", "11/2027"],
      ["A4 paper ream", "ream", 40, 260, 12, "STN", null, null, null],
    ],
  };
}

/* ═══ the review table's words for a line ═══ */

export type LineState = "matched" | "likely" | "new" | "repeat" | "unreadable";
export function stateOf(l: Pick<WireBulkLine, "match" | "sameAs" | "legible">, match: WireBulkMatch = l.match): LineState {
  if (match.kind === "unreadable") return "unreadable";
  if (l.sameAs !== null) return "repeat";
  if (match.kind === "likely") return "likely";
  if (match.kind === "new") return "new";
  return l.legible === "unsure" ? "likely" : "matched";
}
/** Ticked unless the agent could not read it or it repeats an earlier line. */
export const tickedByDefault = (s: LineState): boolean => s !== "unreadable" && s !== "repeat";
/** The chip a line counts under: Matched, New or unsure, Could not read. */
export const chipOf = (s: LineState): "matched" | "unsure" | "unreadable" => (s === "matched" ? "matched" : s === "unreadable" ? "unreadable" : "unsure");
