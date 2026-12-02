import { readFileSync } from "node:fs";

/**
 * A HŰSÉGKÁRTYA WALLET-BEÁLLÍTÁSAI (e295215d, 5. szelet). Mindent környezeti változó ad; a tanúsítványok és a kulcsok FÁJLBÓL jönnek (az
 * útvonal a változó, a kulcs nem kerül a környezet szövegébe, és a tárolás Balázs dolga); a link-titok és az Apple kulcs jelszava környezeti ÉRTÉK. A KAPCSOLÓ ALAPBÓL KI: `LOYALTY_WALLET=on` nélkül a modul nem ad linket, és a
 * végpontjai 404-et adnak. Platformonként külön áll: ha az egyik teljes, a másik hiányos, csak az egyik link készül (a hiányos okát
 * a `problems` mondja meg, titok nélkül).
 *
 *   LOYALTY_WALLET                       on, a bekapcsoláshoz
 *   WEB_URL                              a nyilvános cím (a linkek ezen át, az /api előtaggal mennek)
 *   LOYALTY_WALLET_LINK_SECRET           legalább 32 karakter, a linkek aláírásához
 *   LOYALTY_WALLET_LINK_TTL_DAYS         a link érvényessége (alap: 180 nap)
 *   APPLE_WALLET_PASS_TYPE_ID            pl. pass.hu.acropora.torzskartya
 *   APPLE_WALLET_TEAM_ID                 az Apple fejlesztői csapat azonosítója (10 karakter)
 *   APPLE_WALLET_SIGNER_CERT_FILE        a Pass Type ID tanúsítvány, PEM
 *   APPLE_WALLET_SIGNER_KEY_FILE         a hozzá tartozó privát kulcs, PEM
 *   APPLE_WALLET_KEY_PASSPHRASE          csak ha a kulcs jelszóval védett
 *   APPLE_WALLET_WWDR_FILE               az Apple WWDR köztes tanúsítvány, PEM
 *   APPLE_WALLET_SIGNATURE_DIGEST        sha256 (alap) vagy sha1: az aláírás kivonata
 *   GOOGLE_WALLET_ISSUER_ID              a Google Wallet kibocsátó azonosítója
 *   GOOGLE_WALLET_SERVICE_ACCOUNT_FILE   a service account JSON kulcsa (client_email és private_key kell benne)
 *   GOOGLE_WALLET_CLASS_SUFFIX           az osztály azonosítója a kibocsátó után (alap: acropora_torzskartya)
 */
export interface AppleWalletConfig {
  passTypeId: string;
  teamId: string;
  signerCertPem: string;
  signerKeyPem: string;
  keyPassphrase: string | undefined;
  wwdrPem: string;
  digest: "sha1" | "sha256";
}

export interface GoogleWalletConfig {
  issuerId: string;
  serviceAccountEmail: string;
  privateKeyPem: string;
  classSuffix: string;
}

export interface LoyaltyWalletConfig {
  enabled: boolean;
  /** `WEB_URL` záró perjel nélkül; üres, ha nincs beállítva (akkor nincs link). */
  webUrl: string;
  linkSecret: string;
  linkTtlDays: number;
  apple: AppleWalletConfig | null;
  google: GoogleWalletConfig | null;
  /** Mi hiányzik vagy hibás, platformonként: a naplóba és a tesztbe, SOHA titokkal. */
  problems: string[];
}

type Env = Record<string, string | undefined>;
type FileReader = (path: string) => string;

const text = (env: Env, name: string): string => env[name]?.trim() ?? "";

