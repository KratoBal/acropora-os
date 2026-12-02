import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LOYALTY_CARD_TEXT_DEFAULTS,
  type LoyaltyCardTexts,
} from "@acropora/types";

import { passJson } from "../loyalty-wallet/apple-pass.js";
import { googlePayload } from "../loyalty-wallet/google-pass.js";
import { loyaltyCardMail } from "./loyalty-card-mail.js";

/*
  A KÁRTYA SZÖVEGEI A MAI SZÖVEG, BETŰRE (e295215d; acrobot 65168: "üres beállítás = a mai szöveg, betűre"). A GOLDEN a szövegekből
  építés ELŐTTI kód kimenete (a main 7a60775a, ugyanazzal a bemenettel futtatva), tehát nem a mostani kódból származik. MI PIROSÍT:
  ha az alapértékek egyike eltér a régi beégetett szövegtől (egy betű, egy szóköz is); ha a levél, az Apple pass vagy a Google
  payload egy szövege nem a kulcsáról jön; ha a felülírás nem hat arra az egy helyre, ahová szól; ha a felülírt szöveg nincs
  escape-elve a levél HTML-jében.
*/
const GOLDEN = {
  subject: "Az Acropora digitális törzskártyád",
  html: '<h2>Az Acropora digitális törzskártyád</h2><p>Szia!</p><p>Ez a törzskártyád. Fizetéskor mutasd meg a pultnál ezt a QR-kódot, vagy mondd be a vevőszámodat, és a vásárlás után járó pontok a kártyádra kerülnek.</p><p data-align="center"><img src="cid:torzskartya-qr@acropora" alt="Törzskártya QR-kód: VEVO-0001" width="240"></p><p data-align="center">Vevőszámod: <strong>VEVO-0001</strong></p><p data-align="center" data-cta=""><a href="https://os.example.test/a">Hozzáadás az Apple Wallethez</a></p><p data-align="center" data-cta=""><a href="https://os.example.test/g">Mentés a Google Walletbe</a></p><p>A pontjaid közösek a webshoppal: ha a webshopban ezzel az e-mail-címmel regisztrálsz, ott is látod és beválthatod őket.</p><p>Acropora</p>',
  text: "Az Acropora digitális törzskártyád\n\nSzia!\n\nEz a törzskártyád. Fizetéskor mutasd meg a pultnál ezt a QR-kódot, vagy mondd be a vevőszámodat, és a vásárlás után járó pontok a kártyádra kerülnek.\n\nVevőszámod: VEVO-0001\n\nHozzáadás az Apple Wallethez: https://os.example.test/a\n\nMentés a Google Walletbe: https://os.example.test/g\n\nA pontjaid közösek a webshoppal: ha a webshopban ezzel az e-mail-címmel regisztrálsz, ott is látod és beválthatod őket.\n\nAcropora",
  apple: {
    formatVersion: 1,
    passTypeIdentifier: "pass.hu.example.torzskartya",
    teamIdentifier: "ABCDE12345",
    serialNumber: "VEVO-0001",
    organizationName: "Acropora",
    description: "Acropora törzskártya",
    logoText: "Acropora",
    backgroundColor: "rgb(255, 255, 255)",
    foregroundColor: "rgb(4, 6, 6)",
    labelColor: "rgb(40, 66, 156)",
    storeCard: {
      primaryFields: [
        {
          key: "customerNumber",
          label: "Vevőszám",
          value: "VEVO-0001",
        },
      ],
      secondaryFields: [
        {
          key: "name",
          label: "Név",
          value: "Teszt Vevő",
        },
      ],
      backFields: [
        {
          key: "about",
          label: "Az Acropora digitális törzskártyád",
          value:
            "A pénztárnál mutasd meg a vonalkódot, a vevőszámodat pedig a webshopban is megadhatod. A pontjaidat a bolt és a webshop közösen gyűjti.",
        },
      ],
    },
    barcodes: [
      {
        format: "PKBarcodeFormatQR",
        message: "VEVO-0001",
        messageEncoding: "iso-8859-1",
        altText: "VEVO-0001",
      },
    ],
  },
  google: {
    loyaltyClasses: [
      {
        id: "3388000000012345678.acropora_torzskartya",
        issuerName: "Acropora",
        programName: "Acropora törzskártya",
        programLogo: {
          sourceUri: {
            uri: "https://os.example.test/logo.png",
          },
        },
        reviewStatus: "UNDER_REVIEW",
        hexBackgroundColor: "#ffffff",
      },
    ],
    loyaltyObjects: [
      {
        id: "3388000000012345678.VEVO-0001",
        classId: "3388000000012345678.acropora_torzskartya",
        state: "ACTIVE",
        accountId: "VEVO-0001",
        accountName: "Teszt Vevő",
        barcode: {
          type: "QR_CODE",
          value: "VEVO-0001",
          alternateText: "VEVO-0001",
        },
      },
    ],
  },
} as const;

const customer = { customerNumber: "VEVO-0001", displayName: "Teszt Vevő" };
const mailInput = {
  email: "a@example.test",
  customerNumber: "VEVO-0001",
  qrPng: new Uint8Array([1]),
  wallet: {
    apple: "https://os.example.test/a",
    google: "https://os.example.test/g",
  },
};
const apple = (texts?: LoyaltyCardTexts) =>
  JSON.parse(
    passJson(
      {
        passTypeId: "pass.hu.example.torzskartya",
        teamId: "ABCDE12345",
      } as never,
      customer,
      texts,
    ),
  );
const google = (texts?: LoyaltyCardTexts) =>
  googlePayload(
    {
      issuerId: "3388000000012345678",
      classSuffix: "acropora_torzskartya",
    } as never,
    customer,
    "https://os.example.test/logo.png",
    texts,
  );
