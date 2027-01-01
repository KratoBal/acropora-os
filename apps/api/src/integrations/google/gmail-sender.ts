import {
  authenticationVerdict,
  parseSingleAddress,
} from "../../service-drafts/ticket-mail/ticket-mail-message.js";

/**
 * THE SENDER OF A SETTLEMENT MAIL, by the one rule the service-ticket mails
 * and the invoice collection use (`authenticationVerdict`), and that the
 * verified domain is the one this pull reads.
 *
 * Works on the headers of the message already fetched: no extra Gmail call.
 * Measured before it was wired in (2027-01-01, a year of the real mailbox):
 * all 200 GLS, Foxpost and SimplePay settlement mails pass.
 *
 * Null: the sender is verified. Otherwise the reason, for the error's code; the
 * caller reads nothing from the mail and does not record it, so it stays
 * counted in every run until it is deleted or read by hand.
 */
export function senderRefusal(
  headers:
    | ReadonlyArray<{
        name?: string | undefined;
        value?: string | undefined;
      }>
    | undefined,
  domain: string,
): string | null {
  const values = (name: string) =>
    (headers ?? []).flatMap((header) =>
      header.name?.toLowerCase() === name ? [header.value ?? ""] : [],
    );
  const from = values("from");
  const address = from.length === 1 ? parseSingleAddress(from[0]) : null;
  const verdict = authenticationVerdict(
    values("authentication-results"),
    address,
  );
  if (!verdict.verified) return verdict.reason;
  return address?.endsWith(`@${domain}`) ? null : "OTHER_DOMAIN";
}
