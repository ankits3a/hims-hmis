import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { Tour, TourStep } from "./types";
import "./guide.css";

/**
 * #1154 (spec item 9, D8) — THE WALKTHROUGH: the board's Walkthrough artboard, for any module.
 *
 * A spotlight on a REAL element (found by its `data-tour` id), the rest of the page dimmed; under it a coach card:
 * "STEP n OF m · TAG", a title, one or two short lines in the screen's language and one in the other, dots, and
 * Skip tour / Back / Next (Finish on the last). Beside the page, a list of the steps (desktop only). The element in
 * the spotlight carries `data-walkthrough="current"` while it is, so a test (and a stylesheet) can see which it is.
 *
 * `steps` are the tour's steps that are ON this screen (the caller filters); a step whose element has gone by the
 * time it is reached shows its card in the middle, unlit, rather than stopping the tour. Escape is Skip; the arrow
 * keys are Back and Next. Nothing under the dim can be clicked while it is up (it is a modal moment), and focus
 * returns where it was afterwards.
 */
export function findTourTarget(ids: readonly string[]): HTMLElement | null {
  for (const id of ids) {
    const el = document.querySelector<HTMLElement>(`[data-tour="${CSS.escape(id)}"]`);
    if (el !== null) return el;
  }
  return null;
}

const NUM_WORDS = 10;

