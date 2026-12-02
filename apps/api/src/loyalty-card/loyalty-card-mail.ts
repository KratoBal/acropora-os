import {
  escapeHtml,
  richHtmlToText,
  sanitizeRichHtml,
} from "@acropora/rich-text";

import type { OutgoingMail } from "../notifications/mail/mail.port.js";
import { createAssetQr } from "../service-assets/qr-svg.js";

/** The QR's `Content-ID` in the mail: the HTML points at it with `cid:`. */
export const LOYALTY_CARD_QR_CID = "torzskartya-qr@acropora";
export const LOYALTY_CARD_SUBJECT = "Az Acropora digitális törzskártyád";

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
}

/**
 * THE CARD MAIL (card e295215d, slice 2): the customer number in text and as a QR, embedded (`cid:`), so the card shows on the
 * phone without a download. The values go escaped into the HTML, then the sanitizer runs with `cid:` images allowed (the MIME
 * builder checks the same pairing: every referenced image attached, and only those). No name: the card was asked for in the
 * store, and the mail says only what the card needs.
 */
export function loyaltyCardMail(input: LoyaltyCardMailInput): OutgoingMail {
  const number = escapeHtml(input.customerNumber);
  const nyers = [
    "<h2>Az Acropora digitális törzskártyád</h2>",
    "<p>Szia!</p>",
    "<p>Ez a törzskártyád. Fizetéskor mutasd meg a pultnál ezt a QR-kódot, vagy mondd be a vevőszámodat, és a vásárlás után járó pontok a kártyádra kerülnek.</p>",
    `<p data-align="center"><img src="cid:${LOYALTY_CARD_QR_CID}" alt="Törzskártya QR-kód: ${number}" width="240"></p>`,
    `<p data-align="center">Vevőszámod: <strong>${number}</strong></p>`,
    "<p>A pontjaid közösek a webshoppal: ha a webshopban ezzel az e-mail-címmel regisztrálsz, ott is látod és beválthatod őket.</p>",
    "<p>Acropora</p>",
  ].join("");
  const html = sanitizeRichHtml(nyers, { allowCidImages: true });
  return {
    to: [input.email],
    subject: LOYALTY_CARD_SUBJECT,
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
