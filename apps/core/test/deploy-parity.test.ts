import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { backupDrillRehearsed } from "../src/kernel/retention/events";

/**
 * Plan 11d / D8 — `deploy.sh`'s two hand-maintained lists become ONE tested invariant.
 *
 * §2.77 has three specimens, all the same shape: a config file was installed for a service and the
 * service was never restarted, so the file was correct on disk, correct INSIDE the container (the
 * mounts are directories), and NOT BEING SERVED. Grafana and Prometheus ran on empty config for 35
 * minutes in Plan 11a; postgres-exporter served no `hmis_backup_last_drill_pass_age_seconds` after
 * Plan 11c, which left the backup-drill watcher D11 exists to provide INERT — a watcher that
 * cannot fire is indistinguishable from a system that is fine.
 *
 * The rule that was earned was written into a source comment above the loop at `deploy.sh:437`:
 *
 *     "every service whose config directory step 2 installs must appear in this loop"
 *
 * §3.46 is the ledger entry that says a hand-off written in a source comment reaches nobody. This
 * file is that comment promoted to an executable invariant, plus its rule-file twin (MINOR 6):
 * `prometheus.yml`'s `rule_files`, the rule files on disk, and `deploy.sh`'s installs are ONE set,
 * and a rule file that is loaded but never installed evaluates nothing while `deploy.sh` exits 0.
 *
 * §2.49 — THIS TEST CAN PASS VACUOUSLY AND MUST NOT: two parsers that both return [] agree with
 * each other forever. Three things prevent it, exactly as `caddyfile-parity.test.ts` does it.
 * EVERY parser below THROWS rather than returns empty on a shape it does not recognise; the census
 * block pins all six counts BEFORE anything is compared; and every leg parses SHIPPED BYTES —
 * `docker/prod/deploy.sh`, `docker/prod/docker-compose.prod.yml` and
 * `docker/prod/prometheus/prometheus.yml` read from disk — never a TypeScript restatement of them,
 * which would be a fourth copy of the fact rather than a check on the first three.
 *
 * The counts are deliberate friction. Adding a service with a config directory, or a rule file,
 * edits three places in one commit — and the number here is the third one.
 *
 * WHY THE SERVICE LIST COMES FROM THE COMPOSE FILE AND NOT FROM `deploy.sh`: the script reads
 * `compose config --services` at `:453`, which a jest test cannot run. The compose file is the
 * same fact one step earlier.
 *
 * WHY "POPULATES" AND NOT "INSTALLS" — measured at compile, and it is load-bearing. `install -D`
 * also targets `$DEPLOY_DIR/pgbackrest/` and `$DEPLOY_DIR/drill/`, NEITHER of which is a compose
 * service; and `alertmanager`'s config is RENDERED from `.env.smtp` rather than installed (it
 * carries an SMTP password and is never committed), so a parser keyed on `install -D` would miss
 * it and read the loop's own `alertmanager` entry as an extra. The property that closes exactly is
 * "step 2 writes a file under `$DEPLOY_DIR/<dir>/`", whichever command writes it.
 */
const REPO_ROOT = resolve(__dirname, "..", "..", "..");
const DEPLOY_SH = resolve(REPO_ROOT, "docker", "prod", "deploy.sh");
const DRILL_SH = resolve(REPO_ROOT, "docker", "prod", "drill", "restore-drill.sh");
const UAT_COMPOSE = resolve(REPO_ROOT, "docker", "prod", "docker-compose.uat.yml");
const UAT_CADDYFILE = resolve(REPO_ROOT, "docker", "prod", "Caddyfile.uat");
const UAT_RESET_SH = resolve(REPO_ROOT, "docker", "prod", "uat-reset.sh");
const ENV_EXAMPLE = resolve(REPO_ROOT, "docker", "prod", ".env.prod.example");
const COMPOSE_YML = resolve(REPO_ROOT, "docker", "prod", "docker-compose.prod.yml");
const PROMETHEUS_DIR = resolve(REPO_ROOT, "docker", "prod", "prometheus");
const PROMETHEUS_YML = resolve(PROMETHEUS_DIR, "prometheus.yml");

/**
 * The one declared exception to leg 1, and its reason. `caddy` gets an explicit
 * `caddy reload --config …` at `deploy.sh:391`, which is strictly stronger than a container
 * restart: it re-reads the config with no dropped connection at all. An exemption is only honest
 * if the thing it exempts is real, so the leg below asserts BOTH that caddy is genuinely a
 * populated service AND that the reload it is exempted for is actually in the script.
 */
const RESTART_EXEMPT = new Map<string, string>([
  ["caddy", "gets an explicit `caddy reload` at deploy.sh:391, which is stronger than a restart"],
]);

/** `prometheus.yml` is Prometheus's CONFIG file, not one of its rule files. */
const PROMETHEUS_CONFIG_BASENAME = "prometheus.yml";

/** Every service `docker-compose.prod.yml` declares, sorted. Throws if the block is unreadable. */
function composeServices(source: string): string[] {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => /^services:[ \t]*$/.test(line));
  if (start < 0) {
    throw new Error("docker-compose.prod.yml: no top-level `services:` key — this parser is stale");
  }
  const services: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^[A-Za-z_]/.test(line)) break; // the next top-level key ends the services block
    const match = /^ {2}([a-z][a-z0-9_-]*):[ \t]*$/.exec(line);
    const name = match?.[1];
    if (name !== undefined) services.push(name);
  }
  if (services.length === 0) {
    throw new Error("docker-compose.prod.yml: the `services:` block declares nothing — stale parser");
  }
  return services.sort();
}

/** `deploy.sh`'s step 2 block, verbatim. Throws if the step markers have moved or been renamed. */
function stepTwoBlock(source: string): string {
  const start = source.indexOf('step "2/8');
  const end = source.indexOf('step "3/8');
  if (start < 0 || end < 0 || end <= start) {
    throw new Error('deploy.sh: could not bracket step "2/8" … step "3/8" — this parser is stale');
  }
  return source.slice(start, end);
}

/** Logical shell lines: backslash-continuations joined, whole-line comments dropped. */
function commandLines(block: string): string[] {
  return block
    .replace(/\\\n[ \t]*/g, " ")
    .split("\n")
    .filter((line) => !/^[ \t]*#/.test(line));
}

/**
 * Every `<dir>` under `$DEPLOY_DIR` that step 2 writes a FILE into — by `install -D`, by a
 * rendering block, or by anything else. `$DEPLOY_DIR/docker-compose.prod.yml` (a file at the top
 * level) and `$DEPLOY_DIR/log` (a directory nothing is written into) are correctly excluded: both
 * lack the second path segment that makes a directory a CONFIG directory.
 *
 * PHASE 11i T8 — ONE NAMED EXCEPTION, and it is named rather than absorbed into the integer.
 * `$DEPLOY_DIR/previous` is where step 2 SNAPSHOTS the outgoing compose file, `caddy/` and
 * `prometheus/` before overwriting them, so the rollback path can put the configs back beside the
 * images. It matches the shape of a config directory and is definitionally not one: no service
 * mounts it, and nothing in it is ever read by a running container. Bumping the census to eight
 * would have made "populated config directory" mean two different things in the same test; this
 * keeps the census's meaning and states the exception. The snapshot itself is pinned by the T8
 * block further down.
 */
const NOT_A_CONFIG_DIR = ["previous"];

function populatedConfigDirs(block: string): string[] {
  const dirs = new Set<string>();
  for (const line of commandLines(block)) {
    for (const match of line.matchAll(/\$DEPLOY_DIR\/([A-Za-z0-9._-]+)\/[A-Za-z0-9._-]/g)) {
      const dir = match[1];
      if (dir !== undefined && !NOT_A_CONFIG_DIR.includes(dir)) dirs.add(dir);
    }
  }
  if (dirs.size === 0) {
    throw new Error("deploy.sh step 2: no `$DEPLOY_DIR/<dir>/<file>` path found — stale parser");
  }
  return [...dirs].sort();
}

/**
 * The services named in the ONE literal `for svc in …; do` restart loop. The script has three
 * other `for svc in …` loops and every one of them iterates a `$VARIABLE`, so the `[^;$\n]+`
 * class is what distinguishes the hand-maintained list from the enumerated ones. Anything but
 * exactly one literal loop throws.
 */
function restartLoopServices(source: string): string[] {
  const matches = [...source.matchAll(/^[ \t]*for svc in ([^;$\n]+); do[ \t]*$/gm)];
  if (matches.length !== 1) {
    throw new Error(
      `deploy.sh: expected exactly one literal \`for svc in …; do\` loop, found ${matches.length} — this parser is stale`,
    );
  }
  const services = (matches[0]?.[1] ?? "").trim().split(/[ \t]+/).filter((token) => token !== "");
  if (services.length === 0) {
    throw new Error("deploy.sh: the restart loop lists no services — this parser is stale");
  }
  for (const service of services) {
    if (!/^[a-z][a-z0-9_-]*$/.test(service)) {
      throw new Error(`deploy.sh: restart-loop token ${service} is not a service name`);
    }
  }
  return services.sort();
}

/** The BASENAMES `prometheus.yml`'s `rule_files` loads. Throws on any path shape it cannot read. */
function declaredRuleFiles(source: string): string[] {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => /^rule_files:[ \t]*$/.test(line));
  if (start < 0) {
    throw new Error("prometheus.yml: no top-level `rule_files:` key — this parser is stale");
  }
  const files: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^[A-Za-z_]/.test(line)) break; // the next top-level key ends the block
    if (line.trim() === "" || /^[ \t]*#/.test(line)) continue;
    const item = /^[ \t]*-[ \t]*(\S+)[ \t]*$/.exec(line);
    const path = item?.[1];
    if (path === undefined) {
      throw new Error(
        `prometheus.yml: unrecognised line inside rule_files: ${JSON.stringify(line)} — stale parser`,
      );
    }
    const named = /^\/etc\/prometheus\/([A-Za-z0-9._-]+\.yml)$/.exec(path);
    const basename = named?.[1];
    if (basename === undefined) {
      throw new Error(`prometheus.yml: rule_files entry ${path} is not an /etc/prometheus/*.yml path`);
    }
    files.push(basename);
  }
  if (files.length === 0) {
    throw new Error("prometheus.yml: rule_files loads nothing — this parser is stale");
  }
  return files.sort();
}