export function Walkthrough({ tour, steps, onEnd }: { tour: Tour; steps: readonly TourStep[]; onEnd: (how: "skip" | "finish") => void }): React.ReactElement | null {
  const { t, i18n } = useTranslation();
  const other = i18n.getFixedT((i18n.language ?? "en").startsWith("hi") ? "en" : "hi");
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [cardH, setCardH] = useState(240);
  const [vw, setVw] = useState(() => window.innerWidth);
  const [vh, setVh] = useState(() => window.innerHeight);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const step = steps[i];
  const m = steps.length;
  const last = i === m - 1;

  // The element in the spotlight: marked, brought into view, measured — and again on every scroll and resize.
  useLayoutEffect(() => {
    if (step === undefined) return undefined;
    const el = findTourTarget(step.targets);
    if (el === null) { setRect(null); return undefined; }
    el.setAttribute("data-walkthrough", "current");
    try { el.scrollIntoView({ block: "center", inline: "nearest" }); } catch { /* old engines */ }
    const measure = (): void => { setRect(el.getBoundingClientRect()); setVw(window.innerWidth); setVh(window.innerHeight); };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      el.removeAttribute("data-walkthrough");
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      ro?.disconnect();
    };
  }, [step]);

  // The card's own height decides above or below; measured after each step and each move of the spotlight.
  useLayoutEffect(() => {
    const h = cardRef.current?.offsetHeight ?? 0;
    if (h > 0 && Math.abs(h - cardH) > 2) setCardH(h);
  }, [i, rect, vw, vh, cardH]);

  // Focus: Next, on every step; back where it was at the end.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => { before?.focus?.(); };
  }, []);
  useEffect(() => { nextRef.current?.focus({ preventScroll: true }); }, [i]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onEnd("skip"); }
      else if (e.key === "ArrowRight") { e.preventDefault(); if (last) onEnd("finish"); else setI((x) => x + 1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("keydown", onKey, true); };
  }, [last, onEnd]);

  if (step === undefined) return null;

  const phone = vw <= 640;
  const W = Math.min(380, vw - 32);
  const PAD = 6;
  const hole = rect === null ? null : (() => {
    const left = Math.max(4, rect.left - PAD);
    const top = Math.max(4, rect.top - PAD);
    const right = Math.min(vw - 4, rect.right + PAD);
    const bottom = Math.min(vh - 4, rect.bottom + PAD);
    return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  })();
  // The card: under the element when it fits, else over it, else inside its top edge (a tall list); never off-screen.
  let place: "below" | "above" | "inside" | "middle" = "middle";
  let top = Math.max(16, (vh - cardH) / 2);
  let left = (vw - W) / 2;
  if (hole !== null) {
    left = Math.min(Math.max(16, hole.left - 8), vw - W - 16);
    if (hole.top + hole.height + 14 + cardH <= vh - 12) { place = "below"; top = hole.top + hole.height + 14; }
    else if (hole.top - 14 - cardH >= 12) { place = "above"; top = hole.top - 14 - cardH; }
    else { place = "inside"; top = Math.min(Math.max(16, hole.top + 16), vh - cardH - 16); }
  }
  const arrowX = hole === null ? 0 : Math.min(Math.max(18, hole.left + Math.min(hole.width / 2, 34) - left), W - 34);
  // The step list sits bottom right (the board), or bottom left when that covers less of the spotlight and the card.
  const listW = 340;
  const LIST_H = 200;
  const overlap = (x: number): number => {
    const boxes = [hole, { left, top, width: W, height: cardH }].filter((b): b is NonNullable<typeof b> => b !== null);
    return boxes.reduce((sum, b) => {
      const w = Math.max(0, Math.min(x + listW, b.left + b.width) - Math.max(x, b.left));
      const h = Math.max(0, Math.min(vh - 28, b.top + b.height) - Math.max(vh - 28 - LIST_H, b.top));
      return sum + w * h;
    }, 0);
  };
  const listLeft = overlap(28) < overlap(vw - 28 - listW);
  const n = m <= NUM_WORDS ? t(`guide.num.${String(m)}`) : String(m);

  return createPortal(
    <div className="gd-tour" data-testid="walkthrough">
      <div className="gd-shield" aria-hidden="true" />
      {hole !== null
        ? <div className="gd-hole" aria-hidden="true" style={{ left: hole.left, top: hole.top, width: hole.width, height: hole.height }} />
        : <div className="gd-dim" aria-hidden="true" />}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("guide.stepAria", { n: i + 1, m })}
        aria-describedby="gd-card-body"
        className={`gd-card ${place}`}
        style={{ left, top, width: W }}
      >
        {(place === "below" || place === "above") && <span className={`gd-arrow ${place}`} style={{ left: arrowX }} aria-hidden="true" />}
        <span className="gd-tag">{`${t("guide.step", { n: i + 1, m })} · ${t(step.tag)}`}</span>
        <strong className="gd-title">{t(step.title)}</strong>
        <span id="gd-card-body" className="gd-body">{t(step.body)}</span>
        <span className="gd-short" lang={(i18n.language ?? "en").startsWith("hi") ? "en" : "hi"}>{other(step.short)}</span>
        <span className="gd-foot">
          <span className="gd-dots" aria-hidden="true">
            {steps.map((s, k) => <i key={s.id} className={k === i ? "on" : k < i ? "done" : ""} />)}
          </span>
          <span className="gd-grow" />
          <button type="button" className="gd-skip" onClick={() => onEnd("skip")}>{t("guide.skip")}</button>
          {i > 0 && <button type="button" className="gd-back" onClick={() => setI(i - 1)}>{t("guide.back")}</button>}
          <button ref={nextRef} type="button" className="gd-next" onClick={() => { if (last) onEnd("finish"); else setI(i + 1); }}>
            {t(last ? "guide.finish" : "guide.next")}
          </button>
        </span>
      </div>
      {!phone && (
        <div className={listLeft ? "gd-list left" : "gd-list"}>
          <span className="gd-tag">{t(tour.label, { n })}</span>
          <ol aria-label={t(tour.label, { n })}>
            {steps.map((s, k) => <li key={s.id} className={k === i ? "on" : k < i ? "done" : ""}>{`${String(k + 1)}. ${t(s.title)}`}</li>)}
          </ol>
          <span className="gd-hint">{t("guide.replayHint")}</span>
        </div>
      )}
    </div>,
    document.body,
  );
}
