import assert from "node:assert/strict";
import {
  createPublicKey,
  createVerify,
  generateKeyPairSync,
} from "node:crypto";
import { describe, it } from "node:test";

import {
  GOOGLE_SAVE_URL,
  googlePayload,
  googleSaveUrl,
  loyaltyObjectId,
} from "./google-pass.js";
import type { GoogleWalletConfig } from "./loyalty-wallet.config.js";

/**
 * A GOOGLE MENTÉS-LINK. MI PIROSÍT: ha az aláírás nem RS256 a service account kulcsával (a Google nem fogadja el), ha hiányzik egy
 * kötelező JWT-igény (iss, aud, typ, iat, origins, payload), ha a vonalkód nem a nyers vevőszám QR-ként, ha az objektum azonosítója
 * érvénytelen karaktert hordoz, vagy ha az osztály azonosítója nem a kibocsátó előtagjával kezdődik.
 */
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const config: GoogleWalletConfig = {
  issuerId: "3388000000012345678",
  serviceAccountEmail: "sa@proj.iam.gserviceaccount.com",
  privateKeyPem: privateKey,
  classSuffix: "acropora_torzskartya",
};
const customer = { customerNumber: "VEVO-0001", displayName: "Teszt Vevő" };
const NOW = new Date("2026-12-02T20:00:00Z");

const decode = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

describe("googleSaveUrl", () => {
  const url = googleSaveUrl(config, customer, {
    origin: "https://os.example.test",
    logoUrl: "https://os.example.test/logo.png",
    now: NOW,
  });
  const jwt = url.slice(GOOGLE_SAVE_URL.length);
  const [header, claims, signature] = jwt.split(".") as [
    string,
    string,
    string,
  ];

  it("is the save URL with a JWT of three parts", () => {
    assert.ok(url.startsWith("https://pay.google.com/gp/v/save/"));
    assert.equal(jwt.split(".").length, 3);
  });

  it("the signature is RS256 with the service account key (verified with the public key)", () => {
    assert.deepEqual(decode(header), { alg: "RS256", typ: "JWT" });
    const ok = createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(createPublicKey(publicKey), Buffer.from(signature, "base64url"));
    assert.equal(ok, true);
    // a changed claim does not verify
    const forged = Buffer.from(
      JSON.stringify({ ...decode(claims), iss: "evil@x" }),
    ).toString("base64url");
    assert.equal(
      createVerify("RSA-SHA256")
        .update(`${header}.${forged}`)
        .verify(
          createPublicKey(publicKey),
          Buffer.from(signature, "base64url"),
        ),
      false,
    );
  });

  it("carries every required claim: iss, aud, typ, iat, origins and the loyalty payload", () => {
    const body = decode(claims);
    assert.equal(body.iss, "sa@proj.iam.gserviceaccount.com");
    assert.equal(body.aud, "google");
    assert.equal(body.typ, "savetowallet");
    assert.equal(body.iat, Math.floor(NOW.getTime() / 1000));
    assert.deepEqual(body.origins, ["https://os.example.test"]);
    assert.deepEqual(Object.keys(body.payload).sort(), [
      "loyaltyClasses",
      "loyaltyObjects",
    ]);
  });

  it("the class id starts with the issuer, the object belongs to it, and the barcode is the RAW customer number as a QR", () => {
    const { loyaltyClasses, loyaltyObjects } = decode(claims).payload;
    assert.equal(
      loyaltyClasses[0].id,
      "3388000000012345678.acropora_torzskartya",
    );
    assert.equal(
      loyaltyClasses[0].programLogo.sourceUri.uri,
      "https://os.example.test/logo.png",
    );
    assert.ok(
      loyaltyClasses[0].issuerName &&
        loyaltyClasses[0].programName &&
        loyaltyClasses[0].reviewStatus,
    );
    assert.equal(loyaltyObjects[0].classId, loyaltyClasses[0].id);
    assert.equal(loyaltyObjects[0].state, "ACTIVE");
    assert.equal(loyaltyObjects[0].accountId, "VEVO-0001");
    assert.equal(loyaltyObjects[0].accountName, "Teszt Vevő");
    assert.deepEqual(loyaltyObjects[0].barcode, {
      type: "QR_CODE",
      value: "VEVO-0001",
      alternateText: "VEVO-0001",
    });
  });

  it("the object id keeps only letters, digits, dot, underscore and hyphen", () => {
    assert.equal(
      loyaltyObjectId(config, "VEVŐ 1/2"),
      "3388000000012345678.VEV__1_2",
    );
    assert.match(
      googlePayload(
        config,
        { customerNumber: "A B", displayName: "x" },
        "https://x/logo.png",
      ).loyaltyObjects[0]!.id,
      /^[0-9]+\.[A-Za-z0-9._-]+$/,
    );
  });
});

describe("googlePayload: the optional hero image (55864e4c)", () => {
  const base = () =>
    googlePayload(config, customer, "https://os.example.test/logo.png");

  it("no hero address: the class has no heroImage (the card looks as it did)", () => {
    assert.equal("heroImage" in base().loyaltyClasses[0]!, false);
  });

  it("with a hero address: the class carries it as heroImage.sourceUri.uri, and nothing else changes", () => {
    const withHero = googlePayload(
      config,
      customer,
      "https://os.example.test/logo.png",
      undefined,
      "https://os.example.test/api/public/loyalty-wallet/hero.png?v=abc",
    );
    const { heroImage, ...rest } = withHero.loyaltyClasses[0] as Record<
      string,
      unknown
    >;
    assert.deepEqual(heroImage, {
      sourceUri: {
        uri: "https://os.example.test/api/public/loyalty-wallet/hero.png?v=abc",
      },
    });
    assert.deepEqual(rest, base().loyaltyClasses[0]);
    assert.deepEqual(withHero.loyaltyObjects, base().loyaltyObjects);
  });

  it("the save link carries the hero address into the signed payload", () => {
    const url = googleSaveUrl(config, customer, {
      origin: "https://os.example.test",
      logoUrl: "https://os.example.test/logo.png",
      now: NOW,
      heroUrl: "https://os.example.test/hero.png?v=1",
    });
    const claims = JSON.parse(
      Buffer.from(
        url.slice(GOOGLE_SAVE_URL.length).split(".")[1]!,
        "base64url",
      ).toString("utf8"),
    );
    assert.equal(
      claims.payload.loyaltyClasses[0].heroImage.sourceUri.uri,
      "https://os.example.test/hero.png?v=1",
    );
  });
});
