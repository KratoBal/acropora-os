/**
 * HOW A WEB APP OF OURS VOUCHES FOR ITS VISITOR'S ADDRESS TOWARDS THE API (card 80d19ef1). The web calls the API by its public name, so the
 * proxy in front sees the web's own machine and writes that over `X-Forwarded-For`: without these two headers every web visitor is one address
 * for the API's limits, and one person's thirty wrong passwords lock the login for all. The address counts only beside the shared secret
 * (`OS_WEB_PROXY_SECRET`, the same value in both apps). Here, not in one app: the partner portal has the same rewrite.
 */
export const VISITOR_ADDRESS_HEADER = "x-os-visitor-address";
export const WEB_PROXY_SECRET_HEADER = "x-os-web-proxy-secret";
export const WEB_PROXY_SECRET_MIN = 32;

/**
 * A blank or short secret is no secret, on both sides. Nor is one with anything but plain visible characters in it: a header does not carry an
 * accent or a line break as it stands, and setting it would stop every request of the web. It counts as missing, and the API's log says so.
 */
export const webProxySecretOf = (
  value: string | undefined,
): string | undefined => {
  const secret = value?.trim() ?? "";
  return secret.length >= WEB_PROXY_SECRET_MIN && /^[\x21-\x7e]+$/.test(secret)
    ? secret
    : undefined;
};

/**
 * The web's side, on the headers that go on to the API. The address is the LAST entry of `X-Forwarded-For`: the proxy in front of the web writes
 * that one, a visitor may have written the others. Whatever the browser sent under our own two names is thrown away first. Without a secret the
 * address still goes, so the API's log can say that the secret is missing on this side. Whether it is an address the API decides.
 */
export function vouchForVisitor(
  headers: {
    get(name: string): string | null;
    set(name: string, value: string): void;
    delete(name: string): void;
  },
  secretValue: string | undefined,
): void {
  headers.delete(VISITOR_ADDRESS_HEADER);
  headers.delete(WEB_PROXY_SECRET_HEADER);
  const last = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  if (!last) return;
  headers.set(VISITOR_ADDRESS_HEADER, last);
  const secret = webProxySecretOf(secretValue);
  if (secret) headers.set(WEB_PROXY_SECRET_HEADER, secret);
}
