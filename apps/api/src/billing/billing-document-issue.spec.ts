import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import { buildSzamlazzAgentInvoiceXml } from "../integrations/szamlazz/szamlazz-agent-xml.js";
import {
  buildIssueInput,
  finalInvoiceIssueProblem,
  invoicePaidByTransfer,
  proformaPaidOf,
  vatRateText,
  webshopOrderOf,
  webshopOverbillingProblem,
  webshopTransferInvoiceProblem,
  type WebshopOrderInvoiceFact,
  finalPaidByBalance,
  webshopFinalInvoiceProblem,
} from "./billing-document-issue.js";
import { toSzamlazzAgentInput } from "./billing-document-szamlazz.adapter.js";
import {
  finalDraftLinesOf,
  finalLineOfQuoteItem,
  finalLinesSource,
} from "./billing-final-lines.js";
import { draftLinesOf, proformaRateSources } from "./billing-draft-lines.js";
import {
  allocateMilestone,
  milestoneProformaLines,
} from "../quotes/quote-billing.js";
import { invoiceDraftOf } from "../orders/webshop-orders/webshop-order-invoice.rules.js";
import type { MedusaOrderDetailRow } from "../integrations/medusa/medusa-admin.client.js";
import type { BillingDocumentRow } from "./billing-documents.repository.js";

/** The advance invoice's own issued line (2026-12-16): the final invoice deducts it rate by rate (`advanceDeductionLines`). */
const advanceLines = (net: string, rate = "27") => [
  {
    kind: "ITEM",
    quantity: new Prisma.Decimal("1"),
    unitNet: new Prisma.Decimal(net),
    netAmount: new Prisma.Decimal(net),
    vatRatePercent: new Prisma.Decimal(rate),
  },
];

const d = (value: string) => new Prisma.Decimal(value);

type Line = BillingDocumentRow["lines"][number];

function line(overrides: Partial<Record<keyof Line, unknown>>): Line {
  return {
    id: "line-1",
    invoiceId: "doc-1",
    position: 0,
    kind: "ITEM",
    parentLineId: null,
    productId: null,
    description: "Tropic Marin Pro-Reef 25 kg",
    quantity: d("1.500000"),
    unit: "db",
    unitNet: d("1566.9300"),
    vatRatePercent: d("27.00"),
    discountPercent: null,
    // the draft's own 4-decimal value: 1.5 × 1566.93 = 2350.395
    netAmount: d("2350.3950"),
    vatAmount: d("634.6067"),
    grossAmount: d("2985.0017"),
    comment: "A második zsák sérült",
    ...overrides,
  } as unknown as Line;
}

function row(
  overrides: Partial<Record<keyof BillingDocumentRow, unknown>> = {},
) {
  return {
    id: "doc-1",
    status: "DRAFT",
    documentType: "INVOICE",
    invoiceFormat: "ELECTRONIC",
    fulfillmentDate: new Date("2026-09-30T00:00:00Z"),
    dueDate: new Date("2026-10-08T00:00:00Z"),
    paymentMethod: "Átutalás",
    currency: "HUF",
    language: "hu",
    reference: "PROJ-0268",
    note: "Projekt szerint",
    customer: {
      id: "cust-1",
      customerNumber: "C-1",
      displayName: "Állatkert",
      companyName: "Kitalált Állatkert Kft.",
      taxNumber: "12345678-2-42",
      euTaxNumber: null,
      email: "szamla@example.com",
      addresses: [
        {
          type: "SHIPPING",
          isDefault: true,
          country: "HU",
          postalCode: "9999",
          city: "Szállításváros",
          line1: "Raktár út 1.",
          line2: null,
        },
        {
          type: "BILLING",
          isDefault: false,
          country: "HU",
          postalCode: "1146",
          city: "Budapest",
          line1: "Állatkerti körút 6-12.",
          line2: null,
        },
      ],
    },
    lines: [line({})],
    mailDeliveries: [],
    ...overrides,
  } as unknown as BillingDocumentRow;
}

