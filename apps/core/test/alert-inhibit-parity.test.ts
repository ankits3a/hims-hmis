import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * A dead metrics database must read as ONE alert, not as every scheduled job "never started".
 *
 * `HmisSchedulerJobMissing` is built from `absent()` over each job's heartbeat series. Those series
 * come from postgres-exporter reading `scheduler_heartbeats`. When the exporter cannot reach the
 * database (`pg_up == 0`) or is itself down (`up{job="postgres"} == 0`), every heartbeat series
 * vanishes and the rule fires once per job — twenty-six critical mails that all say "this job has
 * never started", none of which is true, and none of which names the real fault. That is what the
 * old production box sent for two months after production moved off it.
 *
 * The fix has two halves in two files, and this test pins the seam between them:
 *   1. `alerts-meta.yml` defines `HmisMetricsDatabaseUnreachable` on `pg_up` and the exporter's `up`.
 *   2. `alertmanager.yml.tpl` inhibits `HmisSchedulerJobMissing` while that alert fires.
 * Rename the alert in one file and not the other and the inhibit silently matches nothing; this
 * test fails instead.
 *
 * Every parser below THROWS on a shape it does not recognise, so it cannot pass vacuously.
 */
const REPO_ROOT = resolve(__dirname, "..", "..", "..");
const PROM_DIR = resolve(REPO_ROOT, "docker", "prod", "prometheus");
const AM_TPL = resolve(REPO_ROOT, "docker", "prod", "alertmanager", "alertmanager.yml.tpl");
const SOURCE = "HmisMetricsDatabaseUnreachable";

/** Every `- alert: Name` across every alerts*.yml rule file, mapped to the rule's own text. */
function definedAlerts(): Map<string, string> {
  const files = readdirSync(PROM_DIR).filter((f) => /^alerts.*\.yml$/.test(f));
  if (files.length === 0) throw new Error("docker/prod/prometheus: no alerts*.yml — this parser is stale");
  const rules = new Map<string, string>();
  for (const file of files) {
    const text = readFileSync(resolve(PROM_DIR, file), "utf8");
    const parts = text.split(/^\s*- alert:\s*/m).slice(1);
    for (const part of parts) {
      const name = /^([A-Za-z0-9_]+)/.exec(part)?.[1];
      if (name === undefined) throw new Error(`${file}: an \`- alert:\` with no name — this parser is stale`);
      rules.set(name, part);
    }
  }
  if (rules.size === 0) throw new Error("alerts*.yml: no `- alert:` rule found — this parser is stale");
  return rules;
}

type Inhibit = { source: string[]; target: string[] };

/** The `inhibit_rules:` block of the Alertmanager template, as matcher lines per rule. */
function inhibitRules(): Inhibit[] {
  const text = readFileSync(AM_TPL, "utf8");
  const start = text.search(/^inhibit_rules:\s*$/m);
  if (start < 0) throw new Error("alertmanager.yml.tpl: no top-level `inhibit_rules:` key");
  const rest = text.slice(start).split("\n").slice(1);
  const end = rest.findIndex((line) => /^\S/.test(line) && !line.startsWith("#"));
  const block = (end < 0 ? rest : rest.slice(0, end)).filter((l) => !/^\s*#/.test(l));
  const rules: Inhibit[] = [];
  let current: Inhibit | null = null;
  let leg: "source" | "target" | null = null;
  for (const line of block) {
    if (/^\s*-\s+(source|target)_matchers:/.test(line)) {
      current = { source: [], target: [] };
      rules.push(current);
    }
    const legMatch = /(source|target)_matchers:/.exec(line);
    if (legMatch) {
      leg = legMatch[1] as "source" | "target";
      continue;
    }
    const matcher = /^\s*-\s+(.+?)\s*$/.exec(line)?.[1];
    if (matcher !== undefined && current !== null && leg !== null) current[leg].push(matcher.replace(/^"|"$/g, ""));
  }
  if (rules.length === 0) throw new Error("alertmanager.yml.tpl: `inhibit_rules:` holds no rule — this parser is stale");
  return rules;
}

describe("a dead metrics database reads as one alert, not as every job missing", () => {
  it(`alerts*.yml defines ${SOURCE} on pg_up and on the exporter's own up series`, () => {
    const rule = definedAlerts().get(SOURCE);
    expect(rule).toBeDefined();
    expect(rule).toMatch(/pg_up\s*==\s*0/);
    expect(rule).toMatch(/up\{job="postgres"\}\s*==\s*0/);
    expect(rule).toMatch(/severity:\s*critical/);
  });

  it(`alertmanager.yml.tpl inhibits HmisSchedulerJobMissing while ${SOURCE} fires`, () => {
    const rules = inhibitRules();
    const ours = rules.find((r) => r.source.includes(`alertname = ${SOURCE}`));
    expect(ours).toBeDefined();
    expect(ours?.target).toEqual(["alertname = HmisSchedulerJobMissing"]);
  });

  it("every inhibit names alerts that some rule file defines", () => {
    const defined = definedAlerts();
    const named = inhibitRules()
      .flatMap((r) => [...r.source, ...r.target])
      .map((m) => /^alertname\s*=\s*([A-Za-z0-9_]+)$/.exec(m)?.[1])
      .filter((n): n is string => n !== undefined);
    expect(named.length).toBeGreaterThan(0);
    for (const name of named) expect(defined.has(name)).toBe(true);
  });
});
