import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";
import PizZip from "pizzip";
import { LOYALTY_CARD_TEXT_DEFAULTS } from "@acropora/types";
import sharp from "sharp";

import { buildPkpass, isLatin1, passJson } from "./apple-pass.js";
import type { AppleWalletConfig } from "./loyalty-wallet.config.js";
import {
  createTestPki,
  opensslAvailable,
  type TestPki,
} from "../testing/wallet-test-pki.js";

/**
 * AZ APPLE PASS CSOMAGJA. MI PIROSÍT: ha a vonalkód üzenete nem a nyers vevőszám (a levél QR-jától eltér), ha a manifest kivonata nem a
 * fájlé, ha az aláírás nem a manifestre szól (az OpenSSL-lel a láncon ellenőrizve), ha hiányzik a kötelező kulcs vagy kép, ha a
 * tanúsítvány csapat-azonosítója nem kerül a pass-ba, vagy ha egy nem latin-1 vevőszámra pass készül (torzított vonalkód).
 */
const skip =
  opensslAvailable() || process.env.CI ? false : "az openssl nincs telepítve";

describe("buildPkpass", { skip }, () => {
  let pki: TestPki;
  let config: AppleWalletConfig;
  before(() => {
    pki = createTestPki();
    config = {
      passTypeId: "pass.hu.example.torzskartya",
      teamId: "ABCDE12345",
      signerCertPem: pki.signerCertPem,
      signerKeyPem: pki.signerKeyPem,
      keyPassphrase: undefined,
      wwdrPem: pki.caPem,
      digest: "sha256",
    };
  });
  after(() => pki.cleanup());

  const customer = { customerNumber: "VEVO-0001", displayName: "Teszt Vevő" };

  it("is a zip of pass.json, the icons and logos, manifest.json and signature, and the manifest hashes are the files' SHA-1", async () => {
    const zip = new PizZip(await buildPkpass(config, customer));
    const names = Object.keys(zip.files).sort();
    assert.deepEqual(names, [
      "icon.png",
      "icon@2x.png",
      "icon@3x.png",
      "logo.png",
      "logo@2x.png",
      "logo@3x.png",
      "manifest.json",
      "pass.json",
      "signature",
    ]);
    const manifest = JSON.parse(zip.file("manifest.json")!.asText()) as Record<
      string,
      string
    >;
    assert.deepEqual(
      Object.keys(manifest).sort(),
      names.filter((n) => n !== "manifest.json" && n !== "signature"),
    );
    for (const [name, hash] of Object.entries(manifest))
      assert.equal(
        createHash("sha1").update(zip.file(name)!.asNodeBuffer()).digest("hex"),
        hash,
        name,
      );
  });

  it("the card's wording reaches pass.json of the package, and the signature still verifies (e295215d)", async () => {
    const zip = new PizZip(
      await buildPkpass(config, customer, new Date(), {
        ...LOYALTY_CARD_TEXT_DEFAULTS,
        "loyaltyCard.pass.organization": "ORG-X",
      }),
    );
    const pass = JSON.parse(zip.file("pass.json")!.asText());
    assert.equal(pass.organizationName, "ORG-X");
    assert.equal(
      pki.verify(
        zip.file("signature")!.asNodeBuffer(),
        zip.file("manifest.json")!.asNodeBuffer(),
      ).ok,
      true,
    );
  });

  it("a strip (55864e4c) adds exactly the three strip files, the manifest lists them, and the signature still verifies; without it the package is as before", async () => {
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#336699" },
    })
      .png()
      .toBuffer();
    const zip = new PizZip(
      await buildPkpass(config, customer, new Date(), undefined, {
        x1: png,
        x2: png,
        x3: png,
      }),
    );
    const names = Object.keys(zip.files).sort();
    for (const name of ["strip.png", "strip@2x.png", "strip@3x.png"])
      assert.ok(names.includes(name), name);
    const manifest = JSON.parse(zip.file("manifest.json")!.asText()) as Record<
      string,
      string
    >;
    assert.deepEqual(
      Object.keys(manifest).sort(),
      names.filter((n) => n !== "manifest.json" && n !== "signature"),
    );
    assert.equal(
      pki.verify(
        zip.file("signature")!.asNodeBuffer(),
        zip.file("manifest.json")!.asNodeBuffer(),
      ).ok,
      true,
    );
    const plain = new PizZip(await buildPkpass(config, customer));
    assert.ok(!Object.keys(plain.files).some((n) => n.startsWith("strip")));
  });

  it("the signature is a valid detached signature of the manifest, with the chain, in OpenSSL", async () => {
    const zip = new PizZip(await buildPkpass(config, customer));
    const result = pki.verify(
      zip.file("signature")!.asNodeBuffer(),
      zip.file("manifest.json")!.asNodeBuffer(),
    );
    assert.equal(result.ok, true, result.output);
    // a manifest that was changed after signing does not verify
    const tampered = Buffer.from(
      zip.file("manifest.json")!.asText().replace("pass.json", "pass.jsoN"),
    );
    assert.equal(
      pki.verify(zip.file("signature")!.asNodeBuffer(), tampered).ok,
      false,
    );
  });

  it("pass.json carries the required keys, the Team ID of the signer, and the barcode is the RAW customer number as a QR", async () => {
    const zip = new PizZip(await buildPkpass(config, customer));
    const pass = JSON.parse(zip.file("pass.json")!.asText());
    assert.equal(pass.formatVersion, 1);
    assert.equal(pass.passTypeIdentifier, "pass.hu.example.torzskartya");
    assert.equal(pass.teamIdentifier, "ABCDE12345");
    assert.equal(pass.serialNumber, "VEVO-0001");
    assert.equal(pass.organizationName, "Acropora");
    assert.ok(pass.description);
    assert.deepEqual(pass.barcodes, [
      {
        format: "PKBarcodeFormatQR",
        message: "VEVO-0001",
        messageEncoding: "iso-8859-1",
        altText: "VEVO-0001",
      },
    ]);
    assert.deepEqual(pass.storeCard.primaryFields[0], {
      key: "customerNumber",
      label: "Vevőszám",
      value: "VEVO-0001",
    });
    assert.equal(pass.storeCard.secondaryFields[0].value, "Teszt Vevő");
  });

  it("the icon is 29 pt and the logo fits 160 x 50 pt, at 1x, 2x and 3x", async () => {
    const zip = new PizZip(await buildPkpass(config, customer));
    for (const [suffix, scale] of [
      ["", 1],
      ["@2x", 2],
      ["@3x", 3],
    ] as const) {
      const icon = await sharp(
        zip.file(`icon${suffix}.png`)!.asNodeBuffer(),
      ).metadata();
      assert.deepEqual([icon.width, icon.height], [29 * scale, 29 * scale]);
      const logo = await sharp(
        zip.file(`logo${suffix}.png`)!.asNodeBuffer(),
      ).metadata();
      assert.ok(
        logo.width! <= 160 * scale && logo.height! <= 50 * scale,
        `logo${suffix} ${logo.width}x${logo.height}`,
      );
      assert.ok(
        logo.width! === 160 * scale || logo.height! === 50 * scale,
        "the logo fills one side",
      );
    }
  });

  it("refuses a customer number that latin-1 cannot carry, instead of bending the barcode", async () => {
    assert.equal(isLatin1("VEVO-0001"), true);
    assert.equal(isLatin1("VEVŐ-1"), false);
    await assert.rejects(
      () => buildPkpass(config, { customerNumber: "VEVŐ-1", displayName: "x" }),
      /latin-1/,
    );
  });

  it("passJson escapes a name with quotes (valid JSON, the name unchanged)", () => {
    const text = passJson(config, {
      customerNumber: "VEVO-2",
      displayName: 'Kiss "Béla" \\ Kft.',
    });
    assert.equal(
      JSON.parse(text).storeCard.secondaryFields[0].value,
      'Kiss "Béla" \\ Kft.',
    );
  });

  it("carries the update address and token in pass.json only when given (card ec749b25), and a pass without them is as it was", async () => {
    const webService = {
      url: "https://os.example.test/api/public/loyalty-wallet/apple-ws",
      authenticationToken: "t".repeat(43),
    };
    const plain = JSON.parse(passJson(config, customer));
    assert.equal("webServiceURL" in plain, false);
    assert.equal("authenticationToken" in plain, false);
    const withService = JSON.parse(
      passJson(config, customer, undefined, webService),
    );
    assert.equal(withService.webServiceURL, webService.url);
    assert.equal(
      withService.authenticationToken,
      webService.authenticationToken,
    );
    // the rest of the pass is the same either way
    const {
      webServiceURL: _url,
      authenticationToken: _token,
      ...rest
    } = withService;
    assert.deepEqual(rest, plain);
    const zip = new PizZip(
      await buildPkpass(
        config,
        customer,
        undefined,
        undefined,
        null,
        webService,
      ),
    );
    assert.equal(
      JSON.parse(zip.file("pass.json")!.asText()).webServiceURL,
      webService.url,
    );
  });
});
