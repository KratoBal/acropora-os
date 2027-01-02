import "reflect-metadata";

import assert from "node:assert/strict";
import {
  PERSONAL_DELIVERY_REASON,
  WEBSHOP_STALE_THRESHOLD_DEFAULTS,
  type WebshopOrderStatus,
  type WebshopStaleThreshold,
  type WebshopStatusMailOutcome,
  type WebshopSignalRef,
  type WebshopSignalSettleInput,
} from "@acropora/types";
import { describe, it } from "node:test";

import {
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";

import {
  MedusaAdminHttpError,
  type MedusaAdminClient,
  type MedusaOrderOverviewRow,
} from "../../integrations/medusa/medusa-admin.client.js";
import { MedusaConnectionError } from "../../integrations/medusa/medusa-connection.types.js";
import type { MedusaCredentialProvider } from "../../integrations/medusa/medusa-credential.provider.js";
import type { WebshopParcelService } from "../../integrations/carriers/webshop-parcel.service.js";
import type {
  SoldGiftCards,
  WebshopGiftCardSaleService,
} from "../../billing/webshop-gift-card-sale.service.js";
import type { SignalSettlementRow } from "./webshop-order-signals.rules.js";
import type {
  LinePriceTrace,
  WebshopOrdersRepository,
} from "./webshop-orders.repository.js";
import {
  STORE_PICKUP_METHOD,
  type ConfirmationTrace,
} from "./webshop-orders.rules.js";
import {
  OVERVIEW_MAX_PAGES,
  OVERVIEW_PAGE_SIZE,
  WebshopOrdersService,
} from "./webshop-orders.service.js";

/*
  A WEBSHOP RENDELÉSLISTA OLVASÁSA. MI PIROSÍT: a lapozás a teljes darabszám
  előtt megáll, vagy utána is kérdez; a körönkénti határnál nem jelez
  `truncated`-et (akkor egy csonka lista teljesnek látszana); a webshop hibája
  vagy a hiányzó kulcs 500-at ad 503 helyett; a számlálók a szűrők után
  számolódnak; a lap nem a kért szelet.
*/
const NOW = new Date("2026-10-05T12:00:00.000Z");
/** A tárolt küszöbök a hamis repositoryban; teszt állíthatja. */
const thresholdsNow: { list: WebshopStaleThreshold[] } = {
  list: [...WEBSHOP_STALE_THRESHOLD_DEFAULTS],
};
/** A tárolt díjbekérők a hamis repositoryban; teszt állíthatja. */
const proformasNow: { map: Map<string, unknown> } = { map: new Map() };
const receiptsNow: { map: Map<string, unknown> } = { map: new Map() };
const externalsNow: { map: Map<string, unknown> } = { map: new Map() };
const tracesNow: { asked: string[][]; map: Map<string, ConfirmationTrace[]> } =
  { asked: [], map: new Map() };
/** Az aktív készlethiányok a hamis repositoryban (rendelésenként), és hogy melyik azonosítókra kérdezett a lista. */
const shortagesNow: {
  map: Map<string, { open: number; agreed: number }>;
  asked: string[][];
} = { map: new Map(), asked: [] };
/** The orders' invoices, the ones closed on a receipt, and how the list asked for the invoices. */
const invoicesNow: {
  map: Map<string, unknown>;
  receipts: Set<string>;
  asked: number[];
} = { map: new Map(), receipts: new Set(), asked: [] };
/** Az OS készlete cikkszámonként a hamis repositoryban (a rendelés-adatlap tételjelzőjéhez, task os-webshop-rendeles-keszlet-jelzo). */
const stockNow: { map: Map<string, number> } = { map: new Map() };
/** What was settled by hand on the order. */
const signalsNow: {
  rows: SignalSettlementRow[];
  /** The last cancelled invoice of an order. */
  cancelled: Map<string, string>;
} = { rows: [], cancelled: new Map() };
const NO_AUDIT = {
  recordStatusChange: async () => undefined,
  // the order's invoice, or its issued final invoice (S4): the fake's own invoices here
  settlingInvoices(
    this: { invoices: (ids: string[]) => unknown },
    ids: string[],
  ) {
    return this.invoices(ids);
  },
  invoices: async (ids: string[]) => {
    invoicesNow.asked.push(ids.length);
    return new Map([...invoicesNow.map].filter(([id]) => ids.includes(id)));
  },
  closedOnReceipt: async (ids: string[]) =>
    new Set(ids.filter((id) => invoicesNow.receipts.has(id))),
  cancelledInvoices: async (ids: string[]) =>
    new Map(
      [...signalsNow.cancelled]
        .filter(([order]) => ids.includes(order))
        .map(([order, id]) => [order, { id, number: "E-1", feedOnly: false }]),
    ),
  unplacedInvoiceStock: async () => [],
  staleThresholds: async () => thresholdsNow.list,
  osCustomerByKey: async () => null,
  internalNote: async () => null,
  proformas: async () => proformasNow.map,
  transferReceipts: async () => receiptsNow.map,
  // no balance after an advance in these cases (S3)
  balanceReceipts: async () => new Map(),
  externalInvoices: async () => externalsNow.map,
  signalSettlements: async () => signalsNow.rows,
  confirmationTraces: async (ids: string[]) => {
    tracesNow.asked.push([...ids]);
    return tracesNow.map;
  },
  discardedMailOrders: async (template: string) =>
    new Set(template === "order-status-confirmed" ? ["order_3"] : []),
  activeShortages: async (ids: string[]) => {
    shortagesNow.asked.push([...ids]);
    return shortagesNow.map;
  },
  stockOnHandBySku: async () => stockNow.map,
  linePriceTraces: async () => [],
} as unknown as WebshopOrdersRepository;
/** No called-off order here sold a gift card, so nobody may ask. */
const NO_GIFT_CARDS = {
  sold: async () => assert.fail("the gift cards are not needed"),
} as unknown as WebshopGiftCardSaleService;
type OverviewQuestion = { limit: number; offset: number; orderId?: string };
const NO_PARCELS = {
  activeParcelsFor: async () => ({}),
} as unknown as WebshopParcelService;
const order = (n: number, status = "confirmed"): MedusaOrderOverviewRow => ({
  id: `order_${n}`,
  display_id: n,
  created_at: new Date(Date.UTC(2026, 9, 1) + n * 60_000).toISOString(),
  total: 1000 + n,
  email: `vevo${n}@example.hu`,
  currency_code: "huf",
  customer_name: `Vevő ${n}`,
  phone: null,
  business_status: {
    code: status,
    label: null,
    changed_at: "2026-10-05T11:00:00.000Z",
  },
  shipping_method: n % 2 ? "Foxpost csomagpont" : "Bolti átvétel",
  pickup_point: null,
  payment: null,
  related_order: null,
  customer_signals: {
    is_new_customer: false,
    unsuccessful_closed_order_count: 0,
    has_other_open_order: false,
    purchased_without_registration: false,
  },
});

function service(
  orders: MedusaOrderOverviewRow[],
  options: {
    fail?: "http" | "credential";
    /** The shop's stuck mails, newest first; an error: the list cannot be read. */
    stuck?: { template: string; resource_id: string }[] | Error;
    /** A shop before card 5f3248f4: it refuses the questions it does not know. */
    older?: boolean;
    /** What happens in the shop after the n-th page (from 1) was given out. */
    after?: (page: number, orders: MedusaOrderOverviewRow[]) => void;
    /** What it gives as handed over; by default the ones among `orders`. An error: that read fails. */
    handedOver?: { id: string; status: string }[] | Error;
  } = {},
) {
  const asked: { limit: number; offset: number }[] = [];
  const askedHandedOver: number[] = [];
  const canceled = (row: MedusaOrderOverviewRow) => row.status === "canceled";
  // commerce `order-current-ids.ts` and `order-handed-over.ts`
  const current = () =>
    orders.filter(
      (row) =>
        (!canceled(row) &&
          !`${row.business_status.code}`.startsWith("closed")) ||
        row.transfer_refund === "due",
    );
  const handedOver =
    options.handedOver ??
    orders.flatMap((row) =>
      !canceled(row) &&
      ["out_for_delivery", "closed"].includes(`${row.business_status.code}`)
        ? { id: row.id, status: `${row.business_status.code}` }
        : [],
    );
  const askedStuck: number[] = [];
  const client = {
    stuckMails: async (page: { limit: number; offset: number }) => {
      askedStuck.push(page.offset);
      const stuck = options.stuck ?? [];
      if (stuck instanceof Error) throw stuck;
      return {
        items: stuck.slice(page.offset, page.offset + page.limit),
        count: stuck.length,
      };
    },
    handedOverOrders: async (page: { limit: number; offset: number }) => {
      askedHandedOver.push(page.offset);
      if (options.older) throw new MedusaAdminHttpError(404, "not found");
      if (handedOver instanceof Error) throw handedOver;
      const found = handedOver.slice(page.offset, page.offset + page.limit);
      return { orders: found, count: found.length ? handedOver.length : 0 };
    },
    orderOverview: async (page: {
      limit: number;
      offset: number;
      view?: "current";
      orderIds?: string[];
    }) => {
      asked.push(page);
      if (options.fail === "http")
        throw new MedusaAdminHttpError(502, "bad gateway");
      if (options.older && (page.view || page.orderIds))
        throw new MedusaAdminHttpError(400, "Unrecognized key");
      const found = page.orderIds
        ? page.orderIds.flatMap(
            (id) => orders.find((row) => row.id === id) ?? [],
          )
        : page.view
          ? current()
          : orders;
      const answer = {
        orders: found.slice(page.offset, page.offset + page.limit),
        count: found.length,
        offset: page.offset,
        limit: page.limit,
      };
      options.after?.(asked.length, orders);
      return answer;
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
  return {
    orders: new WebshopOrdersService(
      credentials,
      NO_AUDIT,
      NO_PARCELS,
      NO_GIFT_CARDS,
      () => client,
    ),
    asked,
    askedStuck,
    askedHandedOver,
  };
}

describe("WebshopOrdersService.list", () => {
  it("reads pages until the webshop's count, and not one more", async () => {
    const all = Array.from({ length: 150 }, (_, n) => order(n + 1));
    const { orders, asked } = service(all);
    const result = await orders.list({ view: "all", pageSize: 100 }, NOW);
    assert.deepEqual(asked, [
      { limit: OVERVIEW_PAGE_SIZE, offset: 0 },
      { limit: OVERVIEW_PAGE_SIZE, offset: OVERVIEW_PAGE_SIZE },
    ]);
    assert.deepEqual(
      [result.total, result.truncated, result.items.length],
      [150, false, 100],
    );
  });

  it("past the round's limit it says truncated, so a cut list does not look whole", async () => {
    const all = Array.from(
      { length: OVERVIEW_PAGE_SIZE * OVERVIEW_MAX_PAGES + 1 },
      (_, n) => order(n + 1),
    );
    const { orders, asked } = service(all);
    const result = await orders.list({ view: "all" }, NOW);
    assert.equal(asked.length, OVERVIEW_MAX_PAGES);
    assert.equal(result.truncated, true);
  });

  /*
    A LISTA OLVASÁS KÖZBEN MOZDUL (barracuda 85961). MI PIROSÍT: ha két lap között valaki lezár egy rendelést az első lapról, és a 101. egyik
    lapon sincs rajta; ha egy közben érkező rendelés miatt egy sor kétszer szerepel; ha egy mozgó lista végtelen olvasást indít.
  */
  describe("an order leaves or comes while the pages are read", () => {
    const open = () => Array.from({ length: 150 }, (_, n) => order(n + 1));
    const read = async (
      after: (page: number, all: MedusaOrderOverviewRow[]) => void,
    ) => {
      const { orders, asked } = service(open(), { after });
      const result = await orders.list({ pageSize: 200 }, NOW);
      const numbers = result.items
        .map((item) => item.displayId)
        .sort((a, b) => a - b);
      return { result, numbers, offsets: asked.map((page) => page.offset) };
    };

    it("one is closed on the first page: the 101st is still there", async () => {
      const { result, numbers, offsets } = await read((page, all) => {
        if (page === 1) all[4] = order(5, "closed");
      });
      assert.deepEqual(offsets, [0, 100, 0, 100]);
      assert.equal(result.total, 149);
      assert.ok(numbers.includes(101));
      assert.ok(!numbers.includes(5));
    });

    it("a new one comes: no row is there twice, and the new one is in", async () => {
      const { result, numbers } = await read((page, all) => {
        if (page === 1) all.unshift(order(999));
      });
      assert.equal(new Set(numbers).size, numbers.length);
      assert.deepEqual([result.total, numbers.at(-1)], [151, 999]);
    });

    it("a list that never rests is read twice, not for ever, each row once", async () => {
      let next = 1000;
      const { numbers, offsets } = await read((_, all) => {
        all.unshift(order(next++));
      });
      assert.deepEqual(offsets, [0, 100, 0, 100]);
      assert.equal(new Set(numbers).size, numbers.length);
    });
  });

  it("the counters follow the view, not the other filters; the page is the asked slice", async () => {
    const all = [
      order(1, "pending_processing"),
      order(2, "confirmed"),
      order(3, "confirmed"),
      order(4, "closed"),
    ];
    const { orders } = service(all);
    const result = await orders.list(
      {
        view: "open",
        status: "pending_processing",
        sort: "displayId",
        direction: "asc",
      },
      NOW,
    );
    assert.deepEqual(
      result.items.map((item) => item.id),
      ["order_1"],
    );
    assert.deepEqual(result.counters, {
      processing: 1,
      invoice: 2,
      dispatch: 0,
      pickup: 0,
      stale: 0,
    });
    assert.deepEqual(result.shippingMethods, [
      "Bolti átvétel",
      "Foxpost csomagpont",
    ]);

    const second = await orders.list(
      {
        view: "all",
        sort: "displayId",
        direction: "asc",
        page: 2,
        pageSize: 3,
      },
      NOW,
    );
    assert.deepEqual(
      [second.items.map((item) => item.id), second.total],
      [["order_4"], 4],
    );
  });

  it("a webshop error or a missing key is 503, with a sentence, not a 500", async () => {
    for (const fail of ["http", "credential"] as const) {
      const { orders } = service([order(1)], { fail });
      await assert.rejects(orders.list({}, NOW), (error: unknown) => {
        assert.ok(error instanceof ServiceUnavailableException);
        assert.match(String((error as Error).message), /webshop/);
        return true;
      });
    }
  });
});

/*
  THE OPEN VIEW WITHOUT THE WHOLE SHOP (card 5f3248f4). WHAT TURNS THIS RED: the open view reads every order again; an older shop leaves the
  list empty or broken, or answers otherwise than the new one; the refund tile loses the called-off ones.
*/
describe("the open view", () => {
  const rows = [
    order(1, "pending_processing"),
    order(2),
    order(3, "closed"),
    order(4, "closed_unsuccessfully"),
    { ...order(5), status: "canceled" },
    { ...order(6), status: "canceled", transfer_refund: "due" as const },
  ];

  it("asks the shop only for the ones that still need somebody; an older shop is read whole, to the same answer", async () => {
    const now = service(rows);
    const open = await now.orders.list({}, NOW);
    assert.deepEqual(now.asked, [{ limit: 100, offset: 0, view: "current" }]);
    assert.deepEqual(
      open.items.map((item) => item.id),
      ["order_2", "order_1"],
    );
    assert.equal(open.transferRefundDue, 1);

    const before = service(rows, { older: true });
    const same = await before.orders.list({}, NOW);
    assert.deepEqual(before.asked, [
      { limit: 100, offset: 0, view: "current" },
      { limit: 100, offset: 0 },
    ]);
    assert.deepEqual(
      [same.items, same.counters, same.transferRefundDue],
      [open.items, open.counters, open.transferRefundDue],
    );
  });
});

/*
  HANDED OVER WITHOUT AN INVOICE (card 5f3248f4). WHAT TURNS THIS RED: a closed order without an invoice shown nowhere, as before; one with an
  invoice, or a pickup closed on a receipt, called missing; a draft or an advance taken for the invoice; the shop's silence read as zero.
*/
describe("the orders handed over without an invoice", () => {
  const rows = [
    order(1, "out_for_delivery"),
    order(2, "closed"),
    order(3, "closed"),
    order(4, "closed"),
    order(5, "closed"),
    order(6, "closed"),
    order(7, "closed"),
    order(8, "out_for_delivery"),
    order(9, "ready_for_pickup"),
    order(10, "closed_unsuccessfully"),
    { ...order(11, "closed"), status: "canceled" },
    order(12),
  ];
  const withDocuments = async (check: () => Promise<void>) => {
    invoicesNow.map = new Map([
      ["order_3", { id: "a", status: "ISSUED", number: "AC-3" }],
      ["order_4", { id: "b", status: "DRAFT", number: null }],
    ]);
    // the receipt is of a closed pickup: on an order that is out for delivery an old one says nothing
    invoicesNow.receipts = new Set(["order_5", "order_8"]);
    externalsNow.map = new Map([
      ["order_6", { number: "AC-6", kindCode: "SZ", paid: true }],
      ["order_7", { number: "AC-7", kindCode: "ES", paid: true }],
    ]);
    try {
      await check();
    } finally {
      invoicesNow.map = new Map();
      invoicesNow.receipts = new Set();
      externalsNow.map = new Map();
    }
  };
  const OWED = ["order_8", "order_7", "order_4", "order_2", "order_1"];

  it("counts them in either view, marks their rows, and no other's", () =>
    withDocuments(async () => {
      for (const view of ["open", "all"] as const) {
        const { orders, asked } = service(rows);
        const result = await orders.list({ view }, NOW);
        assert.equal(result.invoiceOwed, OWED.length);
        assert.deepEqual(
          result.items
            .filter((item) => item.invoiceOwed)
            .map((item) => item.id),
          view === "all" ? OWED : ["order_8", "order_1"],
        );
        // the closed ones' rows are not read for a number
        assert.equal(asked.length, 1);
      }
    }));

  it("a closed one settled by hand leaves the counter and the rows; taken back, or with another invoice cancelled since, it is there again", () =>
    withDocuments(async () => {
      const row = (
        orderId: string,
        over: Partial<SignalSettlementRow> = {},
      ): SignalSettlementRow => ({
        orderId,
        signal: "invoice",
        basis: "none",
        reason: "Visszahozták az árut",
        by: "Kis Anna",
        at: "2026-12-30T10:00:00.000Z",
        ...over,
      });
      const owed = async (
        rowsNow: SignalSettlementRow[],
        cancelled: [string, string][] = [],
      ) => {
        signalsNow.rows = rowsNow;
        signalsNow.cancelled = new Map(cancelled);
        try {
          const result = await service(rows).orders.list({ view: "all" }, NOW);
          const marked = result.items
            .filter((item) => item.invoiceOwed)
            .map((item) => item.id);
          assert.equal(result.invoiceOwed, marked.length);
          return marked;
        } finally {
          signalsNow.rows = [];
          signalsNow.cancelled = new Map();
        }
      };
      const without = (id: string) => OWED.filter((one) => one !== id);
      assert.deepEqual(await owed([row("order_4")]), without("order_4"));
      // the settling was about the cancelled invoice it stood on
      const second = row("order_4", { basis: "inv_1" });
      assert.deepEqual(
        await owed([second], [["order_4", "inv_1"]]),
        without("order_4"),
      );
      assert.deepEqual(await owed([second], [["order_4", "inv_2"]]), OWED);
      // taken back, another signal of the same order, an order still on its way
      assert.deepEqual(
        await owed([
          row("order_4", { reopened: true, reason: "" }),
          row("order_4"),
        ]),
        OWED,
      );
      assert.deepEqual(
        await owed([row("order_4", { signal: "pickup_unpaid" })]),
        OWED,
      );
      assert.deepEqual(await owed([row("order_8")]), OWED);
    }));

  it("the filter finds the closed ones in the open view too; the counters stay the view's, the other filters work beside it", () =>
    withDocuments(async () => {
      const { orders, asked } = service(rows);
      const plain = await service(rows).orders.list({}, NOW);
      const due = await orders.list({ invoiceOwed: "due" }, NOW);
      assert.deepEqual(
        [due.items.map((item) => item.id), due.total],
        [OWED, OWED.length],
      );
      assert.deepEqual(
        [due.counters, due.shortageOrders, due.truncated],
        [plain.counters, plain.shortageOrders, false],
      );
      // only the ones not read already
      assert.deepEqual(asked.at(-1), {
        limit: 100,
        offset: 0,
        orderIds: ["order_2", "order_4", "order_7"],
      });
      const one = await orders.list({ invoiceOwed: "due", q: "vevo4@" }, NOW);
      assert.deepEqual(
        one.items.map((item) => item.id),
        ["order_4"],
      );
    }));

  it("unknown is not zero: an older shop, or a failed read, leaves the list as it was", async () => {
    // a shop that has no such address yet is no failure; a read that failed is written down
    for (const [options, warned] of [
      [{ older: true }, []],
      [
        { handedOver: new MedusaAdminHttpError(502, "bad gateway") },
        [/^the orders handed over without an invoice are unknown: .+/],
      ],
    ] as const) {
      const { orders } = service(rows, options);
      const warnings: string[] = [];
      Object.assign((orders as unknown as { logger: object }).logger, {
        warn: (line: string) => void warnings.push(line),
      });
      const result = await orders.list({}, NOW);
      assert.equal(warnings.length, warned.length);
      warned.forEach((line, n) => assert.match(warnings[n]!, line));
      assert.equal(result.invoiceOwed, null);
      assert.equal(result.items.length, 4);
      assert.ok(result.items.every((item) => !item.invoiceOwed));
    }
  });

  it("reads them to the last one, and asks for the invoices a thousand at a time", async () => {
    const handedOver = Array.from({ length: 5001 }, (_, n) => ({
      id: `order_x${n}`,
      status: "closed",
    }));
    invoicesNow.asked = [];
    const { orders, askedHandedOver } = service([], { handedOver });
    assert.equal((await orders.list({}, NOW)).invoiceOwed, 5001);
    assert.deepEqual(askedHandedOver, [0, 5000]);
    assert.equal(Math.max(...invoicesNow.asked), 1000);
    const due = await orders.list({ invoiceOwed: "due" }, NOW);
    assert.equal(due.truncated, true);
  });
});

/*
  AZ ADATLAP OLVASÁSA. MI PIROSÍT: egy nem létező rendelés 500 vagy üres 200
  404 helyett; a vegyes kosár párjának olvasási hibája az egész adatlapot
  elviszi; a párt nem olvassa ki (a link sorszám nélkül marad, holott van);
  a vendég rendelésnél is kérdez a vásárlói számra.
*/
describe("the stored stale thresholds", () => {
  /*
    A BEÁLLÍTOTT KÜSZÖB (a prompt 17. pontja). MI PIROSÍT: a lista az
    alapértéket nézi a beállított helyett; a kikapcsolt státusz mégis jelez;
    a nap egység órának számít.
  */
  it("the list marks stale by the stored value; a switched-off status never", async () => {
    thresholdsNow.list = [
      { status: "pending_processing", value: 1, unit: "HOUR", enabled: true },
      { status: "stocking", value: 1, unit: "HOUR", enabled: false },
      { status: "out_for_delivery", value: 1, unit: "DAY", enabled: true },
      { status: "ready_for_pickup", value: 5, unit: "DAY", enabled: true },
    ];
    try {
      const result = await service([
        order(1, "pending_processing"),
        order(2, "stocking"),
        order(3, "out_for_delivery"),
      ]).orders.list({ view: "all" }, new Date("2026-10-05T12:30:00.000Z"));
      assert.deepEqual(
        result.items.map((item) => [item.status.code, item.status.stale]),
        [
          ["out_for_delivery", false],
          ["stocking", false],
          ["pending_processing", true],
        ],
      );
    } finally {
      thresholdsNow.list = [...WEBSHOP_STALE_THRESHOLD_DEFAULTS];
    }
  });
});

/*
  A VISSZAIGAZOLÓ LEVÉL A LISTÁN (kártya b0720d6d). MI PIROSÍT: a jel nem a rendelés saját naplójából dől el, vagy a napló minden
  rendelésre lekérdeződik, arra is, amelyiknél nem kérdés.
*/
describe("the missing confirmation on the list", () => {
  it("is read only for the orders that moved on, and marks the one without a letter", async () => {
    const row = (mail: object) => [
      {
        action: "webshop-order.status-changed",
        metadata: { from: "pending_processing", to: "confirmed", mail },
      },
    ];
    tracesNow.asked = [];
    tracesNow.map = new Map([
      ["order_1", row({ sent: false, reason: "failed" })],
      ["order_2", row({ sent: true })],
    ]);
    try {
      const result = await service([
        order(1),
        order(2, "stocking"),
        order(3, "pending_processing"),
        order(4, "closed"),
      ]).orders.list({ view: "all" }, NOW);
      assert.deepEqual(tracesNow.asked, [["order_1", "order_2"]]);
      assert.deepEqual(
        result.items.map((item) => [item.id, item.confirmationMissing]).sort(),
        [
          ["order_1", "letter"],
          ["order_2", undefined],
          ["order_3", "status"],
          ["order_4", undefined],
        ],
      );
    } finally {
      tracesNow.map = new Map();
    }
  });
});

/*
  AMI A WEBSHOP SORÁBA KERÜLT (barracuda 85608): az OS által készített levélnél minden bukás ez. MI PIROSÍT: a sorban elakadt visszaigazoló
  kimentnek számít; az elvetett is; a webshopot akkor is kérdezi, ha nincs kérdés; más rendelés vagy más levél elakadása jelez; az elakadtak
  olvasási hibája a listát is elviszi.
*/
describe("a confirmation letter in the shop's queue", () => {
  const queued = new Map(
    ["order_1", "order_2", "order_3"].map((id) => [
      id,
      [
        {
          action: "webshop-order.status-changed",
          metadata: {
            from: "pending_processing",
            to: "confirmed",
            mail: { sent: false, reason: "queued" },
          },
        },
      ],
    ]),
  );
  const marks = async (stuck?: Parameters<typeof service>[1]) => {
    const made = service([order(1), order(2), order(3)], stuck);
    const result = await made.orders.list({ view: "all" }, NOW);
    return {
      askedStuck: made.askedStuck,
      marks: Object.fromEntries(
        result.items.map((item) => [item.id, item.confirmationMissing]),
      ),
    };
  };

  it("is marked when it is stuck or was thrown away, not when it has gone since", async () => {
    tracesNow.map = queued;
    try {
      const other = Array.from({ length: 100 }, () => ({
        template: "order-status-closed",
        resource_id: "order_2",
      }));
      // the one that matters is on the second page
      const { askedStuck, marks: found } = await marks({
        stuck: [
          ...other,
          { template: "order-status-confirmed", resource_id: "order_1" },
        ],
      });
      assert.deepEqual(askedStuck, [0, 100]);
      assert.deepEqual(found, {
        order_1: "queue",
        order_2: undefined,
        order_3: "letter",
      });
      const unread = await marks({ stuck: new Error("HTTP 502") });
      assert.deepEqual(unread.marks, {
        order_1: undefined,
        order_2: undefined,
        order_3: undefined,
      });
    } finally {
      tracesNow.map = new Map();
    }
    assert.deepEqual((await marks()).askedStuck, []);
  });
});

describe("the expired proforma on the list", () => {
  /*
    „LEJÁRT DÍJBEKÉRŐ” (Balázs, 2026-10-06 16:41 UTC: a rendelés ezzel a
    jelöléssel áll a listán). MI PIROSÍT: a jelölés a határidő napján már
    áll; a ki nem állított díjbekérőn is áll; díjbekérő nélkül is áll; a
    lista nem a rendelés saját díjbekérőjét nézi.
  */
  it("marks the order whose issued proforma is past its due day, and only that", async () => {
    const row = (dueDate: string, status = "ISSUED") => ({
      id: `doc_${dueDate}_${status}`,
      status,
      number: "D-1",
      dueDate: new Date(`${dueDate}T10:00:00.000Z`),
      emailStatus: "SENT",
    });
    proformasNow.map = new Map<string, unknown>([
      ["order_1", row("2026-10-04")],
      ["order_2", row("2026-10-05")],
      ["order_3", row("2026-10-04", "ISSUING")],
    ]);
    try {
      const result = await service([
        order(1),
        order(2),
        order(3),
        order(4),
      ]).orders.list({ view: "all" }, NOW);
      assert.deepEqual(
        result.items.map((item) => [item.id, item.proformaExpired]).sort(),
        [
          ["order_1", true],
          ["order_2", false],
          ["order_3", false],
          ["order_4", false],
        ],
      );
    } finally {
      proformasNow.map = new Map();
    }
  });
});

describe("the proforma that was never issued, on the list (P1/6)", () => {
  /*
    „NINCS DÍJBEKÉRŐ”. MI PIROSÍT: ha az előre utalásos, két napja álló, díjbekérő
    nélküli rendelés néma marad; ha egy kiállított díjbekérős rendelés is jelölődik
    (azt a „Lejárt díjbekérő” kezeli); ha egy fiatal rendelés, egy másik fizetési
    módú rendelés vagy egy végállapotú jelölődik; ha a beérkezett utalás mellett
    is áll.
  */
  const pay = (provider: string, status: string) => ({
    provider_id: provider,
    status,
    amount: 1000,
    captured_amount: null,
    refunded_amount: null,
    hold_expires_at: null,
  });
  const transfer = (
    n: number,
    over: Partial<MedusaOrderOverviewRow> = {},
  ): MedusaOrderOverviewRow => ({
    ...order(n),
    created_at: "2026-09-20T10:00:00.000Z",
    payment: pay("pp_acropora_transfer", "pending"),
    ...over,
  });

  it("marks only the old, unpaid transfer order without an issued proforma", async () => {
    proformasNow.map = new Map<string, unknown>([
      [
        "order_2",
        {
          id: "doc_2",
          status: "ISSUED",
          number: "D-2",
          dueDate: new Date("2026-10-30T10:00:00.000Z"),
          emailStatus: "SENT",
        },
      ],
    ]);
    receiptsNow.map = new Map<string, unknown>([["order_6", { id: "r" }]]);
    try {
      const result = await service([
        transfer(1),
        transfer(2),
        transfer(3, { created_at: "2026-10-04T13:00:00.000Z" }),
        transfer(4, {
          payment: pay("pp_stripe_stripe", "authorized"),
        }),
        transfer(5, {
          business_status: {
            code: "closed_unsuccessfully",
            label: null,
            changed_at: "2026-10-04T11:00:00.000Z",
          },
        }),
        transfer(6),
      ]).orders.list({ view: "all" }, NOW);
      assert.deepEqual(
        result.items.map((item) => [item.id, item.proformaMissing]).sort(),
        [
          ["order_1", true],
          ["order_2", false],
          ["order_3", false],
          ["order_4", false],
          ["order_5", false],
          ["order_6", false],
        ],
      );
    } finally {
      proformasNow.map = new Map();
      receiptsNow.map = new Map();
    }
  });
});

describe("a received transfer on the list", () => {
  /*
    „KIFIZETVE” (bb3a6bd5). MI PIROSÍT: a beérkezett utalás nem jelölődik; a
    kifizetett díjbekérő lejártnak látszik; egy másik rendelés is
    kifizetettnek látszik.
  */
  it("marks the paid order, and a paid proforma is no longer expired", async () => {
    proformasNow.map = new Map<string, unknown>([
      [
        "order_1",
        {
          id: "doc_1",
          status: "ISSUED",
          number: "D-1",
          dueDate: new Date("2026-10-01T10:00:00.000Z"),
          emailStatus: "SENT",
        },
      ],
    ]);
    receiptsNow.map = new Map<string, unknown>([["order_1", {}]]);
    try {
      const result = await service([order(1), order(2)]).orders.list(
        { view: "all" },
        NOW,
      );
      assert.deepEqual(
        result.items
          .map((item) => [item.id, item.transferReceived, item.proformaExpired])
          .sort(),
        [
          ["order_1", true, false],
          ["order_2", false, false],
        ],
      );
    } finally {
      proformasNow.map = new Map();
      receiptsNow.map = new Map();
    }
  });
});

describe("the Számlázz.hu invoice of a prepaid order on the list", () => {
  /*
    (bb3a6bd5) MI PIROSÍT: a Számlázz.hu számlája nem lesz a rendelés számlája
    (a csomag a „Számlára vár” sávban ragad); egy ki nem fizetett számla
    kifizetettnek látszik.
  */
  it("its number is the order's invoice, and its own payments say paid", async () => {
    externalsNow.map = new Map<string, unknown>([
      [
        "order_1",
        {
          id: "ext_1",
          number: "E-77",
          link: "ORDER_NUMBER",
          paid: true,
          kindCode: "SZ",
        },
      ],
      [
        "order_3",
        {
          id: "ext_3",
          number: "E-78",
          link: "BUYER_AMOUNT",
          paid: false,
          kindCode: "SZ",
        },
      ],
    ]);
    try {
      const result = await service([
        order(1, "stocking"),
        order(2, "stocking"),
        order(3, "stocking"),
      ]).orders.list({ view: "all" }, NOW);
      assert.deepEqual(
        result.items
          .map((item) => [item.id, item.invoiceNumber, item.transferReceived])
          .sort(),
        [
          ["order_1", "E-77", true],
          ["order_2", null, false],
          ["order_3", "E-78", false],
        ],
      );
    } finally {
      externalsNow.map = new Map();
    }
  });
});

describe("WebshopOrdersService.detail", () => {
  const detailOrder = (
    id: string,
    metadata: Record<string, unknown> | null,
    customer: string | null = "cus_1",
  ) => ({
    id,
    display_id: Number(id.replace(/\D/g, "")),
    created_at: "2026-10-05T10:00:00.000Z",
    email: "x@example.hu",
    currency_code: "huf",
    customer_id: customer,
    metadata,
    total: 1000,
    subtotal: 1000,
    discount_total: 0,
    shipping_total: 0,
    shipping_address: null,
    billing_address: null,
    items:
      id === "order_38"
        ? [
            {
              id: "i1",
              title: "Reef Salt Pro 20 kg",
              product_title: "Reef Salt Pro 20 kg",
              variant_title: "Default variant",
              variant_sku: "RSP-20",
              quantity: 2,
              unit_price: 500,
              is_tax_inclusive: true,
              total: 1000,
              metadata: null,
            },
          ]
        : [],
    shipping_methods: [],
    payment_collections: [],
  });

  function detailService(
    options: {
      relatedFails?: boolean;
      missing?: boolean;
      guest?: boolean;
      http?: boolean;
      split?: boolean;
      status?: string;
      /** Medusa's own order is canceled. */
      canceled?: boolean;
      /** Canceled and paid by transfer; what the shop's route answers (`null`: no such route). */
      transferShop?: unknown;
      /** With `transferShop`: paid by transfer, but Medusa never canceled it (the parcel had left). */
      notCanceled?: boolean;
      /** Every line of the order is a sold gift card. */
      giftCardSale?: boolean;
      /** The reader of the cards it sold. */
      giftCards?: WebshopGiftCardSaleService;
      /** Put on the order's metadata beside the fixture's own. */
      metadata?: Record<string, unknown>;
      /** The fate of the letter sent at placing; `null`: the shop knows of none. */
      placed?: string | null;
      /** The shop's stuck mails; an error: the list cannot be read. */
      stuck?: { template: string; resource_id: string }[] | Error;
      /** The customer has other orders: what the shop's order list answers. */
      overview?: (page: OverviewQuestion) => Promise<unknown>;
    } = {},
  ) {
    const counted: string[] = [];
    const askedStuck: number[] = [];
    const client = {
      order: async (id: string) => {
        if (options.http) throw new MedusaAdminHttpError(500, "boom");
        if (options.missing && id === "order_38") return null;
        if (id === "order_40") return detailOrder("order_40", null);
        if (id === "order_41") throw new Error("network");
        if (id === "order_39") {
          if (options.relatedFails) throw new Error("network");
          return detailOrder("order_39", {
            acropora_parent_order_id: "order_38",
          });
        }
        const found = detailOrder(
          "order_38",
          options.split
            ? {
                acropora_split_from_order_id: "order_40",
                acropora_split_order_ids: ["order_41"],
              }
            : { acropora_pickup_order_id: "order_39", ...options.metadata },
          options.guest ? null : "cus_1",
        );
        if (options.giftCardSale)
          for (const item of found.items as { metadata: unknown }[])
            item.metadata = { acropora_line_item_kind: "gift_card" };
        if (options.transferShop !== undefined)
          return {
            ...found,
            status: options.notCanceled ? "pending" : "canceled",
            payment_collections: [
              {
                status: options.notCanceled ? "completed" : "canceled",
                amount: 5000,
                authorized_amount: 5000,
                captured_amount: 5000,
                // only a cancellation books a refund on a transfer
                refunded_amount: options.notCanceled ? 0 : 5000,
                payments: [
                  {
                    id: "pay_1",
                    provider_id: "pp_acropora_transfer",
                    data: null,
                  },
                ],
              },
            ],
          };
        return options.canceled ? { ...found, status: "canceled" } : found;
      },
      orderBusinessStatus: async () =>
        options.status
          ? {
              order_id: "order_38",
              status: options.status,
              label: options.status,
              changed_at: "2026-10-05T10:00:00.000Z",
              next_statuses: [],
              history:
                options.placed === undefined
                  ? []
                  : [
                      {
                        from_status: null,
                        from_label: null,
                        to_status: "pending_processing",
                        to_label: "Feldolgozásra vár",
                        actor: "system",
                        source: "order_created",
                        created_at: "2026-10-05T10:00:00.000Z",
                        notification: options.placed && {
                          status: options.placed,
                          at: "2026-10-05T10:00:00.000Z",
                          resent: 0,
                        },
                      },
                    ],
            }
          : null,
      stuckMails: async () => {
        askedStuck.push(1);
        if (options.stuck instanceof Error) throw options.stuck;
        const items = options.stuck ?? [];
        return { items, count: items.length };
      },
      transferRefundState: async () => {
        if (options.transferShop instanceof Error) throw options.transferShop;
        return options.transferShop;
      },
      orderPayment: async () => null,
      countCustomerOrders: async (customerId: string) => {
        counted.push(customerId);
        return options.overview ? 3 : 1;
      },
      orderOverview: async (page: OverviewQuestion) => {
        if (!options.overview) throw new Error("the overview is not needed");
        return options.overview(page);
      },
    } as unknown as MedusaAdminClient;
    const credentials = {
      resolve: async () => ({ apiKey: "k", source: "database", revision: "r" }),
    } as unknown as MedusaCredentialProvider;
    return {
      orders: new WebshopOrdersService(
        credentials,
        NO_AUDIT,
        NO_PARCELS,
        options.giftCards ?? NO_GIFT_CARDS,
        () => client,
      ),
      counted,
      askedStuck,
    };
  }

  /*
    THE GIFT CARDS A CALLED-OFF ORDER SOLD (card b9a62a5c). RED when: one paid with or still live is not on the page; one taken back untouched
    is; an unreadable or cut list reads as nothing to do; a living order's cards, or a goods order's, are asked for; the reading has no limit.
  */
  it("a called-off order carries the gift cards it sold that leave something to do", async () => {
    const asked: unknown[][] = [];
    const of = async (
      sold: SoldGiftCards,
      options: Parameters<typeof detailService>[0] = { canceled: true },
    ) => {
      const giftCards = {
        sold: async (...args: unknown[]) => {
          asked.push(args);
          return sold;
        },
      } as unknown as WebshopGiftCardSaleService;
      const { orders } = detailService({
        giftCardSale: true,
        giftCards,
        ...options,
      });
      return (await orders.detail("order_38", NOW)).soldGiftCards;
    };
    const card = (last4: string, spent: number, live: boolean) => ({
      last4,
      spent,
      balance: 5000 - spent,
      live,
    });
    const taken = card("AAAA", 0, false);
    const cards = [taken, card("BBBB", 2100, false), card("CCCC", 100, true)];
    const left = [
      { last4: "BBBB", spent: 2100, live: 0 },
      { last4: "CCCC", spent: 100, live: 4900 },
    ];
    assert.deepEqual(await of({ state: "listed", cards }), { cards: left });
    assert.deepEqual(asked, [["order_38", 5000]]);
    const closed = { status: "closed_unsuccessfully" };
    assert.deepEqual(await of({ state: "listed", cards }, closed), {
      cards: left,
    });
    assert.equal(await of({ state: "listed", cards: [taken] }), undefined);
    assert.deepEqual(await of({ state: "unlisted", cards: [taken] }), {
      cards: [],
      unknown: "unlisted",
    });
    assert.deepEqual(await of({ state: "unreadable" }), {
      cards: [],
      unknown: "unreadable",
    });
    asked.length = 0;
    assert.equal(
      await of({ state: "listed", cards }, { status: "confirmed" }),
      undefined,
    );
    assert.equal(
      await of(
        { state: "listed", cards },
        { canceled: true, giftCardSale: false },
      ),
      undefined,
    );
    assert.deepEqual(asked, []);
  });

  /*
    THE LETTER SENT AT PLACING, WITH THE TERMS (card fbc6ccc7). RED when: a stuck one is not said, or is said to be nowhere, so it is sent a
    second time; another order's or another letter's sticking counts for this one; an unreadable queue is an empty one, or takes the page with
    it; the queue is asked for an order whose letter has gone.
  */
  it("says where the placement letter is when it has not gone out", async () => {
    const of = async (options: Parameters<typeof detailService>[0]) => {
      const made = detailService({ status: "stocking", ...options });
      const { placementLetterMissing } = await made.orders.detail(
        "order_38",
        new Date("2026-10-07T10:00:00.000Z"),
      );
      return [placementLetterMissing, made.askedStuck.length];
    };
    const own = { template: "order-placed", resource_id: "order_38" };
    assert.deepEqual(await of({ placed: null, stuck: [own] }), ["queue", 1]);
    const others = [
      { ...own, resource_id: "order_2" },
      { ...own, template: "order-status-confirmed" },
    ];
    assert.deepEqual(await of({ placed: null, stuck: others }), ["letter", 1]);
    assert.deepEqual(await of({ placed: "failed", stuck: new Error("502") }), [
      "unknown",
      1,
    ]);
    // sent by hand and marked so (card 95d0169f): the fact stays, the signal is settled
    const settled = { by: "Kis Anna", at: "x", reason: "Kézzel elküldve" };
    signalsNow.rows = [
      {
        ...settled,
        orderId: "order_38",
        signal: "placement_letter",
        basis: "unsent",
      },
    ];
    try {
      const { orders } = detailService({ status: "stocking", placed: null });
      const { signals, placementLetterMissing } = await orders.detail(
        "order_38",
        new Date("2026-10-07T10:00:00.000Z"),
      );
      assert.equal(placementLetterMissing, "letter");
      assert.deepEqual(signals, [
        { signal: "placement_letter", basis: "unsent", settled },
      ]);
    } finally {
      signalsNow.rows = [];
    }
    assert.deepEqual(await of({ placed: "sent" }), [undefined, 0]);
    // the pickup half of a mixed cart and a split-off order: the other order's letter speaks of them
    const half = { acropora_parent_order_id: "order_39" };
    const pickupHalf = { acropora_pickup_order_id: null, ...half };
    assert.deepEqual(await of({ placed: null, metadata: pickupHalf }), [
      undefined,
      0,
    ]);
    assert.deepEqual(await of({ placed: null, split: true }), [undefined, 0]);
    assert.deepEqual(await of({ placed: null, canceled: true }), [
      undefined,
      0,
    ]);
  });

  /*
    THE CUSTOMER'S SIGNALS OF A RETURNING CUSTOMER (card 52fe30b1). RED when: the page reads the shop's whole order list for one row; an
    older shop, which refuses the question, gets no signals; a shop that fails is asked for its whole list; or the page falls over with it.
  */
  describe("the signals of a returning customer", () => {
    const row = (id: string, unsuccessful: number) => ({
      id,
      customer_signals: {
        is_new_customer: false,
        unsuccessful_closed_order_count: unsuccessful,
        has_other_open_order: true,
        purchased_without_registration: false,
      },
    });
    const pageOf = (rows: ReturnType<typeof row>[]) => ({
      orders: rows,
      count: rows.length,
      offset: 0,
      limit: 100,
    });
    const run = async (
      overview: (page: OverviewQuestion) => Promise<unknown>,
    ) => {
      const asked: OverviewQuestion[] = [];
      const detail = await detailService({
        status: "confirmed",
        overview: async (page) => {
          asked.push(page);
          return overview(page);
        },
      }).orders.detail("order_38", NOW);
      return { asked, customer: detail.customer };
    };

    it("asks for this order's row alone", async () => {
      const { asked, customer } = await run(async () =>
        pageOf([row("order_38", 2)]),
      );
      assert.deepEqual(asked, [{ limit: 1, offset: 0, orderId: "order_38" }]);
      assert.equal(customer.unsuccessfulOrderCount, 2);
      assert.equal(customer.hasOtherOpenOrder, true);
    });

    it("reads the list where the shop does not know the question yet", async () => {
      const { asked, customer } = await run(async (page) => {
        if (page.orderId)
          throw new MedusaAdminHttpError(400, "Unrecognized key: order_id");
        return pageOf([row("order_1", 9), row("order_38", 2)]);
      });
      assert.deepEqual(asked.slice(1), [
        { limit: OVERVIEW_PAGE_SIZE, offset: 0 },
      ]);
      assert.equal(customer.unsuccessfulOrderCount, 2);
    });

    it('an order the shop\'s list does not have is not known, which is not "no other order"', async () => {
      const { customer } = await run(async () => pageOf([]));
      assert.equal(customer.unsuccessfulOrderCount, null);
      assert.equal(customer.hasOtherOpenOrder, null);
    });

    it("stands without them when the shop fails, and does not ask for the whole list", async () => {
      const { asked, customer } = await run(async () => {
        throw new MedusaAdminHttpError(502, "bad gateway");
      });
      assert.equal(asked.length, 1);
      // not known, which is not "none"
      assert.equal(customer.unsuccessfulOrderCount, null);
      assert.equal(customer.hasOtherOpenOrder, null);
    });
  });

  // card 24a40d20: before the invoice, what it will not take; after it, what it did not; off: nothing is asked
  it("the detail says which goods the invoice does not take from stock, only with WEBSHOP_STOCK_SETTLE on", async () => {
    const asked: string[] = [];
    let waiting: "settle" | "restore" | null = null;
    const patched = (orders: WebshopOrdersService, invoiced: boolean) => {
      Object.assign((orders as unknown as { repository: object }).repository, {
        webshopStockWarnings: async (lines: { sku: string | null }[]) => {
          asked.push(`preview ${lines.map((line) => line.sku).join()}`);
          return ["előtte"];
        },
        unmovedInvoiceGoods: async (id: string) => {
          asked.push(`issued ${id}`);
          return ["Reef Salt Pro 20 kg"];
        },
        issuedSince: async () => true,
        pendingInvoiceStock: async () =>
          waiting ? [{ id: "inv-1", missing: waiting }] : [],
        invoices: async () =>
          new Map(
            invoiced
              ? [["order_38", { id: "inv-1", status: "ISSUED", number: "E-1" }]]
              : [],
          ),
      });
      return orders;
    };
    const off = await patched(
      detailService({ status: "confirmed" }).orders,
      false,
    ).detail("order_38", NOW);
    assert.deepEqual([off.stockWarnings, asked], [undefined, []]);
    process.env["WEBSHOP_STOCK_SETTLE"] = "on";
    process.env["WEBSHOP_STOCK_SETTLE_SINCE"] = "2026-01-01T00:00:00Z";
    try {
      const before = await patched(
        detailService({ status: "confirmed" }).orders,
        false,
      ).detail("order_38", NOW);
      assert.deepEqual(before.stockWarnings, ["előtte"]);
      const after = await patched(
        detailService({ status: "confirmed" }).orders,
        true,
      ).detail("order_38", NOW);
      assert.deepEqual(after.stockWarnings, [
        "„Reef Salt Pro 20 kg”: ez a tétel a számlával nem került le az OS készletéből.",
      ]);
      assert.deepEqual(asked, ["preview RSP-20", "issued inv-1"]);
      // a settlement or a restore still missing is said instead, so nobody deducts by hand what the sweep will
      waiting = "settle";
      const unsettled = await patched(
        detailService({ status: "confirmed" }).orders,
        true,
      ).detail("order_38", NOW);
      assert.deepEqual(unsettled.stockWarnings, [
        "A számla kész, a készlet könyvelése vagy a bolti elszámolás elmaradt; a rendszer újra megpróbálja.",
      ]);
    } finally {
      delete process.env["WEBSHOP_STOCK_SETTLE"];
      delete process.env["WEBSHOP_STOCK_SETTLE_SINCE"];
    }
  });

  // RED when: an order closed as unsuccessful, which the shop canceled, gets no button although its transfer came in
  it("asks for an order closed as unsuccessful too, the shop canceled it", async () => {
    const detail = await detailService({
      status: "closed_unsuccessfully",
      transferShop: { recordable: true, amount: 4000, record: null },
    }).orders.detail("order_38", NOW);
    assert.deepEqual(detail.transferRefund, {
      available: true,
      amount: 4000,
      sent: null,
    });
  });

  // card 33b57a00. RED when: a returned parcel's order, which Medusa cannot cancel, gets no button, or an order still on its way does
  it("asks for an order closed as unsuccessful without a cancellation, and for no other open one", async () => {
    const transferShop = { recordable: true, amount: 4000, record: null };
    const failed = await detailService({
      status: "closed_unsuccessfully",
      notCanceled: true,
      transferShop,
    }).orders.detail("order_38", NOW);
    assert.deepEqual(failed.transferRefund, {
      available: true,
      amount: 4000,
      sent: null,
    });
    const onItsWay = await detailService({
      status: "out_for_delivery",
      notCanceled: true,
      transferShop,
    }).orders.detail("order_38", NOW);
    assert.equal(onItsWay.transferRefund, undefined);
  });

  // card a8daad20. RED when: the shop's note of a card refund the bank sent back does not reach the page, live or closed, or an order without one says anything
  it("a card refund the bank sent back is on the page, whatever the order's state", async () => {
    const metadata = {
      card_refunds_sent_back: [
        {
          refund_id: "ref_1",
          stripe_id: "re_1",
          amount: 3000,
          shared: false,
          covered: false,
        },
      ],
    };
    for (const status of ["stocking", "closed_unsuccessfully"] as const) {
      const of = async (over: object) =>
        (
          await detailService({
            status,
            notCanceled: true,
            ...over,
          }).orders.detail("order_38", NOW)
        ).sentBackRefunds;
      assert.deepEqual(await of({ metadata }), [
        {
          refundId: "ref_1",
          stripeId: "re_1",
          amount: 3000,
          shared: false,
          covered: false,
        },
      ]);
      assert.equal(await of({}), undefined);
    }
  });

  // RED when: the same money is asked back twice, by the transfer block and by the hand refund notice of the close
  it("leaves the transfer's part out of the hand refund notice of the close", async () => {
    const mark = (captured_unrefunded: number) => ({
      unsuccessful_close_credits_given_back: {
        credit_lines: 1,
        captured_unrefunded,
        at: "2026-10-05T10:00:00.000Z",
      },
    });
    const noticeOf = async (marked: number) =>
      (
        await detailService({
          status: "closed_unsuccessfully",
          notCanceled: true,
          metadata: mark(marked),
          transferShop: { recordable: true, amount: 4000, record: null },
        }).orders.detail("order_38", NOW)
      ).manualRefund;
    assert.equal((await noticeOf(4500))?.amount, 500);
    assert.equal(await noticeOf(4000), null);
  });

  // card 30372fb9. RED when: the page shows its own amount instead of the shop's, or a shop without the route (or one that
  // cannot be asked) breaks the page or offers the button
  it("shows the shop's amount and record, says when the shop has no route, and stands when it cannot be asked", async () => {
    const record = {
      amount: 4000,
      refunded_on: "2026-10-05",
      by: "Kiss Anna",
      at: "2026-10-05T11:00:00.000Z",
    };
    for (const [transferShop, expected] of [
      [
        { recordable: true, amount: 4000, record: null },
        { available: true, amount: 4000, sent: null },
      ],
      [
        { recordable: false, amount: 4000, record },
        {
          available: true,
          amount: 4000,
          sent: {
            refundedOn: "2026-10-05",
            by: "Kiss Anna",
            at: "2026-10-05T11:00:00.000Z",
          },
        },
      ],
      [null, { available: false }],
      [new Error("down"), undefined],
    ] as const) {
      const detail = await detailService({
        status: "confirmed",
        transferShop,
      }).orders.detail("order_38", NOW);
      assert.deepEqual(detail.transferRefund, expected);
      // a recorded one is a history row, nothing else is
      assert.equal(
        detail.history.filter(
          (row) => row.text === "Visszautalás rögzítve · Kiss Anna",
        ).length,
        expected && "sent" in expected && expected.sent ? 1 : 0,
      );
    }
  });

  // kártya cc4a8ccb. MI PIROSÍT: a lemondott rendelés tételén készlet-figyelmeztetés áll, pedig onnan nem megy ki semmi
  it("a canceled order's lines carry no stock warning", async () => {
    const lines = (
      await detailService({ status: "confirmed" }).orders.detail(
        "order_38",
        NOW,
      )
    ).lines;
    stockNow.map = new Map([[lines[0]!.sku!, lines[0]!.quantity - 1]]);
    const gone = await detailService({
      status: "confirmed",
      canceled: true,
    }).orders.detail("order_38", NOW);
    assert.equal(gone.lines[0]!.exceedsStock, false);
    assert.equal(gone.lines[0]!.stockOnHand, null);
    stockNow.map = new Map();
  });

  it("flags the detail line whose ordered quantity exceeds the OS stock, computed on read (task os-webshop-rendeles-keszlet-jelzo)", async () => {
    stockNow.map = new Map();
    const unknown = await detailService({ status: "confirmed" }).orders.detail(
      "order_38",
      NOW,
    );
    assert.deepEqual(
      unknown.lines.map((line) => [line.stockOnHand, line.exceedsStock]),
      unknown.lines.map(() => [null, false]),
    );
    const first = unknown.lines[0]!;
    stockNow.map = new Map([[first.sku!, first.quantity - 1]]);
    const short = await detailService({ status: "confirmed" }).orders.detail(
      "order_38",
      NOW,
    );
    assert.deepEqual(
      [short.lines[0]!.stockOnHand, short.lines[0]!.exceedsStock],
      [first.quantity - 1, true],
    );
    stockNow.map = new Map([[first.sku!, first.quantity]]);
    const enough = await detailService({ status: "confirmed" }).orders.detail(
      "order_38",
      NOW,
    );
    const shipped = await detailService({
      status: "out_for_delivery",
    }).orders.detail("order_38", NOW);
    assert.equal(shipped.lines[0]!.exceedsStock, false);
    assert.equal(enough.lines[0]!.exceedsStock, false);
    stockNow.map = new Map();
  });

  it("names the mixed cart's pair by its number, and a failing pair lookup does not take the page", async () => {
    const ok = await detailService().orders.detail("order_38", NOW);
    assert.deepEqual(ok.relatedOrder, {
      id: "order_39",
      displayId: 39,
      role: "pickup",
    });
    const failing = await detailService({ relatedFails: true }).orders.detail(
      "order_38",
      NOW,
    );
    assert.deepEqual(failing.relatedOrder, {
      id: "order_39",
      displayId: null,
      role: "pickup",
    });
  });

  it("names both ends of a split by number; a failing lookup leaves the link without one", async () => {
    const split = await detailService({ split: true }).orders.detail(
      "order_38",
      NOW,
    );
    assert.deepEqual(split.split, {
      from: { id: "order_40", displayId: 40 },
      into: [{ id: "order_41", displayId: null }],
      unfinished: null,
    });
    assert.equal(split.relatedOrder, null);
    const plain = await detailService().orders.detail("order_38", NOW);
    assert.deepEqual(plain.split, { from: null, into: [], unfinished: null });
  });

  it("an unknown order is 404, a webshop error 503; a guest's order count is not asked", async () => {
    await assert.rejects(
      detailService({ missing: true }).orders.detail("order_38", NOW),
      (error: unknown) => {
        assert.equal(
          (error as { status?: number }).constructor.name,
          "NotFoundException",
        );
        return true;
      },
    );
    await assert.rejects(
      detailService({ http: true }).orders.detail("order_38", NOW),
      (error: unknown) => {
        assert.ok(error instanceof ServiceUnavailableException);
        return true;
      },
    );
    const guest = detailService({ guest: true });
    const result = await guest.orders.detail("order_38", NOW);
    assert.deepEqual(
      [guest.counted, result.customer.guest, result.customer.isNew],
      [[], true, false],
    );
  });
});

/*
  A STÁTUSZVÁLTÁS. MI PIROSÍT: egy nem megengedett cél eljut a webshopig
  (egy elavult lapról); a webshop levonási hibája elvész, vagy angolul,
  mondat nélkül jön; a sikertelen váltás is auditsort ír; a sikeres nem írja
  le, KI és honnan hová léptette.
*/
describe("WebshopOrdersService.changeStatus", () => {
  function statusService(
    options: {
      transitionError?: Error;
      recordError?: boolean;
      /** Medusa's own order is canceled. */
      cancelled?: boolean;
      resendError?: MedusaAdminHttpError;
      noStatus?: boolean;
      /** The gate's facts: by default the order has an issued invoice and a confirmed parcel, and ships. */
      invoice?: boolean;
      carrier?: "mpl";
      dayClosedAt?: Date;
      parcel?: boolean;
      storePickup?: boolean;
      /** Waiting in the shop to be collected: the next step is the closing. */
      collectable?: boolean;
      /** The id of the order's last cancelled invoice. */
      lastCancelled?: string;
      /** The row of a pickup closed without its invoice or its money. */
      pickupClosed?: object;
      /** The order's payment; by default none is on it. */
      payment?: object;
      /** The shop's answer on the card payment's path. */
      cardPath?: object;
      priceTraces?: LinePriceTrace[];
      /** The other order of a mixed cart. */
      parent?: string;
      issuing?: boolean;
      transferReceipt?: object;
      /** The override trace: the `requested` row cannot be written / cannot be marked applied. */
      requestError?: boolean;
      markError?: boolean;
      /** The order has just come in; what the shop answers to each step (by default the mail went). */
      fresh?: Partial<Record<string, WebshopStatusMailOutcome | Error>>;
    } = {},
  ) {
    const sent: Record<string, unknown>[] = [];
    const audited: unknown[] = [];
    const settledNow: SignalSettlementRow[] = [];
    let at = "pending_processing";
    const client = {
      order: async () => ({
        ...(options.cancelled ? { status: "canceled" } : {}),
        id: "order_38",
        display_id: 38,
        created_at: "2026-10-05T10:00:00.000Z",
        email: "x@example.hu",
        currency_code: "huf",
        customer_id: null,
        metadata: options.parent
          ? { acropora_parent_order_id: options.parent }
          : null,
        total: 1000,
        subtotal: 1000,
        discount_total: 0,
        shipping_total: 0,
        shipping_address: null,
        billing_address: null,
        items: [],
        shipping_methods: options.storePickup
          ? [{ name: STORE_PICKUP_METHOD, shipping_option_id: null }]
          : [{ name: "GLS házhozszállítás", shipping_option_id: null }],
        payment_collections: options.payment ? [options.payment] : [],
      }),
      orderBusinessStatus: async () =>
        options.noStatus
          ? null
          : options.fresh
            ? {
                order_id: "order_38",
                status: at,
                label: at,
                changed_at: "2026-10-05T10:00:00.000Z",
                next_statuses: [
                  "confirmed",
                  "stocking",
                  "closed_unsuccessfully",
                ]
                  .filter((status) => status !== at)
                  .map((status) => ({ status, label: status })),
                history: [],
              }
            : options.collectable
              ? {
                  order_id: "order_38",
                  status: sent.length ? "closed" : "ready_for_pickup",
                  label: sent.length ? "Megrendelés lezárva" : "Átvehető",
                  changed_at: "2026-10-05T10:00:00.000Z",
                  next_statuses: sent.length
                    ? []
                    : [{ status: "closed", label: "Megrendelés lezárva" }],
                  history: [],
                }
              : {
                  order_id: "order_38",
                  status: "stocking",
                  label: "Készletezés alatt",
                  changed_at: "2026-10-05T10:00:00.000Z",
                  next_statuses: [
                    { status: "out_for_delivery", label: "Kiszállítás" },
                    {
                      status: "closed_unsuccessfully",
                      label: "Sikertelenül lezárt rendelés",
                    },
                  ],
                  history: [],
                },
      transitionBusinessStatus: async (
        id: string,
        status: string,
        notify: boolean,
      ) => {
        if (options.transitionError) throw options.transitionError;
        sent.push({ id, status, notify });
        if (options.fresh) {
          const answer = options.fresh[status] ?? { sent: true };
          if (answer instanceof Error) throw answer;
          at = status;
          return answer;
        }
        return notify
          ? { sent: false, reason: "mail_off" }
          : { sent: false, reason: "not_requested" };
      },
      resendStatusNotification: async (id: string) => {
        if (options.resendError) throw options.resendError;
        sent.push({ id, resend: true });
        return { sent: true };
      },
      orderPayment: async () => options.cardPath ?? null,
      countCustomerOrders: async () => 0,
    } as unknown as MedusaAdminClient;
    const credentials = {
      resolve: async () => ({ apiKey: "k", source: "database", revision: "r" }),
    } as unknown as MedusaCredentialProvider;
    const repository = {
      recordStatusChange: async (input: unknown) => {
        if (options.recordError) throw new Error("audit insert failed");
        audited.push(input);
      },
      requestShippingOverride: async (input: unknown) => {
        if (options.requestError) throw new Error("audit write failed");
        audited.push({ requested: input });
        return "audit_row_1";
      },
      pickupClosed: async () => options.pickupClosed ?? null,
      recordSignalSettled: async (
        input: WebshopSignalRef & {
          orderId: string;
          userId: string;
          reason: string | null;
        },
      ) => {
        audited.push(input);
        settledNow.unshift({
          ...input,
          reason: input.reason ?? "",
          ...(input.reason === null && { reopened: true as const }),
          by: input.userId,
          at: "2026-12-30T10:00:00.000Z",
        });
      },
      signalSettlements: async () => settledNow,
      markShippingOverrideApplied: async (rowId: string, input: unknown) => {
        if (options.markError) throw new Error("audit update failed");
        audited.push({ applied: rowId, trace: input });
      },
      recordStatusMailResent: async (input: unknown) =>
        void audited.push(input),
      stockOnHandBySku: async () => new Map<string, number>(),
      linePriceTraces: async () => options.priceTraces ?? [],
      mplDayClosedAt: async (parcelNumber: string) => {
        assert.equal(parcelNumber, "3400000001");
        return options.dayClosedAt ?? null;
      },
      cancelledInvoices: async () =>
        new Map(
          options.lastCancelled
            ? [["order_38", { id: options.lastCancelled, number: "E-1" }]]
            : [],
        ),
      // the order's invoice, or its issued final invoice (S4): the fake's own invoices here
      settlingInvoices(
        this: { invoices: (ids: string[]) => unknown },
        ids: string[],
      ) {
        return this.invoices(ids);
      },
      invoices: async () =>
        options.issuing
          ? new Map([
              ["order_38", { id: "inv_1", status: "ISSUING", number: null }],
            ])
          : options.invoice === false
            ? new Map()
            : new Map([
                [
                  "order_38",
                  { id: "inv_1", status: "ISSUED", number: "ACRW-2026/00600" },
                ],
              ]),
      staleThresholds: async () => thresholdsNow.list,
      confirmationTraces: async (ids: string[]) => {
        tracesNow.asked.push([...ids]);
        return tracesNow.map;
      },
      osCustomerByKey: async () => null,
      internalNote: async () => null,
      proformas: async () => new Map(),
      transferReceipts: async () =>
        new Map(
          options.transferReceipt
            ? [["order_38", options.transferReceipt]]
            : [],
        ),
      // no balance after an advance in these cases (S3)
      balanceReceipts: async () => new Map(),
      externalInvoices: async () => new Map(),
    } as unknown as WebshopOrdersRepository;
    return {
      orders: new WebshopOrdersService(
        credentials,
        repository,
        {
          activeParcelsFor: async () =>
            options.parcel === false
              ? {}
              : {
                  order_38: {
                    carrier: options.carrier ?? "gls",
                    reference: "38",
                    parcelNumber: "3400000001",
                    carrierParcelId: null,
                    stub: false,
                    size: null,
                    codHuf: null,
                    createdAt: new Date("2026-10-05T11:00:00.000Z"),
                  },
                },
        } as unknown as WebshopParcelService,
        NO_GIFT_CARDS,
        () => client,
      ),
      sent,
      audited,
    };
  }

  it("the page marks an order that went on without its confirmation letter", async () => {
    tracesNow.asked = [];
    tracesNow.map = new Map([
      [
        "order_38",
        [
          {
            action: "webshop-order.status-changed",
            metadata: { from: "pending_processing", to: "stocking" },
          },
        ],
      ],
    ]);
    try {
      const { orders } = statusService();
      const day = new Date("2026-10-06T10:00:00.000Z");
      const marked = await orders.detail("order_38", day);
      assert.equal(marked.confirmationMissing, "letter");
      const early = await orders.detail(
        "order_38",
        new Date(day.getTime() - 1),
      );
      assert.equal(early.confirmationMissing, undefined);
      assert.deepEqual(tracesNow.asked, [["order_38"]]);
    } finally {
      tracesNow.map = new Map();
    }
  });

  it("an MPL parcel carries when its day was closed, and only then", async () => {
    const closed = new Date("2026-12-28T17:31:50.000Z");
    for (const [options, expected] of [
      [{ carrier: "mpl", dayClosedAt: closed }, closed.toISOString()],
      [{ carrier: "mpl" }, undefined],
      [{ dayClosedAt: closed }, undefined],
    ] as const) {
      const detail = await statusService(options).orders.detail(
        "order_38",
        NOW,
      );
      assert.equal(detail.parcel?.parcelNumber, "3400000001");
      assert.equal(detail.parcel?.dayClosedAt, expected);
    }
  });

  it("an allowed step goes to the webshop and the OS records who moved it, from where to where", async () => {
    const { orders, sent, audited } = statusService();
    const result = await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
    );
    assert.deepEqual(sent, [
      { id: "order_38", status: "out_for_delivery", notify: true },
    ]);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_38",
        from: "stocking",
        to: "out_for_delivery",
      },
    ]);
    assert.equal(result.order.id, "order_38");
    assert.deepEqual(result.mail, { sent: false, reason: "mail_off" });
  });

  /*
    ELŐBB A VISSZAIGAZOLÁS (kártya b0720d6d): a szerződés a visszaigazoló levéllel jön létre. MI PIROSÍT: az új rendelés a levél nélkül lép
    előre; a „Vevő értesítése” kivétele a visszaigazoló levelet is elviszi; lezárásnál vagy visszaigazolt rendelésnél is megy; az elbukott
    levél vagy lépés után a kért lépés mégis elindul, vagy a kezelő nem tudja meg, miért nem.
  */
  const step = (
    service: ReturnType<typeof statusService>,
    to: WebshopOrderStatus,
    notify = true,
  ) => service.orders.changeStatus("order_38", to, "user_1", notify, NOW);

  it("a new order stepped straight on is confirmed first, with its letter, whatever the box says", async () => {
    const service = statusService({
      fresh: { stocking: { sent: false, reason: "not_requested" } },
    });
    const result = await step(service, "stocking", false);
    assert.deepEqual(service.sent, [
      { id: "order_38", status: "confirmed", notify: true },
      { id: "order_38", status: "stocking", notify: false },
    ]);
    assert.deepEqual(
      service.audited.map((row) => {
        const { from, to, mail } = row as Record<string, unknown>;
        return [from, to, mail];
      }),
      // the confirmation's row says what became of its letter
      [
        ["pending_processing", "confirmed", { sent: true }],
        ["confirmed", "stocking", undefined],
      ],
    );
    assert.deepEqual(result.confirmation, { sent: true });
    assert.deepEqual(result.mail, { sent: false, reason: "not_requested" });
    assert.equal(result.stopped, undefined);
    assert.equal(result.order.status.code, "stocking");
  });

  it("a close sends no confirmation, the confirmation itself goes once, and may still be asked for without a letter", async () => {
    const closed = statusService({ fresh: {} });
    await step(closed, "closed_unsuccessfully");
    assert.deepEqual(
      closed.sent.map((row) => row.status),
      ["closed_unsuccessfully"],
    );
    const quiet = statusService({ fresh: {} });
    const confirmed = await step(quiet, "confirmed", false);
    assert.deepEqual(quiet.sent, [
      { id: "order_38", status: "confirmed", notify: false },
    ]);
    assert.equal(confirmed.confirmation, undefined);
    assert.deepEqual((quiet.audited[0] as { mail?: unknown }).mail, {
      sent: true,
    });
    // the order is confirmed by now: the next step is one step
    await step(quiet, "stocking");
    assert.deepEqual(
      quiet.sent.map((row) => row.status),
      ["confirmed", "stocking"],
    );
  });

  it("a confirmation the shop refuses leaves the order where it was", async () => {
    const service = statusService({
      fresh: {
        confirmed: new MedusaAdminHttpError(
          400,
          JSON.stringify({
            message: "confirmed cannot transition to confirmed",
          }),
        ),
      },
    });
    await assert.rejects(step(service, "stocking"), (error: unknown) => {
      assert.ok(error instanceof UnprocessableEntityException);
      assert.match(
        error.message,
        /^A státusz nem változott\. A webshop válasza: /,
      );
      return true;
    });
    assert.equal(service.sent.length, 1);
    assert.deepEqual(service.audited, []);
  });

  it("a letter that failed stops the asked step, and the sentence says what to do", async () => {
    const service = statusService({
      fresh: { confirmed: { sent: false, reason: "failed" } },
    });
    const result = await step(service, "stocking");
    assert.deepEqual(
      service.sent.map((row) => row.status),
      ["confirmed"],
    );
    assert.equal(result.order.status.code, "confirmed");
    assert.equal(
      result.stopped,
      "A rendelés visszaigazolva lett, de a visszaigazoló levél nem ment ki, ezért a „Készletezés alatt” lépés elmaradt. Küldd újra az értesítőt az előzményeknél, és utána léptesd tovább.",
    );
    // what a letter the OS renders answers to every failure, the lasting ones too: it stands in the shop's queue
    const queued = statusService({
      fresh: { confirmed: { sent: false, reason: "queued" } },
    });
    const waiting = await step(queued, "stocking");
    assert.deepEqual(
      queued.sent.map((row) => row.status),
      ["confirmed"],
    );
    assert.equal(
      waiting.stopped,
      "A rendelés visszaigazolva lett, de a visszaigazoló levél még nem ment ki, a webshop sorában áll, ezért a „Készletezés alatt” lépés elmaradt. Ha elakadt, a Levélsablonok lapon, az „Elakadt webshop levelek” között látod, onnan tedd újra sorba.",
    );
    // told once: the order is confirmed, so the next press goes on
    await step(queued, "stocking");
    assert.equal(queued.sent.length, 2);
    // letters switched off in the shop are the owner's choice, not a failure: the step goes on
    const off = statusService({
      fresh: { confirmed: { sent: false, reason: "event_off" } },
    });
    const went = await step(off, "stocking");
    assert.equal(went.stopped, undefined);
    assert.deepEqual(went.confirmation, { sent: false, reason: "event_off" });
  });

  it("a second step the shop refuses leaves the order confirmed, and says so with the shop's reason", async () => {
    const service = statusService({
      fresh: {
        stocking: new MedusaAdminHttpError(
          422,
          JSON.stringify({ message: "Nincs készlet" }),
        ),
      },
    });
    const result = await step(service, "stocking");
    assert.equal(result.order.status.code, "confirmed");
    assert.deepEqual(result.confirmation, { sent: true });
    assert.equal(
      result.stopped,
      "A rendelés visszaigazolva lett, de a „Készletezés alatt” lépés elmaradt. A webshop válasza: Nincs készlet",
    );
    assert.equal(service.audited.length, 1);
  });

  it("a second step with no usable answer may have happened: it is not said to be left out", async () => {
    const service = statusService({
      fresh: { stocking: new MedusaAdminHttpError(502, "bad gateway") },
    });
    const result = await step(service, "stocking");
    assert.match(
      result.stopped ?? "",
      /^A rendelés visszaigazolva lett\. A „Készletezés alatt” lépésre a webshop nem adott rendes választ \(HTTP 502\), ezért nem tudjuk/,
    );
  });

  it("a confirmation whose audit row cannot be written still goes on: the customer has the letter", async () => {
    const service = statusService({ fresh: {}, recordError: true });
    const logged: string[] = [];
    Object.assign((service.orders as unknown as { logger: object }).logger, {
      error: (message: string) => void logged.push(message),
    });
    const result = await step(service, "stocking");
    assert.equal(result.order.status.code, "stocking");
    assert.match(
      logged[0] ?? "",
      /moved from pending_processing to confirmed by user user_1/,
    );
  });

  it("a left out step is said even when the page cannot be read again", async () => {
    const service = statusService({
      fresh: { confirmed: { sent: false, reason: "failed" } },
    });
    service.orders.detail = async () => {
      throw new ServiceUnavailableException("A webshop nem adta ki.");
    };
    await assert.rejects(step(service, "stocking"), (error: unknown) => {
      assert.ok(error instanceof ServiceUnavailableException);
      assert.match(error.message, /^A rendelés visszaigazolva lett, de a/);
      return true;
    });
  });

  // kártya cc4a8ccb. MI PIROSÍT: a webshopban lemondott rendelés egy régi lapról mégis továbbléptethető
  it("a canceled order is not stepped on, and nothing is written", async () => {
    const { orders, sent, audited } = statusService({ cancelled: true });
    await assert.rejects(
      orders.changeStatus("order_38", "out_for_delivery", "user_1", true, NOW),
      { status: 409, message: /le van mondva a webshopban/ },
    );
    assert.deepEqual(sent, []);
    assert.deepEqual(audited, []);
  });

  /**
   * A STÁTUSZLEVÉL (commerce #479). MI PIROSÍT: a „Vevő értesítése” jelölő
   * kikapcsolása nem jut el a webshopig; az újraküldés nem kerül auditba,
   * vagy a webshop hibája 500.
   */
  it("an unticked „Vevő értesítése” reaches the webshop as no mail", async () => {
    const { orders, sent } = statusService();
    const result = await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      false,
      NOW,
    );
    assert.deepEqual(sent, [
      { id: "order_38", status: "out_for_delivery", notify: false },
    ]);
    assert.deepEqual(result.mail, { sent: false, reason: "not_requested" });
  });

  it("a resend goes to the webshop, and who asked is audited with the outcome", async () => {
    const { orders, sent, audited } = statusService();
    const result = await orders.resendStatusMail("order_38", "user_1", NOW);
    assert.deepEqual(sent, [{ id: "order_38", resend: true }]);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_38",
        mail: { sent: true },
        status: "stocking",
      },
    ]);
    assert.deepEqual(result.mail, { sent: true });

    const missing = statusService({
      resendError: new MedusaAdminHttpError(404, "no history"),
    });
    await assert.rejects(
      missing.orders.resendStatusMail("order_38", "user_1", NOW),
      (error: unknown) => {
        assert.equal((error as Error).constructor.name, "NotFoundException");
        return true;
      },
    );
    assert.deepEqual(missing.audited, []);
  });

  // kártya cc4a8ccb. MI PIROSÍT: a lemondott rendelés vevője egy régi állapotról kap levelet
  it("a canceled order's status mail is not sent again", async () => {
    const { orders, sent, audited } = statusService({ cancelled: true });
    await assert.rejects(orders.resendStatusMail("order_38", "user_1", NOW), {
      status: 409,
      message: /le van mondva a webshopban/,
    });
    assert.deepEqual(sent, []);
    assert.deepEqual(audited, []);
  });

  it("a step the table does not allow is 409 and never reaches the webshop", async () => {
    const { orders, sent, audited } = statusService();
    await assert.rejects(
      orders.changeStatus("order_38", "closed", "user_1", true, NOW),
      (error: unknown) => {
        assert.equal((error as Error).constructor.name, "ConflictException");
        assert.match(
          (error as Error).message,
          /Készletezés alatt.*Megrendelés lezárva/,
        );
        return true;
      },
    );
    assert.deepEqual([sent, audited], [[], []]);
  });

  /**
   * A KISZÁLLÍTÁS KAPUJA (kártya 33a0d3c7). MI PIROSÍT: ha a Kiszállítás számla vagy csomag nélkül átmegy (a kártyás levonás
   * erre az állapotra fut); ha a 409 nem nevezi meg, mi hiányzik; ha a kérés mégis eljut a webshopig vagy auditba kerül; ha a
   * bolti átvétel vagy egy másik lépés (sikertelen lezárás) elakad rajta; ha egy elavult lap a kapu mondatát kapja a „frissítsd
   * az oldalt” helyett.
   */
  it("shipping needs an issued invoice AND a confirmed parcel: the 409 names what is missing, nothing reaches the webshop or the audit", async () => {
    for (const [options, missing] of [
      [{ invoice: false, parcel: false }, "kiállított számla, feladott csomag"],
      [{ invoice: false }, "kiállított számla"],
      [{ parcel: false }, "feladott csomag"],
    ] as const) {
      const { orders, sent, audited } = statusService(options);
      await assert.rejects(
        orders.changeStatus(
          "order_38",
          "out_for_delivery",
          "user_1",
          true,
          NOW,
        ),
        (error: unknown) => {
          assert.equal((error as Error).constructor.name, "ConflictException");
          assert.match(
            (error as Error).message,
            new RegExp(`Hiányzik: ${missing}\\.`),
          );
          return true;
        },
      );
      assert.deepEqual([sent, audited], [[], []]);
    }
  });

  /*
    A FELÜLBÍRÁLÁS (kártya 33a0d3c7). MI PIROSÍT: ha jog nélkül átmegy; ha indok nélkül átmegy; ha a felülbírált váltás nem hagy külön
    naplósort az indokkal és a hiányzó résszel; ha a jog nélküli vagy indok nélküli kérés eljut a webshopig vagy auditba kerül; ha egy
    nem szükséges felülbírálás is felülbírálásként naplózódik; ha a váltás eredménye nem jelzi, hogy felülbírálással ment.
  */
  it("an override with the right and a reason ships without the invoice and the parcel, and the audit row carries the reason and what was missing", async () => {
    const { orders, sent, audited } = statusService({
      invoice: false,
      parcel: false,
    });
    const result = await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
      {
        overrideReason: "  A csomagot a GLS portálján adtuk fel kézzel  ",
        canOverride: true,
      },
    );
    assert.equal(sent.length, 1);
    assert.equal(result.shippingGateOverridden, true);
    const trace = {
      userId: "user_1",
      orderId: "order_38",
      from: "stocking",
      to: "out_for_delivery",
      reason: "A csomagot a GLS portálján adtuk fel kézzel",
      missing: ["kiállított számla", "feladott csomag"],
    };
    assert.deepEqual(audited, [
      { requested: trace },
      { applied: "audit_row_1", trace },
      {
        userId: "user_1",
        orderId: "order_38",
        from: "stocking",
        to: "out_for_delivery",
      },
    ]);
  });

  /*
    THE ORDER COSTS MORE THAN THE CARD HOLDS (card 551c792e; measured on the test shop 2027-01-01: a line added to a held order, the hold
    stays 33 490, the shop says a difference of 2 000 is due). WHAT TURNS IT RED: the dispatch starts and with it the capture; an override
    or a personal delivery carries it through; a held order without a difference stops.
  */
  it("an unpaid difference above the card hold stops the dispatch, whatever else was chosen", async () => {
    const difference = {
      state: "awaiting_payment",
      hold: null,
      link: null,
      paid_at: null,
      due: { amount: 2000, reason: "difference" },
    };
    for (const choice of [
      {},
      { personalDelivery: true },
      { overrideReason: "A csomagot kézzel adtuk fel", canOverride: true },
    ]) {
      const { orders, sent, audited } = statusService({ cardPath: difference });
      await assert.rejects(
        orders.changeStatus(
          "order_38",
          "out_for_delivery",
          "user_1",
          true,
          NOW,
          choice,
        ),
        (error: Error) => {
          assert.equal(error.constructor.name, "ConflictException");
          assert.match(error.message, /2\s?000 forinttal többe kerül/);
          return true;
        },
      );
      assert.deepEqual([sent, audited], [[], []]);
    }
    for (const cardPath of [
      { ...difference, state: "hold", due: null },
      { ...difference, state: "paid", due: null },
      { ...difference, due: { amount: 5000, reason: "released" } },
    ]) {
      const { orders, sent } = statusService({ cardPath });
      await orders.changeStatus("order_38", "out_for_delivery", "u", true, NOW);
      assert.equal(sent.length, 1, JSON.stringify(cardPath));
    }
  });

  it("the prices set by hand stand in the order's history, with who and from what", async () => {
    const trace = {
      at: "2026-10-05T11:00:00.000Z",
      by: "Luca",
      title: "Filter Wool",
      quantity: 2,
    };
    const { orders } = statusService({
      priceTraces: [
        { ...trace, kind: "add", price: { from: 1500, to: 1200 } },
        { ...trace, kind: "price", price: { from: 1200, to: 1100 }, by: null },
      ],
    });
    assert.deepEqual(
      (await orders.detail("order_38", NOW)).history.map((row) =>
        row.text.replace(/\s/g, " "),
      ),
      [
        "Tétel hozzáadva: Filter Wool, 2 db × 1 200 Ft (bolti ár: 1 500 Ft) · Luca",
        "Ár módosítva: Filter Wool, 1 200 Ft → 1 100 Ft",
      ],
    );
  });

  /*
    A NAPLÓSOR SORRENDJE (barracuda #2724). MI PIROSÍT: ha a `requested` sor a webshop-hívás UTÁN íródik (egy lefutott levonás nyom nélkül maradhat);
    ha a sor hibája mellett a lépés mégis elindul; ha a webshop elutasítása után a sor eltűnik vagy `applied` lesz; ha az `applied`-re állítás
    hibája visszafordítja vagy elbuktatja a már megtörtént váltást.
  */
  it("the requested row is written BEFORE the webshop call: if it cannot be written, nothing is sent", async () => {
    const { orders, sent, audited } = statusService({
      invoice: false,
      requestError: true,
    });
    await assert.rejects(
      orders.changeStatus("order_38", "out_for_delivery", "user_1", true, NOW, {
        overrideReason: "A csomagot a GLS portálján adtuk fel kézzel",
        canOverride: true,
      }),
      /audit write failed/,
    );
    assert.deepEqual([sent, audited], [[], []]);
  });

  it("a webshop refusal leaves the requested row as it is (an attempt's trace), never applied, and no status row", async () => {
    const { orders, sent, audited } = statusService({
      invoice: false,
      transitionError: new MedusaAdminHttpError(
        422,
        JSON.stringify({ message: "A levonás nem sikerült" }),
      ),
    });
    await assert.rejects(
      orders.changeStatus("order_38", "out_for_delivery", "user_1", true, NOW, {
        overrideReason: "A csomagot a GLS portálján adtuk fel kézzel",
        canOverride: true,
      }),
      (error: unknown) =>
        (error as Error).constructor.name === "UnprocessableEntityException",
    );
    assert.equal(sent.length, 0);
    assert.equal(audited.length, 1);
    assert.ok("requested" in (audited[0] as object));
  });

  it("if marking the row applied fails after the webshop accepted, the shipping still stands and the status row is still written", async () => {
    const { orders, sent, audited } = statusService({
      invoice: false,
      markError: true,
    });
    const result = await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
      {
        overrideReason: "A csomagot a GLS portálján adtuk fel kézzel",
        canOverride: true,
      },
    );
    assert.equal(sent.length, 1);
    assert.equal(result.shippingGateOverridden, true);
    assert.equal(audited.length, 2);
    assert.ok("requested" in (audited[0] as object));
    assert.equal(
      (audited[1] as { action?: unknown; to?: string }).to,
      "out_for_delivery",
    );
  });

  it("a reason without the right is a 403: nothing reaches the webshop and nothing is audited", async () => {
    const { orders, sent, audited } = statusService({
      invoice: false,
      parcel: false,
    });
    await assert.rejects(
      orders.changeStatus("order_38", "out_for_delivery", "user_1", true, NOW, {
        overrideReason: "A csomagot a GLS portálján adtuk fel kézzel",
        canOverride: false,
      }),
      (error: unknown) =>
        (error as Error).constructor.name === "ForbiddenException",
    );
    assert.deepEqual([sent, audited], [[], []]);
  });

  it("a missing or too short reason is a 400 even with the right: nothing is sent or audited", async () => {
    for (const reason of ["", "   ", "rövid"]) {
      const { orders, sent, audited } = statusService({ invoice: false });
      await assert.rejects(
        orders.changeStatus(
          "order_38",
          "out_for_delivery",
          "user_1",
          true,
          NOW,
          {
            overrideReason: reason,
            canOverride: true,
          },
        ),
        (error: unknown) =>
          (error as Error).constructor.name === "BadRequestException",
        JSON.stringify(reason),
      );
      assert.deepEqual([sent, audited], [[], []]);
    }
  });

  it("without a reason the right alone does not open the gate: it is the 409 as before", async () => {
    const { orders, sent } = statusService({ parcel: false });
    await assert.rejects(
      orders.changeStatus("order_38", "out_for_delivery", "user_1", true, NOW, {
        canOverride: true,
      }),
      (error: unknown) =>
        (error as Error).constructor.name === "ConflictException",
    );
    assert.equal(sent.length, 0);
  });

  it("a reason sent when the gate does not hold is ignored: no override trace, the result says it was not overridden", async () => {
    const { orders, audited } = statusService({ invoice: true, parcel: true });
    const result = await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
      {
        overrideReason: "Felesleges indoklás szöveg",
        canOverride: true,
      },
    );
    assert.equal(result.shippingGateOverridden, false);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_38",
        from: "stocking",
        to: "out_for_delivery",
      },
    ]);
  });

  it("only the missing part is named in the audit: an issued invoice with no parcel logs 'feladott csomag' only", async () => {
    const { orders, audited } = statusService({ parcel: false });
    await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
      {
        overrideReason: "Csomag a portálon feladva, számmal",
        canOverride: true,
      },
    );
    assert.deepEqual(
      (audited[0] as { requested: { missing: string[] } }).requested.missing,
      ["feladott csomag"],
    );
  });

  /*
    A SZEMÉLYES KISZÁLLÍTÁS (Luca, 2026-11-20; acrobot 57771): csomag nélküli Kiszállítás, ha a kolléga viszi ki; számla kell, külön naplósor (ki, mikor, ok),
    külön választás a felületen. MI PIROSÍT: ha számla nélkül átmegy; ha jog vagy indok kellene hozzá; ha a naplósor a webshop-hívás UTÁN íródik (a Stripe-levonás
    a Kiszállításra fut: a nyomnak előbb kell megvolnia); ha a sor felülbírálásként, nem személyes kiszállításként íródik; ha a bolti átvételnél hamis nyom marad;
    ha egy indok mellette felülbírálássá teszi; ha a napló ok-szövege a kezelő szava (állandó); ha a válasz nem jelzi a személyes kiszállítást.
  */
  const PERSONAL_TRACE = {
    kind: "personal",
    userId: "user_1",
    orderId: "order_38",
    from: "stocking",
    to: "out_for_delivery",
    reason: PERSONAL_DELIVERY_REASON,
    missing: ["feladott csomag"],
  };

  it("personal delivery ships with the invoice and no parcel, without any right: the trace is requested, applied, then the status row", async () => {
    const { orders, sent, audited } = statusService({ parcel: false });
    const result = await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
      { personalDelivery: true, canOverride: false },
    );
    assert.equal(sent.length, 1);
    assert.equal(result.personalDelivery, true);
    assert.equal(result.shippingGateOverridden, false);
    assert.deepEqual(audited, [
      { requested: PERSONAL_TRACE },
      { applied: "audit_row_1", trace: PERSONAL_TRACE },
      {
        userId: "user_1",
        orderId: "order_38",
        from: "stocking",
        to: "out_for_delivery",
      },
    ]);
  });

  it("personal delivery without the invoice is a 409 with its own sentence: nothing reaches the webshop or the audit", async () => {
    const { orders, sent, audited } = statusService({
      invoice: false,
      parcel: false,
    });
    await assert.rejects(
      orders.changeStatus("order_38", "out_for_delivery", "user_1", true, NOW, {
        personalDelivery: true,
        canOverride: true,
      }),
      (error: unknown) => {
        assert.equal((error as Error).constructor.name, "ConflictException");
        assert.match(
          (error as Error).message,
          /személyes kiszállításhoz is kell kiállított számla/,
        );
        return true;
      },
    );
    assert.deepEqual([sent, audited], [[], []]);
  });

  it("the personal trace is written BEFORE the webshop call: if it cannot be written nothing is sent, and a webshop refusal leaves it requested", async () => {
    const noTrace = statusService({ parcel: false, requestError: true });
    await assert.rejects(
      noTrace.orders.changeStatus(
        "order_38",
        "out_for_delivery",
        "user_1",
        true,
        NOW,
        { personalDelivery: true },
      ),
      /audit write failed/,
    );
    assert.deepEqual([noTrace.sent, noTrace.audited], [[], []]);
    const refused = statusService({
      parcel: false,
      transitionError: new MedusaAdminHttpError(
        422,
        JSON.stringify({ message: "A levonás nem sikerült" }),
      ),
    });
    await assert.rejects(
      refused.orders.changeStatus(
        "order_38",
        "out_for_delivery",
        "user_1",
        true,
        NOW,
        { personalDelivery: true },
      ),
      (error: unknown) =>
        (error as Error).constructor.name === "UnprocessableEntityException",
    );
    assert.equal(refused.sent.length, 0);
    assert.deepEqual(refused.audited, [{ requested: PERSONAL_TRACE }]);
  });

  /*
    A BOLTI ÁTVÉTEL LEZÁRÁSA SZÁMLA VAGY PÉNZ NÉLKÜL (acrobot 85698, 85963). MI PIROSÍT: ha kérdés nélkül lezár; ha a kérdés után bármi eljut a
    webshopba vagy a naplóba; ha a választás nyoma a webshop-hívás UTÁN íródik; ha a választás felülbírálásnak látszik; ha a rendelésen nem marad meg.
  */
  const paidBy = (provider: string, status: string, captured = 0) => ({
    status,
    amount: 1000,
    captured_amount: captured,
    refunded_amount: 0,
    payments: [{ provider_id: provider, data: null }],
  });
  const PICKUP = {
    storePickup: true,
    collectable: true,
    invoice: false,
    parcel: false,
    payment: paidBy("pp_system_default", "authorized"),
  };
  const TRANSFER = {
    ...PICKUP,
    payment: paidBy("pp_acropora_transfer", "awaiting"),
  };
  const trace = (
    invoice: "later" | null,
    reason: string,
    missing: string[],
    unpaid: string | null = null,
  ) => ({
    pickup: { invoice, unpaid },
    userId: "user_1",
    orderId: "order_38",
    from: "ready_for_pickup",
    to: "closed",
    reason,
    missing,
  });
  const close = (
    made: ReturnType<typeof statusService>,
    choice: {
      withoutInvoice?: "later";
      closeUnpaid?: boolean;
    } = {},
  ) =>
    made.orders.changeStatus("order_38", "closed", "user_1", true, NOW, choice);
  const refused = async (
    options: Parameters<typeof statusService>[0],
    choice: Parameters<typeof close>[1],
    sentence: RegExp,
  ) => {
    const made = statusService(options);
    await assert.rejects(close(made, choice), (error: unknown) => {
      assert.equal((error as Error).constructor.name, "ConflictException");
      assert.match((error as Error).message, sentence);
      return true;
    });
    assert.deepEqual([made.sent, made.audited], [[], []]);
  };

  it("closing a store pickup without an invoice asks: nothing reaches the shop or the audit", () =>
    refused(PICKUP, {}, /^Ehhez a rendeléshez nincs kiállított számla/));

  it("said that the invoice comes later it closes: requested before the shop's call, applied after, and the order says who and when", async () => {
    const kept = {
      at: "2026-12-29T17:00:00.000Z",
      by: "Luca",
      invoice: "later",
      receiptNumber: null,
      unpaid: null,
    };
    const made = statusService({ ...PICKUP, pickupClosed: kept });
    const result = await close(made, { withoutInvoice: "later" });
    const LATER = trace("later", "A számla később készül", [
      "kiállított számla",
    ]);
    assert.equal(made.sent.length, 1);
    assert.deepEqual(made.audited.slice(0, 2), [
      { requested: LATER },
      { applied: "audit_row_1", trace: LATER },
    ]);
    assert.equal(made.audited.length, 3);
    assert.deepEqual(
      [
        result.shippingGateOverridden,
        result.personalDelivery,
        result.order.pickupClosed,
        result.order.pickupUnpaid,
      ],
      [false, false, kept, undefined],
    );
  });

  /*
    „RENDEZVE” (card 95d0169f). RED when: a closed pickup's missing money or invoice cannot be settled, or an open one's can; settling one
    settles the other; a signal that is not there, or stands on something else by now, is settled unseen; a second press writes a second row;
    a new invoice cancelled later stays silent.
  */
  it("a closed pickup's signals are settled one by one, as the page showed them", async () => {
    const options: Parameters<typeof statusService>[0] = {
      ...TRANSFER,
      pickupClosed: {
        at: "2026-12-29T17:00:00.000Z",
        by: "Luca",
        invoice: "later",
        receiptNumber: null,
        unpaid: "transfer",
      },
    };
    const made = statusService(options);
    const settle = (
      signal: WebshopSignalSettleInput["signal"],
      basis: string,
    ) =>
      made.orders.settleSignal(
        "order_38",
        { signal, basis, reason: "A pénztárnál fizetett" },
        "user_1",
        NOW,
      );
    const refusal = (attempt: Promise<unknown>) =>
      assert.rejects(attempt, (error: unknown) => {
        assert.equal((error as Error).constructor.name, "ConflictException");
        assert.match((error as Error).message, /megváltozott vagy megszűnt/);
        return true;
      });
    // still waiting to be collected: nothing to settle yet
    await refusal(settle("pickup_unpaid", "transfer"));
    await close(made, { withoutInvoice: "later", closeUnpaid: true });
    const shown = await made.orders.detail("order_38", NOW);
    assert.deepEqual(shown.signals, [
      { signal: "pickup_unpaid", basis: "transfer" },
      { signal: "invoice", basis: "none" },
    ]);

    made.audited.length = 0;
    await refusal(settle("pickup_unpaid", "balance"));
    await refusal(settle("placement_letter", "unsent"));
    assert.deepEqual(made.audited, []);

    const row = {
      orderId: "order_38",
      userId: "user_1",
      signal: "pickup_unpaid",
      basis: "transfer",
      reason: "A pénztárnál fizetett",
    };
    const settled = {
      by: "user_1",
      at: "2026-12-30T10:00:00.000Z",
      reason: row.reason,
    };
    for (const result of [
      await settle("pickup_unpaid", "transfer"),
      await settle("pickup_unpaid", "transfer"),
    ])
      assert.deepEqual(result.signals, [
        { signal: "pickup_unpaid", basis: "transfer", settled },
        { signal: "invoice", basis: "none" },
      ]);
    assert.deepEqual(made.audited, [row]);

    // pressed by mistake: taken back once, however many times it is pressed, and it can be settled again
    const reopen = (basis: string) =>
      made.orders.reopenSignal(
        "order_38",
        { signal: "pickup_unpaid", basis },
        "user_2",
        NOW,
      );
    await refusal(reopen("balance"));
    for (const result of [await reopen("transfer"), await reopen("transfer")])
      assert.deepEqual(result.signals?.[0], {
        signal: "pickup_unpaid",
        basis: "transfer",
      });
    assert.deepEqual(made.audited.slice(1), [
      { ...row, userId: "user_2", reason: null },
    ]);
    const again = await settle("pickup_unpaid", "transfer");
    assert.deepEqual(again.signals?.[0]?.settled, settled);

    await settle("invoice", "none");
    options.lastCancelled = "inv_9";
    const later = await made.orders.detail("order_38", NOW);
    assert.deepEqual(later.signals?.[1], {
      signal: "invoice",
      basis: "inv_9",
    });
  });

  it("every closed order without an invoice has the signal, on the last cancelled one; a receipt, an invoice or a calling-off takes it away", async () => {
    const signals = async (
      options: Parameters<typeof statusService>[0],
      choice: Parameters<typeof close>[1] = {},
    ) => {
      const made = statusService(options);
      const open = await made.orders.detail("order_38", NOW);
      assert.equal(open.signals, undefined);
      await close(made, choice);
      return (await made.orders.detail("order_38", NOW)).signals;
    };
    // a courier's order: nobody was asked at its closing
    const sentOut = { ...PICKUP, storePickup: false };
    assert.deepEqual(await signals(sentOut), [
      { signal: "invoice", basis: "none" },
    ]);
    assert.deepEqual(await signals({ ...sentOut, lastCancelled: "inv_1" }), [
      { signal: "invoice", basis: "inv_1" },
    ]);
    assert.equal(await signals({ ...sentOut, invoice: true }), undefined);
    // called off in the shop after its closing
    const calledOff = { ...sentOut, cancelled: false };
    const made = statusService(calledOff);
    await close(made);
    calledOff.cancelled = true;
    assert.equal(
      (await made.orders.detail("order_38", NOW)).signals,
      undefined,
    );
    assert.equal(
      await signals(
        {
          ...PICKUP,
          pickupClosed: {
            at: "2026-12-29T17:00:00.000Z",
            by: "Luca",
            invoice: "receipt",
            receiptNumber: "2876/00003",
            unpaid: null,
          },
        },
        { withoutInvoice: "later" },
      ),
      undefined,
    );
  });

  it("a prepaid order, and one whose invoice is on its way, can be closed for a later invoice too", async () => {
    const paid = {
      ...PICKUP,
      payment: paidBy("pp_stripe_stripe", "completed", 1000),
    };
    for (const options of [paid, { ...PICKUP, issuing: true }]) {
      await refused(options, {}, /nincs kiállított számla/);
      const made = statusService(options);
      await close(made, { withoutInvoice: "later" });
      assert.deepEqual(made.audited[0], {
        requested: trace("later", "A számla később készül", [
          "kiállított számla",
        ]),
      });
    }
  });

  it("a transfer that has not come is asked by itself; said, it closes and stays on the order", async () => {
    await refused(
      TRANSFER,
      { withoutInvoice: "later" },
      /^Ennek a rendelésnek a pénze még nincs nálunk\. Az átutalás nem érkezett meg/,
    );
    const made = statusService(TRANSFER);
    const result = await close(made, {
      withoutInvoice: "later",
      closeUnpaid: true,
    });
    assert.deepEqual(made.audited[0], {
      requested: trace(
        "later",
        "A számla később készül",
        ["kiállított számla", "beérkezett pénz"],
        "transfer",
      ),
    });
    assert.equal(result.order.pickupUnpaid, "transfer");
    // recorded in the OS it is in, though the shop has not booked it
    const arrived = statusService({
      ...TRANSFER,
      transferReceipt: { advance: false },
    });
    await close(arrived, { withoutInvoice: "later" });
    assert.equal(
      (await arrived.orders.detail("order_38", NOW)).pickupUnpaid,
      undefined,
    );
  });

  it("the pickup half of a mixed cart paid by card is asked with an invoice too", async () => {
    const half = {
      ...PICKUP,
      invoice: true,
      parent: "order_37",
      payment: paidBy("pp_stripe_stripe", "authorized"),
    };
    await refused(
      half,
      {},
      /A kártyát a kosár másik rendelésének Kiszállítása/,
    );
    const made = statusService(half);
    await close(made, { closeUnpaid: true });
    assert.deepEqual(made.audited[0], {
      requested: trace(
        null,
        "A pénz megérkezése előtt lezárva",
        ["beérkezett pénz"],
        "shared_card",
      ),
    });
    // the same hold on a plain card order: the closing takes it, no question
    const plain = statusService({ ...half, parent: undefined });
    await close(plain);
    assert.equal(plain.audited.length, 1);
  });

  it("if the choice cannot be written down, the order is not closed", async () => {
    const made = statusService({ ...PICKUP, requestError: true });
    await assert.rejects(
      close(made, { withoutInvoice: "later" }),
      /audit write failed/,
    );
    assert.deepEqual([made.sent, made.audited], [[], []]);
  });

  it("with an invoice and its money it closes without a question, and a choice sent anyway leaves no trace", async () => {
    const made = statusService({
      ...PICKUP,
      invoice: true,
      pickupClosed: { at: "x", by: null },
    });
    const result = await close(made, {
      withoutInvoice: "later",
      closeUnpaid: true,
    });
    assert.equal(made.audited.length, 1);
    assert.deepEqual(
      [
        result.order.pickupClosed,
        result.order.pickupInvoiceMissing,
        result.order.pickupUnpaid,
      ],
      [undefined, undefined, undefined],
    );
  });

  it("the page says beforehand what is missing, for a store pickup only", async () => {
    const said = async (options: Parameters<typeof statusService>[0]) => {
      const page = await statusService(options).orders.detail("order_38", NOW);
      return [page.pickupInvoiceMissing, page.pickupUnpaid];
    };
    const none = [undefined, undefined];
    assert.deepEqual(await said(PICKUP), [
      { stockByInvoice: false },
      undefined,
    ]);
    assert.deepEqual(await said({ ...PICKUP, issuing: true }), [
      { stockByInvoice: false, issuing: true },
      undefined,
    ]);
    assert.deepEqual(await said(TRANSFER), [
      { stockByInvoice: false },
      "transfer",
    ]);
    assert.deepEqual(await said({ ...TRANSFER, storePickup: false }), none);
    assert.deepEqual(await said({ ...TRANSFER, cancelled: true }), none);
    assert.deepEqual(await said({ ...PICKUP, invoice: true }), none);
  });

  it("a store pickup leaves no personal trace: the choice does not apply there", async () => {
    const { orders, audited } = statusService({
      storePickup: true,
      invoice: false,
      parcel: false,
    });
    const result = await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
      { personalDelivery: true },
    );
    assert.equal(result.personalDelivery, false);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_38",
        from: "stocking",
        to: "out_for_delivery",
      },
    ]);
  });

  it("a reason sent with the personal choice is not an override: the trace is the personal one with the constant reason", async () => {
    const { orders, audited } = statusService({ parcel: false });
    const result = await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
      {
        personalDelivery: true,
        overrideReason: "A csomagot a GLS portálján adtuk fel kézzel",
        canOverride: true,
      },
    );
    assert.equal(result.shippingGateOverridden, false);
    assert.equal(result.personalDelivery, true);
    assert.deepEqual(audited[0], { requested: PERSONAL_TRACE });
  });

  it("with a parcel already there the personal trace names no missing part", async () => {
    const { orders, audited } = statusService({ parcel: true });
    await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
      {
        personalDelivery: true,
      },
    );
    assert.deepEqual(audited[0], {
      requested: { ...PERSONAL_TRACE, missing: [] },
    });
  });

  it("with the invoice and the parcel, shipping goes (the default of the other tests)", async () => {
    const { orders, sent } = statusService({ invoice: true, parcel: true });
    await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
    );
    assert.equal(sent.length, 1);
  });

  it("a store pickup is not gated: it has no parcel", async () => {
    const { orders, sent } = statusService({
      storePickup: true,
      invoice: false,
      parcel: false,
    });
    await orders.changeStatus(
      "order_38",
      "out_for_delivery",
      "user_1",
      true,
      NOW,
    );
    assert.equal(sent.length, 1);
  });

  it("only shipping is gated: closing unsuccessfully needs neither", async () => {
    const { orders, sent } = statusService({ invoice: false, parcel: false });
    await orders.changeStatus(
      "order_38",
      "closed_unsuccessfully",
      "user_1",
      true,
      NOW,
    );
    assert.equal(sent.length, 1);
  });

  it("a stale page gets the 'refresh' sentence, not the gate's: the table is checked first", async () => {
    const { orders } = statusService({ invoice: false, parcel: false });
    await assert.rejects(
      orders.changeStatus("order_38", "closed", "user_1", true, NOW),
      /Frissítsd az oldalt/,
    );
  });

  it("a refused capture is 422 with the webshop's own sentence, and nothing is audited", async () => {
    const refusal = new MedusaAdminHttpError(
      400,
      JSON.stringify({
        type: "not_allowed",
        message:
          "The shared card payment cannot be captured for 21950 (authorized 17000)",
      }),
    );
    const { orders, audited } = statusService({ transitionError: refusal });
    await assert.rejects(
      orders.changeStatus("order_38", "out_for_delivery", "user_1", true, NOW),
      (error: unknown) => {
        assert.equal(
          (error as Error).constructor.name,
          "UnprocessableEntityException",
        );
        assert.match(
          (error as Error).message,
          /A státusz nem változott\. A webshop válasza: The shared card payment cannot be captured/,
        );
        return true;
      },
    );
    assert.deepEqual(audited, []);
  });

  /*
    Card 52fe30b1. RED when: the sentence claims the status did not change, although the shop may have finished (a capture, a refund) after
    the answer was lost; or a wait that ran out is a bare 500.
  */
  it("no usable answer from the webshop is 503, and it does not claim that nothing happened", async () => {
    for (const [transitionError, sentence] of [
      [
        new MedusaAdminHttpError(502, "bad gateway"),
        /^A webshop nem adott rendes választ \(HTTP 502\), ezért nem tudjuk, hogy a státusz megváltozott-e\. Töltsd újra/,
      ],
      [
        new DOMException("timed out", "TimeoutError"),
        /^A webshop nem adott rendes választ, ezért nem tudjuk/,
      ],
    ] as const) {
      const { orders, audited } = statusService({ transitionError });
      await assert.rejects(
        orders.changeStatus(
          "order_38",
          "closed_unsuccessfully",
          "user_1",
          true,
          NOW,
        ),
        (error: unknown) => {
          assert.ok(error instanceof ServiceUnavailableException);
          assert.match(error.message, sentence);
          return true;
        },
      );
      assert.deepEqual(audited, []);
    }
  });

  // card 52fe30b1. RED when: a done move looks like a failed one, because the page could not be read again after it
  it("a move that was done says so when the page cannot be read again", async () => {
    const { orders, sent, audited } = statusService({});
    orders.detail = async () => {
      throw new ServiceUnavailableException("A webshop nem adta ki.");
    };
    await assert.rejects(
      orders.changeStatus(
        "order_38",
        "closed_unsuccessfully",
        "user_1",
        true,
        NOW,
      ),
      (error: unknown) => {
        assert.ok(error instanceof ServiceUnavailableException);
        assert.match(
          error.message,
          /^A státusz megváltozott, de a rendelés lapját most nem tudtuk újra beolvasni\./,
        );
        return true;
      },
    );
    assert.equal(sent.length, 1);
    assert.equal(audited.length, 1);
  });

  // card 52fe30b1. RED when: a done move is answered with an error because its audit row failed, or nothing says who made it
  it("a done move stands when its audit row cannot be written, and the log names who made it", async () => {
    const { orders, sent } = statusService({ recordError: true });
    const logged: string[] = [];
    Object.assign((orders as unknown as { logger: object }).logger, {
      error: (message: string) => void logged.push(message),
    });
    await orders.changeStatus(
      "order_38",
      "closed_unsuccessfully",
      "user_1",
      true,
      NOW,
    );
    assert.equal(sent.length, 1);
    assert.match(
      logged.join(),
      /order_38 was moved from stocking to closed_unsuccessfully by user user_1/,
    );
  });

  it("an order without status is 404", async () => {
    await assert.rejects(
      statusService({ noStatus: true }).orders.changeStatus(
        "order_38",
        "out_for_delivery",
        "u",
        true,
        NOW,
      ),
      (error: unknown) => {
        assert.equal((error as Error).constructor.name, "NotFoundException");
        return true;
      },
    );
  });
});

