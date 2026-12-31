import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { MedusaCredentialProvider } from "../../integrations/medusa/medusa-credential.provider.js";
import { HttpMedusaAdminClient } from "../../integrations/medusa/medusa-admin.client.js";
import type { WebshopParcelService } from "../../integrations/carriers/webshop-parcel.service.js";
import type { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import { WebshopOrdersService } from "./webshop-orders.service.js";

/*
  A CANCELLED PARCEL'S NUMBER OFF THE CUSTOMER'S ORDER PAGE (card 0588e52b, acrobot 85135), with the real client, on the wire. RED WHEN:
  the shop's own route is not asked (it alone writes a called-off order, card 16852913), or its refusal goes round by the order update; and with
  a shop that has no such route: one of the three keys stays; the rest of the order's metadata is sent along; another parcel's number is
  taken off; a refusal, or an order the shop does not know, is silent.
*/
const ROUTE = "/admin/order-shipping-notice/order_38/clear";
function shop(
  /** "unknown": the shop has no such order. */
  metadata: Record<string, unknown> | null | "unknown",
  status = 200,
  /** The answer of the shop's own route; 404: a shop without it. */
  route = 404,
) {
  const writes: { path: string; body: unknown }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const { pathname: path } = new URL(String(url));
      if (path === ROUTE && route === 404)
        return new Response("Cannot POST", { status: 404 });
      writes.push({ path, body: JSON.parse(String(init.body)) });
      if (path === ROUTE)
        return Response.json({ cleared: true }, { status: route });
      return new Response("{}", { status });
    }
    if (metadata === "unknown") return new Response("{}", { status: 404 });
    return Response.json({ order: { id: "order_38", metadata } });
  }) as unknown as typeof fetch;
  const service = new WebshopOrdersService(
    {
      resolve: async () => ({ apiKey: "k", source: "database", revision: "r" }),
    } as unknown as MedusaCredentialProvider,
    {} as WebshopOrdersRepository,
    {} as WebshopParcelService,
    {} as never,
    () =>
      new HttpMedusaAdminClient(
        { baseUrl: "http://medusa.teszt", apiKey: "k" },
        fetchImpl,
      ),
  );
  return { writes, service };
}

describe("WebshopOrdersService.forgetParcelNumber", () => {
  const stored = {
    acropora_tracking_carrier: "mpl",
    acropora_tracking_number: "PNRB250000148",
    acropora_tracking_url: "https://www.posta.hu/x",
    note: "a vevő megjegyzése",
  };

  it("asks the shop's own route with the number, and writes the order no other way", async () => {
    const { writes, service } = shop(stored, 200, 200);
    await service.forgetParcelNumber("order_38", "PNRB250000148");
    assert.deepEqual(writes, [
      { path: ROUTE, body: { tracking_number: "PNRB250000148" } },
    ]);
  });

  it("a refusal of the shop's own route is an error, not a second try by the order update", async () => {
    const { writes, service } = shop(stored, 200, 503);
    await assert.rejects(
      service.forgetParcelNumber("order_38", "PNRB250000148"),
    );
    assert.deepEqual(
      writes.map((w) => w.path),
      [ROUTE],
    );
  });

  it("without the route: empties the shop's three keys, and sends nothing else", async () => {
    const { writes, service } = shop(stored);
    await service.forgetParcelNumber("order_38", "PNRB250000148");
    assert.deepEqual(writes, [
      {
        path: "/admin/orders/order_38",
        body: {
          metadata: {
            acropora_tracking_carrier: "",
            acropora_tracking_number: "",
            acropora_tracking_url: "",
          },
        },
      },
    ]);
  });

  it("another parcel's number stays, and an order without one is not written", async () => {
    for (const metadata of [
      { ...stored, acropora_tracking_number: "PNRB250000151" },
      { note: "x" },
      null,
    ]) {
      const { writes, service } = shop(metadata);
      await service.forgetParcelNumber("order_38", "PNRB250000148");
      assert.deepEqual(writes, []);
    }
  });

  it("an order the shop does not know is an error, not a number taken off", async () => {
    const { writes, service } = shop("unknown");
    await assert.rejects(
      service.forgetParcelNumber("order_38", "PNRB250000148"),
    );
    assert.deepEqual(writes, []);
  });

  it("a refusal of the shop is an error", async () => {
    const { service } = shop(stored, 503);
    await assert.rejects(
      service.forgetParcelNumber("order_38", "PNRB250000148"),
    );
  });
});
