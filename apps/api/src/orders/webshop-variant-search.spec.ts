import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { Logger } from "@nestjs/common";

import { HttpMedusaAdminClient } from "../integrations/medusa/medusa-admin.client.js";
import { HttpMedusaPhoneCartClient } from "./webshop-phone-carts/webshop-phone-carts.client.js";
import {
  findShopVariants,
  SHOP_VARIANT_LIMIT,
} from "./webshop-variant-search.js";

/*
  WHAT TURNS IT RED: a product named as typed is shown after one that only mentions the word; something not offered in the shop is shown, or
  hides the shop's own hits; the catalog's trouble leaves the colleague without a list; a long list of SKUs goes out in one question.
*/
type Row = { sku: string | null; offered?: boolean };
const fish: Row[] = [{ sku: "FISH-1" }, { sku: "FISH-2", offered: false }];

function ask(catalog: string[] | Error, shop: Row[], query = "krill") {
  const calls: string[] = [];
  const found = findShopVariants<Row>(query, {
    catalog: async () => {
      if (catalog instanceof Error) throw catalog;
      return catalog;
    },
    bySku: async (skus) => {
      calls.push(`sku ${skus.length}`);
      return shop.filter((row) => skus.includes(row.sku ?? ""));
    },
    byText: async (query) => {
      calls.push(`text ${query}`);
      return fish;
    },
    offered: (row) => row.offered !== false,
  });
  return found.then((rows) => ({ skus: rows.map((row) => row.sku), calls }));
}

describe("findShopVariants: the products a colleague means", () => {
  it("the catalog names them, in its order; what only mentions the word is not asked for", async () => {
    assert.deepEqual(
      await ask(
        ["KRILL-A", "NOT-IN-SHOP", "KRILL-B"],
        [{ sku: "KRILL-B" }, { sku: "KRILL-A" }],
      ),
      { skus: ["KRILL-A", "KRILL-B"], calls: ["sku 3"] },
    );
  });

  it("none of them is offered in the shop: the shop's own text search, without what it does not offer", async () => {
    const byText = { skus: ["FISH-1"] };
    assert.deepEqual(await ask([], []), { ...byText, calls: ["text krill"] });
    assert.deepEqual(
      await ask(["KRILL-A"], [{ sku: "KRILL-A", offered: false }]),
      { ...byText, calls: ["sku 1", "text krill"] },
    );
  });

  it("signs only: nobody is asked, nothing is shown", async () => {
    for (const query of ["%%", " _ ", "-"])
      assert.deepEqual(await ask([], [], query), { skus: [], calls: [] });
    assert.deepEqual(await ask([], [], "ő"), {
      skus: ["FISH-1"],
      calls: ["text ő"],
    });
  });

  it("the catalog cannot be read: the same, and a line in the log without the error's own text", async () => {
    const warn = mock.method(Logger.prototype, "warn", () => undefined);
    try {
      assert.deepEqual(await ask(new TypeError("secret at host"), []), {
        skus: ["FISH-1"],
        calls: ["text krill"],
      });
      assert.deepEqual(
        warn.mock.calls.map((call) => call.arguments),
        [["the catalog could not be searched: TypeError"]],
      );
    } finally {
      warn.mock.restore();
    }
  });

  it("a long list: twenty SKUs in a question, twenty products shown", async () => {
    const skus = Array.from({ length: 45 }, (_, index) => `K-${index}`);
    const { skus: shown, calls } = await ask(
      skus,
      skus.map((sku) => ({ sku })).reverse(),
    );
    assert.deepEqual(calls, ["sku 20", "sku 20", "sku 5"]);
    assert.deepEqual(shown, skus.slice(0, SHOP_VARIANT_LIMIT));
  });
});

describe("the question by SKU, as it leaves", () => {
  const sent: URL[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    sent.push(new URL(String(url)));
    return new Response(JSON.stringify({ variants: [{ id: "v1" }] }), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const config = { baseUrl: "https://shop.invalid", apiKey: "key" };

  for (const [name, client] of [
    ["order page", new HttpMedusaAdminClient(config, fetchImpl)],
    ["telephone order", new HttpMedusaPhoneCartClient(config, fetchImpl)],
  ] as const)
    it(`${name}: every SKU and no fewer rows than SKUs`, async () => {
      sent.length = 0;
      const rows: { id: string }[] = await client.searchVariantsBySku([
        "A 1",
        "B&2",
      ]);
      assert.deepEqual(rows, [{ id: "v1" }]);
      const url = sent[0]!;
      assert.equal(url.pathname, "/admin/product-variants");
      assert.deepEqual(url.searchParams.getAll("sku[]"), ["A 1", "B&2"]);
      assert.equal(url.searchParams.get("limit"), "2");
      assert.equal(url.searchParams.has("q"), false);
      assert.match(url.searchParams.get("fields")!, /product\.title/);
    });
});
