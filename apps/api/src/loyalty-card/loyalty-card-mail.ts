import {
  escapeHtml,
  richHtmlToText,
  sanitizeRichHtml,
} from "@acropora/rich-text";
import {
  LOYALTY_CARD_TEXT_DEFAULTS,
  type LoyaltyCardTexts,
} from "@acropora/types";

import type { OutgoingMail } from "../notifications/mail/mail.port.js";
import { formatMailFrom } from "../notifications/mail/mime.js";
import { createAssetQr } from "../service-assets/qr-svg.js";

/** The QR's `Content-ID` in the mail: the HTML points at it with `cid:`. */
export const LOYALTY_CARD_QR_CID = "torzskartya-qr@acropora";
export const LOYALTY_CARD_SUBJECT =
  LOYALTY_CARD_TEXT_DEFAULTS["loyaltyCard.mail.subject"];

/** Pixels per QR module in the PNG: a phone's screen shows it large enough for the store's scanner. */
const MODULE_PX = 8;
const QUIET_ZONE = 4;

/**
 * THE CARD'S QR AS A PNG (card e295215d). The payload is the RAW customer number, without a prefix or a URL (murena 64901, my
 * answer 64903): the store's 2D scanner types it into the POS customer field, the same string as typed by hand. Drawn from the
 * encoder's module rows with absolute pixels (the label SVG is sized `100%`, which an image renderer cannot size).
 */
export async function loyaltyCardQrPng(
  customerNumber: string,
): Promise<Uint8Array> {
  const { modules } = createAssetQr(customerNumber);
  const size = (modules.length + QUIET_ZONE * 2) * MODULE_PX;
  const squares: string[] = [];
  modules.forEach((row, y) => {
    for (let x = 0; x < row.length; x++)
      if (row[x] === "1")
        squares.push(
          `M${(x + QUIET_ZONE) * MODULE_PX},${(y + QUIET_ZONE) * MODULE_PX}h${MODULE_PX}v${MODULE_PX}h-${MODULE_PX}z`,
        );
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${squares.join("")}" fill="#000"/></svg>`;
  const { default: sharp } = await import("sharp");
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

export interface LoyaltyCardMailInput {
  readonly email: string;
  readonly customerNumber: string;
  readonly qrPng: Uint8Array;
  /** The `From:` header, or nothing: the sender's own default (ticket@) goes. */
  readonly from?: string;
  /** The Wallet links (`LoyaltyWalletLinks.forCustomer`): a button per link that is set; none, no Wallet line. */
  readonly wallet?: {
    readonly apple: string | null;
    readonly google: string | null;
  } | null;
  /** The card's wording (`LoyaltyCardTextsService.resolved`); none, the texts of today. */
  readonly texts?: LoyaltyCardTexts;
  /**
   * The card was refreshed (card ec749b25): one more line after the intro tells the customer to add the card to the phone again, because
   * the pass they hold cannot update. Only the re-sent mail sets it; the first card mail is untouched.
   */
  readonly refresh?: boolean;
}

export const APPLE_WALLET_BUTTON =
  LOYALTY_CARD_TEXT_DEFAULTS["loyaltyCard.mail.appleButton"];
export const GOOGLE_WALLET_BUTTON =
  LOYALTY_CARD_TEXT_DEFAULTS["loyaltyCard.mail.googleButton"];

/** The display name when `LOYALTY_CARD_MAIL_FROM_NAME` is empty. */
export const DEFAULT_LOYALTY_CARD_MAIL_FROM_NAME = "Acropora";

/**
 * THE CARD MAIL'S SENDER (acrobot 64980: info@). `LOYALTY_CARD_MAIL_FROM` is the info@ "send as" alias on the same ticket@
 * Gmail sender, not a new token; empty, the sender's own default goes, so the test server sends without the setting.
 */
export function loyaltyCardMailFrom(
  environment: NodeJS.ProcessEnv,
): string | undefined {
  const address = environment.LOYALTY_CARD_MAIL_FROM?.trim();
  return address
    ? formatMailFrom(
        environment.LOYALTY_CARD_MAIL_FROM_NAME?.trim() ||
          DEFAULT_LOYALTY_CARD_MAIL_FROM_NAME,
        address,
      )
    : undefined;
}

/**
 * THE CARD MAIL (card e295215d, slice 2): the customer number in text and as a QR, embedded (`cid:`), so the card shows on the
 * phone without a download. The values go escaped into the HTML, then the sanitizer runs with `cid:` images allowed (the MIME
 * builder checks the same pairing: every referenced image attached, and only those). No name: the card was asked for in the
 * store, and the mail says only what the card needs.
 */
function walletButton(
  link: string | null | undefined,
  label: string,
): string[] {
  return link
    ? [
        `<p data-align="center" data-cta=""><a href="${escapeHtml(link)}">${label}</a></p>`,
      ]
    : [];
}

export function loyaltyCardMail(input: LoyaltyCardMailInput): OutgoingMail {
  const number = escapeHtml(input.customerNumber);
  // every wording comes from the card's texts (the staff's override, else the text that stood here); escaped, as the number is
  const texts = input.texts ?? LOYALTY_CARD_TEXT_DEFAULTS;
  const t = (key: keyof LoyaltyCardTexts) => escapeHtml(texts[key]);
  const nyers = [
    `<h2>${t("loyaltyCard.mail.heading")}</h2>`,
    `<p>${t("loyaltyCard.mail.greeting")}</p>`,
    `<p>${t("loyaltyCard.mail.intro")}</p>`,
    ...(input.refresh ? [`<p>${t("loyaltyCard.mail.refreshNote")}</p>`] : []),
    `<p data-align="center"><img src="cid:${LOYALTY_CARD_QR_CID}" alt="${t("loyaltyCard.mail.qrAlt").split("{number}").join(number)}" width="240"></p>`,
    `<p data-align="center">${t("loyaltyCard.mail.numberLabel")} <strong>${number}</strong></p>`,
    // the Wallet buttons (e295215d slice 5, murena #3155): after the number, before the webshop line, only for a link that is set
    ...walletButton(input.wallet?.apple, t("loyaltyCard.mail.appleButton")),
    ...walletButton(input.wallet?.google, t("loyaltyCard.mail.googleButton")),
    `<p>${t("loyaltyCard.mail.webshopNote")}</p>`,
    `<p>${t("loyaltyCard.mail.signature")}</p>`,
  ].join("");
  const html = sanitizeRichHtml(nyers, { allowCidImages: true });
  return {
    ...(input.from ? { from: input.from } : {}),
    to: [input.email],
    subject: texts["loyaltyCard.mail.subject"],
    html,
    text: richHtmlToText(html),
    inlineImages: [
      {
        contentId: LOYALTY_CARD_QR_CID,
        filename: "torzskartya-qr.png",
        contentType: "image/png",
        bytes: input.qrPng,
      },
    ],
  };
}