const withText = (
  key: keyof LoyaltyCardTexts,
  value: string,
): LoyaltyCardTexts => ({
  ...LOYALTY_CARD_TEXT_DEFAULTS,
  [key]: value,
});

describe("a kártya szövegei: a mai szöveg, betűre", () => {
  it("a levél tárgya, HTML-je és szövege megegyezik a régi kóddal, a szövegek megadása nélkül és az alapértékekkel is", () => {
    for (const texts of [undefined, LOYALTY_CARD_TEXT_DEFAULTS]) {
      const mail = loyaltyCardMail({
        ...mailInput,
        ...(texts ? { texts } : {}),
      });
      assert.equal(mail.subject, GOLDEN.subject);
      assert.equal(mail.html!, GOLDEN.html);
      assert.equal(mail.text, GOLDEN.text);
    }
  });

  it("az Apple pass és a Google payload megegyezik a régi kóddal", () => {
    assert.deepEqual(apple(), GOLDEN.apple);
    assert.deepEqual(apple(LOYALTY_CARD_TEXT_DEFAULTS), GOLDEN.apple);
    assert.deepEqual(google(), GOLDEN.google);
    assert.deepEqual(google(LOYALTY_CARD_TEXT_DEFAULTS), GOLDEN.google);
  });
});

describe("a kártya szövegeinek felülírása pontosan a saját helyére hat", () => {
  it("a levél minden szövege a kulcsáról jön, és más nem változik", () => {
    const keys = [
      ["loyaltyCard.mail.heading", "CIM-X"],
      ["loyaltyCard.mail.greeting", "UDV-X"],
      ["loyaltyCard.mail.intro", "BEVEZETO-X"],
      ["loyaltyCard.mail.numberLabel", "SZAM-X:"],
      ["loyaltyCard.mail.appleButton", "APPLE-X"],
      ["loyaltyCard.mail.googleButton", "GOOGLE-X"],
      ["loyaltyCard.mail.webshopNote", "WEBSHOP-X"],
      ["loyaltyCard.mail.signature", "ALAIRAS-X"],
    ] as const;
    for (const [key, value] of keys) {
      const mail = loyaltyCardMail({
        ...mailInput,
        texts: withText(key, value),
      });
      assert.ok(mail.html!.includes(value), key);
      assert.ok(mail.text.includes(value), key);
      // exactly one place changed: putting the default back gives the golden again
      assert.equal(
        mail.html!.replace(value, LOYALTY_CARD_TEXT_DEFAULTS[key]),
        GOLDEN.html,
        key,
      );
    }
  });

  it("a tárgy a saját kulcsáról jön (a címsor nem követi)", () => {
    const mail = loyaltyCardMail({
      ...mailInput,
      texts: withText("loyaltyCard.mail.subject", "TARGY-X"),
    });
    assert.equal(mail.subject, "TARGY-X");
    assert.equal(mail.html!, GOLDEN.html);
  });

  it("a kép szövegében a {number} hely a vevőszám", () => {
    const mail = loyaltyCardMail({
      ...mailInput,
      texts: withText("loyaltyCard.mail.qrAlt", "Kód ({number})"),
    });
    assert.ok(mail.html!.includes('alt="Kód (VEVO-0001)"'));
  });

  it("a felülírt szöveg escape-elve kerül a HTML-be (egy beírt címke nem címke)", () => {
    const mail = loyaltyCardMail({
      ...mailInput,
      texts: withText("loyaltyCard.mail.intro", '<b>"fű" & fa</b>'),
    });
    assert.ok(!mail.html!.includes("<b>"));
    assert.ok(
      mail.html!.includes("&lt;b&gt;&quot;fű&quot; &amp; fa&lt;/b&gt;"),
    );
  });

  it("az Apple pass szövegei a kulcsukról jönnek", () => {
    const pass = apple({
      ...LOYALTY_CARD_TEXT_DEFAULTS,
      "loyaltyCard.pass.organization": "ORG-X",
      "loyaltyCard.pass.name": "NEV-X",
      "loyaltyCard.pass.logoText": "LOGO-X",
      "loyaltyCard.pass.numberLabel": "SZAM-X",
      "loyaltyCard.pass.nameLabel": "NEVCIMKE-X",
      "loyaltyCard.pass.backTitle": "HATCIM-X",
      "loyaltyCard.pass.backText": "HATSZOVEG-X",
    });
    assert.equal(pass.organizationName, "ORG-X");
    assert.equal(pass.description, "NEV-X");
    assert.equal(pass.logoText, "LOGO-X");
    assert.equal(pass.storeCard.primaryFields[0].label, "SZAM-X");
    assert.equal(pass.storeCard.secondaryFields[0].label, "NEVCIMKE-X");
    assert.equal(pass.storeCard.backFields[0].label, "HATCIM-X");
    assert.equal(pass.storeCard.backFields[0].value, "HATSZOVEG-X");
    // the data stays: the number, the name, the barcode
    assert.equal(pass.storeCard.primaryFields[0].value, "VEVO-0001");
    assert.equal(pass.barcodes[0].message, "VEVO-0001");
  });

  it("a Google payload szervezete és neve a kulcsáról jön", () => {
    const payload = google({
      ...LOYALTY_CARD_TEXT_DEFAULTS,
      "loyaltyCard.pass.organization": "ORG-X",
      "loyaltyCard.pass.name": "NEV-X",
    });
    assert.equal(payload.loyaltyClasses[0]!.issuerName, "ORG-X");
    assert.equal(payload.loyaltyClasses[0]!.programName, "NEV-X");
  });
});
