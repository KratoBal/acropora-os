import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  MedusaGiftCardRow,
  MedusaGiftCardTransactionRow,
} from "../webshop-gift-cards/webshop-gift-cards.client.js";
import {
  GIFT_CARD_READ_LIMIT_MS,
  WebshopGiftCardSaleService,
} from "./webshop-gift-card-sale.service.js";

/*
  WAS A SOLD GIFT CARD PAID WITH (card 737b26cf). WHAT TURNS RED: a card paid with reads as unspent, or another order's card stops this
  one; a card taken back (switched off, even with no balance left) or a payment given back in full reads as spent; of two cards only
  the first is named; a card not issued yet and one older than the shop's list read the same; a shop that does not answer, does not
  name the cards' orders, or whose list does not reach back to the order passes as unspent; a shop that hangs keeps the storno waiting.
*/
type Card = Partial<MedusaGiftCardRow> & {
  ledger?: Pick<MedusaGiftCardTransactionRow, "kind" | "amount">[];
};
const card = (id: string, over: Card = {}) => ({
  id,
  code_last4: id.toUpperCase(),
  initial_amount: 5000,
  balance: 5000,
  status: "active",
  source: "sale",
  order_id: "order_1",
  created_at: "2026-12-20T10:00:00.000Z",
  ledger: [{ kind: "issue", amount: 5000 }],
  ...over,
});
const paid = (id: string, amount: number, over: Card = {}) =>
  card(id, {
    balance: 5000 - amount,
    ledger: [
      { kind: "issue", amount: 5000 },
      { kind: "redeem", amount: -amount },
    ],
    ...over,
  });

const check = (
  cards: ReturnType<typeof card>[],
  options: {
    truncated?: boolean;
    orderCreated?: string | null;
    down?: "list" | "get" | "order";
    /** Every card the order sold, not only whether one was paid with. */
    sold?: true;
  } = {},
) => {
  const reads: string[] = [];
  const answer = <T>(name: "list" | "get" | "order", value: T) => {
    reads.push(name);
    if (options.down === name) throw new Error("down");
    return value;
  };
  const service = new WebshopGiftCardSaleService(
    { resolve: async () => ({ apiKey: "k" }) } as never,
    (() => ({
      list: async () =>
        answer("list", {
          gift_cards: cards,
          truncated: options.truncated ?? false,
        }),
      get: async (id: string) => {
        const found = cards.find((row) => row.id === id)!;
        return answer("get", { ...found, transactions: found.ledger });
      },
    })) as never,
    (() => ({
      order: async () =>
        answer(
          "order",
          options.orderCreated === null
            ? null
            : { created_at: options.orderCreated ?? "2026-12-20T09:00:00Z" },
        ),
    })) as never,
  );
  return options.sold
    ? service.sold("order_1").then((result) => ({ result, reads }))
    : service.of("order_1").then((result) => ({ result, reads }));
};

