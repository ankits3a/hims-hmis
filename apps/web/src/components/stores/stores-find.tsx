import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { usePaletteOptional } from "../command-palette";

/**
 * #1154 (spec item 2, D7) — SEARCH FIRST ON EVERY STORES SCREEN. Today, Stock, Requests, Counts and Buying filter their
 * own list; every other Stores screen (a pick list, a gate, a passport, a desk of tabs) carries this box, which finds
 * Stores things anywhere: an item by name, a request by its last 4 digits, a gate pass by number, an asset by its tag
 * (F8's Stores entities, D5). Typing (or `/`) opens the finder with what was typed; nothing is filtered in place, so a
 * screen with no list of its own still has a way to the thing the person is looking for.
 */
export function StoresFind({ block = false }: { block?: boolean }): React.ReactElement | null {
  const { t } = useTranslation();
  const palette = usePaletteOptional();
  useEffect(() => {
    if (palette === null) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el !== null && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      e.preventDefault();
      palette.open("");
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, [palette]);
  if (palette === null) return null;
  return (
    <label className={block ? "sf-find block" : "sf-find"} data-testid="stores-find">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
      <input type="search" className="in" value="" aria-label={t("stores.find.label")} placeholder={t("stores.find.placeholder")}
        onChange={(e) => { palette.open(e.target.value); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); palette.open(""); } }} />
      <span className="kb" aria-hidden="true">/</span>
    </label>
  );
}
