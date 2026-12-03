import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import PizZip from "pizzip";

import {
  LOYALTY_CARD_TEXT_DEFAULTS,
  type LoyaltyCardTexts,
} from "@acropora/types";

import type { AppleWalletConfig } from "./loyalty-wallet.config.js";
import { signDetached } from "./cms-sign.js";

/**
 * AZ APPLE WALLET PASS (.pkpass) ÖSSZEÁLLÍTÁSA (e295215d, 5. szelet), a vevő törzskártyájához (storeCard).
 *
 * FORRÁS, ÉS AMI NEM IGAZOLT: a csomag szerkezetét (pass.json és képek, manifest.json SHA-1 kivonatokkal, `signature` leválasztott PKCS#7
 * a WWDR tanúsítvánnyal és signing-time-mal, ZIP, application/vnd.apple.pkpass), a kötelező felső szintű kulcsokat (formatVersion,
 * passTypeIdentifier, serialNumber, teamIdentifier, organizationName, description, a stílus kulcsa) és az ikon/logó méretét az Apple
 * Wallet Developer Guide (Pass Design and Creation és Distributing Passes, frissítve 2018-01-16) mondja. A mező-szótár (key, label,
 * value), a `barcodes` tömb (format, message, messageEncoding, altText), a színek (rgb()) és a logoText kulcsai a mai Apple-oldalakról
 * NEM voltak lekérhetők (JavaScript-renderelés), ezeket az Apple dokumentációjának általam ismert alakjából írtam. Az igazolás egy
 * valódi Pass Type ID tanúsítvánnyal, valódi eszközön történő hozzáadás: ez Balázs-teendő, lásd docs/loyalty-wallet.md.
 */

export interface PassCustomer {
  /** a vonalkód üzenete is: a nyers vevőszám, semmi más (ugyanaz, mint a levél QR-ja) */
  customerNumber: string;
  displayName: string;
}

/** Az iso-8859-1 vonalkód-kódolás csak latin-1 szöveget visz: a vevőszám ilyen (VEVO-0001); ha nem, nincs Apple pass, nem torzítunk. */
export const isLatin1 = (value: string): boolean => /^[\u0000-ÿ]*$/.test(value);

const HERE = dirname(fileURLToPath(import.meta.url));

/** A logó SVG-je a `assets/branding` alól: a futás könyvtárától felfelé keres (a PDF-logó ugyanígy). */
function logoSvg(): Buffer {
  let directory = HERE;
  for (;;) {
    try {
      return readFileSync(
        join(directory, "assets", "branding", "acropora-logo.svg"),
      );
    } catch {
      const parent = dirname(directory);
      if (parent === directory)
        throw new Error("Az Acropora logó nem található a Wallet pass-hoz.");
      directory = parent;
    }
  }
}

let images: Map<string, Buffer> | null = null;

/** icon (29 pt) és logo (legfeljebb 160x50 pt), 1x, 2x, 3x; a kicsi méretű png-k a logóból, átlátszó háttéren. */
async function passImages(): Promise<Map<string, Buffer>> {
  if (images) return images;
  const { default: sharp } = await import("sharp");
  const svg = logoSvg();
  const out = new Map<string, Buffer>();
  for (const scale of [1, 2, 3] as const) {
    const suffix = scale === 1 ? "" : `@${scale}x`;
    out.set(
      `icon${suffix}.png`,
      await sharp(svg, { density: 300 })
        .resize(29 * scale, 29 * scale, {
          fit: "contain",
          background: { r: 255, g: 255, b: 255, alpha: 0 },
        })
        .png()
        .toBuffer(),
    );
    out.set(
      `logo${suffix}.png`,
      await sharp(svg, { density: 300 })
        .resize(160 * scale, 50 * scale, { fit: "inside" })
        .png()
        .toBuffer(),
    );
  }
  images = out;
  return out;
}

/** A logó 3x-es png-je (a Google programLogo-jához, nyilvános címen). */
export async function passLogoPng(): Promise<Buffer> {
  return (await passImages()).get("logo@3x.png")!;
}

