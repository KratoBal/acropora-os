import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { PosSaleRepository } from "./pos-sale.repository.js";

/*
  THE ACROPORA-MASTERED PRODUCT AT THE TILL, ON THE REAL DATABASE (card 94f8e5d0, then ddadadf0). MI PIROSÍT: ha a pénztár
  eladás-előkészítése (`currentStock`) nem tölt be egy Acropora-gazdájú terméket (készletkezeltet sem); ha a saját bruttó ár vagy
  ÁFA-kulcs nélkülit eladhatónak mondja (akkor a kliens által küldött áron menne); ha a saját áras-ÁFA-s terméken hiányt jelez;
  ha egy inaktív változatot betölt.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "a készlet nélküli helyi termék a pénztárban, valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const prefix = `POSAR-${Date.now()}`;
    const ids: Record<string, string> = {};

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const rows: [
        string,
        { price: string | null; vat: string | null; tracked: boolean },
      ][] = [
        ["priced", { price: "4990", vat: "27", tracked: false }],
        ["noPrice", { price: null, vat: "27", tracked: false }],
        ["noVat", { price: "4990", vat: null, tracked: false }],
        ["tracked", { price: "4990", vat: "27", tracked: true }],
        ["inactive", { price: "4990", vat: "27", tracked: true }],
      ];
      for (const [label, row] of rows) {
        const product = await prisma.product.create({
          data: {
            name: `${prefix} ${label}`,
            catalogAuthority: "ACROPORA",
            stockTracked: row.tracked,
          },
        });
        const variant = await prisma.productVariant.create({
          data: {
            productId: product.id,
            sku: `${prefix}-${label}`,
            isActive: label !== "inactive",
            // the price and its currency come as a pair (the ProductVariant_selling_price_pair check)
            sellingGrossPrice:
              row.price === null ? null : new Prisma.Decimal(row.price),
            sellingPriceCurrency: row.price === null ? null : "HUF",
            vatRate: row.vat === null ? null : new Prisma.Decimal(row.vat),
          },
        });
        ids[label] = variant.id;
      }
    });

    after(async () => {
      await prisma.productVariant.deleteMany({
        where: { sku: { startsWith: prefix } },
      });
      await prisma.product.deleteMany({
        where: { name: { startsWith: prefix } },
      });
      nincsMaradek([
        {
          nev: "a teszt-termékek bent maradtak",
          darab: await prisma.product.count({
            where: { name: { startsWith: prefix } },
          }),
        },
      ]);
    });

    it("loads every active one, and only those with their own price and VAT rate as sellable", async () => {
      const { variants } = await new PosSaleRepository().currentStock(
        Object.values(ids),
      );
      assert.deepEqual(
        Object.fromEntries(
          Object.entries(ids).map(([label, id]) => [
            label,
            variants.has(id)
              ? (variants.get(id)!.unsellableReason ?? "sellable")
              : "not loaded",
          ]),
        ),
        {
          priced: "sellable",
          noPrice: "nincs eladási ára",
          noVat: "nincs ÁFA-kulcsa",
          tracked: "sellable",
          inactive: "not loaded",
        },
      );
      assert.equal(variants.get(ids.priced!)?.untracked, true);
      assert.equal(variants.get(ids.tracked!)?.untracked, false);
      assert.equal(variants.get(ids.tracked!)?.syncToUnas, false);
    });
  },
);
