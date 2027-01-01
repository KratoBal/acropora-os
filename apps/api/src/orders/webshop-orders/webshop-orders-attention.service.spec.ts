import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import {
  MedusaAdminHttpError,
  type MedusaAdminClient,
  type MedusaOrderAttention,
} from "../../integrations/medusa/medusa-admin.client.js";
import { MedusaConnectionError } from "../../integrations/medusa/medusa-connection.types.js";
import type { MedusaCredentialProvider } from "../../integrations/medusa/medusa-credential.provider.js";
import type { WebshopParcelService } from "../../integrations/carriers/webshop-parcel.service.js";
import type {
  PickupClosedRow,
  WebshopOrdersRepository,
} from "./webshop-orders.repository.js";
import type { SignalSettlementRow } from "./webshop-order-signals.rules.js";
import { WebshopOrdersController } from "./webshop-orders.controller.js";
import { WebshopOrdersService } from "./webshop-orders.service.js";

/*
  A FIGYELMET KÉRŐ RENDELÉSEK (commerce-audit-p1, P1/6). MI PIROSÍT: ha a
  várakozás nem percben jön át; ha egy rendelés nélküli sor eldobódik; ha a
  webshop hibája vagy a hiányzó kapcsolat elviszi a rendelés-lista oldalát
  (500) ahelyett, hogy `available: false` lenne; ha a hiba "nincs teendő"-nek
  látszik (üres lista, `available: true`); ha az OS a figyelmeztetésből bármit
  ír vagy zár; ha a végpont a `:id` útvonal alatt olvasódna rendelés-azonosítónak.
*/
const ATTENTION: MedusaOrderAttention = {
  generated_at: "2026-10-27T16:00:00.000Z",
  count: 2,
  items: [
    {
      kind: "pickup_missing",
      order_id: "order_1",
      display_id: 57,
      parent_cart_id: "cart_s",
      pickup_cart_id: "cart_p",
      since: "2026-10-27T15:00:00.000Z",
      minutes: 60,
    },
    {
      kind: "pickup_missing",
      order_id: null,
      display_id: null,
      parent_cart_id: "cart_s2",
      pickup_cart_id: "cart_p2",
      since: "2026-10-27T14:00:00.000Z",
      minutes: 120,
    },
  ],
};

/** The OS's own entries with the stock settlement switched off, as in a plain test run. */
const OWN = { stock: "off", closedPickups: "read" };

type Closed = {
  rows: PickupClosedRow[] | Error;
  invoices?: Record<string, unknown>;
  externals?: Record<string, unknown>;
  receipts?: Record<string, unknown>;
  balances?: Record<string, unknown>;
  orders?: Record<string, unknown>;
  settled?: Pick<SignalSettlementRow, "orderId" | "signal" | "basis">[];
  /** The last cancelled invoice of an order. */
  cancelled?: Record<string, unknown>;
};

function service(options: {
  body?: MedusaOrderAttention;
  fail?: "http404" | "http502" | "credential";
  /** The pickups closed without money or invoice, and what the OS and the shop know of them. */
  closed?: Closed;
  /** The invoices whose stock is not settled, or the error of reading them. */
  stock?: { orderId: string; missing: "settle"; since: Date }[] | Error;
}) {
  const closed = options.closed;
  const asked: string[] = [];
  let atOnce = 0;
  const client = {
    order: async (id: string) => {
      asked.push(id);
      assert.ok(++atOnce <= 5, "at most five orders are read at once");
      await new Promise((resolve) => setImmediate(resolve));
      atOnce--;
      const order = closed?.orders?.[id];
      if (order === "never") return new Promise(() => {});
      if (order instanceof Error) throw order;
      return order ?? null;
    },
    orderAttention: async () => {
      asked.push("the shop's list");
      if (options.fail === "http404")
        throw new MedusaAdminHttpError(404, "not found");
      if (options.fail === "http502")
        throw new MedusaAdminHttpError(502, "bad gateway");
      return options.body ?? ATTENTION;
    },
  } as unknown as MedusaAdminClient;
  const credentials = {
    resolve: async () => {
      if (options.fail === "credential")
        throw new MedusaConnectionError(
          "MEDUSA_CONNECTION_CONFIGURATION_MISSING",
        );
      return { apiKey: "sk_test", source: "database", revision: "r1" };
    },
  } as unknown as MedusaCredentialProvider;
  const known = (rows?: Record<string, unknown>) => async (ids: string[]) =>
    new Map(Object.entries(rows ?? {}).filter(([id]) => ids.includes(id)));
  const repository = {
    pickupsClosedUnsettled: async () => {
      if (closed?.rows instanceof Error) throw closed.rows;
      return closed?.rows ?? [];
    },
    pendingInvoiceStock: async () => {
      if (options.stock instanceof Error) throw options.stock;
      return options.stock ?? [];
    },
    unplacedInvoiceStock: async () => [],
    settlingInvoices: known(closed?.invoices),
    externalInvoices: known(closed?.externals),
    transferReceipts: known(closed?.receipts),
    balanceReceipts: known(closed?.balances),
    cancelledInvoices: known(closed?.cancelled),
    signalSettlements: async (ids: string[]) =>
      (closed?.settled ?? []).filter((row) => ids.includes(row.orderId)),
  };
  const orders = new WebshopOrdersService(
    credentials,
    repository as unknown as WebshopOrdersRepository,
    {} as unknown as WebshopParcelService,
    {} as never,
    () => client,
  );
  return Object.assign(orders, { asked });
}

