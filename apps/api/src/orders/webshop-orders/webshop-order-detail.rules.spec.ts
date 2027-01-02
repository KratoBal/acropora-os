import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  MedusaOrderBusinessStatus,
  MedusaOrderDetailRow,
} from "../../integrations/medusa/medusa-admin.client.js";
import {
  addressOf,
  historyOf,
  linesOf,
  manualRefundOf,
  offeredNextStatuses,
  outstandingCapturedOf,
  paymentOf,
  shippingOf,
  stepsOf,
  TRANSFER_INVOICE_STEP,
  TRANSFER_PARCEL_WAIT,
  toDetail,
  transferSwitchOf,
  balanceDueOf,
} from "./webshop-order-detail.rules.js";
import { NO_FACTS } from "./webshop-orders.rules.js";
import { pointEditOf } from "./webshop-order-address.rules.js";

/*
  A WEBSHOP RENDELÉS ADATLAPJA. MI PIROSÍT: a Stripe `client_secret` vagy a
  PaymentIntent bármely más mezője kijut az OS válaszába; az utánvét díjsora
  termékként áll a tételek között, vagy a részösszegbe számít; a csomag lépés
  számla nélkül nem mondja, hogy „Előbb állítsd ki a számlát”; a bolti
  átvételnek csomag lépése van; a sikertelen rendelésnek van jelenlegi
  lépése; a GLS pont Foxpostnak látszik.
*/
const NOW = new Date("2026-10-05T12:00:00.000Z");
const SECRET = "pi_3QX_secret_ZZZ";

const order = (
  over: Partial<MedusaOrderDetailRow> = {},
): MedusaOrderDetailRow => ({
  id: "order_38",
  display_id: 38,
  created_at: "2026-10-05T11:21:00.000Z",
  email: "emese@example.hu",
  currency_code: "huf",
  customer_id: "cus_1",
  metadata: { acropora_pickup_order_id: "order_39" },
  total: 26390,
  subtotal: 26390,
  discount_total: 0,
  shipping_total: 1490,
  shipping_address: {
    first_name: "Emese",
    last_name: "Nagy",
    address_1: "Október huszonharmadika u. 8–10.",
    city: "Budapest",
    postal_code: "1117",
    country_code: "hu",
    phone: "+36 30 555 0137",
  },
  billing_address: {
    first_name: "Emese",
    last_name: "Nagy",
    address_1: "Fehérvári út 24.",
    city: "Budapest",
    postal_code: "1117",
    country_code: "hu",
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
      metadata: {
        acropora_line_item_kind: "fee",
        fee_type: "cash_on_delivery",
      },
    },
  ],
  shipping_methods: [
    {
      name: "Foxpost csomagpont",
      data: {
        foxpost_pickup_point: {
          id: "HU12345",
          name: "FOXPOST Allee",
          address: "1117 Budapest, Október huszonharmadika u. 8–10.",
          variant: "FOXPOST Z-BOX",
        },
      },
    },
  ],
  payment_collections: [
    {
      status: "authorized",
      amount: 26390,
      authorized_amount: 26390,
      captured_amount: 0,
      refunded_amount: 0,
      payments: [
        {
          id: "pay_1",
          provider_id: "pp_stripe_stripe",
          data: { id: "pi_3QX8fJ", client_secret: SECRET, amount: 26390 },
        },
      ],
    },
  ],
  ...over,
});

const status = (
  code: string,
  over: Partial<MedusaOrderBusinessStatus> = {},
): MedusaOrderBusinessStatus => ({
  order_id: "order_38",
  status: code,
  label: "x",
  changed_at: "2026-10-05T10:00:00.000Z",
  next_statuses: [{ status: "stocking", label: "Készletezés alatt" }],
  history: [
    {
      from_status: null,
      from_label: null,
      to_status: "pending_processing",
      to_label: "Feldolgozásra vár",
      actor: "system",
      source: "order_created",
      created_at: "2026-10-05T11:21:00.000Z",
    },
    {
      from_status: "pending_processing",
      from_label: "Feldolgozásra vár",
      to_status: "confirmed",
      to_label: "Visszaigazolva",
      actor: "admin",
      source: "admin",
      created_at: "2026-10-05T11:40:00.000Z",
    },
  ],
  ...over,
});

const detail = (over: Partial<MedusaOrderDetailRow> = {}, code = "confirmed") =>
  toDetail({
    order: order(over),
    status: status(code),
    facts: NO_FACTS,
    customerOrderCount: 1,
    relatedDisplayId: 39,
    now: NOW,
  });

