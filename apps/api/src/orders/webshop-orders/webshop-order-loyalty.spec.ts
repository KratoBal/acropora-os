import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthenticatedUser } from "@acropora/types";
import { HttpException } from "@nestjs/common";

import {
  MedusaAdminHttpError,
  type MedusaLoyalty,
  type MedusaLoyaltyAdjustment,
} from "../../integrations/medusa/medusa-admin.client.js";
import {
  WebshopOrderLoyaltyService,
  loyaltyViewOf,
} from "./webshop-order-loyalty.service.js";
import type { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import type { WebshopOrdersService } from "./webshop-orders.service.js";

/*
  THE LOYALTY POINTS ON THE ORDER PAGE (card dfb79916, second slice). WHAT TURNS RED: a guest order showing a zero
  balance instead of "no ledger", or a manual credit reaching the shop for it; a point count the shop would refuse (zero,
  a fraction, over the bound) or a missing reason leaving the OS; the request id not travelling as the shop's
  idempotency key; a retry (the shop answers 200) writing a second audit row; the shop's own sentence for an overdraw or
  an unknown customer not reaching the page; the audit row not naming the balance before the movement.
*/
const USER = {
  id: "user_1",
  email: "k@acropora.hu",
  displayName: "Kiss Márta",
} as AuthenticatedUser;

const ledger = (balance: number): MedusaLoyalty => ({
  customer_id: "cus_1",
  balance,
  entries: [
    {
      id: "loyent_2",
      kind: "adjustment",
      points: 200,
      order_id: null,
      reference: "os:r1",
      reason: "Késedelem miatti jóváírás",
      actor: "user_1",
      created_at: "2026-11-19T00:10:00.000Z",
    },
  ],
});

function setup(
  over: {
    customerId?: string | null;
    created?: boolean;
    balanceAfter?: number;
    fail?: MedusaAdminHttpError;
  } = {},
) {
  const calls: unknown[] = [];
  const audited: unknown[] = [];
  const customerId = over.customerId === undefined ? "cus_1" : over.customerId;
  const client = {
    customerLoyalty: async (...args: unknown[]) => {
      calls.push(["read", ...args]);
      if (over.fail && !calls.some((c) => (c as unknown[])[0] === "adjust"))
        throw over.fail;
      return ledger(over.balanceAfter ?? 500);
    },
    adjustCustomerLoyalty: async (input: unknown) => {
      calls.push(["adjust", input]);
      if (over.fail) throw over.fail;
      const adjustment: MedusaLoyaltyAdjustment = {
        balance: over.balanceAfter ?? 500,
        entry: ledger(0).entries[0]!,
      };
      return { created: over.created ?? true, adjustment };
    },
  };
  const orders = {
    source: async () => ({ order: { customer_id: customerId }, status: null }),
    adminClient: async () => client,
  } as unknown as WebshopOrdersService;
  const repository = {
    recordOrderEdit: async (input: unknown) => {
      audited.push(input);
    },
  } as unknown as WebshopOrdersRepository;
  return {
    service: new WebshopOrderLoyaltyService(orders, repository),
    calls,
    audited,
  };
}

const input = (
  over: Partial<{ points: number; reason: string; requestId: string }> = {},
) => ({
  points: 200,
  reason: "Késedelem miatti jóváírás",
  requestId: "r1",
  ...over,
});

describe("reading the points of an order", () => {
  it("a guest order has no ledger: unavailable, and the shop is not asked", async () => {
    const { service, calls } = setup({ customerId: null });
    assert.deepEqual(await service.read("order_1"), { available: false });
    assert.deepEqual(calls, []);
  });

  it("a registered customer's balance and rows come camel-cased, newest first as the shop gave them", async () => {
    const { service, calls } = setup({ balanceAfter: 500 });
    const view = await service.read("order_1");
    assert.deepEqual(calls[0], ["read", "cus_1", 100]);
    assert.deepEqual(view, loyaltyViewOf(ledger(500)));
    assert.equal(view.available && view.entries[0]!.orderId, null);
    assert.equal(
      view.available && view.entries[0]!.createdAt,
      "2026-11-19T00:10:00.000Z",
    );
  });
});

describe("a manual credit or debit", () => {
  it("sends the customer, the points, the trimmed reason and the request id as the shop's key", async () => {
    const { service, calls } = setup();
    const result = await service.adjust(
      "order_1",
      input({ reason: "  Késedelem miatti jóváírás  " }),
      USER,
    );
    assert.deepEqual(calls[0], [
      "adjust",
      {
        customer_id: "cus_1",
        points: 200,
        reason: "Késedelem miatti jóváírás",
        reference: "os:r1",
      },
    ]);
    assert.equal(result.created, true);
    assert.equal(result.balance, 500);
    assert.equal(result.loyalty.available, true);
  });

  it("writes one audit row naming the balance before the movement", async () => {
    const { service, audited } = setup({ balanceAfter: 500 });
    await service.adjust("order_1", input({ points: 200 }), USER);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_1",
        action: "loyalty-adjusted",
        before: {
          customerId: "cus_1",
          balance: 300,
          points: 200,
          reason: "Késedelem miatti jóváírás",
          entryId: "loyent_2",
        },
      },
    ]);
  });

  it("a retry the shop answers as already stored writes no second audit row", async () => {
    const { service, audited } = setup({ created: false });
    const result = await service.adjust("order_1", input(), USER);
    assert.equal(result.created, false);
    assert.deepEqual(audited, []);
  });

  it("refuses what the shop would refuse, before the shop is asked", async () => {
    for (const bad of [
      input({ points: 0 }),
      input({ points: 1.5 }),
      input({ points: 10_000_001 }),
      input({ points: -10_000_001 }),
      input({ points: Number.NaN }),
      input({ reason: "   " }),
      input({ reason: "x".repeat(501) }),
    ]) {
      const { service, calls } = setup();
      await assert.rejects(
        () => service.adjust("order_1", bad, USER),
        HttpException,
        JSON.stringify(bad),
      );
      assert.deepEqual(calls, []);
    }
  });

  it("a guest order takes no points", async () => {
    const { service, calls, audited } = setup({ customerId: null });
    await assert.rejects(
      () => service.adjust("order_1", input(), USER),
      /Vendég rendeléshez nincs hűségpont-főkönyv/,
    );
    assert.deepEqual(calls, []);
    assert.deepEqual(audited, []);
  });

  it("passes the shop's own sentence for an overdraw and an unknown customer, and writes nothing", async () => {
    const overdraw = new MedusaAdminHttpError(
      409,
      JSON.stringify({
        code: "overdraw",
        message: "A levonás a vevő egyenlege alá menne.",
        balance: 3,
      }),
    );
    const one = setup({ fail: overdraw });
    await assert.rejects(
      () => one.service.adjust("order_1", input({ points: -10 }), USER),
      /egyenlege alá menne/,
    );
    assert.deepEqual(one.audited, []);
    const unknown = new MedusaAdminHttpError(
      404,
      JSON.stringify({ message: "Nincs ilyen vevő." }),
    );
    const two = setup({ fail: unknown });
    await assert.rejects(
      () => two.service.adjust("order_1", input(), USER),
      /Nincs ilyen vevő/,
    );
    assert.deepEqual(two.audited, []);
  });
});

