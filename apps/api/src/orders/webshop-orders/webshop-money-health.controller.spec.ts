import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import {
  HttpMedusaAdminClient,
  MedusaAdminHttpError,
  type MedusaUnmatchedPayments,
} from "../../integrations/medusa/medusa-admin.client.js";
import {
  ORDER_IDS_MAX,
  WebshopMoneyHealthController,
} from "./webshop-money-health.controller.js";

/*
  WHAT THE CHECKS AFTER THE OPENING ASK FROM THE SHOP. WHAT TURNS RED: the asked window or grace not passed on (a payment opened two
  days ago would be lost without a word); a refusal, a silent or a half answer read as "nothing is wrong"; a field beyond the shop's
  six reaching the caller; a cut order list; another permission.
*/
const payment = {
  payment_intent: "pi_1",
  status: "requires_capture",
  session_created_at: "2026-12-30T10:00:00.000Z",
  currency: "huf",
  amount_minor: 449000,
  amount: 4490,
};
const answer = (
  over: Partial<MedusaUnmatchedPayments> = {},
): MedusaUnmatchedPayments => ({
  hours: 168,
  grace_minutes: 30,
  intents: 3,
  without_order: 1,
  unmatched: [payment],
  unread: 0,
  truncated: false,
  ...over,
});

const over = (client: Record<string, unknown>) =>
  new WebshopMoneyHealthController({
    adminClient: async () => client,
  } as never);

/** The real client over a stand-in for the network: the path it asks is the shop's. */
const overHttp = (reply: (url: URL) => Response) => {
  const asked: string[] = [];
  const client = new HttpMedusaAdminClient(
    { baseUrl: "https://bolt.test", apiKey: "sk_test" },
    (async (input: string | URL) => {
      const url = new URL(String(input));
      asked.push(url.pathname + url.search);
      return reply(url);
    }) as typeof fetch,
  );
  return { asked, controller: over(client as never) };
};

describe("GET /health/webshop-unmatched-payments", () => {
  it("passes the window and the grace on, and gives the shop's answer back", async () => {
    const { asked, controller } = overHttp(() => Response.json(answer()));
    assert.deepEqual(await controller.unmatchedPayments("168", "30"), answer());
    assert.deepEqual(asked, [
      "/admin/stripe-settlement/unmatched-payments?hours=168&grace_minutes=30",
    ]);
  });

  it("what the shop could not read comes through as it is", async () => {
    const got = await over({
      unmatchedPayments: async () =>
        answer({ unmatched: [], unread: 2, truncated: true }),
    }).unmatchedPayments("168", "30");
    assert.equal(got.unread, 2);
    assert.equal(got.truncated, true);
  });

  it("nothing beyond the known fields leaves the OS", async () => {
    const got = await over({
      unmatchedPayments: async () => ({
        ...answer(),
        email: "vevo@example.com",
        unmatched: [{ ...payment, customer: "Vevő" }],
      }),
    }).unmatchedPayments("168", "30");
    assert.deepEqual(got, answer());
  });

  for (const [name, half] of [
    ["no list", { ...answer(), unmatched: undefined }],
    ["no unread", { ...answer(), unread: undefined }],
    ["a negative unread", answer({ unread: -1 })],
    ["no truncated", { ...answer(), truncated: undefined }],
    ["another window", answer({ hours: 24 })],
    ["another grace", answer({ grace_minutes: 0 })],
    ["nothing at all", undefined],
  ] as const)
    it(`${name} is a 503, not a zero`, () =>
      assert.rejects(
        over({ unmatchedPayments: async () => half }).unmatchedPayments(
          "168",
          "30",
        ),
        ServiceUnavailableException,
      ));

  it("a shop that refuses or does not answer is a 503, without its own text", async () => {
    for (const failure of [
      new MedusaAdminHttpError(404, "belső szöveg"),
      new Error("belső szöveg"),
    ])
      await assert.rejects(
        over({
          unmatchedPayments: async () => {
            throw failure;
          },
        }).unmatchedPayments("168", "30"),
        (error: unknown) =>
          error instanceof ServiceUnavailableException &&
          !error.message.includes("belső szöveg"),
      );
  });

  for (const [hours, grace] of [
    ["169", "30"],
    ["0", "30"],
    ["24h", "30"],
    ["", "30"],
    ["24", "241"],
    ["24", "-1"],
  ])
    it(`hours "${hours}", grace "${grace}" is refused before the shop is asked`, async () => {
      let calls = 0;
      await assert.rejects(
        over({
          unmatchedPayments: async () => {
            calls += 1;
            return answer();
          },
        }).unmatchedPayments(hours, grace),
        BadRequestException,
      );
      assert.equal(calls, 0);
    });
});

