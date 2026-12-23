import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { MedusaAdminClient } from "../integrations/medusa/medusa-admin.client.js";
import type { BillingDocumentStockRepository } from "./billing-document-stock.repository.js";
import type {
  WebshopInvoiceFacts,
  WebshopInvoiceGoods,
  WebshopInvoiceStockRepository,
} from "./webshop-invoice-stock.repository.js";
import {
  shopSettlementLines,
  unplacedSkus,
  WEBSHOP_STOCK_START_BY_MS,
  WebshopInvoiceStockService,
} from "./webshop-invoice-stock.service.js";

const ON = { WEBSHOP_STOCK_SETTLE: "on" };

function setup(
  options: {
    env?: NodeJS.ProcessEnv;
    facts?: Partial<WebshopInvoiceFacts> | null;
    stornoedInside?: boolean;
    goods?: WebshopInvoiceGoods[];
    settled?: boolean;
    bookFails?: boolean;
    shopFails?: boolean;
    /** How long the product locks took. */
    lockWaitMs?: number;
    clock?: { now: number };
  } = {},
) {
  const events: string[] = [];
  /** What the goods read was told about the packages with nothing to move. */
  const nothingToMoveAsked: (readonly string[] | undefined)[] = [];
  const facts: WebshopInvoiceFacts | null =
    options.facts === null
      ? null
      : {
          id: "inv_1",
          orderId: "order_1",
          userId: "user_1",
          storno: null,
          nothingToMoveLineIds: ["line_empty_package"],
          productIds: ["p2", "p1"],
          ...options.facts,
        };
  let reads = 0;
  const stock = {
    postIssuedInvoice: async (id: string) => {
      events.push(`book ${id}`);
      if (options.bookFails) throw new Error("booking failed");
      return { alreadyPosted: false, movedLines: 1 };
    },
    postStornoReturn: async (id: string) => {
      events.push(`return ${id}`);
      return { alreadyPosted: false, returnedLines: 1 };
    },
  } as unknown as BillingDocumentStockRepository;
  const repository = {
    facts: async () => {
      reads += 1;
      return facts && options.stornoedInside && reads > 1
        ? { ...facts, storno: { id: "st_1", invoiceNumber: "ST-1" } }
        : facts;
    },
    goods: async (_id: string, nothingToMove?: readonly string[]) => {
      nothingToMoveAsked.push(nothingToMove);
      return (
        options.goods ?? [
          { sku: "a", quantity: 2, moved: true },
          { sku: "b", quantity: 1, moved: false },
        ]
      );
    },
    marks: async () => ({ settled: options.settled ?? false, restored: false }),
    mark: async (_id: string, _user: string, mark: string, meta: unknown) => {
      events.push(`mark ${mark} ${JSON.stringify(meta)}`);
    },
    touch: async (ids: string[]) => {
      events.push(`touch ${ids.join(",")}`);
    },
    lock: async (ids: string[], job: () => Promise<unknown>) => {
      events.push(`lock ${ids.join(",")}`);
      if (options.clock) options.clock.now += options.lockWaitMs ?? 0;
      const result = await job();
      events.push("unlock");
      return result;
    },
  } as unknown as WebshopInvoiceStockRepository;
  const client = {
    order: async () => ({
      items: [
        { id: "item_a", variant_sku: "a", quantity: 2 },
        { id: "item_b", variant_sku: "b", quantity: 1 },
      ],
    }),
    orderStockSettlement: async (
      orderId: string,
      action: string,
      body: unknown,
    ) => {
      events.push(`shop ${action} ${orderId} ${JSON.stringify(body)}`);
      if (options.shopFails) throw new Error("timeout");
      return { status: action === "settle" ? "settled" : "closed" };
    },
  } as unknown as MedusaAdminClient;
  const service = new WebshopInvoiceStockService(
    stock,
    repository,
    { resolve: async () => ({ apiKey: "k" }) } as never,
    () => client,
    options.env ?? ON,
  );
  return { service, events, nothingToMoveAsked };
}

const SETTLE_A =
  'shop settle order_1 {"invoice_id":"inv_1","lines":[{"item_id":"item_a","quantity":2}]}';

describe("WebshopInvoiceStockService: the issued invoice", () => {
  it("books, then settles the moved goods only, inside the product lock", async () => {
    const { service, events } = setup();

    await service.postIssuedInvoice("inv_1", "user_1");

    assert.deepEqual(events, [
      "lock p2,p1",
      "book inv_1",
      SETTLE_A,
      'mark settled {"orderId":"order_1","status":"settled","lines":[{"item_id":"item_a","quantity":2}]}',
      "touch p2,p1",
      "unlock",
    ]);
  });

  it("the settlement asks for the goods with the packages that have nothing to move", async () => {
    const { service, nothingToMoveAsked } = setup();

    await service.postIssuedInvoice("inv_1", "user_1");

    assert.deepEqual(nothingToMoveAsked, [["line_empty_package"]]);
  });

  it("switched off, or another document, is the plain booking", async () => {
    for (const options of [{ env: {} }, { facts: null }]) {
      const { service, events } = setup(options);
      await service.postIssuedInvoice("inv_1", "user_1");
      assert.deepEqual(events, ["book inv_1"]);
    }
  });

  it("a failed booking asks the shop nothing", async () => {
    const { service, events } = setup({ bookFails: true });

    await assert.rejects(() => service.postIssuedInvoice("inv_1", "user_1"));

    assert.equal(
      events.some((event) => event.startsWith("shop")),
      false,
    );
  });

  it("a failed or timed-out settlement keeps the booking and leaves no mark, for the sweep", async () => {
    const { service, events } = setup({ shopFails: true });

    const booked = await service.postIssuedInvoice("inv_1", "user_1");

    assert.deepEqual(booked, { alreadyPosted: false, movedLines: 1 });
    assert.equal(
      events.some((event) => event.startsWith("mark")),
      false,
    );
  });

  it("nothing moved: marked done without asking the shop", async () => {
    const { service, events } = setup({
      goods: [{ sku: "a", quantity: 1, moved: false }],
    });

    await service.postIssuedInvoice("inv_1", "user_1");

    assert.equal(
      events.some((event) => event.startsWith("shop")),
      false,
    );
    assert.ok(events.some((event) => event.includes("nothing_to_settle")));
  });

  it("an invoice storno'd meanwhile is neither booked nor settled", async () => {
    const { service, events } = setup({ stornoedInside: true });

    await service.postIssuedInvoice("inv_1", "user_1");

    assert.deepEqual(events, ["lock p2,p1", "unlock"]);
  });
});

