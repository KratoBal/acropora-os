import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * WHAT KIND OF ADDRESS A FAILED LOGIN CAME FROM, FOR THE LOG (card 80d19ef1).
 *
 * The login brake counts failures per caller address (`callerAddress`). If the
 * web server reaches the API through an address of its own, every web user
 * shares that one address, and one person's typing errors can lock out
 * everybody. This word in the log answers whether that is so, from real
 * mistyped logins, without a trial lock-out. The address itself is personal
 * data and is never logged, and neither is the e-mail.
 *
 *  - `own-server`  the address the web's public name (`WEB_URL`) resolves to:
 *                  the call went out of the house and came back
 *  - `private`     a container network, the VPN or this machine
 *  - `public`      somebody's own connection: the healthy case for the web
 *  - `public?`     public, but the web's name did not resolve, so it may be the
 *                  server's own
 *  - `unknown`     not an address
 *
 * For `client=ondemand` the caller is the OnDemand's own server, which passes on
 * its user's address in `X-Forwarded-For`. `public` says that it arrived;
 * `own-server` or `private` says that the proxy dropped it, and all of the
 * OnDemand's users share one address in the brake.
 */
export type CallerAddressKind =
  "own-server" | "private" | "public" | "public?" | "unknown";

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["10.0.0.0", 8],
  ["127.0.0.0", 8],
  ["100.64.0.0", 10],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv4");
PRIVATE.addAddress("::1", "ipv6");
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addSubnet("fe80::", 10, "ipv6");

/** `::ffff:10.0.0.1` is how a dual-stack socket writes an IPv4 caller. */
function plain(address: string): string {
  return address.trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
}

/** `own` is null when the server's own addresses could not be read. */
export function callerAddressKind(
  address: string,
  own: readonly string[] | null,
): CallerAddressKind {
  const caller = plain(address);
  const version = isIP(caller);
  if (version === 0) return "unknown";
  if (own?.some((mine) => plain(mine) === caller)) return "own-server";
  if (PRIVATE.check(caller, version === 4 ? "ipv4" : "ipv6")) return "private";
  return own === null ? "public?" : "public";
}

/** The addresses the web's public name resolves to; null if that is not known. */
export async function ownServerAddresses(
  webUrl: string | undefined,
  resolve: (host: string) => Promise<{ address: string }[]> = (host) =>
    lookup(host, { all: true }),
): Promise<string[] | null> {
  try {
    const found = await resolve(new URL(webUrl ?? "").hostname);
    return found.length > 0 ? found.map((entry) => entry.address) : null;
  } catch {
    return null;
  }
}