describe("the detail", () => {
  // card c550937d: said only when the webshop says it
  it("carries a mixed cart's missing pickup order, and claims none without it", () => {
    const of = (pickup_missing: unknown, over = {}) =>
      toDetail({
        order: order(over),
        status: status("confirmed", {
          pickup_missing,
        } as Partial<MedusaOrderBusinessStatus>),
        facts: NO_FACTS,
        customerOrderCount: 1,
        relatedDisplayId: null,
        now: NOW,
      }).pickupMissing;
    assert.deepEqual(of({ card_held: true, close_cancels: false }), {
      cardHeld: true,
      closeCancels: false,
    });
    assert.equal(of(null), undefined);
    assert.equal(detail().pickupMissing, undefined);
    // a canceled order has nothing left to close
    assert.equal(
      of({ card_held: true, close_cancels: true }, { status: "canceled" }),
      undefined,
    );
  });

  // a jelző a sávig is eljut: egy előre utalásos rendelés lépése a kifizetést nevezi meg
  it("a prepaid order's processing bar comes from the order's own payment", () => {
    const result = detail({
      payment_collections: [
        {
          payment_sessions: [
            { provider_id: "pp_acropora_transfer", status: "pending" },
          ],
        },
      ],
    } as unknown as Partial<MedusaOrderDetailRow>);
    assert.equal(result.bankTransfer, true);
    assert.equal(result.steps[1]!.detail, TRANSFER_INVOICE_STEP);
    assert.equal(detail().steps[1]!.detail, "Számla kiállítása");
  });

  /*
    A BEÉRKEZETT TELJES UTALÁS UTÁN A SZÁMLA KIÁLLÍTHATÓ (d31a66a3, S1). MI PIROSÍT: a lépés a beérkezés után is az utalásra vár, vagy
    egy előleg-beérkezés után már kiállítást kínál (arra nem a teljes számla jár).
  */
  it("a prepaid order's invoice step stops waiting once the whole transfer is in, not after an advance", () => {
    const receipt = (advance: boolean) =>
      toDetail({
        order: order({
          payment_collections: [
            {
              payment_sessions: [
                { provider_id: "pp_acropora_transfer", status: "pending" },
              ],
            },
          ],
        } as unknown as Partial<MedusaOrderDetailRow>),
        status: status("confirmed"),
        facts: NO_FACTS,
        customerOrderCount: 1,
        relatedDisplayId: 39,
        now: NOW,
        transferReceipt: {
          source: "MANUAL",
          receivedOn: "2026-10-03",
          reference: "UT-38",
          amount: "18900.0000",
          currency: "HUF",
          recordedBy: null,
          advance,
        },
      });
    assert.equal(receipt(false).steps[1]!.detail, "Számla kiállítása");
    // the parcel now waits for the invoice, not for the transfer
    assert.equal(receipt(false).steps[2]!.detail, "Előbb állítsd ki a számlát");
    assert.equal(receipt(true).steps[1]!.detail, TRANSFER_INVOICE_STEP);
    assert.equal(receipt(true).steps[2]!.detail, TRANSFER_PARCEL_WAIT);
  });

  /*
    ÁTÁLLÍTÁS ELŐRE UTALÁSRA (kártya d31a66a3). MI PIROSÍT: egy átállított rendelés az első, lemondott utánvétes gyűjtőjét olvassa
    (nem látszik előre utalásosnak, a díjbekérő gomb meg sem jelenik, a mód "Utánvét" marad); egy feloldott kártya-zárolás
    (minden gyűjtő lemondva) elveszti a módját; a gomb olyankor is kínálja magát, amikor a webshop elutasítaná.
  */
  it("a switched order reads its open transfer collection: bank transfer, the method, and no switch offered", () => {
    const result = detail({
      payment_collections: [
        {
          status: "canceled",
          payments: [],
          payment_sessions: [
            { provider_id: "pp_acropora_cod", status: "pending_authorization" },
          ],
        },
        {
          status: "not_paid",
          payments: [],
          payment_sessions: [
            {
              provider_id: "pp_acropora_transfer",
              status: "pending_authorization",
            },
          ],
        },
      ],
    } as unknown as Partial<MedusaOrderDetailRow>);
    assert.equal(result.bankTransfer, true);
    assert.equal(result.payment?.method, "Előre utalás");
    assert.deepEqual(result.transferSwitch, {
      allowed: false,
      reason: "A rendelés már előre utalásos.",
    });
    // a released card hold: every collection canceled, the first stands
    const released = detail({
      payment_collections: [
        {
          status: "canceled",
          payments: [{ provider_id: "pp_stripe_stripe", data: { id: "pi_1" } }],
          payment_sessions: [
            { provider_id: "pp_stripe_stripe", status: "canceled" },
          ],
        },
      ],
    } as unknown as Partial<MedusaOrderDetailRow>);
    assert.equal(released.payment?.method, "Stripe");
    // card 75f31f5b: canceled after the switch, every collection canceled: the one money came in on is the order's
    const paidThenCanceled = detail({
      status: "canceled",
      payment_collections: [
        {
          status: "canceled",
          captured_amount: 0,
          payments: [],
          payment_sessions: [
            { provider_id: "pp_acropora_cod", status: "canceled" },
          ],
        },
        {
          status: "canceled",
          amount: 16500,
          captured_amount: 16500,
          refunded_amount: 16500,
          payments: [{ provider_id: "pp_acropora_transfer" }],
          payment_sessions: [],
        },
      ],
    } as unknown as Partial<MedusaOrderDetailRow>);
    assert.equal(paidThenCanceled.payment?.method, "Előre utalás");
    assert.equal(paidThenCanceled.payment?.captured, 16500);
  });

  /*
    A FIZETÉSI LINKES RENDELÉS (barracuda, #2835 review): a feloldott kártya-zárolás gyűjtője lemondva, a link gyűjtője kifizetve.
    Eddig az első (lemondott) gyűjtőt olvastuk, és a rendelés "lemondott" fizetésűnek látszott; MI PIROSÍT: ha a rendelés megint
    az első gyűjtőt olvassa, az állapot CANCELED, a PaymentIntent a zárolásé, és az átállítás a kifizetett rendelésen is kínálja magát.
  */
  it("a payment-link order reads the paid link collection, not the released hold, and refuses the switch as paid", () => {
    const result = detail({
      // a single order: the fixture's pickup pair would refuse the switch for its own reason
      metadata: {},
      payment_collections: [
        {
          status: "canceled",
          amount: 26390,
          authorized_amount: 26390,
          captured_amount: 0,
          refunded_amount: 0,
          payments: [
            { provider_id: "pp_stripe_stripe", data: { id: "pi_hold" } },
          ],
          payment_sessions: [
            { provider_id: "pp_stripe_stripe", status: "canceled" },
          ],
        },
        {
          status: "completed",
          amount: 26390,
          authorized_amount: 26390,
          captured_amount: 26390,
          refunded_amount: 0,
          payments: [
            { provider_id: "pp_stripe_stripe", data: { id: "pi_link" } },
          ],
          payment_sessions: [
            { provider_id: "pp_stripe_stripe", status: "authorized" },
          ],
        },
      ],
    } as unknown as Partial<MedusaOrderDetailRow>);
    assert.equal(result.payment?.method, "Stripe");
    assert.equal(result.payment?.state, "CAPTURED");
    assert.equal(result.payment?.captured, 26390);
    assert.equal(result.payment?.stripePaymentIntentId, "pi_link");
    assert.equal(result.bankTransfer, false);
    assert.deepEqual(result.transferSwitch, {
      allowed: false,
      reason: "A rendelést már kifizették.",
    });
  });

  it("the switch is offered on an open, unpaid, uninvoiced, single order with a known method, and says why not otherwise", () => {
    const base: Parameters<typeof transferSwitchOf>[0] = {
      bankTransfer: false,
      status: "confirmed",
      paymentMethod: "Utánvét",
      paymentState: "AWAITING",
      invoice: null,
      related: false,
    };
    assert.deepEqual(transferSwitchOf(base), { allowed: true, reason: null });
    const reasons: [Partial<typeof base>, RegExp][] = [
      [{ bankTransfer: true }, /már előre utalásos/],
      [{ status: "out_for_delivery" }, /úton van vagy lezárult/],
      [{ status: "closed_unsuccessfully" }, /úton van vagy lezárult/],
      [{ cancelled: true }, /le van mondva a webshopban: előre utalásra/],
      [{ related: true }, /Vegyes kosár/],
      [{ invoice: { number: "ACR-1" } }, /már van számla/],
      [{ paymentState: "CAPTURED" }, /már kifizették/],
      [{ paymentMethod: null }, /nem ismert/],
    ];
    for (const [over, reason] of reasons) {
      const result = transferSwitchOf({ ...base, ...over });
      assert.equal(result.allowed, false);
      assert.match(result.reason ?? "", reason);
    }
  });

  it("carries only the PaymentIntent id: no client_secret, no other provider data", () => {
    const result = detail();
    assert.equal(result.payment?.stripePaymentIntentId, "pi_3QX8fJ");
    const wire = JSON.stringify(result);
    assert.equal(wire.includes(SECRET), false);
    assert.equal(wire.includes("client_secret"), false);
  });

  it("the credits (points, gift card) are listed in the totals, so the rows add up to the total (card e62a1a64)", () => {
    const result = detail({
      credit_lines: [
        {
          id: "cl_p",
          amount: 400,
          reference: "loyalty_points",
          reference_id: "cus_1",
          metadata: { points: 400 },
        },
        {
          id: "cl_g",
          amount: 5000,
          reference: "gift_card",
          reference_id: "gc_1",
          metadata: null,
        },
      ],
    } as unknown as Partial<MedusaOrderDetailRow>);
    assert.deepEqual(
      result.totals.credits.map((credit) => [credit.kind, credit.amount]),
      [
        ["loyalty", 400],
        ["gift_card", 5000],
      ],
    );
    assert.equal(result.totals.credits[0]!.points, 400);
  });

  it("the cash-on-delivery fee is its own total line, never a product, and not in the subtotal", () => {
    const result = detail();
    assert.deepEqual(
      result.lines.map((line) => line.sku),
      ["RSP-20", "CF-100"],
    );
    assert.deepEqual(result.totals, {
      subtotal: 24900,
      discount: 0,
      shipping: 1490,
      codFee: 450,
      credits: [],
      total: 26390,
    });
    assert.deepEqual(
      linesOf(order().items).lines.map((line) => line.variantTitle),
      [null, "100 ml"],
    );
  });

  it("says the order's version, which line is a gift card, and why the order cannot cost more", () => {
    const plain = detail();
    assert.equal("version" in plain, false);
    assert.equal(plain.lineTotalLimits, undefined);
    const base = order();
    const sold = toDetail({
      order: {
        ...base,
        version: 3,
        items: base.items.map((item, index) =>
          index
            ? item
            : { ...item, metadata: { acropora_line_item_kind: "gift_card" } },
        ),
      },
      status: null,
      facts: {
        invoice: null,
        parcel: null,
        proformaExpired: false,
        transferReceived: false,
      },
      customerOrderCount: 1,
      relatedDisplayId: null,
      now: NOW,
      transferReceipt: { amount: "1000", advance: false },
    } as unknown as Parameters<typeof toDetail>[0]);
    assert.equal(sold.version, 3);
    assert.deepEqual(
      sold.lines.map((line) => line.giftCard),
      [true, undefined],
    );
    assert.match(sold.lineTotalLimits?.over ?? "", /utalása már megérkezett/);
    assert.equal(sold.lineTotalLimits?.min, 1000);
  });

  it("the buyer, the addresses, the Foxpost point and the mixed cart's pair", () => {
    const result = detail();
    assert.deepEqual(result.customer, {
      name: "Nagy Emese",
      email: "emese@example.hu",
      phone: "+36 30 555 0137",
      isNew: true,
      guest: false,
      // no signals given: unknown, not zero
      unsuccessfulOrderCount: null,
      hasOtherOpenOrder: null,
    });
    const signalled = toDetail({
      order: order(),
      status: status("confirmed"),
      facts: NO_FACTS,
      customerOrderCount: 3,
      relatedDisplayId: null,
      now: NOW,
      signals: {
        is_new_customer: false,
        unsuccessful_closed_order_count: 2,
        has_other_open_order: true,
        purchased_without_registration: false,
      },
    });
    assert.deepEqual(
      [
        signalled.customer.unsuccessfulOrderCount,
        signalled.customer.hasOtherOpenOrder,
      ],
      [2, true],
    );
    assert.equal(
      result.billingAddress?.line,
      "1117 Budapest, Fehérvári út 24.",
    );
    assert.deepEqual(result.shipping, {
      method: "Foxpost csomagpont",
      storePickup: false,
      carrier: "FOXPOST",
      pickupPoint: {
        id: "HU12345",
        name: "FOXPOST Allee",
        address: "1117 Budapest, Október huszonharmadika u. 8–10.",
        kind: null,
        // a Foxpost saját címkéje Z-BOX-nál is „FOXPOST”, a vevőnek Packeta (commerce #498)
        type: "Packeta Z-BOX",
      },
    });
    assert.deepEqual(result.relatedOrder, {
      id: "order_39",
      displayId: 39,
      role: "pickup",
    });
    assert.deepEqual(
      result.history.map((entry) => entry.text),
      [
        "Rendelés létrejött · Feldolgozásra vár",
        "Feldolgozásra vár → Visszaigazolva",
      ],
    );
  });

  it("the store pickup comes from the option id, the name is the fallback", () => {
    const pick = (method: { name: string; shipping_option_id?: string }) =>
      shippingOf([{ ...method, data: null }], "so_pickup").storePickup;
    assert.deepEqual(
      [
        pick({ name: "Átvétel az üzletben", shipping_option_id: "so_pickup" }),
        pick({ name: "Bolti átvétel" }),
        pick({ name: "GLS csomagpont", shipping_option_id: "so_gls" }),
        pick({ name: "Bolti átvétel", shipping_option_id: "so_gls" }),
      ],
      [true, true, false, false],
    );
    assert.equal(shippingOf([], "so_pickup").storePickup, false);
  });

  it("a GLS point is GLS, and an empty address is no address", () => {
    assert.equal(
      shippingOf([
        {
          name: "GLS csomagpont",
          data: { gls_pickup_point: { id: "G1", name: "GLS Mammut" } },
        },
      ]).carrier,
      "GLS",
    );
    assert.equal(addressOf({ first_name: " ", city: "" }), null);
  });
});

