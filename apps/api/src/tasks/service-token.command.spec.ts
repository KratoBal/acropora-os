import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_DAILY_LIMIT,
  parseServiceTokenCommand,
  ServiceTokenCommandError,
} from "./service-token.command.js";

describe("parseServiceTokenCommand", () => {
  it("parses a create command with a default daily limit", () =>
    assert.deepEqual(
      parseServiceTokenCommand([
        "create",
        "--slug",
        "polip",
        "--name",
        "Flotta - polip",
      ]),
      {
        action: "create",
        slug: "polip",
        name: "Flotta - polip",
        dailyLimit: DEFAULT_DAILY_LIMIT,
        userEmail: null,
        rawTokenEnv: null,
      },
    ));

  it("binds the token to an account when --user is given", () =>
    assert.deepEqual(
      parseServiceTokenCommand([
        "create",
        "--slug",
        "murena",
        "--name",
        "Flotta - murena",
        "--user",
        "murena@agents.acropora.local",
      ]),
      {
        action: "create",
        slug: "murena",
        name: "Flotta - murena",
        dailyLimit: DEFAULT_DAILY_LIMIT,
        userEmail: "murena@agents.acropora.local",
        rawTokenEnv: null,
      },
    ));

  it("rejects an empty --user rather than minting an unbound token", () => {
    // Az ures ertek NEM ugyanaz, mint a hianyzo kapcsolo. Aki kiirta a
    // `--user=` alakot, KOTNI akarta a tokent; ha ezt csendben elnyelnenk, egy
    // olyan hitelesito keletkezne, amirol a kiado azt hiszi, hogy fiokhoz
    // tartozik, es a tartalom-bejarat majd elutasitja -- masutt keresve a hibat.
    assert.throws(
      () =>
        parseServiceTokenCommand([
          "create",
          "--slug=murena",
          "--name=Flotta - murena",
          "--user=",
        ]),
      ServiceTokenCommandError,
    );
  });

  it("accepts --key=value form", () =>
    assert.deepEqual(
      parseServiceTokenCommand([
        "create",
        "--slug=korall",
        "--name=Flotta - korall",
        "--daily-limit=25",
      ]),
      {
        action: "create",
        slug: "korall",
        name: "Flotta - korall",
        dailyLimit: 25,
        userEmail: null,
        rawTokenEnv: null,
      },
    ));

  it("rejects a slug that could smuggle the namespace separator", () => {
    for (const slug of ["polip:korall", "Polip", "p", "polip token", ""])
      assert.throws(
        () =>
          parseServiceTokenCommand(["create", "--slug", slug, "--name", "X"]),
        ServiceTokenCommandError,
        `slug should be rejected: ${slug}`,
      );
  });

  it("rejects a non-positive or non-integer daily limit", () => {
    for (const limit of ["0", "-5", "abc", "1.5"])
      assert.throws(
        () =>
          parseServiceTokenCommand([
            "create",
            "--slug",
            "polip",
            "--name",
            "X",
            "--daily-limit",
            limit,
          ]),
        ServiceTokenCommandError,
      );
  });

  it("requires the mandatory options", () => {
    assert.throws(
      () => parseServiceTokenCommand(["create", "--slug", "polip"]),
      ServiceTokenCommandError,
    );
    assert.throws(
      () => parseServiceTokenCommand(["revoke"]),
      ServiceTokenCommandError,
    );
  });

  it("rejects an option left without a value", () =>
    assert.throws(
      () => parseServiceTokenCommand(["create", "--slug", "--name", "Flotta"]),
      ServiceTokenCommandError,
    ));

  it("parses revoke and list", () => {
    assert.deepEqual(parseServiceTokenCommand(["revoke", "--slug", "polip"]), {
      action: "revoke",
      slug: "polip",
    });
    assert.deepEqual(parseServiceTokenCommand(["list"]), { action: "list" });
  });

  it("refuses an unknown action instead of guessing", () =>
    assert.throws(
      () => parseServiceTokenCommand(["delete", "--slug", "polip"]),
      ServiceTokenCommandError,
    ));

  it("takes the NAME of the environment variable that holds the raw token (acrobot 74784)", () =>
    assert.equal(
      (
        parseServiceTokenCommand([
          "create",
          "--slug",
          "webshop-wallet",
          "--name",
          "Webshop kártya",
          "--raw-token-env",
          "WALLET_TOKEN_RAW",
        ]) as { rawTokenEnv: string | null }
      ).rawTokenEnv,
      "WALLET_TOKEN_RAW",
    ));

  it("refuses a value that is not a variable name, so a pasted token never passes for one", () => {
    for (const bad of [
      "svc_AbCdEf0123456789",
      "lower_case",
      "A",
      "WITH SPACE",
      "9START",
    ])
      assert.throws(
        () =>
          parseServiceTokenCommand([
            "create",
            "--slug",
            "webshop-wallet",
            "--name",
            "x",
            "--raw-token-env",
            bad,
          ]),
        (error: unknown) =>
          error instanceof ServiceTokenCommandError &&
          // the message never echoes a pasted token (a one-letter value would match any sentence, so only the longer ones are checked)
          (bad.length < 6 || !error.message.includes(bad)),
        bad,
      );
  });
});
