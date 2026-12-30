import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { webshopErrorMessage } from "../../orders/webshop-orders/webshop-orders.service.js";
import { HttpMedusaPromotionClient } from "../../webshop-coupons/webshop-coupons.client.js";
import {
  HttpMedusaAdminClient,
  MedusaAdminHttpError,
} from "./medusa-admin.client.js";

/**
 * A HOSSZÚ BOLTI MONDAT IS MEGÉRKEZIK (barracuda 85544): a hibaválaszt 500 karakternél vágtuk, a csonka JSON nem volt olvasható, és a
 * kezelő a bolt tanácsa helyett csak annyit látott, hogy „HTTP 400”. MI PIROSÍT: a törzs vágva kerül a hibába bármelyik úton; a
 * naplóba menő üzenet korlátlan.
 */
const SENTENCE = `A kártyás levonás hibát jelzett. ${"A szolgáltató hosszú válasza. ".repeat(30)}MIELŐTT újra pénzt kérnél, nézd meg a Stripe-ban.`;
const BODY = JSON.stringify({ type: "not_allowed", message: SENTENCE });

const failing = (async () =>
  ({
    ok: false,
    status: 400,
    text: async () => BODY,
  }) as unknown as Response) as unknown as typeof fetch;

const config = { baseUrl: "https://példa.invalid", apiKey: "sk_teszt" };

const thrownBy = async (call: () => Promise<unknown>) => {
  try {
    await call();
  } catch (error) {
    assert.ok(error instanceof MedusaAdminHttpError);
    return error;
  }
  return assert.fail("the call did not fail");
};

describe("the shop's error body", () => {
  const client = new HttpMedusaAdminClient(config, failing);
  const routes: [string, () => Promise<unknown>][] = [
    ["a plain request", () => client.findByExternalId("x")],
    [
      "a request that returns its status",
      () =>
        client.adjustCustomerLoyalty({
          customer_id: "c",
          points: 1,
          reason: "teszt",
        }),
    ],
    [
      "an upload",
      () =>
        client.uploadFile({
          filename: "a.jpg",
          content: Buffer.from("a"),
          contentType: "image/jpeg",
        }),
    ],
    [
      "the coupon client",
      () => new HttpMedusaPromotionClient(config, failing).listPromotions(),
    ],
  ];

  for (const [name, call] of routes)
    it(`${name}: the whole sentence reaches the operator, the logged message stays short`, async () => {
      assert.ok(BODY.length > 1000, "the body must be longer than the old cut");
      const error = await thrownBy(call);
      assert.equal(webshopErrorMessage(error.body), SENTENCE);
      assert.equal(
        error.message,
        `MEDUSA_ADMIN_HTTP_400: ${BODY.slice(0, 500)}`,
      );
    });
});