describe("the processing bar", () => {
  const OPEN = { cancelled: false, passed: [] };
  const states = (steps: ReturnType<typeof stepsOf>) =>
    steps.map((step) => `${step.key}:${step.state}`);

  it("delivery: invoice before parcel, and the parcel says why it waits", () => {
    const steps = stepsOf("confirmed", false, NO_FACTS, true, false, OPEN);
    assert.deepEqual(states(steps), [
      "confirm:done",
      "invoice:current",
      "parcel:blocked",
      "delivery:todo",
      "closed:todo",
    ]);
    assert.equal(steps[2]!.detail, "Előbb állítsd ki a számlát");
    assert.equal(steps[3]!.detail, "Levonás a kártyáról");
  });

  it("with the invoice the parcel is the current step; closed is all done", () => {
    assert.deepEqual(
      states(
        stepsOf(
          "stocking",
          false,
          {
            invoiceNumber: "ACR-1",
            invoice: null,
            hasParcel: false,
            parcel: null,
            proformaExpired: false,
            transferReceived: false,
            proformaMissing: false,
            stockShortage: null,
          },
          false,
          false,
          OPEN,
        ),
      ),
      [
        "confirm:done",
        "invoice:done",
        "parcel:current",
        "delivery:todo",
        "closed:todo",
      ],
    );
    // all five, by name: "every step is done" would hold for a bar that lost them
    assert.deepEqual(
      states(
        stepsOf(
          "closed",
          false,
          {
            invoiceNumber: "ACR-1",
            invoice: null,
            hasParcel: true,
            parcel: null,
            proformaExpired: false,
            transferReceived: false,
            proformaMissing: false,
            stockShortage: null,
          },
          true,
          false,
          OPEN,
        ),
      ),
      [
        "confirm:done",
        "invoice:done",
        "parcel:done",
        "delivery:done",
        "closed:done",
      ],
    );
  });

  it("shop pickup has four steps and no parcel; a failed order has no current step", () => {
    assert.deepEqual(
      states(
        stepsOf(
          "ready_for_pickup",
          true,
          {
            invoiceNumber: "ACR-1",
            invoice: null,
            hasParcel: false,
            parcel: null,
            proformaExpired: false,
            transferReceived: false,
            proformaMissing: false,
            stockShortage: null,
          },
          false,
          false,
          OPEN,
        ),
      ),
      ["confirm:done", "invoice:done", "pickup:done", "closed:current"],
    );
    assert.equal(
      stepsOf("closed_unsuccessfully", false, NO_FACTS, true, false, OPEN).some(
        (step) => step.state === "current",
      ),
      false,
    );
  });

  /*
    ELŐRE UTALÁS (bb3a6bd5; stage-próba 2026-10-07, #56). Az OS ilyenkor nem
    állít ki számlát (409), tehát a sáv sem hívhat kiállításra: a Számla lépés
    és a csomag oka a Számlázz.hu-ra és a kifizetésre mutat. MI PIROSÍT: a
    jelző nem jut el a sávig, vagy a régi „kiállítás” szöveg marad.
  */
  it("prepayment: the invoice step and the parcel name the payment, not issuing", () => {
    const steps = stepsOf("confirmed", false, NO_FACTS, false, true, OPEN);
    assert.deepEqual(states(steps), [
      "confirm:done",
      "invoice:current",
      "parcel:blocked",
      "delivery:todo",
      "closed:todo",
    ]);
    assert.equal(steps[1]!.detail, TRANSFER_INVOICE_STEP);
    assert.equal(steps[1]!.detail, "Kiállítható az utalás beérkezése után");
    assert.equal(steps[2]!.detail, "A számla az utalás beérkezése után jön");
    assert.ok(
      steps.every((step) => !/kiállítása|állítsd ki/.test(step.detail)),
    );
  });

  it("prepayment: once the Számlázz.hu invoice is linked, it is the step's text", () => {
    const steps = stepsOf(
      "confirmed",
      false,
      { ...NO_FACTS, invoiceNumber: "E-ACR-2026-1" },
      false,
      true,
      OPEN,
    );
    assert.equal(steps[1]!.detail, "E-ACR-2026-1");
    assert.equal(steps[1]!.state, "done");
    assert.equal(steps[2]!.state, "current");
  });

  /*
    VÉGÁLLAPOT (t-20261225-lepes-sor-vegallapot; a teszt bolt #336-ja: a
    sikertelenül lezárt rendelésen „Visszaigazolásra vár” állt). A sáv a
    ténylegesen megtett lépéseket és magát a végállapotot mutatja. MI PIROSÍT:
    egy lezárt, sikertelen vagy lemondott rendelésen függő lépés marad, vagy
    egy megtett lépés eltűnik.
  */
  const labels = (steps: ReturnType<typeof stepsOf>) =>
    steps.map((step) => `${step.label}: ${step.detail}`);

  it("a closed order with no invoice and no parcel offers neither", () => {
    assert.deepEqual(
      states(stepsOf("closed", false, NO_FACTS, false, false, OPEN)),
      ["confirm:done", "delivery:done", "closed:done"],
    );
    assert.deepEqual(
      states(stepsOf("closed", true, NO_FACTS, false, true, OPEN)),
      ["confirm:done", "pickup:done", "closed:done"],
    );
  });

  it("an unsuccessfully closed order that went nowhere shows its end alone", () => {
    const steps = stepsOf(
      "closed_unsuccessfully",
      true,
      NO_FACTS,
      false,
      false,
      {
        cancelled: false,
        passed: ["pending_processing", "closed_unsuccessfully"],
      },
    );
    assert.deepEqual(states(steps), ["closed:done"]);
    assert.deepEqual(labels(steps), ["Sikertelenül lezárva: Végállapot"]);
  });

  it("an unsuccessfully closed order keeps the steps it went through", () => {
    assert.deepEqual(
      states(
        stepsOf(
          "closed_unsuccessfully",
          false,
          { ...NO_FACTS, invoiceNumber: "ACR-1", hasParcel: true },
          true,
          false,
          {
            cancelled: false,
            passed: ["confirmed", "stocking", "out_for_delivery"],
          },
        ),
      ),
      [
        "confirm:done",
        "invoice:done",
        "parcel:done",
        "delivery:done",
        "closed:done",
      ],
    );
    assert.deepEqual(
      states(
        stepsOf("closed_unsuccessfully", true, NO_FACTS, false, false, {
          cancelled: false,
          passed: ["confirmed", "ready_for_pickup"],
        }),
      ),
      ["confirm:done", "pickup:done", "closed:done"],
    );
  });

  const marks = (steps: ReturnType<typeof stepsOf>) =>
    steps.filter((step) => step.unsuccessful).map((step) => step.label);

  it("a cancelled order shows what was done and that it was cancelled", () => {
    const steps = stepsOf("confirmed", false, NO_FACTS, true, false, {
      cancelled: true,
      passed: ["pending_processing", "confirmed"],
    });
    assert.deepEqual(states(steps), ["confirm:done", "closed:done"]);
    assert.equal(steps[1]!.label, "Lemondva");
  });

  /*
    A LEMONDOTT ÉS A SIKERTELEN VÉG JELE (kártya cc4a8ccb). MI PIROSÍT: a sikertelen vég jelzés nélkül áll (a web zöld pipát
    rajzol rá); a sikeres vég jelzést kap; a webshopban lemondott, üzletileg lezárt rendelés „Átvéve” marad.
  */
  it("the end of an order that did not succeed is marked, a successful one is not", () => {
    const end = (
      code: "closed" | "closed_unsuccessfully" | "confirmed",
      cancelled: boolean,
    ) =>
      marks(
        stepsOf(code, false, NO_FACTS, false, false, { cancelled, passed: [] }),
      );
    assert.deepEqual(end("closed", false), []);
    assert.deepEqual(end("closed_unsuccessfully", false), [
      "Sikertelenül lezárva",
    ]);
    assert.deepEqual(end("confirmed", true), ["Lemondva"]);
    assert.deepEqual(end("closed", true), ["Lemondva"]);
    // the unsuccessful close cancels the order itself: it keeps its own words
    assert.deepEqual(end("closed_unsuccessfully", true), [
      "Sikertelenül lezárva",
    ]);
    assert.deepEqual(end("confirmed", false), []);
  });

  it("the order's own cancellation and history reach the bar", () => {
    assert.deepEqual(states(detail({ status: "canceled" }).steps), [
      "confirm:done",
      "closed:done",
    ]);
    // the status's history says it had been confirmed before it failed
    assert.deepEqual(states(detail({}, "closed_unsuccessfully").steps), [
      "confirm:done",
      "closed:done",
    ]);
  });

  /*
    A FEJLÉC ÉS A LÉPTETÉS (kártya cc4a8ccb). MI PIROSÍT: a webshopban lemondott rendelés fejléce a régi üzleti státuszt írja,
    vagy léptethető marad; a tárolt státusz átíródik; a sikertelenül lezárt (a lezárás maga mondja le) „Lemondva” lesz.
  */
  it("an order canceled in the shop reads Lemondva and offers no step", () => {
    const result = detail({ status: "canceled" });
    assert.equal(result.cancelled, true);
    assert.deepEqual(result.status, {
      code: "confirmed",
      label: "Lemondva",
      changedAt: null,
      stale: false,
    });
    assert.deepEqual(result.nextStatuses, []);
  });

  // the line edit and the split services refuse on these two fields, with the reason
  it("an order canceled in the shop offers no line change", () => {
    const refusal = {
      allowed: false,
      reason: /le van mondva a webshopban/,
    };
    for (const edit of [
      detail({ status: "canceled" }).lineEdit,
      detail({ status: "canceled" }).splitEdit,
    ]) {
      assert.equal(edit.allowed, refusal.allowed);
      assert.match(edit.reason!, refusal.reason);
    }
    // card 30372fb9: the money sentence is the payment box's, not repeated under the cards
    const page = detail({ status: "canceled" });
    // the whole answer: the reasons under the cards and on the pencils alike
    assert.doesNotMatch(JSON.stringify(page), /visszautalni/);
    assert.equal(detail().lineEdit.allowed, true);
    assert.equal(detail().splitEdit.allowed, true);
  });

  it("an open order and an unsuccessful close keep their own status words", () => {
    const open = detail();
    assert.equal(open.cancelled, undefined);
    assert.equal(open.status.label, "Visszaigazolva");
    assert.equal(open.nextStatuses.length, 1);
    const unsuccessful = detail(
      { status: "canceled" },
      "closed_unsuccessfully",
    );
    assert.equal(unsuccessful.cancelled, undefined);
    assert.equal(unsuccessful.status.label, "Sikertelenül lezárt rendelés");
  });
});

