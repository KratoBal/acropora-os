import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ADVANCE_NO_PAYMENT_NOTE,
  buildSzamlazzAgentPaymentXml,
  buildSzamlazzAgentInvoiceXml,
  invoiceHeaderComment,
  parseSzamlazzAgentXmlResponse,
  SzamlazzAgentXmlError,
  type SzamlazzAgentInvoiceInput,
} from "./szamlazz-agent-xml.js";

const baseInput: SzamlazzAgentInvoiceInput = {
  agentKey: "test-agent-key",
  previewOnly: true,
  paymentDueDate: "2026-09-24",
  fulfillmentDate: "2026-09-24",
  paymentMethod: "Átutalás",
  currency: "HUF",
  comment: "Karbantartási szolgáltatás",
  orderNumber: "TIG-2026-0001",
  seller: {},
  buyer: {
    name: 'Kovács "Bt." & Társa',
    zip: "1011",
    city: "Budapest",
    address: "Fő utca 1.",
    taxNumber: "12345678-1-42",
    taxSubject: { type: "COMPANY", partnerMirror: false },
  },
  items: [
    {
      name: "Vízcsere",
      quantity: 1,
      unit: "db",
      netUnitPrice: 10000,
      vatRatePercent: "27",
      netAmount: 10000,
      vatAmount: 2700,
      grossAmount: 12700,
    },
  ],
};