/** Every `*.yml` in `docker/prod/prometheus/` that is a RULE file (i.e. not Prometheus's config). */
function ruleFilesOnDisk(dir: string): string[] {
  const entries = readdirSync(dir).filter(
    (name) => name.endsWith(".yml") && name !== PROMETHEUS_CONFIG_BASENAME,
  );
  if (entries.length === 0) {
    throw new Error(`${dir}: no rule files on disk beside ${PROMETHEUS_CONFIG_BASENAME} — stale parser`);
  }
  return entries.sort();
}

/** The `prometheus/` basenames step 2's `install` lines copy into `$DEPLOY_DIR`. */
function installedPrometheusFiles(block: string): string[] {
  const files = new Set<string>();
  for (const line of commandLines(block)) {
    if (!/^[ \t]*install\b/.test(line)) continue;
    for (const match of line.matchAll(/\$DEPLOY_DIR\/prometheus\/([A-Za-z0-9._-]+\.yml)/g)) {
      const file = match[1];
      if (file !== undefined) files.add(file);
    }
  }
  if (files.size === 0) {
    throw new Error("deploy.sh step 2: no `$DEPLOY_DIR/prometheus/*.yml` install found — stale parser");
  }
  return [...files].sort();
}

describe("deploy.sh / compose / prometheus.yml parity (Plan 11d D8)", () => {
  const deploySource = readFileSync(DEPLOY_SH, "utf8");
  const composeSource = readFileSync(COMPOSE_YML, "utf8");
  const prometheusSource = readFileSync(PROMETHEUS_YML, "utf8");
  const stepTwo = stepTwoBlock(deploySource);

  const services = composeServices(composeSource);
  const populatedDirs = populatedConfigDirs(stepTwo);
  const populatedServices = populatedDirs.filter((dir) => services.includes(dir));
  const loopServices = restartLoopServices(deploySource);
  const declaredRules = declaredRuleFiles(prometheusSource);
  const diskRules = ruleFilesOnDisk(PROMETHEUS_DIR);
  const installedRules = installedPrometheusFiles(stepTwo).filter(
    (file) => file !== PROMETHEUS_CONFIG_BASENAME,
  );

  // ---------------------------------------------------------------------------------------------
  // LEG 3 — the census, stated BEFORE anything is compared (§2.49 / GC15). Two parsers that both
  // return [] agree forever; these numbers are what stops that being a green run.
  // ---------------------------------------------------------------------------------------------
  describe("leg 3 — the census, pinned before anything is compared", () => {
    it("reads nine services out of docker-compose.prod.yml", () => {
      expect(services).toHaveLength(9);
      expect(services).toContain("alertmanager");
      expect(services).toContain("postgres-exporter");
      expect(services).toContain("caddy");
    });

    it("reads ten populated config directories out of deploy.sh step 2", () => {
      // MOBILE M6b: seven -> EIGHT. `firebase/` is where step 2 copies the owner's Firebase key for
      // the api and the worker. Like `pgbackrest/` and `drill/` it is not a compose SERVICE, so it
      // adds nothing to the restart loop — and needs none: both processes re-read the file by
      // themselves (`kernel/push/sender.ts`). Its own rules are pinned in the M6b block below.
      // PHONE CONSULT: eight -> NINE. `openai/` holds the owner's OpenAI key for the api, on the
      // Firebase key's exact terms (not a service, re-read by the process, pinned in its own block).
      // STAFF ATTENDANCE: nine -> TEN. `bioattend/` holds the three bioattend secrets for the api and
      // the worker, on the same terms (not a service, re-read by the process, pinned in its own block).
      expect(populatedDirs).toHaveLength(10);
      expect(populatedDirs).toContain("firebase");
      expect(populatedDirs).toContain("openai");
      expect(populatedDirs).toContain("bioattend");
      // The two that are populated and are NOT services — the reason this leg says "populates"
      // rather than "installs", and the reason it intersects with the compose file at all.
      expect(populatedDirs).toContain("pgbackrest");
      expect(populatedDirs).toContain("drill");
      // The one that is RENDERED rather than installed.
      expect(populatedDirs).toContain("alertmanager");
    });

    it("intersects those to exactly five services that own a config directory", () => {
      expect(populatedServices).toEqual([
        "alertmanager",
        "caddy",
        "grafana",
        "postgres-exporter",
        "prometheus",
      ]);
    });

    it("reads four services out of deploy.sh's restart loop", () => {
      expect(loopServices).toEqual(["alertmanager", "grafana", "postgres-exporter", "prometheus"]);
    });

    it("reads three rule files from rule_files, from disk, and from deploy.sh's installs", () => {
      expect(declaredRules).toHaveLength(4);
      expect(diskRules).toHaveLength(4);
      expect(installedRules).toHaveLength(4);
      expect(declaredRules).toContain("alerts-meta.yml");
    });
  });

  // ---------------------------------------------------------------------------------------------
  // LEG 1 — restart-loop closure. §2.77's rule, promoted out of a source comment.
  // ---------------------------------------------------------------------------------------------
  describe("leg 1 — every service whose config step 2 populates is restarted", () => {
    it("leaves no populated service out of the restart loop, except the declared exception", () => {
      const missing = populatedServices.filter(
        (service) => !loopServices.includes(service) && !RESTART_EXEMPT.has(service),
      );
      expect(missing).toEqual([]);
    });

    it("restarts nothing whose config step 2 does not populate", () => {
      const extra = loopServices.filter((service) => !populatedServices.includes(service));
      expect(extra).toEqual([]);
    });

    it("restarts nothing the compose file does not declare", () => {
      const undeclared = loopServices.filter((service) => !services.includes(service));
      expect(undeclared).toEqual([]);
    });

    it("exempts caddy for a real reason — it is populated, absent from the loop, and reloaded", () => {
      expect([...RESTART_EXEMPT.keys()]).toEqual(["caddy"]);
      // A vacuous exemption would be the worst outcome here: it would hide a real omission.
      expect(populatedServices).toContain("caddy");
      expect(loopServices).not.toContain("caddy");
      expect(deploySource).toMatch(
        /compose exec -T caddy caddy reload --config \/etc\/caddy\/Caddyfile/,
      );
    });
  });

  // ---------------------------------------------------------------------------------------------
  // LEG 2 — rule-file closure, both directions (MINOR 6). A rule file that prometheus.yml loads
  // and deploy.sh never installs makes Prometheus refuse to start; one that exists and is loaded
  // by nobody evaluates nothing while every green light stays green.
  // ---------------------------------------------------------------------------------------------
  describe("leg 2 — rule_files, the files on disk and deploy.sh's installs are one set", () => {
    it("names no rule file that does not exist on disk", () => {
      expect(declaredRules.filter((file) => !diskRules.includes(file))).toEqual([]);
    });

    it("leaves no rule file on disk out of rule_files", () => {
      expect(diskRules.filter((file) => !declaredRules.includes(file))).toEqual([]);
    });

    it("installs every rule file it loads", () => {
      expect(declaredRules.filter((file) => !installedRules.includes(file))).toEqual([]);
    });

    it("installs nothing it does not load", () => {
      expect(installedRules.filter((file) => !declaredRules.includes(file))).toEqual([]);
    });

    it("installs prometheus.yml itself, which is the config and not a rule file", () => {
      expect(installedPrometheusFiles(stepTwo)).toContain(PROMETHEUS_CONFIG_BASENAME);
      expect(installedRules).not.toContain(PROMETHEUS_CONFIG_BASENAME);
    });
  });
});

/**
 * ═══ PLAN 11g CLOSE REVIEW, MAJOR 1 — THE CONFIGURATION-SEED STEP, PINNED BY ORDER ═══
 *
 * Plan 11g put five seeds and a gate into `deploy.sh` (DD2), and the FIRST version ordered them
 * wrongly in a way no test could see: `seed-roles` checks a reachability invariant that includes
 * the three `ops.*` grants `seed-ops` writes, so running it first made its verdict NOT READY on a
 * fresh box — and under `set -euo pipefail` its non-zero exit killed the deploy after migrations
 * had applied and before the containers were recreated. `test/seed-roles.test.ts:545,578` already
 * asserted `ready === false` in exactly that state; nothing connected that fact to the script.
 *
 * These legs are that connection. They are static — they read the SHIPPED BYTES of `deploy.sh` —
 * because the failure is an ORDERING between programs a jest run cannot execute.
 *
 * §2.49: every parser below THROWS rather than returning empty, and the census is pinned BEFORE
 * anything is compared.
 */
const SEED_STEP_SCRIPTS = [
  // `seed-patients.js` joined on 2026-08-26 with the patients approval types. It is in the DEPLOY
  // path rather than the runbook for a measured reason: `patient_merge` was named by `merge.ts`
  // from Plan 05 and registered by nothing, so every merge request threw `unknown_type` on the
  // live box until somebody went looking.
  "seed-ops.js", "seed-opd.js", "seed-patients.js", "seed-billing.js", "seed-tariff.js",
  // ═══ PLAN 15 T2 / DD15 — THIS CENSUS NAMED SEVEN OF NINE, AND THAT IS THE DEFECT IT EXISTS TO
  //     CATCH, TWICE OVER (finding T2-e) ═══
  //
  // `deploy.sh` runs NINE configuration seeds. This array listed SEVEN: `seed-membership.js` and
  // `seed-materials.js` were both absent, so neither was checked to exist in `scripts/`, and
  // neither was checked to run BEFORE the `check-config-present.js` gate. A seed named in
  // `deploy.sh` and deleted from the tree kills a production deploy at a `node` that cannot find
  // its file — after migrations, before the containers come up — and this test is the only thing
  // standing between that and a hospital. The `seed-materials.js` gap was recorded at Plan 14's
  // close and carried here; the `seed-membership.js` gap had never been noticed at all.
  //
  // Both join in the same edit as Plan 15's own seed, because a census that names seven of nine is
  // not a census. The comment below is kept verbatim — its ORDER claim about seed-membership is
  // exactly the fact the array did not carry.
  "seed-membership.js",
  // Plan 16a T9 — the severe-pair floor, after seed-membership and before the seed-roles gate.
  "seed-formulary-interactions.js",
  "seed-materials.js",
  // PLAN 15 T2 — the day-care unit's registry rows (one theatre, two bays, the consignment bin) and
  // its two approval types. It runs AFTER `seed-materials.js` and that order is load-bearing rather
  // than cosmetic: `ensureOtUnit` creates `OT-CONSIGN` through `materials.createStore`, so the
  // materials module's own seed must have run first.
  "seed-ot.js",
  "seed-pharmacy.js", // PLAN 16c T5
  // PHASE 11i T1 — the laboratory's two Class-C definitions and its `lab_release_unpaid`
  // approval type. It joins for the reason `seed-patients` and `seed-materials` did, in its
  // sharpest form yet: the lab has been DEPLOYED since migration 0046 and could not take an
  // order the whole time, because `activateLabDefinitions` had one caller in the tree and it
  // was `test/helpers/lab.ts`. A module that ships, migrates, serves routes and throws
  // `no_active_definition` on first use is what this census exists to make impossible.
  "seed-lab.js",
  // Decision 0067 (2026-10-10) — the owner's outside-test list (ECG, echo …); adds missing codes only.
  "seed-outside-tests.js",
  "seed-roles.js",
] as const;