/*
  A STÁTUSZLEVÉL AZ ELŐZMÉNYEKBEN (commerce #479). MI PIROSÍT: a sor levele
  elveszik, vagy a sablon neve kijut; a levél nélküli sor levelet mutat.
*/
describe("the history's mail", () => {
  it("each row carries its newest mail, with the resend count; no mail is null", () => {
    const history = historyOf(
      status("confirmed", {
        history: [
          {
            from_status: null,
            from_label: null,
            to_status: "pending_processing",
            to_label: "Feldolgozásra vár",
            actor: "system",
            source: "order_created",
            created_at: "2026-10-05T11:21:00.000Z",
            notification: {
              status: "sent",
              at: "2026-10-05T11:21:05.000Z",
              template: "order-placed",
              resent: 1,
            },
          },
          {
            from_status: "pending_processing",
            from_label: "Feldolgozásra vár",
            to_status: "confirmed",
            to_label: "Visszaigazolva",
            actor: "admin",
            source: "admin",
            created_at: "2026-10-05T11:40:00.000Z",
            notification: null,
          },
        ],
      }),
    );
    assert.deepEqual(
      history.map((entry) => entry.mail),
      [{ status: "sent", at: "2026-10-05T11:21:05.000Z", resent: 1 }, null],
    );
  });
});

