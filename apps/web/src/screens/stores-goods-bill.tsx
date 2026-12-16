import { useEffect, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { billPageImage } from "../lib/stores-goods-api";
import type { BillTone } from "./stores-goods-bill-model";
import type { WireBillRead, WireBillReadSetup, WireBulkBox } from "@hmis/contracts";

/**
 * #1166 (decision 0110) — the pieces of Receive goods' "Fill from the bill": the strip (the board's Receive.dc.html,
 * between the heading and the form), the crop of the page a line came from, and the "All match the bill" list a person
 * reads before every count is set. The filling itself is `stores-goods-bill-model.ts`; the form is `stores-goods-in.tsx`.
 */
export const TONE_COLOR: Record<BillTone, string> = { ok: "var(--green)", check: "#dd8f1c", pick: "#dd8f1c", bad: "var(--red)" };
const TAP: React.CSSProperties = { minHeight: 44 };

/** One blob URL per photographed page that was read, for the crops; revoked when the pages change or the screen goes. */
export function useBillPages(read: WireBillRead | null): Map<string, string> {
  const photos = (read?.sources ?? []).filter((s) => s.kind === "photo" && s.status === "read");
  const results = useQueries({
    queries: photos.map((s) => ({
      queryKey: ["stores", "bill-reads", "page", read?.id, s.id], queryFn: () => billPageImage(read!.id, s.id), staleTime: Infinity, retry: false,
    })),
  });
  const sig = results.map((r, i) => `${photos[i]?.id ?? ""}:${String(r.data?.imageBase64.length ?? 0)}`).join("|");
  const [urls, setUrls] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    const made = new Map<string, string>();
    if (typeof URL.createObjectURL === "function") {
      results.forEach((r, i) => {
        const d = r.data;
        if (d === undefined || d.imageBase64 === "") return;
        const bin = atob(d.imageBase64);
        const bytes = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
        made.set(photos[i]!.id, URL.createObjectURL(new Blob([bytes], { type: d.mimeType })));
      });
    }
    setUrls(made);
    return () => { for (const u of made.values()) URL.revokeObjectURL(u); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sig` names exactly the pages and bytes the URLs are made from
  }, [sig]);
  return urls;
}

/** The line as it sits on its page: the page drawn so the line's height fills the strip, from the line's left edge. */
const CROP_PX = 30;
export function BillCrop({ url, box, text, tone }: { url: string | undefined; box: WireBulkBox | null; text: string; tone: BillTone }): React.ReactElement {
  const frame: React.CSSProperties = {
    position: "relative", display: "block", width: "100%", maxWidth: 260, height: CROP_PX, overflow: "hidden", borderRadius: 4,
    background: "#f6f1e4", border: `1px solid ${TONE_COLOR[tone]}`, boxSizing: "border-box",
  };
  if (url === undefined || box === null) {
    return (
      <span style={{ ...frame, display: "flex", alignItems: "center", padding: "0 8px", fontFamily: "\"Segoe Print\", cursive", fontSize: 13, color: "#3d3a33", whiteSpace: "nowrap", textOverflow: "ellipsis" }}
        data-testid="bill-crop">{text}</span>
    );
  }
  const cy = box.y + box.h / 2;
  return (
    <span style={frame} role="img" aria-label={text} data-testid="bill-crop">
      <span style={{ position: "absolute", left: 0, top: "50%", display: "block", height: `${String(Math.min(2000, CROP_PX / (box.h * 1.2)))}px`, transform: `translate(${String(-box.x * 100)}%, ${String(-cy * 100)}%)` }}>
        <img src={url} alt="" style={{ display: "block", height: "100%", width: "auto", maxWidth: "none" }} />
      </span>
    </span>
  );
}

/** The strip's one line: reading, what was read, why nothing can be read now, or what went wrong. */
export function stripLine(
  t: (k: string, o?: Record<string, unknown>) => string, vision: WireBillReadSetup["vision"] | undefined, read: WireBillRead | null, busy: boolean, note: string | null,
): { text: string; tone: "ok" | "dim" | "warn" } | null {
  if (busy) return { text: t("stores.goodsIn.bill.reading"), tone: "dim" };
  if (note !== null) return { text: note, tone: "warn" };
  if (read !== null && read.sources.length > 0) {
    const failed = read.sources.filter((s) => s.status === "failed").length;
    const head = read.header.vendorBillNo === null
      ? t("stores.goodsIn.bill.readNoNumber", { count: read.lines.length })
      : t("stores.goodsIn.bill.read", { count: read.lines.length, no: read.header.vendorBillNo });
    return { text: failed > 0 ? `${head} · ${t("stores.goodsIn.bill.failed", { count: failed })}` : head, tone: failed > 0 ? "warn" : "ok" };
  }
  if (vision !== undefined && vision !== "on") return { text: t(`stores.goodsIn.bill.${vision}`), tone: "dim" };
  return null;
}

export function BillStrip({ vision, line, busy, onFiles }: {
  vision: WireBillReadSetup["vision"] | undefined; line: { text: string; tone: "ok" | "dim" | "warn" } | null; busy: boolean;
  onFiles: (files: FileList | null) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const photo = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const photosOn = vision === "on";
  return (
    <section className="sw-card sw-bill" aria-label={t("stores.goodsIn.bill.title")} data-testid="bill-strip"
      style={{ border: "1.5px dashed var(--faint)", borderRadius: 10, padding: "12px 16px", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", maxWidth: "100%", boxSizing: "border-box" }}>
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth="1.6" aria-hidden="true"><path d="M4 7h3l2-2h6l2 2h3v12H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
      <div style={{ flex: "1 1 260px", display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <strong>{t("stores.goodsIn.bill.title")}</strong>
        <span className="dim" style={{ fontSize: 13 }}>{t("stores.goodsIn.bill.sub")}</span>
      </div>
      <input ref={photo} type="file" accept="image/*" capture="environment" multiple hidden data-testid="bill-photo-input"
        onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
      <input ref={file} type="file" accept="image/jpeg,image/png,application/pdf,.pdf,.csv,.tsv,.txt,.xlsx,text/csv" multiple hidden data-testid="bill-file-input"
        onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
      <button type="button" className="sw-btn" style={TAP} disabled={busy || !photosOn} onClick={() => photo.current?.click()} data-testid="bill-photo">{t("stores.goodsIn.bill.photo")}</button>
      <button type="button" className="sw-btn" style={TAP} disabled={busy} onClick={() => file.current?.click()} data-testid="bill-file">{t("stores.goodsIn.bill.file")}</button>
      {line !== null && (
        <span role={line.tone === "warn" ? "alert" : "status"} data-testid="bill-state"
          style={{ fontSize: 13, fontWeight: line.tone === "ok" ? 600 : 400, color: line.tone === "ok" ? "var(--green)" : line.tone === "warn" ? "#7a4c08" : "var(--dim)", flex: "1 1 100%" }}>
          {line.text}
        </span>
      )}
    </section>
  );
}

/** "All match the bill": every line and quantity it will set, read before anything is set. */
export function AllMatchDialog({ lines, onYes, onNo }: {
  lines: { key: string; name: string; billed: number; baseUom: string }[]; onYes: () => void; onNo: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div role="dialog" aria-modal="true" aria-label={t("stores.goodsIn.bill.confirmTitle")} data-testid="bill-confirm"
      style={{ position: "fixed", inset: 0, zIndex: 60, background: "rgba(19, 36, 32, .35)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div className="sw-card" style={{ width: "min(520px, 100%)", maxHeight: "85vh", overflowY: "auto", padding: 18, display: "flex", flexDirection: "column", gap: 10, boxSizing: "border-box" }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>{t("stores.goodsIn.bill.confirmTitle")}</h2>
        <span className="dim" style={{ fontSize: 13 }}>{t("stores.goodsIn.bill.confirmSub")}</span>
        <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }} data-testid="bill-confirm-lines">
          {lines.map((l) => <li key={l.key}>{t("stores.goodsIn.bill.confirmLine", { item: l.name, qty: l.billed, unit: l.baseUom })}</li>)}
        </ul>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button type="button" className="sw-pri" style={TAP} onClick={onYes} data-testid="bill-confirm-yes">{t("stores.goodsIn.bill.confirmYes")}</button>
          <button type="button" className="sw-btn" style={TAP} onClick={onNo} data-testid="bill-confirm-no">{t("stores.goodsIn.bill.confirmNo")}</button>
        </div>
      </div>
    </div>
  );
}