/** The `dist/scripts/*.js` names `deploy.sh` runs, in the order it runs them. Throws if none. */
function deploySeedOrder(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/compose run --rm api node dist\/scripts\/([A-Za-z0-9-]+\.js)/g)) {
    const name = match[1];
    if (name !== undefined) names.push(name);
  }
  if (names.length === 0) {
    throw new Error("deploy.sh: no `compose run --rm api node dist/scripts/*.js` line — this parser is stale");
  }
  return names;
}

/**
 * ═══ THE SLIP DESK'S BYTES SURVIVE A CONTAINER RECREATE, AND THE API CAN WRITE THEM ═══
 *
 * Found on production, 2026-09-15, by the boot check rather than by a test: the api container had
 * NO mounts and runs as `node`, so `DOCUMENT_STORE_PATH` (/var/lib/hmis/documents) could not even
 * be created — `EACCES: permission denied, mkdir '/var/lib/hmis'` — and every photograph filed at
 * /opd/slips would have been refused `unwritable`.
 *
 * Two halves, and BOTH are asserted because either alone still loses the documents:
 *   · the compose mounts a NAMED volume there — an anonymous one is a `compose down` away from
 *     being unreachable, and these are clinical documents;
 *   · the image CREATES that path owned by `node` — a volume Docker creates for a path absent
 *     from the image is root-owned, and the mount would be present and unwritable.
 *
 * The boot check reports this at runtime, which is how it was found; it WARNS and does not refuse,
 * so nothing stops a deploy shipping it again. This row is what makes the regression fail in CI.
 */
describe("the document store is mounted and writable (2026-09-15)", () => {
  const compose = readFileSync(COMPOSE_YML, "utf8");
  const dockerfile = readFileSync(resolve(REPO_ROOT, "Dockerfile"), "utf8");

  it("the api service mounts a NAMED volume at the document root", () => {
    const api = compose.slice(compose.indexOf("\n  api:"), compose.indexOf("\n  worker:"));
    expect(api).toContain("hmis_prod_documents:/var/lib/hmis/documents");
  });

  it("that volume is DECLARED, so it is named rather than anonymous", () => {
    const volumes = compose.slice(compose.lastIndexOf("\nvolumes:"));
    expect(volumes).toMatch(/^\s{2}hmis_prod_documents:/m);
  });

  it("the image creates the document root owned by node, BEFORE dropping to that user", () => {
    const mkdir = dockerfile.indexOf("mkdir -p /var/lib/hmis/documents");
    const userNode = dockerfile.indexOf("\nUSER node");
    expect(mkdir).toBeGreaterThan(-1);
    expect(dockerfile).toContain("chown -R node:node /var/lib/hmis");
    /* Order is the whole point: a chown after USER node is a chown the image cannot perform. */
    expect(mkdir).toBeLessThan(userNode);
  });
});

/**
 * MOBILE M6b (owner 2026-10-06) — THE FIREBASE KEY REACHES THE API AND THE WORKER, AND ITS ABSENCE
 * NEVER FAILS A DEPLOY.
 *
 * The key is the owner's file on the host. It is in no commit and no image: step 2 copies it into
 * `$DEPLOY_DIR/firebase/` when it exists, and both services mount that DIRECTORY read-only (a
 * single-file mount pins an inode — the caddy lesson) and are told the path by env. A hospital with
 * no Firebase project is every hospital until its owner makes one, so the absent case is exercised
 * for real below rather than read off the script.
 */