/* A FIZETÉSI HATÁRIDŐ (murena L4): a rendszer zárja le, és az előzmény ezt mondja. */
describe("a payment deadline in the history", () => {
  it("names the system's closing", () => {
    const history = historyOf(
      status("closed_unsuccessfully", {
        history: [
          {
            from_status: "stocking",
            from_label: "Készletezés alatt",
            to_status: "closed_unsuccessfully",
            to_label: "Sikertelenül lezárt rendelés",
            actor: "system",
            source: "payment_deadline",
            created_at: "2026-10-11T10:00:00.000Z",
          },
        ],
      }),
    );
    assert.equal(
      history[0]!.text,
      "Készletezés alatt → Sikertelenül lezárt rendelés (fizetési határidő lejárt, rendszer)",
    );
  });
});

/* A GLS-PONT FAJTÁJA (murena 26523): a webshop `type` mezője; Foxpostnál nincs. */
describe("the GLS point's kind", () => {
  it("parcel-shop and parcel-locker are kept; anything else, or a Foxpost point, is no kind", () => {
    const point = (data: Record<string, unknown>) =>
      shippingOf([{ name: "GLS csomagpont", data }]).pickupPoint?.kind;
    assert.equal(
      point({
        gls_pickup_point: { id: "1", name: "Mammut", type: "parcel-shop" },
      }),
      "parcel-shop",
    );
    assert.equal(
      point({
        gls_pickup_point: { id: "1", name: "Allee", type: "parcel-locker" },
      }),
      "parcel-locker",
    );
    assert.equal(
      point({ gls_pickup_point: { id: "1", name: "X", type: "kiosk" } }),
      null,
    );
    assert.equal(
      point({
        foxpost_pickup_point: { id: "1", name: "Y", type: "parcel-shop" },
      }),
      null,
    );
  });

  it("a GLS point and a Foxpost point without a type have no type line", () => {
    const type = (data: Record<string, unknown>) =>
      shippingOf([{ name: "x", data }]).pickupPoint?.type;
    assert.equal(
      type({
        gls_pickup_point: { id: "1", name: "Mammut", variant: "FOXPOST Z-BOX" },
      }),
      null,
    );
    assert.equal(type({ foxpost_pickup_point: { id: "1", name: "Y" } }), null);
    assert.equal(
      type({
        foxpost_pickup_point: { id: "1", name: "Y", variant: "FOXPOST A-BOX" },
      }),
      "FOXPOST automata",
    );
  });
});

