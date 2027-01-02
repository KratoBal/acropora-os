import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  szamlazzDocumentTotals,
  szamlazzLineAmounts,
  WEBSHOP_INVOICE_DUE_DAYS,
  WEBSHOP_PROFORMA_DUE_DAYS,
} from "@acropora/types";

import {
  ORDER_DETAIL_FIELDS,
  type MedusaOrderDetailRow,
} from "../../integrations/medusa/medusa-admin.client.js";
import {
  advanceProformaDraftOf,
  buyerMismatch,
  cancelledOrderOf,
  tagsWithAdvance,
  WEBSHOP_ADVANCE_TAG,
  customerKeyOf,
  giftCardSaleOf,
  goodsOf,
  invoiceDraftOf,
  invoicePaymentMethodChoices,
  missingBuyerFill,
  invoiceRefusal,
  newCustomerOf,
  proformaDraftOf,
  proformaOf,
  orderLanguageOf,
  cancelledOrderRefusal,
} from "./webshop-order-invoice.rules.js";
import { linesOf } from "./webshop-order-detail.rules.js";
import { nothingToPayOf } from "./webshop-order-credits.rules.js";

/*
  A WEBSHOP RENDELÉS SZÁMLÁJÁNAK SZABÁLYAI. MI PIROSÍT: a számla bruttója nem a
  rendelés végösszege; az ÁFA-kulcs nem a webshopé, hanem kitalált; hiányzó
  kulcsnál mégis készül vázlat; a szállítás vagy az utánvét díja kimarad; egy
  forintos eltérés átmegy; a fizetési mód rossz; a vendég kulcsa nem az e-mail;
  a név Nyugati sorrendben áll; régi címmel álló partnerre kiállítanánk.
*/
const NOW = new Date("2026-10-05T21:30:00.000Z"); // Budapesten már 10-05 23:30

const rate = (value: number) => [{ rate: value }];

const order = (
  over: Partial<MedusaOrderDetailRow> = {},
): MedusaOrderDetailRow => ({
  id: "order_38",
  display_id: 38,
  created_at: "2026-10-05T11:21:00.000Z",
  email: "Emese@Example.hu",
  currency_code: "huf",
  customer_id: null,
  metadata: null,
  total: 26840,
  subtotal: 25350,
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
    phone: "+36 30 555 0137",
  },
  items: [
    {
      id: "i1",
      title: "Reef Salt Pro 20 kg",
      product_title: "Reef Salt Pro 20 kg",
      variant_title: "Default variant",
      variant_sku: "RSP-20",
      quantity: 1,
      unit_price: 18900,
      is_tax_inclusive: true,
      total: 18900,
      metadata: null,
      tax_lines: rate(27),
    },
    {
      id: "i2",
      title: "Coral Food",
      product_title: "Coral Food",
      variant_title: "100 ml",
      variant_sku: "CF-100",
      quantity: 2,
      unit_price: 3000,
      is_tax_inclusive: true,
      total: 6000,
      metadata: null,
      tax_lines: rate(27),
    },
    {
      id: "fee",
      title: "Utánvét kezelési díj",
      product_title: null,
      variant_title: null,
      variant_sku: null,
      quantity: 1,
      unit_price: 450,
      is_tax_inclusive: true,
      total: 450,
      metadata: { acropora_line_item_kind: "fee" },
      tax_lines: rate(27),
    },
  ],
  shipping_methods: [
    {
      name: "Foxpost csomagpont",
      data: null,
      total: 1490,
      tax_lines: rate(27),
    },
  ],
  payment_collections: [
    {
      status: "authorized",
      amount: 26840,
      authorized_amount: 26840,
      captured_amount: 0,
      refunded_amount: 0,
      payments: [{ id: "pay_1", provider_id: "pp_acropora_cod", data: null }],
    },
  ],
  ...over,
});

/** A számla bruttója a vázlat soraiból, a Számlázz.hu szabályával. */
const grossOf = (
  lines: { quantity: string; unitNet: string; vatRatePercent: string }[],
) =>
  lines.reduce((sum, line) => {
    const amounts = szamlazzLineAmounts({
      quantity: line.quantity,
      unitNet: line.unitNet,
      vatRatePercent: line.vatRatePercent,
      currency: "HUF",
    });
    assert.ok(amounts.ok);
    return Math.round((sum + Number(amounts.grossAmount)) * 100) / 100;
  }, 0);

describe("the proforma on the order card: an unanswered letter", () => {
  const shown = (emailStatus: string, lastOutcome: string | null) =>
    proformaOf(
      {
        id: "p",
        status: "ISSUED",
        number: "D-1",
        dueDate: null,
        emailStatus,
        lastOutcome,
      },
      new Date("2026-12-24T10:00:00Z"),
    ).emailUnanswered;

  it("is marked only when the stored FAILED comes from a send with no answer", () => {
    assert.equal(shown("FAILED", "INDETERMINATE"), true);
    assert.equal(shown("FAILED", "FAILED"), undefined);
    // a new send is going: the old attempt says nothing about it
    assert.equal(shown("SENDING", "INDETERMINATE"), undefined);
  });
});

