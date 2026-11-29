import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { fetchPickupBoard } from "../lib/pharmacy-api";
import { fmtIst } from "../lib/format";
import { useIstClock } from "../components/station/station-shell";
import { Button } from "@/components/ui/button";
import type { PickupColumn, PickupToken } from "@hmis/contracts";

/**
 * SPEC #1068 — **THE PHARMACY PICKUP BOARD**, the TV in the waiting area. Two columns of tokens: Being prepared (a
 * pharmacist has the ticket) and Ready, come to the counter (picked or billed). Hand-over or cancel takes a token off.
 *
 * It follows the OPD board's rules (`opd-display.tsx`): a full-screen page behind its own permission
 * (`pharmacy.display.read`, held by the kiosk `display` account); every caption written in BOTH languages at once (a
 * hall TV has no per-viewer language); nothing a patient could be known by — the wire (`pickupBoardSchema`) carries
 * digits and two flags, so a name cannot render here by accident. A token is today's OPD token, or `P` and the last
 * four digits of the ticket's P-number when the ticket has no token today (a paper prescription, a balance ticket).
 *
 * THE START GATE: browsers refuse speech without a gesture, so nothing is read until Start is clicked once. After it,
 * the board polls every 15 s, and a token that turns Ready is spoken ONCE, Hindi then English. The first answer after
 * Start is what the hall already sees and is not spoken; a token is spoken again only if it leaves Ready and returns.
 * A token beyond the 24 shown is spoken when it comes into view.
 *
 * OFFLINE: a poll that fails says "Board offline" with the time of the last good answer, and greys the tokens it last
 * had — never shown as current.
 */
const POLL_MS = 15_000;

const keyOf = (t: PickupToken): string => `${t.source}:${t.token}`;
/** What is said aloud and printed beside the digits: a P-number is "P 0004", a token is its number. */
const spokenOf = (t: PickupToken): string => (t.source === "dispense_no" ? `P ${t.token}` : t.token);

/**
 * jsdom (and some browsers under policy) ship no `speechSynthesis` — an absent property, so the guard is an `in`
 * check. Cancels what is pending, then queues Hindi before English for each token, oldest first.
 */
