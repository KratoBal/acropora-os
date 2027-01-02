import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";

/*
  A PRICE SET BY HAND, ON A REAL DATABASE (card 551c792e). WHAT TURNS IT RED: the history loses who, when, from what or to what; an older
  line edit without a price, or another order's, turns up in it; the offered price is not what the shop charges (the running sale, the
  owner of the price), or a product without one is offered at a made-up sum.
*/
const gate = integrationDatabaseGate(process.env);
const ORDER = "order_line_price_it";
const EMAIL = "line-price-it@line-price-integration.invalid";
const SKU = "IT-LINE-PRICE-";
const NOW = new Date("2027-01-02T10:00:00.000Z");
const sale = {
  saleStartsAt: new Date("2027-01-01T00:00:00.000Z"),
  saleEndsAt: new Date("2027-01-10T00:00:00.000Z"),
};

describe(
  "the prices set by hand on a webshop order",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new WebshopOrdersRepository();
    let userId = "";

    async function removeLeftovers() {
      await prisma.auditLog.deleteMany({
        where: { entityId: { startsWith: ORDER } },
      });
      await prisma.user.deleteMany({ where: { email: EMAIL } });
      await prisma.product.deleteMany({
        where: { variants: { some: { sku: { startsWith: SKU } } } },
      });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      userId = (
        await prisma.user.create({
          data: {
            email: EMAIL,
            displayName: "Kézi ár teszt",
            role: "OWNER",
            isActive: true,
          },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "AuditLog of the test orders",
          darab: await prisma.auditLog.count({
            where: { entityId: { startsWith: ORDER } },
          }),
        },
        {
          nev: "User by test domain",
          darab: await prisma.user.count({ where: { email: EMAIL } }),
        },
        {
          nev: "ProductVariant by test sku",
          darab: await prisma.productVariant.count({
            where: { sku: { startsWith: SKU } },
          }),
        },
      ]);
    });

    it("the history tells each hand-set price and added line, and nothing else", async () => {
      const edit = { userId, orderId: ORDER, itemId: "i1", title: "Só" };
      await repository.recordLineEdit({
        ...edit,
        before: 1,
        edit: { kind: "quantity", quantity: 2 },
      });
      await repository.recordLineEdit({
        ...edit,
        before: 2,
        edit: { kind: "price" },
        price: { from: 1000, to: 900 },
      });
      await repository.recordLineEdit({
        ...edit,
        title: "Táp",
        before: 0,
        edit: { kind: "add", quantity: 3, variantId: "v1" },
        price: { from: null, to: 500 },
      });
      await repository.recordLineEdit({
        ...edit,
        orderId: `${ORDER}_other`,
        before: 1,
        edit: { kind: "price" },
        price: { from: 1, to: 2 },
      });
      const traces = await repository.linePriceTraces(ORDER);
      assert.ok(traces.every((trace) => !Number.isNaN(Date.parse(trace.at))));
      assert.deepEqual(
        traces.map(({ at: _at, ...trace }) => trace),
        [
          {
            by: "Kézi ár teszt",
            kind: "price",
            title: "Só",
            quantity: null,
            price: { from: 1000, to: 900 },
          },
          {
            by: "Kézi ár teszt",
            kind: "add",
            title: "Táp",
            quantity: 3,
            price: { from: null, to: 500 },
          },
        ],
      );
    });

    it("offers what the shop charges now: our own price, the running sale, the mirror while UNAS owns it", async () => {
      const product = (
        n: number,
        catalogAuthority: "ACROPORA" | "UNAS",
        variant: Partial<Prisma.ProductVariantUncheckedCreateWithoutProductInput>,
        mirror?: Prisma.UnasProductSnapshotUncheckedCreateWithoutProductInput,
      ) =>
        prisma.product.create({
          data: {
            name: `Kézi ár teszt ${n}`,
            catalogAuthority,
            variants: { create: { sku: `${SKU}${n}`, ...variant } },
            ...(mirror && { unasSnapshot: { create: mirror } }),
          },
        });
      const own = { sellingGrossPrice: "1500", sellingPriceCurrency: "HUF" };
      await product(1, "ACROPORA", own, {
        grossPrice: "9999",
        currency: "HUF",
        rawPayload: {},
      });
      await product(2, "ACROPORA", {
        ...own,
        sellingSaleGrossPrice: "1200",
        sellingSaleStartsAt: sale.saleStartsAt,
        sellingSaleEndsAt: sale.saleEndsAt,
      });
      await product(3, "UNAS", own, {
        grossPrice: "2000",
        currency: "HUF",
        saleGrossPrice: "1800",
        ...sale,
        rawPayload: {},
      });
      await product(4, "ACROPORA", {});
      const prices = await repository.shopPricesBySku(
        [1, 2, 3, 4, 5].map((n) => `${SKU}${n}`),
        NOW,
      );
      assert.deepEqual(Object.fromEntries(prices), {
        [`${SKU}1`]: 1500,
        [`${SKU}2`]: 1200,
        [`${SKU}3`]: 1800,
      });
      // the sale is over
      const later = await repository.shopPricesBySku(
        [`${SKU}2`, `${SKU}3`],
        new Date("2027-02-01T00:00:00.000Z"),
      );
      assert.deepEqual(
        [later.get(`${SKU}2`), later.get(`${SKU}3`)],
        [1500, 2000],
      );
    });
  },
);
