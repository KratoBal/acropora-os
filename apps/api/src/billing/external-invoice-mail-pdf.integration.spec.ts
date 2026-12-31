import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { UnasOrderSyncRepository } from "../orders/unas-order-sync/unas-order-sync.repository.js";
import {
  prismaOwnInvoicesByNumber,
  prismaUnasInvoicePdfStore,
  prismaUnasOwnCandidates,
} from "./external-invoice-mail-pdf.cli.js";

/*
  THE OS'S OWN INVOICE BEHIND A CMFX LETTER, ON THE REAL DATABASE (785dfea6, acrobot 58556, 58560). WHAT TURNS IT RED: the
  query not running on Postgres (a column or enum name); an own outbound invoice written differently (spaces, case) not
  found; an inbound invoice with the number taken for ours.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "a cmfx-levél mögötti saját számla valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now()}`;
    const outbound = `ACRW-IT${suffix}/00001`;
    const inbound = `ACRW-IT${suffix}/00002`;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await prisma.invoice.createMany({
        data: [
          {
            direction: "OUTBOUND",
            source: "UNAS",
            invoiceNumber: ` acrw-it${suffix}/ 00001`,
            partnerName: "Webshop vevő",
          },
          {
            direction: "INBOUND",
            source: "NAV",
            invoiceNumber: inbound,
            partnerName: "Beszállító",
          },
        ],
      });
    });

    after(async () => {
      await prisma.invoice.deleteMany({
        where: {
          partnerName: { in: ["Webshop vevő", "Beszállító"] },
          invoiceNumber: { contains: `IT${suffix}`, mode: "insensitive" },
        },
      });
    });

    it("finds our outbound invoice written differently, with its source, and not an inbound one", async () => {
      assert.deepEqual(
        (await prismaOwnInvoicesByNumber([outbound, inbound])).map((row) => [
          row.invoiceNumber,
          row.source,
        ]),
        [[` acrw-it${suffix}/ 00001`, "UNAS"]],
      );
      assert.deepEqual(await prismaOwnInvoicesByNumber([]), []);
    });
  },
);

/*
  THE UNAS MIRROR ROWS WITHOUT A TWIN, ON THE REAL DATABASE (t-20261202-unas-szamla-pdf). WHAT TURNS IT RED: the raw query not
  running on Postgres; a row with a twin written differently (spaces, case) taken; a row with a PDF, of another month, or of
  another source taken; the order-less date (the row's creation) not used; the order's gross not carried; the store writing
  over a PDF that is already there.
*/
describe(
  "az iker nélküli UNAS-tükörsor valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now()}`;
    const number = (n: string) => `ACRW-UT${suffix}/${n}`;
    const ids: Record<string, string> = {};

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const order = async (
        key: string,
        orderedAt: string | null,
        totalGross = "29210",
        currency = "HUF",
      ) =>
        (
          await prisma.salesOrder.create({
            data: {
              orderNumber: `UT${suffix}-${key}`,
              channel: "UNAS",
              totalGross: new Prisma.Decimal(totalGross),
              currency,
              orderedAt: orderedAt ? new Date(orderedAt) : null,
            },
          })
        ).id;
      const august = await order("aug", "2026-08-14T09:00:00Z");
      const september = await order("sep", "2026-09-02T09:00:00Z");
      const undated = await order("none", null);
      const invoice = async (
        key: string,
        data: Partial<Prisma.InvoiceUncheckedCreateInput>,
      ) => {
        ids[key] = (
          await prisma.invoice.create({
            data: {
              direction: "OUTBOUND",
              source: "UNAS",
              invoiceNumber: number(key),
              partnerName: "Webshop vevő UT",
              salesOrderId: august,
              ...data,
            },
          })
        ).id;
      };
      await invoice("00001", {});
      await invoice("00002", {});
      await invoice("00003", {
        pdfStorageKey: "invoice/x/billing-document.pdf",
      });
      await invoice("00004", { salesOrderId: september });
      await invoice("00005", { source: "MANUAL" });
      await invoice("00006", {
        salesOrderId: undated,
        createdAt: new Date("2026-08-20T09:00:00Z"),
      });
      // the forint invoice rounds to whole forints, the order total does not (ACRW-2026/00443: 87 625,30 vs 87 625)
      await invoice("00007", {
        salesOrderId: await order(
          "huf-fraction",
          "2026-08-16T09:00:00Z",
          "87625.30",
        ),
      });
      await invoice("00008", {
        salesOrderId: await order("huf-half", "2026-08-17T09:00:00Z", "100.50"),
      });
      await invoice("00009", {
        salesOrderId: await order(
          "eur",
          "2026-08-18T09:00:00Z",
          "12.34",
          "EUR",
        ),
      });
      // the twin of 00002, written as the feed writes it: lower case, a space
      await prisma.externalBillingDocument.create({
        data: {
          externalId: `UT${suffix}`,
          feedMessageId: `UT${suffix}-msg`,
          feedReceivedAt: new Date("2026-08-15T10:00:00Z"),
          kindCode: "SZ",
          documentNumber: ` acrw-ut${suffix}/ 00002`,
          electronic: true,
          issueDate: new Date("2026-08-15T00:00:00Z"),
          currency: "HUF",
          customerName: "Webshop vevő UT",
          netAmount: new Prisma.Decimal("23000"),
          vatAmount: new Prisma.Decimal("6210"),
          grossAmount: new Prisma.Decimal("29210"),
          lines: [],
        },
      });
    });

    after(async () => {
      await prisma.externalBillingDocument.deleteMany({
        where: { externalId: `UT${suffix}` },
      });
      await prisma.invoice.deleteMany({
        where: { partnerName: "Webshop vevő UT" },
      });
      await prisma.salesOrder.deleteMany({
        where: { orderNumber: { startsWith: `UT${suffix}-` } },
      });
    });

    it("takes the twin-less, PDF-less UNAS rows of the order's month, the order-less one by its creation, with the order's gross", async () => {
      const rows = (await prismaUnasOwnCandidates("2026-08")).filter((row) =>
        row.documentNumber.includes(`UT${suffix}`),
      );
      assert.deepEqual(
        rows.map((row) => [row.documentNumber, Number(row.grossAmount)]),
        [
          [number("00001"), 29210],
          [number("00007"), 87625],
          [number("00008"), 101],
          [number("00009"), 12.34],
          [number("00006"), 29210],
        ],
      );
      assert.deepEqual(
        (await prismaUnasOwnCandidates("2026-09"))
          .filter((row) => row.documentNumber.includes(`UT${suffix}`))
          .map((row) => row.documentNumber),
        [number("00004")],
      );
    });

    it("the store writes the key once, and never over a PDF already there", async () => {
      assert.equal(
        await prismaUnasInvoicePdfStore.setPdf(
          ids["00001"]!,
          "invoice/a/billing-document.pdf",
        ),
        true,
      );
      assert.equal(
        await prismaUnasInvoicePdfStore.setPdf(
          ids["00001"]!,
          "invoice/b/billing-document.pdf",
          null,
          "késői megjegyzés",
        ),
        false,
      );
      assert.equal(
        await prismaUnasInvoicePdfStore.setPdf(
          ids["00005"]!,
          "invoice/c/billing-document.pdf",
        ),
        false,
      );
      assert.deepEqual(
        await prisma.invoice.findMany({
          where: { id: { in: [ids["00001"]!, ids["00005"]!] } },
          select: { invoiceNumber: true, pdfStorageKey: true, note: true },
          orderBy: { invoiceNumber: "asc" },
        }),
        [
          {
            invoiceNumber: number("00001"),
            pdfStorageKey: "invoice/a/billing-document.pdf",
            note: null,
          },
          { invoiceNumber: number("00005"), pdfStorageKey: null, note: null },
        ],
      );
    });

    // 33d62d78: RED WHEN the sentence of a PDF accepted by name is not written with the key, or the order's detail does not read it
    it("the note of a PDF accepted by name is written with it, and the order's detail reads it at that invoice only", async () => {
      const note = "A számla 87 000 Ft, a rendelés 87 625 Ft.";
      assert.equal(
        await prismaUnasInvoicePdfStore.setPdf(
          ids["00007"]!,
          "invoice/d/billing-document.pdf",
          null,
          note,
        ),
        true,
      );
      const repository = new UnasOrderSyncRepository();
      const notes = async (key: string) => {
        const row = await prisma.invoice.findUniqueOrThrow({
          where: { id: ids[key]! },
          select: { salesOrderId: true },
        });
        const detail = await repository.findById(row.salesOrderId!);
        assert.equal(detail?.invoices.length, 1);
        return detail.invoices.map((invoice) => invoice.note);
      };
      assert.deepEqual(await notes("00007"), [note]);
      assert.deepEqual(await notes("00008"), [undefined]);
    });
  },
);
