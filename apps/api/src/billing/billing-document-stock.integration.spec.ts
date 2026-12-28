import "reflect-metadata";

import { nincsMaradek } from "../common/takaritas-leltar.js";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import type { SzamlazzAgentClient } from "../integrations/szamlazz/szamlazz-agent.client.js";
import type { SzamlazzCredentialProvider } from "../integrations/szamlazz/szamlazz-credential.provider.js";
import type { DocumentStore } from "../service-assets/document-store/document-store.js";
import { BillingDocumentIssueRepository } from "./billing-document-issue.repository.js";
import { BillingDocumentIssueService } from "./billing-document-issue.service.js";
import { BillingDocumentStockRepository } from "./billing-document-stock.repository.js";
import { BillingDocumentStornoService } from "./billing-document-storno.service.js";
import type { WebshopGiftCardSaleService } from "./webshop-gift-card-sale.service.js";
import { BillingDocumentsRepository } from "./billing-documents.repository.js";
import { BillingDocumentsService } from "./billing-documents.service.js";
import type { BillingDocumentDraftDto } from "./dto/billing-document-draft.dto.js";

/**
 * A KIÁLLÍTOTT SZÁMLA KÉSZLETHATÁSA VALÓDI ADATBÁZISON (acrobot kalibrációja,
 * 25245): kétszer kiállított ugyanaz a számla EGY mozgást ad; egy helyi
 * (syncToUnas=false) termék nem kerül a UNAS-kimenőbe, a UNAS-termék igen,
 * `BILLING_INVOICE` forrással; a több változatú termék sora látható okkal
 * kimarad; a webshop-rendelésből jövő számla nem von le újra.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "SZAMLKESZL";

async function removeLeftovers() {
  const variants = await prisma.productVariant.findMany({
    where: { sku: { startsWith: PREFIX } },
    select: { id: true },
  });
  const variantIds = variants.map((variant) => variant.id);
  const invoices = await prisma.invoice.findMany({
    where: { customer: { customerNumber: { startsWith: PREFIX } } },
    select: { id: true },
  });
  await prisma.stockMovementLine.deleteMany({
    where: { variantId: { in: variantIds } },
  });
  await prisma.stockMovement.deleteMany({
    where: {
      referenceType: "Invoice",
      referenceId: { in: invoices.map((invoice) => invoice.id) },
    },
  });
  await prisma.unasStockSyncOutbox.deleteMany({
    where: { variantId: { in: variantIds } },
  });
  await prisma.stockItem.deleteMany({
    where: { variantId: { in: variantIds } },
  });
  await prisma.invoice.deleteMany({
    where: { id: { in: invoices.map((invoice) => invoice.id) } },
  });
  await prisma.salesOrder.deleteMany({
    where: { orderNumber: { startsWith: PREFIX } },
  });
  await prisma.product.deleteMany({
    where: { name: { startsWith: PREFIX } },
  });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
  await prisma.user.deleteMany({
    where: { email: { startsWith: PREFIX.toLowerCase() } },
  });
}

describe(
  "a kiállított számla készlethatása",
  { skip: gate.mode === "skip" },
  () => {
    const drafts = new BillingDocumentsService(
      new BillingDocumentsRepository(),
    );
    let calls = 0;
    const client: SzamlazzAgentClient = {
      generateInvoice: async () => {
        calls++;
        return {
          successful: true,
          // összeg nélkül a kiállítás a saját számítását veszi
          invoiceNumber: `${PREFIX}-2026-${calls}`,
        };
      },
    };
    const issuing = new BillingDocumentIssueService(
      new BillingDocumentsRepository(),
      new BillingDocumentIssueRepository(),
      {
        resolve: async () => ({
          agentKey: "it-key",
          source: "database",
          revision: "db:1",
        }),
      } as unknown as SzamlazzCredentialProvider,
      { put: async () => undefined } as unknown as DocumentStore,
      new BillingDocumentStockRepository(),
      { of: async () => null } as never,
      client,
      { BILLING_ISSUE_ENABLED: "true" },
    );
    let user: AuthenticatedUser;
    let customerId = "";
    const productIds: Record<string, string> = {};
    // A könyvelés a "fő raktárt" veszi (`ensureMainWarehouse`, a legelső
    // raktár), és üres adatbázisban LÉTREHOZZA. Ha itt maradna, a később futó
    // specek (a UNAS rendelés-szinkroné, ami ugyanezt hívja) már ezt kapnák
    // a saját raktáruk helyett: a CI-ben pontosan így bukott el két tesztjük.
    let warehousesBefore: string[] = [];
    const variantIds: Record<string, string> = {};
    /** Minden változat SKU szerint (a több változatú termék másodikáé is). */
    const variantBySku: Record<string, string> = {};

    const draft = (
      lines: ([string, string] | [string, string, string])[],
      sourceType: BillingDocumentDraftDto["sourceType"] = null,
      sourceId: string | null = sourceType ? `${PREFIX}-forras` : null,
    ) =>
      drafts.create(
        {
          documentType: "INVOICE",
          invoiceFormat: "PAPER",
          customerId,
          fulfillmentDate: "2026-09-30",
          dueDate: "2026-10-08",
          paymentMethod: "Átutalás",
          currency: "HUF",
          language: "hu",
          reference: null,
          note: null,
          sourceType,
          sourceId,
          lines: lines.map(([key, quantity, variantSku]) => ({
            productId: productIds[key]!,
            variantId: variantSku ? variantBySku[variantSku]! : null,
            description: key,
            quantity,
            unit: "db",
            unitNet: "1000",
            vatRatePercent: "27",
            discountPercent: null,
            comment: null,
          })),
        } as BillingDocumentDraftDto,
        user,
      );

    const onHand = async (key: string) =>
      (
        await prisma.stockItem.findMany({
          where: { variantId: variantIds[key] ?? variantBySku[key]! },
          select: { onHand: true },
        })
      ).map((item) => item.onHand.toString());

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      warehousesBefore = (
        await prisma.warehouse.findMany({ select: { id: true } })
      ).map((warehouse) => warehouse.id);
      user = {
        id: (
          await prisma.user.create({
            data: {
              email: `${PREFIX.toLowerCase()}-actor@example.invalid`,
              displayName: `${PREFIX} aktor`,
              role: "OWNER",
            },
            select: { id: true },
          })
        ).id,
      } as AuthenticatedUser;
      customerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}-C1`,
            type: "COMPANY",
            displayName: `${PREFIX} partner`,
            // cégnek adószám nélkül nincs számla (kártya aaf4f09d)
            taxNumber: "12345678-2-42",
            addresses: {
              create: {
                type: "BILLING",
                isDefault: true,
                postalCode: "1146",
                city: "Budapest",
                line1: "Állatkerti krt. 6-12.",
              },
            },
          },
          select: { id: true },
        })
      ).id;
      for (const [key, catalogAuthority, skus] of [
        ["unas", "UNAS", ["U1"]],
        ["local", "ACROPORA", ["L1"]],
        ["multi", "UNAS", ["M1", "M2"]],
      ] as const) {
        const product = await prisma.product.create({
          data: { name: `${PREFIX} ${key}`, catalogAuthority },
          select: { id: true },
        });
        productIds[key] = product.id;
        for (const sku of skus) {
          const variant = await prisma.productVariant.create({
            data: { productId: product.id, sku: `${PREFIX}-${sku}` },
            select: { id: true },
          });
          variantIds[key] ??= variant.id;
          variantBySku[sku] = variant.id;
        }
      }
    });

    after(async () => {
      await removeLeftovers();
      await prisma.warehouse.deleteMany({
        where: { id: { notIn: warehousesBefore } },
      });
      nincsMaradek([
        {
          nev: "a suite által létrehozott raktár bent maradt",
          darab: await prisma.warehouse.count({
            where: { id: { notIn: warehousesBefore } },
          }),
        },
        {
          nev: "a suite termékei bent maradtak",
          darab: await prisma.product.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite bizonylatai bent maradtak",
          darab: await prisma.invoice.count({
            where: { customer: { customerNumber: { startsWith: PREFIX } } },
          }),
        },
      ]);
    });

    it("books the invoice out once, UNAS product to the outbox, local one not, multi-variant line skipped with its reason", async () => {
      const created = await draft([
        ["unas", "2"],
        ["local", "1.5"],
        ["multi", "1"],
      ]);
      const issued = await issuing.issue(created.id, created.updatedAt, user);
      // A második kattintás a kiállított bizonylatot kapja, és nem von le újra.
      const again = await issuing.issue(created.id, created.updatedAt, user);

      assert.equal(
        await prisma.stockMovement.count({
          where: { referenceType: "Invoice", referenceId: created.id },
        }),
        1,
      );
      assert.deepEqual(await onHand("unas"), ["-2"]);
      assert.deepEqual(await onHand("local"), ["-1.5"]);
      const outbox = await prisma.unasStockSyncOutbox.findMany({
        where: {
          variantId: { in: [variantIds.unas!, variantIds.local!] },
        },
        select: { variantId: true, sourceProcess: true },
      });
      assert.deepEqual(outbox, [
        { variantId: variantIds.unas, sourceProcess: "BILLING_INVOICE" },
      ]);
      for (const detail of [issued, again])
        assert.deepEqual(
          detail.lines.map((line) => [line.description, line.stockOutcome]),
          [
            ["unas", "MOVED"],
            ["local", "MOVED"],
            ["multi", "VARIANT_NOT_CHOSEN"],
          ],
        );
    });

    // A SZÁMLASOR VÁLTOZATA (kártya 705768fc). MI PIROSÍT: ha a mentett
    // változat nem jutna el a készlet-könyvelésig (a vázlat vagy a
    // kiállítás olvasása elhagyná), és a sor továbbra is kimaradna.
    it("books the variant the line names out, through the same UNAS outbox", async () => {
      const created = await draft([["multi", "1", "M2"]]);
      const issued = await issuing.issue(created.id, created.updatedAt, user);
      assert.deepEqual(
        issued.lines.map((line) => [line.variantId, line.stockOutcome]),
        [[variantBySku.M2, "MOVED"]],
      );
      assert.deepEqual(await onHand("M2"), ["-1"]);
      assert.deepEqual(await onHand("multi"), []);
      assert.deepEqual(
        await prisma.unasStockSyncOutbox.findMany({
          where: { variantId: variantBySku.M2 },
          select: { sourceProcess: true },
        }),
        [{ sourceProcess: "BILLING_INVOICE" }],
      );
    });

    it("does not book out an invoice made from a webshop order again", async () => {
      const created = await draft([["unas", "1"]], "SALES_ORDER");
      const issued = await issuing.issue(created.id, created.updatedAt, user);
      assert.equal(
        await prisma.stockMovement.count({
          where: { referenceType: "Invoice", referenceId: created.id },
        }),
        0,
      );
      assert.equal(issued.lines[0]!.stockOutcome, "MOVED_BY_SOURCE");
      assert.deepEqual(await onHand("unas"), ["-2"]);
    });

    /*
      THE INVOICE OF A TILL SALE (card 159ffef1), ON A REAL DATABASE. WHAT TURNS IT RED: the sale's invoice takes the goods off the
      stock again; two drafts of the sale both go out (one after the other, or at once); a cancelled invoice, by the OS storno or on
      the Számlázz.hu site, still blocks a new one; a stored sale is read back with other lines or amounts.
    */
    it("a till sale's invoice moves no stock, and only one is live at a time", async () => {
      const sale = await prisma.salesOrder.create({
        data: {
          orderNumber: `${PREFIX}-POS-1`,
          channel: "POS",
          status: "COMPLETED",
          customerId,
          currency: "HUF",
          totalNet: "1000",
          totalTax: "270",
          totalGross: "1143",
          discountPercent: "10",
          paymentMethod: "CARD",
          lines: {
            create: {
              variantId: variantIds.local!,
              sku: `${PREFIX}-L1`,
              description: "local",
              quantity: "1",
              unit: "db",
              unitNet: "1000",
              taxRate: "27",
              lineGross: "1270",
            },
          },
        },
        select: { id: true },
      });
      const before = await onHand("local");
      const start = await drafts.posSale(sale.id);
      assert.deepEqual(
        start.lines.map((line) => [
          line.productId,
          line.variantId,
          Number(line.quantity),
          line.lineGross,
        ]),
        [[productIds.local, variantIds.local, 1, "1143"]],
      );
      assert.equal(start.refusal, null);

      const forSale = () =>
        draft([["local", "1", "L1"]], "POS_TRANSACTION", sale.id);
      const [first, second] = [await forSale(), await forSale()];
      assert.ok(
        [first.id, second.id].includes(
          (await drafts.posSale(sale.id)).draft!.id,
        ),
      );
      const outcomes = await Promise.allSettled(
        [first, second].map((one) =>
          issuing.issue(one.id, one.updatedAt, user),
        ),
      );
      const issued = outcomes.flatMap((one) =>
        one.status === "fulfilled" ? [one.value] : [],
      );
      // at once they may stop each other; never two
      assert.ok(issued.length <= 1, String(issued.length));
      if (issued.length === 0) {
        await prisma.invoice.updateMany({
          where: { id: first.id },
          data: { status: "DRAFT" },
        });
        const again = await drafts.detail(first.id);
        issued.push(await issuing.issue(again.id, again.updatedAt, user));
      }
      assert.equal(issued[0]!.lines[0]!.stockOutcome, "MOVED_BY_SOURCE");
      assert.equal(
        await prisma.stockMovement.count({
          where: {
            referenceType: "Invoice",
            referenceId: { in: [first.id, second.id] },
          },
        }),
        0,
      );
      assert.deepEqual(await onHand("local"), before);

      const number = issued[0]!.documentNumber!;
      assert.deepEqual((await drafts.posSale(sale.id)).invoice, {
        id: issued[0]!.id,
        number,
        holdsReturned: false,
      });
      await assert.rejects(forSale(), new RegExp(number));

      // cancelled on the Számlázz.hu site: the sale is free again
      await prisma.externalBillingDocument.create({
        data: {
          externalId: `${PREFIX}-twin`,
          documentNumber: number,
          cancelled: true,
          feedMessageId: `${PREFIX}-msg`,
          feedReceivedAt: new Date(),
          kindCode: "SZ",
          electronic: false,
          issueDate: new Date("2026-12-23T00:00:00Z"),
          currency: "HUF",
          customerName: `${PREFIX} partner`,
          netAmount: "0",
          vatAmount: "0",
          grossAmount: "0",
          lines: [],
        },
      });
      try {
        assert.equal((await drafts.posSale(sale.id)).refusal, null);
        assert.equal((await forSale()).sourceId, sale.id);
      } finally {
        await prisma.externalBillingDocument.deleteMany({
          where: { externalId: `${PREFIX}-twin` },
        });
      }
    });

    /*
      A SZTORNÓ VISSZAADJA AZ ELADÁST (számlázási brief, 1. pont). MI PIROSÍT:
      a sztornó nem ad vissza készletet, vagy egy második kattintásra kétszer
      ad vissza; a UNAS-termék visszavétele nem kerül a kimenőbe; egy második
      STORNO sor ugyanarra a számlára létrejöhet (a részleges egyedi index).
    */
    it("a storno gives the sale back once, through the UNAS outbox, and one storno per invoice", async () => {
      let stornoCalls = 0;
      const storno = new BillingDocumentStornoService(
        new BillingDocumentsRepository(),
        {
          resolve: async () => ({ agentKey: "it-key", revision: "db:1" }),
        } as unknown as SzamlazzCredentialProvider,
        { put: async () => undefined } as unknown as DocumentStore,
        new BillingDocumentStockRepository(),
        // no gift card sale among these invoices: the shop is not asked
        {} as unknown as WebshopGiftCardSaleService,
        {
          stornoInvoice: async () => {
            stornoCalls++;
            return {
              successful: true,
              invoiceNumber: `${PREFIX}-STORNO-${stornoCalls}`,
            };
          },
        },
        { BILLING_ISSUE_ENABLED: "true" },
      );
      const created = await draft([["unas", "1"]]);
      await issuing.issue(created.id, created.updatedAt, user);
      assert.deepEqual(await onHand("unas"), ["-3"]);

      const cancelled = await storno.storno(created.id, "teszt", user);
      const again = await storno.storno(created.id, undefined, user);
      assert.equal(stornoCalls, 1);
      assert.deepEqual(await onHand("unas"), ["-2"]);
      assert.deepEqual(
        [cancelled.cancellation?.state, again.cancellation?.stornoNumber],
        ["ISSUED", `${PREFIX}-STORNO-1`],
      );
      const stornoRow = await prisma.invoice.findFirstOrThrow({
        where: { referencedInvoiceId: created.id, documentType: "STORNO" },
        select: { id: true, grossAmount: true },
      });
      assert.equal(
        await prisma.stockMovement.count({
          where: { referenceType: "Invoice", referenceId: stornoRow.id },
        }),
        1,
      );
      assert.ok(Number(stornoRow.grossAmount) < 0);
      assert.ok(
        (
          await prisma.unasStockSyncOutbox.findMany({
            where: { variantId: variantIds.unas! },
            select: { sourceProcess: true },
          })
        ).some((row) => row.sourceProcess === "BILLING_STORNO"),
      );
      await assert.rejects(
        prisma.invoice.create({
          data: {
            direction: "OUTBOUND",
            documentType: "STORNO",
            source: "SZAMLAZZ",
            status: "ISSUING",
            referencedInvoiceId: created.id,
            partnerName: "második sztornó",
            customerId,
          },
        }),
        (error: unknown) =>
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002",
      );
    });

    /*
      ÁTVÉTEL ELŐTT ELADOTT, UTÁNA SZTORNÓZOTT TERMÉK (kártya 1010c2ee, T7a-próba). MI PIROSÍT: ha a sztornó a készletet
      nem adná vissza, vagy az időközben Acropora-gazdájú termékről számot küldene a régi boltba.
    */
    it("gives back a sale made before the takeover without sending anything to the old shop", async () => {
      const storno = new BillingDocumentStornoService(
        new BillingDocumentsRepository(),
        {
          resolve: async () => ({ agentKey: "it-key", revision: "db:1" }),
        } as unknown as SzamlazzCredentialProvider,
        { put: async () => undefined } as unknown as DocumentStore,
        new BillingDocumentStockRepository(),
        // no gift card sale among these invoices: the shop is not asked
        {} as unknown as WebshopGiftCardSaleService,
        {
          stornoInvoice: async () => ({
            successful: true,
            invoiceNumber: `${PREFIX}-STORNO-ATVETT`,
          }),
        },
        { BILLING_ISSUE_ENABLED: "true" },
      );
      const sent = () =>
        prisma.unasStockSyncOutbox.count({
          where: { variantId: variantIds.unas! },
        });
      const before = await onHand("unas");
      const created = await draft([["unas", "1"]]);
      await issuing.issue(created.id, created.updatedAt, user);
      const sentAfterSale = await sent();
      await prisma.product.update({
        where: { id: productIds.unas! },
        data: { catalogAuthority: "ACROPORA" },
      });
      try {
        await storno.storno(created.id, "teszt", user);
        assert.deepEqual(await onHand("unas"), before);
        assert.equal(await sent(), sentAfterSale);
      } finally {
        await prisma.product.update({
          where: { id: productIds.unas! },
          data: { catalogAuthority: "UNAS" },
        });
      }
    });
  },
);
