import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import { useI18n } from "../i18n";
import { useSession } from "../session";
import { Text } from "../text";
import { color, radius, space, type } from "../theme";
import { Band, Button, Note } from "../ui";

/**
 * #1182 HR-4 — MY HR on the phone: the web's `/me/hr` in four short cards (Job, Leave, Credentials,
 * Training), from `GET /hr/me`. A card shows only what needs the person, plus one line of state. The
 * home card (`MyHrHomeCard`) draws only when something needs them, and nothing otherwise. Types are
 * local: the app imports nothing from `packages/contracts` that pulls in zod. Few words per line.
 *
 * #1205: the screen also carries the web's "Needle-stick or splash? Report it now" card (one confirm, one
 * `POST /hr/exposures/report` with `{occurredAt: now, kind}`) and a "Health" card of the person's own due dates
 * from `GET /hr/me/health` (dates only; no card when nothing is due). Both are read on this screen only, never
 * on the home screen, so the home's sign-in reads do not change.
 */
type Cred = { credentialKey: string; name: string; validTo: string | null; status: string; daysLeft: number | null };
type Course = { courseKey: string; name: string; status: string };
export type WireMyHr = {
  linked: boolean;
  fullName?: string; staffCode?: string; designation?: string | null; departmentName?: string | null;
  leave?: { kind: string; balance: number }[];
  credentials?: Cred[];
  training?: Course[];
  warnings?: string[];
};
type T = (key: string, vars?: Record<string, string | number>) => string;
/** `GET /hr/me/health` (`HrMeHealthReply` in packages/contracts/src/hr-occhealth.ts). */
export type WireMyHealth = {
  linked: boolean;
  hepbDoseDueOn?: string | null; titreDueOn?: string | null; exposureFollowUpsDueOn?: string[]; healthCheckDueOn?: string | null;
};
const EXPOSURE_KINDS = ["needle_stick", "splash", "other"] as const;
type ExposureKind = (typeof EXPOSURE_KINDS)[number];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-01-12" reads "12 Jan" (as My leave writes its days). */
const dayMonth = (d: string): string => `${String(Number(d.slice(8, 10)))} ${MONTHS[Number(d.slice(5, 7)) - 1] ?? ""}`;

/** The Health card's lines, in the web's words and order: dose, titre, each follow-up, health check. */
export function healthLines(h: WireMyHealth | null, t: T): string[] {
  if (h === null || h.linked !== true) return [];
  const lines: string[] = [];
  if (h.hepbDoseDueOn) lines.push(t("myHr.health.hepbDose", { date: dayMonth(h.hepbDoseDueOn) }));
  if (h.titreDueOn) lines.push(t("myHr.health.titre", { date: dayMonth(h.titreDueOn) }));
  for (const d of h.exposureFollowUpsDueOn ?? []) lines.push(t("myHr.health.followUp", { date: dayMonth(d) }));
  if (h.healthCheckDueOn) lines.push(t("myHr.health.check", { date: dayMonth(h.healthCheckDueOn) }));
  return lines;
}

/** "Induction (fire safety, …)" reads "Induction". */
const shortCourse = (name: string): string => name.split(" (")[0]!.trim();

/** The lines that need the person, by card. The server's rule: credential expired or ≤ 90 days left; course due or overdue. */
export function needsOf(r: WireMyHr, t: T): { credentials: string[]; training: string[] } {
  const credentials: string[] = [];
  for (const c of r.credentials ?? []) {
    if (c.status === "expired") credentials.push(t("myHr.credExpired", { name: c.name }));
    else if (c.daysLeft !== null && c.daysLeft <= 90) credentials.push(t("myHr.credExpiring", { name: c.name, count: c.daysLeft }));
  }
  const training = (r.training ?? []).filter((c) => c.status === "overdue" || c.status === "due_soon")
    .map((c) => t(`myHr.training.${c.status}`, { name: shortCourse(c.name) }));
  return { credentials, training };
}

