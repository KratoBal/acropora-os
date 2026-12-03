import { createSign } from "node:crypto";

import {
  LOYALTY_CARD_TEXT_DEFAULTS,
  type LoyaltyCardTexts,
} from "@acropora/types";

import type { GoogleWalletConfig } from "./loyalty-wallet.config.js";
import type { PassCustomer } from "./apple-pass.js";

/**
 * A GOOGLE WALLET "MENTÉS" LINK (e295215d, 5. szelet): egy aláírt JWT, amit a vevő a https://pay.google.com/gp/v/save/<jwt> címen nyit meg.
 *
 * FORRÁS (Google Wallet API, developers.google.com/wallet, a lekérés napján 2026-12-02; az oldalak dátumot nem mutatnak):
 *   - JWT-igények (reference/rest/v1/Jwt): iss (a service account e-mail-címe), aud = "google", typ = "savetowallet", iat (unix másodperc),
 *     origins (tömb, kötelező), payload (objektum); a payload kulcsai közül loyaltyClasses és loyaltyObjects kell.
 *   - Az aláírás RS256 (a Google mintái), a kulcs a service account kulcsa. A mentés-link: https://pay.google.com/gp/v/save/<jwt>.
 *   - LoyaltyClass (kötelező: id = <issuerId>.<azonosító>, issuerName, programName, programLogo, reviewStatus) és LoyaltyObject (kötelező:
 *     id, classId, state; accountId, accountName, barcode: type QR_CODE, value, alternateText).
 *   - Az osztály beágyazható a JWT-be (payload.loyaltyClasses). A reviewStatus mintaértéke a dokumentációban UNDER_REVIEW; hogy a
 *     beágyazott osztályt a Google éles kibocsátónál elfogadja-e, a dokumentáció nem mondja ki: a kibocsátói fiók beállítása és a
 *     jóváhagyás Balázs-teendő (docs/loyalty-wallet.md), a teszt-felhasználókkal (demo mód) ez előtt is kipróbálható.
 */
export const GOOGLE_SAVE_URL = "https://pay.google.com/gp/v/save/";

const b64 = (value: string | Buffer): string =>
  Buffer.from(value).toString("base64url");

export function loyaltyClassId(config: GoogleWalletConfig): string {
  return `${config.issuerId}.${config.classSuffix}`;
}

/** Egy vevő objektumának azonosítója: kibocsátó + a vevőszám tisztított alakja (csak betű, szám, . _ -). */
export function loyaltyObjectId(
  config: GoogleWalletConfig,
  customerNumber: string,
): string {
  return `${config.issuerId}.${customerNumber.replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

/**
 * A KÁRTYA OSZTÁLYA (LoyaltyClass), egy helyen: a mentés-JWT beágyazza (`googlePayload`), és a kiadás utáni frissítés (`google-class-update.ts`,
 * PUT a Wallet Objects API-ra) UGYANEZT a törzset küldi, tehát a két út nem térhet el. A főkép nélküli osztálynak nincs `heroImage` kulcsa:
 * a PUT az egész osztályt cseréli, így a kép törlése is eltűnik a már kiadott kártyákról.
 */
export function googleLoyaltyClass(
  config: GoogleWalletConfig,
  logoUrl: string,
  texts: LoyaltyCardTexts = LOYALTY_CARD_TEXT_DEFAULTS,
  /** The optional hero image's public address (55864e4c); none, the class has no `heroImage` and the card looks as it did. */
  heroUrl: string | null = null,
) {
  return {
    id: loyaltyClassId(config),
    issuerName: texts["loyaltyCard.pass.organization"],
    programName: texts["loyaltyCard.pass.name"],
    programLogo: { sourceUri: { uri: logoUrl } },
    reviewStatus: "UNDER_REVIEW",
    hexBackgroundColor: "#ffffff",
    ...(heroUrl ? { heroImage: { sourceUri: { uri: heroUrl } } } : {}),
  };
}

export function googlePayload(
  config: GoogleWalletConfig,
  customer: PassCustomer,
  logoUrl: string,
  texts: LoyaltyCardTexts = LOYALTY_CARD_TEXT_DEFAULTS,
  heroUrl: string | null = null,
) {
  const classId = loyaltyClassId(config);
  return {
    loyaltyClasses: [googleLoyaltyClass(config, logoUrl, texts, heroUrl)],
    loyaltyObjects: [
      {
        id: loyaltyObjectId(config, customer.customerNumber),
        classId,
        state: "ACTIVE",
        accountId: customer.customerNumber,
        accountName: customer.displayName,
        // a vonalkód ugyanaz, mint a levél QR-ja és az Apple pass-é: a nyers vevőszám
        barcode: {
          type: "QR_CODE",
          value: customer.customerNumber,
          alternateText: customer.customerNumber,
        },
      },
    ],
  };
}

/** A mentés-link: aláírt JWT, RS256, a service account kulcsával. */
export function googleSaveUrl(
  config: GoogleWalletConfig,
  customer: PassCustomer,
  options: {
    origin: string;
    logoUrl: string;
    now?: Date;
    texts?: LoyaltyCardTexts;
    heroUrl?: string | null;
  },
): string {
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: config.serviceAccountEmail,
    aud: "google",
    typ: "savetowallet",
    iat: Math.floor((options.now ?? new Date()).getTime() / 1000),
    origins: [options.origin],
    payload: googlePayload(
      config,
      customer,
      options.logoUrl,
      options.texts,
      options.heroUrl ?? null,
    ),
  };
  const signingInput = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256")
    .update(signingInput)
    .sign(config.privateKeyPem);
  return `${GOOGLE_SAVE_URL}${signingInput}.${b64(signature)}`;
}
