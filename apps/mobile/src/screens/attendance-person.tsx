import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import { NetworkError } from "../api";
import { attendanceApi, type FullDay, type MarkView, type PersonRange, type SelfDay, type SelfMark } from "../attendance/api";
import { MARK_COLOR, MarkLine } from "../attendance/mark-button";
import { WORD_TONE, clampToToday, countWords, dayNotes, isLateDay, managerDay, monthDays, monthOf, weekOf, type SelfWord } from "../attendance/rules";
import {
  BackBand, Chips, Counts, MonthGrid, PeriodNav, TONE, ToneTag, WeekList, canStepForward, noteLabel, ownCell, periodTitle, step, wordText, type DayCell, type ViewKind,
} from "../attendance/views";
import { istDay } from "../doctor/rules";
import { useI18n } from "../i18n";
import { useSession } from "../session";
import { Text } from "../text";
import { color, radius, space, type } from "../theme";
import { Band, MONO, Note } from "../ui";

/**
 * ═══ ONE PERSON, FOR A MANAGER (board frame 5) ═══
 *
 * The same Day | Week | Month as "My attendance", with the machine's full detail: first in, last out,
 * hours, and "Late". The server decides who may open whom (the owner, the Superintendent, the
 * Committee; a head for their own team) — and when it answers with the words-only shape instead
 * (somebody opening their own pin without the right to see everything), this screen draws words.
 *
 * #1175 — a YEAR view for a manager (twelve monthly totals, from one read of up to 366 days), and the
 * minutes late and early beside the times. A manager never reads "Partial" (ruling 4): a short day shows
 * its minutes or "One punch". #1229: nor does the words-only shape — its days carry the same minutes, still
 * with no time.
 *
 * APP MARKS (decision 0061) show on the day, beside the machine's in / out: a manager sees each with
 * its time, place and metres; the words-only shape shows them as words. They never change the word.
 */