describe("the active stock shortage on the list (card ac167fc2, third slice)", () => {
  /*
    MI PIROSÍT: ha az aktív (OPEN vagy AGREED) hiány nem jelenik meg a rendelés során, vagy a nyitott és a megállapodott darabszám
    felcserélődik; ha a hiány nélküli rendelés is kap jelölést; ha a szűrő nem csak a hiányosakat adja; ha a számláló a szűrőtől függ
    (a többi számlálóhoz hasonlóan a nézet szerint számol); ha a lista rendelésenként kérdez az OS-től (EGY kötegelt olvasás kell az oldal
    azonosítóira).
  */
  const reset = () => {
    shortagesNow.map = new Map();
    shortagesNow.asked = [];
  };

  it("puts the open and agreed counts on the order's row, and null on the others", async () => {
    shortagesNow.map = new Map([
      ["order_1", { open: 1, agreed: 0 }],
      ["order_3", { open: 0, agreed: 2 }],
    ]);
    try {
      const result = await service([order(1), order(2), order(3)]).orders.list(
        { view: "all" },
        NOW,
      );
      assert.deepEqual(
        result.items.map((item) => [item.id, item.stockShortage]).sort(),
        [
          ["order_1", { open: 1, agreed: 0 }],
          ["order_2", null],
          ["order_3", { open: 0, agreed: 2 }],
        ],
      );
    } finally {
      reset();
    }
  });

  it("filters to the orders with an active shortage, and counts them by the view, not by the filter", async () => {
    shortagesNow.map = new Map([
      ["order_1", { open: 1, agreed: 0 }],
      ["order_3", { open: 0, agreed: 1 }],
    ]);
    try {
      const orders = [order(1), order(2), order(3), order(4)];
      const filtered = await service(orders).orders.list(
        { view: "all", shortage: "active" },
        NOW,
      );
      assert.deepEqual(filtered.items.map((item) => item.id).sort(), [
        "order_1",
        "order_3",
      ]);
      assert.equal(filtered.total, 2);
      assert.equal(filtered.shortageOrders, 2);
      const unfiltered = await service(orders).orders.list(
        { view: "all" },
        NOW,
      );
      assert.equal(unfiltered.total, 4);
      assert.equal(unfiltered.shortageOrders, 2);
      // another filter narrows the page, not the count (it follows the view, like the other counters)
      const searched = await service(orders).orders.list(
        { view: "all", q: "vevo1@" },
        NOW,
      );
      assert.equal(searched.total, 1);
      assert.equal(searched.shortageOrders, 2);
    } finally {
      reset();
    }
  });

  it("asks the OS ONCE for all the order ids of the list, not once per order", async () => {
    try {
      await service([order(1), order(2), order(3)]).orders.list(
        { view: "all" },
        NOW,
      );
      assert.equal(shortagesNow.asked.length, 1);
      assert.deepEqual([...shortagesNow.asked[0]!].sort(), [
        "order_1",
        "order_2",
        "order_3",
      ]);
    } finally {
      reset();
    }
  });
});