describe("WebshopOrdersService.attention", () => {
  it("gives the webshop's list on the OS's names, the wait in minutes", async () => {
    const result = await service({}).attention();
    assert.equal(result.available, true);
    assert.equal(result.count, 2);
    assert.deepEqual(result.items, [
      {
        kind: "pickup_missing",
        orderId: "order_1",
        displayId: 57,
        since: "2026-10-27T15:00:00.000Z",
        waiting: 60,
        retryStopped: null,
      },
      {
        kind: "pickup_missing",
        orderId: null,
        displayId: null,
        since: "2026-10-27T14:00:00.000Z",
        waiting: 120,
        retryStopped: null,
      },
    ]);
  });

  it("carries the mark of a stopped retry through, and an older webshop without the field gives null", async () => {
    const mark = {
      at: "2026-10-27T13:00:00.000Z",
      reason: "customer cancelled",
      by: "user_1",
    };
    const result = await service({
      body: {
        generated_at: "x",
        count: 2,
        items: [
          { ...ATTENTION.items[0]!, retry_stopped: mark },
          { ...ATTENTION.items[1]!, retry_stopped: null },
        ],
      },
    }).attention();
    assert.deepEqual(result.items[0]!.retryStopped, mark);
    assert.equal(result.items[1]!.retryStopped, null);
    // ATTENTION's items have no retry_stopped field at all: an older webshop
    const older = await service({}).attention();
    assert.equal(older.items[0]!.retryStopped, null);
  });

  it("marks an entry whose shipped order is called off, and none for an older webshop", async () => {
    const result = await service({
      body: {
        generated_at: "x",
        count: 2,
        items: [
          { ...ATTENTION.items[0]!, parent_canceled: true },
          { ...ATTENTION.items[1]!, parent_canceled: false },
        ],
      },
    }).attention();
    assert.equal(result.items[0]!.calledOff, true);
    assert.equal(result.items[1]!.calledOff, undefined);
    const older = await service({}).attention();
    assert.equal(older.items[0]!.calledOff, undefined);
  });

  it("carries the live pickup order of a closed shipped order, and whether nothing was taken", async () => {
    const result = await service({
      body: {
        generated_at: "x",
        count: 1,
        items: [
          {
            ...ATTENTION.items[0]!,
            kind: "closed_pickup_live",
            pickup_order: { order_id: "order_p", display_id: 61 },
            card_unpaid: true,
          },
        ],
      },
    }).attention();
    assert.equal(result.items[0]!.kind, "closed_pickup_live");
    assert.deepEqual(result.items[0]!.pickupOrder, {
      orderId: "order_p",
      displayId: 61,
    });
    assert.equal(result.items[0]!.cardUnpaid, true);
    const plain = await service({}).attention();
    assert.equal(plain.items[0]!.pickupOrder, undefined);
    assert.equal(plain.items[0]!.cardUnpaid, undefined);
  });

  it("carries a live order's card refund the bank sent back, and nothing where the webshop sends none (909d3764)", async () => {
    const result = await service({
      body: {
        generated_at: "x",
        count: 1,
        items: [
          {
            ...ATTENTION.items[0]!,
            kind: "card_refund_sent_back",
            parent_cart_id: null,
            pickup_cart_id: null,
            card_refund: {
              amount: 3000,
              stripe_refund_id: "re_1",
              shared: true,
            },
          },
        ],
      },
    }).attention();
    assert.equal(result.items[0]!.kind, "card_refund_sent_back");
    assert.deepEqual(result.items[0]!.cardRefund, {
      amount: 3000,
      stripeRefundId: "re_1",
      shared: true,
    });
    assert.equal("covered" in result.items[0]!.cardRefund!, false);
    const known = await service({
      body: {
        ...ATTENTION,
        items: [
          {
            ...ATTENTION.items[0]!,
            card_refund: {
              amount: 3000,
              stripe_refund_id: "re_1",
              shared: true,
              covered: false,
            },
          },
        ],
      },
    }).attention();
    assert.equal(known.items[0]!.cardRefund!.covered, false);
    const older = await service({}).attention();
    assert.equal("cardRefund" in older.items[0]!, false);
  });

  it("an empty list from the webshop is available and empty: nothing needs attention", async () => {
    const result = await service({
      body: { generated_at: "x", count: 0, items: [] },
    }).attention();
    assert.deepEqual(result, {
      available: true,
      own: OWN,
      count: 0,
      items: [],
    });
  });

  it("a webshop that does not know the endpoint yet (404) is unavailable with the reason not_found: expected, the live webshop deploy is frozen", async () => {
    const result = await service({ fail: "http404" }).attention();
    assert.deepEqual(result, {
      available: false,
      reason: "not_found",
      own: OWN,
      count: 0,
      items: [],
    });
  });

  it("an error from the webshop or a missing connection is unavailable with the reason error: not 'nothing to do', and not an error of the OS", async () => {
    for (const fail of ["http502", "credential"] as const) {
      const result = await service({ fail }).attention();
      assert.deepEqual(
        result,
        { available: false, reason: "error", own: OWN, count: 0, items: [] },
        fail,
      );
    }
  });
});