describe("WebshopInvoiceStockService: what the order does not take, and a late lock", () => {
  it("a moved SKU the order does not carry is marked for attention next to the settlement", async () => {
    const { service, events } = setup({
      goods: [
        { sku: "a", quantity: 2, moved: true },
        { sku: "renamed", quantity: 1, moved: true },
      ],
    });

    await service.postIssuedInvoice("inv_1", "user_1");

    assert.ok(
      events.includes('mark unplaced {"orderId":"order_1","skus":["renamed"]}'),
      events.join(" | "),
    );
    assert.ok(events.some((event) => event.startsWith("mark settled")));
  });

  it("work that would start too late for the lock's time does not start", async (t) => {
    for (const run of [
      (service: WebshopInvoiceStockService) =>
        service.postIssuedInvoice("inv_1", "user_1"),
      (service: WebshopInvoiceStockService) =>
        service.postStornoReturn("inv_1", "st_1", "ST-1", "user_1"),
    ]) {
      const clock = { now: 1_000 };
      const mocked = t.mock.method(Date, "now", () => clock.now);
      const { service, events } = setup({
        clock,
        lockWaitMs: WEBSHOP_STOCK_START_BY_MS + 1,
      });
      await assert.rejects(() => run(service), /túl sokáig/);
      assert.ok(
        !events.some((event) => /^(book|return|shop|mark)/.test(event)),
        events.join(" | "),
      );
      mocked.mock.restore();
    }
  });
});

describe("unplacedSkus", () => {
  it("names the SKUs whose invoiced pieces did not all land on a line", () => {
    const items = [{ id: "i1", variant_sku: "a" }];
    assert.deepEqual(
      unplacedSkus(
        items,
        [
          { sku: "a", quantity: 2 },
          { sku: "b", quantity: 1 },
        ],
        [{ item_id: "i1", quantity: 1 }],
      ),
      ["a", "b"],
    );
    assert.deepEqual(
      unplacedSkus(
        items,
        [{ sku: "a", quantity: 1 }],
        [{ item_id: "i1", quantity: 1 }],
      ),
      [],
    );
  });
});

describe("WebshopInvoiceStockService: the storno", () => {
  it("the shop restores every mapped line first, then the OS takes the goods back", async () => {
    const { service, events } = setup();

    await service.postStornoReturn("inv_1", "st_1", "ST-1", "user_1");

    assert.deepEqual(events.slice(0, 3), [
      "lock p2,p1",
      'shop restore order_1 {"invoice_id":"inv_1","lines":[{"item_id":"item_a","quantity":2},{"item_id":"item_b","quantity":1}]}',
      "return inv_1",
    ]);
    assert.ok(events.some((event) => event.startsWith("mark restored")));
  });

  it("a failed restore returns nothing to the OS: the shop never offers the promised piece twice", async () => {
    const { service, events } = setup({ shopFails: true });

    await assert.rejects(() =>
      service.postStornoReturn("inv_1", "st_1", "ST-1", "user_1"),
    );

    assert.equal(
      events.some((event) => event.startsWith("return")),
      false,
    );
  });

  it("switched off: a settled invoice is still restored, an unsettled one only returns", async () => {
    const settled = setup({ env: {}, settled: true });
    await settled.service.postStornoReturn("inv_1", "st_1", "ST-1", "user_1");
    assert.ok(settled.events.some((event) => event.startsWith("shop restore")));

    const plain = setup({ env: {} });
    await plain.service.postStornoReturn("inv_1", "st_1", "ST-1", "user_1");
    assert.deepEqual(plain.events, ["return inv_1"]);
  });
});

describe("shopSettlementLines", () => {
  it("gives each order line at most its own quantity of the invoiced SKU, whole pieces only", () => {
    assert.deepEqual(
      shopSettlementLines(
        [
          { id: "i1", variant_sku: "a", quantity: 2 },
          { id: "i2", variant_sku: "a", quantity: 2 },
          { id: "i3", variant_sku: null, quantity: 1 },
          { id: "i4", variant_sku: "c", quantity: 1 },
        ],
        [
          { sku: "a", quantity: 1 },
          { sku: "a", quantity: 2 },
        ],
      ),
      [
        { item_id: "i1", quantity: 2 },
        { item_id: "i2", quantity: 1 },
      ],
    );
  });
});