describe("the invoice draft from a webshop order", () => {
  // card 243c26b7: a measured product is sold in packs ("10 ml", "kg"); the line says the pack, the count stays the count
  it("a goods line says its product's OS unit, the count and the money unchanged; the rest is db", () => {
    const plain = invoiceDraftOf(order(), { customerId: "cust_1", now: NOW });
    const measured = invoiceDraftOf(order(), {
      customerId: "cust_1",
      now: NOW,
      units: new Map([["CF-100", "10 ml"]]),
    });
    assert.ok(plain.ok && measured.ok);
    assert.deepEqual(
      measured.draft.lines.map((line) => line.unit),
      ["db", "10 ml", "db", "db"],
    );
    assert.deepEqual(
      measured.draft.lines.map((line) => ({ ...line, unit: "db" })),
      plain.draft.lines,
    );
  });

  it("a variant that only repeats the product in other spacing or case is not named twice", () => {
    const input = order();
    input.items![1] = { ...input.items![1]!, variant_title: "CORAL  Food " };
    const result = invoiceDraftOf(input, { customerId: "cust_1", now: NOW });
    assert.ok(result.ok);
    assert.equal(result.draft.lines[1]!.description, "Coral Food");
    assert.equal(linesOf(input.items).lines[1]!.variantTitle, null);
  });

  it("every line, the shipping and the COD fee; the gross is the order total", () => {
    const result = invoiceDraftOf(order(), { customerId: "cust_1", now: NOW });
    assert.ok(result.ok);
    const draft = result.draft;
    assert.deepEqual(
      draft.lines.map((line) => [
        line.description,
        line.quantity,
        line.vatRatePercent,
      ]),
      [
        ["Reef Salt Pro 20 kg", "1", "27"],
        ["Coral Food · 100 ml", "2", "27"],
        ["Utánvét kezelési díj", "1", "27"],
        ["Szállítás: Foxpost csomagpont", "1", "27"],
      ],
    );
    assert.equal(draft.lines[0]!.comment, "Cikkszám: RSP-20");
    assert.equal(draft.lines[2]!.comment, null);
    assert.ok(draft.lines.every((line) => line.productId === null));
    assert.equal(grossOf(draft.lines), 26840);
    assert.equal(result.difference, 0);
    assert.equal(draft.id, "webshop-order_38");
    assert.equal(draft.sourceType, "WEBSHOP_ORDER");
    assert.equal(draft.sourceId, "order_38");
    assert.equal(draft.customerId, "cust_1");
    assert.equal(draft.paymentMethod, "Utánvét");
    assert.equal(draft.reference, "Webshop rendelés #38");
    assert.equal(draft.fulfillmentDate, "2026-10-05");
    assert.equal(draft.dueDate, "2026-10-13", "issue day + 8");
  });

  /*
    A WEBSHOPOS SZÁMLA HATÁRIDEJE: A KIÁLLÍTÁS NAPJA + 8 NAP (Balázs, 2026-11-11 12:07 UTC; eddig a kiállítás napja volt). MI PIROSÍT: a
    határidő újra a kiállítás napja; a vevő napjai bekerülnek (a webshopos számlánál NEM számítanak); a nap UTC szerint számít, nem
    Budapest szerint; az időszámítás-váltás napot csúsztat; a díjbekérő határideje elmozdul.
  */
  const dueOf = (now: Date) => {
    const result = invoiceDraftOf(order(), { customerId: "cust_1", now });
    assert.equal(result.ok, true);
    return result.ok ? result.draft : null;
  };

  /** An order paid by Stripe (a card) or by another method: the payment provider of the order's payment collection decides. */
  const paidWith = (provider: string | null) =>
    order({
      payment_collections:
        provider === null
          ? []
          : [
              {
                status: "authorized",
                amount: 26840,
                authorized_amount: 26840,
                captured_amount: 0,
                refunded_amount: 0,
                payments: [{ id: "p", provider_id: provider, data: null }],
              },
            ],
    });
  const dueFor = (
    provider: string | null,
    now: Date,
    paymentMethod?: string | null,
  ) => {
    const result = invoiceDraftOf(paidWith(provider), {
      customerId: "cust_1",
      now,
      paymentMethod,
    });
    assert.equal(result.ok, true);
    return result.ok ? result.draft : null;
  };

  it("a CARD (Stripe) order: the invoice date, the fulfilment and the due date are the SAME day (Balázs 12:10 UTC)", () => {
    const draft = dueFor(
      "pp_stripe_stripe",
      new Date("2026-11-11T10:00:00.000Z"),
    )!;
    assert.equal(draft.paymentMethod, "Bankkártya");
    assert.equal(draft.fulfillmentDate, "2026-11-11");
    assert.equal(draft.dueDate, "2026-11-11");
    // the Budapest day, not the UTC one
    const late = dueFor(
      "pp_stripe_stripe",
      new Date("2026-10-05T22:30:00.000Z"),
    )!;
    assert.deepEqual(
      [late.fulfillmentDate, late.dueDate],
      ["2026-10-06", "2026-10-06"],
    );
  });

  it("every other payment method (cash on delivery, transfer, nothing recorded, an unknown provider): the issue day + 8", () => {
    for (const [provider, method] of [
      ["pp_acropora_cod", "Utánvét"],
      ["pp_something_new", "Átutalás"],
      [null, "Átutalás"],
    ] as const) {
      const draft = dueFor(provider, new Date("2026-11-11T10:00:00.000Z"))!;
      assert.equal(draft.paymentMethod, method, String(provider));
      assert.equal(draft.dueDate, "2026-11-19", String(provider));
      assert.equal(draft.fulfillmentDate, "2026-11-11", String(provider));
    }
  });

  /*
    A PAY-AT-STORE ORDER (Balázs, 2026-12-17 08:12:52 UTC): "Készpénz" by default, "Bankkártya" when the person picks it; it
    stood as "Átutalás" before (the test purchase, f3d9e083). WHAT TURNS RED: the old "Átutalás"; a pick ignored; a pick that is
    not offered taking effect; a pick changing another order's method.
  */
  it("a pay-at-store order: Készpénz by default, Bankkártya when picked, both due the same day (paid at the counter), nothing else", () => {
    const now = new Date("2026-11-11T10:00:00.000Z");
    assert.equal(
      invoicePaymentMethodChoices(paidWith("pp_system_default"))?.join(","),
      "Készpénz,Bankkártya",
    );
    assert.equal(
      invoicePaymentMethodChoices(paidWith("pp_stripe_stripe")),
      null,
    );
    assert.equal(invoicePaymentMethodChoices(paidWith(null)), null);
    const card = dueFor("pp_system_default", now, "Bankkártya")!;
    assert.deepEqual(
      [card.paymentMethod, card.dueDate],
      ["Bankkártya", "2026-11-11"],
    );
    // paid at the counter on the fulfilment: due the same day, cash or card (acrobot 75865)
    for (const pick of ["Készpénz", null]) {
      const cash = dueFor("pp_system_default", now, pick)!;
      assert.deepEqual(
        [cash.paymentMethod, cash.dueDate],
        ["Készpénz", "2026-11-11"],
        String(pick),
      );
    }
    assert.equal(
      dueFor("pp_system_default", now, "Átutalás")!.paymentMethod,
      "Készpénz",
    );
    assert.equal(
      dueFor("pp_acropora_cod", now, "Bankkártya")!.paymentMethod,
      "Utánvét",
    );
  });

  it("the (default, cash on delivery) webshop invoice's due date is the issue day plus 8 days, the fulfilment is the issue day", () => {
    const draft = dueOf(new Date("2026-11-11T10:00:00.000Z"))!;
    assert.equal(draft.fulfillmentDate, "2026-11-11");
    assert.equal(draft.dueDate, "2026-11-19");
  });

  it("the issue day is the BUDAPEST day: 00:30 in Budapest on 6 October is 22:30 UTC on 5 October", () => {
    const draft = dueOf(new Date("2026-10-05T22:30:00.000Z"))!;
    assert.equal(draft.fulfillmentDate, "2026-10-06");
    assert.equal(draft.dueDate, "2026-10-14");
  });

  it("the term crosses the end of daylight saving time (25 October 2026) and a year end by the calendar", () => {
    assert.equal(
      dueOf(new Date("2026-10-24T10:00:00.000Z"))!.dueDate,
      "2026-11-01",
    );
    assert.equal(
      dueOf(new Date("2026-12-28T10:00:00.000Z"))!.dueDate,
      "2027-01-05",
    );
  });

  it("the webshop invoice and the proforma now both run 8 days (the customer's own days play no part: the draft takes none)", () => {
    const now = new Date("2026-11-11T10:00:00.000Z");
    const invoice = dueOf(now)!;
    const proforma = proformaDraftOf(order(), { customerId: "cust_1", now });
    assert.equal(proforma.ok && proforma.draft.dueDate, invoice.dueDate);
    assert.equal(WEBSHOP_INVOICE_DUE_DAYS, 8);
    assert.equal(WEBSHOP_PROFORMA_DUE_DAYS, 8);
  });

  it("the VAT rate is the webshop's, line by line", () => {
    const base = order();
    const result = invoiceDraftOf(
      order({
        items: [{ ...base.items[0]!, tax_lines: rate(5) }],
        shipping_methods: [],
        total: 18900,
      }),
      { customerId: "c", now: NOW },
    );
    assert.ok(result.ok);
    assert.equal(result.draft.lines[0]!.vatRatePercent, "5");
    assert.equal(grossOf(result.draft.lines), 18900);
  });

  it("a line without exactly one VAT rate stops the invoice", () => {
    const base = order();
    for (const tax_lines of [null, [], [...rate(27), ...rate(5)]]) {
      const result = invoiceDraftOf(
        order({ items: [{ ...base.items[0]!, tax_lines }, base.items[1]!] }),
        { customerId: "c", now: NOW },
      );
      assert.equal(result.ok, false);
      assert.match(
        !result.ok ? result.message : "",
        /ÁFA-kulcs.*Reef Salt Pro/,
      );
    }
    const noShippingRate = invoiceDraftOf(
      order({
        shipping_methods: [
          { name: "GLS", data: null, total: 1490, tax_lines: null },
        ],
      }),
      { customerId: "c", now: NOW },
    );
    assert.equal(noShippingRate.ok, false);
  });

  it("a fillér off is allowed and reported; a forint off is not an invoice", () => {
    const base = order();
    const filler = invoiceDraftOf(
      order({
        items: [{ ...base.items[0]!, total: 121 }],
        shipping_methods: [],
        total: 121,
      }),
      { customerId: "c", now: NOW },
    );
    assert.ok(filler.ok);
    assert.equal(filler.difference, 0.01);

    // a határ: pontosan egy forint már nem kerekítés
    const oneForint = invoiceDraftOf(order({ total: 26839 }), {
      customerId: "c",
      now: NOW,
    });
    assert.equal(oneForint.ok, false);

    const discountOnShipping = invoiceDraftOf(order({ total: 25840 }), {
      customerId: "c",
      now: NOW,
    });
    assert.equal(discountOnShipping.ok, false);
    assert.match(
      !discountOnShipping.ok ? discountOnShipping.message : "",
      /nem adják ki a rendelés végösszegét/,
    );
  });

  it("free shipping is no line; a card payment is Bankkártya, anything else Átutalás", () => {
    const base = order();
    const card = invoiceDraftOf(
      order({
        shipping_methods: [{ ...base.shipping_methods[0]!, total: 0 }],
        total: 25350,
        payment_collections: [
          {
            ...base.payment_collections[0]!,
            payments: [
              { id: "p", provider_id: "pp_stripe_stripe", data: null },
            ],
          },
        ],
      }),
      { customerId: "c", now: NOW },
    );
    assert.ok(card.ok);
    assert.equal(card.draft.lines.length, 3);
    assert.equal(card.draft.paymentMethod, "Bankkártya");
    const other = invoiceDraftOf(order({ payment_collections: [] }), {
      customerId: "c",
      now: NOW,
    });
    assert.equal(other.ok && other.draft.paymentMethod, "Átutalás");
  });
});

