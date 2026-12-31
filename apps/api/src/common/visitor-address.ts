import {
  VISITOR_ADDRESS_HEADER,
  WEB_PROXY_SECRET_HEADER,
  WEB_PROXY_SECRET_MIN,
  webProxySecretOf,
} from "@acropora/types";
import { Logger } from "@nestjs/common";
import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export interface AddressedRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
}

/** What a request says of the web's vouching; the first of each kind is logged once per process. */
export type Vouching =
  "vouched" | "secret-missing-here" | "secret-missing-there" | "mismatch";

const SAYS: Record<Vouching, string> = {
  vouched:
    "Visitor address: the web vouches for its visitors, the secret matches",
  "secret-missing-here":
    "Visitor address: OS_WEB_PROXY_SECRET is not set here (or not usable: too short, or not plain characters), but a request came with a visitor's address; every web visitor counts as one address",
  "secret-missing-there":
    "Visitor address: a request came with a visitor's address and no secret; if it was the web's or the partner portal's, OS_WEB_PROXY_SECRET is not set there (or not usable: too short, or not plain characters)",
  mismatch:
    "Visitor address: a request came with another secret; if it was the web's or the partner portal's, OS_WEB_PROXY_SECRET differs in the two apps",
};

const logger = new Logger("VisitorAddress");
const said = new Set<Vouching>();
function sayOnce(what: Vouching): void {
  if (said.has(what)) return;
  said.add(what);
  if (what === "vouched") logger.log(SAYS[what]);
  else logger.warn(SAYS[what]);
}

/** `::ffff:203.0.113.7` is how a dual-stack socket writes an IPv4 caller: one caller, one key. */
export const plainAddress = (address: string): string =>
  address.trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");

const one = (request: AddressedRequest, name: string): string => {
  const value = request.headers[name];
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
};

const digest = (text: string) => createHash("sha256").update(text).digest();

/**
 * The visitor's address as our web server vouches for it (card 80d19ef1), or null: no secret here, a wrong one there, or not an address. A
 * caller who writes the header without the secret is not believed.
 */
export function vouchedVisitor(
  request: AddressedRequest,
  secret: string | undefined = process.env.OS_WEB_PROXY_SECRET,
  say: (what: Vouching) => void = sayOnce,
): string | null {
  const address = plainAddress(one(request, VISITOR_ADDRESS_HEADER));
  if (isIP(address) === 0) return null;
  const mine = webProxySecretOf(secret);
  const given = one(request, WEB_PROXY_SECRET_HEADER);
  const verdict: Vouching = !mine
    ? "secret-missing-here"
    : !given
      ? "secret-missing-there"
      : timingSafeEqual(digest(mine), digest(given))
        ? "vouched"
        : "mismatch";
  say(verdict);
  return verdict === "vouched" ? address : null;
}

/** Said at start, where a deploy's log shows it. */
export function sayIfSecretMissing(
  environment: Record<string, string | undefined>,
  warn: (text: string) => void,
): void {
  if (!webProxySecretOf(environment.OS_WEB_PROXY_SECRET))
    warn(
      `OS_WEB_PROXY_SECRET is not set, is shorter than ${WEB_PROXY_SECRET_MIN} characters, or holds something other than plain characters (letters, digits, signs, no space): every web visitor counts as one address in the login lock and the public limits`,
    );
}
