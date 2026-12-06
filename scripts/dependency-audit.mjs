#!/usr/bin/env node
// Dependency audit for CI (Security Baseline B32, acrobot 31391).
//
// WHY: the docker-build-scan job already scans the api, web and partner IMAGES with Trivy and
// fails on fixable HIGH and CRITICAL findings. What never reaches an image was not looked at:
// the mobile app (its own npm lockfile) and the workspace's build and dev dependencies. On
// 2026-10-15 (main 2adaa57f) `pnpm audit` reported 16 high and 20 moderate in the workspace, and
// `npm audit` in apps/mobile 1 critical and 27 high.
//
// HOW: it runs the package manager's own audit on the lockfile (no new service, no token: the
// registry the install already uses answers it), and writes a summary to the job log and to
// $GITHUB_STEP_SUMMARY. pnpm comes from the workflow's pinned pnpm/action-setup; npm is pinned
// here (NPM_VERSION), because the npm that ships with Node 22 moves with the minor release.
//
// MODES:
//   report (default)  the step passes whatever it finds; the summary lists it. This is where it
//                     starts, so today's findings show before anything blocks a PR.
//   --strict          exit 1 when anything at or above --level (default high) is reported.
//   --exceptions <f>  accepted findings (Security Baseline 2.6, B32-E*): a JSON list of
//                     { id, advisory (GHSA-...), package, versions?, reason, remeasure }. A finding
//                     it matches (package, advisory and, when given, version) is listed apart and
//                     never fails the step. EVERY version of the finding must be one the exception
//                     names, and a finding with no known version never matches an exception that
//                     names versions (barracuda, #3245). npm's audit gives no version, so it is read
//                     from the lockfile in --dir (the finding's `nodes`). An npm finding that only inherits ("because of its
//                     dependency") is accepted when every dependency it names is. An exception no
//                     finding matches any more is listed as stale (to delete), not a failure. A
//                     file that cannot be read or has an incomplete entry is exit 2, like an audit.
// An audit that cannot be read (a network error, a changed output format) is never a clean
// result: exit 2 in both modes, with the reason, so "no findings" can only mean "looked, none".
//
// Usage:
//   node scripts/dependency-audit.mjs --tool pnpm|npm [--dir <path>] [--label <name>]
//                                     [--strict] [--level low|moderate|high|critical]
//                                     [--exceptions <exceptions.json>]
//                                     [--input <audit.json>]   (parse a saved audit; tests)
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const NPM_VERSION = "10.9.8";
const LEVELS = ["info", "low", "moderate", "high", "critical"];
const MAX_ROWS = 50;