describe("what the webshop does not send", () => {
  /*
    acrobot mérése (commerce-stage 41-43, 2026-10-05): kifejezett mezőlistával
    a `shipping_methods.total` NEM jön, csak a tárolt `amount` és az
    `is_tax_inclusive`. MI PIROSÍT: a hiányzó összeg nullaként megy tovább
    (fizetős szállítás „ingyenesnek” látszik, vagy nulla forintos tétel
    kerül a számlára); az `amount` nem kerül a számlára.
  */
  const shippingAs = (
    method: Partial<MedusaOrderDetailRow["shipping_methods"][number]>,
  ) =>
    order({
      shipping_methods: [
        {
          name: "Foxpost csomagpont",
          data: null,
          tax_lines: rate(27),
          ...method,
        },
      ],
    });

  it("the stored amount is the shipping gross when the computed total is missing", () => {
    const result = invoiceDraftOf(
      shippingAs({ total: undefined, amount: 1490, is_tax_inclusive: true }),
      { customerId: "c", now: NOW },
    );
    assert.ok(result.ok);
    assert.equal(
      result.draft.lines.at(-1)!.description,
      "Szállítás: Foxpost csomagpont",
    );
    assert.equal(grossOf(result.draft.lines), 26840);
  });

  it("a net stored amount gets its VAT", () => {
    const result = invoiceDraftOf(
      shippingAs({ total: null, amount: 1173.23, is_tax_inclusive: false }),
      { customerId: "c", now: NOW },
    );
    assert.ok(result.ok);
    assert.equal(Math.abs(grossOf(result.draft.lines) - 26840) < 1, true);
  });

  it("a missing amount is never zero: shipping, a line or the order total stops the invoice", () => {
    const noShipping = invoiceDraftOf(shippingAs({ total: undefined }), {
      customerId: "c",
      now: NOW,
    });
    assert.equal(noShipping.ok, false);
    assert.match(!noShipping.ok ? noShipping.message : "", /Szállítás/);

    const base = order();
    const noLine = invoiceDraftOf(
      order({
        items: [{ ...base.items[0]!, total: undefined as unknown as number }],
        shipping_methods: [],
        total: 0,
      }),
      { customerId: "c", now: NOW },
    );
    assert.equal(noLine.ok, false);
    assert.match(
      !noLine.ok ? noLine.message : "",
      /nem adta meg ennek a tételnek/,
    );

    const noTotal = invoiceDraftOf(
      order({ total: undefined as unknown as number }),
      { customerId: "c", now: NOW },
    );
    assert.equal(noTotal.ok, false);
    assert.match(!noTotal.ok ? noTotal.message : "", /végösszegét/);
  });
});

/*
  THE INVOICE LINE AGAINST THE SHOP'S LINE (L3; barracuda's line sweep 2026-11-25, acrobot 61617). WHAT TURNS RED: a net or an
  unstated price makes an invoice; a line total above the unit price times the quantity makes one; the refusal does not name the
  item; the COD fee or the proforma escapes the check; a discounted line gets a separate discount line or stops; the shipping line
  (no unit price of its own) stops; the unit is not "db".
*/
describe("the invoice lines against the shop's lines", () => {
  const withCoral = (
    over: Partial<MedusaOrderDetailRow["items"][number]>,
    total = 26840,
  ) => {
    const base = order();
    return order({
      total,
      items: base.items.map((item) =>
        item.id === "i2" ? { ...item, ...over } : item,
      ),
    });
  };
  const refusal = (result: ReturnType<typeof invoiceDraftOf>) =>
    result.ok ? "" : result.message;

  it("the order is read with the price's tax status: without it every invoice would stop", () => {
    assert.ok(
      ORDER_DETAIL_FIELDS.split(",").includes("items.is_tax_inclusive"),
    );
  });

  it("a net or an unstated price makes no invoice, and the refusal names the item", () => {
    const net = invoiceDraftOf(withCoral({ is_tax_inclusive: false }), {
      customerId: "cust_1",
      now: NOW,
    });
    assert.equal(net.ok, false);
    assert.match(refusal(net), /„Coral Food · 100 ml” tétel árát nettóként/);
    const unstated = invoiceDraftOf(
      withCoral({ is_tax_inclusive: undefined }),
      { customerId: "cust_1", now: NOW },
    );
    assert.equal(unstated.ok, false);
    assert.match(
      refusal(unstated),
      /nem mondta meg, hogy a „Coral Food · 100 ml” tétel ára bruttó-e/,
    );
  });

  it("a line total above the unit price times the quantity makes no invoice, with both amounts", () => {
    const result = invoiceDraftOf(withCoral({ total: 6100 }, 26940), {
      customerId: "cust_1",
      now: NOW,
    });
    assert.equal(result.ok, false);
    assert.match(
      refusal(result),
      /„Coral Food · 100 ml” tétel összege \(6100 HUF\) több, mint az egységára és a mennyisége szorzata \(3000 × 2 = 6000 HUF\)/,
    );
  });

  it("a missing unit price makes no invoice", () => {
    const result = invoiceDraftOf(
      withCoral({ unit_price: undefined as unknown as number }),
      { customerId: "cust_1", now: NOW },
    );
    assert.match(
      refusal(result),
      /nem adta meg a „Coral Food · 100 ml” tétel egységárát/,
    );
  });

  it("the COD fee is checked too, and the proforma has the same check", () => {
    const base = order();
    const netFee = order({
      items: base.items.map((item) =>
        item.id === "fee" ? { ...item, is_tax_inclusive: false } : item,
      ),
    });
    assert.match(
      refusal(invoiceDraftOf(netFee, { customerId: "cust_1", now: NOW })),
      /„Utánvét kezelési díj” tétel árát nettóként/,
    );
    const proforma = proformaDraftOf(withCoral({ is_tax_inclusive: false }), {
      customerId: "cust_1",
      now: NOW,
    });
    assert.equal(proforma.ok, false);
  });

  it("a discounted line keeps today's shape: a lower unit price, no discount line; every line is db", () => {
    const result = invoiceDraftOf(withCoral({ total: 5400 }, 26240), {
      customerId: "cust_1",
      now: NOW,
    });
    assert.ok(result.ok);
    assert.deepEqual(
      result.draft.lines.map((line) => line.description),
      [
        "Reef Salt Pro 20 kg",
        "Coral Food · 100 ml",
        "Utánvét kezelési díj",
        "Szállítás: Foxpost csomagpont",
      ],
    );
    const coral = result.draft.lines[1]!;
    assert.equal(coral.quantity, "2");
    assert.equal(grossOf([coral]), 5400);
    assert.deepEqual(
      result.draft.lines.map((line) => line.unit),
      ["db", "db", "db", "db"],
    );
  });
});

describe("when an invoice may be issued", () => {
  it("not before confirmation, not after an unsuccessful close, not without a status", () => {
    assert.match(
      invoiceRefusal("pending_processing") ?? "",
      /visszaigazolás után/,
    );
    assert.match(invoiceRefusal("closed_unsuccessfully") ?? "", /Sikertelenül/);
    assert.match(invoiceRefusal(null) ?? "", /nincs státusza/);
    for (const status of [
      "confirmed",
      "stocking",
      "out_for_delivery",
      "ready_for_pickup",
      "closed",
    ] as const)
      assert.equal(invoiceRefusal(status), null);
  });
});

