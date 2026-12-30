import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { MissingInvoicesRepository } from "./missing-invoices.repository.js";

const gate = integrationDatabaseGate(process.env);
const MIGRATION = new URL(
  "../../../../packages/database/prisma/migrations/20261230140000_arrival_day_is_not_the_issue_date/migration.sql",
  import.meta.url,
);

/*
  THE DAY A MAIL ARRIVED IS NOT THE INVOICE'S ISSUE DATE (card 448a20e7). RED WHEN: the candidate does not say that its date is only the arrival;
  a NAV row's own date is called an arrival; the migration leaves such a date on a reading that waits for a person, or touches an approved one, one read
  from the PDF, one whose date is not the arrival, or one that did come on its issue day by NAV, its recorded purchase or its own reading (barracuda 86420).
*/
describe(
  "the arrival day of a collected invoice",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = randomUUID();
    const id = (name: string) => `arrival-${name}-${suffix}`;
    const ARRIVED = new Date("2026-12-30T09:00:00Z");

    const collected = (name: string, number: string) =>
      prisma.incomingSupplierDocument.create({
        data: {
          id: id(name),
          gmailMessageId: id(name),
          fileName: `${name}.pdf`,
          sizeBytes: 9,
          sha256: id(name),
          content: new Uint8Array(Buffer.from("%PDF-1.4 ")),
          status: "FAILED",
          kind: "INVOICE",
          origin: "COLLECTED_MAIL",
          receivedAt: ARRIVED,
          textReading: {
            invoiceNumber: number,
            supplierTaxNumber: name === "nav" ? "99999996-2-42" : null,
          },
        },
      });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await collected("foreign", `F-${suffix}`);
      await collected("nav", `N-${suffix}`);
      await prisma.navIncomingInvoice.create({
        data: {
          navInvoiceNumber: `N-${suffix}`,
          supplierTaxNumber: "99999996-2-42",
          supplierName: "Kitalált Kft.",
          invoiceIssueDate: new Date("2026-12-23T00:00:00Z"),
          insDate: new Date("2026-12-23T08:00:00Z"),
          invoiceNetAmount: "1000",
          invoiceVatAmount: "270",
          status: "RECEIVED",
        },
      });
    });

    after(async () => {
      await prisma.incomingDocumentReading.deleteMany({
        where: { documentId: { endsWith: suffix } },
      });
      await prisma.incomingSupplierDocument.deleteMany({
        where: { id: { endsWith: suffix } },
      });
      await prisma.navIncomingInvoice.deleteMany({
        where: { navInvoiceNumber: { endsWith: suffix } },
      });
      await prisma.purchaseInvoice.deleteMany({
        where: { documentNumber: `P-${suffix}` },
      });
      await prisma.supplier.deleteMany({ where: { code: suffix } });
      await prisma.warehouse.deleteMany({ where: { code: suffix } });
    });

    it("a candidate says that its date is the arrival; one merged with its NAV row has the NAV's date and says nothing", async () => {
      const candidates = await new MissingInvoicesRepository().candidates(
        "2026-12-01",
        "2026-12-31",
      );
      const of = (name: string) =>
        candidates.find(
          (d) => d.id === id(name) || d.aliasIds?.includes(id(name)),
        );
      assert.deepEqual(
        [of("foreign")?.date, of("foreign")?.dateIsArrival],
        ["2026-12-30", true],
      );
      assert.deepEqual(
        [of("nav")?.date, of("nav")?.dateIsArrival],
        ["2026-12-23", undefined],
      );
    });

    it("the migration empties the arrival day of the readings that wait, and nothing else", async () => {
      const reading = async (
        name: string,
        issueDate: string,
        source: string,
        verified = false,
      ) => {
        if (
          !(await prisma.incomingSupplierDocument.count({
            where: { id: id(name) },
          }))
        )
          await collected(name, `${name}-${suffix}`);
        await prisma.incomingDocumentReading.create({
          data: {
            documentId: id(name),
            documentNumber: `${name}-${suffix}`,
            supplierName: "Kitalált d.o.o.",
            currency: "EUR",
            netAmount: "8",
            vatAmount: "0",
            grossAmount: "8",
            issueDate: new Date(`${issueDate}T00:00:00Z`),
            sources: { issueDate: source, grossAmount: "TEXT" },
            warnings: ["régi"],
            hasText: true,
            ...(verified ? { state: "VERIFIED", reviewedAt: ARRIVED } : {}),
          },
        });
      };
      await reading("waits", "2026-12-30", "PAIRING");
      await reading("approved", "2026-12-30", "PAIRING", true);
      await reading("read", "2026-12-30", "TEXT");
      await reading("dated", "2026-12-20", "PAIRING");
      // the same day, and known from elsewhere: NAV (the number written with a space), a recorded purchase, the document's own import
      await prisma.navIncomingInvoice.create({
        data: {
          navInvoiceNumber: ` sameday-${suffix}`,
          supplierTaxNumber: "99999996-2-42",
          supplierName: "Kitalált Kft.",
          invoiceIssueDate: new Date("2026-12-30T00:00:00Z"),
          insDate: ARRIVED,
          status: "RECEIVED",
        },
      });
      await reading("sameday", "2026-12-30", "PAIRING");
      await reading("import", "2026-12-30", "PAIRING");
      await prisma.incomingSupplierDocument.update({
        where: { id: id("import") },
        data: { importResult: { invoiceDate: "2026-12-30" } },
      });
      const supplier = await prisma.supplier.create({
        data: { code: suffix, name: "Kitalált beszállító" },
      });
      const warehouse = await prisma.warehouse.create({
        data: { code: suffix, name: "Kitalált raktár" },
      });
      const purchase = await prisma.purchaseInvoice.create({
        data: {
          documentNumber: `P-${suffix}`,
          supplierInvoiceNumber: `purchase-${suffix}`,
          source: "EU",
          supplierId: supplier.id,
          warehouseId: warehouse.id,
          invoiceDate: new Date("2026-12-30T00:00:00Z"),
        },
      });
      await reading("purchase", "2026-12-30", "PAIRING");
      await prisma.incomingSupplierDocument.update({
        where: { id: id("purchase") },
        data: { purchaseInvoiceId: purchase.id },
      });
      await prisma.$executeRawUnsafe(readFileSync(MIGRATION, "utf8"));
      const after = await prisma.incomingDocumentReading.findMany({
        where: { documentId: { endsWith: suffix } },
      });
      const facts = (name: string) => {
        const row = after.find((r) => r.documentId === id(name))!;
        return [
          row.issueDate?.toISOString().slice(0, 10) ?? null,
          (row.sources as Record<string, string>).issueDate ?? null,
          row.warnings,
        ];
      };
      assert.deepEqual(facts("waits"), [
        null,
        null,
        [
          "régi",
          "A számla kelte nem olvasható a PDF-ből (a levél 2026-12-30 napján érkezett, ez nem a kelt): írd be a számláról.",
        ],
      ]);
      assert.deepEqual(facts("approved"), ["2026-12-30", "PAIRING", ["régi"]]);
      assert.deepEqual(facts("read"), ["2026-12-30", "TEXT", ["régi"]]);
      assert.deepEqual(facts("dated"), ["2026-12-20", "PAIRING", ["régi"]]);
      for (const name of ["sameday", "import", "purchase"])
        assert.deepEqual(
          facts(name),
          ["2026-12-30", "PAIRING", ["régi"]],
          name,
        );
    });
  },
);

