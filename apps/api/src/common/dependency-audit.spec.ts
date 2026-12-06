import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

/**
 * The CI dependency audit (`scripts/dependency-audit.mjs`, Security Baseline B32). WHAT TURNS
 * THIS RED:
 *   - report mode failing the step, or strict mode passing with a finding at the level;
 *   - a finding below the level shown or counted as a failure;
 *   - an unreadable audit (not JSON, an error object, no severity counts) read as clean
 *     instead of exit 2 in both modes;
 *   - the pnpm or the npm format losing the package, the title or the fix column;
 *   - the summary not reaching $GITHUB_STEP_SUMMARY;
 *   - an accepted exception (Baseline 2.6) still failing strict mode, or one that does not match
 *     (another version, another advisory) letting a finding pass; an npm finding that only
 *     inherits from accepted ones failing; a stale exception not named; an unusable exceptions
 *     file read as "no exceptions" instead of exit 2.
 * The fixtures are trimmed copies of real entries from the 2026-10-15 audits of main
 * (2adaa57f), not invented shapes.
 */

function futtat(
  args: string[],
  env: NodeJS.ProcessEnv = {},
): { kod: number; kimenet: string } {
  try {
    const kimenet = execFileSync(
      process.execPath,
      [
        join(process.cwd(), "..", "..", "scripts", "dependency-audit.mjs"),
        ...args,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GITHUB_STEP_SUMMARY: "", ...env },
      },
    );
    return { kod: 0, kimenet };
  } catch (hiba) {
    const h = hiba as { status?: number; stdout?: string; stderr?: string };
    return {
      kod: h.status ?? -1,
      kimenet: `${h.stdout ?? ""}${h.stderr ?? ""}`,
    };
  }
}

const dir = mkdtempSync(join(tmpdir(), "dependency-audit-"));
function fajl(nev: string, tartalom: unknown): string {
  const p = join(dir, nev);
  writeFileSync(
    p,
    typeof tartalom === "string" ? tartalom : JSON.stringify(tartalom),
  );
  return p;
}

const PNPM = fajl("pnpm.json", {
  actions: [],
  advisories: {
    "1130718": {
      id: 1130718,
      module_name: "undici",
      severity: "high",
      title:
        "undici vulnerable to cross-user information disclosure and parse-time crash via degenerate private cache directives",
      patched_versions: ">=7.29.0",
      github_advisory_id: "GHSA-4cwx-7wf7-3272",
    },
    "1240038": {
      id: 1240038,
      module_name: "undici",
      severity: "low",
      title:
        "undici vulnerable to downstream response splitting via retry interceptor",
      patched_versions: ">=7.29.1",
      github_advisory_id: "GHSA-r53p-7pc4-xj5r",
    },
  },
  muted: [],
  metadata: {
    vulnerabilities: { info: 0, low: 1, moderate: 0, high: 1, critical: 0 },
  },
});

const PNPM_ALACSONY = fajl("pnpm-low.json", {
  advisories: {
    "1240038": {
      id: 1240038,
      module_name: "undici",
      severity: "low",
      title:
        "undici vulnerable to downstream response splitting via retry interceptor",
      patched_versions: ">=7.29.1",
    },
  },
  metadata: {
    vulnerabilities: { info: 0, low: 1, moderate: 0, high: 0, critical: 0 },
  },
});