/*
  WHAT THE OS COULD READ OF ITS OWN ENTRIES (card d00ed502). RED when: a failed read, a switched-off settlement, a missing start and a real
  "none" cannot be told apart from the answer; the failure of one part takes the others off the list; the answer is lost with the shop's list.
*/
describe("whether the OS could read its own entries, on the attention list", () => {
  const NONE = { generated_at: "x", count: 0, items: [] };
  const SINCE = "2027-01-06T08:00:00.000Z";
  const withSettle = async <T>(since: string, run: () => Promise<T>) => {
    process.env["WEBSHOP_STOCK_SETTLE"] = "on";
    process.env["WEBSHOP_STOCK_SETTLE_SINCE"] = since;
    try {
      return await run();
    } finally {
      delete process.env["WEBSHOP_STOCK_SETTLE"];
      delete process.env["WEBSHOP_STOCK_SETTLE_SINCE"];
    }
  };
  const pending = [
    { orderId: "order_1", missing: "settle" as const, since: new Date(SINCE) },
  ];

  it("none found, a failed read, a missing start and a switched-off settlement are four answers", async () => {
    const own = async (
      since: string,
      stock: Parameters<typeof service>[0]["stock"],
    ) =>
      withSettle(since, async () => {
        const result = await service({ body: NONE, stock }).attention();
        return [result.count, result.own];
      });
    assert.deepEqual(await own(SINCE, []), [
      0,
      { stock: "read", stockSince: SINCE, closedPickups: "read" },
    ]);
    assert.deepEqual(await own(SINCE, pending), [
      1,
      { stock: "read", stockSince: SINCE, closedPickups: "read" },
    ]);
    assert.deepEqual(await own(SINCE, new Error("timeout")), [
      0,
      { stock: "error", closedPickups: "read" },
    ]);
    for (const since of ["", "holnap"])
      assert.deepEqual(
        await own(since, pending),
        [0, { stock: "no_start", closedPickups: "read" }],
        since,
      );
    const off = await service({ body: NONE, stock: pending }).attention();
    assert.deepEqual([off.count, off.own], [0, OWN]);
  });

  it("the pickups' failed read is said beside the stock's entries, with and without the shop's list", async () => {
    for (const fail of [undefined, "http502", "http404"] as const) {
      const result = await withSettle(SINCE, () =>
        service({
          body: NONE,
          ...(fail && { fail }),
          stock: pending,
          closed: { rows: new Error("timeout") },
        }).attention(),
      );
      assert.deepEqual(
        [result.available, result.items.map((item) => item.kind), result.own],
        [
          fail === undefined,
          ["invoice_stock_missing"],
          { stock: "read", stockSince: SINCE, closedPickups: "error" },
        ],
      );
    }
  });
});

