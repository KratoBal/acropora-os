import {
  authenticationVerdict,
  dkimAlignedVerdict,
  parseAuthenticationResults,
} from "../../service-drafts/ticket-mail/ticket-mail-message.js";

/**
 * IS A SUPPLIER INVOICE MAIL'S SENDER VERIFIED? For this reader only (acrobot,
 * 2027-01-01, after a measurement of a year of the real mails):
 *
 *   - by the rule of the ticket mails (`authenticationVerdict`), or
 *   - when the sender's domain has no DMARC record, so Gmail writes no `dmarc`
 *     result at all: a DKIM pass signed for EXACTLY the From's domain. Several
 *     suppliers' mails come like this.
 *
 * A `dmarc=fail` is never verified, whatever signed it, and an SPF pass alone
 * never verifies. There is no exception for a shared mail service that signs
 * with its own name: such a mail still opens an arrival, it only may not
 * replace what is already there (`placeDocument`).
 */
export function supplierSenderVerified(
  authenticationResults: readonly string[],
  address: string | null,
): boolean {
  if (!address) return false;
  if (authenticationVerdict(authenticationResults, address).verified)
    return true;
  const domain = address.slice(address.lastIndexOf("@") + 1);
  let gmailHeaders = 0;
  for (const header of authenticationResults) {
    const parsed = parseAuthenticationResults(header);
    if (!parsed) {
      if (/^\s*mx\.google\.com\b/i.test(header)) return false;
      continue;
    }
    if (parsed.authservId !== "mx.google.com") continue;
    gmailHeaders++;
    // every Gmail header has to say it, as in the ticket mails' rule
    if (
      parsed.results.some((entry) => entry.method === "dmarc") ||
      !dkimAlignedVerdict(parsed.results, domain).verified
    )
      return false;
  }
  return gmailHeaders > 0;
}
