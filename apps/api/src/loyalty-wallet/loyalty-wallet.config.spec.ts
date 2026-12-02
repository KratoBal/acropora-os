import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadWalletConfig } from "./loyalty-wallet.config.js";

/**
 * A WALLET BEÁLLÍTÁSAI. MI PIROSÍT: ha a kapcsoló alapból BE van (a `LOYALTY_WALLET=on` nélkül is konfig lesz), ha egy hiányos platform
 * mégis kiadja magát, ha a hiba szövege a titok tartalmát hordozza, vagy ha az egyik platform hibája a másikat is elviszi.
 */
const files: Record<string, string> = {
  "/s/cert.pem": "CERT",
  "/s/key.pem": "KEY",
  "/s/wwdr.pem": "WWDR",
  "/s/google.json": JSON.stringify({
    client_email: "sa@proj.iam.gserviceaccount.com",
    private_key: "PRIVATE-KEY-TEXT",
  }),
};
const read = (path: string) => {
  const content = files[path];
  if (content === undefined) throw new Error("ENOENT");
  return content;
};
const base = {
  LOYALTY_WALLET: "on",
  WEB_URL: "https://os.example.test/",
  LOYALTY_WALLET_LINK_SECRET: "s".repeat(32),
};
const apple = {
  APPLE_WALLET_PASS_TYPE_ID: "pass.hu.example.card",
  APPLE_WALLET_TEAM_ID: "ABCDE12345",
  APPLE_WALLET_SIGNER_CERT_FILE: "/s/cert.pem",
  APPLE_WALLET_SIGNER_KEY_FILE: "/s/key.pem",
  APPLE_WALLET_WWDR_FILE: "/s/wwdr.pem",
};
const google = {
  GOOGLE_WALLET_ISSUER_ID: "3388000000012345678",
  GOOGLE_WALLET_SERVICE_ACCOUNT_FILE: "/s/google.json",
};

describe("loadWalletConfig", () => {
  it("is OFF without the switch, whatever else is set", () => {
    const config = loadWalletConfig(
      { ...base, LOYALTY_WALLET: undefined, ...apple, ...google },
      read,
    );
    assert.equal(config.enabled, false);
    assert.equal(config.apple, null);
    assert.equal(config.google, null);
    assert.equal(loadWalletConfig({}, read).enabled, false);
    assert.equal(
      loadWalletConfig({ ...base, LOYALTY_WALLET: "1" }, read).enabled,
      false,
      "only 'on' turns it on",
    );
  });

  it("a complete Apple and Google setup gives both, the web address without a trailing slash and the default expiry", () => {
    const config = loadWalletConfig({ ...base, ...apple, ...google }, read);
    assert.deepEqual(config.problems, []);
    assert.equal(config.webUrl, "https://os.example.test");
    assert.equal(config.linkTtlDays, 180);
    assert.equal(config.apple?.passTypeId, "pass.hu.example.card");
    assert.equal(config.apple?.digest, "sha256");
    assert.equal(
      config.google?.serviceAccountEmail,
      "sa@proj.iam.gserviceaccount.com",
    );
    assert.equal(config.google?.classSuffix, "acropora_torzskartya");
  });

  it("an incomplete platform is off and named, the other still works, and no message carries a secret", () => {
    const config = loadWalletConfig(
      {
        ...base,
        ...apple,
        APPLE_WALLET_WWDR_FILE: "/s/missing.pem",
        ...google,
      },
      read,
    );
    assert.equal(config.apple, null);
    assert.notEqual(config.google, null);
    const text = config.problems.join(" | ");
    assert.match(text, /APPLE_WALLET_WWDR_FILE/);
    for (const secret of ["PRIVATE-KEY-TEXT", "s".repeat(32)])
      assert.equal(
        text.includes(secret),
        false,
        "a hiba szövege nem hordoz titkot",
      );
  });

  it("a short link secret, a missing web address, a pass type without the pass. prefix and a bad digest are named", () => {
    const config = loadWalletConfig(
      {
        LOYALTY_WALLET: "on",
        LOYALTY_WALLET_LINK_SECRET: "short",
        ...apple,
        APPLE_WALLET_PASS_TYPE_ID: "hu.example",
        APPLE_WALLET_SIGNATURE_DIGEST: "md5",
      },
      read,
    );
    const text = config.problems.join(" | ");
    assert.match(text, /WEB_URL/);
    assert.match(text, /LINK_SECRET/);
    assert.match(text, /PASS_TYPE_ID/);
    assert.match(text, /SIGNATURE_DIGEST/);
    assert.equal(config.apple, null);
  });

  it("a Google key file that is not JSON or lacks the key fields is named", () => {
    const bad = (content: string) =>
      loadWalletConfig({ ...base, ...google }, (path) =>
        path === "/s/google.json" ? content : read(path),
      );
    assert.equal(bad("not json").google, null);
    assert.match(bad("not json").problems.join(" "), /nem JSON/);
    assert.equal(bad("{}").google, null);
    assert.match(bad("{}").problems.join(" "), /client_email/);
  });
});