function announce(tokens: readonly PickupToken[], hi: (k: string, o?: Record<string, unknown>) => string, en: (k: string, o?: Record<string, unknown>) => string): void {
  if (tokens.length === 0 || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  for (const t of tokens) {
    const h = new SpeechSynthesisUtterance(hi("pharmacyDisplay.announceHi", { token: spokenOf(t) }));
    h.lang = "hi-IN";
    const e = new SpeechSynthesisUtterance(en("pharmacyDisplay.announceEn", { token: spokenOf(t) }));
    e.lang = "en-IN";
    window.speechSynthesis.speak(h);
    window.speechSynthesis.speak(e);
  }
}

/**
 * Readable at 5 m: on a 43-55" TV at 1366 px the digits are about 80 px while a column holds up to 8 tokens, and step
 * down so that 24 still fit one screen. A P-number's four digits are drawn at 0.72 of that, to fit the same cell: the
 * cells keep their order (oldest first) with no holes.
 */
function density(n: number): { font: string; cell: string } {
  if (n <= 8) return { font: "clamp(2.75rem, 5.8vw, 8rem)", cell: "max(7rem, 11vw)" };
  if (n <= 15) return { font: "clamp(2.5rem, 4.6vw, 6.5rem)", cell: "max(6rem, 8.8vw)" };
  return { font: "clamp(2.25rem, 3.4vw, 5rem)", cell: "max(5.5rem, 7vw)" };
}

function Column({ kind, column }: { kind: "preparing" | "ready"; column: PickupColumn | undefined }): React.ReactElement {
  const { i18n } = useTranslation();
  const tEn = i18n.getFixedT("en");
  const tHi = i18n.getFixedT("hi");
  const ready = kind === "ready";
  const tokens = column?.tokens ?? [];
  const more = column?.more ?? 0;
  const size = density(tokens.length);
  return (
    <section
      data-testid={`pickup-${kind}`}
      className={`flex min-w-0 flex-col gap-4 rounded-2xl border p-4 sm:p-6 ${ready ? "border-emerald-500/60 bg-emerald-950/40" : "border-neutral-700 bg-neutral-900"}`}
    >
      <h2 className="m-0 leading-tight">
        <span className={`block text-2xl font-bold sm:text-4xl ${ready ? "text-emerald-300" : "text-amber-200"}`}>{tEn(`pharmacyDisplay.${kind}`)}</span>
        <span lang="hi" className="block text-xl sm:text-3xl">{tHi(`pharmacyDisplay.${kind}`)}</span>
      </h2>
      {tokens.length === 0
        ? <div className="text-6xl font-black text-neutral-600">—</div>
        : (
          <ul className="m-0 grid list-none gap-3 p-0" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${size.cell}), 1fr))` }}>
            {tokens.map((t) => (
              <li
                key={keyOf(t)}
                className={`flex flex-col items-center justify-center rounded-xl px-2 py-2 ${ready ? "bg-emerald-600 text-white" : "border-2 border-amber-300/70 bg-neutral-800 text-white"}`}
              >
                <span className="flex items-baseline gap-1 font-black leading-none tabular-nums" style={{ fontSize: size.font }}>
                  {t.source === "dispense_no"
                    ? <span className="flex items-baseline gap-1" style={{ fontSize: "0.72em" }}><span className="text-[0.5em] font-bold opacity-80">P</span><span>{t.token}</span></span>
                    : <span>{t.token}</span>}
                </span>
                {ready && t.balance && (
                  <span className="mt-1 flex flex-col items-center rounded bg-white/90 px-2 py-0.5 text-xs font-semibold leading-tight text-emerald-900 sm:text-sm">
                    <span>{tEn("pharmacyDisplay.balance")}</span>
                    <span lang="hi">{tHi("pharmacyDisplay.balance")}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      {more > 0 && (
        <div className="text-2xl font-semibold text-neutral-300" data-testid={`pickup-${kind}-more`}>
          {tEn("pharmacyDisplay.more", { n: more })} · <span lang="hi">{tHi("pharmacyDisplay.more", { n: more })}</span>
        </div>
      )}
    </section>
  );
}

/** Mounted only after Start. Owns the poll and the voice. */
function PickupBoardView(): React.ReactElement {
  const { i18n } = useTranslation();
  const tEn = i18n.getFixedT("en");
  const tHi = i18n.getFixedT("hi");
  const q = useQuery({
    queryKey: ["pharmacy", "display"],
    queryFn: fetchPickupBoard,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: true,
    retry: false,
  });

  const readyBefore = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (q.data === undefined) return;
    const ready = q.data.ready.tokens;
    const before = readyBefore.current;
    readyBefore.current = new Set(ready.map(keyOf));
    if (before !== null) announce(ready.filter((t) => !before.has(keyOf(t))), i18n.getFixedT("hi"), i18n.getFixedT("en"));
  }, [q.data, i18n]);

  const stale = q.isError;
  const last = q.dataUpdatedAt > 0 ? fmtIst(new Date(q.dataUpdatedAt).toISOString()) : "—";
  return (
    <div className="flex flex-1 flex-col gap-4 p-4 sm:p-6">
      {stale && (
        <div role="alert" className="flex flex-wrap items-baseline gap-x-6 gap-y-1 rounded-xl bg-red-700 px-4 py-3 text-xl font-semibold sm:text-2xl">
          <span>{tEn("pharmacyDisplay.offline")} · <span lang="hi">{tHi("pharmacyDisplay.offline")}</span></span>
          <span className="font-normal">
            {tEn("pharmacyDisplay.lastUpdate")} · <span lang="hi">{tHi("pharmacyDisplay.lastUpdate")}</span> <b className="tabular-nums">{last}</b>
          </span>
        </div>
      )}
      <div
        data-testid="pickup-board"
        data-stale={stale ? "true" : "false"}
        className={`grid flex-1 gap-4 lg:grid-cols-2 ${stale ? "opacity-40 grayscale" : ""}`}
      >
        <Column kind="preparing" column={q.data?.preparing} />
        <Column kind="ready" column={q.data?.ready} />
      </div>
    </div>
  );
}

export function PharmacyDisplay(): React.ReactElement {
  const { i18n } = useTranslation();
  const tEn = i18n.getFixedT("en");
  const tHi = i18n.getFixedT("hi");
  const clock = useIstClock();
  const [started, setStarted] = useState(false);
  return (
    <div className="flex min-h-screen flex-col overflow-x-hidden bg-neutral-950 text-white" data-testid="pharmacy-display">
      <header className="flex flex-wrap items-baseline justify-between gap-3 border-b border-neutral-800 px-4 py-3 sm:px-6">
        <h1 className="m-0 text-2xl font-bold sm:text-4xl">
          {tEn("pharmacyDisplay.title")} · <span lang="hi">{tHi("pharmacyDisplay.title")}</span>
        </h1>
        <time className="text-2xl tabular-nums sm:text-4xl">{clock}</time>
      </header>
      {started ? <PickupBoardView /> : (
        <div className="flex flex-1 items-center justify-center p-6">
          <Button type="button" size="lg" className="px-12 py-8 text-3xl" onClick={() => setStarted(true)}>
            {tHi("pharmacyDisplay.start")} / {tEn("pharmacyDisplay.start")}
          </Button>
        </div>
      )}
    </div>
  );
}