describe("buildIssueInput", () => {
  // acrobot 25171: the test that catches sending the stored 4 decimals
  it("sends the amounts computed by the measured rule, not the draft's stored 4 decimals", () => {
    const input = buildIssueInput(row());
    assert.ok(input.ok);
    assert.deepEqual(input.lines, [
      {
        lineId: "line-1",
        netAmount: "2350.40",
        vatAmount: "634.61",
        grossAmount: "2985.01",
      },
    ]);
    const [sent] = input.document.lines;
    assert.deepEqual(
      [sent!.netAmount, sent!.vatAmount, sent!.grossAmount],
      [2350.4, 634.61, 2985.01],
    );
    // and the totals as Számlázz.hu prints them (per line, from the gross)
    assert.deepEqual(input.totals, {
      netAmount: "2350",
      vatAmount: "635",
      grossAmount: "2985",
    });
  });

  it("sends a discount line as one negative unit right under its item, with the item's VAT rate", () => {
    const input = buildIssueInput(
      row({
        lines: [
          line({ discountPercent: d("10.00") }),
          line({
            id: "line-2",
            position: 1,
            kind: "DISCOUNT",
            parentLineId: "line-1",
            description: "Kedvezmény (10%)",
            quantity: d("1.000000"),
            unitNet: d("-235.0395"),
            netAmount: d("-235.0395"),
            vatAmount: d("-63.4607"),
            grossAmount: d("-298.5002"),
            comment: null,
          }),
        ],
      }),
    );
    assert.ok(input.ok);
    const [, discount] = input.document.lines;
    assert.deepEqual(
      [
        discount!.kind,
        discount!.parentPosition,
        discount!.quantity,
        discount!.unitNet,
        discount!.netAmount,
        discount!.vatRate,
      ],
      ["DISCOUNT", 0, 1, -235.04, -235.04, "27"],
    );
  });

  it("snapshots the buyer from the billing address, not the default shipping one", () => {
    const input = buildIssueInput(row());
    assert.ok(input.ok);
    assert.deepEqual(input.buyer, {
      name: "Kitalált Állatkert Kft.",
      country: "HU",
      zip: "1146",
      city: "Budapest",
      address: "Állatkerti körút 6-12.",
      taxNumber: "12345678-2-42",
      euTaxNumber: null,
      email: "szamla@example.com",
    });
    assert.equal(input.document.buyer.zip, "1146");
  });

  // Balázs, 2026-10-26: one record, two addresses. MI PIROSÍT: ha a számla a rendelési
  // címre menne, amikor van számlázási; ha a szóközös számlázási cím elnyomná a rendelésit.
  it("the invoice goes to the billing e-mail, the ordering one only when there is no usable billing one", () => {
    const withCustomer = (extra: Record<string, unknown>) => {
      const base = row();
      const built = buildIssueInput({
        ...base,
        customer: { ...base.customer!, ...extra },
      } as never);
      assert.ok(built.ok);
      return built.buyer.email;
    };
    assert.equal(
      withCustomer({
        email: "beszerzes@example.com",
        billingEmail: "penzugy@example.com",
      }),
      "penzugy@example.com",
    );
    assert.equal(
      withCustomer({ email: "beszerzes@example.com", billingEmail: null }),
      "beszerzes@example.com",
    );
    assert.equal(
      withCustomer({ email: "beszerzes@example.com", billingEmail: "   " }),
      "beszerzes@example.com",
    );
    assert.equal(
      withCustomer({ email: null, billingEmail: " penzugy@example.com " }),
      "penzugy@example.com",
    );
  });

  it("an EU buyer goes with its community tax number, adoalany 6 and its country's name; a Hungarian one as before", () => {
    const base = row();
    const eu = buildIssueInput({
      ...base,
      customer: {
        ...base.customer!,
        taxNumber: null,
        euTaxNumber: "SK2020123456",
        addresses: base.customer!.addresses.map((a) => ({
          ...a,
          country: "SK",
        })),
      },
    } as BillingDocumentRow);
    const hu = buildIssueInput(base);
    assert.ok(eu.ok && hu.ok);
    assert.deepEqual(
      [
        eu.buyer.taxNumber,
        eu.buyer.euTaxNumber,
        eu.document.buyer.euTaxNumber,
        eu.document.buyer.vatSubject,
        eu.document.buyer.country,
        hu.document.buyer.vatSubject,
        hu.document.buyer.country,
      ],
      [null, "SK2020123456", "SK2020123456", 6, "Szlovákia", null, null],
      "ISSUE-EU-TAX",
    );
  });

  it("a buyer with both numbers is not an EU buyer: no adoszamEU, no adoalany, no orszag", () => {
    const base = row();
    const both = buildIssueInput({
      ...base,
      customer: { ...base.customer!, euTaxNumber: "SK2020123456" },
    } as BillingDocumentRow);
    assert.ok(both.ok);
    assert.deepEqual(
      [
        both.buyer.taxNumber,
        both.buyer.euTaxNumber,
        both.document.buyer.euTaxNumber,
        both.document.buyer.vatSubject,
        both.document.buyer.country,
      ],
      ["12345678-2-42", null, null, null, null],
      "ISSUE-BOTH-NUMBERS",
    );
  });

  it("keeps every line comment and the document's own fields", () => {
    const input = buildIssueInput(row());
    assert.ok(input.ok);
    assert.equal(input.document.lines[0]!.comment, "A második zsák sérült");
    assert.deepEqual(
      [
        input.document.id,
        input.document.fulfillmentDate,
        input.document.reference,
        input.document.note,
      ],
      ["doc-1", "2026-09-30", "PROJ-0268", "Projekt szerint"],
    );
  });

  it("names a line that becomes 0 Ft", () => {
    const input = buildIssueInput(
      row({
        lines: [
          line({
            quantity: d("1"),
            unitNet: d("0.2000"),
            netAmount: d("0.2000"),
          }),
        ],
      }),
    );
    assert.ok(input.ok);
    assert.deepEqual(input.zeroForintLineIds, ["line-1"]);
  });

  it("refuses what Számlázz.hu cannot take, before any call", () => {
    const code = (value: BillingDocumentRow) => {
      const input = buildIssueInput(value);
      return input.ok ? "OK" : input.code;
    };
    assert.equal(code(row({ customer: null })), "BILLING_ISSUE_NO_CUSTOMER");
    assert.equal(
      code(
        row({
          customer: { ...row().customer!, addresses: [] },
        }),
      ),
      "BILLING_ISSUE_NO_ADDRESS",
    );
    // hiányos cím: a megnevezett rész hiányzik (os-ugyfel-akvarium-hianyos)
    for (const missing of ["postalCode", "city", "line1"] as const) {
      const base = row().customer!;
      assert.equal(
        code(
          row({
            customer: {
              ...base,
              addresses: base.addresses.map((a) => ({ ...a, [missing]: " " })),
            },
          }),
        ),
        "BILLING_ISSUE_ADDRESS_INCOMPLETE",
        missing,
      );
    }
    assert.equal(code(row({ lines: [] })), "BILLING_ISSUE_NO_LINES");
    // L5 (c37ea343): an item line with no unit is refused, it no longer goes as "db"; the message names the line
    for (const unit of [null, "", "  "]) {
      const refused = buildIssueInput(row({ lines: [line({ unit })] }));
      assert.equal(
        refused.ok ? "OK" : refused.code,
        "BILLING_ISSUE_LINE_NO_UNIT",
        JSON.stringify(unit),
      );
      assert.match(
        refused.ok ? "" : refused.message,
        /Tropic Marin Pro-Reef 25 kg/,
      );
    }
    // a discount line is no item: its unit may stay empty
    assert.equal(
      code(
        row({
          lines: [
            line({}),
            line({
              id: "line-2",
              position: 1,
              kind: "DISCOUNT",
              parentLineId: "line-1",
              unit: null,
              unitNet: d("-100"),
              quantity: d("1"),
              discountPercent: d("5"),
            }),
          ],
        }),
      ),
      "OK",
    );
    assert.equal(
      code(row({ fulfillmentDate: null })),
      "BILLING_ISSUE_NO_FULFILLMENT_DATE",
    );
  });
});

/*
  A DÍJBEKÉRŐ SZÁMA AZ ELŐLEGEN (számlázási brief, 2. pont). MI PIROSÍT: a
  díjbekérőből készült előleg kiállítása nem viszi a díjbekérő számát; egy
  díjbekérő nélküli számla kap ilyet.
*/
describe("the proforma's number on the advance", () => {
  it("goes as dijbekeroSzamlaszam when the draft came from a proforma, and only then", () => {
    const xml = (value: BillingDocumentRow) => {
      const input = buildIssueInput(value);
      assert.ok(input.ok);
      return buildSzamlazzAgentInvoiceXml(
        toSzamlazzAgentInput(input.document, {
          agentKey: "k",
          previewOnly: false,
        }),
      );
    };
    const advance = xml(
      row({
        documentType: "ADVANCE_INVOICE",
        proformaInvoice: { id: "p-1", invoiceNumber: "D-2026-7" },
      }),
    );
    assert.match(
      advance,
      /<dijbekeroSzamlaszam>D-2026-7<\/dijbekeroSzamlaszam><elolegszamla>true<\/elolegszamla>/,
    );
    assert.doesNotMatch(xml(row()), /dijbekeroSzamlaszam/);
  });
});

/*
  A LEVONT ELŐLEG SZÁMA A VÉGSZÁMLÁN (számlázási brief, 3. pont). MI PIROSÍT:
  a végszámla kiállítása nem viszi az előleg számát; egy nem végszámla sor a
  hivatkozott számla számát előlegként küldi (a sztornó sor is hivatkozik).
*/
describe("the advance's number on the final invoice", () => {
  it("goes as elolegSzamlaszam on a final invoice, and only there", () => {
    const xml = (value: BillingDocumentRow) => {
      const input = buildIssueInput(value);
      assert.ok(input.ok);
      return buildSzamlazzAgentInvoiceXml(
        toSzamlazzAgentInput(input.document, {
          agentKey: "k",
          previewOnly: false,
        }),
      );
    };
    const referencedInvoice = {
      id: "a-1",
      documentType: "ADVANCE_INVOICE",
      invoiceNumber: "E-ELO-1",
      grossAmount: d("1270"),
      lines: advanceLines("1000"),
      currency: "HUF",
    };
    assert.match(
      xml(row({ documentType: "FINAL_INVOICE", referencedInvoice })),
      /<vegszamla>true<\/vegszamla><elolegSzamlaszam>E-ELO-1<\/elolegSzamlaszam>/,
    );
    assert.doesNotMatch(
      xml(row({ referencedInvoice })),
      /elolegSzamlaszam|vegszamla/,
    );
  });
});

