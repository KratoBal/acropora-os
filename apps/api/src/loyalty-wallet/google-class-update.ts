import { createSign } from "node:crypto";

import type { GoogleWalletConfig } from "./loyalty-wallet.config.js";

/**
 * A MÁR KIADOTT GOOGLE KÁRTYÁK FRISSÍTÉSE (kártya ec749b25, e295215d 6. szelet; Balázs, 2026-12-03: a kiadás utáni kép- és szövegcsere a már
 * mentett kártyákon is látszódjon). A kép és a szöveg az OSZTÁLYON (LoyaltyClass) áll, a mentés-JWT-ben utazó osztály pedig csak az első
 * mentéskor hoz létre egyet: a kiadott kártyák az osztály REST-frissítésére változnak.
 *
 * FORRÁS (hivatalos dokumentáció, a lekérés napján 2026-12-03, a karantén-olvasón át, tehát összefoglalóként, nem szó szerint):
 *   - loyaltyclass.update: `PUT https://walletobjects.googleapis.com/walletobjects/v1/loyaltyClass/{resourceId}`, a törzs egy `LoyaltyClass`,
 *     a válasz a frissített osztály; a `resourceId` `kibocsátó.azonosító` alakú (betű, szám, `.`, `_`, `-`). A `patch` ugyanide megy, részleges
 *     frissítéssel: ITT `update` kell, mert a kép törlését (a `heroImage` kulcs elhagyását) csak a teljes csere viszi át a kiadott kártyákra.
 *   - OAuth-hatókör mindkettőhöz: `https://www.googleapis.com/auth/wallet_object.issuer`.
 *   - Jogosultság: a service account e-mail-címét a Google Pay & Wallet Console „Users” menüjében meg kell hívni „Developer” szinttel
 *     (Balázs-teendő, docs/LOYALTY-WALLET.md B/4.).
 *   - A service account tokenje (OAuth 2.0 szerver-szerver): aláírt JWT-igény (RS256; iss, scope, aud = `https://oauth2.googleapis.com/token`,
 *     iat, exp legfeljebb egy órával az iat után), POST ugyanerre a címre `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` és `assertion`
 *     űrlap-mezőkkel; a token `expires_in` szerint 3600 másodpercig él; a hívás `Authorization: Bearer` fejléccel megy.
 *
 * AMIT NEM IGAZOLTUNK: hogy egy MÁR JÓVÁHAGYOTT osztály frissítésénél a `reviewStatus` értékét hogyan várja a Google (a mentés-JWT is
 * `UNDER_REVIEW`-t küld, ezt küldjük itt is); és hogy egy nem létező osztályra a válasz 404 (a dokumentáció a hibakódot nem mondja ki: CSAK
 * a 404 a `not_found` ág, minden más nem-2xx `rejected` az állapottal, hogy egy séma-hiba ne bújjon el "még nincs osztály" mögé). Valódi
 * kibocsátói fiókkal ez a modul nincs kipróbálva: a teszt hamis hálózattal fut.
 */
export const GOOGLE_WALLET_SCOPE =
  "https://www.googleapis.com/auth/wallet_object.issuer";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const WALLET_OBJECTS_URL =
  "https://walletobjects.googleapis.com/walletobjects/v1";

/** A hálózat, amennyit a modul használ: a teszt hamisat ad, éles helyen a `fetch`. */
export type WalletFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; text(): Promise<string> }>;

const b64 = (value: string | Buffer): string =>
  Buffer.from(value).toString("base64url");

/** A token-kérés aláírt JWT-igénye: RS256 a service account kulcsával, egy óránál rövidebb élettel. */
export function tokenAssertion(config: GoogleWalletConfig, now: Date): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: config.serviceAccountEmail,
    scope: GOOGLE_WALLET_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat,
    // egy óra a felső határ (a dokumentáció szerint 65 percnél hosszabb lejárat invalid_grant): jóval alatta maradunk
    exp: iat + 3000,
  };
  const input = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256")
    .update(input)
    .sign(config.privateKeyPem);
  return `${input}.${b64(signature)}`;
}