function useMyHr(): WireMyHr | null {
  const { call } = useSession();
  const [r, setR] = useState<WireMyHr | null>(null);
  useEffect(() => {
    let live = true;
    call<WireMyHr>("GET", "/hr/me").then((v) => { if (live) setR(v); }, () => { if (live) setR({ linked: false }); });
    return () => { live = false; };
  }, [call]);
  return r;
}

function useMyHealth(): WireMyHealth | null {
  const { call } = useSession();
  const [h, setH] = useState<WireMyHealth | null>(null);
  useEffect(() => {
    let live = true;
    call<WireMyHealth>("GET", "/hr/me/health").then((v) => { if (live) setH(v); }, () => { if (live) setH(null); });
    return () => { live = false; };
  }, [call]);
  return h;
}

/** #1205 — "Health": plain dated lines, drawn only when something is due. */
function HealthCard({ lines }: { lines: string[] }) {
  const { t } = useI18n();
  if (lines.length === 0) return null;
  return (
    <View testID="my-hr-card-health" style={{ backgroundColor: color.card, borderWidth: 1, borderColor: color.line, borderRadius: radius.lg, padding: space.md, gap: 4 }}>
      <Text style={[type.tag, { color: color.faint }]} numberOfLines={1}>{t("myHr.health.title")}</Text>
      {lines.map((l, i) => <Text key={`${l}-${String(i)}`} numberOfLines={1} style={{ fontSize: 15, fontWeight: "700", color: color.ink }}>{l}</Text>)}
    </View>
  );
}

/**
 * #1205 — the web's report card on the phone: Needle-stick / Splash / Other; one confirm; then one POST with
 * "now" and the kind (the register's, never the alert's) and nothing about the source; then what to do.
 */
function ReportExposure() {
  const { t } = useI18n();
  const { call } = useSession();
  const [asking, setAsking] = useState<ExposureKind | null>(null);
  const [state, setState] = useState<"idle" | "sending" | "done" | "failed">("idle");
  const send = (kind: ExposureKind): void => {
    if (state === "sending" || state === "done") return;
    setState("sending");
    call("POST", "/hr/exposures/report", { occurredAt: new Date().toISOString(), kind })
      .then(() => { setAsking(null); setState("done"); }, () => setState("failed"));
  };
  return (
    <View testID="my-hr-exposure" style={{ backgroundColor: color.card, borderWidth: 1, borderColor: color.red, borderRadius: radius.lg, padding: space.md, gap: space.sm }}>
      <Text style={{ fontSize: 15, fontWeight: "700", color: color.ink }}>{t("myHr.exposure.title")}</Text>
      {state === "done" && <Note tone="bad" testID="my-hr-exposure-done">{t("myHr.exposure.done")}</Note>}
      {state !== "done" && asking === null && (
        <View style={{ flexDirection: "row", gap: space.sm }}>
          {EXPOSURE_KINDS.map((k) => (
            <View key={k} style={{ flex: 1 }}>
              <Button testID={`my-hr-exposure-report-${k}`} label={t(`myHr.exposure.kind.${k}`)} onPress={() => setAsking(k)} />
            </View>
          ))}
        </View>
      )}
      {state !== "done" && asking !== null && (
        <>
          <Text style={{ fontSize: 14, color: color.ink }}>{t("myHr.exposure.confirm")}</Text>
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <View style={{ flex: 1 }}>
              <Button testID="my-hr-exposure-confirm" label={t("myHr.exposure.yes")} busy={state === "sending"} onPress={() => send(asking)} />
            </View>
            <View style={{ flex: 1 }}>
              <Button testID="my-hr-exposure-cancel" kind="secondary" label={t("myHr.exposure.no")} disabled={state === "sending"}
                onPress={() => { setAsking(null); setState("idle"); }} />
            </View>
          </View>
        </>
      )}
      {state === "failed" && <Note tone="bad" testID="my-hr-exposure-failed">{t("myHr.exposure.failed")}</Note>}
    </View>
  );
}