/*
  AZ ELŐLEG LEVONÁSA A VÉGSZÁMLÁN (éles hiba, Balázs 2026-12-16 08:52 UTC: az E-CRPR-2026-37 a teljes 1 906 824-et kérte, a Számlázz.hu
  a vegszamla + elolegSzamlaszam mellett nem vonta le a 60%-os E-CRPR-2026-24 előleget, 1 121 819 bruttó). MI PIROSÍT: a végszámla
  XML-je levonó sor nélkül megy; a levonás nem az előleg saját kulcsonkénti összege (kerekítve, ahogy kiment); a fizetendő (a
  Számlázz.hu végösszege) nem az összes mínusz az előleg; a tételek összege (a végszámla saját ellenőrzéseié) megváltozik; egy
  előleg, aminek a sorai nem adják ki a kiállított végösszegét, mégis kimegy; egy számla levonást kap.
*/
describe("the advance deducted on the final invoice", () => {
  const issueXml = (
    input: Extract<ReturnType<typeof buildIssueInput>, { ok: true }>,
  ) =>
    buildSzamlazzAgentInvoiceXml(
      toSzamlazzAgentInput(input.document, {
        agentKey: "k",
        previewOnly: false,
      }),
    );
  const tetelek = (xml: string) =>
    [...xml.matchAll(/<tetel>([\s\S]*?)<\/tetel>/g)].map((m) => {
      const tag = (name: string) =>
        m[1]!.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? null;
      return {
        megnevezes: tag("megnevezes"),
        afakulcs: tag("afakulcs"),
        nettoErtek: tag("nettoErtek"),
        afaErtek: tag("afaErtek"),
        bruttoErtek: tag("bruttoErtek"),
      };
    });
  // the 60% advance of the case: one line "Előleg (60%)" at 27%, 1 121 819 gross as Számlázz.hu issued it
  const advance60 = {
    id: "adv-1",
    documentType: "ADVANCE_INVOICE",
    invoiceNumber: "E-CRPR-2026-24",
    grossAmount: d("1121819"),
    currency: "HUF",
    lines: advanceLines("883322.05"),
    correctionInvoices: [],
  };
  const final = (over: Record<string, unknown> = {}) =>
    row({
      documentType: "FINAL_INVOICE",
      referencedInvoice: advance60,
      // the quote's full items, as the final draft carries them
      lines: [
        line({
          id: "l-1",
          description: "Akvárium rendszer",
          quantity: d("1"),
          unit: "db",
          unitNet: d("1200000"),
          vatRatePercent: d("27"),
          netAmount: d("1200000"),
          vatAmount: d("324000"),
          grossAmount: d("1524000"),
        }),
        line({
          id: "l-2",
          position: 2,
          description: "Telepítés",
          quantity: d("3"),
          unit: "óra",
          unitNet: d("100479"),
          vatRatePercent: d("27"),
          netAmount: d("301437"),
          vatAmount: d("81387.99"),
          grossAmount: d("382824.99"),
        }),
      ],
      ...over,
    });

  it("the 60% advance case: one negative line per rate with the advance's own amounts; what is left to pay is the total minus the advance", () => {
    const input = buildIssueInput(final());
    assert.ok(input.ok);
    assert.deepEqual(input.advanceDeduction, [
      {
        vatRatePercent: "27",
        netAmount: "-883322",
        vatAmount: "-238497",
        grossAmount: "-1121819",
      },
    ]);
    // the items' own total stays the full price (the final invoice's checks read it)
    assert.equal(input.totals.grossAmount, "1906825");
    // what Számlázz.hu will say the invoice's total is: the total minus the advance
    assert.equal(input.sentTotals.grossAmount, "785006");
    const xml = issueXml(input);
    assert.match(
      xml,
      /<vegszamla>true<\/vegszamla><elolegSzamlaszam>E-CRPR-2026-24<\/elolegSzamlaszam>/,
    );
    const items = tetelek(xml);
    assert.equal(items.length, 3);
    assert.deepEqual(items[2], {
      megnevezes: "Előleg levonása (E-CRPR-2026-24, 27% ÁFA)",
      afakulcs: "27",
      nettoErtek: "-883322",
      afaErtek: "-238497",
      bruttoErtek: "-1121819",
    });
    // the sent lines add up to the payable
    const sum = items.reduce(
      (acc, i) => acc.plus(i.bruttoErtek ?? "0"),
      d("0"),
    );
    assert.equal(sum.toFixed(0), d("1906824.99").minus("1121819").toFixed(0));
  });

  it("a mixed-rate advance is deducted on each of its rates, the higher rate first", () => {
    const input = buildIssueInput(
      final({
        referencedInvoice: {
          ...advance60,
          grossAmount: d("1375"),
          lines: [...advanceLines("1000"), ...advanceLines("100", "5")],
        },
      }),
    );
    assert.ok(input.ok);
    assert.deepEqual(
      input.advanceDeduction.map((l) => [l.vatRatePercent, l.grossAmount]),
      [
        ["27", "-1270"],
        ["5", "-105"],
      ],
    );
    assert.deepEqual(
      tetelek(issueXml(input))
        .slice(-2)
        .map((i) => i.megnevezes),
      [
        "Előleg levonása (E-CRPR-2026-24, 27% ÁFA)",
        "Előleg levonása (E-CRPR-2026-24, 5% ÁFA)",
      ],
    );
  });

  it("an advance whose lines do not add up to its issued total stops the final invoice; an invoice gets no deduction", () => {
    const off = buildIssueInput(
      final({ referencedInvoice: { ...advance60, grossAmount: d("1121820") } }),
    );
    assert.equal(off.ok, false);
    assert.equal(!off.ok && off.code, "BILLING_ISSUE_ADVANCE_DEDUCTION");
    const noLines = buildIssueInput(
      final({ referencedInvoice: { ...advance60, lines: [] } }),
    );
    assert.equal(
      !noLines.ok && noLines.code,
      "BILLING_ISSUE_ADVANCE_DEDUCTION",
    );
    const invoice = buildIssueInput(final({ documentType: "INVOICE" }));
    assert.ok(invoice.ok);
    assert.deepEqual(invoice.advanceDeduction, []);
    assert.deepEqual(invoice.sentTotals, invoice.totals);
    assert.doesNotMatch(issueXml(invoice), /Előleg levonása/);
  });
});

/*
  A VÉGSZÁMLA KIÁLLÍTHATÓSÁGA (barracuda, #1672). MI PIROSÍT: egy sztornózott
  előleg levonása átmegy; egy az előlegnél kisebb végszámla (negatív
  fizetendő) átmegy; a teljes összegű előleg utáni nulla végszámla elakad; egy
  más típusú bizonylatot is megállít.
*/
describe("can the final invoice still be issued", () => {
  const advance = (over: Record<string, unknown> = {}) => ({
    id: "adv-1",
    documentType: "ADVANCE_INVOICE",
    invoiceNumber: "E-ELO-1",
    grossAmount: d("1270"),
    lines: advanceLines("1000"),
    currency: "HUF",
    correctionInvoices: [],
    ...over,
  });
  const problem = (
    gross: string,
    over: Record<string, unknown> = {},
    site = false,
    documentType = "FINAL_INVOICE",
  ) =>
    finalInvoiceIssueProblem(
      {
        documentType,
        currency: "HUF",
        referencedInvoice: advance(over),
      } as never,
      gross,
      site,
    );

  it("a stornoed advance, here or on Számlázz.hu, stops it; a sound one does not", () => {
    assert.equal(problem("5000"), null);
    assert.match(
      problem("5000", { correctionInvoices: [{ id: "st-1" }] })!,
      /E-ELO-1.*sztornózták/,
    );
    assert.match(problem("5000", {}, true)!, /E-ELO-1.*sztornózták/);
  });

  it("less than the advance is refused; as much as the advance (a full advance) is not", () => {
    assert.match(problem("1269.99")!, /kisebb, mint a levonandó előlegé/);
    assert.equal(problem("1270"), null);
    // in another currency the two are not comparable here
    assert.equal(problem("1", { currency: "EUR" }), null);
  });

  it("no advance number is a problem; another document type never is", () => {
    assert.match(problem("5000", { invoiceNumber: null })!, /nincs kiállított/);
    assert.equal(
      problem("1", { correctionInvoices: [{ id: "x" }] }, true, "INVOICE"),
      null,
    );
  });
});