/*
  A KÉZI KÁRTYA-VISSZATÉRÍTÉS JELZÉSE (kártya 527ba41e; commerce #895). MI PIROSÍT: a sikertelen lezárás nyoma a rendelés metaadatán nem
  jut el az adatlapra, így a vissza nem térített, rögzített kártyás összegről csak egy naplósor szól; jelzés nulla vagy hiányzó összegnél
  (nyom nélküli, régi vagy pont-only rendelésen); a nyom hibás alakja kivételt dob az adatlapra; az összeg nem a nyomé.
*/
describe("the manual refund notice", () => {
  const mark = (over: Record<string, unknown> = {}) => ({
    unsuccessful_close_credits_given_back: {
      credit_lines: 1,
      captured_unrefunded: 40700,
      at: "2026-11-24T20:11:59.000Z",
      ...over,
    },
  });

  it("carries the captured, unrefunded amount from the order's metadata to the detail", () => {
    assert.deepEqual(manualRefundOf(mark()), {
      amount: 40700,
      creditLines: 1,
      at: "2026-11-24T20:11:59.000Z",
      settled: null,
    });
    const result = toDetail({
      order: order({
        metadata: mark(),
        payment_collections: [
          {
            status: "captured",
            amount: 40700,
            authorized_amount: 40700,
            captured_amount: 40700,
            refunded_amount: null,
            payments: [],
          },
        ],
      } as never),
      status: status("closed_unsuccessfully"),
      facts: NO_FACTS,
      customerOrderCount: 1,
      relatedDisplayId: null,
      now: NOW,
    });
    assert.deepEqual(result.manualRefund, {
      amount: 40700,
      creditLines: 1,
      at: "2026-11-24T20:11:59.000Z",
      settled: null,
    });
  });

  /*
    LEMONDOTT-E A RENDELÉS A WEBSHOPBAN (kártya de520d71). MI PIROSÍT: a sikertelenül lezárt ÉS lemondott rendelés jelzése a webshop
    adminjába küldene (a `cancelled` jelző ott sosem áll, a `shopCancelled` igen); ismeretlen státusz „nincs lemondva”-ként megy.
  */
  it("says whether the shop canceled the order, also under closed_unsuccessfully, and says nothing when it cannot tell", () => {
    const of = (orderStatus: string | undefined) =>
      toDetail({
        // a captured, unrefunded card payment: without it there is no notice at all
        order: order({
          metadata: mark(),
          status: orderStatus,
          payment_collections: [
            {
              status: "captured",
              amount: 40700,
              authorized_amount: 40700,
              captured_amount: 40700,
              refunded_amount: null,
              payments: [],
            },
          ],
        } as never),
        status: status("closed_unsuccessfully"),
        facts: NO_FACTS,
        customerOrderCount: 1,
        relatedDisplayId: null,
        now: NOW,
      });
    assert.equal(of("canceled").manualRefund?.shopCancelled, true);
    assert.equal(of("canceled").cancelled, undefined);
    assert.equal(of("pending").manualRefund?.shopCancelled, false);
    assert.equal("shopCancelled" in of(undefined).manualRefund!, false);
  });

  it("carries the bank's returned refund and the earlier notice from the mark, only when they are there", () => {
    const both = manualRefundOf(
      mark({ failed_refunds: ["ref_1"], noted_before: true }),
    );
    assert.equal(both?.refundReturned, true);
    assert.equal(both?.notedBefore, true);
    const neither = manualRefundOf(
      mark({ failed_refunds: [], noted_before: "true" }),
    )!;
    assert.equal("refundReturned" in neither, false);
    assert.equal("notedBefore" in neither, false);
  });

  it("is null without a trace, with a zero or a broken amount: nothing to refund by hand", () => {
    assert.equal(manualRefundOf(null), null);
    assert.equal(manualRefundOf(undefined), null);
    assert.equal(manualRefundOf({}), null);
    assert.equal(
      manualRefundOf({ unsuccessful_close_credits_given_back: "x" }),
      null,
    );
    assert.equal(manualRefundOf(mark({ captured_unrefunded: 0 })), null);
    assert.equal(manualRefundOf(mark({ captured_unrefunded: -5 })), null);
    assert.equal(
      manualRefundOf(mark({ captured_unrefunded: "nem szám" })),
      null,
    );
    assert.equal(detail().manualRefund, null);
  });

  it("tolerates a trace without the time or the credit lines", () => {
    assert.deepEqual(
      manualRefundOf({
        unsuccessful_close_credits_given_back: { captured_unrefunded: 1200 },
      }),
      { amount: 1200, creditLines: 0, at: null, settled: null },
    );
  });

  it("the notice goes away when the refund is made through the shop: the amount is the smaller of the mark and what is still outstanding (barracuda, OS #2833)", () => {
    const m = mark();
    assert.equal(manualRefundOf(m, 40700)?.amount, 40700);
    assert.equal(manualRefundOf(m, 10000)?.amount, 10000);
    assert.equal(manualRefundOf(m, 0), null);
    assert.equal(manualRefundOf(m, -5), null);
    // the figures not readable: the mark's amount stays
    assert.equal(manualRefundOf(m, null)?.amount, 40700);
    assert.equal(manualRefundOf(m)?.amount, 40700);
    // an outstanding larger than the mark does not raise it
    assert.equal(manualRefundOf(m, 99999)?.amount, 40700);
  });

  it("outstandingCapturedOf is captured minus refunded over the shop's payments, null when there are none", () => {
    assert.equal(outstandingCapturedOf(undefined), null);
    assert.equal(outstandingCapturedOf([]), null);
    assert.equal(
      outstandingCapturedOf([
        { captured_amount: 40700, refunded_amount: null },
      ] as never),
      40700,
    );
    assert.equal(
      outstandingCapturedOf([
        { captured_amount: 40700, refunded_amount: 40700 },
      ] as never),
      0,
    );
  });

  it("through toDetail: a fully refunded payment clears the notice, a still captured one keeps it", () => {
    const run = (refunded: number | null) =>
      toDetail({
        order: order({
          metadata: mark(),
          payment_collections: [
            {
              status: "captured",
              amount: 40700,
              authorized_amount: 40700,
              captured_amount: 40700,
              refunded_amount: refunded,
              payments: [],
            },
          ],
        } as never),
        status: status("closed_unsuccessfully"),
        facts: NO_FACTS,
        customerOrderCount: 1,
        relatedDisplayId: null,
        now: NOW,
      }).manualRefund;
    assert.equal(run(null)?.amount, 40700);
    assert.equal(run(40700), null);
    assert.equal(run(700)?.amount, 40000);
  });

  it("a SETTLED mark shows who and when and stays (the trace of the close), whatever the shop's outstanding amount is (card abf3f8f4)", () => {
    const settled = mark({
      settled_at: "2026-11-25T09:50:00.000Z",
      settled_by: "Kiss Anna",
      settled_note: "Stripe irányítópult, re_123",
    });
    const expected = {
      amount: 40700,
      creditLines: 1,
      at: "2026-11-24T20:11:59.000Z",
      settled: {
        by: "Kiss Anna",
        at: "2026-11-25T09:50:00.000Z",
        note: "Stripe irányítópult, re_123",
      },
    };
    assert.deepEqual(manualRefundOf(settled, 40700), expected);
    // the shop shows it refunded as well (or the figures are not readable): the settlement stays visible
    assert.deepEqual(manualRefundOf(settled, 0), expected);
    assert.deepEqual(manualRefundOf(settled), expected);
    // no note: null
    const bare = manualRefundOf(
      mark({ settled_at: "2026-11-25T09:50:00.000Z", settled_by: "Kiss Anna" }),
    );
    assert.equal(bare?.settled?.note, null);
    // a settled mark with a zero amount still shows nothing
    assert.equal(
      manualRefundOf(
        mark({
          captured_unrefunded: 0,
          settled_at: "2026-11-25T09:50:00.000Z",
        }),
      ),
      null,
    );
  });

  /*
    barracuda 85562: 10000 taken, 2000 sent back by the shop, the other 8000 by a person; the 2000 fails, and the mark asks again. RED when:
    after the 2000 went back from the shop, and the customer has all of the 10000, the page still asks for it.
  */
  it("an amount a person sent before the mark was opened again is not asked for a second time", () => {
    const opened = mark({
      captured_unrefunded: 2000,
      settled_before: [
        { amount: 8000, settled_at: "2026-12-28T10:00:00.000Z" },
      ],
    });
    // the 2000 is with us: the shop shows all of the 10000 as kept
    assert.equal(manualRefundOf(opened, 10000)?.amount, 2000);
    // 500 of it went back from the shop, then all of it
    assert.equal(manualRefundOf(opened, 9500)?.amount, 1500);
    assert.equal(manualRefundOf(opened, 8000), null);
    // the shop's figure is not readable: the mark's own amount
    assert.equal(manualRefundOf(opened, null)?.amount, 2000);
    // a broken list is no settlement
    assert.equal(
      manualRefundOf(
        mark({
          captured_unrefunded: 2000,
          settled_before: [null, { amount: "x" }],
        }),
        2000,
      )?.amount,
      2000,
    );
  });
});

/*
  AZ ELŐLEG UTÁNI HÁTRALÉK (kártya d31a66a3, S3). MI PIROSÍT: hátralékot mutat előleg nélkül vagy egész díjbekérő után, vagy a
  beérkezett hátralék után is; az összeg nem a végösszeg mínusz az előleg; nulla vagy negatív maradékot hátraléknak mond.
*/
describe("balanceDueOf (S3)", () => {
  const advance = { advance: true, amount: "4800.0000" };
  it("az előleg után a végösszeg mínusz az előleg, a beérkezett hátralékig", () => {
    assert.equal(balanceDueOf(13000, advance, null), "8200.0000");
    assert.equal(balanceDueOf("13000.5", advance, null), "8200.5000");
    assert.equal(balanceDueOf(13000, advance, { amount: "8200.0000" }), null);
  });
  it("előleg nélkül, egész díjbekérő után és nulla maradéknál nincs hátralék", () => {
    assert.equal(balanceDueOf(13000, null, null), null);
    assert.equal(
      balanceDueOf(13000, { ...advance, advance: false }, null),
      null,
    );
    assert.equal(balanceDueOf(4800, advance, null), null);
    assert.equal(balanceDueOf(4000, advance, null), null);
  });
});