describe("the buyer", () => {
  it("a registered buyer by the webshop id, a guest by the lowercased e-mail", () => {
    assert.equal(customerKeyOf(order({ customer_id: "cus_9" })), "cus_9");
    assert.equal(customerKeyOf(order()), "guest:emese@example.hu");
    assert.equal(customerKeyOf(order({ email: " " })), null);
  });

  it("a person with the family name first; a company with its tax number", () => {
    const person = newCustomerOf(order());
    assert.ok(person.ok);
    assert.equal(person.customer.type, "PERSON");
    assert.equal(person.customer.displayName, "Nagy Emese");
    assert.deepEqual(person.customer.addresses, [
      {
        type: "BILLING",
        name: "Nagy Emese",
        country: "HU",
        postalCode: "1117",
        city: "Budapest",
        line1: "Fehérvári út 24.",
        isDefault: true,
      },
    ]);

    const company = newCustomerOf(
      order({
        billing_address: {
          ...order().billing_address,
          company: "Korall Kft.",
          metadata: { tax_id: "12345678-2-41" },
        },
      }),
    );
    assert.ok(company.ok);
    assert.equal(company.customer.type, "COMPANY");
    assert.equal(company.customer.displayName, "Korall Kft.");
    assert.equal(company.customer.taxNumber, "12345678-2-41");
  });

  it("no billing street means no partner", () => {
    const result = newCustomerOf(
      order({
        billing_address: { ...order().billing_address, address_1: " " },
      }),
    );
    assert.equal(result.ok, false);
  });

  it("an OS partner with another address, name or tax number is not invoiced to", () => {
    const same = {
      name: "nagy  emese",
      taxNumber: null,
      postalCode: "1117",
      city: "Budapest",
      line: "Fehérvári út 24.",
    };
    assert.equal(buyerMismatch(order(), same), null);
    assert.match(
      buyerMismatch(order(), { ...same, line: "Bartók Béla út 1." }) ?? "",
      /cím: „1117 Budapest, Bartók Béla út 1\.” helyett „1117 Budapest, Fehérvári út 24\.”/,
    );
    assert.match(
      buyerMismatch(order(), { ...same, name: "Emese Nagy" }) ?? "",
      /név/,
    );
    assert.match(
      buyerMismatch(order(), { ...same, taxNumber: "12345678-2-41" }) ?? "",
      /adószám/,
    );
  });
});

describe("the language of the customer's mail (d5c6befd, P4)", () => {
  it("is English only when the shop wrote exactly en; everything else is Hungarian", () => {
    assert.equal(orderLanguageOf({ storefront_locale: "en" }), "en");
    for (const metadata of [
      { storefront_locale: "hu" },
      { storefront_locale: "EN" },
      { storefront_locale: " en" },
      { storefront_locale: "de" },
      { storefront_locale: null },
      { storefront_locale: ["en"] },
      { other: "en" },
      {},
      null,
      undefined,
    ])
      assert.equal(orderLanguageOf(metadata), "hu", JSON.stringify(metadata));
  });
});

/*
  A JÓVÁÍRÁSOK A SZÁMLÁN ÉS A DÍJBEKÉRŐN (kártya e62a1a64). MI PIROSÍT: a beváltott pontos rendelésre ismét 422 (a negatív sor hiánya); a
  számla bruttója nem a rendelés végösszege (a vevő által pénzben fizetendő); az alap (`payment`) alak az ÁFA-alapot is csökkenti, vagy az
  `discount` alak NEM csökkenti; az ajándékkártya árengedményként számolódik; ismeretlen jóváírással mégis készül számla; a díjbekérő a
  jóváírást nem viszi; egy jóváírás nélküli rendelés vázlata megváltozik.
*/
describe("a rendelés jóváírásai a számlán", () => {
  const points = (amount: number, count: number | null = amount) => ({
    id: "cl_p",
    amount,
    reference: "loyalty_points",
    reference_id: "cus_1",
    metadata: count === null ? null : { points: count },
  });
  const giftCard = (amount: number) => ({
    id: "cl_g",
    amount,
    reference: "gift_card",
    reference_id: "gc_1",
    metadata: null,
  });
  // 26 840 Ft a tételek és a szállítás, a jóváírás UTÁN a végösszeg
  const withCredit = (credits: ReturnType<typeof points>[], total: number) =>
    order({ credit_lines: credits, total });
  const grossOf = (
    lines: { unitNet: string; quantity: string; vatRatePercent: string }[],
  ) => lines.map((line) => szamlazzLineAmounts({ ...line, currency: "HUF" }));

  it("a beváltott pont `payment` alakban (B, kapcsolható): negatív, 0 százalékos sor, a számla bruttója a fizetendő végösszeg", () => {
    const result = invoiceDraftOf(withCredit([points(400)], 26440), {
      customerId: "c",
      now: NOW,
      loyaltyShape: "payment",
    });
    assert.ok(result.ok, !result.ok ? result.message : "");
    const credit = result.draft.lines.at(-1)!;
    assert.equal(credit.description, "Hűségpontból kifizetve (400 pont)");
    assert.equal(credit.vatRatePercent, "0");
    assert.equal(credit.unitNet, "-400");
    assert.equal(credit.quantity, "1");
    assert.equal(Math.abs(result.difference) < 1, true);
    // az ÁFA-alap a teljes ár marad: a 27 százalékos sorok összege ugyanaz, mint jóváírás nélkül
    const without = invoiceDraftOf(order(), { customerId: "c", now: NOW });
    assert.ok(without.ok);
    assert.deepEqual(
      result.draft.lines.slice(0, -1),
      without.draft.lines,
      "a tételsorok nem változnak",
    );
  });

  it("alapból (A, Balázs döntése) a pont az ÁFA-kulcsok szerint, a bruttó arányában oszlik meg, negatív „Hűségpont kedvezmény” sorban: az ÁFA-alap is csökken", () => {
    const result = invoiceDraftOf(withCredit([points(400)], 26440), {
      customerId: "c",
      now: NOW,
    });
    assert.ok(result.ok, !result.ok ? result.message : "");
    const credit = result.draft.lines.slice(-1)[0]!;
    assert.equal(credit.description, "Hűségpont kedvezmény (400 pont)");
    assert.equal(credit.vatRatePercent, "27");
    assert.match(credit.unitNet, /^-/);
    assert.equal(Math.abs(result.difference) < 1, true);
    // a kedvezmény-sor nettója a bruttó 400 Ft-ból számolt, nem 400
    const [amounts] = grossOf([{ ...credit, unitNet: credit.unitNet }]);
    assert.ok(amounts && amounts.ok);
    assert.equal(Math.round(Number(amounts.grossAmount)), -400);
    assert.notEqual(credit.unitNet, "-400");
  });

  it("`discount` alakban több ÁFA-kulcs: a pont kulcsonként oszlik, és a bruttók összege a pont", () => {
    const base = order();
    const mixed = order({
      items: [
        { ...base.items[0]!, total: 10000, tax_lines: rate(27) },
        { ...base.items[1]!, total: 5000, tax_lines: rate(5) },
      ],
      shipping_methods: [],
      credit_lines: [points(300)],
      total: 14700,
    });
    const result = invoiceDraftOf(mixed, {
      customerId: "c",
      now: NOW,
      loyaltyShape: "discount",
    });
    assert.ok(result.ok, !result.ok ? result.message : "");
    const credits = result.draft.lines.filter((line) =>
      line.description.startsWith("Hűségpont kedvezmény"),
    );
    assert.deepEqual(
      credits.map((line) => line.vatRatePercent),
      ["5", "27"],
    );
    assert.deepEqual(
      credits.map((line) => line.description),
      [
        "Hűségpont kedvezmény (300 pont, 5% ÁFA)",
        "Hűségpont kedvezmény (300 pont, 27% ÁFA)",
      ],
    );
    const gross = grossOf(credits).reduce(
      (sum, amounts) => sum + (amounts.ok ? Number(amounts.grossAmount) : 0),
      0,
    );
    assert.equal(Math.round(gross), -300);
  });

  // the order got cheaper and the shop gave back what the points no longer needed (card b5677bad): a negative line of the same customer
  it("points written back: the invoice is the one of the points still paid, in both shapes and with two VAT rates", () => {
    const back = (amount: number) => ({
      ...points(-amount, null),
      id: "cl_back",
      metadata: { created_in_version: 2 } as never,
    });
    const base = order();
    const twoRates = {
      items: [
        { ...base.items[0]!, total: 10000, tax_lines: rate(27) },
        { ...base.items[1]!, total: 5000, tax_lines: rate(5) },
      ],
      shipping_methods: [],
    };
    for (const loyaltyShape of ["payment", "discount"] as const)
      for (const [goods, total] of [
        [{}, 26440],
        [twoRates, 14600],
      ] as const) {
        const linesOf = (credit_lines: ReturnType<typeof points>[]) => {
          const result = invoiceDraftOf(
            order({ ...goods, credit_lines, total }),
            { customerId: "c", now: NOW, loyaltyShape },
          );
          assert.ok(result.ok, !result.ok ? result.message : "");
          assert.equal(Math.abs(result.difference) < 1, true);
          return result.draft.lines;
        };
        const lines = linesOf([points(1000), back(600)]);
        assert.deepEqual(lines, linesOf([points(400)]));
        assert.match(lines.at(-1)!.description, /400 pont/);
      }
  });

  it("points that all went back leave no line on the invoice", () => {
    const input = { customerId: "c", now: NOW };
    const result = invoiceDraftOf(
      order({
        credit_lines: [points(1000), { ...points(-1000, null), id: "cl_back" }],
      }),
      input,
    );
    const without = invoiceDraftOf(order(), input);
    assert.ok(result.ok && without.ok);
    assert.deepEqual(result.draft.lines, without.draft.lines);
  });

  it("az ajándékkártya mindig fizetés (0 százalékos sor), a kapcsoló nem érinti", () => {
    for (const loyaltyShape of ["payment", "discount"] as const) {
      const result = invoiceDraftOf(
        order({ credit_lines: [giftCard(5000)], total: 21840 }),
        { customerId: "c", now: NOW, loyaltyShape },
      );
      assert.ok(result.ok, !result.ok ? result.message : "");
      const credit = result.draft.lines.at(-1)!;
      assert.equal(credit.description, "Ajándékkártyával kifizetve");
      assert.equal(credit.vatRatePercent, "0");
      assert.equal(credit.unitNet, "-5000");
    }
  });

  it("pont és ajándékkártya együtt: két sor, a bruttó a végösszeg", () => {
    const result = invoiceDraftOf(
      order({ credit_lines: [points(400), giftCard(5000)], total: 21440 }),
      { customerId: "c", now: NOW },
    );
    assert.ok(result.ok, !result.ok ? result.message : "");
    assert.deepEqual(
      result.draft.lines.slice(-2).map((line) => line.description),
      ["Hűségpont kedvezmény (400 pont)", "Ajándékkártyával kifizetve"],
    );
  });

  it("ha a sor nem mondja a pontok számát, a leírás csak a Hűségpont, és a számla ettől még elkészül", () => {
    const result = invoiceDraftOf(
      order({ credit_lines: [points(400, null)], total: 26440 }),
      { customerId: "c", now: NOW },
    );
    assert.ok(result.ok);
    assert.equal(
      result.draft.lines.at(-1)!.description,
      "Hűségpont kedvezmény",
    );
  });

  it("ismeretlen hivatkozású jóváírásra NEM készül számla, és az üzenet megnevezi", () => {
    const result = invoiceDraftOf(
      order({
        credit_lines: [
          {
            id: "cl_x",
            amount: 100,
            reference: "valami_mas",
            reference_id: null,
            metadata: null,
          },
        ],
        total: 26740,
      }),
      { customerId: "c", now: NOW },
    );
    assert.equal(result.ok, false);
    assert.match(
      !result.ok ? result.message : "",
      /ismeretlen jóváírás.*valami_mas/,
    );
  });

  it("a jóváírás összege nem egyezik a végösszeggel: továbbra is 422-es üzenet (a sor nem takar el hibát)", () => {
    const result = invoiceDraftOf(withCredit([points(400)], 26000), {
      customerId: "c",
      now: NOW,
    });
    assert.equal(result.ok, false);
    assert.match(
      !result.ok ? result.message : "",
      /nem adják ki a rendelés végösszegét/,
    );
  });

  it("jóváírás nélkül a vázlat pontosan a régi (nincs új sor)", () => {
    const result = invoiceDraftOf(order(), { customerId: "c", now: NOW });
    assert.ok(result.ok);
    assert.equal(
      result.draft.lines.some((line) => line.vatRatePercent === "0"),
      false,
    );
  });

  // L5 (c37ea343): the issue no longer fills an empty unit, so the credit lines say "db" themselves, in both shapes
  it("a jóváírás sorai maguk mondják az egységet (db), mindkét alakban", () => {
    for (const loyaltyShape of ["discount", "payment"] as const) {
      const result = invoiceDraftOf(withCredit([points(400)], 26440), {
        customerId: "c",
        now: NOW,
        loyaltyShape,
      });
      assert.ok(result.ok, !result.ok ? result.message : "");
      const credits = result.draft.lines.filter((line) =>
        line.unitNet.startsWith("-"),
      );
      assert.ok(credits.length > 0, loyaltyShape);
      assert.ok(
        credits.every((line) => line.unit === "db"),
        loyaltyShape,
      );
    }
  });

  it("a díjbekérő is viszi a jóváírást: a fizetendő összeg a végösszeg", () => {
    const result = proformaDraftOf(withCredit([points(400)], 26440), {
      customerId: "c",
      now: NOW,
    });
    assert.ok(result.ok, !result.ok ? result.message : "");
    assert.equal(result.draft.documentType, "PROFORMA");
    assert.equal(
      result.draft.lines.at(-1)!.description,
      "Hűségpont kedvezmény (400 pont)",
    );
  });
});