describe("vatRateText", () => {
  it("writes the rate as Számlázz.hu's afakulcs", () => {
    assert.equal(vatRateText("27.00"), "27");
    assert.equal(vatRateText("5.50"), "5.5");
    assert.equal(vatRateText("0.00"), "0");
    assert.equal(vatRateText("18"), "18");
  });
});

/*
  A FORRÁS-SORTÓL A SZÁMLÁZZ.HU TÉTELIG (barracuda számla-sor söprése, L8; kártya c37ea343): eddig egyetlen spec sem vitt valódi
  forrás-sort az XML tételig, és a közös csőben a mennyiség, az egység és az egységár sehol nem volt állítva. MI PIROSÍT: a tétel
  mennyisége, egysége, nettó egységára vagy ÁFA-kulcsa az XML-ben nem a forrás-soré (például egy sorösszeg "1 db" alakban, egy
  elveszett tizedes, egy "db"-re cserélt egység); az árajánlat tétele a végszámlán nem a saját alakjában megy.
*/
describe("a forrás-sortól az XML tételig (L8)", () => {
  /** Az XML tételei: a négy tag, ahogy a Számlázz.hu-ra megy. */
  const tetelek = (xml: string) =>
    [...xml.matchAll(/<tetel>([\s\S]*?)<\/tetel>/g)].map((m) => {
      const tag = (name: string) =>
        m[1]!.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? null;
      return {
        mennyiseg: tag("mennyiseg"),
        mennyisegiEgyseg: tag("mennyisegiEgyseg"),
        nettoEgysegar: tag("nettoEgysegar"),
        afakulcs: tag("afakulcs"),
      };
    });
  const xmlOf = (value: BillingDocumentRow) => {
    const input = buildIssueInput(value);
    assert.ok(input.ok, input.ok ? "" : input.message);
    return buildSzamlazzAgentInvoiceXml(
      toSzamlazzAgentInput(input.document, {
        agentKey: "k",
        previewOnly: true,
      }),
    );
  };

  it("a kézi tétel-sor: a mennyiség (több mint 1), az egység (nem db), a tört egységár és a kulcs változatlanul", () => {
    const xml = xmlOf(
      row({
        lines: [
          line({
            quantity: d("2.500000"),
            unit: "óra",
            unitNet: d("12000.5000"),
            vatRatePercent: d("27.00"),
            netAmount: d("30001.2500"),
            vatAmount: d("8100.3375"),
            grossAmount: d("38101.5875"),
          }),
        ],
      }),
    );
    assert.deepEqual(tetelek(xml), [
      {
        mennyiseg: "2.5",
        mennyisegiEgyseg: "óra",
        nettoEgysegar: "12000.5",
        afakulcs: "27",
      },
    ]);
  });

  it("az árajánlat tétele a végszámlán: a mennyiség, az egység, az egységár és a kulcs az ajánlaté, utána az előleg levonó sora", () => {
    const draft = finalLineOfQuoteItem({
      name: "Negyedéves karbantartás",
      quantity: d("3"),
      unit: "alkalom",
      unitNetPrice: d("4500.25"),
      vatRatePercent: d("5"),
    });
    const xml = xmlOf(
      row({
        documentType: "FINAL_INVOICE",
        referencedInvoice: {
          id: "a-1",
          documentType: "ADVANCE_INVOICE",
          invoiceNumber: "E-ELO-1",
          grossAmount: d("1270"),
          lines: advanceLines("1000"),
          currency: "HUF",
        },
        lines: [
          line({
            description: draft.description,
            quantity: d(draft.quantity),
            unit: draft.unit,
            unitNet: d(draft.unitNet),
            vatRatePercent: d(draft.vatRatePercent),
            netAmount: d("13500.7500"),
            vatAmount: d("675.0375"),
            grossAmount: d("14175.7875"),
            comment: null,
          }),
        ],
      }),
    );
    assert.deepEqual(tetelek(xml), [
      {
        mennyiseg: "3",
        mennyisegiEgyseg: "alkalom",
        nettoEgysegar: "4500.25",
        afakulcs: "5",
      },
      // az előleg (1270 bruttó, 27%) levonása, a Számlázz.hu nem vonja le magától (2026-12-16)
      {
        mennyiseg: "1",
        mennyisegiEgyseg: "db",
        nettoEgysegar: "-1000",
        afakulcs: "27",
      },
    ]);
  });

  /*
    A TÖBBI ÚT (kártya c37ea343, acrobot 62362): a díjbekérő -> előlegszámla és a kiállított -> másolat (mindkettő `draftLinesOf`),
    az árajánlat mérföldkő-díjbekérője (`milestoneProformaLines`) és a webshop számla (`invoiceDraftOf`). Mindegyik a valódi
    forrás-függvényen megy át, utána a közös csövön az XML-ig.
  */
  /** Egy vázlat-sor bizonylat-sorként, a nettó, ÁFA és bruttó a sor saját számaiból. */
  const lineOfDraft = (
    draft: {
      description: string;
      quantity: string;
      unit: string | null;
      unitNet: string;
      vatRatePercent: string;
      comment?: string | null;
    },
    position: number,
  ) => {
    const net = d(draft.quantity).times(d(draft.unitNet));
    const vat = net.times(d(draft.vatRatePercent)).dividedBy(100);
    return line({
      id: `line-${position}`,
      position,
      description: draft.description,
      quantity: d(draft.quantity),
      unit: draft.unit,
      unitNet: d(draft.unitNet),
      vatRatePercent: d(draft.vatRatePercent),
      netAmount: net.toDecimalPlaces(4),
      vatAmount: vat.toDecimalPlaces(4),
      grossAmount: net.plus(vat).toDecimalPlaces(4),
      comment: draft.comment ?? null,
    });
  };
  /** Amit a forrás-sor mond a négy tagról, a Számlázz.hu alakjában (a záró nullák nélkül). */
  const expected = (draft: {
    quantity: string;
    unit: string | null;
    unitNet: string;
    vatRatePercent: string;
  }) => ({
    mennyiseg: d(draft.quantity).toString(),
    mennyisegiEgyseg: draft.unit,
    nettoEgysegar: d(draft.unitNet).toString(),
    afakulcs: d(draft.vatRatePercent).toString(),
  });

  it("a díjbekérő sora az előlegszámlán és a másolaton: a mennyiség, az egység, az egységár és a kulcs a díjbekérőé", () => {
    const proforma = row({
      status: "ISSUED",
      documentType: "PROFORMA",
      lines: [
        line({
          quantity: d("3.000000"),
          unit: "zsák",
          unitNet: d("1566.9300"),
          vatRatePercent: d("27.00"),
        }),
        line({
          id: "line-2",
          position: 1,
          description: "Szerelési díj",
          quantity: d("1.500000"),
          unit: "óra",
          unitNet: d("9000.0000"),
          vatRatePercent: d("5.00"),
        }),
      ],
    }) as BillingDocumentRow;
    const drafts = draftLinesOf(proforma);
    assert.equal(
      drafts.length,
      2,
      "positive control: both item lines come over",
    );
    for (const documentType of ["ADVANCE_INVOICE", "INVOICE"] as const) {
      const xml = xmlOf(row({ documentType, lines: drafts.map(lineOfDraft) }));
      assert.deepEqual(tetelek(xml), drafts.map(expected), documentType);
      assert.deepEqual(
        tetelek(xml).map((t) => t.mennyisegiEgyseg),
        ["zsák", "óra"],
      );
    }
  });

  it("az árajánlat mérföldkő-díjbekérője: kulcsonként egy 1 db sor, a kulcs nettójának a mérföldkő szerinti részével", () => {
    const split = allocateMilestone(
      [
        { net: d("2002"), vatRatePercent: d("27") },
        { net: d("500"), vatRatePercent: d("5") },
      ],
      d("40"),
    );
    const drafts = milestoneProformaLines(split.lines, {
      label: "Előleg",
      percent: d("40"),
      quoteNumber: "AJ-2026-0011",
    });
    assert.equal(drafts.length, 2, "positive control: one line per rate");
    const xml = xmlOf(
      // as createQuoteProforma makes it: a proforma has no invoice format
      row({
        documentType: "PROFORMA",
        invoiceFormat: null,
        lines: drafts.map(lineOfDraft),
      }),
    );
    // 40% of 2502 = 1000.8 -> 1001 in all; the rates' lines round down (800 + 200) and the 1 Ft remainder goes to the rate with
    // the largest net (allocateMilestone's rule), so 27% carries 801
    assert.deepEqual(tetelek(xml), drafts.map(expected));
    assert.deepEqual(tetelek(xml), [
      {
        mennyiseg: "1",
        mennyisegiEgyseg: "db",
        nettoEgysegar: "801",
        afakulcs: "27",
      },
      {
        mennyiseg: "1",
        mennyisegiEgyseg: "db",
        nettoEgysegar: "200",
        afakulcs: "5",
      },
    ]);
  });

  it("a webshop számla: a Medusa mennyisége, db, a bruttóból visszaszámolt nettó egységár és a tétel kulcsa, a szállítás és a díj is", () => {
    const order = {
      id: "order_38",
      display_id: 38,
      created_at: "2026-10-05T11:21:00.000Z",
      email: "vevo@example.hu",
      currency_code: "huf",
      customer_id: null,
      metadata: null,
      total: 21340,
      subtotal: 19850,
      discount_total: 0,
      shipping_total: 1490,
      shipping_address: null,
      billing_address: {
        first_name: "Emese",
        last_name: "Nagy",
        address_1: "Fehérvári út 24.",
        city: "Budapest",
        postal_code: "1117",
        country_code: "hu",
        phone: null,
      },
      items: [
        {
          id: "i1",
          title: "Coral Food",
          product_title: "Coral Food",
          variant_title: "100 ml",
          variant_sku: "CF-100",
          quantity: 3,
          unit_price: 6300,
          is_tax_inclusive: true,
          total: 18900,
          metadata: null,
          tax_lines: [{ rate: 27 }],
        },
        {
          id: "fee",
          title: "Utánvét kezelési díj",
          product_title: null,
          variant_title: null,
          variant_sku: null,
          quantity: 1,
          unit_price: 950,
          is_tax_inclusive: true,
          total: 950,
          metadata: { acropora_line_item_kind: "fee" },
          tax_lines: [{ rate: 27 }],
        },
      ],
      shipping_methods: [
        {
          name: "Foxpost csomagpont",
          data: null,
          total: 1490,
          tax_lines: [{ rate: 27 }],
        },
      ],
      payment_collections: [],
    } as unknown as MedusaOrderDetailRow;
    const draft = invoiceDraftOf(order, {
      customerId: "cust-1",
      now: new Date("2026-10-05T21:30:00.000Z"),
    });
    assert.ok(draft.ok, draft.ok ? "" : draft.message);
    const drafts = draft.draft.lines;
    assert.equal(
      drafts.length,
      3,
      "positive control: the item, the fee and the shipping",
    );
    const xml = xmlOf(
      row({
        sourceType: "WEBSHOP_ORDER",
        sourceId: "order_38",
        lines: drafts.map(lineOfDraft),
      }),
    );
    assert.deepEqual(tetelek(xml), drafts.map(expected));
    // the item: Medusa's quantity, not one line of 1
    assert.equal(tetelek(xml)[0]!.mennyiseg, "3");
  });

  /*
    AZ ELFOGADÁS UTÁN MÓDOSÍTOTT AJÁNLAT VÉGSZÁMLÁJA, A VALÓDI ÖSSZERAKÁSON ÁT (barracuda 77078, acrobot 77080, kártya f1adf305). A
    Számlázz.hu tesztfiókon mérve 2026-12-21: előleg E-CR-2026-1 (bruttó 4773), végszámla E-CR-2026-2 (bruttó 923). A mérés generátora a
    végszámla sorait kézzel fűzte össze; ez a teszt a díjbekérőtől (`milestoneProformaLines`) a különbözeten (`finalLinesSource`) és a
    vázlat összerakásán (`finalDraftLinesOf`, a szolgáltatás mindkét útja ezt hívja) át az issue-ig visz. MI PIROSÍT: a vázlat a
    különbözet-sort vagy a díjbekérő sorait elhagyja vagy kétszer viszi; a kulcsonkénti levonás vagy a soronkénti kerekítés eltér attól,
    amit a Számlázz.hu adott; egy kulcson több díjbekérő-sornál a különbözet nem a kulcs összegéből számol.
  */
  const quoteItem = (
    name: string,
    quantity: string,
    unitNet: string,
    rate: string,
  ) => ({
    name,
    quantity: d(quantity),
    unit: "db",
    unitNetPrice: d(unitNet),
    vatRatePercent: d(rate),
  });
  const amendedFinal = (
    proformaDrafts: Parameters<typeof lineOfDraft>[0][],
    amended: ReturnType<typeof quoteItem>[],
  ) => {
    const proforma = row({
      id: "proforma-1",
      documentType: "PROFORMA",
      invoiceFormat: null,
      lines: proformaDrafts.map(lineOfDraft),
    }) as BillingDocumentRow;
    const advanceRow = row({
      id: "advance-1",
      documentType: "ADVANCE_INVOICE",
      lines: draftLinesOf(proforma).map(lineOfDraft),
    }) as BillingDocumentRow;
    const advanceInput = buildIssueInput(advanceRow);
    assert.ok(advanceInput.ok);
    const source = finalLinesSource(
      {
        quoteNumber: "AJ-TESZT-KUL",
        versionId: "v2",
        versionNumber: 2,
        amended: true,
        lastAmendedAt: null,
        percent: d("100"),
        items: amended,
        otherProformaMilestones: 0,
      },
      proformaRateSources(proforma),
    );
    // strict assert narrows `source` to the PROFORMA_AND_CHANGES branch
    assert.equal(source.kind, "PROFORMA_AND_CHANGES");
    const drafts = finalDraftLinesOf(source, proforma);
    const finalRow = row({
      documentType: "FINAL_INVOICE",
      lines: drafts.map((draft, i) => lineOfDraft(draft, i)),
      referencedInvoice: {
        id: "advance-1",
        documentType: "ADVANCE_INVOICE",
        invoiceNumber: "E-CR-2026-1",
        grossAmount: d(advanceInput.totals.grossAmount),
        currency: "HUF",
        lines: advanceRow.lines,
        correctionInvoices: [],
      },
    }) as BillingDocumentRow;
    const input = buildIssueInput(finalRow);
    assert.ok(input.ok, input.ok ? "" : input.message);
    return {
      advance: advanceInput.totals.grossAmount,
      drafts,
      input,
      finalRow,
    };
  };

  it("a mért eset: a díjbekérő sorai, a két különbözet-sor és a levonás után a fizetendő 923, ahogy a Számlázz.hu kiállította", () => {
    const v1 = [
      quoteItem("Akvárium tisztítás", "1", "1002", "27"),
      quoteItem("Vízkezelő szer", "1", "3333", "5"),
    ];
    const proformaDrafts = milestoneProformaLines(
      allocateMilestone(
        v1.map((i) => ({
          net: i.quantity.times(i.unitNetPrice),
          vatRatePercent: i.vatRatePercent,
        })),
        d("100"),
      ).lines,
      { label: "Előleg", percent: d("100"), quoteNumber: "AJ-TESZT-KUL" },
    );
    const { advance, drafts, input, finalRow } = amendedFinal(proformaDrafts, [
      quoteItem("Akvárium tisztítás", "2", "1002", "27"),
      quoteItem("Vízkezelő szer", "1", "3000", "5"),
    ]);
    assert.equal(
      advance,
      "4773",
      "the advance as Számlázz.hu issued it (E-CR-2026-1)",
    );
    // the proforma's two lines, then one difference line per changed rate
    assert.deepEqual(
      drafts.map((l) => [l.unitNet, l.vatRatePercent]),
      [
        ["1002", "27"],
        ["3333", "5"],
        ["1002", "27"],
        ["-333", "5"],
      ],
    );
    assert.equal(input.totals.grossAmount, "5696");
    assert.equal(
      input.sentTotals.grossAmount,
      "923",
      "what Számlázz.hu issued (E-CR-2026-2)",
    );
    assert.equal(
      finalInvoiceIssueProblem(finalRow, input.totals.grossAmount, false),
      null,
    );
  });

  it("egy kulcson több tétel: a különbözet a kulcs összegéből számol, akár egy, akár több díjbekérő-sor áll a kulcson", () => {
    const v1 = [
      quoteItem("Tisztítás", "1", "1002", "27"),
      quoteItem("Szűrőszivacs", "3", "333", "27"),
      quoteItem("Vízkezelő szer", "1", "3333", "5"),
    ];
    const v2 = [
      quoteItem("Tisztítás", "1", "1002", "27"),
      quoteItem("Szűrőszivacs", "4", "333", "27"),
      quoteItem("Vízkezelő szer", "1", "3333", "5"),
    ];
    // as the milestone proforma makes it: one line per rate (27%: 1002 + 999 = 2001)
    const perRate = milestoneProformaLines(
      allocateMilestone(
        v1.map((i) => ({
          net: i.quantity.times(i.unitNetPrice),
          vatRatePercent: i.vatRatePercent,
        })),
        d("100"),
      ).lines,
      { label: "Előleg", percent: d("100"), quoteNumber: "AJ-TESZT-KUL" },
    );
    const one = amendedFinal(perRate, v2);
    // a proforma edited by hand: two lines on 27%, each rounded on its own by Számlázz.hu
    const handSplit = [
      {
        description: "Tisztítás",
        quantity: "1",
        unit: "db",
        unitNet: "1002",
        vatRatePercent: "27",
      },
      {
        description: "Szűrőszivacs",
        quantity: "3",
        unit: "db",
        unitNet: "333",
        vatRatePercent: "27",
      },
      {
        description: "Vízkezelő szer",
        quantity: "1",
        unit: "db",
        unitNet: "3333",
        vatRatePercent: "5",
      },
    ];
    const two = amendedFinal(handSplit, v2);
    for (const [name, c] of [
      ["one line per rate", one],
      ["two lines on 27%", two],
    ] as const) {
      // one difference line, on 27% only: +333 (the 5% rate did not change)
      assert.deepEqual(
        c.drafts.slice(-1).map((l) => [l.unitNet, l.vatRatePercent]),
        [["333", "27"]],
        name,
      );
      // 333 at 27%: 89.91 VAT -> 90, gross 423; the advance is deducted with its own rounding
      assert.equal(c.input.sentTotals.grossAmount, "423", name);
    }
    // the per-line rounding: 2001 on one line -> 540.27 VAT -> 2541; 1002 + 999 on two -> 271 + 270 -> 2542
    assert.deepEqual(
      [one.advance, one.input.totals.grossAmount],
      ["6041", "6464"],
    );
    assert.deepEqual(
      [two.advance, two.input.totals.grossAmount],
      ["6042", "6465"],
    );
  });
});

