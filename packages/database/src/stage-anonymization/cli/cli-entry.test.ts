import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

/*
  THE FOUR COMPILED CLI ENTRIES (task b7b-teszt-anonimizalas: the API image runs them with plain `node`, no tsx and no pnpm). WHAT TURNS
  THIS RED: an entry that no longer starts as compiled JavaScript (a TypeScript-only construct, a wrong relative import), or one that
  stops refusing a run with nothing configured. They run with an EMPTY environment, so nothing here reaches a database.
*/
const here = dirname(fileURLToPath(import.meta.url));

function run(entry: string, env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [join(here, entry)], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env },
  });
}

describe("the compiled stage CLI entries", () => {
  it("anonymize refuses an empty environment, naming the variables (exit 2)", () => {
    const result = run("anonymize.js");
    assert.equal(result.status, 2);
    assert.match(
      result.stderr,
      /missing environment variable\(s\): DATABASE_URL/,
    );
  });

  it("restore refuses an empty environment, naming the variables (exit 2)", () => {
    const result = run("restore.js");
    assert.equal(result.status, 2);
    assert.match(
      result.stderr,
      /missing environment variable\(s\): DATABASE_URL, STAGE_RESTORE_FROM_DATABASE/,
    );
  });

  it("trial reports its missing configuration as a failed check and exits 1", () => {
    const result = run("trial.js");
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout.trim()), {
      checks: [
        {
          name: "trial: DATABASE_URL and STAGE_TRIAL_PASSWORD must both be set",
          passed: false,
        },
      ],
    });
  });

  it("hash-password prints one hash line for a long enough password, and refuses a short one", () => {
    const password = "proba-jelszo-nem-valodi-12"; // scan-secrets: allow (an invented test password, not a credential)
    const ok = run("hash-password.js", { STAGE_ANON_PASSWORD: password });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout.trim(), /^\S+$/);
    assert.ok(!ok.stdout.includes(password));
    const short = run("hash-password.js", { STAGE_ANON_PASSWORD: "rovid" });
    assert.equal(short.status, 2);
    assert.equal(short.stdout, "");
  });
});