/**
 * The pass's update address and its authentication token (card ec749b25). Both keys go into pass.json together or not at all: with them the
 * Wallet app registers the device and asks for newer versions; the token must not change between versions (Apple: pass.json keys
 * `webServiceURL` and `authenticationToken`, at least 16 characters, HTTPS).
 */
export interface PassWebService {
  url: string;
  authenticationToken: string;
}

export function passJson(
  config: AppleWalletConfig,
  customer: PassCustomer,
  texts: LoyaltyCardTexts = LOYALTY_CARD_TEXT_DEFAULTS,
  webService: PassWebService | null = null,
): string {
  return JSON.stringify({
    formatVersion: 1,
    ...(webService
      ? {
          webServiceURL: webService.url,
          authenticationToken: webService.authenticationToken,
        }
      : {}),
    passTypeIdentifier: config.passTypeId,
    teamIdentifier: config.teamId,
    serialNumber: customer.customerNumber,
    organizationName: texts["loyaltyCard.pass.organization"],
    description: texts["loyaltyCard.pass.name"],
    logoText: texts["loyaltyCard.pass.logoText"],
    // az Acropora logó színei: sötét szöveg, a kék felirat; a szín nem az én döntésem, ha más kell, ez az egy hely
    backgroundColor: "rgb(255, 255, 255)",
    foregroundColor: "rgb(4, 6, 6)",
    labelColor: "rgb(40, 66, 156)",
    storeCard: {
      primaryFields: [
        {
          key: "customerNumber",
          label: texts["loyaltyCard.pass.numberLabel"],
          value: customer.customerNumber,
        },
      ],
      secondaryFields: [
        {
          key: "name",
          label: texts["loyaltyCard.pass.nameLabel"],
          value: customer.displayName,
        },
      ],
      backFields: [
        {
          key: "about",
          label: texts["loyaltyCard.pass.backTitle"],
          value: texts["loyaltyCard.pass.backText"],
        },
      ],
    },
    barcodes: [
      {
        format: "PKBarcodeFormatQR",
        message: customer.customerNumber,
        messageEncoding: "iso-8859-1",
        altText: customer.customerNumber,
      },
    ],
  });
}

/** A kész .pkpass (ZIP) bájtjai. */
export async function buildPkpass(
  config: AppleWalletConfig,
  customer: PassCustomer,
  signedAt: Date = new Date(),
  texts: LoyaltyCardTexts = LOYALTY_CARD_TEXT_DEFAULTS,
  /** The optional strip behind the number (55864e4c), in three densities; none, the pass looks as it did. */
  strip: { x1: Buffer; x2: Buffer; x3: Buffer } | null = null,
  /** The update address and token (card ec749b25); none, the pass is a one-off that never updates. */
  webService: PassWebService | null = null,
): Promise<Buffer> {
  if (!isLatin1(customer.customerNumber))
    throw new Error("A vevőszám nem latin-1: a vonalkód nem kódolható.");
  const files = new Map<string, Buffer>([
    [
      "pass.json",
      Buffer.from(passJson(config, customer, texts, webService), "utf8"),
    ],
  ]);
  for (const [name, content] of await passImages()) files.set(name, content);
  if (strip) {
    files.set("strip.png", strip.x1);
    files.set("strip@2x.png", strip.x2);
    files.set("strip@3x.png", strip.x3);
  }

  // manifest.json: fájlnév -> SHA-1 (hex), a manifest és az aláírás kivételével minden fájlra
  const manifest = Buffer.from(
    JSON.stringify(
      Object.fromEntries(
        [...files].map(([name, content]) => [
          name,
          createHash("sha1").update(content).digest("hex"),
        ]),
      ),
    ),
    "utf8",
  );
  const signature = signDetached({
    content: manifest,
    signerCertPem: config.signerCertPem,
    signerKeyPem: config.signerKeyPem,
    ...(config.keyPassphrase ? { keyPassphrase: config.keyPassphrase } : {}),
    extraCertsPem: [config.wwdrPem],
    digest: config.digest,
    signedAt,
  });

  const zip = new PizZip();
  for (const [name, content] of files) zip.file(name, content);
  zip.file("manifest.json", manifest);
  zip.file("signature", signature);
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

export const PKPASS_MIME = "application/vnd.apple.pkpass";