/*
  A BEÉRKEZETT ELŐRE UTALÁS SZÁMLÁJA KIFIZETVE (kártya d31a66a3, S1). A „kifizetve” az OS-ben rögzített beérkezésből jön, nem a
  Számlázz.hu feedjéből (az Autokassza ki van kapcsolva, a díjbekérő ott fizetetlen). MI PIROSÍT: egy előleg-beérkezés, egy kisebb
  összeg, más deviza, egy nem webshop számla vagy egy díjbekérő nélküli számla is kifizetettként megy ki; vagy az előlegszámla
  eddigi, feed szerinti olvasása elromlik.
*/
describe("an invoice paid by the recorded transfer", () => {
  // the draft's gross: 2985.0017, sent as 2985.00
  const webshop = row({
    sourceType: "WEBSHOP_ORDER",
    sourceId: "order_38",
    proformaInvoice: { id: "p-1", invoiceNumber: "D-2026-7" },
  });
  const facts = (
    over: Partial<{ amount: string; currency: string; advance: boolean }> = {},
  ) => ({
    amount: d(over.amount ?? "2985.0000"),
    currency: over.currency ?? "HUF",
    advance: over.advance ?? false,
  });

  it("is paid when the whole-order transfer covers its gross", () => {
    assert.equal(invoicePaidByTransfer(webshop, facts()), true);
  });

  it("is not paid for an advance, a smaller or larger amount, another currency, or no transfer", () => {
    assert.equal(
      invoicePaidByTransfer(webshop, facts({ amount: "2986.0000" })),
      false,
    );
    assert.equal(
      invoicePaidByTransfer(webshop, facts({ advance: true })),
      false,
    );
    assert.equal(
      invoicePaidByTransfer(webshop, facts({ amount: "2984.0000" })),
      false,
    );
    assert.equal(
      invoicePaidByTransfer(webshop, facts({ currency: "EUR" })),
      false,
    );
    assert.equal(invoicePaidByTransfer(webshop, null), false);
    assert.equal(
      invoicePaidByTransfer(
        row({ ...webshop, documentType: "ADVANCE_INVOICE" }),
        facts(),
      ),
      false,
    );
  });

  it("asks the transfer only for a webshop invoice with a proforma, and the feed only for an advance", async () => {
    const asked: string[] = [];
    const documents = {
      proformaPaymentFacts: async (number: string) => {
        asked.push(`feed ${number}`);
        return {
          paidAmount: d("2985"),
          grossAmount: d("2985"),
          currency: "HUF",
          cancelled: false,
        };
      },
      // a final invoice of a webshop order asks the balance (S4); none of these cases is one
      webshopBalanceFacts: async (orderId: string) => {
        asked.push(`balance ${orderId}`);
        return null;
      },
      webshopTransferFacts: async (orderId: string, proformaId: string) => {
        asked.push(`transfer ${orderId} ${proformaId}`);
        return facts();
      },
    };
    assert.equal(await proformaPaidOf(webshop, documents), true);
    assert.equal(
      await proformaPaidOf(
        row({ ...webshop, sourceType: "CONTRACT", sourceId: "c-1" }),
        documents,
      ),
      false,
    );
    assert.equal(
      await proformaPaidOf(
        row({ ...webshop, proformaInvoice: null }),
        documents,
      ),
      false,
    );
    assert.equal(
      await proformaPaidOf(
        row({ ...webshop, documentType: "ADVANCE_INVOICE" }),
        documents,
      ),
      true,
    );
    // a webshop advance invoice asks the transfer first (S2); this one is a whole transfer, so the feed decides
    assert.deepEqual(asked, [
      "transfer order_38 p-1",
      "transfer order_38 p-1",
      "feed D-2026-7",
    ]);
  });
});

