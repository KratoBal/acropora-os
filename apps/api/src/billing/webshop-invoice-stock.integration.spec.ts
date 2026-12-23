import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { WebshopOrdersRepository } from "../orders/webshop-orders/webshop-orders.repository.js";
import {
  pendingWebshopStock,
  unplacedWebshopStock,
  WEBSHOP_STOCK_AUDIT,
  WebshopInvoiceStockRepository,
} from "./webshop-invoice-stock.repository.js";

/*
  THE WEBSHOP INVOICE'S STOCK QUERIES ON A REAL DATABASE (card 24a40d20). What turns this red: a done settlement or restore
  still listed; an invoice issued on the start day but before its UTC midnight left out; the limit cutting the newest; a
  storno'd (or site-cancelled) invoice still counting as the order's; the next invoice's id colliding with the cancelled one.
*/
const gate = integrationDatabaseGate(process.env);
if (gate.mode === "refuse") throw new Error(gate.reason);
const PREFIX = "WSTOCKQ";
const order = (name: string) => `${PREFIX}-${name}`;
const ORDERS = [
  "open",
  "settled",
  "stornoed",
  "restored",
  "midnight",
  "early",
  "unplaced",
  "site",
].map(order);
// 00:30 in Budapest on 2027-01-06 is 23:30 UTC on the 5th
const SINCE = new Date("2027-01-05T23:30:00.000Z");

async function removeLeftovers() {
  const invoices = await prisma.invoice.findMany({
    where: { partnerName: PREFIX },
    select: { id: true },
  });
  const ids = invoices.map((row) => row.id);
  await prisma.auditLog.deleteMany({
    where: { entityType: "Invoice", entityId: { in: ids } },
  });
  // the storno rows first: they point at the invoices
  await prisma.invoice.deleteMany({
    where: { id: { in: ids }, documentType: "STORNO" },
  });
  await prisma.invoice.deleteMany({ where: { id: { in: ids } } });
  await prisma.externalBillingDocument.deleteMany({
    where: { externalId: { startsWith: PREFIX } },
  });
  await prisma.product.deleteMany({ where: { name: PREFIX } });
}

