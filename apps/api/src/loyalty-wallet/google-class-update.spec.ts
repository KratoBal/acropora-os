import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";

import {
  GOOGLE_TOKEN_URL,
  GOOGLE_WALLET_SCOPE,
  GoogleAccessTokens,
  WALLET_OBJECTS_URL,
  tokenAssertion,
  updateLoyaltyClass,
  type WalletFetch,
} from "./google-class-update.js";
import { googleLoyaltyClass } from "./google-pass.js";
import type { GoogleWalletConfig } from "./loyalty-wallet.config.js";

/**
 * A KIADOTT GOOGLE KÁRTYÁK FRISSÍTÉSE (kártya ec749b25). MI PIROSÍT: ha a token-kérés aláírása nem RS256 a service account kulcsával vagy hiányzik
 * egy igénye (iss, scope, aud, iat, exp egy órán belül), ha a kérés űrlapja nem a dokumentált (grant_type, assertion), ha a frissítés nem PUT az
 * osztály azonosítójára Bearer fejléccel és az osztály törzsével, ha a kép nélküli osztály törzsében ott marad a heroImage (a törlés nem
 * menne át), ha egy elutasított token után mégis megy a PUT, ha a hiba okába a Google válaszszövege vagy a kulcs kerül, vagy ha egy
 * hálózati hiba kivételt dob a hívóba.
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
const NOW = new Date("2026-12-03T12:00:00Z");

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
};
function fakeNetwork(
  answer: (call: Call) => { status: number; body?: unknown } | Error,
) {
  const calls: Call[] = [];
  const fetchImpl: WalletFetch = async (url, init) => {
    const call = { url, ...init };
    calls.push(call);
    const result = answer(call);
    if (result instanceof Error) throw result;
    return {
      status: result.status,
      text: async () =>
        typeof result.body === "string"
          ? result.body
          : JSON.stringify(result.body ?? {}),
    };
  };
  return { calls, fetchImpl };
}
const ok = (call: Call) =>
  call.url === GOOGLE_TOKEN_URL
    ? { status: 200, body: { access_token: "tok-1", expires_in: 3600 } }
    : { status: 200, body: {} };
const decode = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

describe("tokenAssertion", () => {
  const jwt = tokenAssertion(config, NOW);
  const [header, claims, signature] = jwt.split(".") as [
    string,
    string,
    string,
  ];

  it("is RS256 with the service account key, verified with the public key", () => {
    assert.deepEqual(decode(header), { alg: "RS256", typ: "JWT" });
    const valid = createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(publicKey, Buffer.from(signature, "base64url"));
    assert.equal(valid, true);
  });

  it("carries iss, the issuer scope, the token audience, iat and an exp within the hour", () => {
    const body = decode(claims);
    assert.equal(body.iss, "sa@proj.iam.gserviceaccount.com");
    assert.equal(body.scope, GOOGLE_WALLET_SCOPE);
    assert.equal(
      body.scope,
      "https://www.googleapis.com/auth/wallet_object.issuer",
    );
    assert.equal(body.aud, "https://oauth2.googleapis.com/token");
    assert.equal(body.iat, Math.floor(NOW.getTime() / 1000));
    assert.ok(body.exp > body.iat && body.exp - body.iat <= 3600);
  });
});

describe("GoogleAccessTokens", () => {
  it("asks with the documented form (grant_type and assertion) and returns the token", async () => {
    const net = fakeNetwork(ok);
    const tokens = new GoogleAccessTokens(config, net.fetchImpl);
    assert.deepEqual(await tokens.get(NOW), { ok: true, token: "tok-1" });
    const [call] = net.calls;
    assert.equal(call!.method, "POST");
    assert.equal(
      call!.headers["content-type"],
      "application/x-www-form-urlencoded",
    );
    const form = new URLSearchParams(call!.body);
    assert.equal(
      form.get("grant_type"),
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    );
    assert.equal(form.get("assertion")!.split(".").length, 3);
  });

  it("reuses a live token and asks again a minute before it runs out", async () => {
    const net = fakeNetwork(ok);
    const tokens = new GoogleAccessTokens(config, net.fetchImpl);
    await tokens.get(NOW);
    await tokens.get(new Date(NOW.getTime() + 3000_000));
    assert.equal(net.calls.length, 1);
    await tokens.get(new Date(NOW.getTime() + 3560_000));
    assert.equal(net.calls.length, 2);
  });

  it("a refusal names the HTTP status and the Google error code, never the answer's text or the key", async () => {
    const net = fakeNetwork(() => ({
      status: 400,
      body: {
        error: "invalid_grant",
        error_description: "SECRET-DETAIL private_key",
      },
    }));
    const outcome = await new GoogleAccessTokens(config, net.fetchImpl).get(
      NOW,
    );
    assert.equal(outcome.ok, false);
    const reason = (outcome as { reason: string }).reason;
    assert.match(reason, /HTTP 400, invalid_grant/);
    assert.doesNotMatch(reason, /SECRET-DETAIL|private_key|BEGIN/);
  });

  it("an error field that is not a short code (free text, capitals, too long) is left out of the reason: it is kept and shown in the health view", async () => {
    for (const error of [
      "The account SECRET-DETAIL is disabled for user a@b.test",
      "INVALID_GRANT",
      "x".repeat(65),
      "invalid grant",
    ]) {
      const net = fakeNetwork(() => ({ status: 400, body: { error } }));
      const outcome = await new GoogleAccessTokens(config, net.fetchImpl).get(
        NOW,
      );
      const reason = (outcome as { reason: string }).reason;
      assert.equal(
        reason,
        "a Google a token-kérést elutasította (HTTP 400)",
        error,
      );
    }
  });

  it("a network failure is a named outcome, not an exception", async () => {
    const net = fakeNetwork(() => new Error("ECONNRESET with SECRET"));
    const outcome = await new GoogleAccessTokens(config, net.fetchImpl).get(
      NOW,
    );
    assert.equal(outcome.ok, false);
    assert.doesNotMatch((outcome as { reason: string }).reason, /SECRET/);
  });
});

describe("updateLoyaltyClass", () => {
  const body = googleLoyaltyClass(config, "https://os.example.test/logo.png");

  it("PUTs the class to its own id with the Bearer token and the class as the body", async () => {
    const net = fakeNetwork(ok);
    const tokens = new GoogleAccessTokens(config, net.fetchImpl);
    assert.deepEqual(
      await updateLoyaltyClass(tokens, net.fetchImpl, body, NOW),
      {
        status: "updated",
      },
    );
    const put = net.calls.find((call) => call.method === "PUT")!;
    assert.equal(
      put.url,
      `${WALLET_OBJECTS_URL}/loyaltyClass/${encodeURIComponent("3388000000012345678.acropora_torzskartya")}`,
    );
    assert.equal(put.headers.authorization, "Bearer tok-1");
    assert.deepEqual(JSON.parse(put.body), body);
  });

  it("a class without an image has no heroImage key (the full replacement is what removes it from the issued cards)", () => {
    assert.equal("heroImage" in body, false);
    assert.deepEqual(
      googleLoyaltyClass(
        config,
        "https://x/logo.png",
        undefined,
        "https://x/hero.png?v=ab",
      ).heroImage,
      { sourceUri: { uri: "https://x/hero.png?v=ab" } },
    );
  });

  it("404 means there is no class yet (the first save creates it), other codes are rejected with the status only", async () => {
    for (const [status, expected] of [
      [404, { status: "not_found" }],
      [403, { status: "rejected", http: 403 }],
      [400, { status: "rejected", http: 400 }],
      [500, { status: "rejected", http: 500 }],
    ] as const) {
      const net = fakeNetwork((call) =>
        call.method === "PUT"
          ? { status, body: { error: "TEXT-NOT-LEAKED" } }
          : ok(call),
      );
      const tokens = new GoogleAccessTokens(config, net.fetchImpl);
      assert.deepEqual(
        await updateLoyaltyClass(tokens, net.fetchImpl, body, NOW),
        expected,
      );
    }
  });

  it("no PUT goes out after a refused token", async () => {
    const net = fakeNetwork(() => ({
      status: 401,
      body: { error: "invalid_client" },
    }));
    const tokens = new GoogleAccessTokens(config, net.fetchImpl);
    const outcome = await updateLoyaltyClass(tokens, net.fetchImpl, body, NOW);
    assert.equal(outcome.status, "failed");
    assert.equal(net.calls.filter((call) => call.method === "PUT").length, 0);
  });

  it("a network failure on the PUT is a named outcome, not an exception", async () => {
    const net = fakeNetwork((call) =>
      call.method === "PUT" ? new Error("socket hang up") : ok(call),
    );
    const tokens = new GoogleAccessTokens(config, net.fetchImpl);
    assert.deepEqual(
      await updateLoyaltyClass(tokens, net.fetchImpl, body, NOW),
      {
        status: "failed",
        reason: "a frissítés hálózati hibával megállt",
      },
    );
  });
});
