import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma, type prisma } from "@acropora/database";

import {
  webshopStockSettleEnabled,
  webshopStockWarnings,
} from "./webshop-stock-settle.js";

/** Three products: a plain one, a package with a part the OS does not know, and one without stock tracking. */
const database = {
  productVariant: {
    findMany: async ({ where }: { where: { sku: { in: string[] } } }) =>
      [
        { id: "v1", sku: "PLAIN", productId: "p1", unit: "db" },
        { id: "v2", sku: "PACK", productId: "p2", unit: "db" },
        {
          id: "v3",
          sku: "TEST",
          productId: "p3",
          unit: "db",
        },
        { id: "v4", sku: "SERVICES", productId: "p4", unit: "db" },
      ].filter((variant) => where.sku.in.includes(variant.sku)),
  },
  product: {
    findMany: async () => [
      {
        id: "p1",
        type: "PHYSICAL",
        stockTracked: true,
        catalogAuthority: "ACROPORA",
        variants: [{ id: "v1", sku: "PLAIN", unit: "db" }],
        isPackage: false,
        packageComponents: [],
      },
      {
        id: "p2",
        type: "PHYSICAL",
        stockTracked: true,
        catalogAuthority: "ACROPORA",
        variants: [{ id: "v2", sku: "PACK", unit: "db" }],
        isPackage: true,
        packageComponents: [],
      },
      {
        id: "p3",
        type: "PHYSICAL",
        stockTracked: false,
        catalogAuthority: "ACROPORA",
        variants: [{ id: "v3", sku: "TEST", unit: "db" }],
        isPackage: false,
        packageComponents: [],
      },
      {
        id: "p4",
        type: "PHYSICAL",
        stockTracked: true,
        catalogAuthority: "ACROPORA",
        variants: [{ id: "v4", sku: "SERVICES", unit: "db" }],
        isPackage: true,
        packageComponents: [
          {
            quantity: new Prisma.Decimal(1),
            componentVariant: {
              id: "v3",
              sku: "TEST",
              unit: "db",
              isActive: true,
              product: {
                catalogAuthority: "ACROPORA",
                stockTracked: false,
                type: "PHYSICAL",
                isPackage: false,
              },
            },
          },
        ],
      },
    ],
  },
} as unknown as typeof prisma;

describe("webshopStockWarnings", () => {
  it("names the goods the invoice will not take, with why; the plain and the untracked one say nothing", async () => {
    const warnings = await webshopStockWarnings(database, [
      { title: "Sima", sku: "PLAIN", quantity: 2 },
      { title: "Csomag", sku: "PACK", quantity: 1 },
      { title: "Vízmérés", sku: "TEST", quantity: 1 },
      { title: "Ismeretlen", sku: "NOPE", quantity: 1 },
      { title: "Cikkszám nélkül", sku: null, quantity: 1 },
    ]);
    assert.deepEqual(warnings, [
      "„Csomag”: ezt a tételt az OS készletéből nem vonjuk le, a csomag összetevői nem oldhatók fel.",
      "„Ismeretlen”: ezt a tételt az OS készletéből nem vonjuk le, nincs ilyen cikkszámú aktív termék az OS-ben.",
      "„Cikkszám nélkül”: ezt a tételt az OS készletéből nem vonjuk le, nincs ilyen cikkszámú aktív termék az OS-ben.",
    ]);
  });

  it("says nothing about a package whose parts are all without stock", async () => {
    assert.deepEqual(
      await webshopStockWarnings(database, [
        { title: "Szolgáltatás-csomag", sku: "SERVICES", quantity: 1 },
      ]),
      [],
    );
  });

  it("is off unless the switch says on", () => {
    assert.equal(webshopStockSettleEnabled({}), false);
    assert.equal(
      webshopStockSettleEnabled({ WEBSHOP_STOCK_SETTLE: "true" }),
      false,
    );
    assert.equal(
      webshopStockSettleEnabled({ WEBSHOP_STOCK_SETTLE: "on" }),
      true,
    );
  });
});