export type TokenOutcome =
  { ok: true; token: string } | { ok: false; reason: string };

/**
 * A hozzáférési token a service accounttal. A hibaok CSAK a Google hibakódja és a HTTP-állapot (a válasz szövege és a kulcs soha nem
 * kerül ki). Egy tokent lejárta előtt egy percig újrahasznál: a frissítés ritka, de egy kötegnyi csere ne kérjen újat minden hívásra.
 */
export class GoogleAccessTokens {
  private cached: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly config: GoogleWalletConfig,
    private readonly fetchImpl: WalletFetch,
  ) {}

  async get(now: Date = new Date()): Promise<TokenOutcome> {
    if (this.cached && this.cached.expiresAt - 60_000 > now.getTime())
      return { ok: true, token: this.cached.token };
    let response: Awaited<ReturnType<WalletFetch>>;
    try {
      response = await this.fetchImpl(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: tokenAssertion(this.config, now),
        }).toString(),
      });
    } catch {
      return { ok: false, reason: "a token-kérés hálózati hibával megállt" };
    }
    let body: {
      access_token?: unknown;
      expires_in?: unknown;
      error?: unknown;
    } = {};
    try {
      body = JSON.parse(await response.text());
    } catch {
      // a törzs nem JSON: az állapot is elég az okhoz
    }
    if (response.status !== 200 || typeof body.access_token !== "string") {
      // the OAuth `error` is the provider's own text: only a short code shape passes (invalid_grant), anything else is left out, because the
      // reason is kept and shown in the Wallet health view (barracuda, #3197)
      const code =
        typeof body.error === "string" && /^[a-z_]{1,64}$/.test(body.error)
          ? `, ${body.error}`
          : "";
      return {
        ok: false,
        reason: `a Google a token-kérést elutasította (HTTP ${response.status}${code})`,
      };
    }
    const lifetime =
      typeof body.expires_in === "number" && body.expires_in > 0
        ? body.expires_in
        : 3600;
    this.cached = {
      token: body.access_token,
      expiresAt: now.getTime() + lifetime * 1000,
    };
    return { ok: true, token: body.access_token };
  }
}

export type ClassUpdateOutcome =
  /** az osztály frissítve: a kiadott kártyák a következő szinkronnál az újat mutatják */
  | { status: "updated" }
  /** nincs ilyen osztály: még nem mentett senki kártyát, az első mentés a mostani tartalommal hozza létre */
  | { status: "not_found" }
  /** a Google elutasította (jog, séma): a hiba kódja, szöveg nélkül */
  | { status: "rejected"; http: number }
  | { status: "failed"; reason: string };

/**
 * AZ OSZTÁLY TELJES CSERÉJE (PUT) a mostani tartalommal. Soha nem dob: minden kimenetnek neve van, a hívó naplózza. Az osztály azonosítója a
 * törzsből jön (`kibocsátó.azonosító`), és az útvonalban kódolva áll.
 */
export async function updateLoyaltyClass(
  tokens: GoogleAccessTokens,
  fetchImpl: WalletFetch,
  classBody: { id: string },
  now: Date = new Date(),
): Promise<ClassUpdateOutcome> {
  const token = await tokens.get(now);
  if (!token.ok) return { status: "failed", reason: token.reason };
  let response: Awaited<ReturnType<WalletFetch>>;
  try {
    response = await fetchImpl(
      `${WALLET_OBJECTS_URL}/loyaltyClass/${encodeURIComponent(classBody.id)}`,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${token.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(classBody),
      },
    );
  } catch {
    return { status: "failed", reason: "a frissítés hálózati hibával megállt" };
  }
  if (response.status >= 200 && response.status < 300)
    return { status: "updated" };
  if (response.status === 404) return { status: "not_found" };
  return { status: "rejected", http: response.status };
}