function Card({ id, title, lines, state }: { id: string; title: string; lines: string[]; state: string }) {
  return (
    <View testID={`my-hr-card-${id}`} style={{ backgroundColor: color.card, borderWidth: 1, borderColor: lines.length > 0 ? color.red : color.line, borderRadius: radius.lg, padding: space.md, gap: 4 }}>
      <Text style={[type.tag, { color: color.faint }]} numberOfLines={1}>{title}</Text>
      {lines.map((l) => <Text key={l} numberOfLines={1} style={{ fontSize: 15, fontWeight: "700", color: color.red }}>{l}</Text>)}
      {lines.length === 0 && <Text numberOfLines={1} style={{ fontSize: 14, color: color.ink }}>{state}</Text>}
    </View>
  );
}

export function MyHrScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const r = useMyHr();
  const health = useMyHealth();
  const needs = r === null || !r.linked ? null : needsOf(r, t);
  const leave = (r?.leave ?? []).map((b) => `${b.kind} ${String(b.balance)}`).join(" · ");
  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <Band right={<Button kind="secondary" label={t("myHr.back")} onPress={() => router.back()} testID="my-hr-back" />} />
      <ScrollView testID="my-hr" contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl, gap: space.md }}>
        <Text style={[type.title, { color: color.ink }]} numberOfLines={1}>{t("myHr.title")}</Text>
        {r !== null && !r.linked && <Note tone="info" testID="my-hr-unlinked">{t("myHr.unlinked")}</Note>}
        {r !== null && r.linked && needs !== null && (
          <>
            <ReportExposure />
            <HealthCard lines={healthLines(health, t)} />
            <Card id="job" title={t("myHr.job")} lines={[]}
              state={[r.designation, r.departmentName].filter((x) => x !== null && x !== undefined && x !== "").join(" · ") || (r.staffCode ?? "")} />
            <Card id="leave" title={t("myHr.leave")} lines={[]} state={leave === "" ? t("myHr.noLeaveShort") : leave} />
            <Card id="credentials" title={t("myHr.credentials")} lines={needs.credentials}
              state={(r.credentials ?? []).length === 0 ? t("myHr.noneShort") : t("myHr.allValid")} />
            <Card id="training" title={t("myHr.trainingTitle")} lines={needs.training}
              state={(r.training ?? []).length === 0 ? t("myHr.noneShort") : t("myHr.allDone")} />
            <Text style={[type.small, { color: color.faint }]} numberOfLines={2}>{t("myHr.askOnWeb")}</Text>
          </>
        )}
      </ScrollView>
    </View>
  );
}

/** The home screen's card: drawn only when something needs the person. A tap opens My HR. */
export function MyHrHomeCard() {
  const { t } = useI18n();
  const router = useRouter();
  const r = useMyHr();
  if (r === null || !r.linked) return null;
  const needs = needsOf(r, t);
  const lines = [...needs.credentials, ...needs.training];
  if (lines.length === 0) return null;
  return (
    <Pressable testID="home-my-hr" accessibilityRole="button" onPress={() => router.push("/my-hr")}
      style={{ backgroundColor: color.card, borderWidth: 1, borderColor: color.red, borderRadius: radius.lg, padding: space.md, gap: 4 }}>
      <Text style={[type.tag, { color: color.faint }]} numberOfLines={1}>{t("myHr.title")}</Text>
      {lines.slice(0, 3).map((l) => <Text key={l} numberOfLines={1} style={{ fontSize: 15, fontWeight: "700", color: color.red }}>{l}</Text>)}
      {lines.length > 3 && <Text numberOfLines={1} style={[type.small, { color: color.dim }]}>{t("myHr.more", { count: lines.length - 3 })}</Text>}
    </Pressable>
  );
}
