import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { PosSaleRepository } from "./pos-sale.repository.js";

/*
  THE STOCK-LESS LOCAL PRODUCT AT THE TILL, ON THE REAL DATABASE (card 94f8e5d0; the 4th point of #3452, acrobot 70991). MI PIROSÍT: ha
  a pénztár eladás-előkészítése (`currentStock`) betölt egy készlet nélküli helyi terméket, amelynek nincs saját bruttó ára vagy ÁFA-kulcsa
  (akkor a kliens által küldött áron eladható lenne); ha az árral és ÁFA-val bíró ilyen terméket nem tölti be; ha egy készletkezelt
  helyi terméket betölt. The lookup's condition is the search's (`SELLABLE_UNTRACKED_LOCAL_VARIANT`), so this measures both.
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

    it("only the one with its own price and VAT rate is loaded for a sale; no price, no VAT and the stock-tracked one are not", async () => {
      const { variants } = await new PosSaleRepository().currentStock(
        Object.values(ids),
      );
      assert.deepEqual([...variants.keys()], [ids.priced]);
      assert.equal(variants.get(ids.priced!)?.untracked, true);
    });
  },
);
