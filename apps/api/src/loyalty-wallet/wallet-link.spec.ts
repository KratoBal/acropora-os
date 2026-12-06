import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";

import { signWalletLink, verifyWalletLink } from "./wallet-link.js";

/**
 * A WALLET-LINK ALÁÍRÁSA. MI PIROSÍT: ha a módosított tartalom (másik vevő, másik platform, hosszabb lejárat) is érvényes marad, ha egy
 * másik titokkal aláírt link átmegy, ha a lejárt link él, vagy ha egy hibás alakú szöveg kivételt dob a null helyett.
 */
const SECRET = "a".repeat(40);
const NOW = new Date("2026-12-02T20:00:00Z");
const claims = {
  customerId: "cus-1",
  platform: "apple" as const,
  expires: Math.floor(NOW.getTime() / 1000) + 3600,
};

describe("wallet link", () => {
  it("round-trips the claims", () => {
    assert.deepEqual(
      verifyWalletLink(SECRET, signWalletLink(SECRET, claims), NOW),
      { ...claims, version: 0 },
    );
  });

  it("version 0 is the OLD token, byte for byte (the links already issued, and an older instance mid-deploy, read the same)", () => {
    const body = Buffer.from(
      JSON.stringify([claims.customerId, claims.platform, claims.expires]),
    ).toString("base64url");
    const mac = createHmac("sha256", SECRET).update(body).digest("base64url");
    const old = `${body}.${mac}`;
    assert.equal(signWalletLink(SECRET, claims), old);
    assert.equal(signWalletLink(SECRET, { ...claims, version: 0 }), old);
    assert.equal(verifyWalletLink(SECRET, old, NOW)?.version, 0);
  });

  it("a version from 1 up is a fourth element under the signature, and round-trips", () => {
    const token = signWalletLink(SECRET, { ...claims, version: 3 });
    assert.equal(verifyWalletLink(SECRET, token, NOW)?.version, 3);
    assert.notEqual(token, signWalletLink(SECRET, claims));
    // átírt verzió a régi aláírással: elutasítva
    const [body, mac] = token.split(".") as [string, string];
    const parts = JSON.parse(Buffer.from(body, "base64url").toString());
    parts[3] = 4;
    const edited = `${Buffer.from(JSON.stringify(parts)).toString("base64url")}.${mac}`;
    assert.equal(verifyWalletLink(SECRET, edited, NOW), null);
  });

  it("a fourth element that is not an integer from 1 up is not a valid token, even correctly signed", () => {
    for (const bad of [0, -1, 1.5, "2", null, true]) {
      const body = Buffer.from(
        JSON.stringify([
          claims.customerId,
          claims.platform,
          claims.expires,
          bad,
        ]),
      ).toString("base64url");
      const mac = createHmac("sha256", SECRET).update(body).digest("base64url");
      assert.equal(
        verifyWalletLink(SECRET, `${body}.${mac}`, NOW),
        null,
        String(bad),
      );
    }
  });

  it("refuses a changed body: another customer, another platform, a longer expiry", () => {
    const token = signWalletLink(SECRET, claims);
    const [, mac] = token.split(".") as [string, string];
    for (const forged of [
      { ...claims, customerId: "cus-2" },
      { ...claims, platform: "google" as const },
      { ...claims, expires: claims.expires + 86_400 },
    ]) {
      const body = Buffer.from(
        JSON.stringify([forged.customerId, forged.platform, forged.expires]),
      ).toString("base64url");
      assert.equal(verifyWalletLink(SECRET, `${body}.${mac}`, NOW), null);
    }
  });

  it("refuses another secret, an expired link, and malformed text without throwing", () => {
    assert.equal(
      verifyWalletLink("b".repeat(40), signWalletLink(SECRET, claims), NOW),
      null,
    );
    assert.equal(
      verifyWalletLink(
        SECRET,
        signWalletLink(SECRET, { ...claims, expires: claims.expires - 7200 }),
        NOW,
      ),
      null,
    );
    for (const text of [
      "",
      ".",
      "a.b",
      "a.b.c",
      "%%%.%%%",
      `${Buffer.from("[1]").toString("base64url")}.x`,
    ])
      assert.equal(verifyWalletLink(SECRET, text, NOW), null, text);
  });
});
