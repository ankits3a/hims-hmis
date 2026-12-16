import { parseDelimited, readXlsx } from "./sheet-read";
import type { Grid } from "./sheet-read";

/**
 * #1166 — the files a Stores screen takes from a phone or a desk (a supplier's bill photographed, a PDF, a sheet), read
 * in the browser the way "Add items in bulk" reads them (`screens/stores-bulk.tsx`): a sheet is placed here and only its
 * lines travel; a photo is drawn smaller until it fits one request (the API's JSON body is 1 MB).
 */
export const PAGE_BUDGET = 690_000;

export const isSheetFile = (f: File): boolean => /\.(csv|tsv|txt|xlsx)$/i.test(f.name) || /^text\/(csv|plain|tab-separated-values)$/i.test(f.type);
export const isPdfFile = (f: File): boolean => /\.pdf$/i.test(f.name) || f.type === "application/pdf";

export async function sha256Of(bytes: Uint8Array): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (subtle === undefined) return null;
    const d = new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource));
    return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch { return null; }
}

/** The file's bytes; through `FileReader` where a browser's `File` has no `arrayBuffer` (older Safari, jsdom). */
export async function bytesOf(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => fail(r.error ?? new Error("the file could not be read"));
    r.readAsArrayBuffer(file);
  });
}

export async function readSheetFile(file: File): Promise<{ grid: Grid; sha: string | null }> {
  const bytes = await bytesOf(file);
  const grid = /\.xlsx$/i.test(file.name) ? await readXlsx(bytes) : parseDelimited(new TextDecoder().decode(bytes));
  return { grid, sha: await sha256Of(bytes) };
}

export function base64Of(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** A photo, drawn smaller until it fits the page budget; null when it cannot be drawn. */
export async function shrinkPhoto(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = url; });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (w <= 0 || h <= 0) return null;
    for (const edge of [2000, 1600, 1280]) {
      const s = Math.min(1, edge / Math.max(w, h));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * s);
      canvas.height = Math.round(h * s);
      const ctx = canvas.getContext("2d");
      if (ctx === null) return null;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const q of [0.82, 0.7, 0.6]) {
        const b64 = canvas.toDataURL("image/jpeg", q).split(",")[1] ?? "";
        if (b64 !== "" && Math.floor((b64.length * 3) / 4) <= PAGE_BUDGET) return b64;
      }
    }
    return null;
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}