/*
  THE PICKUPS CLOSED WITHOUT THEIR MONEY OR THEIR INVOICE (card 17b5e4ae). RED when: one of them is not on the list, or the two are told as one;
  one that has been settled since stays on it (the transfer or the invoice in the OS, the card in the shop); one canceled in the shop
  stays; an order that cannot be read, is not found or comes late takes the others with it, or drops out as if it were settled; the shop is asked about an order the OS
  can settle by itself.
*/
describe("the pickups closed without money or invoice, on the attention list", () => {
  const AT = "2026-12-29T10:00:00.000Z";
  const row = (
    orderId: string,
    unpaid: PickupClosedRow["unpaid"],
    invoice: PickupClosedRow["invoice"] = null,
  ): PickupClosedRow => ({
    orderId,
    at: AT,
    by: "Kis Anna",
    invoice,
    receiptNumber: null,
    unpaid,
  });
  const order = (
    display_id: number,
    provider_id: string,
    over: { status?: string; captured?: number; parent?: string } = {},
  ) => ({
    display_id,
    status: over.status ?? "pending",
    total: 1000,
    discount_total: 0,
    credit_lines: [],
    metadata: over.parent ? { acropora_parent_order_id: over.parent } : null,
    payment_collections: [
      {
        status: over.captured ? "completed" : "awaiting",
        amount: 1000,
        authorized_amount: over.captured ?? 0,
        captured_amount: over.captured ?? 0,
        refunded_amount: 0,
        payments: [{ id: "pay_1", provider_id, data: null }],
      },
    ],
  });
  const TRANSFER = "pp_acropora_transfer";
  const CARD = "pp_stripe_stripe";
  const NONE = { generated_at: "x", count: 0, items: [] };
  const of = async (
    closed: Closed,
    options: Parameters<typeof service>[0] = {},
  ) => {
    const orders = service({ body: NONE, ...options, closed });
    const result = await orders.attention();
    assert.equal(result.count, result.items.length);
    return {
      result,
      asked: orders.asked.filter((id) => id !== "the shop's list"),
      said: result.items.map((item) => [item.displayId, item.closedPickup]),
    };
  };
  const by = "Kis Anna";

  it("lists both kinds, each by what is missing", async () => {
    const { result, said } = await of({
      rows: [
        row("order_1", "transfer"),
        row("order_2", null, "later"),
        row("order_3", "shared_card", "later"),
      ],
      invoices: { order_1: { status: "ISSUED", number: "A-1" } },
      orders: {
        order_1: order(1, TRANSFER),
        order_2: order(2, "pp_system_default", {
          captured: 1000,
        }),
        order_3: order(3, CARD, { parent: "order_9" }),
      },
    });
    assert.deepEqual(said, [
      [1, { unpaid: "transfer", by }],
      [2, { invoiceMissing: true, by }],
      [3, { unpaid: "shared_card", invoiceMissing: true, by }],
    ]);
    const { closedPickup: _said, waiting, ...item } = result.items[0]!;
    assert.deepEqual(item, {
      kind: "pickup_closed_unsettled",
      orderId: "order_1",
      displayId: 1,
      since: AT,
      retryStopped: null,
    });
    assert.ok(waiting > 0);
  });

  it("drops the ones settled since, and asks the shop only where the OS cannot know", async () => {
    const issued = { status: "ISSUED", number: "A-1" };
    const { said, asked } = await of({
      rows: [
        row("receipt", "transfer"),
        row("balance", "balance"),
        row("feed", "transfer", "later"),
        row("invoiced", null, "later"),
        row("draft", null, "later"),
        row("advance", "transfer"),
        row("card", "shared_card"),
        row("canceled", "card"),
        row("gone", "card"),
        row("gone_too", "card"),
      ],
      receipts: { receipt: { advance: false }, advance: { advance: true } },
      balances: { balance: {} },
      externals: {
        feed: { number: "SZ-1", kindCode: "SZ", paid: true },
        // an advance invoice does not settle the order
        draft: { number: "ES-1", kindCode: "ES", paid: false },
      },
      invoices: { invoiced: issued, draft: { status: "DRAFT", number: null } },
      orders: {
        draft: order(5, TRANSFER, { captured: 1000 }),
        advance: order(6, TRANSFER),
        card: order(7, CARD, { captured: 1000, parent: "order_9" }),
        canceled: order(8, CARD, { status: "canceled" }),
      },
    });
    assert.deepEqual(said, [
      [5, { invoiceMissing: true, by }],
      [6, { unpaid: "balance", by }],
      // the shop does not find them: that is not a cancellation, so they stay
      [null, { unpaid: "card", by }],
      [null, { unpaid: "card", by }],
    ]);
    assert.deepEqual(asked, [
      "draft",
      "advance",
      "card",
      "canceled",
      "gone",
      "gone_too",
    ]);
  });

  it("an order the shop cannot give now stands as it was closed, and the others beside it", async () => {
    const { said } = await of({
      rows: [row("order_1", "card"), row("order_2", "transfer")],
      orders: { order_1: new Error("HTTP 502"), order_2: order(2, TRANSFER) },
    });
    assert.deepEqual(said, [
      [null, { unpaid: "card", by }],
      [2, { unpaid: "transfer", by }],
    ]);
    // without the shop's own list they still stand
    const alone = await of(
      { rows: [row("order_1", "card")] },
      { fail: "credential" },
    );
    assert.equal(alone.result.available, false);
    assert.deepEqual(alone.said, [[null, { unpaid: "card", by }]]);
  });

  it("waits five seconds for the shop at most: what has not come stands as it was closed, and no more is asked", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const ids = ["1", "2", "3", "4", "5", "6"].map((n) => `order_${n}`);
      const orders = service({
        body: NONE,
        closed: {
          rows: ids.map((id) => row(id, "card")),
          orders: {
            order_1: order(1, CARD, { status: "canceled" }),
            order_2: "never",
          },
        },
      });
      let done = false;
      const result = orders.attention().finally(() => (done = true));
      const settle = async () => {
        for (let i = 0; i < 20; i += 1)
          await new Promise((resolve) => setImmediate(resolve));
      };
      await settle();
      // the shop's own list does not wait for the closed pickups
      assert.ok(orders.asked.includes("the shop's list"));
      mock.timers.tick(4_999);
      await settle();
      assert.equal(done, false);
      mock.timers.tick(1);
      assert.deepEqual(
        (await result).items.map((item) => item.orderId),
        ids.slice(1),
      );
      assert.ok(!orders.asked.includes("order_6"));
    } finally {
      mock.timers.reset();
    }
  });

  // card 95d0169f. RED when: a settled one stays; settling one half hides the other; a settling of another order, or of a fact that has changed since, hides it
  it("what was settled by hand is off the list, until the fact it was settled for changes", async () => {
    const settled = (
      orderId: string,
      signal: SignalSettlementRow["signal"],
      basis: string,
    ) => ({ orderId, signal, basis });
    const { said } = await of({
      rows: [
        row("paid", "transfer"),
        row("half", "transfer", "later"),
        row("other", "transfer"),
        row("waived", "transfer", "later"),
        row("changed", "transfer"),
        row("again", null, "later"),
        row("returned", null, "later"),
        row("unread", "transfer"),
        row("not found", "transfer"),
      ],
      receipts: { changed: { advance: true } },
      cancelled: { again: { id: "inv_2" }, returned: { id: "inv_1" } },
      settled: [
        settled("paid", "pickup_unpaid", "transfer"),
        settled("half", "pickup_unpaid", "transfer"),
        settled("changed", "pickup_unpaid", "transfer"),
        settled("waived", "invoice", "none"),
        settled("again", "invoice", "inv_1"),
        settled("returned", "invoice", "inv_1"),
        settled("unread", "pickup_unpaid", "balance"),
        settled("not found", "pickup_unpaid", "transfer"),
      ],
      orders: {
        paid: order(1, TRANSFER),
        half: order(2, TRANSFER),
        other: order(3, TRANSFER),
        changed: order(4, TRANSFER),
        waived: order(7, TRANSFER),
        again: order(5, TRANSFER, { captured: 1000 }),
        returned: order(6, TRANSFER, { captured: 1000 }),
        unread: new Error("HTTP 502"),
        "not found": null,
      },
    });
    assert.deepEqual(said, [
      [2, { invoiceMissing: true, by }],
      [3, { unpaid: "transfer", by }],
      [7, { unpaid: "transfer", by }],
      [4, { unpaid: "balance", by }],
      [5, { invoiceMissing: true, by }],
    ]);
  });

  it("an unreadable journal leaves the shop's list alone", async () => {
    const { result } = await of(
      { rows: new Error("database") },
      { body: ATTENTION },
    );
    assert.equal(result.available, true);
    assert.equal(result.count, 2);
  });
});

describe("the attention route", () => {
  it("is declared before the :id routes, so the word is not read as an order id", () => {
    const methods = Object.getOwnPropertyNames(
      WebshopOrdersController.prototype,
    );
    assert.ok(methods.includes("attention"));
    // Nest registers routes in the order the methods were declared
    assert.ok(
      methods.indexOf("attention") < methods.indexOf("detail") ||
        !methods.includes("detail"),
    );
  });
});