/*
  AZ ELŐLEG-DÍJBEKÉRŐ (kártya d31a66a3, 2a). MI PIROSÍT: a sorok bruttója nem pontosan a beírt előleg (a banki párosítás erre az
  összegre vár); a kulcsok aránya nem a rendelésé; a százalék nem a végösszegből számol; a végösszegnyi vagy nagyobb "előleg"
  átmegy; egy jóváírásos (fizetőeszközként vett pont) rendelésre nem készül előleg.
*/
describe("the advance proforma", () => {
  // the proforma's total as the shop's invoicing writes it: each line rounded to the forint (`szamlazzDocumentTotals`)
  const totalOf = (
    lines: { quantity: string; unitNet: string; vatRatePercent: string }[],
  ) =>
    Number(
      szamlazzDocumentTotals(
        lines.map((line) => {
          const amounts = szamlazzLineAmounts({ ...line, currency: "HUF" });
          assert.ok(amounts.ok);
          return amounts;
        }),
        "HUF",
      ).grossAmount,
    );
  const mixed = () =>
    order({
      items: order().items.map((item) =>
        item.id === "i2" ? { ...item, tax_lines: rate(5) } : item,
      ),
    });

  it("a percentage of the total, split over the VAT rates as the order's goods: the lines add up to exactly the advance", () => {
    const result = advanceProformaDraftOf(mixed(), {
      customerId: "c",
      now: NOW,
      advance: { percent: "30" },
    });
    assert.ok(result.ok, !result.ok ? result.message : "");
    assert.equal(result.draft.documentType, "PROFORMA");
    assert.equal(result.draft.paymentMethod, "Átutalás");
    // 30% of 26 840 is 8052: 27% carries 20 840 of the goods, 5% carries 6000 (the forint left goes to the larger rate)
    assert.deepEqual(
      result.draft.lines.map((line) => [
        line.vatRatePercent,
        totalOf([line]),
        line.description,
      ]),
      [
        ["27", 6252, "Előleg: webshop rendelés #38"],
        ["5", 1800, "Előleg: webshop rendelés #38"],
      ],
    );
    assert.equal(totalOf(result.draft.lines), 8052);

    // a split that leaves a forint: 10 001 gives 7765,18 and 2235,69, the floors add up to 10 000, the forint left goes to 27%
    const odd = advanceProformaDraftOf(mixed(), {
      customerId: "c",
      now: NOW,
      advance: { amount: "10001" },
    });
    assert.ok(odd.ok, !odd.ok ? odd.message : "");
    assert.deepEqual(
      odd.draft.lines.map((line) => [line.vatRatePercent, totalOf([line])]),
      [
        ["27", 7766],
        ["5", 2235],
      ],
    );
  });

  // card 2c5fbfb5: the mark is the document's own tag, set and cleared with the others kept
  it("the advance mark is set and cleared on the document's tags, the other tags kept", () => {
    assert.deepEqual(tagsWithAdvance([], true), [WEBSHOP_ADVANCE_TAG]);
    assert.deepEqual(tagsWithAdvance(["mas"], true), [
      "mas",
      WEBSHOP_ADVANCE_TAG,
    ]);
    assert.deepEqual(tagsWithAdvance(["mas", WEBSHOP_ADVANCE_TAG], true), [
      "mas",
      WEBSHOP_ADVANCE_TAG,
    ]);
    assert.deepEqual(tagsWithAdvance(["mas", WEBSHOP_ADVANCE_TAG], false), [
      "mas",
    ]);
  });

  it("an amount in forints, on a one-rate order: one line, exactly that amount", () => {
    const result = advanceProformaDraftOf(order(), {
      customerId: "c",
      now: NOW,
      advance: { amount: "10 000" },
    });
    assert.ok(result.ok, !result.ok ? result.message : "");
    assert.equal(result.draft.lines.length, 1);
    assert.equal(totalOf(result.draft.lines), 10000);
  });

  it("an order with points taken as a payment: the advance splits over the goods' rates, and is exact", () => {
    const result = advanceProformaDraftOf(
      order({
        credit_lines: [
          {
            id: "cl_p",
            amount: 400,
            reference: "loyalty_points",
            reference_id: "cus_1",
            metadata: { points: 400 },
          },
        ],
        total: 26440,
      }),
      {
        customerId: "c",
        now: NOW,
        loyaltyShape: "payment",
        advance: { amount: "5000" },
      },
    );
    assert.ok(result.ok, !result.ok ? result.message : "");
    assert.deepEqual(
      result.draft.lines.map((line) => line.vatRatePercent),
      ["27"],
    );
    assert.equal(totalOf(result.draft.lines), 5000);
  });

  it("refuses what is no advance: the total or more, zero, not a number, a fraction of a forint, another currency", () => {
    const refused: [
      Parameters<typeof advanceProformaDraftOf>[1]["advance"],
      RegExp,
      MedusaOrderDetailRow?,
    ][] = [
      [{ amount: "26840" }, /nem lehet a rendelés végösszege/],
      [{ amount: "30000" }, /nem lehet a rendelés végösszege/],
      [{ percent: "100" }, /100-nál kisebb/],
      [{ percent: "0" }, /0-nál nagyobb/],
      [{ percent: "harminc" }, /0-nál nagyobb/],
      [{ amount: "0" }, /egész forint/],
      [{ amount: "1200.5" }, /egész forint/],
      [{ amount: "" }, /egész forint/],
      [{ amount: "1000" }, /csak forintos/, order({ currency_code: "eur" })],
    ];
    for (const [advance, message, source] of refused) {
      const result = advanceProformaDraftOf(source ?? order(), {
        customerId: "c",
        now: NOW,
        advance,
      });
      assert.equal(result.ok, false, JSON.stringify(advance));
      assert.match(!result.ok ? result.message : "", message);
    }
  });
});

