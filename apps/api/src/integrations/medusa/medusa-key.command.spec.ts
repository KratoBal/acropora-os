import assert from "node:assert/strict";
import { createHash, scryptSync } from "node:crypto";
import { describe, it } from "node:test";

import type { MedusaConnectionView } from "@acropora/types";

import type { MedusaIntegrationState } from "./medusa-connection.types.js";
import { newWebshopKey, runKeyCommand } from "./medusa-key.command.js";

/**
 * THE WEBSHOP'S KEY, MADE BY THE OS. RED when: the key itself reaches the output; what is printed does not belong to the key that was kept; a
 * mistyped argument replaces the key; asking for the state writes; a refused key passes for a good one.
 */
const NOW = new Date("2027-01-02T10:00:00.000Z");
const view = (
  kind: MedusaConnectionView["state"]["kind"],
  status: MedusaConnectionView["verification"]["status"],
) =>
  ({
    state: { kind, source: null, detail: "401", status: null },
    verification: { status, checkedAt: null, code: null },
  }) as unknown as MedusaConnectionView;

function run(argv: string[], options: { refused?: boolean } = {}) {
  const lines: string[] = [];
  const kept: unknown[][] = [];
  let tests = 0;
  const service = {
    probe: async (): Promise<MedusaIntegrationState> =>
      options.refused
        ? {
            kind: "auth-or-permission-failure",
            status: 401,
            detail: "401",
          }
        : { kind: "ready", source: "database" },
    replaceCredential: async (...args: unknown[]) => {
      kept.push(args);
      return view("auth-or-permission-failure", "FAILED");
    },
    testStoredCredential: async () => {
      tests += 1;
      return options.refused
        ? view("auth-or-permission-failure", "FAILED")
        : view("ready", "SUCCESS");
    },
  };
  return runKeyCommand(
    argv,
    service,
    async () => (options.refused ? null : "sk_abc***def"),
    (line) => lines.push(line),
    () => NOW,
  ).then((code) => ({ code, lines, kept, tests }));
}

describe("the webshop's key from the command line", () => {
  it("is stored by the webshop as Medusa stores its own", () => {
    const { key, stored } = newWebshopKey((size) =>
      Buffer.alloc(size, size === 32 ? 0xab : 0x01),
    );
    assert.equal(key, `sk_${"ab".repeat(32)}`);
    const [redacted, salt, hash] = stored.split(":");
    assert.deepEqual([redacted, salt], ["sk_aba***bab", "01".repeat(16)]);
    // measured with the api-key module of Medusa 2.24.2 on the same key and salt
    assert.equal(
      createHash("sha256").update(hash!).digest("hex").slice(0, 16),
      "4feffdbde8ba0552",
    );
  });

  it("--new keeps a new key and prints only what the webshop is given of it", async () => {
    const [first, second] = [await run(["--new"]), await run(["--new"])];
    const [key, by, at] = first.kept[0] as [string, null, Date];
    assert.match(key, /^sk_[0-9a-f]{64}$/);
    assert.deepEqual([first.code, by, at], [0, null, NOW]);
    const [, salt, hash] =
      /^SECRET_KEY_NEXT=sk_[0-9a-f]{3}\*{3}[0-9a-f]{3}:([0-9a-f]{32}):([0-9a-f]{128})$/.exec(
        first.lines[0]!,
      )!;
    // the second line is the first one in groups, with no run a log filter would mask
    assert.equal(first.lines.length, 2);
    assert.equal(
      first.lines[1]!.replace("in groups: ", "SECRET_KEY_NEXT=").replaceAll(
        " ",
        "",
      ),
      first.lines[0],
    );
    assert.doesNotMatch(first.lines[1]!, /[0-9a-f]{17}/);
    assert.equal(scryptSync(key, salt!, 64).toString("hex"), hash);
    assert.ok(!first.lines.join("\n").includes(key.slice(3, 20)));
    assert.notEqual(second.kept[0]![0], key);
  });

  it("without an argument it only asks, and says when the webshop refuses", async () => {
    const good = await run([]);
    assert.deepEqual([good.code, good.kept, good.tests], [0, [], 0]);
    assert.match(good.lines[0]!, /^sk_abc\*{3}def: .*elfogadja/);
    const bad = await run([], { refused: true });
    assert.equal(bad.code, 1);
    assert.match(bad.lines[0]!, /^-: .*nem fogadta el/);
  });

  it("--test records the trial, and a refused key ends with 1", async () => {
    const good = await run(["--test"]);
    assert.deepEqual([good.code, good.kept, good.tests], [0, [], 1]);
    assert.equal((await run(["--test"], { refused: true })).code, 1);
  });

  it("anything else is refused and touches nothing", async () => {
    for (const argv of [
      ["new"],
      ["--New"],
      ["--new", "x"],
      ["--test", "--new"],
    ]) {
      const { code, kept, tests } = await run(argv);
      assert.deepEqual([code, kept, tests], [2, [], 0], argv.join(" "));
    }
  });
});