/*
  EGY WEBSHOP RENDELÉS EGYSZER (kártya d31a66a3, S1): vagy egy számla, vagy előleg- és végszámla. MI PIROSÍT: egy számla kiáll egy
  másik számla, előleg vagy végszámla mellé; egy előleg vagy végszámla kiáll a rendelés számlája mellé; egy kiállítás alatti bizonylat
  nem számít; egy sztornózott mégis megállít; az előleg és a végszámla egymást megállítja (az S2 és S4 dolga, nem ezé az őrzőé).
*/
describe("a webshop order invoiced once", () => {
  const fact = (
    over: Partial<WebshopOrderInvoiceFact>,
  ): WebshopOrderInvoiceFact => ({
    documentType: "INVOICE",
    status: "ISSUED",
    number: "E-ACR-1",
    cancelled: false,
    ...over,
  });

  it("an invoice stops on any other invoice, advance or final invoice, naming it", () => {
    for (const other of [
      fact({}),
      fact({ documentType: "ADVANCE_INVOICE", number: "E-ACR-2" }),
      fact({ documentType: "FINAL_INVOICE", number: "E-ACR-3" }),
      fact({ status: "ISSUING", number: null }),
    ]) {
      const problem = webshopOverbillingProblem("INVOICE", [other]);
      assert.ok(problem, JSON.stringify(other));
      assert.match(
        problem,
        other.number ? new RegExp(other.number) : /kiállítás alatt/,
      );
    }
  });

  it("an advance or a final invoice stops on the order's invoice, not on each other", () => {
    for (const type of ["ADVANCE_INVOICE", "FINAL_INVOICE"]) {
      assert.match(
        webshopOverbillingProblem(type, [fact({})]) ?? "",
        /számla E-ACR-1/,
      );
      assert.equal(
        webshopOverbillingProblem(type, [
          fact({ documentType: "ADVANCE_INVOICE" }),
          fact({ documentType: "FINAL_INVOICE" }),
        ]),
        null,
      );
    }
  });

  it("a cancelled one does not count, and other document types pass", () => {
    assert.equal(
      webshopOverbillingProblem("INVOICE", [fact({ cancelled: true })]),
      null,
    );
    assert.equal(webshopOverbillingProblem("INVOICE", []), null);
    assert.equal(webshopOverbillingProblem("DELIVERY_NOTE", [fact({})]), null);
    assert.equal(webshopOverbillingProblem("PROFORMA", [fact({})]), null);
  });
});