export function loadWalletConfig(
  env: Env = process.env,
  readFile: FileReader = (path) => readFileSync(path, "utf8"),
): LoyaltyWalletConfig {
  const problems: string[] = [];
  const enabled = text(env, "LOYALTY_WALLET") === "on";
  const config: LoyaltyWalletConfig = {
    enabled,
    webUrl: text(env, "WEB_URL").replace(/\/+$/, ""),
    linkSecret: text(env, "LOYALTY_WALLET_LINK_SECRET"),
    linkTtlDays: Math.max(
      1,
      Number.parseInt(text(env, "LOYALTY_WALLET_LINK_TTL_DAYS"), 10) || 180,
    ),
    apple: null,
    google: null,
    problems,
  };
  if (!enabled) return config;
  if (!config.webUrl) problems.push("WEB_URL hiányzik");
  if (config.linkSecret.length < 32)
    problems.push("LOYALTY_WALLET_LINK_SECRET legalább 32 karakter kell");

  const read = (name: string): string | null => {
    const path = text(env, name);
    if (!path) return null;
    try {
      return readFile(path);
    } catch {
      problems.push(`${name}: a fájl nem olvasható`);
      return null;
    }
  };

  const passTypeId = text(env, "APPLE_WALLET_PASS_TYPE_ID");
  if (passTypeId || text(env, "APPLE_WALLET_TEAM_ID")) {
    const teamId = text(env, "APPLE_WALLET_TEAM_ID");
    const cert = read("APPLE_WALLET_SIGNER_CERT_FILE");
    const key = read("APPLE_WALLET_SIGNER_KEY_FILE");
    const wwdr = read("APPLE_WALLET_WWDR_FILE");
    const digest = text(env, "APPLE_WALLET_SIGNATURE_DIGEST") || "sha256";
    const missing = [
      !passTypeId.startsWith("pass.") &&
        "APPLE_WALLET_PASS_TYPE_ID (pass. előtaggal)",
      !teamId && "APPLE_WALLET_TEAM_ID",
      !cert && "APPLE_WALLET_SIGNER_CERT_FILE",
      !key && "APPLE_WALLET_SIGNER_KEY_FILE",
      !wwdr && "APPLE_WALLET_WWDR_FILE",
      digest !== "sha1" &&
        digest !== "sha256" &&
        "APPLE_WALLET_SIGNATURE_DIGEST (sha1 vagy sha256)",
    ].filter((item): item is string => typeof item === "string");
    if (missing.length > 0)
      problems.push(`Apple Wallet hiányos: ${missing.join(", ")}`);
    else
      config.apple = {
        passTypeId,
        teamId,
        signerCertPem: cert!,
        signerKeyPem: key!,
        keyPassphrase: text(env, "APPLE_WALLET_KEY_PASSPHRASE") || undefined,
        wwdrPem: wwdr!,
        digest: digest as "sha1" | "sha256",
      };
  }

  const issuerId = text(env, "GOOGLE_WALLET_ISSUER_ID");
  if (issuerId || text(env, "GOOGLE_WALLET_SERVICE_ACCOUNT_FILE")) {
    const raw = read("GOOGLE_WALLET_SERVICE_ACCOUNT_FILE");
    let account: { client_email?: unknown; private_key?: unknown } = {};
    try {
      account = raw ? (JSON.parse(raw) as typeof account) : {};
    } catch {
      problems.push("GOOGLE_WALLET_SERVICE_ACCOUNT_FILE: nem JSON");
    }
    const suffix =
      text(env, "GOOGLE_WALLET_CLASS_SUFFIX") || "acropora_torzskartya";
    const missing = [
      !/^[0-9]+$/.test(issuerId) && "GOOGLE_WALLET_ISSUER_ID (számjegyek)",
      typeof account.client_email !== "string" && "client_email a kulcsfájlban",
      typeof account.private_key !== "string" && "private_key a kulcsfájlban",
      !/^[A-Za-z0-9._-]+$/.test(suffix) &&
        "GOOGLE_WALLET_CLASS_SUFFIX (betű, szám, . _ -)",
    ].filter((item): item is string => typeof item === "string");
    if (missing.length > 0)
      problems.push(`Google Wallet hiányos: ${missing.join(", ")}`);
    else
      config.google = {
        issuerId,
        serviceAccountEmail: account.client_email as string,
        privateKeyPem: account.private_key as string,
        classSuffix: suffix,
      };
  }
  return config;
}