const NPM = fajl("npm.json", {
  auditReportVersion: 2,
  vulnerabilities: {
    "shell-quote": {
      name: "shell-quote",
      severity: "critical",
      isDirect: false,
      via: [
        {
          source: 1241332,
          name: "shell-quote",
          dependency: "shell-quote",
          title:
            "shell-quote: `quote()` command injection via a line terminator in a token after a `{ comment }` token",
          url: "https://github.com/advisories/GHSA-pqg4-j6r4-53mv",
          severity: "critical",
          range: ">=1.8.4 <1.11.0",
        },
      ],
      effects: [],
      range: "1.8.4 - 1.10.0",
      nodes: [],
      fixAvailable: true,
    },
    "@expo/config": {
      name: "@expo/config",
      severity: "high",
      isDirect: false,
      via: ["@expo/config-plugins"],
      effects: [],
      range: "*",
      nodes: [],
      fixAvailable: { name: "expo", version: "57.0.0", isSemVerMajor: true },
    },
  },
  metadata: {
    vulnerabilities: {
      info: 0,
      low: 0,
      moderate: 0,
      high: 1,
      critical: 1,
      total: 2,
    },
  },
});

describe("dependency-audit (B32)", () => {
  it("AUDIT-REPORT: report mode passes and lists only what is at or above the level", () => {
    const r = futtat([
      "--tool",
      "pnpm",
      "--label",
      "workspace",
      "--input",
      PNPM,
    ]);
    assert.equal(r.kod, 0, "AUDIT-REPORT exit");
    assert.match(
      r.kimenet,
      /critical 0, high 1, moderate 0, low 1, info 0/,
      "AUDIT-REPORT counts",
    );
    assert.match(
      r.kimenet,
      /\| undici \| high \| undici vulnerable to cross-user information disclosure/,
      "AUDIT-REPORT high row",
    );
    assert.match(r.kimenet, /\| >=7\.29\.0 \|/, "AUDIT-REPORT fix column");
    assert.doesNotMatch(
      r.kimenet,
      /retry interceptor/,
      "AUDIT-REPORT low row hidden",
    );
  });

  it("AUDIT-STRICT: strict mode fails on a finding at the level, and passes below it", () => {
    assert.equal(
      futtat(["--tool", "pnpm", "--strict", "--input", PNPM]).kod,
      1,
      "AUDIT-STRICT high",
    );
    assert.equal(
      futtat(["--tool", "pnpm", "--strict", "--input", PNPM_ALACSONY]).kod,
      0,
      "AUDIT-STRICT low only",
    );
    assert.equal(
      futtat([
        "--tool",
        "pnpm",
        "--strict",
        "--level",
        "low",
        "--input",
        PNPM_ALACSONY,
      ]).kod,
      1,
      "AUDIT-STRICT level low",
    );
  });

  it("AUDIT-NPM: the npm format gives the package, its own title or what it inherits, and the fix", () => {
    const r = futtat(["--tool", "npm", "--strict", "--input", NPM]);
    assert.equal(r.kod, 1, "AUDIT-NPM exit");
    assert.match(
      r.kimenet,
      /\| shell-quote \| critical \| shell-quote: `quote\(\)` command injection/,
      "AUDIT-NPM own title",
    );
    assert.match(
      r.kimenet,
      /\| @expo\/config \| high \| a függősége miatt: @expo\/config-plugins \| főverzió-váltással \|/,
      "AUDIT-NPM inherited",
    );
    const rows = r.kimenet
      .split("\n")
      .filter((l) => l.startsWith("| ") && !l.startsWith("| csomag"));
    assert.deepEqual(
      rows.map((l) => l.split(" | ")[1]),
      ["critical", "high"],
      "AUDIT-NPM order",
    );
  });

  it("AUDIT-UNREADABLE: not JSON, an error object, or no counts is exit 2 in both modes, never clean", () => {
    const hibaJson = fajl("error.json", {
      error: {
        code: "ENOTFOUND",
        summary: "request to https://registry.npmjs.org failed",
      },
    });
    const rossz = [
      fajl("garbage.json", "not json at all"),
      hibaJson,
      fajl("nocounts.json", { advisories: {}, metadata: {} }),
    ];
    const kodok = rossz.flatMap((p) => [
      futtat(["--tool", "npm", "--input", p]).kod,
      futtat(["--tool", "npm", "--strict", "--input", p]).kod,
    ]);
    assert.deepEqual(kodok, [2, 2, 2, 2, 2, 2], "AUDIT-UNREADABLE codes");
    assert.match(
      futtat(["--tool", "npm", "--input", hibaJson]).kimenet,
      /NEM MÉRHETŐ .*ENOTFOUND/,
      "AUDIT-UNREADABLE reason",
    );
  });

  it("AUDIT-CONSISTENT: counts and findings that disagree are exit 2 in both modes, never a green strict run", () => {
    const szamSzerint = fajl("counts-only.json", {
      advisories: {},
      metadata: {
        vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 },
      },
    });
    const tetelSzerint = fajl("items-only.json", {
      vulnerabilities: {
        "shell-quote": {
          name: "shell-quote",
          severity: "critical",
          via: [],
          fixAvailable: true,
        },
      },
      metadata: {
        vulnerabilities: {
          info: 0,
          low: 0,
          moderate: 0,
          high: 0,
          critical: 0,
          total: 0,
        },
      },
    });
    const kodok = [
      futtat(["--tool", "pnpm", "--input", szamSzerint]).kod,
      futtat(["--tool", "pnpm", "--strict", "--input", szamSzerint]).kod,
      futtat(["--tool", "npm", "--input", tetelSzerint]).kod,
      futtat(["--tool", "npm", "--strict", "--input", tetelSzerint]).kod,
    ];
    assert.deepEqual(kodok, [2, 2, 2, 2], "AUDIT-CONSISTENT codes");
    assert.match(
      futtat(["--tool", "pnpm", "--strict", "--input", szamSzerint]).kimenet,
      /NEM MÉRHETŐ .*disagree/,
      "AUDIT-CONSISTENT reason",
    );
  });

  const KIVETEL = (tetelek: unknown) =>
    fajl(`kivetel-${Math.random().toString(36).slice(2)}.json`, tetelek);
  const UNDICI_KIVETEL = {
    id: "B32-E9",
    advisory: "GHSA-4cwx-7wf7-3272",
    package: "undici",
    reason: "teszt",
    remeasure: "teszt",
  };
  const PNPM_VERZIOVAL = fajl("pnpm-ver.json", {
    advisories: {
      "1130718": {
        id: 1130718,
        module_name: "undici",
        severity: "high",
        title: "undici vulnerable to cross-user information disclosure",
        patched_versions: ">=7.29.0",
        github_advisory_id: "GHSA-4cwx-7wf7-3272",
        findings: [{ version: "7.28.0", paths: ["apps__api>undici"] }],
      },
    },
    metadata: {
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 },
    },
  });
  const NPM_OROKOLT = fajl("npm-orokolt.json", {
    auditReportVersion: 2,
    vulnerabilities: {
      "shell-quote": {
        name: "shell-quote",
        severity: "critical",
        via: [
          {
            name: "shell-quote",
            title: "shell-quote: `quote()` command injection",
            url: "https://github.com/advisories/GHSA-pqg4-j6r4-53mv",
            severity: "critical",
          },
        ],
        fixAvailable: true,
      },
      "@expo/cli": {
        name: "@expo/cli",
        severity: "high",
        via: ["shell-quote"],
        fixAvailable: true,
      },
    },
    metadata: {
      vulnerabilities: {
        info: 0,
        low: 0,
        moderate: 0,
        high: 1,
        critical: 1,
        total: 2,
      },
    },
  });

  it("AUDIT-EXCEPTION: an accepted finding passes strict mode and is listed apart; without the list it fails", () => {
    const kivetel = KIVETEL([UNDICI_KIVETEL]);
    const vele = futtat([
      "--tool",
      "pnpm",
      "--strict",
      "--input",
      PNPM_VERZIOVAL,
      "--exceptions",
      kivetel,
    ]);
    assert.equal(vele.kod, 0, "AUDIT-EXCEPTION accepted passes");
    assert.match(
      vele.kimenet,
      /Elfogadott kivétel \(nem buktat\): 1/,
      "AUDIT-EXCEPTION listed",
    );
    assert.match(
      vele.kimenet,
      /\| undici \| high \| .* \| B32-E9 \|/,
      "AUDIT-EXCEPTION id shown",
    );
    assert.equal(
      futtat(["--tool", "pnpm", "--strict", "--input", PNPM_VERZIOVAL]).kod,
      1,
      "AUDIT-EXCEPTION without the list",
    );
  });

  it("AUDIT-EXCEPTION-MISMATCH: another version or another advisory is not accepted", () => {
    const masVerzio = KIVETEL([{ ...UNDICI_KIVETEL, versions: ["7.27.0"] }]);
    assert.equal(
      futtat([
        "--tool",
        "pnpm",
        "--strict",
        "--input",
        PNPM_VERZIOVAL,
        "--exceptions",
        masVerzio,
      ]).kod,
      1,
      "AUDIT-EXCEPTION-MISMATCH version",
    );
    const masAdvisory = KIVETEL([
      { ...UNDICI_KIVETEL, advisory: "GHSA-r53p-7pc4-xj5r" },
    ]);
    assert.equal(
      futtat([
        "--tool",
        "pnpm",
        "--strict",
        "--input",
        PNPM_VERZIOVAL,
        "--exceptions",
        masAdvisory,
      ]).kod,
      1,
      "AUDIT-EXCEPTION-MISMATCH advisory",
    );
    const sajatVerzio = KIVETEL([{ ...UNDICI_KIVETEL, versions: ["7.28.0"] }]);
    assert.equal(
      futtat([
        "--tool",
        "pnpm",
        "--strict",
        "--input",
        PNPM_VERZIOVAL,
        "--exceptions",
        sajatVerzio,
      ]).kod,
      0,
      "AUDIT-EXCEPTION-MISMATCH own version",
    );
  });

  it("AUDIT-EXCEPTION-VERSIONS: every version of the finding must be accepted, and a versionless finding never matches a versioned exception", () => {
    // barracuda #3245: one pnpm advisory lists every affected version; an exception for one of them must not pass the other
    const ketVerzio = fajl("pnpm-two-versions.json", {
      advisories: {
        "1130718": {
          id: 1130718,
          module_name: "undici",
          severity: "high",
          title: "undici vulnerable to cross-user information disclosure",
          patched_versions: ">=7.29.0",
          github_advisory_id: "GHSA-4cwx-7wf7-3272",
          findings: [
            { version: "7.28.0", paths: ["apps__api>undici"] },
            { version: "7.16.0", paths: ["apps__web>undici"] },
          ],
        },
      },
      metadata: {
        vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 },
      },
    });
    assert.equal(
      futtat([
        "--tool",
        "pnpm",
        "--strict",
        "--input",
        ketVerzio,
        "--exceptions",
        KIVETEL([{ ...UNDICI_KIVETEL, versions: ["7.28.0"] }]),
      ]).kod,
      1,
      "AUDIT-EXCEPTION-VERSIONS one of two",
    );
    assert.equal(
      futtat([
        "--tool",
        "pnpm",
        "--strict",
        "--input",
        ketVerzio,
        "--exceptions",
        KIVETEL([{ ...UNDICI_KIVETEL, versions: ["7.28.0", "7.16.0"] }]),
      ]).kod,
      0,
      "AUDIT-EXCEPTION-VERSIONS both",
    );
    // the existing PNPM fixture has no findings, so its item has no version
    assert.equal(
      futtat([
        "--tool",
        "pnpm",
        "--strict",
        "--input",
        PNPM,
        "--exceptions",
        KIVETEL([{ ...UNDICI_KIVETEL, versions: ["7.28.0"] }]),
      ]).kod,
      1,
      "AUDIT-EXCEPTION-VERSIONS versionless",
    );
  });

  it("AUDIT-EXCEPTION-PARTIAL: an exception that covers only some versions is named as partial, not as stale", () => {
    const r = futtat([
      "--tool",
      "pnpm",
      "--input",
      fajl("pnpm-partial.json", {
        advisories: {
          "1": {
            module_name: "glob",
            severity: "moderate",
            title: "Glob: Absolute ignore pattern bypassed",
            patched_versions: ">=14.0.6",
            github_advisory_id: "GHSA-c6wh-w8c3-cv3g",
            findings: [
              { version: "13.0.6", paths: ["apps__api>glob"] },
              { version: "7.2.3", paths: ["apps__api>exceljs>glob"] },
            ],
          },
        },
        metadata: {
          vulnerabilities: {
            info: 0,
            low: 0,
            moderate: 1,
            high: 0,
            critical: 0,
          },
        },
      }),
      "--level",
      "moderate",
      "--exceptions",
      KIVETEL([
        {
          id: "B32-E3",
          advisory: "GHSA-c6wh-w8c3-cv3g",
          package: "glob",
          versions: ["7.2.3"],
          reason: "teszt",
          remeasure: "teszt",
        },
      ]),
    ]);
    assert.match(
      r.kimenet,
      /Részleges kivétel .*B32-E3 glob GHSA-c6wh-w8c3-cv3g, nem fedett: 13\.0\.6/,
      "AUDIT-EXCEPTION-PARTIAL named",
    );
    assert.doesNotMatch(
      r.kimenet,
      /Elavult kivétel/,
      "AUDIT-EXCEPTION-PARTIAL not stale",
    );
  });

  it("AUDIT-EXCEPTION-SAME-ID: two entries with one id are checked one by one; the unmatched one is stale", () => {
    const r = futtat([
      "--tool",
      "pnpm",
      "--strict",
      "--input",
      PNPM_VERZIOVAL,
      "--exceptions",
      KIVETEL([
        UNDICI_KIVETEL,
        {
          ...UNDICI_KIVETEL,
          advisory: "GHSA-ggr8-5vv4-36mx",
          package: "deepmerge-ts",
        },
      ]),
    ]);
    assert.equal(r.kod, 0, "AUDIT-EXCEPTION-SAME-ID exit");
    assert.match(
      r.kimenet,
      /Elavult kivétel .*B32-E9 deepmerge-ts GHSA-ggr8-5vv4-36mx/,
      "AUDIT-EXCEPTION-SAME-ID stale named",
    );
  });

  it("AUDIT-EXCEPTION-NPM-VERSION: an npm finding's version comes from the lockfile's nodes, and is matched", () => {
    const projekt = mkdtempSync(join(tmpdir(), "dependency-audit-npm-"));
    writeFileSync(
      join(projekt, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { "node_modules/shell-quote": { version: "1.8.4" } },
      }),
    );
    const audit = fajl("npm-nodes.json", {
      auditReportVersion: 2,
      vulnerabilities: {
        "shell-quote": {
          name: "shell-quote",
          severity: "critical",
          via: [
            {
              name: "shell-quote",
              title: "shell-quote: `quote()` command injection",
              url: "https://github.com/advisories/GHSA-pqg4-j6r4-53mv",
              severity: "critical",
            },
          ],
          nodes: ["node_modules/shell-quote"],
          fixAvailable: true,
        },
      },
      metadata: {
        vulnerabilities: {
          info: 0,
          low: 0,
          moderate: 0,
          high: 0,
          critical: 1,
          total: 1,
        },
      },
    });
    const kivetel = (versions: string[]) =>
      KIVETEL([
        {
          id: "B32-E8",
          advisory: "GHSA-pqg4-j6r4-53mv",
          package: "shell-quote",
          versions,
          reason: "teszt",
          remeasure: "teszt",
        },
      ]);
    assert.equal(
      futtat([
        "--tool",
        "npm",
        "--dir",
        projekt,
        "--strict",
        "--input",
        audit,
        "--exceptions",
        kivetel(["1.8.4"]),
      ]).kod,
      0,
      "AUDIT-EXCEPTION-NPM-VERSION own version",
    );
    assert.equal(
      futtat([
        "--tool",
        "npm",
        "--dir",
        projekt,
        "--strict",
        "--input",
        audit,
        "--exceptions",
        kivetel(["1.8.3"]),
      ]).kod,
      1,
      "AUDIT-EXCEPTION-NPM-VERSION other version",
    );
  });

  it("AUDIT-EXCEPTION-NPM: a finding that only inherits is accepted when its source is, not otherwise", () => {
    const kivetel = KIVETEL([
      {
        id: "B32-E8",
        advisory: "GHSA-pqg4-j6r4-53mv",
        package: "shell-quote",
        reason: "teszt",
        remeasure: "teszt",
      },
    ]);
    assert.equal(
      futtat([
        "--tool",
        "npm",
        "--strict",
        "--input",
        NPM_OROKOLT,
        "--exceptions",
        kivetel,
      ]).kod,
      0,
      "AUDIT-EXCEPTION-NPM inherited accepted",
    );
    assert.equal(
      futtat(["--tool", "npm", "--strict", "--input", NPM_OROKOLT]).kod,
      1,
      "AUDIT-EXCEPTION-NPM without",
    );
    // the real fixture: @expo/config inherits from a package the audit does not list, so it stays
    assert.equal(
      futtat([
        "--tool",
        "npm",
        "--strict",
        "--input",
        NPM,
        "--exceptions",
        kivetel,
      ]).kod,
      1,
      "AUDIT-EXCEPTION-NPM unknown source",
    );
  });

  it("AUDIT-EXCEPTION-STALE: an exception no finding matches is named, and does not fail", () => {
    const r = futtat([
      "--tool",
      "pnpm",
      "--strict",
      "--input",
      PNPM_ALACSONY,
      "--exceptions",
      KIVETEL([UNDICI_KIVETEL]),
    ]);
    assert.equal(r.kod, 0, "AUDIT-EXCEPTION-STALE exit");
    assert.match(
      r.kimenet,
      /Elavult kivétel .*B32-E9 undici GHSA-4cwx-7wf7-3272/,
      "AUDIT-EXCEPTION-STALE named",
    );
  });

  it("AUDIT-EXCEPTION-UNUSABLE: a broken exceptions file is exit 2 in both modes, never 'no exceptions'", () => {
    for (const [nev, tartalom] of [
      ["nem JSON", "{"],
      ["nem lista", { id: "x" }],
      [
        "hianyzo mezo",
        [
          {
            id: "B32-E9",
            advisory: "GHSA-4cwx-7wf7-3272",
            package: "undici",
            reason: "teszt",
          },
        ],
      ],
      ["nem GHSA", [{ ...UNDICI_KIVETEL, advisory: "CVE-2026-1" }]],
    ] as const) {
      const f = KIVETEL(tartalom);
      for (const mod of [[], ["--strict"]]) {
        const r = futtat([
          "--tool",
          "pnpm",
          ...mod,
          "--input",
          PNPM,
          "--exceptions",
          f,
        ]);
        assert.equal(
          r.kod,
          2,
          `AUDIT-EXCEPTION-UNUSABLE ${nev} ${mod.join("")}`,
        );
        assert.match(
          r.kimenet,
          /NEM MÉRHETŐ/,
          `AUDIT-EXCEPTION-UNUSABLE ${nev} reason`,
        );
      }
    }
  });

  it("AUDIT-SUMMARY: the summary is appended to GITHUB_STEP_SUMMARY", () => {
    const summary = fajl("summary.md", "");
    futtat(["--tool", "npm", "--label", "mobile", "--input", NPM], {
      GITHUB_STEP_SUMMARY: summary,
    });
    assert.match(
      readFileSync(summary, "utf8"),
      /### Függőség-vizsgálat: mobile \(npm\)/,
      "AUDIT-SUMMARY",
    );
  });
});
