import type { AppleCertificateExpiry } from "./certificate-expiry.js";
import type { WalletRunFacts } from "./wallet-runs.js";

/**
 * A `GET /health/wallet` VÁLASZA (task t-20261203-wallet-egeszseg): csak darabszámok, idők és kimenet-nevek, vevőadat nélkül. A flotta valódi
 * kártya nélkül, csak olvasva látja belőle, él-e a Wallet-lánc. Mit NEM tud, kimondva: a Google osztály állapota az UTOLSÓ frissítés kimenete
 * (a végpont nem hív a Google felé), és az Apple "regisztrált eszköz" csak azt mutatja, hogy egy telefon hozzáadta az új pass-t, azt nem, hogy a
 * push meg is érkezett oda (az APNs elfogadása a `sent`).
 */
export interface WalletHealth {
  generatedAt: string;
  switches: {
    loyaltyCard: boolean;
    walletEnabled: boolean;
    appleReady: boolean;
    googleReady: boolean;
  };
  google: {
    configured: boolean;
    /** exists: az utolsó frissítés updated; not_found: az utolsó not_found; unknown: még nem volt, vagy rejected / failed. */
    classState: "exists" | "not_found" | "unknown";
    last: { at: string; outcome: string; code: string | null } | null;
    lastSuccessAt: string | null;
    last24h: Record<string, number>;
  };
  apple: {
    configured: boolean;
    /**
     * When the Pass Type ID certificate (it signs the passes AND is the push's TLS certificate) and the WWDR intermediate expire: date and
     * whole days left (task wallet-tanusitvany-lejarat). Null when Apple is not set up. Dates only, never the certificate itself.
     */
    certificates: AppleCertificateExpiry | null;
    registrations: { total: number; devices: number; createdLast24h: number };
    push: {
      last: { at: string; outcome: string; code: string | null } | null;
      lastSuccessAt: string | null;
      last24h: {
        runs: number;
        devices: number;
        sent: number;
        removed: number;
        failed: number;
      };
      /** A hibák kódjai az elmúlt 24 órában, darabszámmal (egy kör több kódot is hordozhat). */
      failureCodes24h: Record<string, number>;
    };
  };
  oldCards: {
    from: string | null;
    before: string;
    candidates: number;
    customersInWindow: number;
    withRegisteredDevice: number;
    mailedAfter: number;
    alreadyResent: number;
  };
  refreshMail: {
    /** A küldő elfogadta. */
    sent: number;
    /** Foglalt, még nincs kész, és a foglalás nem járt le (fut). */
    pending: number;
    /** Foglalt, `sentAt` nélkül, és a foglalás lejárt: nem tudjuk biztosan, hogy kiment-e (a következő küldés újra próbálja). */
    unconfirmed: number;
    /**
     * A legrégebbi NYITOTT (`sentAt` nélküli, fut vagy lejárt) sor ideje, ISO, vagy null, ha nincs ilyen. A sor LEGUTÓBBI foglalásának ideje
     * (egy átvétel megújítja): a flotta ebből órákban méri, mióta áll a legrégebbi nyitott sor (task t-20261203-wallet-oldestopenat).
     */
    oldestOpenAt: string | null;
  };
}

export interface WalletHealthInput {
  now: Date;
  switches: WalletHealth["switches"];
  facts: WalletRunFacts;
  /** The Apple certificates' expiry (`LoyaltyWalletLinks.appleCertificateExpiry`); null when Apple is not set up. */
  appleCertificates: AppleCertificateExpiry | null;
  oldCards: WalletHealth["oldCards"];
  refreshMail: Omit<WalletHealth["refreshMail"], "oldestOpenAt"> & {
    oldestOpenAt: Date | null;
  };
}

const iso = (date: Date | null) => (date ? date.toISOString() : null);
const run = (
  row: { at: Date; outcome: string; code: string | null } | null,
): { at: string; outcome: string; code: string | null } | null =>
  row
    ? { at: row.at.toISOString(), outcome: row.outcome, code: row.code }
    : null;

export function summarizeWallet(input: WalletHealthInput): WalletHealth {
  const { facts } = input;
  const lastGoogle = facts.last.GOOGLE_CLASS;
  const googleByOutcome: Record<string, number> = {};
  for (const row of facts.last24h)
    if (row.kind === "GOOGLE_CLASS")
      googleByOutcome[row.outcome] =
        (googleByOutcome[row.outcome] ?? 0) + row.runs;
  const push = { runs: 0, devices: 0, sent: 0, removed: 0, failed: 0 };
  for (const row of facts.last24h)
    if (row.kind === "APPLE_PUSH") {
      push.runs += row.runs;
      push.devices += row.devices;
      push.sent += row.sent;
      push.removed += row.removed;
      push.failed += row.failed;
    }
  const failureCodes: Record<string, number> = {};
  for (const joined of facts.pushCodes24h)
    for (const code of joined.split(",").map((part) => part.trim()))
      if (code) failureCodes[code] = (failureCodes[code] ?? 0) + 1;
  return {
    generatedAt: input.now.toISOString(),
    switches: input.switches,
    google: {
      configured: input.switches.googleReady,
      classState:
        lastGoogle?.outcome === "updated"
          ? "exists"
          : lastGoogle?.outcome === "not_found"
            ? "not_found"
            : "unknown",
      last: run(lastGoogle),
      lastSuccessAt: iso(facts.lastSuccessAt.GOOGLE_CLASS),
      last24h: googleByOutcome,
    },
    apple: {
      configured: input.switches.appleReady,
      certificates: input.appleCertificates,
      registrations: facts.registrations,
      push: {
        last: run(facts.last.APPLE_PUSH),
        lastSuccessAt: iso(facts.lastSuccessAt.APPLE_PUSH),
        last24h: push,
        failureCodes24h: failureCodes,
      },
    },
    oldCards: input.oldCards,
    refreshMail: {
      ...input.refreshMail,
      oldestOpenAt: iso(input.refreshMail.oldestOpenAt),
    },
  };
}
