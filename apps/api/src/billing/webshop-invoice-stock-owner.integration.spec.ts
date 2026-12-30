import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import type { MedusaAdminClient } from "../integrations/medusa/medusa-admin.client.js";
import { BillingDocumentStockRepository } from "./billing-document-stock.repository.js";
import { WebshopInvoiceStockRepository } from "./webshop-invoice-stock.repository.js";
import { WebshopInvoiceStockService } from "./webshop-invoice-stock.service.js";

/*
  THE OPENING DAY'S INVOICE, ON A REAL DATABASE (card 24a40d20). On that day most goods still come from the old shop
  (`catalogAuthority` UNAS), the takeover is weeks later, and the test shop has no such product. What turns this red: an
  old-shop product's stock not taken or its reservation not settled when the switch is on; its cancelled invoice not giving
  the piece back; one of the two owners treated in another way; an own product queued for the old shop.
*/
const gate = integrationDatabaseGate(process.env);
if (gate.mode === "refuse") throw new Error(gate.reason);
const PREFIX = "WSTOCKOWN";
const INVOICE = "webshop-stock-owner";
const STORNO = `${INVOICE}-storno`;
const ORDER = `${PREFIX}-order`;
const OLD = `${PREFIX}-OLD`;
const OWN = `${PREFIX}-OWN`;

async function removeLeftovers() {
  const variantId = {
    in: (
      await prisma.productVariant.findMany({
        where: { sku: { startsWith: PREFIX } },
        select: { id: true },
      })
    ).map((row) => row.id),
  };
  await prisma.auditLog.deleteMany({
    where: { entityId: { in: [INVOICE, STORNO] } },
  });
  await prisma.stockMovementLine.deleteMany({ where: { variantId } });
  await prisma.stockMovement.deleteMany({
    where: { referenceId: { in: [INVOICE, STORNO] } },
  });
  await prisma.unasStockSyncOutbox.deleteMany({ where: { variantId } });
  await prisma.stockItem.deleteMany({ where: { variantId } });
  await prisma.invoice.deleteMany({ where: { id: STORNO } });
  await prisma.invoice.deleteMany({ where: { id: INVOICE } });
  await prisma.product.deleteMany({ where: { name: PREFIX } });
  await prisma.user.deleteMany({
    where: { email: `${PREFIX.toLowerCase()}@example.invalid` },
  });
}

describe(
  "a webshop invoice with the stock switch on: the old shop's product and our own",
  { skip: gate.mode === "skip" },
  () => {
    const asked: string[] = [];
    const service = new WebshopInvoiceStockService(
      new BillingDocumentStockRepository(),
      new WebshopInvoiceStockRepository(),
      { resolve: async () => ({ apiKey: "k" }) } as never,
      () =>
        ({
          order: async () => ({
            items: [
              { id: "item_old", variant_sku: OLD, quantity: 2 },
              { id: "item_own", variant_sku: OWN, quantity: 3 },
            ],
          }),
          orderStockSettlement: async (
            orderId: string,
            action: string,
            body: { lines: { item_id: string; quantity: number }[] },
          ) => {
            asked.push(
              `${action} ${orderId} ${body.lines
                .map((line) => `${line.item_id}:${line.quantity}`)
                .sort()
                .join(" ")}`,
            );
            return { status: action === "settle" ? "settled" : "closed" };
          },
        }) as unknown as MedusaAdminClient,
      { WEBSHOP_STOCK_SETTLE: "on" },
    );
    let warehousesBefore: string[] = [];
    let userId = "";

    const onHand = async () =>
      Object.fromEntries(
        (
          await prisma.stockItem.findMany({
            where: { variant: { sku: { startsWith: PREFIX } } },
            select: { onHand: true, variant: { select: { sku: true } } },
          })
        ).map((row) => [row.variant.sku, row.onHand.toString()]),
      );
    const queuedForOldShop = async () =>
      (
        await prisma.unasStockSyncOutbox.findMany({
          where: { variant: { sku: { startsWith: PREFIX } } },
          select: { variant: { select: { sku: true } } },
        })
      ).map((row) => row.variant.sku);

    before(async () => {
      await removeLeftovers();
      warehousesBefore = (
        await prisma.warehouse.findMany({ select: { id: true } })
      ).map((row) => row.id);
      userId = (
        await prisma.user.create({
          data: {
            email: `${PREFIX.toLowerCase()}@example.invalid`,
            displayName: PREFIX,
            role: "OWNER",
          },
          select: { id: true },
        })
      ).id;
      const line = async (
        sku: string,
        catalogAuthority: "UNAS" | "ACROPORA",
        quantity: number,
      ) => {
        const product = await prisma.product.create({
          data: {
            name: PREFIX,
            catalogAuthority,
            variants: { create: { sku } },
          },
          select: { id: true, variants: { select: { id: true } } },
        });
        return {
          productId: product.id,
          variantId: product.variants[0]!.id,
          description: sku,
          quantity,
          unitNet: 100,
          vatRatePercent: 27,
          netAmount: 100 * quantity,
          vatAmount: 27 * quantity,
          grossAmount: 127 * quantity,
        };
      };
      const document = {
        direction: "OUTBOUND" as const,
        source: "SZAMLAZZ" as const,
        status: "ISSUED" as const,
        partnerName: PREFIX,
        issuedByUserId: userId,
        issueDate: new Date("2027-01-07T10:00:00.000Z"),
      };
      await prisma.invoice.create({
        data: {
          ...document,
          id: INVOICE,
          documentType: "INVOICE",
          sourceType: "WEBSHOP_ORDER",
          sourceId: ORDER,
          lines: {
            create: [
              await line(OLD, "UNAS", 2),
              await line(OWN, "ACROPORA", 3),
            ],
          },
        },
      });
    });
    after(async () => {
      await removeLeftovers();
      // the booking makes the main warehouse on an empty database; the later specs must not find it
      await prisma.warehouse.deleteMany({
        where: { id: { notIn: warehousesBefore } },
      });
    });

    it("takes both off the stock and settles both in the shop, once", async () => {
      await service.postIssuedInvoice(INVOICE, userId);
      assert.deepEqual(await onHand(), { [OLD]: "-2", [OWN]: "-3" });
      assert.deepEqual(asked, [`settle ${ORDER} item_old:2 item_own:3`]);
      assert.deepEqual(await queuedForOldShop(), [OLD]);

      await service.postIssuedInvoice(INVOICE, userId);
      assert.deepEqual(await onHand(), { [OLD]: "-2", [OWN]: "-3" });
    });

    it("the cancelled invoice gives both back, after the shop took its reservation back", async () => {
      asked.length = 0;
      const { sourceId, ...rest } = await prisma.invoice.findUniqueOrThrow({
        where: { id: INVOICE },
        select: {
          direction: true,
          source: true,
          status: true,
          partnerName: true,
          issueDate: true,
          sourceId: true,
        },
      });
      assert.equal(sourceId, ORDER);
      await prisma.invoice.create({
        data: {
          ...rest,
          id: STORNO,
          documentType: "STORNO",
          referencedInvoiceId: INVOICE,
        },
      });
      await service.postStornoReturn(INVOICE, STORNO, "ST-1", userId);
      assert.deepEqual(await onHand(), { [OLD]: "0", [OWN]: "0" });
      assert.deepEqual(asked, [`restore ${ORDER} item_old:2 item_own:3`]);
    });
  },
);
