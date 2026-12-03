import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * THE APPLE PASS'S AUTHENTICATION TOKEN (card ec749b25). Apple's web service calls carry `Authorization: ApplePass <token>`, the token
 * being the `authenticationToken` of the pass.json. It must not change when the pass is updated, and it must not be guessable from the
 * serial number (the serial is the customer number, printed on the card).
 *
 * So it is DERIVED, not stored: an HMAC-SHA256 of the serial under the link secret, with a domain label so it can never equal a link
 * signature. Stable for a serial as long as the secret stays; rotating `LOYALTY_WALLET_LINK_SECRET` revokes every issued pass's access
 * (the devices stop updating until the pass is added again), which is the revocation the links lack.
 */
const LABEL = "apple-pass-auth\u0000";

export function applePassAuthToken(secret: string, serial: string): string {
  return createHmac("sha256", secret)
    .update(`${LABEL}${serial}`)
    .digest("base64url");
}

/** True if the `Authorization` header is `ApplePass <the token of this serial>`; a missing, other-scheme or other-serial header is false, never a throw. */
export function applePassAuthorized(
  secret: string,
  serial: string,
  header: string | undefined,
): boolean {
  const match = /^ApplePass (\S+)$/.exec(header ?? "");
  if (!match) return false;
  const given = Buffer.from(match[1]!);
  const expected = Buffer.from(applePassAuthToken(secret, serial));
  return given.length === expected.length && timingSafeEqual(given, expected);
}
