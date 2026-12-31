import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { NotFoundException } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { storageKeyFor } from "../../service-assets/document-store/document-storage-key.js";
import type { DocumentKey } from "../../service-assets/document-store/document-store.js";
import { InMemoryDocumentStore } from "../../service-assets/document-store/in-memory-document-store.js";
import { UnasOrderInvoicePdfService } from "./unas-order-invoice-pdf.js";

/*
  THE STORED INVOICE PDF OF AN OLD WEBSHOP ORDER, ON THE REAL DATABASE (16e1caf1). WHAT TURNS IT RED: a PDF on the mirror row, or on
  the external row of the same (differently written) number, not offered; an invoice without a PDF offered; the mirror row's own PDF
  not winning; a cancelled invoice shown like a valid one, or a valid one as cancelled; another order's invoice opened through this order; a row whose file is gone answered with anything but 404.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "a régi webshoprendelés tárolt számla-PDF-je",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now()}`;
    const store = new InMemoryDocumentStore();
    const service = new UnasOrderInvoicePdfService(store);
    const id: Record<string, string> = {};
    const externals: string[] = [];

    const order = async (name: string) =>
      (
        await prisma.salesOrder.create({
          data: { orderNumber: `UIP-${suffix}-${name}`, channel: "UNAS" },
        })
      ).id;
    const mirror = async (salesOrderId: string, number: string) =>
      (
        await prisma.invoice.create({
          data: {
            direction: "OUTBOUND",
            source: "UNAS",
            invoiceNumber: `UIP-${suffix}/${number}`,
            partnerName: "UIP",
            externalUrl: "https://www.cmfx.hu/FxPrint/?x",
            salesOrderId,
          },
        })
      ).id;
    const file = async (key: DocumentKey, text: string) => {
      await store.put(key, Buffer.from(text));
      return storageKeyFor(key);
    };
    const own = async (invoiceId: string, text: string) =>
      prisma.invoice.update({
        where: { id: invoiceId },
        data: {
          pdfStorageKey: await file(
            {
              owner: "invoice",
              ownerId: invoiceId,
              documentId: "billing-document.pdf",
            },
            text,
          ),
        },
      });
    const external = async (
      number: string,
      text: string | null,
      cancelled = false,
    ) => {
      const row = await prisma.externalBillingDocument.create({
        data: {
          externalId: `UIP${suffix}-${externals.length}`,
          feedMessageId: `UIP${suffix}-${externals.length}`,
          feedReceivedAt: new Date("2026-08-15T10:00:00Z"),
          kindCode: "SZ",
          cancelled,
          documentNumber: number,
          electronic: true,
          issueDate: new Date("2026-08-15T00:00:00Z"),
          currency: "HUF",
          customerName: "UIP",
          netAmount: new Prisma.Decimal("100"),
          vatAmount: new Prisma.Decimal("27"),
          grossAmount: new Prisma.Decimal("127"),
          lines: [],
        },
      });
      externals.push(row.id);
      if (text !== null)
        await prisma.externalBillingDocument.update({
          where: { id: row.id },
          data: {
            pdfStorageKey: await file(
              {
                owner: "external-invoice",
                ownerId: row.id,
                documentId: "invoice.pdf",
              },
              text,
            ),
          },
        });
    };
    const text = async (orderId: string, invoiceId: string) => {
      const { bytes, fileName } = await service.read(orderId, invoiceId);
      return [Buffer.from(bytes).toString(), fileName];
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      id.order = await order("a");
      id.other = await order("b");
      for (const name of ["own", "twin", "both", "none", "twinless", "gone"])
        id[name] = await mirror(id.order, name.toUpperCase());
      id.foreign = await mirror(id.other, "FOREIGN");
      await own(id.own!, "own");
      await own(id.both!, "both-own");
      await own(id.foreign!, "foreign");
      // the feed writes the number its own way
      await external(` uip-${suffix}/ twin`, "twin");
      await external(`UIP-${suffix}/BOTH`, "both-external", true);
      await external(`uip-${suffix}/ TWINLESS`, null, true);
      await prisma.invoice.update({
        where: { id: id.gone },
        data: {
          pdfStorageKey: storageKeyFor({
            owner: "invoice",
            ownerId: id.gone!,
            documentId: "billing-document.pdf",
          }),
        },
      });
    });

    after(async () => {
      await prisma.invoice.deleteMany({
        where: { invoiceNumber: { startsWith: `UIP-${suffix}/` } },
      });
      await prisma.externalBillingDocument.deleteMany({
        where: { id: { in: externals } },
      });
      await prisma.salesOrder.deleteMany({
        where: { orderNumber: { startsWith: `UIP-${suffix}-` } },
      });
    });

    it("marks exactly the invoices whose PDF we keep and the cancelled ones, and changes nothing else", async () => {
      const invoices = ["own", "twin", "both", "none", "twinless"].map(
        (name) => ({
          id: id[name]!,
          invoiceNumber: name,
          externalUrl: "https://x",
          syncStatus: "RECEIVED" as const,
          createdAt: "2026-07-21T09:00:00.000Z",
        }),
      );
      const marked = await service.mark({ id: id.order!, invoices });
      assert.deepEqual(marked, {
        id: id.order,
        invoices: invoices.map((invoice, i) => ({
          ...invoice,
          ...(i < 3 ? { pdfAvailable: true } : {}),
          // both: with a PDF; twinless: without one
          ...(i === 2 || i === 4 ? { cancelled: true } : {}),
        })),
      });
    });

    it("reads the mirror row's own PDF first, then the external row's", async () => {
      assert.deepEqual(await text(id.order!, id.own!), [
        "own",
        `UIP-${suffix}/OWN.pdf`,
      ]);
      assert.equal((await text(id.order!, id.twin!))[0], "twin");
      assert.equal((await text(id.order!, id.both!))[0], "both-own");
    });

    it("404 without a PDF, for another order's invoice, and when the file is gone", async () => {
      for (const name of ["none", "twinless", "foreign", "gone"])
        await assert.rejects(
          service.read(id.order!, id[name]!),
          NotFoundException,
          name,
        );
      // the control: the same invoice opens through its own order
      assert.equal((await text(id.other!, id.foreign!))[0], "foreign");
    });
  },
);
