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
  /**
   * A vevő link-verziója (`Customer.walletLinkVersion`), amikor a link készült. A 0. verzió a régi, három elemes alak: a már kiadott
   * linkek tartalma betűre változatlan marad, és egy futás közbeni régi példány is elfogadja. Egy visszavonás (a verzió növelése) után a
   * régi verziójú link a feloldásnál elutasítódik.
   */
  version: number;
}

const b64 = (buffer: Buffer): string => buffer.toString("base64url");

function mac(secret: string, body: string): Buffer {
  return createHmac("sha256", secret).update(body).digest();
}

export function signWalletLink(
  secret: string,
  claims: Omit<WalletLinkClaims, "version"> & { version?: number },
): string {
  const version = claims.version ?? 0;
  // a 0. verzió a régi alak (három elem): a kiadott linkek és a régi példányok ugyanazt a tartalmat látják
  const parts: unknown[] = [claims.customerId, claims.platform, claims.expires];
  if (version > 0) parts.push(version);
  const body = b64(Buffer.from(JSON.stringify(parts)));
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
  if (!Array.isArray(decoded) || (decoded.length !== 3 && decoded.length !== 4))
    return null;
  const [customerId, platform, expires, rawVersion] = decoded as unknown[];
  // három elem = a 0. verzió; a negyedik elem csak egy 1 vagy nagyobb egész lehet (a 0 és a törtek nem kanonikusak)
  if (
    decoded.length === 4 &&
    (typeof rawVersion !== "number" ||
      !Number.isInteger(rawVersion) ||
      rawVersion < 1)
  )
    return null;
  const version = decoded.length === 4 ? (rawVersion as number) : 0;
  if (
    typeof customerId !== "string" ||
    !customerId ||
    (platform !== "apple" && platform !== "google") ||
    typeof expires !== "number" ||
    !Number.isFinite(expires) ||
    expires * 1000 < now.getTime()
  )
    return null;
  return { customerId, platform, expires, version };
}