/*
  A KÖZÖS KIÁLLÍTÁS SZABÁLYA A BEÉRKEZETT UTALÁS SZÁMLÁJÁRA (barracuda a #2884-en). MI PIROSÍT: egy fillérrel is más bruttó, más
  deviza, előleg-beérkezés vagy egy nem OS-es Számlázz.hu-számla mellett is átengedi; vagy egy nem számlát, vagy utalás nélküli
  számlát megállít.
*/
describe("the transfer-paid invoice on the shared issue", () => {
  const webshop = row({
    sourceType: "WEBSHOP_ORDER",
    sourceId: "order_38",
    proformaInvoice: { id: "p-1", invoiceNumber: "D-2026-7" },
  });
  const facts = (
    amount = "2985.0000",
    over: Partial<{ currency: string; advance: boolean }> = {},
  ) => ({
    amount: d(amount),
    currency: over.currency ?? "HUF",
    advance: over.advance ?? false,
  });

  it("passes the invoice that is the transfer, with no foreign feed invoice", () => {
    assert.equal(webshopTransferInvoiceProblem(webshop, facts(), []), null);
  });

  it("stops on a fillér off either way, another currency, an advance, or a foreign invoice", () => {
    for (const amount of ["2984.9900", "2985.0100"])
      assert.match(
        webshopTransferInvoiceProblem(webshop, facts(amount), []) ?? "",
        /nem egyezik/,
        amount,
      );
    assert.match(
      webshopTransferInvoiceProblem(
        webshop,
        facts("2985", { currency: "EUR" }),
        [],
      ) ?? "",
      /nem egyezik/,
    );
    assert.match(
      webshopTransferInvoiceProblem(
        webshop,
        facts("2985", { advance: true }),
        [],
      ) ?? "",
      /előleg/,
    );
    assert.match(
      webshopTransferInvoiceProblem(webshop, facts(), ["E-ACR-77"]) ?? "",
      /E-ACR-77/,
    );
  });

  it("leaves alone a document without such a transfer, or another type", () => {
    assert.equal(
      webshopTransferInvoiceProblem(webshop, null, ["E-ACR-77"]),
      null,
    );
    for (const documentType of ["FINAL_INVOICE", "DELIVERY_NOTE", "PROFORMA"])
      assert.equal(
        webshopTransferInvoiceProblem(
          row({ ...webshop, documentType }),
          facts("1"),
          ["E-ACR-77"],
        ),
        null,
        documentType,
      );
  });

  /*
    AZ ELŐLEGSZÁMLA (S2): az előleg-utalás előlegszámláját ugyanez a három szabály védi, fordított párral. MI PIROSÍT: egy teljes
    utalásra előlegszámla megy ki; az előleg-utalás előlegszámlája fillérnyi eltéréssel vagy idegen feed-számla mellett kimegy;
    vagy a helyes előlegszámla nem kapja meg a fizetve jelet.
  */
  it("the advance invoice: an advance transfer passes and is paid, a whole one is refused", () => {
    const advance = row({ ...webshop, documentType: "ADVANCE_INVOICE" });
    const advanceFacts = facts("2985.0000", { advance: true });
    assert.equal(
      webshopTransferInvoiceProblem(advance, advanceFacts, []),
      null,
    );
    assert.equal(invoicePaidByTransfer(advance, advanceFacts), true);
    assert.match(
      webshopTransferInvoiceProblem(advance, facts(), []) ?? "",
      /teljes összegét/,
    );
    assert.equal(invoicePaidByTransfer(advance, facts()), false);
    assert.match(
      webshopTransferInvoiceProblem(
        advance,
        facts("2984.0000", { advance: true }),
        [],
      ) ?? "",
      /nem egyezik/,
    );
    assert.match(
      webshopTransferInvoiceProblem(advance, advanceFacts, ["E-ACR-78"]) ?? "",
      /E-ACR-78/,
    );
  });
});

