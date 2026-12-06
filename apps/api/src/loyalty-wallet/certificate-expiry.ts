import { X509Certificate } from "node:crypto";

/**
 * WHEN A WALLET CERTIFICATE EXPIRES (task wallet-tanusitvany-lejarat, card 63b460ec): the date and the whole days left, read from the
 * certificate that is already loaded (`loadWalletConfig`), for the fleet's health view. The Pass Type ID certificate signs the passes AND
 * is the TLS client certificate of the Wallet push, so its expiry stops both; the WWDR intermediate is in the signature's chain.
 *
 * ONLY the date and the day count leave this function: no PEM, no subject, no serial number. A PEM that does not parse is
 * `notAfter: null`, which the fleet's checker raises as an alert (an unreadable certificate is not an "OK").
 */
export interface CertificateExpiry {
  /** ISO time of the certificate's `notAfter`, or null when the PEM does not parse. */
  notAfter: string | null;
  /** Whole days from `now` to `notAfter`, rounded DOWN; zero or negative when it has expired; null when `notAfter` is. */
  daysLeft: number | null;
}

const DAY_MS = 86_400_000;

export function certificateExpiry(pem: string, now: Date): CertificateExpiry {
  try {
    const notAfter = new Date(new X509Certificate(pem).validTo);
    if (Number.isNaN(notAfter.getTime()))
      return { notAfter: null, daysLeft: null };
    return {
      notAfter: notAfter.toISOString(),
      daysLeft: Math.floor((notAfter.getTime() - now.getTime()) / DAY_MS),
    };
  } catch {
    return { notAfter: null, daysLeft: null };
  }
}

export interface AppleCertificateExpiry {
  signer: CertificateExpiry;
  wwdr: CertificateExpiry;
}