describe(
  "webshop invoice stock queries",
  { skip: gate.mode === "skip" },
  () => {
    let productId = "";

    const invoice = async (
      name: string,
      issuedAt: string,
      over: { id?: string } = {},
    ) =>
      (
        await prisma.invoice.create({
          data: {
            id: over.id ?? `webshop-${order(name)}`,
            direction: "OUTBOUND",
            documentType: "INVOICE",
            source: "SZAMLAZZ",
            status: "ISSUED",
            invoiceNumber: `${PREFIX}-${name}`,
            partnerName: PREFIX,
            sourceType: "WEBSHOP_ORDER",
            sourceId: order(name),
            issueDate: new Date(issuedAt),
            lines: {
              create: [
                {
                  productId,
                  description: PREFIX,
                  quantity: 1,
                  unitNet: 100,
                  vatRatePercent: 27,
                  netAmount: 100,
                  vatAmount: 27,
                  grossAmount: 127,
                },
              ],
            },
          },
          select: { id: true },
        })
      ).id;
    const storno = (of: string) =>
      prisma.invoice.create({
        data: {
          direction: "OUTBOUND",
          documentType: "STORNO",
          source: "SZAMLAZZ",
          status: "ISSUED",
          partnerName: PREFIX,
          referencedInvoiceId: of,
          // after the start: a storno counts by its own time
          createdAt: new Date("2027-01-09T10:00:00.000Z"),
        },
      });
    const mark = (
      id: string,
      kind: keyof typeof WEBSHOP_STOCK_AUDIT,
      metadata = {},
    ) =>
      prisma.auditLog.create({
        data: {
          action: WEBSHOP_STOCK_AUDIT[kind],
          entityType: "Invoice",
          entityId: id,
          metadata,
        },
      });
    const listed = async (limit = 50) =>
      (
        await pendingWebshopStock(prisma, {
          since: SINCE,
          orderIds: ORDERS,
          limit,
        })
      ).map((row) => `${row.orderId.slice(PREFIX.length + 1)} ${row.missing}`);

    before(async () => {
      await removeLeftovers();
      productId = (
        await prisma.product.create({
          data: { name: PREFIX },
          select: { id: true },
        })
      ).id;
      // one after the other: `updatedAt` orders the list
      await invoice("early", "2027-01-05T20:00:00.000Z");
      await invoice("open", "2027-01-07T10:00:00.000Z");
      await mark(
        await invoice("settled", "2027-01-07T10:00:00.000Z"),
        "settled",
      );
      const stornoed = await invoice("stornoed", "2027-01-07T10:00:00.000Z");
      await mark(stornoed, "settled");
      const restored = await invoice("restored", "2027-01-07T10:00:00.000Z");
      await mark(restored, "restored");
      // issued on the start day in Budapest, before UTC midnight
      await invoice("midnight", "2027-01-05T23:10:00.000Z");
      const unplaced = await invoice("unplaced", "2027-01-07T10:00:00.000Z");
      await mark(unplaced, "settled");
      await mark(unplaced, "unplaced", { skus: ["renamed"] });
      // cancelled on the site before it was settled: the sweep leaves it alone
      await invoice("site", "2027-01-07T10:00:00.000Z");
      await prisma.externalBillingDocument.create({
        data: {
          externalId: `${PREFIX}-site`,
          feedMessageId: PREFIX,
          feedReceivedAt: new Date(),
          kindCode: "SZ",
          documentNumber: `${PREFIX}-site`,
          electronic: true,
          issueDate: new Date("2027-01-07"),
          currency: "HUF",
          customerName: PREFIX,
          netAmount: 100,
          vatAmount: 27,
          grossAmount: 127,
          lines: [],
          cancelled: true,
        },
      });
      await storno(stornoed);
      await storno(restored);
    });
    after(removeLeftovers);

    it("lists what is missing, newest first, and cuts after the filtering", async () => {
      // the storno is the latest event, then the invoices by their last write
      assert.deepEqual(await listed(), [
        "stornoed restore",
        "midnight settle",
        "open settle",
      ]);
      assert.deepEqual(await listed(1), ["stornoed restore"]);
      assert.deepEqual(
        await pendingWebshopStock(prisma, {
          since: SINCE,
          orderIds: [],
          limit: 5,
        }),
        [],
      );
    });

    it("reads each SKU's OS unit for the invoice line", async () => {
      await prisma.productVariant.create({
        data: { productId, sku: `${PREFIX}-ml`, unit: "10 ml" },
      });
      const repository = new WebshopOrdersRepository();
      assert.deepEqual(
        [...(await repository.unitsBySku([`${PREFIX}-ml`, "no-such-sku"]))],
        [[`${PREFIX}-ml`, "10 ml"]],
      );
      assert.deepEqual([...(await repository.unitsBySku([]))], []);
    });

    it("names the goods a settlement could not place", async () => {
      const rows = await unplacedWebshopStock(prisma, {
        since: new Date("2020-01-01T00:00:00Z"),
        orderIds: ORDERS,
      });
      assert.deepEqual(
        rows.map((row) => [row.orderId, row.skus]),
        [[order("unplaced"), ["renamed"]]],
      );
    });

    it("leaves a cancelled invoice out of the order's, and gives the next id after it", async () => {
      const repository = new WebshopOrdersRepository();
      const ids = [order("open"), order("stornoed"), order("site")];
      assert.deepEqual(
        [...(await repository.settlingInvoices(ids)).keys()],
        [order("open")],
      );
      assert.deepEqual(
        [...(await repository.cancelledInvoices(ids)).entries()]
          .map(([id, row]) => [id, row.feedOnly])
          .sort(),
        [
          [order("site"), true],
          [order("stornoed"), false],
        ],
      );
      const next = await repository.nextInvoiceDraftId(order("stornoed"));
      assert.equal(next, `webshop-${order("stornoed")}-2`);
      await prisma.invoice.create({
        data: {
          id: next,
          direction: "OUTBOUND",
          documentType: "INVOICE",
          source: "SZAMLAZZ",
          status: "DRAFT",
          partnerName: PREFIX,
          sourceType: "WEBSHOP_ORDER",
          sourceId: order("stornoed"),
        },
      });
      assert.equal(
        (await repository.settlingInvoices(ids)).get(order("stornoed"))?.id,
        next,
      );
      assert.equal(
        await repository.nextInvoiceDraftId(order("stornoed")),
        `webshop-${order("stornoed")}-3`,
      );
    });
  },
);

