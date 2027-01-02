import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthenticatedUser, WebshopOrderDetail } from "@acropora/types";

import {
  MedusaAdminHttpError,
  type MedusaAdminClient,
} from "../../integrations/medusa/medusa-admin.client.js";
import { WebshopOrderLinesService } from "./webshop-order-lines.service.js";
import type { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import type { WebshopOrdersService } from "./webshop-orders.service.js";

/*
  A TÉTELMŰVELETEK A WEBSHOP SZERKESZTÉSI ÚTJÁN. MI PIROSÍT: a művelet nem a
  Medusa sorrendjében megy (megnyitás, változás, kérés, megerősítés); a
  csere nem veszi ki a régi tételt; egy elbukott lépés után félbehagyott
  szerkesztés marad a webshopban; a webshop elutasítása 500, vagy elveszik a
  mondata; tiltott állapotban, vagy az utolsó tétel törlésénél a webshop
  hívódik; a művelet nem kerül auditba, vagy a bukott is auditba kerül.
*/
const USER = { id: "user_1", displayName: "Luca" } as AuthenticatedUser;

const DETAIL = {
  id: "order_38",
  lines: [
    {
      id: "i1",
      title: "Reef Salt Pro 20 kg",
      quantity: 1,
      unitPrice: 18900,
      total: 18900,
    },
    {
      id: "i2",
      title: "Coral Food · 100 ml",
      quantity: 2,
      unitPrice: 3000,
      total: 6000,
    },
  ],
  totals: { total: 24900 },
  lineEdit: { allowed: true, reason: null },
  version: 4,
} as unknown as WebshopOrderDetail;

function setup(
  over: {
    detail?: Partial<WebshopOrderDetail>;
    failAt?: string;
    failWith?: MedusaAdminHttpError;
    /** The order's version as the shop says it once the edit is open. */
    openVersion?: number;
    prices?: Map<string, number> | Error;
    /** The page cannot be read after the change. */
    unreadableAfter?: boolean;
    /** What the shop answers to a line named by hand. */
    custom?: { vat_rate: number } | Error;
    traced?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const audited: unknown[] = [];
  const step =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args.slice(1)].join(" "));
      if (over.failAt === name)
        throw (
          over.failWith ??
          new MedusaAdminHttpError(
            400,
            JSON.stringify({
              message: "A szerkesztés után a rendelés többe kerül",
            }),
          )
        );
    };
  const client = {
    order: async () => ({ version: over.openVersion ?? 4 }),
    beginOrderEdit: step("begin"),
    setOrderEditItemQuantity: step("quantity"),
    addOrderEditItem: step("add"),
    addCustomOrderLine: async (orderId: string, line: unknown) => {
      calls.push(`custom ${orderId} ${JSON.stringify(line)}`);
      if (over.custom instanceof Error) throw over.custom;
      return { item_id: "i9", order_total: 0, vat_rate: 27, ...over.custom };
    },
    requestOrderEdit: step("request"),
    confirmOrderEdit: step("confirm"),
    cancelOrderEdit: step("cancel"),
    searchVariantsBySku: async () => [
      {
        id: "v9",
        title: "Default variant",
        sku: "KR-100",
        product: { title: "Krill 100 g" },
      },
    ],
    searchVariants: async () => [
      {
        id: "v1",
        title: "Default variant",
        sku: "RSP-25",
        product: { title: "Reef Salt Pro 25 kg" },
      },
      {
        id: "v2",
        title: "250 ml",
        sku: "CF-250",
        product: { title: "Coral Food" },
      },
      {
        id: "v3",
        title: "Ajándékkártya",
        sku: "GIFT",
        product: { title: "Ajándékkártya", is_giftcard: true },
      },
    ],
  } as unknown as MedusaAdminClient;
  const orders = {
    detail: async () => {
      const detail = { ...DETAIL, ...over.detail };
      if (!calls.includes("confirm")) return detail;
      if (over.unreadableAfter) throw new Error("unreadable");
      const added = calls.some((call) => call.startsWith("add "));
      return {
        ...detail,
        lines: [
          ...detail.lines,
          ...(added
            ? [
                {
                  id: "i3",
                  title: "Filter Wool",
                  variantTitle: null,
                  sku: "FW",
                },
              ]
            : []),
        ],
      };
    },
    adminClient: async () => client,
  } as unknown as WebshopOrdersService;
  const repository = {
    recordLineEdit: async (input: unknown) => void audited.push(input),
    lineAddTraced: async () => over.traced ?? false,
    catalogSkus: async (query: string) => (query === "krill" ? ["KR-100"] : []),
    shopPricesBySku: async (skus: string[]) => {
      const prices = over.prices ?? new Map([["FW", 990]]);
      if (prices instanceof Error) throw prices;
      return new Map([...prices].filter(([sku]) => skus.includes(sku)));
    },
  } as unknown as WebshopOrdersRepository;
  return {
    calls,
    audited,
    service: new WebshopOrderLinesService(orders, repository),
  };
}