describe("the Firebase key for phone notifications (mobile M6b)", () => {
  const deploySource = readFileSync(DEPLOY_SH, "utf8");
  const compose = readFileSync(COMPOSE_YML, "utf8");
  const ENV_LINE = "HMIS_FCM_SERVICE_ACCOUNT_FILE: /run/hmis/firebase/service-account.json";
  const MOUNT = "- ./firebase:/run/hmis/firebase:ro";

  /** Step 2's firebase lines, verbatim: from the `FIREBASE_KEY=` assignment to the closing `fi`. */
  function firebaseBlock(): string {
    const start = deploySource.indexOf('FIREBASE_KEY="${HMIS_FIREBASE_KEY:-');
    const end = deploySource.indexOf("\nfi\n", start);
    if (start < 0 || end < 0) throw new Error("deploy.sh: the firebase block has moved — this parser is stale");
    const block = deploySource.slice(start, end + 4);
    expect(stepTwoBlock(deploySource)).toContain(block);
    return block;
  }

  it("the api AND the worker are told the path and mount the directory read-only — never the file", () => {
    const api = compose.slice(compose.indexOf("\n  api:"), compose.indexOf("\n  worker:"));
    const worker = compose.slice(compose.indexOf("\n  worker:"), compose.indexOf("\n  caddy:"));
    for (const service of [api, worker]) {
      expect(service).toContain(ENV_LINE);
      expect(service).toContain(MOUNT);
    }
    expect(compose).not.toMatch(/service-account\.json:\/run/); // a single-file bind mount
    // No other service is handed the key.
    expect(compose.split(MOUNT)).toHaveLength(3);
    expect(compose.split(ENV_LINE)).toHaveLength(3);
  });

  it("the key's default home is the owner's folder, and no key is named in the repository's env template", () => {
    expect(firebaseBlock()).toContain('FIREBASE_KEY="${HMIS_FIREBASE_KEY:-/root/.config/hmis/firebase/service-account.json}"');
    expect(readFileSync(ENV_EXAMPLE, "utf8")).not.toMatch(/private_key|service_account/);
  });

  /** Runs the block in a scratch directory. Handing a file to gid 1000 needs root, so `numeric_own` is a recorder — the control flow is what is on trial. */
  function runBlock(keyThere: boolean, alreadyDeployed = false): { status: number | null; out: string; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "hmis-deploy-firebase-"));
    if (alreadyDeployed) {
      spawnSync("mkdir", ["-p", join(dir, "deploy", "firebase")]);
      writeFileSync(join(dir, "deploy", "firebase", "service-account.json"), "{}");
    }
    const key = join(dir, "owner", "service-account.json");
    if (keyThere) {
      spawnSync("mkdir", ["-p", join(dir, "owner")]);
      writeFileSync(key, '{"type":"service_account"}');
    }
    const script = [
      "set -euo pipefail",
      'numeric_own() { printf "OWN %s\\n" "$*"; }',
      firebaseBlock(),
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { env: { PATH: process.env.PATH ?? "", DEPLOY_DIR: join(dir, "deploy"), HMIS_FIREBASE_KEY: key }, encoding: "utf8" });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, dir };
  }

  it("with NO key on the host the step succeeds, makes the directory the mount needs, copies nothing and says so", () => {
    const r = runBlock(false);
    try {
      expect(r.out).toContain("phone notifications stay off");
      expect(r.status).toBe(0);
      expect(existsSync(join(r.dir, "deploy", "firebase"))).toBe(true);
      expect(readdirSync(join(r.dir, "deploy", "firebase"))).toEqual([]);
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });

  it("with the key on the host it is copied where the two services look, and nothing of it is printed", () => {
    const r = runBlock(true);
    try {
      expect(r.status).toBe(0);
      expect(readFileSync(join(r.dir, "deploy", "firebase", "service-account.json"), "utf8")).toBe('{"type":"service_account"}');
      expect(r.out).toContain("firebase key installed");
      expect(r.out).not.toContain("service_account");
      // The directory and the key are both handed to the containers' group by NUMBER.
      expect(r.out).toContain(`OWN 0:1000 ${join(r.dir, "deploy", "firebase")}\n`);
      expect(r.out).toContain(`OWN 0:1000 ${join(r.dir, "deploy", "firebase", "service-account.json")}`);
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });

  /**
   * 2026-10-07 — production's new host (Ubuntu 26.04, uutils coreutils 0.8.0) has no group 1000 and
   * its `install -g 1000` died with "invalid group: '1000'", failing the first deploy there. No deploy
   * script may pass a numeric owner or group to `install`, or `chown` to a number without the helper.
   */
  it("no deploy script hands ownership to a NUMBER through install -g/-o or a bare chown", () => {
    const scripts = [DEPLOY_SH, resolve(REPO_ROOT, "docker", "prod", "uat-reset.sh"), resolve(REPO_ROOT, "tools", "auto-deploy.sh"), resolve(REPO_ROOT, "tools", "stage.sh")];
    for (const file of scripts) {
      const code = readFileSync(file, "utf8").split("\n").filter((l) => !/^\s*#/.test(l));
      expect(code.filter((l) => /\binstall\b.*\s-[og]\s+["']?[$0-9]/.test(l))).toEqual([]);
      // The one chown allowed is the helper's own first try.
      expect(code.filter((l) => /^\s*chown\s+["']?[$0-9]/.test(l) && l.trim() !== 'chown "$owner" "$@" 2>/dev/null && return 0')).toEqual([]);
    }
    expect(deploySource).toMatch(/numeric_own\(\) \{[\s\S]*?chown "\$owner" "\$@"[\s\S]*?os\.chown/);
  });

  it("a host that never held the key keeps the copy the move brought, and says so", () => {
    const r = runBlock(false, true);
    try {
      expect(r.status).toBe(0);
      expect(r.out).toContain("stays in use");
      expect(readFileSync(join(r.dir, "deploy", "firebase", "service-account.json"), "utf8")).toBe("{}");
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });

  it("auto-deploy carries the key to production's host root-only and never prints it", () => {
    const auto = readFileSync(resolve(REPO_ROOT, "tools", "auto-deploy.sh"), "utf8");
    const start = auto.indexOf('FIREBASE_KEY="${HMIS_FIREBASE_KEY:-/root/.config/hmis/firebase/service-account.json}"');
    const block = auto.slice(start, auto.indexOf("\nfi\n", start));
    expect(start).toBeGreaterThan(0);
    expect(block).toContain("--chmod=F600");
    expect(block).toContain("install -d -m 0700");
    expect(block).not.toMatch(/\bcat\b|rsync[^\n]*\s-[a-z]*v|--itemize|set -x/);
    expect(block).toContain('[ -r "$FIREBASE_KEY" ]'); // absent here sends nothing and removes nothing
  });
});

/**
 * PHONE CONSULT (decision 0048) — THE OPENAI KEY FOR THE DOCTOR'S SPOKEN NOTE. The Firebase key's
 * rules, for the same reasons: the owner's file on the host, in no commit and no image, copied into
 * `$DEPLOY_DIR/openai/` when it exists, mounted as a DIRECTORY read-only into the api AND the worker
 * (#1220: the worker runs the medicine-nickname learner, whose reviewer reads this key), and an absent
 * key never fails a deploy.
 */
describe("the OpenAI key for the doctor's spoken note (phone consult)", () => {
  const deploySource = readFileSync(DEPLOY_SH, "utf8");
  const compose = readFileSync(COMPOSE_YML, "utf8");
  const ENV_LINE = "HMIS_OPENAI_KEY_FILE: /run/hmis/openai/key.txt";
  const MOUNT = "- ./openai:/run/hmis/openai:ro";

  function openaiBlock(): string {
    const start = deploySource.indexOf('OPENAI_KEY="${HMIS_OPENAI_KEY:-');
    const end = deploySource.indexOf("\nfi\n", start);
    if (start < 0 || end < 0) throw new Error("deploy.sh: the openai block has moved — this parser is stale");
    const block = deploySource.slice(start, end + 4);
    expect(stepTwoBlock(deploySource)).toContain(block);
    return block;
  }

  it("the api and the worker are told the path and mount the directory read-only — never the file, no other service", () => {
    const api = compose.slice(compose.indexOf("\n  api:"), compose.indexOf("\n  worker:"));
    const worker = compose.slice(compose.indexOf("\n  worker:"), compose.indexOf("\n  caddy:"));
    for (const service of [api, worker]) {
      expect(service).toContain(ENV_LINE);
      expect(service).toContain(MOUNT);
    }
    expect(compose).not.toMatch(/key\.txt:\/run/); // a single-file bind mount
    // Exactly those two services: one mount and one path line each.
    expect(compose.split(MOUNT)).toHaveLength(3);
    expect(compose.split(ENV_LINE)).toHaveLength(3);
    // The key is never an environment VALUE: `docker inspect` must not be able to print it.
    expect(compose).not.toMatch(/OPENAI_API_KEY/);
    expect(readFileSync(ENV_EXAMPLE, "utf8")).not.toMatch(/OPENAI_API_KEY|sk-[A-Za-z0-9]/);
  });

  function runBlock(keyThere: boolean, alreadyDeployed = false): { status: number | null; out: string; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "hmis-deploy-openai-"));
    if (alreadyDeployed) {
      spawnSync("mkdir", ["-p", join(dir, "deploy", "openai")]);
      writeFileSync(join(dir, "deploy", "openai", "key.txt"), "sk-old");
    }
    const key = join(dir, "owner", "key.txt");
    if (keyThere) {
      spawnSync("mkdir", ["-p", join(dir, "owner")]);
      writeFileSync(key, "sk-secret-value-123");
    }
    const script = ["set -euo pipefail", 'numeric_own() { printf "OWN %s\\n" "$*"; }', openaiBlock()].join("\n");
    const r = spawnSync("bash", ["-c", script], { env: { PATH: process.env.PATH ?? "", DEPLOY_DIR: join(dir, "deploy"), HMIS_OPENAI_KEY: key }, encoding: "utf8" });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, dir };
  }

  it("with NO key on the host the step succeeds, makes the directory the mount needs, and says voice stays off", () => {
    const r = runBlock(false);
    try {
      expect(r.status).toBe(0);
      expect(r.out).toContain("voice notes stay off");
      expect(readdirSync(join(r.dir, "deploy", "openai"))).toEqual([]);
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });

  it("with the key on the host it is copied where the api looks, handed over by number, and never printed", () => {
    const r = runBlock(true);
    try {
      expect(r.status).toBe(0);
      expect(readFileSync(join(r.dir, "deploy", "openai", "key.txt"), "utf8")).toBe("sk-secret-value-123");
      expect(r.out).toContain("openai key installed");
      expect(r.out).not.toContain("sk-secret");
      expect(r.out).toContain(`OWN 0:1000 ${join(r.dir, "deploy", "openai", "key.txt")}`);
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });

  it("a host whose owner folder has no key keeps the copy already deployed", () => {
    const r = runBlock(false, true);
    try {
      expect(r.status).toBe(0);
      expect(r.out).toContain("stays in use");
      expect(readFileSync(join(r.dir, "deploy", "openai", "key.txt"), "utf8")).toBe("sk-old");
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });

  it("auto-deploy carries the key to production's host root-only, never prints it, and sends nothing when it is absent here", () => {
    const auto = readFileSync(resolve(REPO_ROOT, "tools", "auto-deploy.sh"), "utf8");
    const start = auto.indexOf('OPENAI_KEY="${HMIS_OPENAI_KEY:-/root/.config/hmis/openai/key.txt}"');
    const block = auto.slice(start, auto.indexOf("\nfi\n", start));
    expect(start).toBeGreaterThan(0);
    expect(block).toContain("--chmod=F600");
    expect(block).not.toMatch(/\bcat\b|rsync[^\n]*\s-[a-z]*v|--itemize|set -x/);
    expect(block).toContain('[ -r "$OPENAI_KEY" ]');
  });
});

/**
 * STAFF ATTENDANCE (owner 2026-10-09) — THE THREE BIOATTEND SECRETS. The OpenAI key's rules, three
 * files and TWO services: the owner's files on the host, in no commit and no image, copied into
 * `$DEPLOY_DIR/bioattend/` when they exist, mounted as a DIRECTORY read-only into the api (the read
 * routes, the webhook, the Aadhaar field) AND the worker (the job that pulls), and an absent file
 * never fails a deploy.
 */
describe("the three bioattend secrets (staff attendance)", () => {
  const deploySource = readFileSync(DEPLOY_SH, "utf8");
  const compose = readFileSync(COMPOSE_YML, "utf8");
  const FILES = ["api-key.txt", "webhook-secret.txt", "aadhaar-key.txt"] as const;
  const ENV_LINES = [
    "HMIS_BIOATTEND_API_KEY_FILE: /run/hmis/bioattend/api-key.txt",
    "HMIS_BIOATTEND_WEBHOOK_SECRET_FILE: /run/hmis/bioattend/webhook-secret.txt",
    "HMIS_BIOATTEND_AADHAAR_KEY_FILE: /run/hmis/bioattend/aadhaar-key.txt",
  ];
  const MOUNT = "- ./bioattend:/run/hmis/bioattend:ro";

  function bioattendBlock(): string {
    const start = deploySource.indexOf('BIOATTEND_DIR="${HMIS_BIOATTEND_DIR:-');
    const end = deploySource.indexOf("# (end of the bioattend secrets)", start);
    if (start < 0 || end < 0) throw new Error("deploy.sh: the bioattend block has moved — this parser is stale");
    const block = deploySource.slice(start, end);
    expect(stepTwoBlock(deploySource)).toContain(block);
    return block;
  }

  it("the api AND the worker are told the three paths and mount the directory read-only — never a file, never a value", () => {
    const api = compose.slice(compose.indexOf("\n  api:"), compose.indexOf("\n  worker:"));
    const worker = compose.slice(compose.indexOf("\n  worker:"), compose.indexOf("\n  caddy:"));
    for (const service of [api, worker]) {
      for (const line of ENV_LINES) expect(service).toContain(line);
      expect(service).toContain(MOUNT);
    }
    expect(compose.split(MOUNT)).toHaveLength(3); // those two services and nobody else
    for (const line of ENV_LINES) expect(compose.split(line)).toHaveLength(3);
    expect(compose).not.toMatch(/(api-key|webhook-secret|aadhaar-key)\.txt:\/run/); // a single-file bind mount
    // A secret is never an environment VALUE: `docker inspect` must not be able to print one.
    expect(compose).not.toMatch(/BIOATTEND_(API_KEY|WEBHOOK_SECRET|AADHAAR_KEY):/);
    expect(compose).not.toMatch(/bio_[0-9a-f]{16}/);
    expect(readFileSync(ENV_EXAMPLE, "utf8")).not.toMatch(/bio_[0-9a-f]{16}|BIOATTEND_(API_KEY|WEBHOOK_SECRET|AADHAAR_KEY)=/);
  });

  function runBlock(there: readonly string[], alreadyDeployed: readonly string[] = []): { status: number | null; out: string; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "hmis-deploy-bioattend-"));
    spawnSync("mkdir", ["-p", join(dir, "owner"), join(dir, "deploy")]);
    if (alreadyDeployed.length > 0) spawnSync("mkdir", ["-p", join(dir, "deploy", "bioattend")]);
    for (const f of alreadyDeployed) writeFileSync(join(dir, "deploy", "bioattend", f), `old-${f}`);
    for (const f of there) writeFileSync(join(dir, "owner", f), `secret-value-of-${f}`);
    const script = ["set -euo pipefail", 'numeric_own() { printf "OWN %s\\n" "$*"; }', bioattendBlock()].join("\n");
    const r = spawnSync("bash", ["-c", script], { env: { PATH: process.env.PATH ?? "", DEPLOY_DIR: join(dir, "deploy"), HMIS_BIOATTEND_DIR: join(dir, "owner") }, encoding: "utf8" });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, dir };
  }

  it("with NO files on the host the step succeeds, makes the directory the mount needs, copies nothing and says attendance stays off", () => {
    const r = runBlock([]);
    try {
      expect(r.status).toBe(0);
      expect(readdirSync(join(r.dir, "deploy", "bioattend"))).toEqual([]);
      expect(r.out.match(/stays off; nothing else is affected/g)).toHaveLength(3);
      expect(r.out).toContain(`OWN 0:1000 ${join(r.dir, "deploy", "bioattend")}\n`);
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });

  it("with the three files on the host each is copied where both services look, handed over by number, and never printed", () => {
    const r = runBlock(FILES);
    try {
      expect(r.status).toBe(0);
      for (const f of FILES) {
        expect(readFileSync(join(r.dir, "deploy", "bioattend", f), "utf8")).toBe(`secret-value-of-${f}`);
        expect(r.out).toContain(`bioattend ${f} installed`);
        expect(r.out).toContain(`OWN 0:1000 ${join(r.dir, "deploy", "bioattend", f)}`);
      }
      expect(r.out).not.toContain("secret-value-of");
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });

  it("each file stands alone: one present is installed, one already deployed is kept, one absent is said to be off", () => {
    const r = runBlock(["api-key.txt"], ["webhook-secret.txt"]);
    try {
      expect(r.status).toBe(0);
      expect(readdirSync(join(r.dir, "deploy", "bioattend")).sort()).toEqual(["api-key.txt", "webhook-secret.txt"]);
      expect(readFileSync(join(r.dir, "deploy", "bioattend", "webhook-secret.txt"), "utf8")).toBe("old-webhook-secret.txt");
      expect(r.out).toContain("bioattend api-key.txt installed");
      expect(r.out).toContain("no webhook-secret.txt in");
      expect(r.out).toContain("stays in use");
      expect(r.out).toMatch(/no aadhaar-key\.txt in .* stays off/);
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });

  it("auto-deploy carries exactly the three files to production's host root-only, never prints them, and sends nothing when the folder is absent here", () => {
    const auto = readFileSync(resolve(REPO_ROOT, "tools", "auto-deploy.sh"), "utf8");
    const start = auto.indexOf('BIOATTEND_DIR="${HMIS_BIOATTEND_DIR:-/root/.config/hmis/bioattend}"');
    const block = auto.slice(start, auto.indexOf("\nfi\n", start));
    expect(start).toBeGreaterThan(0);
    expect(block).toContain("--chmod=D700,F600");
    expect(block).toContain("install -d -m 0700");
    for (const f of FILES) expect(block).toContain(`--include='${f}'`);
    expect(block).toContain("--exclude='*'");
    expect(block).not.toMatch(/\bcat\b|rsync[^\n]*\s-[a-z]*v|--itemize|set -x|--delete/);
    expect(block).toContain('[ -d "$BIOATTEND_DIR" ]');
  });
});

describe("deploy.sh configuration seeding (Plan 11g / DD2, close review MAJOR 1)", () => {
  const deploySource = readFileSync(DEPLOY_SH, "utf8");
  const scriptsDir = resolve(REPO_ROOT, "apps", "core", "scripts");

  it("reads a non-vacuous census of the scripts deploy.sh runs from inside the image", () => {
    const order = deploySeedOrder(deploySource);
    /**
     * migrate + seed-cursors + the SIX config seeds + the gate.
     *
     * PLAN 09 T3 — SIX SINCE 2026-08-25, and this line is a DISCLOSED PLAN DEFECT rather than a
     * routine bump. Plan 09's §6.0 S14 rules that `seed:membership` joins `deploy.sh` (an approval
     * type reaches a deployment only through a seed script, and a grace-honor lane nobody can
     * approve is the §6.0 S3 gap), and the same sweep recorded this file as "checked and clear"
     * on the grounds that the phase changes no compose service, no config directory and no restart
     * loop — which is true, and which misses the SEED CENSUS three paragraphs below it. The sweep's
     * own remedy for exactly this shape elsewhere (S11, the SPA route census) is that the file
     * pinning the number joins the Files list of the task that moves it; this one was not, so the
     * integer is corrected here and the omission is reported as a plan defect.
     */
    // 9 until 2026-08-26, when `seed-patients.js` joined between seed-opd and seed-billing with the
    // patients approval types — the registration whose ABSENCE left every merge request throwing
    // `unknown_type` from Plan 05 onward.
    // 11 since Plan 16a T9 added `seed-formulary-interactions.js` after seed-membership: the severe
    // -pair starter FLOOR. It joins the deploy path for the same reason `seed-patients` did — a
    // check suite with an empty pair table is a check suite that finds nothing, silently — and it
    // is the first seed here that writes CLINICAL content, so its idempotence is stricter than the
    // others': an existing pair is left alone, severity and all, because §1.4 lets the DTC
    // downgrade one and a deploy must not restore it. (This file joins the Files list of the task
    // that moves the integer — the S11 rule the paragraph above invokes, applied to itself.)
    // 12 since Plan 14 T2 added `seed-materials.js` after seed-formulary-interactions: the two
    // materials approval types. It joins for the reason `seed-patients` and `seed-membership` did
    // — an approval type reaches a deployment ONLY through a seed script, and `requestApproval`
    // throws `unknown_type` without one — and unlike `seed-formulary-interactions` it writes no
    // content at all, so its idempotence question is only "does a second run draft a redundant
    // workflow definition version". `approval-types.test.ts` answers that by counting rows.
    // 13 since Plan 15 T2 added `seed-ot.js` after `seed-materials.js`: the two OT approval types
    // AND the day-care unit's four registry rows (one theatre, two kernel `bed` bays, the
    // `OT-CONSIGN` store). The ORDER matters and is asserted separately below — `ensureOtUnit`
    // creates that store through `materials.createStore`, so the materials seed must run first.
    // 14 since Plan 16c T5 added `seed-pharmacy.js` after `seed-ot.js` (the `PHARM-OPD` store is a
    // materials store too, so the materials seed still runs first).
    // 15 since Phase 11i T1 added `seed-lab.js` after `seed-pharmacy.js` and before `seed-roles.js`
    // — the pharmacy shape, one module over. (This file joins the Files list of the task that moves
    // the integer, which is the S11 rule the paragraph above invokes.)
    // 16 since Phase 11i T2 added `standup-check.js` — which is NOT a seed and is deliberately not
    // in SEED_STEP_SCRIPTS: it runs AFTER the gate and writes nothing. It appears here only because
    // this parser counts every `compose run --rm api node dist/scripts/*.js` line.
    // 17 since decision 0067 added `seed-outside-tests.js` after `seed-lab.js` (the outside-test list).
    expect(order).toHaveLength(17);
    expect(order[0]).toBe("migrate.js");
    expect(order[1]).toBe("seed-cursors.js");
  });

  it("runs seed-ops BEFORE seed-roles — the ordering the close review caught", () => {
    const order = deploySeedOrder(deploySource);
    const ops = order.indexOf("seed-ops.js");
    const roles = order.indexOf("seed-roles.js");
    expect(ops).toBeGreaterThanOrEqual(0);
    expect(roles).toBeGreaterThanOrEqual(0);
    // NAME the property rather than comparing two numbers silently: seed-roles' census counts the
    // three ops.* grants seed-ops writes, so the reverse order reports NOT READY on a fresh box.
    expect({ seedOpsAt: ops, seedRolesAt: roles, opsFirst: ops < roles })
      .toEqual({ seedOpsAt: ops, seedRolesAt: roles, opsFirst: true });
  });

  it("runs seed-roles LAST of the configuration seeds — PHASE 11i T1", () => {
    /**
     * The leg above pins ONE pair (`seed-ops` before `seed-roles`) because that pair is the one
     * that broke. This pins the PROPERTY the pair is an instance of, and it was added because 11i
     * T1's own mutant survived: `seed-lab.js` moved to after `seed-roles.js` and every existing
     * assertion here stayed green — the census counted 15, found each file, and saw all 15 run
     * before the gate.
     *
     * `seed-roles`' verdict is a census over the grants and role holders THE OTHER SEEDS WRITE.
     * A seed that runs after it is a seed whose grants its verdict cannot see, so the deploy
     * prints NOT READY about a box that is in fact ready — and a verdict that cries wolf is a
     * verdict nobody reads, which is the whole value of running it at all (`deploy.sh`:497).
     */
    const order = deploySeedOrder(deploySource);
    const rolesAt = order.indexOf("seed-roles.js");
    expect(rolesAt).toBeGreaterThanOrEqual(0);
    const after = SEED_STEP_SCRIPTS.filter((n) => n !== "seed-roles.js" && order.indexOf(n) > rolesAt);
    expect({ seedRolesAt: rolesAt, seedsRunningAfterIt: after }).toEqual({ seedRolesAt: rolesAt, seedsRunningAfterIt: [] });
  });

  it("runs every one of the configuration seeds, and each one exists in scripts/", () => {
    const order = deploySeedOrder(deploySource);
    expect(SEED_STEP_SCRIPTS.filter((name) => !order.includes(name))).toEqual([]);
    // A seed named here but deleted from the tree would make the deploy die at a `node` that
    // cannot find its file — after migrations, before the containers come up.
    const missing = SEED_STEP_SCRIPTS.filter(
      (name) => !existsSync(resolve(scriptsDir, name.replace(/\.js$/, ".ts"))),
    );
    expect(missing).toEqual([]);
  });

  it("runs the configuration GATE, and runs it after every seed", () => {
    const order = deploySeedOrder(deploySource);
    const gate = order.indexOf("check-config-present.js");
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(existsSync(resolve(scriptsDir, "check-config-present.ts"))).toBe(true);
    for (const seed of SEED_STEP_SCRIPTS) expect(order.indexOf(seed)).toBeLessThan(gate);
  });

  it("runs the readiness census AFTER the gate, and does NOT obey its exit code — PHASE 11i T2", () => {
    /**
     * D3, and the `seed-roles` rule one level up. The census is RED on every box until the
     * hospital has hired its people and typed in its catalogue — a permanent, correct RED. Under
     * `set -euo pipefail` an UNWRAPPED non-zero here would kill every deploy from now until the
     * laboratory opens, after migrations and before the containers are recreated.
     *
     * The order matters too: the gate REFUSES and must run first, so a box that cannot issue an
     * invoice stops there rather than reading a census about benches.
     */
    const order = deploySeedOrder(deploySource);
    const census = order.indexOf("standup-check.js");
    const gate = order.indexOf("check-config-present.js");
    expect(existsSync(resolve(scriptsDir, "standup-check.ts"))).toBe(true);
    expect({ censusAt: census, gateAt: gate, gateFirst: gate >= 0 && census > gate })
      .toEqual({ censusAt: census, gateAt: gate, gateFirst: true });
    // Wrapped in an `if`, exactly as seed-roles is — and NOT a bare line, which is what the gate is.
    expect(deploySource).toMatch(/if compose run --rm api node dist\/scripts\/standup-check\.js all; then/);
    expect(deploySource).not.toMatch(/^compose run --rm api node dist\/scripts\/standup-check\.js/m);
    // It is not a seed: it writes nothing and must not be counted among the rows the gate guards.
    expect(SEED_STEP_SCRIPTS).not.toContain("standup-check.js");
  });

  /**
   * ═══ PHASE 11i T8 — THE BACKOUT, AND THE DRILL AS THE MIGRATION REHEARSAL (D12, D13) ═══
   *
   * Everything below reads the SHIPPED BYTES of two shell scripts, for the reason the seed census
   * above does: the failure is a sequence between programs, and `deploy.sh` is the one artefact in
   * this repository where a mistake reaches production directly rather than through a merge and a
   * train. Running it to find out is not an option; reading what it says is.
   */
  describe("the backout path and the drill's rehearsal mode (11i T8)", () => {
    const drillSource = readFileSync(DRILL_SH, "utf8");

    /** Everything between `if [ -n "$ROLLBACK_TO" ]; then` and its matching `else`/`fi`. */
    function rollbackBranches(source: string): string {
      const out: string[] = [];
      const lines = source.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (!/^if \[ -n "\$ROLLBACK_TO" \]; then$/.test(lines[i]!)) continue;
        let depth = 1;
        const body: string[] = [];
        for (let j = i + 1; j < lines.length && depth > 0; j++) {
          const line = lines[j]!;
          if (/^\s*if /.test(line)) depth++;
          if (/^\s*fi\s*$/.test(line)) { depth--; if (depth === 0) break; }
          if (depth === 1 && /^else$/.test(line)) break; // the else half is the BUILD path
          body.push(line);
        }
        out.push(body.join("\n"));
      }
      if (out.length === 0) throw new Error("deploy.sh: no `if [ -n \"$ROLLBACK_TO\" ]` branch — this parser is stale");
      return out.join("\n");
    }

    it("the rollback path BUILDS NOTHING and MIGRATES NOTHING — D13", () => {
      const rollback = rollbackBranches(deploySource);
      expect(rollback.length).toBeGreaterThan(200); // non-vacuous: the branches were actually read
      // A comment may SAY "migrate"; a command line may not BE one.
      const commands = rollback.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
      expect(commands.filter((l) => l.includes("docker build"))).toEqual([]);
      expect(commands.filter((l) => /migrate\.js|db:migrate/.test(l))).toEqual([]);
      expect(commands.filter((l) => /check-config-present\.js|seed-[a-z-]+\.js/.test(l))).toEqual([]);
      // and it DOES retag, which is the whole of what it may do to the images
      expect(rollback).toMatch(/docker tag "\$repo:\$ROLLBACK_TO" "\$repo:latest"/);
    });

    it("refuses BY NAME when the image it would retag is not on the host", () => {
      // A `:latest` retagged from nothing leaves the stack pointing at nothing, and the first
      // symptom is a container that will not start — while somebody is rolling back an outage.
      expect(deploySource).toMatch(/docker image inspect "\$repo:\$ROLLBACK_TO" >\/dev\/null 2>&1[\s\S]{0,80}\|\| die/);
    });

    it("tags every image with the SHA it was built from, beside :latest", () => {
      expect(deploySource).toMatch(/IMAGE_REPOS="\$IMAGE_NS\/server \$IMAGE_NS\/web \$IMAGE_NS\/db"/);
      // `$IMAGE_NS`, not the literal `hmis-prod`: 11i T3 gave the script a second target, and a
      // SHA tag hard-coded to production's namespace would have put UAT's images there — measured,
      // by this leg failing when the target landed.
      for (const name of ["server", "web", "db"]) {
        expect(deploySource).toContain(`docker tag "$${name.toUpperCase()}_IMAGE" "$IMAGE_NS/${name}:$GIT_SHA"`);
      }
      expect(deploySource).toMatch(/GIT_SHA="\$\(git -C "\$REPO_DIR" rev-parse --short HEAD/);
      expect(deploySource).toMatch(/prune_sha_tags/);
    });

    it("snapshots the outgoing configs BEFORE the installs overwrite them", () => {
      // A retag without the configs is half a rollback: yesterday's images beside today's
      // Caddyfile, compose file and alert rules is a state that never ran anywhere.
      const snapshotAt = deploySource.indexOf('cp -a "$DEPLOY_DIR/docker-compose.prod.yml" "$DEPLOY_DIR/previous/docker-compose.prod.yml"');
      const firstInstallAt = deploySource.indexOf('install -m 0644 "$SRC_DIR/docker-compose.prod.yml"');
      expect(snapshotAt).toBeGreaterThan(0);
      expect(firstInstallAt).toBeGreaterThan(0);
      expect({ snapshotAt, firstInstallAt, snapshotFirst: snapshotAt < firstInstallAt })
        .toEqual({ snapshotAt, firstInstallAt, snapshotFirst: true });
      expect(rollbackBranches(deploySource)).toMatch(/cp -a "\$DEPLOY_DIR\/previous\/docker-compose\.prod\.yml"/);
    });

    it("the drill's REHEARSAL seed list is the DEPLOY'S list, in the deploy's order", () => {
      // A second hand-maintained copy of a seed census is the exact shape that goes stale in
      // silence — this census exists because that happened twice already.
      const match = /REHEARSAL_SEEDS="([^"]+)"/.exec(drillSource);
      if (match === null) throw new Error("restore-drill.sh: no REHEARSAL_SEEDS — this parser is stale");
      const rehearsed = match[1]!.trim().split(/\s+/);
      expect(rehearsed[0]).toBe("seed-cursors.js"); // the deploy runs it first, before any config seed
      // seed-roles is run separately because its verdict is printed and not obeyed, exactly as in
      // deploy.sh — so the two lists agree once it is put back on the end.
      expect([...rehearsed.slice(1), "seed-roles.js"]).toEqual([...SEED_STEP_SCRIPTS]);
      expect(drillSource).toMatch(/node dist\/scripts\/seed-roles\.js \|\| note/);
      expect(drillSource).toMatch(/node dist\/scripts\/check-config-present\.js/);
      expect(drillSource).toMatch(/node dist\/scripts\/standup-check\.js all/);
    });

    it("the rehearsal asserts migration count by EQUALITY, read out of the candidate image", () => {
      // `>=` is right for a weekly drill (did the restore regress?) and wrong for a rehearsal: a
      // half-applied journal — one migration refused, the rest skipped by the watermark — passes
      // `>=` against the live census and would report PASS.
      expect(drillSource).toMatch(/CANDIDATE_MIGRATIONS="\$\(docker run --rm "\$SERVER_IMAGE"/);
      expect(drillSource).toMatch(/_journal\.json"\)\.entries\.length/);
      expect(drillSource).toMatch(/\[ "\$RESTORED_MIGRATIONS" = "\$CANDIDATE_MIGRATIONS" \][\s\S]{0,40}\|\| die/);
      // and the weekly drill's own `>=` assertions are untouched
      expect(drillSource).toMatch(/\[ "\$RESTORED_EVENTS" -ge "\$CENSUS_EVENTS" \]/);
      expect(drillSource).toMatch(/\[ "\$RESTORED_MIGRATIONS" -ge "\$CENSUS_MIGRATIONS" \]/);
    });

    it("a rehearsal appends backup.drill_rehearsed and NEVER drill_passed", () => {
      // The prometheus rule that watches for a MISSED weekly drill counts `drill_passed`; a
      // rehearsal appending it would let a genuinely missed backup drill hide behind somebody's
      // deploy preparation, and a failed rehearsal would page as a failed backup.
      expect(backupDrillRehearsed.name).toBe("backup.drill_rehearsed");
      expect(drillSource).toMatch(/catalog\.backupDrillRehearsed/);
      expect(drillSource).toMatch(/const rehearsal = process\.env\.HMIS_DRILL_REHEARSAL_MODE === "1";/);
      // the ternary must be REACHED before the pass/fail one, not beside it
      const rehearsedAt = drillSource.indexOf("catalog.backupDrillRehearsed");
      const passedAt = drillSource.indexOf("catalog.backupDrillPassed");
      expect({ rehearsedAt, passedAt, rehearsalFirst: rehearsedAt < passedAt })
        .toEqual({ rehearsedAt, passedAt, rehearsalFirst: true });
    });

    it("both scripts still parse", () => {
      // The cheapest possible guard on the file whose failure mode is the owner's live box.
      for (const script of [DEPLOY_SH, DRILL_SH]) {
        const r = spawnSync("bash", ["-n", script], { encoding: "utf8" });
        expect({ script, status: r.status, stderr: r.stderr }).toEqual({ script, status: 0, stderr: "" });
      }
    });
  });

  /**
   * ═══ PHASE 11i T3 — UAT IS A TARGET OF THIS SCRIPT, NOT A SECOND SCRIPT ═══
   *
   * The danger is not that UAT breaks; it is that UAT reaches production. One host, two stacks,
   * one script — so every leg below asks the same question from a different side: **with
   * `HMIS_TARGET=uat`, does anything still say `hmis-prod`?**
   */
  describe("the UAT target (11i T3)", () => {
    /**
     * The overlay's YAML with its COMMENTS STRIPPED. This file explains at length why it takes
     * 8443 instead of 80/443 and why the db moves off 5434 — and an assertion that "5434 does not
     * appear" would fail on the sentence saying so. `i18n-keys.test.ts` and `vitals-bay.test.tsx`
     * both hit the same false positive; the fix is the same one: read the directives, not the prose.
     */
    const uatCompose = readFileSync(UAT_COMPOSE, "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    const uatComposeWithProse = readFileSync(UAT_COMPOSE, "utf8");

    /**
     * The script's OWN target block, extracted from the shipped bytes and evaluated — the
     * caddyfile-parity shape. Reading the text would tell us the words are there; running it
     * tells us what they resolve to, which is the only thing a mistake here would be about.
     */
    function resolveTarget(target: string): Record<string, string> {
      const block = /TARGET="\$\{HMIS_TARGET:-prod\}"\ncase "\$TARGET" in\n[\s\S]*?\nesac\n/.exec(deploySource);
      if (block === null) throw new Error("deploy.sh: no `case \"$TARGET\"` block — this parser is stale");
      const cronLine = /CRON_FILE="\$\{HMIS_CRON_FILE:-[^"]*\}"/.exec(deploySource);
      if (cronLine === null) throw new Error("deploy.sh: no CRON_FILE line — this parser is stale");
      const script = [
        "set -euo pipefail",
        block[0],
        cronLine[0],
        'SERVER_IMAGE="$IMAGE_NS/server:latest"',
        'IMAGE_REPOS="$IMAGE_NS/server $IMAGE_NS/web $IMAGE_NS/db"',
        'printf "%s\\n%s\\n%s\\n%s\\n%s\\n" "$PROJECT" "$IMAGE_NS" "$DEPLOY_DIR" "$CRON_FILE" "$SERVER_IMAGE"',
      ].join("\n");
      const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, HMIS_TARGET: target, HMIS_DEPLOY_DIR: "", HMIS_CRON_FILE: "" } });
      expect({ target, status: r.status, stderr: r.stderr }).toEqual({ target, status: 0, stderr: "" });
      const [project, ns, dir, cron, image] = r.stdout.trim().split("\n");
      return { project: project!, ns: ns!, dir: dir!, cron: cron!, image: image! };
    }

    it("resolves production's names when the target is unset — the default is not a new thing", () => {
      const prod = resolveTarget("");
      expect(prod).toEqual({
        project: "hmis-prod", ns: "hmis-prod", dir: "/opt/hmis-prod",
        cron: "/etc/cron.d/hmis-prod-backup", image: "hmis-prod/server:latest",
      });
    });

    it("says `hmis-prod` NOWHERE when the target is uat — project, image, directory or cron", () => {
      const uat = resolveTarget("uat");
      expect(uat).toEqual({
        project: "hmis-uat", ns: "hmis-uat", dir: "/opt/hmis-uat",
        cron: "/etc/cron.d/hmis-uat-backup", image: "hmis-uat/server:latest",
      });
      // The property, stated once over all four, so a fifth value added later is covered too.
      expect(Object.values(uat).filter((v) => v.includes("hmis-prod"))).toEqual([]);
    });

    it("refuses a target it does not know, rather than deploying production by default", () => {
      const block = /TARGET="\$\{HMIS_TARGET:-prod\}"\ncase "\$TARGET" in\n[\s\S]*?\nesac\n/.exec(deploySource)!;
      const r = spawnSync("bash", ["-c", `set -euo pipefail\n${block[0]}`], {
        encoding: "utf8", env: { ...process.env, HMIS_TARGET: "staging" },
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/HMIS_TARGET must be 'prod' or 'uat'/);
    });

    it("REFUSES HMIS_DEPLOY_ALLOW_DIRTY on the prod target — the 2026-09-06 near miss", () => {
      /**
       * The commissioning lane ran `HMIS_TARGET=uat HMIS_DEPLOY_ALLOW_DIRTY=1 deploy.sh` from a
       * worktree left checked out on an EARLIER branch of its own stack. That branch's copy of the
       * script predates the target concept, so `HMIS_TARGET` was an unread environment variable:
       * `DEPLOY_DIR` defaulted to /opt/hmis-prod and it began building `hmis-prod/server:latest`
       * from a lane tree on its way to migrating production. Killed in step 1; nothing reached the
       * deploy directory, the images, the database or the containers.
       *
       * The flag is what let it get that far — it disables BOTH refusals between a checkout and
       * the hospital. Its own comment has always said "for a rehearsal only", and a rehearsal is
       * UAT; the word is now enforced instead of trusted. Asked by RUNNING the script, because a
       * refusal that only exists in the text is a refusal nobody has seen fire.
       */
      /**
       * ═══ `HMIS_DEPLOY_DIR` IS POINTED AT NOTHING, AND THAT IS THE LOAD-BEARING PART ═══
       *
       * The first version of this leg omitted it, on the reasoning that the guard fires before the
       * deploy-directory check so the value could not matter. It does not matter while the guard is
       * THERE. The mutant run that removes the guard is the whole point of this leg — and without
       * this line that run inherits `DEPLOY_DIR=/opt/hmis-prod` and deploys the hospital. It did:
       * on 2026-09-06 the mutation run for this very assertion rebuilt production's images from a
       * lane tree, applied 22 migrations and restarted the stack.
       *
       * So a test that EXECUTES this script must make the script unable to reach anything real,
       * independently of the behaviour it is asserting. A guard is not a safety mechanism for the
       * test that removes it.
       */
      const NOWHERE = "/nonexistent-deploy-dir-for-this-test";
      const r = spawnSync("bash", [DEPLOY_SH], {
        encoding: "utf8",
        env: {
          ...process.env, HMIS_DEPLOY_ALLOW_DIRTY: "1", HMIS_TARGET: "prod",
          HMIS_DEPLOY_ROLLBACK_TO: "", HMIS_DEPLOY_DIR: NOWHERE,
        },
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/HMIS_DEPLOY_ALLOW_DIRTY=1 is refused on the PROD target/);
      expect(r.stderr).toMatch(/Rehearse on HMIS_TARGET=uat instead/);

      // …and it does NOT refuse on uat, which is the target the flag exists for. (It fails later,
      // on the deploy directory, which is a different refusal and proves the guard let it past.)
      const uat = spawnSync("bash", [DEPLOY_SH], {
        encoding: "utf8",
        env: {
          ...process.env, HMIS_DEPLOY_ALLOW_DIRTY: "1", HMIS_TARGET: "uat",
          HMIS_DEPLOY_DIR: NOWHERE, HMIS_DEPLOY_ROLLBACK_TO: "",
        },
      });
      expect(uat.stderr).not.toMatch(/ALLOW_DIRTY=1 is refused/);
      expect(uat.stderr).toMatch(/deploy directory .* does not exist/);
    });

    it("skips the stanza and the cron on uat, walks the edge gate on the staging hostname, and nothing else", () => {
      // The two skips are production-only BY NATURE (no repository, no backup to schedule); the
      // edge gate only changes address, to the staging site production's caddy fronts. Everything else — build, config, migrate, seeds, gate, census, service
      // census, restarts — must be the same code, or the rehearsal proves nothing about the deploy.
      expect(deploySource).toMatch(/if \[ "\$TARGET" = "uat" \]; then\n {2}# 11i T3 \/ D1 — UAT has no backup repository/);
      expect(deploySource).toMatch(/note "target uat — no backup or restore-drill cron installed"/);
      expect(deploySource).toMatch(/SITE_BASE="https:\/\/\$UAT_SITE"$/m);
      // Production's caddy terminates TLS for the staging hostname over ACME, so no --insecure.
      expect(deploySource).not.toMatch(/--insecure/);
      // and the migrate/seed/gate block is NOT behind a target branch
      expect(deploySource).not.toMatch(/if \[ "\$TARGET" = "uat" \]; then[\s\S]{0,200}migrate\.js/);
    });

    it("the UAT overlay runs FOUR services and profiles the five it does not", () => {
      for (const svc of ["node-exporter", "postgres-exporter", "prometheus", "grafana", "alertmanager"]) {
        expect(uatCompose).toMatch(new RegExp(`${svc}:\\n +profiles: \\["monitoring"\\]`));
      }
      // An override cannot DELETE a service, and `scale: 0` would still leave it in
      // `compose config --services` — which is what step 6b enumerates.
      expect(uatCompose).not.toMatch(/scale:\s*0/);
      expect(uatComposeWithProse).toContain("PHASE 11i T3"); // the stripped read is not vacuous
    });

    it("UAT shares no volume, no network and no port with production", () => {
      // Compose namespaces volumes and networks by project, so the ONLY ways to reach across are
      // an `external: true` volume or a `name:` that pins one. Neither may appear.
      expect(uatCompose).not.toMatch(/external:\s*true/);
      expect(uatCompose).not.toMatch(/^\s+name:\s/m);
      // The two ports production holds, replaced rather than merged — compose APPENDS port lists.
      // Container side 8080 matches `Caddyfile.uat`'s site address: this assertion once pinned
      // `8443:443`, the inverted map that kept UAT from ever answering while the test agreed.
      // Host side is docker0's address ONLY: docker's published ports bypass ufw, so a bare
      // "8444:8080" would put an unauthenticated-TLS UAT on the public IP. Production's caddy
      // reaches it through host-gateway for https://stagehmis.crkmch.com.
      expect(uatCompose).toMatch(/ports: !override \["172\.17\.0\.1:8444:8080"\]/);
      // ...and the UAT pre-flight checks THAT port, not the retired 8443.
      expect(deploySource).toMatch(/if port_in_use 8444; then/);
      expect(deploySource).not.toMatch(/port_in_use 8443/);
      expect(uatCompose).toMatch(/ports: !override \["127\.0\.0\.1:5435:5432"\]/);
      expect(uatCompose).not.toMatch(/"80:80"|"443:443"|5434/);
    });

    /**
     * ═══ THE ONE THAT SUCCEEDS, WHICH IS WHY IT NEEDS A TEST ═══
     *
     * The overlay declared no `image:` at all, so every service inherited the base file's
     * `hmis-prod/*:latest` — PRODUCTION'S CURRENTLY-DEPLOYED BUILD — while the `hmis-uat/*` images
     * `deploy.sh` had just built sat on the daemon unused.
     *
     * Every other UAT defect failed loudly: an unbound `$R2_ENV`, an empty site address, a port
     * nothing listened on, a reload with no admin API to reach. **This one brings a stack up,
     * serves it, and rehearses the wrong code** — and a rehearsal on a different build proves
     * nothing about the build that ships, which is the overlay's own stated purpose.
     *
     * Pinned both directions: every runtime service names an `hmis-uat/` image, and no
     * `hmis-prod/` image name survives anywhere in the overlay.
     */
    it("UAT runs the images UAT built, not production's — every runtime service overrides `image:`", () => {
      for (const [svc, img] of [
        ["db", "hmis-uat/db:latest"],
        ["api", "hmis-uat/server:latest"],
        ["worker", "hmis-uat/server:latest"],
        ["caddy", "hmis-uat/web:latest"],
      ] as const) {
        expect(uatCompose).toMatch(new RegExp(`${svc}:\\n\\s+image: ${img.replace("/", "\\/")}`));
      }
      // `deploy.sh`'s uat target builds into this namespace; if IMAGE_NS and the overlay ever
      // disagree again, UAT silently runs whatever production last deployed.
      expect(deploySource).toMatch(/IMAGE_NS="hmis-uat"/);
      expect(uatCompose).not.toMatch(/hmis-prod\//);
    });

    /**
     * `Caddyfile.uat` reads `{$HMIS_UAT_SITE}` from caddy's OWN process environment. Neither the
     * base file nor the overlay gave the caddy service any, so it expanded to empty: an edge with
     * no site address. The `:?` form makes compose refuse by name.
     */
    it("UAT's caddy is handed the variable its Caddyfile expands, and refuses without it", () => {
      expect(uatCompose).toMatch(/HMIS_UAT_SITE: \$\{HMIS_UAT_SITE:\?/);
      // And the Caddyfile must keep its admin endpoint: `deploy.sh` step 6 reloads caddy on BOTH
      // targets and `caddy reload` is a client of that API. `admin off` made the deploy unable to
      // finish, after migrating and seeding.
      expect(readFileSync(UAT_CADDYFILE, "utf8")).not.toMatch(/^\s*admin off/m);
    });

    it("UAT's database archives nothing and mounts no pgBackRest anything — §2b row 23", () => {
      // UAT NEVER RESTORES A PRODUCTION BACKUP (D1): a training box holding a real patient is a
      // DPDP incident wearing a training label. It follows that it has no repository at all —
      // and an `archive_command` pointing at a stanza that does not exist fills pg_wal until the
      // disk does, silently.
      expect(uatCompose).toMatch(/command: !override \["postgres"\]/);
      expect(uatCompose).toMatch(/env_file: !reset null/);
      expect(uatCompose).toMatch(/volumes: !override\n\s+- hmis_prod_pgdata:/);
      expect(uatCompose).not.toMatch(/pgbackrest/);
    });

    it("the production environment template carries neither the banner key nor the synthetic door", () => {
      // §2b row 22 and D5. Both are things only a NON-production deployment can turn on, which is
      // the only direction that fails safe: production does not switch the banner off, it never
      // had it.
      const example = readFileSync(ENV_EXAMPLE, "utf8");
      expect(example).not.toMatch(/HMIS_ENVIRONMENT_LABEL/);
      expect(example).not.toMatch(/HMIS_SYNTHETIC_DATA_OK/);
    });

    it("uat-reset.sh REFUSES production, and it is asked rather than read", () => {
      const r = spawnSync("bash", [UAT_RESET_SH], {
        encoding: "utf8",
        env: { ...process.env, HMIS_UAT_PROJECT: "hmis-prod", HMIS_TARGET: "uat", HMIS_DEPLOY_DIR: "/opt/hmis-uat" },
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/DROPS A DATABASE and will not run/);
      // and the deploy directory is checked too, independently of the project name
      const byDir = spawnSync("bash", [UAT_RESET_SH], {
        encoding: "utf8",
        env: { ...process.env, HMIS_UAT_PROJECT: "hmis-uat", HMIS_TARGET: "uat", HMIS_DEPLOY_DIR: "/opt/hmis-prod" },
      });
      expect(byDir.status).not.toBe(0);
      expect(byDir.stderr).toMatch(/that is production's/);
    });

    it("uat-reset.sh seeds the STANDARD lab catalogue, which ships in the image (#643)", () => {
      const sh = readFileSync(UAT_RESET_SH, "utf8");
      expect(sh).toMatch(/-e LAB_CATALOGUE=standard api node dist\/scripts\/seed-lab-catalogue\.js/);
    });

    it("uat-reset.sh step 4 notes and continues when nobody may seed the lab yet (#776)", () => {
      const sh = readFileSync(UAT_RESET_SH, "utf8");
      const step4 = sh.slice(sh.indexOf('step "4/5'), sh.indexOf('step "5/5'));
      // the catalogue seed acts as a REAL holder of lab.catalogue.manage — the check is not weakened…
      expect(step4).toMatch(/rp\.permission = 'lab\.catalogue\.manage'/);
      expect(step4).toMatch(/-e SEED_ACTOR_ID="\$LAB_ACTOR" -e LAB_CATALOGUE=standard api node dist\/scripts\/seed-lab-catalogue\.js/);
      // …and on a fresh database with no such person the reset says so instead of dying under set -e
      expect(step4).toMatch(/if \[ -n "\$LAB_ACTOR" \]; then[\s\S]*else[\s\S]*tools\/stage-standup\.mjs[\s\S]*fi/);
      for (const seed of ["seed-lab-catalogue.js", "seed-lab-demo.js", "seed-aerb-demo.js"]) {
        expect(step4).toMatch(new RegExp(`${seed.replace(".", "\\.")}[^\\n]*\\\\?\\n?\\s*\\|\\| note`));
      }
    });

    it("uat-reset.sh runs the DEPLOY'S seed list, in the deploy's order", () => {
      const source = readFileSync(UAT_RESET_SH, "utf8");
      const match = /for seed in ([\s\S]*?); do/.exec(source);
      if (match === null) throw new Error("uat-reset.sh: no seed loop — this parser is stale");
      const seeds = match[1]!.replace(/\\\n/g, " ").trim().split(/\s+/);
      expect(seeds[0]).toBe("seed-cursors.js");
      expect([...seeds.slice(1), "seed-roles.js"]).toEqual([...SEED_STEP_SCRIPTS]);
    });

    it("both new scripts parse", () => {
      for (const script of [UAT_RESET_SH]) {
        const r = spawnSync("bash", ["-n", script], { encoding: "utf8" });
        expect({ script, status: r.status, stderr: r.stderr }).toEqual({ script, status: 0, stderr: "" });
      }
    });
  });

  /**
   * THE CIPHER PASSPHRASE — the only UNRECOVERABLE failure the 2026-09-13 deploy-safety audit found.
   *
   * `deploy.sh` derives `$DEPLOY_DIR/.env.pgbackrest` on every production deploy. It used to
   * `cat >` that path — a truncate in place — with `PGBACKREST_REPO1_CIPHER_PASS` as the LAST line
   * written, and upstream it minted a fresh passphrase whenever it read that key back empty. The
   * two compose:
   *
   *   kill the deploy inside the heredoc  ->  the file exists and has no passphrase
   *   the next deploy reads it back empty ->  mints a NEW one, silently, reports success
   *   every backup already in the object store is ciphertext nobody can read, including us
   *
   * ═══ THESE TESTS RUN THE REAL LINES, THEY DO NOT RE-IMPLEMENT THEM ═══
   *
   * The block is EXTRACTED from `deploy.sh` by text and executed against stubs. A test that
   * re-implemented the logic would pass against a `deploy.sh` that had been reverted — it would be
   * asserting about its own copy. Extracting means the assertion is about the shipped script, and
   * it fails the day somebody puts `cat > "$PGBR_ENV"` back.
   *
   * === WHICH OF THESE FIVE ACTUALLY BITE - MEASURED, NOT ASSUMED ===
   *
   * The pre-fix behaviour was restored (truncate in place, mint on an empty read) and the suite
   * re-run. **Two of the five go red**: "REFUSES to mint" and "writes through a .tmp". The other
   * three pass against the defect, and that is recorded here rather than left to be rediscovered:
   *
   *   PRESERVES an existing passphrase   the old code preserved a PRESENT passphrase too, so this
   *                                      pins the property without discriminating
   *   mints exactly once, no file        identical on both sides - a first deploy was never the bug
   *   leaves no .tmp behind              passes TRIVIALLY against the defect, which creates no .tmp
   *                                      at all; it guards the new path's own litter
   *
   * Keeping all five is right - three pin properties that must not regress for other reasons - but
   * only two are evidence that the fix is present.
   */
  describe("the backup cipher passphrase is never absent from a file that exists", () => {
    /** Pull the derivation out of the shipped script and make it runnable in isolation. */
    function harness(): string {
      const from = deploySource.indexOf('CIPHER_PASS=""');
      const to = deploySource.indexOf("unset CIPHER_PASS R2_KEY_V R2_SECRET_V");
      expect(from).toBeGreaterThan(0);
      expect(to).toBeGreaterThan(from);
      const block = deploySource.slice(from, to);
      // Everything the block reads from its surroundings, stubbed — and `die` made observable.
      return [
        "set -euo pipefail",
        'die() { printf "DIED: %s\n" "$*" >&2; exit 9; }',
        'note() { :; }',
        'PGBR_ENV="$1"',
        'R2_ENV="/dev/null"',
        "R2_ENDPOINT_HOST=e; R2_BUCKET_V=b; R2_REGION_V=r; R2_KEY_V=k; R2_SECRET_V=s",
        block,
        'echo "OK"',
      ].join("\n");
    }

    function run(envPath: string): { status: number | null; stdout: string; stderr: string } {
      const r = spawnSync("bash", ["-c", harness(), "bash", envPath], { encoding: "utf8" });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    }

    let dir: string;
    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "pgbr-")); });
    afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

    it("PRESERVES an existing passphrase — the property every backup depends on", () => {
      const f = join(dir, ".env.pgbackrest");
      writeFileSync(f, "PGBACKREST_REPO1_CIPHER_PASS=keepme0123456789\n");
      const r = run(f);
      expect(r.status).toBe(0);
      expect(readFileSync(f, "utf8")).toContain("PGBACKREST_REPO1_CIPHER_PASS=keepme0123456789");
    });

    it("REFUSES to mint when the file exists but carries no passphrase — it does not 'repair' it", () => {
      // This is the damaged-file case: a killed deploy, a corrupt write, a hand edit. Minting here
      // is the unrecoverable act, and it used to be the default.
      const f = join(dir, ".env.pgbackrest");
      writeFileSync(f, "PGBACKREST_REPO1_S3_BUCKET=b\n");
      const r = run(f);
      expect(r.status).toBe(9);
      expect(r.stderr).toContain("REFUSING TO MINT A NEW ONE");
      // ...and it left the damaged file alone rather than overwriting the evidence.
      expect(readFileSync(f, "utf8")).toBe("PGBACKREST_REPO1_S3_BUCKET=b\n");
    });

    it("mints exactly once, when there is NO file at all", () => {
      const f = join(dir, ".env.pgbackrest");
      const r = run(f);
      expect(r.status).toBe(0);
      const first = readFileSync(f, "utf8").match(/^PGBACKREST_REPO1_CIPHER_PASS=(.+)$/m)?.[1];
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      // Re-running must preserve it, not mint a second one.
      expect(run(f).status).toBe(0);
      expect(readFileSync(f, "utf8")).toContain(`PGBACKREST_REPO1_CIPHER_PASS=${first!}`);
    });

    it("writes through a .tmp and renames — $PGBR_ENV is never the target of the heredoc", () => {
      // The atomic property, asserted where it lives. `mv` within one directory is a rename, so a
      // reader sees the whole old file or the whole new one and never a half-written one.
      const block = deploySource.slice(
        deploySource.indexOf('CIPHER_PASS=""'),
        deploySource.indexOf("unset CIPHER_PASS R2_KEY_V R2_SECRET_V"),
      );
      expect(block).toContain('cat > "$PGBR_ENV.tmp"');
      expect(block).not.toMatch(/cat > "\$PGBR_ENV"\s/);
      expect(block).toContain('mv -f "$PGBR_ENV.tmp" "$PGBR_ENV"');
      // A .tmp holding a live credential must not outlive a failure.
      expect(block).toContain(`trap 'rm -f "$PGBR_ENV.tmp"' EXIT`);
    });

    it("leaves no .tmp behind on the success path", () => {
      const f = join(dir, ".env.pgbackrest");
      expect(run(f).status).toBe(0);
      expect(existsSync(`${f}.tmp`)).toBe(false);
    });
  });

  it("does NOT let seed-roles' readiness verdict abort the deploy, and DOES let the gate", () => {
    // seed-roles' non-zero is a verdict about who HOLDS the roles — staffing, not configuration —
    // and no deploy can repair it. It is wrapped in an `if`; the gate is not, so `set -e` still
    // kills the deploy on a missing configuration row.
    expect(deploySource).toMatch(/if compose run --rm api node dist\/scripts\/seed-roles\.js; then/);
    expect(deploySource).toMatch(/^compose run --rm api node dist\/scripts\/check-config-present\.js$/m);
  });
});