describe("buildSzamlazzAgentInvoiceXml", () => {
  // card 243c26b7: "3" beside "10 ml" reads "3 10 ml"; a unit that starts with a number goes out as "× 10 ml"
  it("a unit that starts with a number is written with a times sign, the others as they are", () => {
    const xml = buildSzamlazzAgentInvoiceXml({
      ...baseInput,
      items: ["10 ml", "10ml", "db"].map((unit) => ({
        ...baseInput.items[0]!,
        unit,
      })),
    });
    assert.deepEqual(
      [...xml.matchAll(/<mennyisegiEgyseg>([^<]*)</g)].map((m) => m[1]),
      ["× 10 ml", "× 10ml", "db"],
    );
  });

  it("follows the fixed element order the docs require", () => {
    const xml = buildSzamlazzAgentInvoiceXml(baseInput);

    const order = ["beallitasok", "fejlec", "elado", "vevo", "tetelek"];
    let cursor = 0;
    for (const name of order) {
      const found = xml.indexOf(`<${name}>`, cursor);
      assert.ok(found >= cursor, `${name} missing or out of order`);
      cursor = found;
    }
  });

  it("an EU buyer: orszag after nev, adoalany after sendEmail, adoszamEU after adoszam, all before telefonszam", () => {
    const xml = buildSzamlazzAgentInvoiceXml({
      ...baseInput,
      buyer: {
        ...baseInput.buyer,
        country: "Szlovákia",
        vatSubject: 6,
        euTaxNumber: "SK2020123456",
        phone: "+36 1 234 5678",
      },
    });
    const at = (tag: string) => xml.indexOf(`<${tag}>`);
    const plain = buildSzamlazzAgentInvoiceXml(baseInput);
    assert.deepEqual(
      [
        xml.includes("<adoalany>6</adoalany>"),
        xml.includes("<orszag>Szlovákia</orszag>"),
        xml.includes("<adoszamEU>SK2020123456</adoszamEU>"),
        at("nev") < at("orszag") && at("orszag") < at("irsz"),
        at("sendEmail") < at("adoalany") && at("adoalany") < at("adoszam"),
        at("adoszam") < at("adoszamEU") && at("adoszamEU") < at("telefonszam"),
        ["adoalany", "adoszamEU", "orszag"].some((t) =>
          plain.includes(`<${t}>`),
        ),
      ],
      [true, true, true, true, true, true, false],
      "XML-ADOSZAM-EU",
    );
  });

  it("escapes XML-significant characters in free text fields", () => {
    const xml = buildSzamlazzAgentInvoiceXml(baseInput);
    assert.match(xml, /Kov.cs &quot;Bt\.&quot; &amp; T.rsa/);
    assert.doesNotMatch(xml, /<nev>Kovács "Bt\."/);
  });

  it("only emits elonezetpdf when previewOnly is set", () => {
    const preview = buildSzamlazzAgentInvoiceXml(baseInput);
    assert.match(preview, /<elonezetpdf>true<\/elonezetpdf>/);

    const real = buildSzamlazzAgentInvoiceXml({
      ...baseInput,
      previewOnly: false,
    });
    assert.doesNotMatch(real, /elonezetpdf/);
  });

  it("emits fizetve only when paid is true, between the document flag and the preview mark (XSD order)", () => {
    const paid = buildSzamlazzAgentInvoiceXml({
      ...baseInput,
      documentType: "ADVANCE_INVOICE",
      paid: true,
    });
    assert.match(
      paid,
      /<elolegszamla>true<\/elolegszamla><fizetve>true<\/fizetve><elonezetpdf>true<\/elonezetpdf>/,
    );
    for (const paidValue of [false, undefined]) {
      assert.doesNotMatch(
        buildSzamlazzAgentInvoiceXml({ ...baseInput, paid: paidValue }),
        /fizetve/,
      );
    }
  });

  it("always requests the structured XML response with the PDF included", () => {
    const xml = buildSzamlazzAgentInvoiceXml(baseInput);
    assert.match(xml, /<valaszVerzio>2<\/valaszVerzio>/);
    assert.match(xml, /<szamlaLetoltes>true<\/szamlaLetoltes>/);
  });

  it("always sends sendEmail=false, so Számlázz.hu never mails the document", () => {
    const variants: SzamlazzAgentInvoiceInput[] = [
      baseInput,
      { ...baseInput, previewOnly: false },
      {
        ...baseInput,
        buyer: { ...baseInput.buyer, email: "vevo@example.com" },
      },
      {
        ...baseInput,
        previewOnly: false,
        buyer: { ...baseInput.buyer, email: "vevo@example.com" },
      },
    ];
    for (const input of variants) {
      const xml = buildSzamlazzAgentInvoiceXml(input);
      const buyer = xml.slice(xml.indexOf("<vevo>"), xml.indexOf("</vevo>"));
      assert.equal(xml.match(/<sendEmail>/g)?.length, 1);
      assert.match(buyer, /<sendEmail>false<\/sendEmail>/);
      // XSD order inside <vevo>: cim, email, sendEmail, ..., adoszam
      assert.ok(buyer.indexOf("<sendEmail>") > buyer.indexOf("</cim>"));
      assert.ok(buyer.indexOf("<sendEmail>") < buyer.indexOf("<adoszam>"));
      if (input.buyer.email)
        assert.ok(buyer.indexOf("<sendEmail>") > buyer.indexOf("</email>"));
    }
  });

  it("puts one <tetel> per item, in item order", () => {
    const xml = buildSzamlazzAgentInvoiceXml({
      ...baseInput,
      items: [
        { ...baseInput.items[0]!, name: "Első" },
        { ...baseInput.items[0]!, name: "Második" },
      ],
    });
    const first = xml.indexOf("Első");
    const second = xml.indexOf("Második");
    assert.ok(first >= 0 && second > first);
  });
});