// barracuda N3a: the cancelled order, whichever way the shop cancelled it
describe("a cancelled webshop order", () => {
  it("is Medusa's canceled, or the unsuccessful close; any other state is not", () => {
    assert.equal(
      cancelledOrderOf({ status: "canceled" }, "confirmed"),
      "canceled",
    );
    assert.equal(
      cancelledOrderOf({ status: "pending" }, "closed_unsuccessfully"),
      "closed_unsuccessfully",
    );
    for (const [status, business] of [
      ["pending", "confirmed"],
      ["completed", "closed"],
      [undefined, undefined],
    ] as const)
      assert.equal(cancelledOrderOf({ status }, business), null);
  });

  it("the order is read with Medusa's own state", () => {
    assert.ok(ORDER_DETAIL_FIELDS.split(",").includes("status"));
  });

  // without these the invoice line silently names a default variant's stale name again (d39c4bd0)
  it("the order is read with the product's options, to tell a default variant", () => {
    const fields = ORDER_DETAIL_FIELDS.split(",");
    assert.ok(fields.includes("items.variant.product.options.title"));
    assert.ok(fields.includes("items.variant.product.options.values.value"));
  });
});

/*
  A KÁRTYA ELADÁSA (kártya fc2b3d19, S5; az A változat, acrobot 72148). MI PIROSÍT: a kártya eladása rendes számla lesz az
  előlegszámla helyett; a vázlat azonosítója nem a rendelésé (két bizonylat jöhetne egy rendelésre); a sor nem mondja, hogy előleg;
  a vegyes rendelésre mégis készül vázlat; egy áru-rendelés alakja megváltozik.
*/
describe("ajándékkártya eladása (S5)", () => {
  const card = (over: Record<string, unknown> = {}) => ({
    id: "gc1",
    title: "Ajándékkártya",
    product_title: "Ajándékkártya",
    variant_title: null,
    variant_sku: null,
    quantity: 1,
    unit_price: 5000,
    is_tax_inclusive: true,
    total: 5000,
    metadata: { acropora_line_item_kind: "gift_card" },
    tax_lines: rate(27),
    ...over,
  });
  // the stage order #175 (acrobot 72065): one card, 5 000 Ft, 27%, paid by Stripe
  // captured 2026-10-03 22:30 UTC: already 10-04 in Budapest, two days before NOW (10-05 23:30 Budapest)
  const CAPTURED_AT = "2026-10-03T22:30:00.000Z";
  const cardOrder = (
    items = [card()],
    capturedAt: string | null = CAPTURED_AT,
  ) =>
    order({
      id: "order_175",
      display_id: 175,
      total: 5000,
      subtotal: 5000,
      shipping_total: 0,
      items: items as MedusaOrderDetailRow["items"],
      shipping_methods: [],
      payment_collections: [
        {
          status: "captured",
          amount: 5000,
          authorized_amount: 5000,
          captured_amount: 5000,
          refunded_amount: 0,
          payments: [
            {
              id: "pay_s",
              provider_id: "pp_stripe_stripe",
              data: null,
              captured_at: capturedAt,
            },
          ],
        },
      ],
    });

  it("a kártya-rendelés eladás, az áru-rendelés nem, a kettő keverve vegyes", () => {
    assert.equal(giftCardSaleOf(cardOrder()), "sale");
    assert.equal(giftCardSaleOf(order()), "none");
    assert.equal(
      giftCardSaleOf({
        items: [
          ...(order().items ?? []),
          card(),
        ] as MedusaOrderDetailRow["items"],
      }),
      "mixed",
    );
    assert.equal(giftCardSaleOf({ items: [] }), "none");
  });

  it("az előleg-alakban előlegszámla a rendelés saját azonosítóján, 27%, előleg-sorral", () => {
    const result = invoiceDraftOf(cardOrder(), {
      customerId: "c1",
      now: NOW,
      giftCardShape: "advance",
    });
    assert.ok(result.ok, result.ok ? "" : result.message);
    assert.equal(result.draft.documentType, "ADVANCE_INVOICE");
    assert.equal(result.draft.id, "webshop-order_175");
    assert.deepEqual(
      result.draft.lines.map((line) => [line.description, line.vatRatePercent]),
      [["Előleg: Ajándékkártya (egycélú utalvány)", "27"]],
    );
    assert.equal(grossOf(result.draft.lines), 5000);
  });

  it("a teljesítés és a határidő a pénz levonásának budapesti napja, nem a kiállításé (barracuda, #3489)", () => {
    const result = invoiceDraftOf(cardOrder(), { customerId: "c1", now: NOW });
    assert.ok(result.ok);
    assert.equal(result.draft.fulfillmentDate, "2026-10-04");
    assert.equal(result.draft.dueDate, "2026-10-04");
  });

  it("levonás nélkül nincs bizonylat, és a mondat megmondja, mire vár", () => {
    const result = invoiceDraftOf(cardOrder([card()], null), {
      customerId: "c1",
      now: NOW,
    });
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /még nem vonták le/);
  });

  it("egy áru-rendelés napja változatlanul a kiállításé, akkor is, ha a fizetésen capture-idő áll", () => {
    const goods = order({
      payment_collections: [
        {
          status: "captured",
          amount: 26840,
          authorized_amount: 26840,
          captured_amount: 26840,
          refunded_amount: 0,
          payments: [
            {
              id: "pay_g",
              provider_id: "pp_stripe_stripe",
              data: null,
              captured_at: CAPTURED_AT,
            },
          ],
        },
      ],
    });
    const result = invoiceDraftOf(goods, { customerId: "c1", now: NOW });
    assert.ok(result.ok, result.ok ? "" : result.message);
    assert.equal(result.draft.fulfillmentDate, "2026-10-05");
  });

  it("az alapértelmezett alak az előleg", () => {
    const result = invoiceDraftOf(cardOrder(), { customerId: "c1", now: NOW });
    assert.ok(result.ok);
    assert.equal(result.draft.documentType, "ADVANCE_INVOICE");
  });

  it("az utalvány-alakban rendes számla, a sor a webshop neve", () => {
    const result = invoiceDraftOf(cardOrder(), {
      customerId: "c1",
      now: NOW,
      giftCardShape: "voucher",
    });
    assert.ok(result.ok);
    assert.equal(result.draft.documentType, "INVOICE");
    assert.equal(result.draft.lines[0]!.description, "Ajándékkártya");
  });

  it("a vegyes rendelésre nem készül vázlat, és a mondat megmondja, miért", () => {
    const mixed = cardOrder([card(), ...(order().items ?? [])] as never);
    const result = invoiceDraftOf(mixed, { customerId: "c1", now: NOW });
    assert.equal(result.ok, false);
    assert.match(
      result.ok ? "" : result.message,
      /ajándékkártya és áru is áll/,
    );
  });

  it("ÁFA-kulcs nélküli kártya-sor: a megnevezett hiba áll, a tétel nevével", () => {
    const result = invoiceDraftOf(cardOrder([card({ tax_lines: [] })]), {
      customerId: "c1",
      now: NOW,
    });
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /„Ajándékkártya”/);
  });

  it("egy áru-rendelés változatlanul rendes számla, előleg-szó nélkül", () => {
    const result = invoiceDraftOf(order(), {
      customerId: "c1",
      now: NOW,
      giftCardShape: "advance",
    });
    assert.ok(result.ok);
    assert.equal(result.draft.documentType, "INVOICE");
    assert.ok(
      result.draft.lines.every(
        (line) => !line.description.startsWith("Előleg"),
      ),
    );
  });
});

