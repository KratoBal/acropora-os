import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  StubSzamlazzAgentClient,
  stubHeaderCommentLines,
} from "./szamlazz-agent-stub.client.js";
import {
  buildSzamlazzAgentInvoiceXml,
  type SzamlazzAgentInvoiceInput,
} from "./szamlazz-agent-xml.js";

/*
  THE INVOICE'S COMMENT ON THE TEST PDF (acrobot 75894, barracuda's gate step 10): the advance invoice's "Pénzügyi teljesítést nem
  igényel" has to be measurable on the test server, so the stub writes the XML header's comment on the page, without accents. WHAT
  TURNS RED: the comment missing from the page; the buyer's or an item's comment, or the agent key, reaching the page; a document
  without a comment getting anything but its title.
*/
const input: SzamlazzAgentInvoiceInput = {
  agentKey: "AGENT-KEY-NOT-ON-THE-PAGE",
  paymentDueDate: "2026-12-17",
  fulfillmentDate: "2026-12-17",
  paymentMethod: "Átutalás",
  currency: "HUF",
  documentType: "ADVANCE_INVOICE",
  comment: "Előleg a TIG-2026-0001 munkához",
  seller: {},
  buyer: {
    name: "Kitalált Vevő Kft.",
    zip: "1011",
    city: "Budapest",
    address: "Fő utca 1.",
    taxNumber: "12345678-2-42",
    taxSubject: { type: "COMPANY", partnerMirror: false },
    comment: "VEVO-MEGJEGYZES",
  },
  items: [
    {
      name: "Előleg",
      quantity: 1,
      unit: "db",
      netUnitPrice: 10000,
      vatRatePercent: "27",
      netAmount: 10000,
      vatAmount: 2700,
      grossAmount: 12700,
      comment: "TETEL-MEGJEGYZES",
    },
  ],
};

const pageText = (pdf: Buffer | undefined) =>
  (pdf ?? Buffer.alloc(0)).toString("latin1");

describe("the stub's test PDF carries the header comment", () => {
  it("an advance invoice: its own comment and the no-payment note, without accents, nothing else", async () => {
    const xml = buildSzamlazzAgentInvoiceXml(input);
    const page = pageText(
      (await new StubSzamlazzAgentClient().generateInvoice(xml)).pdf,
    );
    assert.match(
      page,
      /\(TESZT SZAMLA, NEM VALODI: TESZT-\d{4}-[0-9A-F]{8}\) Tj/,
    );
    assert.match(page, /\(Megjegyzes:\) Tj/);
    assert.match(page, /\(Eloleg a TIG-2026-0001 munkahoz\) Tj/);
    assert.match(page, /\(Penzugyi teljesitest nem igenyel\) Tj/);
    for (const hidden of [
      "VEVO-MEGJEGYZES",
      "TETEL-MEGJEGYZES",
      "AGENT-KEY-NOT-ON-THE-PAGE",
    ])
      assert.equal(page.includes(hidden), false, hidden);
  });

  it("the preview carries it too; a document without a comment only its title", async () => {
    const preview = buildSzamlazzAgentInvoiceXml({
      ...input,
      previewOnly: true,
    });
    assert.match(
      pageText(
        (await new StubSzamlazzAgentClient().generateInvoice(preview)).pdf,
      ),
      /\(Penzugyi teljesitest nem igenyel\) Tj/,
    );
    const plain = buildSzamlazzAgentInvoiceXml({
      ...input,
      documentType: "INVOICE",
      comment: undefined,
    });
    const page = pageText(
      (await new StubSzamlazzAgentClient().generateInvoice(plain)).pdf,
    );
    assert.equal((page.match(/\) Tj/g) ?? []).length, 1);
  });

  it("wraps a long line, keeps the escaped characters, drops what the page cannot print", () => {
    const xml = `<fejlec><megjegyzes>${"szó ".repeat(40)}&amp; (zárójel) ő</megjegyzes></fejlec><vevo><megjegyzes>x</megjegyzes></vevo>`;
    const lines = stubHeaderCommentLines(xml);
    assert.equal(lines[0], "Megjegyzes:");
    assert.ok(lines.slice(1).every((line) => line.length <= 90));
    assert.ok(lines.join(" ").endsWith("& zarojel o"));
    assert.deepEqual(
      stubHeaderCommentLines("<vevo><megjegyzes>x</megjegyzes></vevo>"),
      [],
    );
  });
});