describe("GET /health/webshop-order-ids", () => {
  const since = "2026-12-30T10:00:00+01:00";

  it("reads the shop's list to its end, from the moment asked", async () => {
    const all = Array.from({ length: 230 }, (_, i) => `order_${i}`);
    const { asked, controller } = overHttp((url) => {
      const offset = Number(url.searchParams.get("offset"));
      return Response.json({
        orders: all.slice(offset, offset + 100).map((id) => ({ id })),
        count: all.length,
      });
    });
    const got = await controller.orderIds(since);
    assert.deepEqual(got, { since: "2026-12-30T09:00:00.000Z", ids: all });
    assert.equal(asked.length, 3);
    const first = new URL(asked[0]!, "https://bolt.test");
    assert.equal(first.pathname, "/admin/orders");
    assert.equal(
      first.searchParams.get("created_at[$gte]"),
      "2026-12-30T09:00:00.000Z",
    );
    assert.equal(first.searchParams.get("fields"), "id");
  });

  it("no order is an empty list", async () => {
    const { controller } = overHttp(() =>
      Response.json({ orders: [], count: 0 }),
    );
    assert.deepEqual((await controller.orderIds(since)).ids, []);
  });

  it("a list that ends before its own count is a 503", () =>
    assert.rejects(
      over({
        orderIdsSince: async (_: Date, page: { offset: number }) =>
          page.offset
            ? { ids: [], count: 150 }
            : {
                ids: Array.from({ length: 100 }, (_, i) => `o${i}`),
                count: 150,
              },
      }).orderIds(since),
      ServiceUnavailableException,
    ));

  it("more orders than it reads is a 503, not a cut list", async () => {
    let calls = 0;
    await assert.rejects(
      over({
        orderIdsSince: async (
          _: Date,
          page: { limit: number; offset: number },
        ) => {
          calls += 1;
          return {
            ids: Array.from(
              { length: page.limit },
              (_, i) => `o${page.offset + i}`,
            ),
            count: 1_000_000,
          };
        },
      }).orderIds(since),
      ServiceUnavailableException,
    );
    assert.equal(calls, ORDER_IDS_MAX / 100);
  });

  for (const [name, body] of [
    ["no count", { orders: [] }],
    ["no list", { count: 0 }],
  ] as const)
    it(`${name} is a 503, not an empty list`, () =>
      assert.rejects(
        overHttp(() => Response.json(body)).controller.orderIds(since),
        ServiceUnavailableException,
      ));

  for (const bad of [
    undefined,
    "",
    "2026-12-30",
    "2026-12-30T10:00:00",
    "2026-13-40T10:00:00Z",
  ])
    it(`since "${bad}" is refused`, () =>
      assert.rejects(over({}).orderIds(bad), BadRequestException));
});

it("both ask for the order list's permission", () => {
  for (const handler of [
    WebshopMoneyHealthController.prototype.unmatchedPayments,
    WebshopMoneyHealthController.prototype.orderIds,
  ])
    assert.deepEqual(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler), [
      PERMISSIONS.ORDERS_VIEW,
    ]);
});
