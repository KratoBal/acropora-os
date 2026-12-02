import assert from "node:assert/strict";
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
      claims,
    );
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