export function AttendancePerson({ pin, name, nowMs = Date.now }: { pin: string; name?: string; nowMs?: () => number }) {
  const { t } = useI18n();
  const router = useRouter();
  const { state, call } = useSession();
  const today = useMemo(() => istDay(new Date(nowMs()).toISOString()), [nowMs]);
  const [view, setView] = useState<ViewKind | "year">("month");
  const [anchor, setAnchor] = useState(today);
  const [got, setGot] = useState<PersonRange | null>(null);
  const [failed, setFailed] = useState<"offline" | "refused" | null>(null);
  const range = useMemo(() => {
    if (view === "year") return { dates: [] as string[], read: clampToToday(`${anchor.slice(0, 4)}-01-01`, `${anchor.slice(0, 4)}-12-31`, today) };
    const dates = view === "day" ? [anchor] : view === "week" ? weekOf(anchor) : monthDays(monthOf(anchor));
    return { dates, read: clampToToday(dates[0]!, dates[dates.length - 1]!, today) };
  }, [view, anchor, today]);
  const load = useCallback(async () => {
    if (range.read === null) return;
    try { setGot(await attendanceApi(call).person(pin, range.read.from, range.read.to)); setFailed(null); }
    catch (e) { setFailed(e instanceof NetworkError ? "offline" : "refused"); }
  }, [call, pin, range]);
  useEffect(() => { void load(); }, [load]);
  if (state.status !== "signedIn") return null;

  const full = got !== null && got.detail === "full";
  const fullBy = new Map<string, FullDay>(full ? (got.days as FullDay[]).map((d) => [d.date, d] as const) : []);
  const selfBy = new Map<string, SelfDay>(got !== null && !full ? (got.days as SelfDay[]).map((d) => [d.date, d] as const) : []);
  const cells: DayCell[] = range.dates.map((date) => {
    if (date > today) return { date, word: null };
    const f = fullBy.get(date);
    if (f !== undefined) {
      const m = managerDay(f.status, f.firstIn !== null);
      const notes = dayNotes({ word: m.word, status: f.status, lateMinutes: f.lateMinutes ?? null, earlyMinutes: f.earlyMinutes ?? null, lateKnown: f.lateKnown }).map((n) => noteLabel(t, n));
      // #1229 D8: within the grace is not late, even when the machine said so.
      return { date, word: m.word, late: isLateDay({ status: f.status, lateMinutes: f.lateMinutes, lateKnown: f.lateKnown }), onePunch: m.onePunch, notes, time: f.firstIn === null ? null : `${f.firstIn}${f.lastOut === null ? "" : `–${f.lastOut}`}` };
    }
    return ownCell(t, date, selfBy.get(date));
  });
  const counts = countWords(cells.flatMap((c) => (c.word === null ? [] : [c.word])));
  const late = cells.filter((c) => c.late === true).length;
  const pick = (c: DayCell): void => { setAnchor(c.date); setView("day"); };
  const yearStep = (by: -1 | 1): string => `${String(Number(anchor.slice(0, 4)) + by)}-01-01`;
  const day = view === "day" ? fullBy.get(anchor) ?? null : null;
  const dayCell = view === "day" ? cells[0] ?? null : null;
  const word: SelfWord | null = dayCell?.word ?? null;
  const person = got?.person ?? null;
  const dayMarks = view === "day" ? ((got?.marks ?? []) as (SelfMark | MarkView)[]).filter((m) => m.date === anchor) : [];

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <BackBand t={t} onBack={() => router.back()} Band={Band} />
      <ScrollView testID="attendance-person" contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl, gap: space.md }}>
        <View>
          <Text testID="att-person-name" numberOfLines={1} style={[type.title, { color: color.ink }]}>{person?.name ?? name ?? ""}</Text>
          {person !== null && <Text numberOfLines={1} style={[type.small, { color: color.dim }]}>{[person.post, person.dept].filter((x) => x !== null && x !== "").join(" · ")}</Text>}
        </View>
        <Chips testID="att-view" value={view} onChange={setView} items={[
          { key: "day", label: t("attendance.view.day") }, { key: "week", label: t("attendance.view.week") }, { key: "month", label: t("attendance.view.month") },
          ...(full || view === "year" ? [{ key: "year" as const, label: t("attendance.view.year") }] : []),
        ]} />
        {view === "year"
          ? <PeriodNav t={t} title={anchor.slice(0, 4)} onPrev={() => setAnchor(yearStep(-1))} onNext={() => setAnchor(yearStep(1))} canNext={yearStep(1) <= today} />
          : <PeriodNav t={t} title={periodTitle(t, view, anchor)} onPrev={() => setAnchor(step(view, anchor, -1))} onNext={() => setAnchor(step(view, anchor, 1))} canNext={canStepForward(view, anchor, today)} />}
        {failed !== null && <Note tone="warn" testID="att-failed">{t(failed === "offline" ? "attendance.offline" : "attendance.cannotRead")}</Note>}
        {got !== null && view === "year" && full && (
          <YearList t={t} year={anchor.slice(0, 4)} days={got.days as FullDay[]} today={today} onPick={(month) => { setAnchor(`${month}-01`); setView("month"); }} />
        )}
        {got !== null && view !== "day" && view !== "year" && (
          <Counts items={[
            { key: "present", label: t("attendance.word.present"), value: t("attendance.of", { n: counts.present, of: counts.days }), tone: "green", wide: true },
            ...(full ? [{ key: "late", label: t("attendance.manage.late"), value: String(late), tone: "amber" as const }] : []),
            { key: "partial", label: t("attendance.manage.short"), value: String(counts.partial), tone: "amber" },
            { key: "absent", label: t("attendance.word.absent"), value: String(counts.absent), tone: "red" },
            { key: "leave", label: t("attendance.word.leave"), value: String(counts.leave), tone: "blue" },
          ]} />
        )}
        {got !== null && view === "week" && <WeekList t={t} cells={cells} today={today} onPick={pick} />}
        {got !== null && view === "month" && <MonthGrid t={t} month={monthOf(anchor)} cells={cells} today={today} onPick={pick} />}
        {got !== null && view === "day" && (
          <View testID="att-day" style={{ backgroundColor: color.card, borderWidth: 1, borderColor: color.line, borderRadius: radius.lg, padding: space.lg, gap: space.md }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <Text testID="att-day-word" numberOfLines={1} style={{ flex: 1, fontSize: 24, fontWeight: "700", color: word === null ? color.faint : TONE[WORD_TONE[word]].fg }}>
                {word === null ? t("attendance.noRecord") : wordText(t, word)}
              </Text>
              {dayCell?.notes === undefined && dayCell?.late === true && <ToneTag label={t("attendance.manage.late")} tone="amber" />}
              {dayCell?.notes === undefined && dayCell?.onePunch === true && <ToneTag label={t("attendance.manage.onePunch")} tone="warn" />}
              {dayCell?.notes?.map((n, k) => <ToneTag key={String(k)} label={n} tone="amber" />)}
            </View>
            {day !== null && (
              <View testID="att-day-times" style={{ gap: 6 }}>
                {([["in", day.firstIn], ["out", day.lastOut], ["hours", day.hoursWorked === null ? null : t("attendance.hoursValue", { n: day.hoursWorked })]] as const).map(([k, v]) => (
                  <View key={k} style={{ flexDirection: "row", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: color.line2, paddingTop: 6 }}>
                    <Text numberOfLines={1} style={[type.small, { color: color.dim }]}>{t(`attendance.${k}`)}</Text>
                    <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 14, fontWeight: "700", color: color.ink }}>{v ?? "—"}</Text>
                  </View>
                ))}
              </View>
            )}
            {dayMarks.length > 0 && (
              <View testID="att-day-marks" style={{ gap: 4 }}>
                <Text numberOfLines={1} style={[type.tag, { color: color.faint }]}>{t("attendance.mark.appMarks")}</Text>
                {dayMarks.map((m, i) => ("time" in m
                  ? <View key={String(i)} testID={`att-day-mark-${String(i)}`} style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm }}>
                      <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 13, fontWeight: "700", color: color.ink }}>{`${m.time} ${t(`attendance.${m.kind}`)}`}</Text>
                      <Text numberOfLines={1} style={[type.small, { flex: 1, fontWeight: "600", color: MARK_COLOR[m.place] }]}>{t(`attendance.mark.place.${m.place}`)}</Text>
                      {m.distanceM !== null && <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 13, color: color.dim }}>{t("attendance.mark.metres", { n: m.distanceM })}</Text>}
                    </View>
                  : <MarkLine key={String(i)} t={t} mark={m} testID={`att-day-mark-${String(i)}`} />))}
              </View>
            )}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

