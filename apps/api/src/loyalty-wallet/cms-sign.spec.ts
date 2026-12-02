import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { signDetached } from "./cms-sign.js";
import {
  createTestPki,
  opensslAvailable,
  type TestPki,
} from "../testing/wallet-test-pki.js";

/**
 * A LEVÁLASZTOTT PKCS#7 ALÁÍRÁS, AZ OPENSSL ELLEN: a teszt nem a saját olvasónkkal, hanem `openssl smime -verify`-jal ellenőriz, a CA-lánc
 * ellen. MI PIROSÍT: ha az aláírás nem a tartalomra szól (módosított bájtra is érvényes marad), ha a lánc nem ellenőrizhető (hibás
 * kiállító/sorszám az aláíróban), ha a WWDR tanúsítvány nincs a csomagban, ha hiányzik a signing-time vagy a message-digest attribútum,
 * vagy ha a sha1 és a sha256 változat bármelyike nem ellenőrizhető.
 */
// helyben, openssl nélkül kimarad (kimondva); a CI-ben NEM: ott az openssl hiánya piros (a `before` dob), nem csendes kihagyás
const skip =
  opensslAvailable() || process.env.CI
    ? false
    : "az openssl nincs telepítve: az aláírás nem ellenőrizhető";

describe("signDetached", { skip }, () => {
  let pki: TestPki;
  before(() => {
    pki = createTestPki();
  });
  after(() => pki.cleanup());

  const manifest = Buffer.from(
    '{"pass.json":"da39a3ee5e6b4b0d3255bfef95601890afd80709"}',
  );
  const sign = (digest: "sha1" | "sha256", content = manifest) =>
    signDetached({
      content,
      signerCertPem: pki.signerCertPem,
      signerKeyPem: pki.signerKeyPem,
      extraCertsPem: [pki.caPem],
      digest,
      signedAt: new Date("2026-12-02T20:00:00Z"),
    });

  for (const digest of ["sha256", "sha1"] as const)
    it(`the ${digest} signature verifies against the manifest, with the chain, in OpenSSL`, () => {
      const result = pki.verify(sign(digest), manifest);
      assert.equal(result.ok, true, result.output);
    });

  it("a signature does not verify for changed content", () => {
    const signature = sign("sha256");
    const changed = Buffer.from(manifest.toString().replace("da39", "da3a"));
    assert.equal(pki.verify(signature, changed).ok, false);
  });

  it("carries the signer and the WWDR certificate, the signing time and the message digest", () => {
    const text = pki.print(sign("sha256"));
    assert.equal(
      (text.match(/cert_info:/g) ?? []).length,
      2,
      "signer and intermediate",
    );
    assert.match(text, /subject: CN=Pass Type ID: teszt/);
    assert.match(text, /subject: CN=Teszt WWDR/);
    assert.match(text, /issuer_and_serial:/);
    assert.match(text, /signingTime/);
    assert.match(text, /messageDigest/);
    assert.match(text, /contentType/);
    assert.match(text, /UTCTIME:Dec\s+2 20:00:00 2026 GMT/);
  });

  it("a signer certificate from another CA does not verify against the pinned chain", () => {
    const other = createTestPki();
    try {
      const signature = signDetached({
        content: manifest,
        signerCertPem: other.signerCertPem,
        signerKeyPem: other.signerKeyPem,
        extraCertsPem: [other.caPem],
        digest: "sha256",
      });
      assert.equal(pki.verify(signature, manifest).ok, false);
    } finally {
      other.cleanup();
    }
  });
});