const SUCCESS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<xmlszamlavalasz xmlns="http://www.szamlazz.hu/xmlszamlavalasz">
<sikeres>true</sikeres>
<szamlanetto>10000</szamlanetto>
<szamlabrutto>12700</szamlabrutto>
<pdf>SGVsbG8=</pdf>
</xmlszamlavalasz>`;

const ERROR_XML = `<?xml version="1.0" encoding="UTF-8"?>
<xmlszamlavalasz xmlns="http://www.szamlazz.hu/xmlszamlavalasz">
<sikeres>false</sikeres>
<hibakod>3</hibakod>
<hibauzenet><![CDATA[Bejelentkezési hiba]]></hibauzenet>
</xmlszamlavalasz>`;

/*
  A JÓVÁÍRÁS (xmlszamlakifiz.xsd). MI PIROSÍT: ha az additiv nem true lenne (a
  false a számla minden korábbi kifizetését törli); ha a beallitasok sorrendje
  eltérne a sémáétól; ha a kulcs vagy a megjegyzés escapelés nélkül menne; ha
  nulla vagy hatnál több kifizetés is kimenne.
*/
describe("buildSzamlazzAgentPaymentXml", () => {
  it("additive, in the schema's order, one payment per element, escaped", () => {
    const xml = buildSzamlazzAgentPaymentXml({
      agentKey: "k<&>",
      invoiceNumber: "ACRW-2026/00481",
      payments: [
        {
          date: "2026-09-17",
          title: "utánvét",
          amount: "105831",
          note: "GLS utánvét, 2026-09-17 & kerekítés",
        },
      ],
    });
    assert.equal(
      xml,
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<xmlszamlakifiz xmlns="http://www.szamlazz.hu/xmlszamlakifiz" ' +
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
        'xsi:schemaLocation="http://www.szamlazz.hu/xmlszamlakifiz https://www.szamlazz.hu/szamla/docs/xsds/agentkifiz/xmlszamlakifiz.xsd">' +
        "<beallitasok><szamlaagentkulcs>k&lt;&amp;&gt;</szamlaagentkulcs>" +
        "<szamlaszam>ACRW-2026/00481</szamlaszam><additiv>true</additiv>" +
        "<valaszVerzio>2</valaszVerzio></beallitasok>" +
        "<kifizetes><datum>2026-09-17</datum><jogcim>utánvét</jogcim>" +
        "<osszeg>105831</osszeg><leiras>GLS utánvét, 2026-09-17 &amp; kerekítés</leiras></kifizetes>" +
        "</xmlszamlakifiz>",
    );
  });

  it("refuses no payment and more than five", () => {
    const payment = { date: "2026-09-17", title: "utánvét", amount: "1" };
    const build = (n: number) =>
      buildSzamlazzAgentPaymentXml({
        agentKey: "k",
        invoiceNumber: "X",
        payments: Array.from({ length: n }, () => payment),
      });
    assert.throws(() => build(0));
    assert.throws(() => build(6));
    assert.doesNotThrow(() => build(5));
  });
});

describe("parseSzamlazzAgentXmlResponse", () => {
  it("parses a successful preview response, decoding the PDF from base64", () => {
    const result = parseSzamlazzAgentXmlResponse(SUCCESS_XML);
    assert.equal(result.successful, true);
    assert.equal(result.netTotal, 10000);
    assert.equal(result.grossTotal, 12700);
    assert.equal(result.pdf?.toString("utf8"), "Hello");
    // A DRAFT hívás nem kap számot -- ez a mai válaszban sincs benne, és a
    // hívó (maintenance-invoice-draft.service.ts) SOHA nem olvashatja ezt a
    // mezőt piszkozathoz.
    assert.equal(result.invoiceNumber, undefined);
  });

  it("parses a rejected request, unfolding the CDATA error text", () => {
    const result = parseSzamlazzAgentXmlResponse(ERROR_XML);
    assert.equal(result.successful, false);
    assert.equal(result.errorCode, "3");
    assert.equal(result.errorMessage, "Bejelentkezési hiba");
  });

  it("fails closed on a document that isn't the expected root element", () => {
    assert.throws(
      () => parseSzamlazzAgentXmlResponse("<html>not this</html>"),
      SzamlazzAgentXmlError,
    );
  });

  it("fails closed when the mandatory sikeres field is missing", () => {
    assert.throws(
      () =>
        parseSzamlazzAgentXmlResponse("<xmlszamlavalasz></xmlszamlavalasz>"),
      SzamlazzAgentXmlError,
    );
  });
});

/*
  AZ ELŐLEGSZÁMLA MEGJEGYZÉSE (Balázs 2026-12-16 17:36 UTC, kártya 34b1577a): „Pénzügyi teljesítést nem igényel”, pontosan, ékezettel, CSAK az előlegszámlán.
  MI PIROSÍT: ha az előlegszámla XML-jében nincs ott a szöveg, vagy betűre más (ékezet, pont a végén); ha a meglévő megjegyzés elvész (felülírás) vagy a szöveg
  nem új sorban folytatja; ha ugyanaz a szöveg kétszer kerül rá; ha a díjbekérő, a számla, a végszámla vagy a szállítólevél megkapja; ha a szöveg nem a `fejlec`
  `megjegyzes` mezőjében áll (hanem a vevőében vagy a tételében).
*/
describe("the advance invoice's note", () => {
  const header = (xml: string) => /<fejlec>([\s\S]*?)<\/fejlec>/.exec(xml)![1]!;
  const noteOf = (xml: string) =>
    /<megjegyzes>([\s\S]*?)<\/megjegyzes>/.exec(header(xml))?.[1];

  it("the exact text, with its accents, goes to the header's megjegyzes of an advance invoice", () => {
    assert.equal(ADVANCE_NO_PAYMENT_NOTE, "Pénzügyi teljesítést nem igényel");
    const xml = buildSzamlazzAgentInvoiceXml({
      ...baseInput,
      documentType: "ADVANCE_INVOICE",
      comment: undefined,
    });
    assert.equal(noteOf(xml), "Pénzügyi teljesítést nem igényel");
    assert.ok(header(xml).includes("<elolegszamla>true</elolegszamla>"));
  });

  it("an existing note is continued on a new line, never overwritten, and the text is not added twice", () => {
    const xml = buildSzamlazzAgentInvoiceXml({
      ...baseInput,
      documentType: "ADVANCE_INVOICE",
    });
    assert.equal(
      noteOf(xml),
      "Karbantartási szolgáltatás\nPénzügyi teljesítést nem igényel",
    );
    assert.equal(
      invoiceHeaderComment(
        "ADVANCE_INVOICE",
        "Előleg a rendeléshez.\nPénzügyi teljesítést nem igényel",
      ),
      "Előleg a rendeléshez.\nPénzügyi teljesítést nem igényel",
    );
    assert.equal(
      invoiceHeaderComment(
        "ADVANCE_INVOICE",
        "  pénzügyi teljesítést nem igényel ",
      ),
      "  pénzügyi teljesítést nem igényel ",
    );
    // a blank note counts as none
    assert.equal(
      invoiceHeaderComment("ADVANCE_INVOICE", "   "),
      "Pénzügyi teljesítést nem igényel",
    );
  });

  it("no other document type gets it, with or without a note of its own", () => {
    for (const documentType of [
      "INVOICE",
      "PROFORMA",
      "FINAL_INVOICE",
      "DELIVERY_NOTE",
      undefined,
    ] as const) {
      const withNote = buildSzamlazzAgentInvoiceXml({
        ...baseInput,
        ...(documentType ? { documentType } : {}),
        ...(documentType === "FINAL_INVOICE" ? { advanceNumber: "ELO-1" } : {}),
      });
      assert.equal(
        noteOf(withNote),
        "Karbantartási szolgáltatás",
        String(documentType),
      );
      assert.ok(
        !withNote.includes("Pénzügyi teljesítést"),
        String(documentType),
      );
      const without = buildSzamlazzAgentInvoiceXml({
        ...baseInput,
        comment: undefined,
        ...(documentType ? { documentType } : {}),
        ...(documentType === "FINAL_INVOICE" ? { advanceNumber: "ELO-1" } : {}),
      });
      assert.equal(noteOf(without), undefined, String(documentType));
    }
  });

  it("the text is not put on the buyer or the items", () => {
    const xml = buildSzamlazzAgentInvoiceXml({
      ...baseInput,
      documentType: "ADVANCE_INVOICE",
    });
    assert.equal(xml.split("Pénzügyi teljesítést nem igényel").length - 1, 1);
  });
});
