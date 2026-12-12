import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { nincsMaradek } from "../common/takaritas-leltar.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { ProductRepository } from "./product.repository.js";
import { ProductService } from "./product.service.js";

const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

/**
 * A BOLTI TERMÉKEK QR-LAPJA ÉS SZŰRŐJE, VALÓDI ADATBÁZISON (Balázs 2026-12-12 19:21 UTC). A hamis tárolós teszt azt méri, hogy a kérdés elindul; itt egy valódi sorra a jó választ kell adnia: az első AKTÍV változat
 * cikkszáma, az ár egész forintra, és a `shopOnly` szűrő csak a bolti terméket hozza (a készletkezelt helyit és a UNAS-eredetűt nem), akkor sem, ha van olyan sor, ami egyébként illene a keresésre.
 */
const PREFIX = `qrlap-${Date.now()}`;
let sequence = 0;
const created = { shop: "" };
async function newProduct(shape: {
  origin?: "LOCAL" | "UNAS";
  authority?: "ACROPORA" | "UNAS";
  stockTracked?: boolean;
  inactiveFirst?: boolean;
}) {
  sequence += 1;
  const id = `${PREFIX}-p${sequence}`;
  await prisma.product.create({
    data: {
      id,
      name: `${PREFIX} termék ${sequence}`,
      origin: shape.origin ?? "LOCAL",
      catalogAuthority: shape.authority ?? "ACROPORA",
      stockTracked: shape.stockTracked ?? false,
      variants: {
        create: [
          ...(shape.inactiveFirst
            ? [
                {
                  sku: `${PREFIX}-sku${sequence}-old`,
                  isActive: false,
                  createdAt: new Date("2020-01-01"),
                },
              ]
            : []),
          {
            sku: `${PREFIX}-sku${sequence}`,
            unit: "db",
            sellingGrossPrice: new Prisma.Decimal("2500"),
            sellingPriceCurrency: "HUF",
            createdAt: new Date("2021-01-01"),
          },
        ],
      },
    },
  });
  return id;
}

describe(
  "A bolti termékek QR-lapja és szűrője, valódi adatbázison",
  { skip: !runIntegration },
  () => {
    before(() => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
    });
    after(async () => {
      await prisma.product.deleteMany({
        where: { id: { startsWith: PREFIX } },
      });
      nincsMaradek([
        {
          nev: "a suite terméke a takarítás után",
          darab: await prisma.product.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
      ]);
      await prisma.$disconnect();
    });

    it("builds a sheet row from the first ACTIVE variant, and keeps the others out with their reason", async () => {
      const shop = (created.shop = await newProduct({ inactiveFirst: true }));
      const tracked = await newProduct({ stockTracked: true });
      const unas = await newProduct({ origin: "UNAS", authority: "UNAS" });
      const service = new ProductService(new ProductRepository());
      const sheet = await service.posQrSheet([
        shop,
        tracked,
        unas,
        `${PREFIX}-nincs`,
      ]);
      assert.deepEqual(
        sheet.items.map((item) => [item.productId, item.sku, item.grossPrice]),
        [[shop, `${PREFIX}-sku1`, "2500"]],
      );
      assert.ok(sheet.items[0]!.qrSvg.startsWith("<svg"));
      assert.deepEqual(
        sheet.skipped.map((entry) => [entry.productId, entry.reason]),
        [
          [tracked, "NOT_SHOP_ONLY"],
          [unas, "NOT_SHOP_ONLY"],
          [`${PREFIX}-nincs`, "NOT_FOUND"],
        ],
      );
    });

    it("the shopOnly filter lists only the shop-only product, while the decoys are in the shop too", async () => {
      const repository = new ProductRepository();
      const shopOnly = await repository.list({
        page: 1,
        pageSize: 100,
        search: PREFIX,
        shopOnly: true,
      } as never);
      const all = await repository.list({
        page: 1,
        pageSize: 100,
        search: PREFIX,
      } as never);
      assert.equal(
        all.items.length,
        3,
        "the shop-only product and both decoys",
      );
      assert.deepEqual(
        shopOnly.items.map((item) => item.id),
        [created.shop],
      );
    });
  },
);