describe("the canceled orders still owing a transfer back, on the list (card 3aa69811)", () => {
  /*
    MI PIROSÍT: ha a lemondott, visszautalandó rendelés a „Nyitott” nézetben nem található a szűrővel (ott a lemondottak nincsenek benne);
    ha a darabszám a nézettől vagy a szűrőtől függ; ha a már visszautalt vagy a sima rendelés is a szűrő eredményében van.
  */
  const rows = [
    {
      ...order(1),
      status: "canceled",
      transfer_refund: "due" as const,
      transfer_refund_amount: 11199,
    },
    { ...order(2), status: "canceled", transfer_refund: "sent" as const },
    order(3),
  ];

  it("finds the due ones in the open view too, and counts them whatever the view and filter", async () => {
    const open = await service(rows).orders.list({ view: "open" }, NOW);
    assert.deepEqual(
      open.items.map((item) => item.id),
      ["order_3"],
    );
    assert.equal(open.transferRefundDue, 1);
    const filtered = await service(rows).orders.list(
      { view: "open", transferRefund: "due" },
      NOW,
    );
    assert.deepEqual(
      filtered.items.map((item) => [item.id, item.transferRefund]),
      [["order_1", "due"]],
    );
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0]!.transferRefundAmount, 11199);
    assert.equal(filtered.transferRefundDue, 1);
    const all = await service(rows).orders.list({ view: "all" }, NOW);
    assert.deepEqual(
      all.items.map((item) => [item.id, item.transferRefund]).sort(),
      [
        ["order_1", "due"],
        ["order_2", "sent"],
        ["order_3", undefined],
      ],
    );
    assert.equal(all.transferRefundDue, 1);
  });
});