/*
  MPL ON THE ORDER PAGE (card 0588e52b, slice d1). MI PIROSÍT: egy MPL-pontos vagy MPL-házhoz rendelés nem MPL-ként látszik; az MPL-pont
  GLS-fajtát kap (az a GLS-feliratot írná ki); a pont fajtája nem a Posta-típusból jön; az MPL-pont cserélhetőnek látszik, holott a
  webshop pontcseréje csak Foxpostot és GLS-t ismer.
*/
describe("an MPL order", () => {
  it("a point is MPL, with its kind from the Posta's type and no GLS kind; the home delivery is MPL by its method", () => {
    const point = (servicePointType: string | undefined, kind?: string) =>
      shippingOf([
        {
          name: "MPL Postapont",
          data: {
            mpl_pickup_point: {
              id: "PP-77",
              name: "MOL Teréz krt.",
              address: "1062 Budapest, Teréz krt. 51.",
              service_point_type: servicePointType,
              kind,
            },
          },
        },
      ]);
    const pp = point("PP", "postapont");
    assert.equal(pp.carrier, "MPL");
    assert.deepEqual(pp.pickupPoint, {
      id: "PP-77",
      name: "MOL Teréz krt.",
      address: "1062 Budapest, Teréz krt. 51.",
      kind: null,
      type: "MPL Postapont",
    });
    assert.equal(point("PM", "postapont").pickupPoint?.type, "Posta");
    assert.equal(point("CS", "locker").pickupPoint?.type, "MPL csomagautomata");
    assert.equal(
      point(undefined, "locker").pickupPoint?.type,
      "MPL csomagautomata",
    );
    const home = shippingOf([{ name: "MPL házhozszállítás", data: {} }]);
    assert.deepEqual([home.carrier, home.pickupPoint], ["MPL", null]);
    // a name that only starts with the letters is not MPL (the nearest miss: no word boundary after them)
    assert.equal(shippingOf([{ name: "MPLX futár", data: {} }]).carrier, null);
  });

  it("its point cannot be changed from the OS", () => {
    assert.deepEqual(
      pointEditOf({
        status: "confirmed",
        parcel: null,
        hasPoint: true,
        mpl: true,
      }),
      {
        allowed: false,
        reason:
          "Az MPL-pont cseréje még nincs bekötve: a webshop pontcseréje Foxpostot és GLS-t ismer.",
      },
    );
    assert.deepEqual(
      pointEditOf({ status: "confirmed", parcel: null, hasPoint: true }),
      { allowed: true, reason: null },
    );
  });
});

/*
  KISZÁLLÍTÁS RÖGTÖN A VISSZAIGAZOLVA ÁLLAPOTBÓL (Balázs, 2026-12-17 21:04 UTC; commerce #1158). MI PIROSÍT: a lista Visszaigazolva
  állapotban számla vagy csomag nélkül is kínálja a Kiszállítást; számlával és csomaggal sem kínálja; bolti átvételnél kínálja; a
  Készletezés alatt vagy a lezárás eltűnik a listából; egy másik állapot listája megváltozik (a szűrő csak a Visszaigazolvára szól).
*/
describe("Kiszállítás straight from Visszaigazolva", () => {
  const all = [
    { status: "stocking" as const, label: "Készletezés alatt" },
    { status: "out_for_delivery" as const, label: "Kiszállítás" },
    { status: "closed_unsuccessfully" as const, label: "Sikertelenül lezárt" },
  ];
  const codes = (list: { status: string }[]) => list.map((n) => n.status);
  const ready = { invoiceNumber: "ACR-2026-0042", hasParcel: true };

  it("is offered once the invoice and the parcel stand, next to Készletezés alatt", () => {
    assert.deepEqual(
      codes(offeredNextStatuses("confirmed", all, false, ready)),
      ["stocking", "out_for_delivery", "closed_unsuccessfully"],
    );
  });

  it("is not offered without the invoice, without the parcel, or for a store pickup", () => {
    for (const facts of [
      { invoiceNumber: null, hasParcel: true },
      { invoiceNumber: "ACR-2026-0042", hasParcel: false },
      { invoiceNumber: null, hasParcel: false },
    ])
      assert.deepEqual(
        codes(offeredNextStatuses("confirmed", all, false, facts)),
        ["stocking", "closed_unsuccessfully"],
      );
    assert.deepEqual(
      codes(offeredNextStatuses("confirmed", all, true, ready)),
      ["stocking", "closed_unsuccessfully"],
    );
  });

  const fromStocking = [
    { status: "out_for_delivery" as const, label: "Kiszállítás" },
    { status: "ready_for_pickup" as const, label: "Átvehető" },
  ];
  it("a store pickup is never offered the shipping, whatever it has: Átvehető is the first after stocking", () => {
    for (const facts of [ready, { invoiceNumber: null, hasParcel: false }])
      assert.deepEqual(
        codes(offeredNextStatuses("stocking", fromStocking, true, facts)),
        ["ready_for_pickup"],
      );
  });

  it("leaves every other status's list of a delivery as the webshop sent it", () => {
    assert.deepEqual(
      offeredNextStatuses("stocking", fromStocking, false, {
        invoiceNumber: null,
        hasParcel: false,
      }),
      fromStocking,
    );
  });

  it("the detail page's list goes through the filter", () => {
    const withShipping = (facts: typeof NO_FACTS) =>
      toDetail({
        order: order(),
        status: status("confirmed", { next_statuses: all }),
        facts,
        customerOrderCount: 1,
        relatedDisplayId: 39,
        now: NOW,
      }).nextStatuses.map((n) => n.status);
    assert.deepEqual(withShipping(NO_FACTS), [
      "stocking",
      "closed_unsuccessfully",
    ]);
    assert.deepEqual(withShipping({ ...NO_FACTS, ...ready }), [
      "stocking",
      "out_for_delivery",
      "closed_unsuccessfully",
    ]);
  });
});

/*
  KUPON ÉS TELJES FEDEZET (kártya 50df4bfe). MI PIROSÍT: a részösszeg a kedvezmény utáni összeg; az ingyenes szállítás kuponja
  kétszer vonódik le; a jóváírással teljesen fedezett rendelés fizetésre vár; a lemondott, a részben fedezett, a pénzt tartó vagy
  ismeretlen jóváírású rendelés fizetettnek látszik.
*/
describe("the order's sums and a fully covered order", () => {
  const NOW_AT = NOW;
  const read = (over: Partial<MedusaOrderDetailRow>, status?: string) =>
    toDetail({
      order: order({ metadata: null, ...over }),
      status: status
        ? ({ status } as unknown as MedusaOrderBusinessStatus)
        : null,
      facts: NO_FACTS,
      customerOrderCount: null,
      relatedDisplayId: null,
      now: NOW_AT,
    });
  const goods = (total: number) =>
    [
      {
        id: "i1",
        title: "Salt",
        product_title: "Salt",
        variant_title: null,
        variant_sku: "S",
        quantity: 1,
        unit_price: 8000,
        total,
        metadata: null,
      },
    ] as unknown as MedusaOrderDetailRow["items"];
  const card = (amount: number, reference = "gift_card") => [
    {
      id: "ordcl_1",
      amount,
      reference,
      reference_id: null,
      metadata: null,
    },
  ];
  const emptyCollection = (over: Record<string, unknown> = {}) =>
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
  const covered = {
    total: 0,
    items: goods(7200),
    credit_lines: card(10700),
    payment_collections: [] as MedusaOrderDetailRow["payment_collections"],
  };

  it("a coupon order's lines add up from the subtotal before the discount", () => {
    const { totals } = read({
      total: 7200,
      items: goods(7200),
      shipping_methods: [],
      discount_total: 800,
      shipping_total: 0,
      original_item_total: 8000,
      original_shipping_total: 0,
    });
    assert.deepEqual(
      [totals.subtotal, totals.discount, totals.total],
      [8000, 800, 7200],
    );
  });

  it("a free-shipping coupon is taken off once, and the fee stays out of the subtotal", () => {
    const { totals } = read({
      total: 8450,
      items: [
        ...goods(8000),
        ...order().items.filter((item) => item.id === "fee"),
      ],
      discount_total: 1490,
      shipping_total: 0,
      original_item_total: 8450,
      original_shipping_total: 1490,
    });
    assert.equal(
      totals.subtotal - totals.discount + totals.shipping + totals.codFee,
      totals.total,
    );
    assert.deepEqual([totals.subtotal, totals.shipping], [8000, 1490]);
  });

  it("a gift card that pays all is a paid order, with no payment collection or an empty one", () => {
    for (const payment_collections of [[], emptyCollection()]) {
      const { payment } = read({ ...covered, payment_collections });
      assert.equal(payment?.method, "Ajándékkártya");
      assert.equal(payment?.state, "CAPTURED");
      assert.equal(payment?.paidByCredits, 10700);
    }
    // points alone say so
    assert.equal(
      read({ ...covered, credit_lines: card(10700, "loyalty_points") }).payment
        ?.method,
      "Hűségpont",
    );
  });

  it("is not paid by credits when called off, partly covered, holding money, or with an unknown credit", () => {
    assert.equal(read(covered, "closed_unsuccessfully").payment, null);
    assert.equal(read({ ...covered, status: "canceled" }).payment, null);
    assert.equal(read({ ...covered, total: 500 }).payment, null);
    assert.equal(
      read({ ...covered, credit_lines: card(10700, "mystery") }).payment,
      null,
    );
    for (const held of [{ captured_amount: 100 }, { authorized_amount: 100 }])
      assert.equal(
        read({ ...covered, payment_collections: emptyCollection(held) }).payment
          ?.paidByCredits,
        undefined,
      );
  });
});

