import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildMimeMessage } from "../notifications/mail/mime.js";
import {
  APPLE_WALLET_BUTTON,
  GOOGLE_WALLET_BUTTON,
  LOYALTY_CARD_QR_CID,
  LOYALTY_CARD_SUBJECT,
  loyaltyCardMail,
  loyaltyCardMailFrom,
  loyaltyCardQrPng,
} from "./loyalty-card-mail.js";

/*
  THE CARD MAIL (card e295215d, slice 2). WHAT TURNS RED: the QR not a PNG, or not decodable back to the raw customer number's
  size; the customer number missing from the text or escaped wrongly into the HTML; the QR not referenced by `cid:` or not
  attached under that id (the MIME builder refuses an unpaired one); the From: not the info@ alias when it is set, or set when it
  is empty (the test server must send without it); a customer number that is HTML landing as markup (a tag the sanitizer keeps, so only the escape stops it).
*/
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe("loyaltyCardQrPng", () => {
  it("draws a PNG with whole modules and a quiet zone", async () => {
    const png = await loyaltyCardQrPng("VEVO-00042");
    assert.deepEqual([...png.slice(0, 8)], PNG_SIGNATURE);
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    // IHDR width and height: (37 modules of version 5 + 2 * 4 quiet) * 8 px
    assert.equal(view.getUint32(16), 360);
    assert.equal(view.getUint32(20), 360);
  });
});

describe("loyaltyCardMail", () => {
  const qrPng = new Uint8Array([1, 2, 3]);

  it("carries the number in text and the QR as a cid image, to the address only", () => {
    const mail = loyaltyCardMail({
      email: "anna@example.test",
      customerNumber: "VEVO-00042",
      qrPng,
    });
    assert.deepEqual(mail.to, ["anna@example.test"]);
    assert.equal(mail.subject, LOYALTY_CARD_SUBJECT);
    assert.match(mail.text, /Vevőszámod: VEVO-00042/);
    assert.match(
      mail.html ?? "",
      new RegExp(`src="cid:${LOYALTY_CARD_QR_CID}"`),
    );
    assert.deepEqual(mail.inlineImages, [
      {
        contentId: LOYALTY_CARD_QR_CID,
        filename: "torzskartya-qr.png",
        contentType: "image/png",
        bytes: qrPng,
      },
    ]);
  });

  it("passes the MIME builder's pairing and sanitizer checks", () => {
    const mail = loyaltyCardMail({
      email: "anna@example.test",
      customerNumber: "VEVO-00042",
      qrPng,
    });
    const mime = buildMimeMessage(mail, "ticket@example.test");
    assert.match(mime, new RegExp(`Content-ID: <${LOYALTY_CARD_QR_CID}>`));
  });

  it("escapes a customer number that looks like markup", () => {
    const mail = loyaltyCardMail({
      email: "anna@example.test",
      customerNumber: "<strong>X</strong>",
      qrPng,
    });
    assert.doesNotMatch(mail.html ?? "", /<strong>X<\/strong>/);
    assert.match(mail.html ?? "", /&lt;strong&gt;X&lt;\/strong&gt;/);
  });
});

describe("loyaltyCardMailFrom", () => {
  it("is empty without the address, so the sender's own default goes", () => {
    assert.equal(loyaltyCardMailFrom({}), undefined);
    assert.equal(
      loyaltyCardMailFrom({
        LOYALTY_CARD_MAIL_FROM: "  ",
        LOYALTY_CARD_MAIL_FROM_NAME: "X",
      }),
      undefined,
    );
  });

  it("names the address, with the default name when none is set", () => {
    assert.equal(
      loyaltyCardMailFrom({ LOYALTY_CARD_MAIL_FROM: "info@acropora.hu" }),
      '"Acropora" <info@acropora.hu>',
    );
    assert.equal(
      loyaltyCardMailFrom({
        LOYALTY_CARD_MAIL_FROM: "info@acropora.hu",
        LOYALTY_CARD_MAIL_FROM_NAME: "Acropora Kft.",
      }),
      '"Acropora Kft." <info@acropora.hu>',
    );
  });

  it("puts it on the mail only when there is one", () => {
    const base = {
      email: "a@b.test",
      customerNumber: "VEVO-1",
      qrPng: new Uint8Array([1]),
    };
    assert.equal(loyaltyCardMail(base).from, undefined);
    assert.equal(
      loyaltyCardMail({ ...base, from: '"Acropora" <info@acropora.hu>' }).from,
      '"Acropora" <info@acropora.hu>',
    );
  });
});

describe("the Wallet buttons in the card mail", () => {
  const base = {
    email: "a@b.test",
    customerNumber: "VEVO-1",
    qrPng: new Uint8Array([1]),
  };
  const APPLE = "https://os.test/api/public/loyalty-wallet/apple/t1";
  const GOOGLE = "https://os.test/api/public/loyalty-wallet/google/t2";

  it("puts a button per link that is set, after the number and before the webshop line", () => {
    const html =
      loyaltyCardMail({ ...base, wallet: { apple: APPLE, google: GOOGLE } })
        .html ?? "";
    const apple = html.indexOf(APPLE_WALLET_BUTTON);
    const google = html.indexOf(GOOGLE_WALLET_BUTTON);
    assert.ok(apple > html.indexOf("Vevőszámod"), "apple after the number");
    assert.ok(google > apple, "google after apple");
    assert.ok(
      html.indexOf("webshoppal") > google,
      "both before the webshop line",
    );
    assert.match(html, new RegExp(`href="${APPLE}"`));
    assert.match(html, new RegExp(`href="${GOOGLE}"`));
  });

  it("leaves out the button of a platform without a link, and the whole line without links", () => {
    const onlyGoogle =
      loyaltyCardMail({ ...base, wallet: { apple: null, google: GOOGLE } })
        .html ?? "";
    assert.doesNotMatch(onlyGoogle, new RegExp(APPLE_WALLET_BUTTON));
    assert.match(onlyGoogle, new RegExp(GOOGLE_WALLET_BUTTON));
    for (const wallet of [null, undefined])
      assert.doesNotMatch(
        loyaltyCardMail({ ...base, wallet }).html ?? "",
        /Wallet/,
      );
  });

  it("escapes a link, and the buttons survive the MIME builder's sanitizer check", () => {
    const mail = loyaltyCardMail({
      ...base,
      wallet: { apple: 'https://os.test/a?x=1&y="2"', google: null },
    });
    assert.match(
      mail.html ?? "",
      /href="https:\/\/os\.test\/a\?x=1&amp;y=&quot;2&quot;"/,
    );
    assert.doesNotThrow(() => buildMimeMessage(mail, "ticket@example.test"));
  });
});