/*
  AN INVOICE RECORDED TWICE, ONE ROW MARKED "NEM KÖNYVELENDŐ" (card 448a20e7, Figma GQKL3PZT-0002). RED WHEN: the mark on the copy also takes the
  standing row's document from the candidates (its bank debit would come back as missing); the marked copy stays; two marked rows leave one behind.
*/
describe(
  "one of two rows of the same invoice is marked not bookable",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = randomUUID();
    const id = (name: string) => `twice-${name}-${suffix}`;
    const NUMBER = `TWICE-${suffix}`;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const name of ["copy", "good"]) {
        await prisma.incomingSupplierDocument.create({
          data: {
            id: id(name),
            gmailMessageId: id(name),
            fileName: `${name}.pdf`,
            sizeBytes: 9,
            sha256: id(name),
            content: new Uint8Array(Buffer.from("%PDF-1.4 ")),
            status: "FAILED",
            kind: "INVOICE",
            origin: "COLLECTED_MAIL",
            receivedAt: new Date("2026-10-01T09:00:00Z"),
            textReading: { invoiceNumber: NUMBER, sellerName: "Kitalált Inc." },
          },
        });
        await prisma.incomingBillingDocument.create({
          data: {
            source: "MAILBOX",
            externalId: id(name),
            feedMessageId: id(name),
            feedReceivedAt: new Date("2026-10-01T09:00:00Z"),
            kindCode: "SZ",
            documentNumber: NUMBER,
            electronic: false,
            issueDate: new Date("2026-09-30T00:00:00Z"),
            currency: "EUR",
            supplierName: "Kitalált Inc.",
            buyerName: "Acropora Kft.",
            netAmount: 52.52,
            vatAmount: 0,
            grossAmount: 52.52,
            lines: [],
            vatSummary: [],
            payments: [],
            paymentsKnown: false,
            paidAmount: 0,
            sourceDocumentId: id(name),
            notBookable: name === "copy",
          },
        });
      }
    });

    after(async () => {
      await prisma.incomingBillingDocument.deleteMany({
        where: { documentNumber: NUMBER },
      });
      await prisma.incomingSupplierDocument.deleteMany({
        where: { id: { endsWith: suffix } },
      });
    });

    const left = async () =>
      (
        await new MissingInvoicesRepository().candidates(
          "2026-09-01",
          "2026-10-31",
        )
      )
        .flatMap((d) => [d.id, ...(d.aliasIds ?? [])])
        .filter((d) => d.endsWith(suffix));

    it("the marked copy goes, the standing one stays; with both marked, none", async () => {
      assert.deepEqual(await left(), [id("good")]);
      await prisma.incomingBillingDocument.updateMany({
        where: { documentNumber: NUMBER },
        data: { notBookable: true },
      });
      assert.deepEqual(await left(), []);
    });
  },
);
