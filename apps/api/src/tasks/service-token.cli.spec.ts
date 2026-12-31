import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  main,
  RAW_TOKEN_NOT_PRINTED,
  type ServiceTokenCliOutput,
} from "./service-token.cli.js";
import type { ServiceTokenRepository } from "./service-token.repository.js";

/*
  A NYERS TOKEN KÖRNYEZETI VÁLTOZÓBÓL (task os-service-token-env, acrobot 74784). MI PIROSÍTJA: a token a kimenetre (stdout vagy stderr) kerül, ahol naplóba menne; a repository nem a változó értékét kapja
  (a lenyomatot belőle számolja); rossz előtag vagy rövid érték átmegy; a hibaüzenet az értéket idézi; a régi mód (generált token, egyszer kiírva) megváltozik.
*/
const GOOD = `svc_${"A1b2C3d4".repeat(5)}`; // svc_ + 40 characters

const harness = () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const created: { rawToken: string }[] = [];
  const repository = {
    create: async (input: { rawToken: string; name: string; slug: string }) => {
      created.push(input);
      return { id: "t1", name: input.name, slug: input.slug };
    },
  } as unknown as ServiceTokenRepository;
  const output: ServiceTokenCliOutput = {
    stdout: (value) => stdout.push(value),
    stderr: (value) => stderr.push(value),
  };
  return { repository, output, stdout, stderr, created };
};

const create = (extra: string[] = []) => [
  "create",
  "--slug",
  "webshop-wallet",
  "--name",
  "Webshop kártya",
  ...extra,
];

describe("service-token create --raw-token-env", () => {
  it("stores the token of the variable (its hash is the repository's business) and prints it NOWHERE", async () => {
    const h = harness();
    const code = await main(
      create(["--raw-token-env", "WALLET_TOKEN_RAW"]),
      h.repository,
      h.output,
      { WALLET_TOKEN_RAW: GOOD },
    );
    assert.equal(code, 0);
    assert.deepEqual(
      h.created.map((c) => c.rawToken),
      [GOOD],
    );
    const everything = h.stdout.join("") + h.stderr.join("");
    assert.equal(everything.includes(GOOD), false);
    assert.equal(everything.includes(GOOD.slice(4, 20)), false);
    assert.ok(h.stdout.join("").includes(RAW_TOKEN_NOT_PRINTED));
    assert.ok(h.stderr.join("").includes("WALLET_TOKEN_RAW"));
  });

  it("refuses a missing variable, a wrong prefix and a short value, naming the variable and never the value", async () => {
    const cases: [string, Record<string, string | undefined>][] = [
      ["missing", {}],
      ["empty", { WALLET_TOKEN_RAW: "  " }],
      ["prefix", { WALLET_TOKEN_RAW: `tok_${"x".repeat(40)}` }],
      ["short", { WALLET_TOKEN_RAW: "svc_kurta" }],
    ];
    for (const [nev, environment] of cases) {
      const h = harness();
      const code = await main(
        create(["--raw-token-env", "WALLET_TOKEN_RAW"]),
        h.repository,
        h.output,
        environment,
      );
      assert.equal(code, 1, nev);
      assert.deepEqual(h.created, [], nev);
      const message = h.stderr.join("");
      assert.ok(message.includes("WALLET_TOKEN_RAW"), nev);
      for (const value of Object.values(environment))
        if (value && value.trim())
          assert.equal(message.includes(value.trim()), false, nev);
    }
  });

  it("without the switch the old behaviour stays: a generated token, printed once", async () => {
    const h = harness();
    const code = await main(create(), h.repository, h.output, {});
    assert.equal(code, 0);
    const printed = JSON.parse(h.stdout.join("")) as { token: string };
    assert.match(printed.token, /^svc_/);
    assert.equal(h.created[0]!.rawToken, printed.token);
    assert.ok(h.stderr.join("").includes("csak most olvasható ki"));
  });
});
