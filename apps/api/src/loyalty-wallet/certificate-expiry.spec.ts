import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  createTestPki,
  opensslAvailable,
  type TestPki,
} from "../testing/wallet-test-pki.js";

import { certificateExpiry } from "./certificate-expiry.js";
import type { LoyaltyWalletConfig } from "./loyalty-wallet.config.js";
import type { LoyaltyWalletRepository } from "./loyalty-wallet.repository.js";
import { LoyaltyWalletLinks } from "./loyalty-wallet.service.js";

/**
 * WHEN A WALLET CERTIFICATE EXPIRES (task wallet-tanusitvany-lejarat). WHAT TURNS RED: a day count that rounds UP (29.5 days left reading as
 * 30, so the 30 day alert would fire a day late); an expired certificate answered with a positive count; a PEM that does not parse answered
 * with a made-up date or an error instead of nulls; anything but the date and the count leaving the function (the certificate, its subject,
 * its serial); Apple not set up, or the switch off, answered with dates; the WWDR intermediate not measured with the signer.
 */
const opensslSkip =
  opensslAvailable() || process.env.CI
    ? false
    : "az openssl nincs telepítve: nincs teszt-tanúsítvány";
const DAY = 86_400_000;

describe("certificateExpiry", { skip: opensslSkip }, () => {
  let pki: TestPki;
  let notAfter: Date;
  before(() => {
    pki = createTestPki();
    notAfter = new Date(new X509Certificate(pki.signerCertPem).validTo);
  });
  after(() => pki.cleanup());

  it("gives the certificate's own notAfter as an ISO time and the whole days left", () => {
    const got = certificateExpiry(
      pki.signerCertPem,
      new Date(notAfter.getTime() - 100 * DAY),
    );
    assert.equal(got.notAfter, notAfter.toISOString());
    assert.equal(got.daysLeft, 100);
  });

  it("rounds the days DOWN: 29 days and 12 hours left is 29, so the 30 day alert is not a day late", () => {
    const got = certificateExpiry(
      pki.signerCertPem,
      new Date(notAfter.getTime() - 29.5 * DAY),
    );
    assert.equal(got.daysLeft, 29);
  });

  it("is zero on the last day and NEGATIVE once expired, never a positive count", () => {
    assert.equal(
      certificateExpiry(
        pki.signerCertPem,
        new Date(notAfter.getTime() - 3_600_000),
      ).daysLeft,
      0,
    );
    assert.equal(
      certificateExpiry(
        pki.signerCertPem,
        new Date(notAfter.getTime() + 2.5 * DAY),
      ).daysLeft,
      -3,
    );
  });

  it("only the date and the count leave: no certificate text, subject or serial in the answer", () => {
    const got = certificateExpiry(pki.signerCertPem, new Date());
    assert.deepEqual(Object.keys(got).sort(), ["daysLeft", "notAfter"]);
    const text = JSON.stringify(got);
    assert.ok(!text.includes("BEGIN"), "no PEM");
    assert.ok(
      !text.includes(new X509Certificate(pki.signerCertPem).serialNumber),
      "no serial number",
    );
  });

  it("the service measures the signer AND the WWDR intermediate, and nothing when Apple is off", () => {
    // the test PKI's two certificates expire within a second of each other; a signer that lives longer than its WWDR tells the two measurements apart
    execFileSync(
      "openssl",
      [
        "x509",
        "-req",
        "-in",
        "signer.csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-out",
        "signer-long.pem",
        "-days",
        "365",
      ],
      { cwd: pki.directory, stdio: "ignore" },
    );
    const longSigner = readFileSync(
      join(pki.directory, "signer-long.pem"),
      "utf8",
    );
    const signerNotAfter = new Date(new X509Certificate(longSigner).validTo);
    const apple: LoyaltyWalletConfig["apple"] = {
      passTypeId: "pass.hu.example.torzskartya",
      teamId: "ABCDE12345",
      signerCertPem: longSigner,
      signerKeyPem: pki.signerKeyPem,
      keyPassphrase: undefined,
      wwdrPem: pki.caPem,
      digest: "sha256",
    };
    const config = (
      over: Partial<LoyaltyWalletConfig>,
      a: LoyaltyWalletConfig["apple"] = apple,
    ): LoyaltyWalletConfig => ({
      enabled: true,
      webUrl: "https://os.example.test",
      linkSecret: "k".repeat(40),
      linkTtlDays: 180,
      apple: a,
      google: null,
      problems: [],
      ...over,
    });
    const links = (c: LoyaltyWalletConfig) =>
      new LoyaltyWalletLinks({} as unknown as LoyaltyWalletRepository, c);
    const now = new Date(signerNotAfter.getTime() - 40 * DAY);
    const got = links(config({})).appleCertificateExpiry(now);
    assert.equal(got?.signer.daysLeft, 40);
    assert.equal(got?.signer.notAfter, signerNotAfter.toISOString());
    assert.equal(
      got?.wwdr.notAfter,
      new Date(new X509Certificate(pki.caPem).validTo).toISOString(),
      "the WWDR's own date, not the signer's",
    );
    assert.notEqual(got?.wwdr.notAfter, got?.signer.notAfter);
    assert.equal(
      links(config({ enabled: false })).appleCertificateExpiry(now),
      null,
    );
    assert.equal(links(config({}, null)).appleCertificateExpiry(now), null);
  });
});

describe("certificateExpiry, no certificate needed", () => {
  it("a PEM that does not parse is nulls, not a made-up date and not an exception", () => {
    for (const bad of [
      "",
      "x",
      "-----BEGIN CERTIFICATE-----\nnem tanusitvany\n-----END CERTIFICATE-----",
    ])
      assert.deepEqual(certificateExpiry(bad, new Date()), {
        notAfter: null,
        daysLeft: null,
      });
  });
});