function parseArgs(argv) {
  const args = {
    tool: "",
    dir: ".",
    label: "",
    strict: false,
    level: "high",
    input: "",
    exceptions: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--strict") args.strict = true;
    else if (
      [
        "--tool",
        "--dir",
        "--label",
        "--level",
        "--input",
        "--exceptions",
      ].includes(a)
    ) {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value`);
      args[a.slice(2)] = v;
      i += 1;
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!["pnpm", "npm"].includes(args.tool))
    throw new Error("--tool must be pnpm or npm");
  if (!LEVELS.includes(args.level))
    throw new Error(`--level must be one of ${LEVELS.join(", ")}`);
  return args;
}

function runAudit(tool, dir) {
  const [cmd, cmdArgs] =
    tool === "pnpm"
      ? ["pnpm", ["audit", "--json"]]
      : ["npx", ["--yes", `npm@${NPM_VERSION}`, "audit", "--json"]];
  const r = spawnSync(cmd, cmdArgs, {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw new Error(`could not run ${cmd}: ${r.error.message}`);
  // both tools exit non-zero when they find something: the JSON decides, not the exit code
  return r.stdout;
}

/**
 * The installed version of each lockfile path (`node_modules/<name>`), from the npm lockfile in `dir`. npm's audit names the
 * paths (`nodes`), not the versions; without a lockfile there are none, and a versioned exception then matches nothing.
 */
export function lockVersions(dir) {
  const lock = join(dir, "package-lock.json");
  if (!existsSync(lock)) return {};
  const packages = JSON.parse(readFileSync(lock, "utf8")).packages ?? {};
  return Object.fromEntries(
    Object.entries(packages)
      .filter(([, v]) => typeof v?.version === "string")
      .map(([path, v]) => [path, v.version]),
  );
}

/** Counts by severity and the findings, from either tool's JSON; throws if it cannot be read. */
export function summarize(tool, text, versionsOf = {}) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("the audit output is not JSON");
  }
  const counts = data?.metadata?.vulnerabilities;
  if (
    !counts ||
    typeof counts !== "object" ||
    !LEVELS.every((l) => Number.isInteger(counts[l]))
  ) {
    const why = data?.error
      ? `the audit reported an error: ${JSON.stringify(data.error).slice(0, 300)}`
      : "no severity counts in the audit output";
    throw new Error(why);
  }
  const items = [];
  if (tool === "pnpm") {
    for (const a of Object.values(data.advisories ?? {})) {
      const patched =
        typeof a.patched_versions === "string" &&
        a.patched_versions !== "<0.0.0";
      items.push({
        name: a.module_name,
        severity: a.severity,
        title: a.title ?? "",
        fix: patched ? a.patched_versions : "nincs",
        advisories: a.github_advisory_id ? [a.github_advisory_id] : [],
        versions: (a.findings ?? []).map((f) => f?.version).filter(Boolean),
        inherits: [],
      });
    }
  } else {
    for (const v of Object.values(data.vulnerabilities ?? {})) {
      const own = (v.via ?? []).filter((x) => x && typeof x === "object");
      const title = own.length
        ? own[0].title
        : `a függősége miatt: ${(v.via ?? []).join(", ")}`;
      const fix =
        v.fixAvailable === true
          ? "igen"
          : v.fixAvailable && typeof v.fixAvailable === "object"
            ? v.fixAvailable.isSemVerMajor
              ? "főverzió-váltással"
              : "igen"
            : "nincs";
      items.push({
        name: v.name,
        severity: v.severity,
        title,
        fix,
        advisories: own
          .map(
            (x) =>
              /GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/.exec(x.url ?? "")?.[0],
          )
          .filter(Boolean),
        versions: [
          ...new Set((v.nodes ?? []).map((n) => versionsOf[n]).filter(Boolean)),
        ],
        inherits: (v.via ?? []).filter((x) => typeof x === "string"),
      });
    }
  }
  return {
    counts: Object.fromEntries(LEVELS.map((l) => [l, counts[l]])),
    items,
  };
}

/**
 * The counts and the findings must agree on whether anything is at or above the level (barracuda,
 * #1702): strict mode decides from the findings, so a format change that keeps the counts but
 * moves the findings would otherwise pass "high 16" with zero items. A disagreement is "not
 * measurable", never clean.
 */
export function checkConsistent(level, { counts, items }) {
  const at = LEVELS.indexOf(level);
  const counted = LEVELS.slice(at).reduce((sum, l) => sum + counts[l], 0);
  const listed = items.filter((i) => LEVELS.indexOf(i.severity) >= at).length;
  if (counted > 0 !== listed > 0) {
    throw new Error(
      `the counts (${counted} at ${level} or above) and the findings (${listed}) disagree`,
    );
  }
}

const GHSA = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/;

/** Reads and checks the exceptions file; an unusable file throws (exit 2, never "no exceptions"). */
export function loadExceptions(text) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    throw new Error("the exceptions file is not JSON");
  }
  if (!Array.isArray(list))
    throw new Error("the exceptions file is not a list");
  for (const [n, e] of list.entries()) {
    const missing = ["id", "advisory", "package", "reason", "remeasure"].filter(
      (k) => typeof e?.[k] !== "string" || !e[k].trim(),
    );
    if (missing.length)
      throw new Error(`exception #${n + 1} lacks ${missing.join(", ")}`);
    if (!GHSA.test(e.advisory))
      throw new Error(
        `exception ${e.id}: advisory is not a GHSA id (${e.advisory})`,
      );
    if (
      e.versions !== undefined &&
      !(
        Array.isArray(e.versions) &&
        e.versions.every((v) => typeof v === "string")
      )
    )
      throw new Error(`exception ${e.id}: versions must be a list of strings`);
  }
  return list;
}

/**
 * Which findings the exceptions accept (by index), and which exceptions matched nothing. An npm
 * finding that only inherits is accepted when every dependency it names is an accepted finding.
 */
export function applyExceptions(items, exceptions) {
  const byItem = new Map();
  // per entry, not per id: two entries may share an id (one decision, two advisories), and each must be checked
  const used = new Set();
  const partial = new Map();
  items.forEach((item, idx) => {
    const same = exceptions.filter(
      (e) => e.package === item.name && item.advisories.includes(e.advisory),
    );
    const hit = same.find(
      (e) =>
        !e.versions ||
        (item.versions.length > 0 &&
          item.versions.every((v) => e.versions.includes(v))),
    );
    if (hit) {
      byItem.set(idx, hit.id);
      used.add(hit);
      return;
    }
    // the package and advisory match, but the finding also has a version the exception does not name: not accepted, and
    // not stale either (the audit still reports what the exception was for)
    for (const e of same)
      partial.set(e, [
        ...(partial.get(e) ?? []),
        ...(item.versions.length
          ? item.versions.filter((v) => !e.versions.includes(v))
          : ["ismeretlen verzió"]),
      ]);
  });
  for (let changed = true; changed;) {
    changed = false;
    items.forEach((item, idx) => {
      if (byItem.has(idx) || item.advisories.length || !item.inherits.length)
        return;
      const deps = item.inherits.map((name) =>
        items.findIndex((i) => i.name === name),
      );
      if (deps.every((d) => d >= 0 && byItem.has(d))) {
        byItem.set(
          idx,
          [...new Set(deps.map((d) => byItem.get(d)))].join(", "),
        );
        changed = true;
      }
    });
  }
  return {
    accepted: byItem,
    partial: [...partial].filter(([e]) => !used.has(e)),
    stale: exceptions.filter((e) => !used.has(e) && !partial.has(e)),
  };
}

export function report(
  { tool, label, level, strict },
  { counts, items },
  exceptions = [],
) {
  const at = LEVELS.indexOf(level);
  const { accepted, partial, stale } = applyExceptions(items, exceptions);
  const atLevel = items
    .map((item, idx) => ({ ...item, accepted: accepted.get(idx) }))
    .filter((i) => LEVELS.indexOf(i.severity) >= at);
  const shown = atLevel
    .filter((i) => !i.accepted)
    .sort(
      (a, b) =>
        LEVELS.indexOf(b.severity) - LEVELS.indexOf(a.severity) ||
        a.name.localeCompare(b.name),
    );
  const over = shown.length;
  const cell = (s) => String(s).replaceAll("|", "/").replaceAll("\n", " ");
  const lines = [
    `### Függőség-vizsgálat: ${label || tool} (${tool})`,
    "",
    `critical ${counts.critical}, high ${counts.high}, moderate ${counts.moderate}, low ${counts.low}, info ${counts.info}`,
    "",
    strict
      ? `Szigorú mód: a lépés ${over ? "BUKIK" : "átmegy"} (${over} tétel ${level} vagy súlyosabb).`
      : `Jelentő mód: a lépés nem bukik; ${over} tétel ${level} vagy súlyosabb.`,
  ];
  if (over) {
    lines.push(
      "",
      "| csomag | súlyosság | mi | javítás |",
      "|---|---|---|---|",
    );
    for (const i of shown.slice(0, MAX_ROWS))
      lines.push(
        `| ${cell(i.name)} | ${i.severity} | ${cell(i.title)} | ${cell(i.fix)} |`,
      );
    if (over > MAX_ROWS) lines.push("", `... és még ${over - MAX_ROWS}.`);
  }
  const kept = atLevel.filter((i) => i.accepted);
  if (kept.length) {
    lines.push(
      "",
      `Elfogadott kivétel (nem buktat): ${kept.length}`,
      "",
      "| csomag | súlyosság | mi | kivétel |",
      "|---|---|---|---|",
    );
    for (const i of kept)
      lines.push(
        `| ${cell(i.name)} | ${i.severity} | ${cell(i.title)} | ${cell(i.accepted)} |`,
      );
  }
  if (partial.length)
    lines.push(
      "",
      `Részleges kivétel (a lelet olyan verziót is tartalmaz, amit a kivétel nem nevez meg; az nem elfogadott): ${partial.map(([e, v]) => `${e.id} ${e.package} ${e.advisory}, nem fedett: ${[...new Set(v)].join(", ")}`).join("; ")}`,
    );
  if (stale.length)
    lines.push(
      "",
      `Elavult kivétel (az audit már nem jelenti, törölhető): ${stale.map((e) => `${e.id} ${e.package} ${e.advisory}`).join("; ")}`,
    );
  return { text: lines.join("\n") + "\n", fail: strict && over > 0 };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`dependency-audit: ${e.message}`);
    process.exit(2);
  }
  let summary;
  let exceptions = [];
  try {
    const text = args.input
      ? readFileSync(args.input, "utf8")
      : runAudit(args.tool, args.dir);
    summary = summarize(
      args.tool,
      text,
      args.tool === "npm" ? lockVersions(args.dir) : {},
    );
    checkConsistent(args.level, summary);
    exceptions = args.exceptions
      ? loadExceptions(readFileSync(args.exceptions, "utf8"))
      : [];
  } catch (e) {
    const msg = `NEM MÉRHETŐ (${args.label || args.tool}): ${e.message}`;
    console.error(`::error::${msg}`);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### Függőség-vizsgálat\n\n${msg}\n`,
      );
    process.exit(2);
  }
  const out = report(args, summary, exceptions);
  process.stdout.write(out.text);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, out.text + "\n");
  process.exit(out.fail ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