/*
  A RENDELÉS A DÍJBEKÉRŐBŐL IS (S2 követés, barracuda a #2884-en). MI PIROSÍT: egy MANUAL-ra átírt vázlat, ami a rendelés díjbekérőjére
  hivatkozik, nem a rendeléshez tartozik; vagy egy nem webshop díjbekérőre hivatkozó bizonylat webshop-rendelést kap.
*/
describe("the webshop order of a document", () => {
  it("its own source, or the source of the proforma it settles", () => {
    assert.equal(
      webshopOrderOf({ sourceType: "WEBSHOP_ORDER", sourceId: "order_38" }),
      "order_38",
    );
    assert.equal(
      webshopOrderOf({
        sourceType: "MANUAL",
        sourceId: null,
        proformaInvoice: { sourceType: "WEBSHOP_ORDER", sourceId: "order_38" },
      }),
      "order_38",
    );
    assert.equal(
      webshopOrderOf({
        sourceType: "MANUAL",
        sourceId: null,
        proformaInvoice: { sourceType: "CONTRACT", sourceId: "c-1" },
      }),
      null,
    );
    assert.equal(
      webshopOrderOf({
        sourceType: "MANUAL",
        sourceId: null,
        proformaInvoice: null,
      }),
      null,
    );
  });
});

/*
  A WEBSHOP VÉGSZÁMLÁJA A HÁTRALÉKRA (kártya d31a66a3, S4; acrobot 62375). MI PIROSÍT: hátralék nélkül kimegy; a fizetendő (bruttó
  mínusz előleg) eltér a hátraléktól, és mégis kimegy, vagy az üzenet nem nevezi meg a két összeget és a különbséget; más pénznem
  átmegy; a fillérre egyező végszámla megáll vagy nem "fizetve"; egy nem webshop végszámla is ezt a szabályt kapja.
*/
describe("a webshop order's final invoice against the balance (S4)", () => {
  // a 13000 HUF order: the advance invoice 4800, the final invoice the whole order (13000 gross), the balance 8200
  const final = (gross = "13000") =>
    row({
      documentType: "FINAL_INVOICE",
      sourceType: "WEBSHOP_ORDER",
      sourceId: "order_38",
      referencedInvoice: {
        id: "adv-1",
        documentType: "ADVANCE_INVOICE",
        invoiceNumber: "E-ELO-1",
        grossAmount: d("4800"),
        lines: advanceLines("3779.53"),
        currency: "HUF",
        correctionInvoices: [],
      },
      lines: [
        line({
          quantity: d("1"),
          unit: "db",
          unitNet: d(new Prisma.Decimal(gross).dividedBy("1.27").toFixed(4)),
          vatRatePercent: d("27"),
          netAmount: d(new Prisma.Decimal(gross).dividedBy("1.27").toFixed(4)),
          vatAmount: d(
            new Prisma.Decimal(gross)
              .minus(new Prisma.Decimal(gross).dividedBy("1.27"))
              .toFixed(4),
          ),
          grossAmount: d(gross),
        }),
      ],
    }) as BillingDocumentRow;
  const balance = (amount = "8200", currency = "HUF") => ({
    amount: d(amount),
    currency,
  });

  it("the payable is the balance to the fillér: no problem, and it goes out paid", () => {
    assert.equal(webshopFinalInvoiceProblem(final(), balance()), null);
    assert.equal(finalPaidByBalance(final(), balance()), true);
  });

  it("no balance yet: it stops, and is not paid", () => {
    assert.match(
      webshopFinalInvoiceProblem(final(), null) ?? "",
      /a hátralék beérkezése után/,
    );
    assert.equal(finalPaidByBalance(final(), null), false);
  });

  it("a payable 1 Ft off the balance stops, naming both amounts and the difference", () => {
    const problem = webshopFinalInvoiceProblem(final("13001"), balance()) ?? "";
    assert.match(problem, /fizetendője .*8201\.00 HUF/);
    assert.match(problem, /hátralék 8200\.00 HUF/);
    assert.match(problem, /eltérés 1\.00 HUF/);
    assert.equal(finalPaidByBalance(final("13001"), balance()), false);
  });

  // barracuda on #2980: the editor relabels a final invoice draft as MANUAL; its advance invoice (issued) still names the order
  it("a final invoice relabelled as MANUAL keeps the rule through the advance invoice it deducts", () => {
    const relabelled = {
      ...final("13001"),
      sourceType: "MANUAL",
      sourceId: null,
      referencedInvoice: {
        ...final().referencedInvoice!,
        sourceType: "WEBSHOP_ORDER",
        sourceId: "order_38",
      },
    } as BillingDocumentRow;
    assert.match(
      webshopFinalInvoiceProblem(relabelled, null) ?? "",
      /a hátralék beérkezése után/,
    );
    assert.match(
      webshopFinalInvoiceProblem(relabelled, balance()) ?? "",
      /eltérés 1\.00 HUF/,
    );
    assert.equal(finalPaidByBalance(relabelled, balance()), false);
    // and through the advance's own proforma, when the advance draft was relabelled before it was issued
    const viaProforma = {
      ...relabelled,
      referencedInvoice: {
        ...final().referencedInvoice!,
        sourceType: "MANUAL",
        sourceId: null,
        proformaInvoice: { sourceType: "WEBSHOP_ORDER", sourceId: "order_38" },
      },
    } as BillingDocumentRow;
    assert.match(
      webshopFinalInvoiceProblem(viaProforma, null) ?? "",
      /a hátralék beérkezése után/,
    );
  });

  it("another currency stops; a final invoice that is not a webshop order's is not this rule's", () => {
    assert.match(
      webshopFinalInvoiceProblem(final(), balance("8200", "EUR")) ?? "",
      /pénzneme/,
    );
    const other = {
      ...final(),
      sourceType: "MANUAL",
      sourceId: null,
    } as BillingDocumentRow;
    assert.equal(webshopFinalInvoiceProblem(other, null), null);
    assert.equal(finalPaidByBalance(other, balance()), false);
  });
});

describe("an invoice that comes to nothing", () => {
  const free = [
    line({
      quantity: d("1"),
      unitNet: d("0"),
      netAmount: d("0"),
      vatAmount: d("0"),
      grossAmount: d("0"),
    }),
  ];
  const webshop = { sourceType: "WEBSHOP_ORDER", sourceId: "order_38" };
  const marked = (over: Parameters<typeof row>[0]) => {
    const input = buildIssueInput(row(over));
    assert.ok(input.ok);
    return input.document.nothingToPay === true;
  };

  it("is marked settled, and only it", () => {
    assert.equal(marked({ ...webshop, lines: free }), true);
    assert.equal(marked(webshop), false);
    assert.equal(marked({ lines: free }), false);
    // a till sale paid wholly with points (card 3b24c63d)
    const till = { sourceType: "POS_TRANSACTION", sourceId: "sale-1" };
    assert.equal(marked({ ...till, lines: free }), true);
    assert.equal(marked(till), false);
    assert.equal(
      marked({ ...webshop, lines: free, documentType: "PROFORMA" }),
      false,
    );
  });
});