/*
  A KÁRTYA BEVÁLTÁSA A SZÁMLÁN (kártya fc2b3d19, S5 2. PR). MI PIROSÍT: a levonás nem az eladás kulcsán áll, vagy a bruttója nem a
  beváltott összeg; a számla bruttója nem a pénzben fizetett rész; egy más kulcsú tétel mellett mégis levon; az eladásnál többet vonna
  le; a kártya nélküli jóváírásra mégis készül vázlat; a régi (díjbekérő) út megváltozik.
*/
describe("ajándékkártya beváltása (S5)", () => {
  const credited = (over: Partial<MedusaOrderDetailRow> = {}) =>
    order({
      total: 21840,
      credit_lines: [
        {
          id: "cl_1",
          amount: 5000,
          reference: "gift_card",
          reference_id: "gcard_1",
          metadata: null,
        },
      ],
      ...over,
    });
  const deduction = {
    documentNumber: "E-ELO-175",
    rate: 27,
    saleGross: 5000,
    redeemedTotal: 5000,
    last4: "9Q71",
  };
  const draft = (
    o: MedusaOrderDetailRow,
    deductions: Map<string, typeof deduction | null>,
    giftCardShape?: "advance" | "voucher",
  ) =>
    invoiceDraftOf(o, {
      customerId: "c1",
      now: NOW,
      giftCardDeductions: deductions,
      ...(giftCardShape ? { giftCardShape } : {}),
    });

  it("a beváltott rész negatív 27%-os sor az eladás bizonylatának számával, a számla a pénzben fizetett rész", () => {
    const result = draft(credited(), new Map([["cl_1", deduction]]));
    assert.ok(result.ok, result.ok ? "" : result.message);
    const last = result.draft.lines.at(-1)!;
    assert.equal(
      last.description,
      "Levont előleg: E-ELO-175 (ajándékkártya …9Q71)",
    );
    assert.equal(last.vatRatePercent, "27");
    assert.ok(last.unitNet.startsWith("-"));
    assert.equal(grossOf([last]), -5000);
    assert.equal(grossOf(result.draft.lines), 21840);
  });

  it("az utalvány-alakban ugyanaz a sor, a másik szöveggel", () => {
    const result = draft(credited(), new Map([["cl_1", deduction]]), "voucher");
    assert.ok(result.ok);
    assert.equal(
      result.draft.lines.at(-1)!.description,
      "Ajándékkártyával fizetve: …9Q71 (ÁFA az eladáskor elszámolva, E-ELO-175)",
    );
  });

  it("egy OS-ből kiadott kártya (null) a régi 0%-os fizetési sor marad", () => {
    const result = draft(credited(), new Map([["cl_1", null]]));
    assert.ok(result.ok);
    const last = result.draft.lines.at(-1)!;
    assert.equal(last.description, "Ajándékkártyával kifizetve");
    assert.equal(last.vatRatePercent, "0");
  });

  it("levonás-térkép nélkül (díjbekérő) a régi sor marad", () => {
    const result = invoiceDraftOf(credited(), { customerId: "c1", now: NOW });
    assert.ok(result.ok);
    assert.equal(
      result.draft.lines.at(-1)!.description,
      "Ajándékkártyával kifizetve",
    );
  });

  it("a térképben nem szereplő kártyás jóváírásra nincs vázlat", () => {
    const result = draft(credited(), new Map());
    assert.equal(result.ok, false);
    assert.match(
      result.ok ? "" : result.message,
      /nem tudjuk, melyik kártyáról/,
    );
  });

  it("más kulcsú tétel mellett nincs levonás, a mondat megnevezi a két kulcsot", () => {
    const items = (order().items ?? []).map((item, index) =>
      index === 0 ? { ...item, tax_lines: rate(5) } : item,
    );
    const result = draft(credited({ items }), new Map([["cl_1", deduction]]));
    assert.equal(result.ok, false);
    assert.match(
      result.ok ? "" : result.message,
      /27% ÁFA-val kelt el.*5%-os tétel/,
    );
  });

  it("az eladásnál többet nem von le, és a webshop túlfogyását sem engedi", () => {
    const tooMuch = draft(
      credited(),
      new Map([["cl_1", { ...deduction, saleGross: 4000 }]]),
    );
    assert.equal(tooMuch.ok, false);
    assert.match(
      tooMuch.ok ? "" : tooMuch.message,
      /több, mint amennyiért eladtuk/,
    );
    const overUsed = draft(
      credited(),
      new Map([["cl_1", { ...deduction, redeemedTotal: 6000 }]]),
    );
    assert.equal(overUsed.ok, false);
    assert.match(
      overUsed.ok ? "" : overUsed.message,
      /6000 HUF értékben fogyott/,
    );
  });
});

/*
  AZ ÜRES PARTNER-MEZŐ HIÁNYZÓ ADAT (75969-75971). MI PIROSÍT: egy meglévő cím vagy adószám felülíródna; az üres cím vagy adószám nem
  töltődik; egy hiányzó rendelés-cím mellett is kitöltés készül.
*/
/*
  THE SURPLUS WRITTEN BACK TO THE CARD (card d305e78a): 27 340 on the card, 500 back, the order costs 26 840. MI PIROSÍT: the
  negative line is ignored, so the lines do not add up to the total and no invoice is made.
*/
describe("an order whose card surplus went back", () => {
  it("is invoiced with what the card really paid", () => {
    const result = invoiceDraftOf(
      order({
        total: 0,
        credit_lines: [27340, -500].map((amount, index) => ({
          id: `cl_${index}`,
          amount,
          reference: "gift_card",
          reference_id: "gcard_1",
          metadata: null,
        })),
        payment_collections: [],
      }),
      { customerId: "c1", now: NOW },
    );
    assert.ok(result.ok, result.ok ? "" : result.message);
    assert.equal(grossOf(result.draft.lines), 0);
    assert.equal(result.draft.paymentMethod, "Ajándékkártya");
  });
});

describe("missingBuyerFill", () => {
  const company = order({
    billing_address: {
      first_name: "Anna",
      last_name: "Kiss",
      company: "Kitalált Kft.",
      address_1: "Fő utca 1.",
      city: "Budapest",
      postal_code: "1011",
      country_code: "hu",
      metadata: { tax_id: "12345678-2-42" },
    },
  });
  const empty = { taxNumber: null, postalCode: null, city: null, line: null };
  it("fills the empty address and tax number from the order", () => {
    const fill = missingBuyerFill(company, empty);
    assert.equal(fill?.address?.postalCode, "1011");
    assert.equal(fill?.address?.line1, "Fő utca 1.");
    assert.equal(fill?.taxNumber, "12345678-2-42");
    assert.equal(
      missingBuyerFill(company, {
        ...empty,
        postalCode: " ",
        city: "",
        line: "",
      })?.address?.city,
      "Budapest",
    );
  });
  it("leaves what the partner has, and fills nothing without an order address", () => {
    assert.equal(
      missingBuyerFill(company, {
        taxNumber: "99999999-2-41",
        postalCode: "1106",
        city: "Budapest",
        line: "Pesti Gábor utca 35",
      }),
      null,
    );
    assert.equal(
      missingBuyerFill(company, { ...empty, taxNumber: "99999999-2-41" })
        ?.taxNumber,
      undefined,
    );
    assert.equal(
      missingBuyerFill(
        order({ billing_address: null, shipping_address: null }),
        empty,
      ),
      null,
    );
  });
});