describe("taking back what an order earned", () => {
  const earned: MedusaLoyalty = {
    customer_id: "cus_1",
    balance: 500,
    entries: [
      {
        ...ledger(0).entries[0]!,
        id: "loyent_a",
        kind: "accrual",
        points: 100,
        order_id: "order_1",
        reference: "accrue:order_1",
        created_at: "2026-12-10T12:00:00.000Z",
      },
    ],
  };
  function refunded(
    withdrawal = false,
    refundedAmount = 2500,
    bounced?: { how?: string },
  ) {
    const sent: { points: number; reference: string }[] = [];
    const later = refundedAmount
      ? [
          {
            id: "ref_1",
            amount: refundedAmount,
            created_at: "2026-12-11T12:00:00.000Z",
          },
        ]
      : [];
    // refunded again in the shop: the same money in a second row, which the shop counts too
    const rows =
      bounced?.how === "in_shop"
        ? [...later, { ...later[0]!, id: "ref_2" }]
        : later;
    const ledgerNow = () => ({
      ...earned,
      entries: [
        ...sent.map((row, index) => ({
          ...earned.entries[0]!,
          id: `loyent_${index}`,
          kind: "adjustment",
          points: row.points,
          reference: row.reference,
        })),
        ...earned.entries,
      ],
    });
    const audited: unknown[] = [];
    const orders = {
      source: async () => ({
        order: {
          customer_id: "cus_1",
          status: "completed",
          total: 10000 - refundedAmount,
          items: [],
          metadata: bounced && {
            card_refunds_sent_back: [
              {
                refund_id: "ref_1",
                stripe_id: "re_1",
                amount: refundedAmount,
                ...(bounced.how && {
                  settled: { how: bounced.how, at: "2026-12-12T12:00:00.000Z" },
                }),
              },
            ],
          },
          payment_collections: [
            {
              captured_amount: 10000,
              refunded_amount: (rows.length || 0) * refundedAmount,
              payments: [{ refunds: rows }],
            },
          ],
        },
        status: null,
      }),
      adminClient: async () => ({
        customerLoyalty: async () => ledgerNow(),
        orderChanges: async () =>
          later.map((row) => ({
            status: "confirmed",
            confirmed_at: row.created_at,
            actions: [{ action: "CREDIT_LINE_ADD", amount: row.amount }],
          })),
        adjustCustomerLoyalty: async (input: {
          points: number;
          reference: string;
        }) => {
          sent.push(input);
          return {
            created: true,
            adjustment: { balance: 475, entry: { id: "loyent_b" } },
          };
        },
      }),
    } as unknown as WebshopOrdersService;
    const repository = {
      hasWithdrawalDeclaration: async () => withdrawal,
      recordOrderEdit: async (input: unknown) => {
        audited.push(input);
      },
    } as unknown as WebshopOrdersRepository;
    return {
      service: new WebshopOrderLoyaltyService(orders, repository),
      sent,
      audited,
    };
  }

  it("the page gets the signal, and one click takes the computed share under a repeatable key", async () => {
    const { service, sent, audited } = refunded();
    const view = await service.read("order_1");
    assert.equal(view.available && view.takeBack?.due, 25);
    await service.takeBack("order_1", 25, 0, USER);
    assert.deepEqual(sent, [
      {
        customer_id: "cus_1",
        points: -25,
        reason:
          "A rendelés (order_1) visszatérítése vagy lemondása miatt levont gyűjtött pont",
        reference: "os:accrual-back:order_1:0",
      },
    ]);
    assert.deepEqual(audited, [
      {
        userId: "user_1",
        orderId: "order_1",
        action: "loyalty-taken-back",
        before: {
          customerId: "cus_1",
          balance: 500,
          points: -25,
          earned: 100,
          entryId: "loyent_b",
        },
      },
    ]);
  });

  it("a refund the bank sent back is said as such, and one repeated in the shop is counted once", async () => {
    const takeBack = async (how?: string) => {
      const view = await refunded(false, 2500, { how }).service.read("order_1");
      return view.available ? view.takeBack : undefined;
    };
    assert.equal((await takeBack())?.sentBack, 2500);
    const transferred = await takeBack("transferred");
    assert.equal(transferred?.sentBack, undefined);
    assert.equal(transferred?.refunded, 2500);
    const again = await takeBack("in_shop");
    assert.equal(again?.refunded, 2500);
    assert.equal(again?.due, 25);
    assert.equal(again?.sentBack, undefined);
  });

  it("a figure the server does not compute itself is refused, and so is a take without a cause", async () => {
    const stale = refunded();
    await assert.rejects(
      stale.service.takeBack("order_1", 100, 0, USER),
      (error: HttpException) => error.getStatus() === 409,
    );
    const none = refunded(false, 0);
    const view = await none.service.read("order_1");
    assert.equal(view.available && view.takeBack, undefined);
    await assert.rejects(
      none.service.takeBack("order_1", 100, 0, USER),
      (error: HttpException) => error.getStatus() === 409,
    );
    assert.deepEqual([...stale.sent, ...none.sent], []);
  });

  it("a withdrawal without a refund signals the whole amount, and fewer may be taken", async () => {
    const { service, sent } = refunded(true, 0);
    const view = await service.read("order_1");
    assert.equal(view.available && view.takeBack?.due, 100);
    await assert.rejects(
      service.takeBack("order_1", 101, 0, USER),
      (error: HttpException) => error.getStatus() === 409,
    );
    await service.takeBack("order_1", 30, 0, USER);
    assert.deepEqual(
      sent.map((row) => row.points),
      [-30],
    );
  });

  it("the same request sent again takes nothing more", async () => {
    const { service, sent } = refunded(true, 0);
    await service.takeBack("order_1", 30, 0, USER);
    await assert.rejects(
      service.takeBack("order_1", 30, 0, USER),
      (error: HttpException) => error.getStatus() === 409,
    );
    assert.deepEqual(
      sent.map((row) => row.points),
      [-30],
    );
  });
});