describe("the gift card an order sold, before its invoice is cancelled", () => {
  it("a card paid with is spent, by its amount; another order's card, or a gift of the OS, says nothing", async () => {
    const { result } = await check([
      paid("aaaa", 2100),
      paid("bbbb", 900, { order_id: "order_2" }),
      paid("cccc", 700, { order_id: null, source: null }),
    ]);
    assert.deepEqual(result, {
      state: "spent",
      cards: [{ last4: "AAAA", spent: 2100 }],
    });
    assert.deepEqual(
      (await check([card("aaaa"), paid("bbbb", 900, { order_id: "order_2" })]))
        .result,
      { state: "unspent" },
    );
  });

  it("of several cards every one paid with is named, wherever it stands", async () => {
    const { result } = await check([
      card("aaaa"),
      paid("bbbb", 5000),
      paid("cccc", 300, { status: "disabled" }),
    ]);
    assert.deepEqual(result, {
      state: "spent",
      cards: [
        { last4: "BBBB", spent: 5000 },
        { last4: "CCCC", spent: 300 },
      ],
    });
  });

  it("a card taken back is not spent, with its balance or without; nor is one whose payment was voided or given back", async () => {
    for (const row of [
      card("aaaa", { status: "disabled" }),
      card("aaaa", { status: "disabled", balance: 0 }),
      card("aaaa", {
        balance: 4999,
        ledger: [
          { kind: "redeem", amount: -2000 },
          { kind: "void", amount: 500 },
          { kind: "refund", amount: 1500 },
        ],
      }),
    ])
      assert.deepEqual((await check([row])).result, { state: "unspent" });
    assert.deepEqual(
      (
        await check([
          card("aaaa", {
            balance: 4500,
            ledger: [
              { kind: "redeem", amount: -2000 },
              { kind: "refund", amount: 1500 },
            ],
          }),
        ])
      ).result,
      { state: "spent", cards: [{ last4: "AAAA", spent: 500 }] },
    );
  });

  it("a card not issued yet is unspent, and the order is not even asked while the list is whole", async () => {
    const other = card("bbbb", { order_id: "order_2" });
    assert.deepEqual(await check([other]), {
      result: { state: "unspent" },
      reads: ["list"],
    });
    assert.deepEqual((await check([])).result, { state: "unspent" });
  });

  it("a cut list that reaches back to the order still tells; one that does not is unlisted, and so is an unknown time", async () => {
    const cut = (listedFrom: string | null, orderCreated: string) =>
      check(
        [
          card("bbbb", {
            order_id: "order_2",
            created_at: "2026-12-27T10:00:00Z",
          }),
          card("cccc", { order_id: "order_3", created_at: listedFrom }),
        ],
        { truncated: true, orderCreated },
      ).then(({ result }) => result.state);
    assert.equal(
      await cut("2026-12-01T10:00:00Z", "2026-12-01T10:00:01Z"),
      "unspent",
    );
    assert.equal(
      await cut("2026-12-01T10:00:00Z", "2026-12-01T09:59:59Z"),
      "unlisted",
    );
    assert.equal(await cut(null, "2026-12-01T10:00:01Z"), "unlisted");
    // a card found and paid with stops it all the same
    assert.equal(
      (await check([paid("aaaa", 1)], { truncated: true })).result.state,
      "spent",
    );
  });

  // card b9a62a5c. RED when: a card that can still pay reads as harmless, a switched off, empty or expired one as live; a cut list drops what it does show
  it("every card the order sold, with what is on it and whether it can still pay", async () => {
    const { result } = await check(
      [
        card("aaaa"),
        paid("bbbb", 2100, { expires_at: "2999-01-01T00:00:00Z" }),
        paid("cccc", 5000),
        paid("dddd", 300, { status: "disabled" }),
        card("eeee", { expires_at: "2026-01-01T00:00:00Z" }),
        card("ffff", { order_id: "order_2" }),
      ],
      { sold: true },
    );
    assert.deepEqual(result, {
      state: "listed",
      cards: [
        { last4: "AAAA", spent: 0, balance: 5000, live: true },
        { last4: "BBBB", spent: 2100, balance: 2900, live: true },
        { last4: "CCCC", spent: 5000, balance: 0, live: false },
        { last4: "DDDD", spent: 300, balance: 4700, live: false },
        { last4: "EEEE", spent: 0, balance: 5000, live: false },
      ],
    });
    const cut = {
      truncated: true,
      orderCreated: "2026-12-01T00:00:00Z",
    };
    const known = { last4: "AAAA", spent: 0, balance: 5000, live: true };
    assert.deepEqual(
      (await check([card("aaaa")], { ...cut, sold: true })).result,
      { state: "unlisted", cards: [known] },
    );
    assert.deepEqual((await check([card("aaaa")], cut)).result, {
      state: "unlisted",
    });
  });

  it("a shop that does not answer, has no such order, or does not name the cards' orders is unreadable", async () => {
    const states = [
      check([card("aaaa")], { down: "list" }),
      check([paid("aaaa", 1)], { down: "get" }),
      check([], { truncated: true, down: "order" }),
      check([], { truncated: true, orderCreated: null }),
      check([card("bbbb", { order_id: undefined })]),
    ];
    for (const { result } of await Promise.all(states))
      assert.deepEqual(result, { state: "unreadable" });
  });

  // a shop that hangs on ANY of the reads, not only on the first: one limit holds for all of them
  it("a shop that does not finish within the limit is unreadable, and a quick answer leaves no timer behind", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const never = new Promise<never>(() => {});
    const hangs = (at: "key" | "list" | "get") =>
      new WebshopGiftCardSaleService(
        {
          resolve: async () => (at === "key" ? never : { apiKey: "k" }),
        } as never,
        (() => ({
          list: async () =>
            at === "list"
              ? never
              : { gift_cards: [paid("aaaa", 1)], truncated: false },
          get: async () => never,
        })) as never,
      ).of("order_1");
    for (const at of ["key", "list", "get"] as const) {
      let answer: unknown = "waiting";
      const asked = hangs(at).then((state) => (answer = state));
      await new Promise(setImmediate);
      t.mock.timers.tick(GIFT_CARD_READ_LIMIT_MS - 1);
      await new Promise(setImmediate);
      assert.equal(answer, "waiting", at);
      t.mock.timers.tick(1);
      await asked;
      assert.deepEqual(answer, { state: "unreadable" }, at);
    }
    // under a browser's or a proxy's patience, or the late answer still cancels an invoice nobody is watching
    assert.ok(GIFT_CARD_READ_LIMIT_MS <= 30_000);
    const cleared = t.mock.method(globalThis, "clearTimeout");
    assert.equal((await check([card("aaaa")])).result.state, "unspent");
    assert.equal(cleared.mock.callCount(), 1);
  });
});
