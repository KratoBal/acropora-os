import { createHmac, timingSafeEqual } from "node:crypto";

export type WalletPlatform = "apple" | "google";

/**
 * A LEVÉLBE KERÜLŐ LINK AZ OLDAL BEJELENTKEZÉS NÉLKÜL NYÍLIK, ezért a link maga a jogosultság: aláírt (HMAC-SHA256), lejáró, egy vevőhöz és
 * egy platformhoz kötött. A tartalma a vevő azonosítója, a platform és a lejárat; amit a link megnyit, azt a vevő a levelében úgyis látja
 * (a vevőszám a QR-ban), a link tehát nem ad több adatot annál. Visszavonása nincs: a lejárat korlátozza.
 */
export interface WalletLinkClaims {
  customerId: string;
  platform: WalletPlatform;
  /** unix másodperc */
  expires: number;
}

const b64 = (buffer: Buffer): string => buffer.toString("base64url");

function mac(secret: string, body: string): Buffer {
  return createHmac("sha256", secret).update(body).digest();
}

export function signWalletLink(
  secret: string,
  claims: WalletLinkClaims,
): string {
  const body = b64(
    Buffer.from(
      JSON.stringify([claims.customerId, claims.platform, claims.expires]),
    ),
  );
  return `${body}.${b64(mac(secret, body))}`;
}

/** A link tartalma, vagy null: hamis aláírás, lejárt, rossz alak (a hívó mindegyikre ugyanazt a 404-et adja). */
export function verifyWalletLink(
  secret: string,
  token: string,
  now: Date = new Date(),
): WalletLinkClaims | null {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, signature] = parts as [string, string];
  const expected = mac(secret, body);
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!Array.isArray(decoded) || decoded.length !== 3) return null;
  const [customerId, platform, expires] = decoded as unknown[];
  if (
    typeof customerId !== "string" ||
    !customerId ||
    (platform !== "apple" && platform !== "google") ||
    typeof expires !== "number" ||
    !Number.isFinite(expires) ||
    expires * 1000 < now.getTime()
  )
    return null;
  return { customerId, platform, expires };
}