// card 24a40d20: the goods lines name their OS product (the invoice takes them from stock); nothing else does
describe("invoiceDraftOf: the stock's products", () => {
  const stockProducts = new Map([
    ["RSP-20", { productId: "p1", variantId: "v1" }],
    ["CF-100", { productId: "p2", variantId: "v2" }],
  ]);
  const productsOf = (input: Parameters<typeof invoiceDraftOf>[1]) => {
    const result = invoiceDraftOf(order(), input);
    assert.ok(result.ok);
    return result.draft.lines.map((line) => [
      line.productId,
      line.variantId ?? null,
    ]);
  };
  const base = { customerId: "c1", now: new Date("2026-10-05T12:00:00Z") };

  it("goods lines get product and variant; the fee and the shipping none", () => {
    assert.deepEqual(productsOf({ ...base, stockProducts }), [
      ["p1", "v1"],
      ["p2", "v2"],
      [null, null],
      [null, null],
    ]);
  });

  it("without the map (switch off) no line names a product", () => {
    assert.ok(productsOf(base).every(([product]) => product === null));
  });

  // card 551c792e, 2. What turns it red: the line named by hand is warned about as goods missing from stock, or is missing from the invoice.
  it("a line named by hand stands on the invoice with its own name and price, and is no stock", () => {
    const base = order();
    const withCustom = order({
      total: base.total + 5000,
      items: [
        ...base.items,
        {
          id: "i9",
          title: "Egyedi üvegvágás",
          product_title: null,
          variant_title: null,
          variant_sku: null,
          quantity: 2,
          unit_price: 2500,
          is_tax_inclusive: true,
          total: 5000,
          metadata: { acropora_line_item_kind: "custom", request_id: "r1" },
          tax_lines: rate(27),
        },
      ],
    });
    assert.deepEqual(goodsOf(withCustom), goodsOf(base));
    const result = invoiceDraftOf(withCustom, {
      customerId: "cust_1",
      now: NOW,
    });
    assert.ok(result.ok);
    assert.equal(grossOf(result.draft.lines), 31840);
    const line = result.draft.lines.find(
      ({ description }) => description === "Egyedi üvegvágás",
    );
    assert.deepEqual(
      [line?.quantity, line?.vatRatePercent, line?.comment ?? null],
      ["2", "27", null],
    );
    const shown = linesOf(withCustom.items).lines;
    assert.deepEqual(
      shown.map((row) => [row.sku, row.custom]),
      [
        ["RSP-20", undefined],
        ["CF-100", undefined],
        [null, true],
      ],
    );
  });

  it("goodsOf leaves out the fee line", () => {
    assert.deepEqual(
      goodsOf(order()).map((line) => [line.sku, line.quantity]),
      [
        ["RSP-20", 1],
        ["CF-100", 2],
      ],
    );
  });
});

/*
  A TELJESEN FEDEZETT RENDELÉS SZÁMLÁJA (kártya 50df4bfe; a teszt #332 alakja). MI PIROSÍT: a mód „Átutalás”, a határidő a
  kiállítás utáni nyolcadik nap; a pont vagy a kupon fedezte rendelés utalást vár; a pultnál fizetősön módot kell választani; a
  részben fedezett, a pénzt tartó, a lemondott vagy ismeretlen jóváírású rendelés is így megy ki.
*/
describe("the invoice of an order with nothing left to pay", () => {
  const credit = (reference: string, amount: number) => ({
    id: "cl_1",
    amount,
    reference,
    reference_id: null,
    metadata: null,
  });
  const collection = (over: Record<string, unknown> = {}) =>
    [
      {
        status: "not_paid",
        amount: 0,
        authorized_amount: 0,
        captured_amount: 0,
        refunded_amount: 0,
        payments: [],
        ...over,
      },
    ] as unknown as MedusaOrderDetailRow["payment_collections"];
  const covered = (over: Partial<MedusaOrderDetailRow> = {}) =>
    order({
      total: 0,
      credit_lines: [credit("gift_card", 26840)],
      payment_collections: [],
      ...over,
    });
  const draftOf = (o: MedusaOrderDetailRow) => {
    const result = invoiceDraftOf(o, { customerId: "c1", now: NOW });
    assert.ok(result.ok, result.ok ? "" : result.message);
    return result.draft;
  };

  it("names the gift card, is due on its issue day and comes to 0", () => {
    const draft = draftOf(covered());
    assert.equal(draft.paymentMethod, "Ajándékkártya");
    assert.equal(draft.dueDate, "2026-10-05");
    assert.equal(grossOf(draft.lines), 0);
  });

  it("covered by points or a coupon alone, it is cash on the same day", () => {
    const points = draftOf(
      covered({ credit_lines: [credit("loyalty_points", 26840)] }),
    );
    assert.deepEqual(
      [points.paymentMethod, points.dueDate],
      ["Készpénz", "2026-10-05"],
    );
    const coupon = draftOf(
      covered({
        credit_lines: [],
        discount_total: 26840,
        items: order().items.map((item) => ({ ...item, total: 0 })),
        shipping_methods: [],
      }),
    );
    assert.deepEqual(
      [coupon.paymentMethod, coupon.dueDate],
      ["Készpénz", "2026-10-05"],
    );
  });

  it("offers no choice of payment at the till", () => {
    const atStore = collection({
      payments: [{ id: "p", provider_id: "pp_system_default", data: null }],
    });
    assert.equal(
      invoicePaymentMethodChoices(covered({ payment_collections: atStore })),
      null,
    );
    assert.ok(
      invoicePaymentMethodChoices(order({ payment_collections: atStore })),
    );
  });

  it("is not one when money is on it, it is cancelled, partly covered or carries an unknown credit", () => {
    for (const over of [
      { total: 500 },
      { status: "canceled" },
      { credit_lines: [credit("mystery", 26840)] },
      { credit_lines: [] },
      { payment_collections: collection({ captured_amount: 100 }) },
      { payment_collections: collection({ authorized_amount: 100 }) },
      { total: null as unknown as number },
    ])
      assert.equal(nothingToPayOf(covered(over)), null, JSON.stringify(over));
    // an amount only asked for is no money
    assert.deepEqual(
      nothingToPayOf(
        covered({ payment_collections: collection({ amount: 26840 }) }),
      ),
      { giftCard: true },
    );
  });
});

/*
  MORE CREDIT THAN THE ORDER (card d305e78a; on the test shop, order #333: items 11 500, gift card 12 000, total -500). MI PIROSÍT:
  a negative total makes a draft (the invoice, the proforma), or a fully covered order (0, or Medusa's dust) stops being invoiceable.
*/
describe("an order with more credit than it costs", () => {
  const overCovered = (total: number) =>
    order({
      total,
      credit_lines: [
        {
          id: "cl_1",
          amount: 26840 - total,
          reference: "gift_card",
          reference_id: null,
          metadata: null,
        },
      ],
      payment_collections: [],
    });

  it("makes neither an invoice nor a proforma, and says why", () => {
    for (const build of [invoiceDraftOf, proformaDraftOf]) {
      const result = build(overCovered(-500), { customerId: "c1", now: NOW });
      assert.ok(!result.ok);
      assert.match(result.message, /végösszege negatív \(-500 Ft\)/);
    }
  });

  it("still invoices a total of 0 and the dust below it", () => {
    for (const total of [0, -6.1e-21]) {
      const result = invoiceDraftOf(overCovered(total), {
        customerId: "c1",
        now: NOW,
      });
      assert.ok(result.ok, result.ok ? "" : result.message);
    }
  });
});

// acrobot 81681. MI PIROSÍT: a soha ki nem fizetett rendelésen is visszatérítést állító mondat jön vissza
describe("the sentence of a cancelled order", () => {
  it("says what does not happen, and what to do only if money came", () => {
    assert.equal(
      cancelledOrderRefusal("canceled", "számla nem állítható ki"),
      "A rendelés le van mondva a webshopban: számla nem állítható ki. Ha már érkezett rá pénz, azt kézzel kell visszautalni.",
    );
  });
});