describe("WebshopOrderLinesService", () => {
  it("a quantity goes through Medusa's edit: begin, change, request, confirm; audited", async () => {
    const { calls, audited, service } = setup();
    await service.edit(
      "order_38",
      "i2",
      { kind: "quantity", quantity: 1 },
      USER,
    );
    assert.deepEqual(calls, [
      "begin OS: mennyiség · Coral Food · 100 ml",
      "quantity i2 1",
      "request",
      "confirm",
    ]);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_38",
        itemId: "i2",
        title: "Coral Food · 100 ml",
        before: 2,
        edit: { kind: "quantity", quantity: 1 },
      },
    ]);
  });

  it("a removal is quantity 0; a replacement removes the old line and adds the new", async () => {
    const removal = setup();
    await removal.service.edit("order_38", "i1", { kind: "remove" }, USER);
    assert.deepEqual(removal.calls.slice(1), [
      "quantity i1 0",
      "request",
      "confirm",
    ]);

    const replacement = setup();
    await replacement.service.edit(
      "order_38",
      "i1",
      { kind: "replace", variantId: "v1", quantity: 2 },
      USER,
    );
    assert.deepEqual(replacement.calls.slice(1), [
      "quantity i1 0",
      "add v1 2",
      "request",
      "confirm",
    ]);
  });

  it("a refused confirm withdraws the edit, says the webshop's reason, and is not audited", async () => {
    const { calls, audited, service } = setup({ failAt: "confirm" });
    await assert.rejects(
      service.edit("order_38", "i2", { kind: "quantity", quantity: 5 }, USER),
      (error: unknown) => {
        assert.equal((error as { status: number }).status, 422);
        assert.match(
          (error as Error).message,
          /A webshop válasza: A szerkesztés után a rendelés többe kerül/,
        );
        return true;
      },
    );
    assert.equal(calls.at(-1), "cancel");
    assert.deepEqual(audited, []);
  });

  it("a webshop that cannot open the edit is not withdrawn (nothing was opened)", async () => {
    const { calls, service } = setup({
      failAt: "begin",
      failWith: new MedusaAdminHttpError(
        400,
        JSON.stringify({ message: "An active order change exists" }),
      ),
    });
    await assert.rejects(
      service.edit("order_38", "i2", { kind: "quantity", quantity: 1 }, USER),
      /nem nyitotta meg a szerkesztést: An active order change exists/,
    );
    assert.deepEqual(calls, ["begin OS: mennyiség · Coral Food · 100 ml"]);
  });

  it("not editable now, the last line's removal, an unknown line or the same quantity: the webshop is not called", async () => {
    const closed = setup({
      detail: {
        lineEdit: {
          allowed: false,
          reason: "A tételek a Kiszállítás előtt módosíthatók.",
        },
      },
    });
    await assert.rejects(
      closed.service.edit("order_38", "i1", { kind: "remove" }, USER),
      { status: 409, message: "A tételek a Kiszállítás előtt módosíthatók." },
    );
    const last = setup({ detail: { lines: [DETAIL.lines[0]!] } });
    await assert.rejects(
      last.service.edit("order_38", "i1", { kind: "remove" }, USER),
      {
        status: 409,
      },
    );
    const unknown = setup();
    await assert.rejects(
      unknown.service.edit("order_38", "fee", { kind: "remove" }, USER),
      {
        status: 404,
      },
    );
    const same = setup();
    await same.service.edit(
      "order_38",
      "i2",
      { kind: "quantity", quantity: 2 },
      USER,
    );
    for (const run of [closed, last, unknown, same])
      assert.deepEqual(run.calls, []);
  });

  /*
    A PRICE SET BY HAND AND ONE MORE LINE (card 551c792e). WHAT TURNS IT RED: the price does not reach the shop, or its trace lacks who, from
    what or to what; the same edit runs twice after a double click; an order changed meanwhile is edited unseen; an open edit stays behind;
    money that is already in is asked to cover more; a gift card's value is rewritten.
  */
  it("a price goes with the line's own quantity; the trace says from what to what", async () => {
    const { calls, audited, service } = setup();
    await service.edit(
      "order_38",
      "i2",
      { kind: "price", unitPrice: 2500, version: 4 },
      USER,
    );
    assert.deepEqual(calls, [
      "begin OS: ár · Coral Food · 100 ml · 3000 -> 2500 Ft · Luca",
      "quantity i2 2 2500",
      "request",
      "confirm",
    ]);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_38",
        itemId: "i2",
        title: "Coral Food · 100 ml",
        before: 2,
        edit: { kind: "price", unitPrice: 2500, version: 4 },
        price: { from: 3000, to: 2500 },
      },
    ]);
  });

  const ADD = { variantId: "v9", quantity: 2, unitPrice: 900, version: 4 };

  it("a new line goes at the price that was said; the trace holds the shop's own price beside it", async () => {
    const { calls, audited, service } = setup();
    const fresh = await service.add("order_38", ADD, USER);
    assert.equal(fresh.lines.length, 3);
    assert.deepEqual(calls, [
      "begin OS: új tétel · 2 db · 900 Ft · Luca",
      "add v9 2 900",
      "request",
      "confirm",
    ]);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_38",
        itemId: "i3",
        title: "Filter Wool",
        before: 0,
        edit: { kind: "add", quantity: 2, variantId: "v9" },
        price: { from: 990, to: 900 },
      },
    ]);
  });

  it("the trace is written even when the shop's price, or the fresh page, cannot be read", async () => {
    const noPrice = setup({ prices: new Error("no prices") });
    await noPrice.service.add("order_38", ADD, USER);
    assert.deepEqual((noPrice.audited[0] as { price: unknown }).price, {
      from: null,
      to: 900,
    });
    const noPage = setup({ unreadableAfter: true });
    await assert.rejects(
      noPage.service.add("order_38", ADD, USER),
      /unreadable/,
    );
    assert.equal((noPage.audited[0] as { itemId: string }).itemId, "v9");
  });

  it("an order changed since the page was read is not touched: before the edit, and inside it", async () => {
    for (const run of [
      (service: WebshopOrderLinesService, version: number) =>
        service.add("order_38", { ...ADD, version }, USER),
      (service: WebshopOrderLinesService, version: number) =>
        service.edit(
          "order_38",
          "i1",
          { kind: "price", unitPrice: 100, version },
          USER,
        ),
    ]) {
      const old = setup();
      await assert.rejects(run(old.service, 3), { status: 409 });
      assert.deepEqual(old.calls, []);
      // the first click's edit was confirmed while the second one waited
      const second = setup({ openVersion: 5 });
      await assert.rejects(run(second.service, 4), {
        status: 409,
        message: /közben megváltozott/,
      });
      assert.deepEqual(second.calls.slice(1), ["cancel"]);
      assert.deepEqual(second.audited, []);
    }
  });

  it("the money already in stops a change above it or below it before the webshop is called; within it, it goes", async () => {
    const price = (unitPrice: number) => (service: WebshopOrderLinesService) =>
      service.edit(
        "order_38",
        "i2",
        { kind: "price", unitPrice, version: 4 },
        USER,
      );
    const count = (quantity: number) => (service: WebshopOrderLinesService) =>
      service.edit("order_38", "i2", { kind: "quantity", quantity }, USER);
    const remove = (service: WebshopOrderLinesService) =>
      service.edit("order_38", "i2", { kind: "remove" }, USER);
    // the order is 24 900: a received transfer of 27 900 leaves room for exactly one more piece of 3 000
    const paid = {
      detail: {
        lineTotalLimits: {
          max: 27900,
          over: "Több.",
          min: 24900,
          under: "Kevesebb.",
        },
      },
    };
    for (const [run, message] of [
      [
        (service: WebshopOrderLinesService) =>
          service.add(
            "order_38",
            { ...ADD, quantity: 1, unitPrice: 3001 },
            USER,
          ),
        "Több.",
      ],
      [price(4501), "Több."],
      [count(4), "Több."],
      [price(2999), "Kevesebb."],
      [count(1), "Kevesebb."],
      [remove, "Kevesebb."],
    ] as const) {
      const { calls, service } = setup(paid);
      await assert.rejects(run(service), { status: 409, message });
      assert.deepEqual(calls, []);
    }
    for (const run of [price(4500), count(3)]) {
      const { calls, service } = setup(paid);
      await run(service);
      assert.equal(calls.at(-1), "confirm");
    }
  });

  it("a confirm without an answer is not called a failure: the page is to be read again", async () => {
    for (const status of [502, 504]) {
      const { audited, service } = setup({
        failAt: "confirm",
        failWith: new MedusaAdminHttpError(status, ""),
      });
      await assert.rejects(service.add("order_38", ADD, USER), {
        status: 503,
        message: /Nem tudjuk, a webshop elmentette-e/,
      });
      assert.deepEqual(audited, []);
    }
    // refused, or stopped before the confirm: that is known
    for (const over of [
      { failAt: "confirm" },
      { failAt: "request", failWith: new MedusaAdminHttpError(502, "") },
    ])
      await assert.rejects(setup(over).service.add("order_38", ADD, USER), {
        message: /A tétel nem került a rendelésre/,
      });
  });

  it("a bad price, a gift card's price, goods beside a gift card, and the same price: the webshop is not called", async () => {
    for (const unitPrice of [0, -5, 10.5, 2_000_001, Number.NaN]) {
      const { calls, service } = setup();
      await assert.rejects(
        service.add("order_38", { ...ADD, unitPrice }, USER),
        { status: 400 },
      );
      await assert.rejects(
        service.edit(
          "order_38",
          "i1",
          { kind: "price", unitPrice, version: 4 },
          USER,
        ),
        { status: 400 },
      );
      assert.deepEqual(calls, []);
    }
    const card = setup({
      detail: { lines: [{ ...DETAIL.lines[0]!, giftCard: true }] },
    });
    const same = setup();
    await assert.rejects(
      card.service.edit(
        "order_38",
        "i1",
        { kind: "price", unitPrice: 5, version: 4 },
        USER,
      ),
      /értéke/,
    );
    await assert.rejects(card.service.add("order_38", ADD, USER), {
      status: 409,
    });
    await same.service.edit(
      "order_38",
      "i1",
      { kind: "price", unitPrice: 18900, version: 4 },
      USER,
    );
    assert.deepEqual([card.calls, same.calls], [[], []]);
  });

  /*
    A LINE NAMED BY HAND (card 551c792e, 2). WHAT TURNS IT RED: a repeat is a new request to the shop, or a second trace; the total the
    operator saw does not travel; a lost answer reads as a refusal; an older shop answers a bare 404.
  */
  const CUSTOM = {
    requestId: "7d6f2f0e-7f5e-4f59-8f2f-0d2f3f6a1b11",
    title: "  Egyedi üvegvágás ",
    quantity: 2,
    unitPrice: 2500,
    expectedTotal: 26840,
  };

  it("a line named by hand goes in one call, with the request, the total seen and who asked; traced once", async () => {
    const { calls, audited, service } = setup();
    await service.addCustom("order_38", CUSTOM, USER);
    assert.deepEqual(calls, [
      `custom order_38 ${JSON.stringify({
        request_id: CUSTOM.requestId,
        title: "Egyedi üvegvágás",
        quantity: 2,
        unit_price: 2500,
        expected_total: 26840,
        actor: "user_1",
      })}`,
    ]);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_38",
        itemId: "i9",
        title: "Egyedi üvegvágás",
        before: 0,
        edit: { kind: "add", quantity: 2 },
        price: { from: null, to: 2500 },
      },
    ]);
    const repeat = setup({ traced: true });
    await repeat.service.addCustom("order_38", CUSTOM, USER);
    assert.deepEqual(repeat.audited, []);
  });

  it("the shop's refusals are said, a lost answer is not a refusal, and nothing is traced", async () => {
    const answer = (status: number, body: unknown) =>
      new MedusaAdminHttpError(status, JSON.stringify(body));
    for (const [custom, status, text] of [
      [
        answer(409, { code: "order_changed", message: "x" }),
        409,
        /közben megváltozott/,
      ],
      [
        answer(409, { code: "request_mismatch", message: "x" }),
        409,
        /^Az előző gombnyomás tétele már a rendelésen van, a mostani módosítás nem\./,
      ],
      [
        answer(409, { code: "busy", message: "Most fizetnek rajta." }),
        422,
        /nem került a rendelésre: Most fizetnek rajta\./,
      ],
      [answer(404, {}), 409, /még nem tud.*Ez a gombnyomás semmit nem írt/],
      [answer(502, {}), 503, /nem tudjuk.*kétszer nem kerül rá/],
      [new Error("timeout"), 503, /nem tudjuk.*kétszer nem kerül rá/],
    ] as const) {
      const { audited, service } = setup({ custom });
      await assert.rejects(
        service.addCustom("order_38", CUSTOM, USER),
        (error: unknown) => {
          assert.equal((error as { status: number }).status, status);
          assert.match((error as Error).message, text);
          return true;
        },
      );
      assert.deepEqual(audited, []);
    }
  });

  it("a bad name, count or price, a paid order and a gift card's order: the webshop is not called", async () => {
    for (const [over, detail] of [
      [{ title: "   " }],
      [{ title: "a".repeat(121) }],
      [{ title: "két\nsor" }],
      [{ quantity: 0 }],
      [{ quantity: 1000 }],
      [{ unitPrice: 0 }],
      [{}, { lineTotalLimits: { max: 31839, over: "Több." } }],
      [{}, { lines: [{ id: "g", giftCard: true }] }],
      [{}, { lineEdit: { allowed: false, reason: "Számla van." } }],
    ] as [Partial<typeof CUSTOM>, Partial<WebshopOrderDetail>?][]) {
      const { calls, service } = setup({ detail });
      await assert.rejects(
        service.addCustom("order_38", { ...CUSTOM, ...over }, USER),
      );
      assert.deepEqual(calls, []);
    }
  });

  it("the limit is counted from the total the page showed: a repeat is not stopped by its own line", async () => {
    const { calls, service } = setup({
      detail: {
        totals: { total: 31840 } as WebshopOrderDetail["totals"],
        lineTotalLimits: { max: 31840, over: "Több." },
      },
    });
    await service.addCustom("order_38", CUSTOM, USER);
    assert.equal(calls.length, 1);
  });

  it("variants read as product · variant, with the shop's price where the OS knows it; a gift card is not offered", async () => {
    const found = (prices: Map<string, number> | Error) =>
      setup({ prices }).service.variants("re");
    assert.deepEqual(await found(new Map([["RSP-25", 21900]])), [
      {
        variantId: "v1",
        title: "Reef Salt Pro 25 kg",
        sku: "RSP-25",
        price: 21900,
      },
      {
        variantId: "v2",
        title: "Coral Food · 250 ml",
        sku: "CF-250",
        price: null,
      },
    ]);
    assert.deepEqual(
      (await found(new Error("down"))).map((option) => option.price),
      [null, null],
    );
    assert.deepEqual(await setup().service.variants(" r "), []);
    // a product the catalog names so comes instead of whatever mentions the word
    assert.deepEqual(
      (await setup().service.variants("krill")).map((option) => option.title),
      ["Krill 100 g"],
    );
  });
});