/** #1175 — twelve months of one person's year: present of recorded days, late days, short days, absent, leave. */
function YearList({ t, year, days, today, onPick }: { t: ReturnType<typeof useI18n>["t"]; year: string; days: readonly FullDay[]; today: string; onPick: (month: string) => void }) {
  return (
    <View testID="att-year" style={{ backgroundColor: color.card, borderWidth: 1, borderColor: color.line, borderRadius: radius.lg, paddingHorizontal: space.md }}>
      {Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`).map((month, i) => {
        const inMonth = days.filter((d) => d.date.startsWith(month));
        const words = inMonth.map((d) => managerDay(d.status, d.firstIn !== null).word);
        const c = countWords(words);
        const late = inMonth.filter((d) => isLateDay({ status: d.status, lateMinutes: d.lateMinutes, lateKnown: d.lateKnown })).length;
        const started = `${month}-01` <= today;
        return (
          <Pressable key={month} testID={`att-year-${month}`} accessibilityRole="button" disabled={!started} onPress={() => onPick(month)}
            style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: space.sm, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: color.line2 }}>
            <Text numberOfLines={1} style={{ width: 92, fontSize: 14, fontWeight: "600", color: started ? color.ink : color.faint }}>{t(`attendance.month.${month.slice(5, 7)}`)}</Text>
            {started && inMonth.length > 0 ? (
              <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 13, color: TONE.green.fg }}>{`${t("attendance.of", { n: c.present, of: words.length })} ${t("attendance.word.present")}`}</Text>
                {late > 0 && <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 13, color: TONE.amber.fg }}>{`${String(late)} ${t("attendance.manage.late")}`}</Text>}
                {c.partial > 0 && <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 13, color: TONE.amber.fg }}>{`${String(c.partial)} ${t("attendance.manage.short")}`}</Text>}
                {c.absent > 0 && <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 13, color: TONE.red.fg }}>{`${String(c.absent)} ${t("attendance.word.absent")}`}</Text>}
                {c.leave > 0 && <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 13, color: TONE.blue.fg }}>{`${String(c.leave)} ${t("attendance.word.leave")}`}</Text>}
              </View>
            ) : <Text numberOfLines={1} style={{ flex: 1, color: color.faint }}>—</Text>}
          </Pressable>
        );
      })}
    </View>
  );
}