// a prepaid order covered in full later waits for no transfer (card 50df4bfe)
describe("a fully covered prepaid order", () => {
  const prepaid = (over: Partial<MedusaOrderDetailRow>) =>
    toDetail({
      order: order({
        metadata: null,
        payment_collections: [
          {
            status: "not_paid",
            amount: 26390,
            payment_sessions: [
              { provider_id: "pp_acropora_transfer", status: "pending" },
            ],
          },
        ],
        ...over,
      } as unknown as Partial<MedusaOrderDetailRow>),
      status: { status: "confirmed" } as unknown as MedusaOrderBusinessStatus,
      facts: NO_FACTS,
      customerOrderCount: null,
      relatedDisplayId: null,
      now: NOW,
    });

  it("is paid, offers no pro forma, and its invoice step does not wait", () => {
    const result = prepaid({
      total: 0,
      credit_lines: [
        {
          id: "cl",
          amount: 26390,
          reference: "gift_card",
          reference_id: null,
          metadata: null,
        },
      ],
    });
    assert.equal(result.payment?.paidByCredits, 26390);
    assert.equal(result.bankTransfer, false);
    assert.equal(result.steps[1]!.detail, "Számla kiállítása");
    // the control: with something to pay it waits as before
    assert.equal(prepaid({}).steps[1]!.detail, TRANSFER_INVOICE_STEP);
  });
});

// kártya cc4a8ccb. MI PIROSÍT: az előzményekből nem derül ki, hogy és mikor mondták le a rendelést
describe("the cancellation in the history", () => {
  // after the status rows of the helper, so it has to come last
  const at = "2026-10-05T11:45:00.000Z";
  it("a canceled order has its own row, with the shop's time", () => {
    const history = detail({ status: "canceled", canceled_at: at }).history;
    assert.deepEqual(history.at(-1), {
      at,
      text: "Lemondva a webshopban",
      mail: null,
    });
  });

  it("neither the addresses, the method nor the point can be changed", () => {
    const gone = detail({ status: "canceled", canceled_at: at });
    for (const rule of [
      gone.addressEdit.billing,
      gone.addressEdit.shipping,
      gone.methodEdit,
      gone.pointEdit,
    ]) {
      assert.equal(rule.allowed, false);
      assert.match(rule.reason ?? "", /le van mondva a webshopban/);
    }
    assert.equal(detail({}).addressEdit.shipping.allowed, true);
  });

  it("and the switch to bank transfer is not offered", () => {
    assert.equal(
      detail({ status: "canceled", canceled_at: at }).transferSwitch.allowed,
      false,
    );
  });

  it("an open order has none, and an unsuccessful close says it with its own status row", () => {
    const rows = [
      detail({}),
      detail({ status: "canceled", canceled_at: at }, "closed_unsuccessfully"),
    ].flatMap((result) => result.history.map((entry) => entry.text));
    assert.ok(!rows.includes("Lemondva a webshopban"), rows.join(" | "));
  });
});

describe("paymentOf with a difference paid on a second collection", () => {
  const card = (over: Record<string, unknown> = {}) => ({
    status: "completed",
    amount: 4700,
    authorized_amount: 4700,
    captured_amount: 4700,
    refunded_amount: 0,
    payments: [{ provider_id: "pp_stripe_stripe", data: { id: "pi_first" } }],
    ...over,
  });
  const extra = (over: Record<string, unknown> = {}) =>
    card({
      amount: 2400,
      authorized_amount: 2400,
      captured_amount: 2400,
      payments: [{ provider_id: "pp_stripe_stripe", data: { id: "pi_extra" } }],
      ...over,
    });
  const read = (collections: unknown[], total = 7100) =>
    paymentOf(
      collections as MedusaOrderDetailRow["payment_collections"],
      total,
    );

  it("shows everything that was taken, and keeps the hold and the Stripe id of the first", () => {
    const payment = read([card(), extra()]);
    assert.equal(payment?.captured, 7100);
    assert.equal(payment?.authorized, 4700);
    assert.equal(payment?.toCapture, 7100);
    assert.equal(payment?.state, "CAPTURED");
    assert.equal(payment?.stripePaymentIntentId, "pi_first");
  });

  it("while the first is still a hold, what is to be taken is the rest", () => {
    const payment = read([
      card({ status: "authorized", captured_amount: 0 }),
      extra(),
    ]);
    assert.equal(payment?.state, "AUTHORIZED");
    assert.equal(payment?.captured, 2400);
    assert.equal(payment?.toCapture, 4700);
  });

  it("a refund of the difference leaves the waiting hold as it is", () => {
    const hold = card({ status: "authorized", captured_amount: 0 });
    const all = read([hold, extra({ refunded_amount: 2400 })], 4700);
    assert.equal(all?.state, "AUTHORIZED");
    assert.equal(all?.toCapture, 4700);
    assert.equal(all?.refunded, 2400);
    const part = read([hold, extra({ refunded_amount: 400 })], 6700);
    assert.equal(part?.state, "AUTHORIZED");
    assert.equal(part?.toCapture, 4700);
  });

  it("a refund on either collection is a part refund; the whole of both is a refund", () => {
    const second = read([card(), extra({ refunded_amount: 2400 })]);
    assert.equal(second?.state, "PARTIALLY_REFUNDED");
    assert.equal(second?.refunded, 2400);
    const first = read([card({ refunded_amount: 4700 }), extra()]);
    assert.equal(first?.state, "PARTIALLY_REFUNDED");
    const both = read([
      card({ refunded_amount: 4700 }),
      extra({ refunded_amount: 2400 }),
    ]);
    assert.equal(both?.state, "REFUNDED");
  });

  it("a canceled collection counts by its money only", () => {
    const empty = read([
      card(),
      extra({ status: "canceled", captured_amount: 0 }),
    ]);
    assert.equal(empty?.captured, 4700);
    // a called-off order: every collection is canceled, the money still shows
    const calledOff = read([
      card({ status: "canceled" }),
      extra({ status: "canceled" }),
    ]);
    assert.equal(calledOff?.captured, 7100);
  });
});