/*
  A PACKAGE WITH NOTHING TO MOVE (card 21da24af): its line is booked as `NOT_STOCKED`, and the shop still holds its
  reservation. What turns this red: the facts not naming the line; the goods not marking it for the settlement; a plain
  untracked product's line marked too.
*/
describe(
  "a webshop invoice's package whose parts are all without stock",
  { skip: gate.mode === "skip" },
  () => {
    const prefix = "WSTOCKEMPTY";
    const INVOICE = "webshop-empty-package";
    const cleanup = async () => {
      await prisma.invoice.deleteMany({ where: { id: INVOICE } });
      await prisma.productPackageComponent.deleteMany({
        where: { packageProduct: { name: prefix } },
      });
      await prisma.product.deleteMany({ where: { name: prefix } });
    };
    let packageLine = "";

    before(async () => {
      await cleanup();
      const product = (sku: string, stockTracked: boolean) =>
        prisma.product.create({
          data: {
            name: prefix,
            stockTracked,
            variants: { create: { sku: `${prefix}-${sku}` } },
          },
          select: { id: true, variants: { select: { id: true } } },
        });
      const part = await product("PART", false);
      const bundle = await product("BUNDLE", true);
      const plain = await product("PLAIN", false);
      await prisma.product.update({
        where: { id: bundle.id },
        data: {
          isPackage: true,
          packageComponents: {
            create: {
              componentVariantId: part.variants[0]!.id,
              quantity: 1,
              position: 0,
            },
          },
        },
      });
      const line = (row: typeof bundle) => ({
        productId: row.id,
        variantId: row.variants[0]!.id,
        description: prefix,
        quantity: 1,
        unitNet: 100,
        vatRatePercent: 27,
        netAmount: 100,
        vatAmount: 27,
        grossAmount: 127,
        stockOutcome: "NOT_STOCKED" as const,
      });
      const created = await prisma.invoice.create({
        data: {
          id: INVOICE,
          direction: "OUTBOUND",
          documentType: "INVOICE",
          source: "SZAMLAZZ",
          status: "ISSUED",
          partnerName: prefix,
          sourceType: "WEBSHOP_ORDER",
          sourceId: prefix,
          issueDate: new Date("2027-01-07T10:00:00.000Z"),
          lines: { create: [line(bundle), line(plain)] },
        },
        select: { lines: { select: { id: true, productId: true } } },
      });
      packageLine = created.lines.find(
        (row) => row.productId === bundle.id,
      )!.id;
    });
    after(cleanup);

    it("is settled in the shop like a moved line, a plain untracked product is not", async () => {
      const repository = new WebshopInvoiceStockRepository();

      const facts = (await repository.facts(INVOICE))!;
      assert.deepEqual(facts.nothingToMoveLineIds, [packageLine]);

      const goods = await repository.goods(INVOICE, facts.nothingToMoveLineIds);
      assert.deepEqual(goods.map((row) => [row.sku, row.moved]).sort(), [
        [`${prefix}-BUNDLE`, true],
        [`${prefix}-PLAIN`, false],
      ]);
    });
  },
);
