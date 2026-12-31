import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { prisma } from "@acropora/database";
import { BadRequestException, ConflictException } from "@nestjs/common";
import ExcelJS from "exceljs";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { glsXlsx } from "../../testing/gls-xlsx.fixture.js";
import { GlsSettlementRepository } from "./gls-settlement.repository.js";
import { GlsMonthlyReportXlsx } from "./gls-monthly-report.xlsx.js";
import { GlsSettlementService } from "./gls-settlement.service.js";

// What only a database can prove: a report that arrives twice (even with
// other bytes) is stored once, a person's decision survives a re-resolution,
// and an approval against a stale line is refused.
//
// Writes and deletes rows, so it runs only against a database named for
// testing; see integrationDatabaseGate.
const gate = integrationDatabaseGate(process.env);

// Every row this suite creates carries one of these, so an aborted run does
// not poison the next one.
const PARCEL_PREFIX = "9913";
const INVOICE_PREFIX = "GLSIT";
const TEST_EMAIL_DOMAIN = "gls-integration.invalid";

describe("GLS settlement integration", { skip: gate.mode === "skip" }, () => {
  const suffix = String(Date.now()).slice(-6);
  const service = new GlsSettlementService(
    new GlsSettlementRepository(),
    new GlsMonthlyReportXlsx(),
  );
  const invoiceNumber = `${INVOICE_PREFIX}-2026/${suffix.slice(-5)}`;
  const parcel = (n: number) => `${PARCEL_PREFIX}${suffix}${n}`;
  let userId: string;

  function codReport(title: string) {
    return glsXlsx({
      WeeklyThu: [
        [title],
        ["Utalás dátuma: 2026. 09. 03."],
        [
          "Jelentés szám",
          "Csomagszám",
          "Utánvét hivatkozás",
          "Kiszállítási dátum",
          "Utánvét összeg",
          "",
        ],
        ["1", parcel(1), invoiceNumber, "2026-08-28", 1000, "HUF"],
        ["1", parcel(2), "2026/00002", "2026-08-28", 500, "HUF"],
        [null, null, null, null, 1500, "HUF"],
      ],
    });
  }

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    userId = (
      await prisma.user.create({
        data: {
          email: `gls-${suffix}@${TEST_EMAIL_DOMAIN}`,
          displayName: "GLS Integration",
          role: "OWNER",
          isActive: true,
        },
      })
    ).id;
    await prisma.invoice.create({
      data: {
        direction: "OUTBOUND",
        source: "MANUAL",
        invoiceNumber,
        partnerName: "Kitalalt Vevo",
      },
    });
    // the hyphen series, in the shape of the 2026-12-01 line "CRPR-2026-28, 29": two invoices (200 + 300 Ft) pay one 500 Ft parcel
    for (const [number, gross] of [
      [`${INVOICE_PREFIX}-2026-1`, 200],
      [`${INVOICE_PREFIX}-2026-2`, 300],
      [`${INVOICE_PREFIX}-2026-3`, 700],
    ] as const)
      await prisma.invoice.create({
        data: {
          direction: "OUTBOUND",
          source: "MANUAL",
          invoiceNumber: number,
          partnerName: "Kitalalt Vevo",
          grossAmount: gross,
          currency: "HUF",
        },
      });
    // its sum is the line's too, but Számlázz.hu has it as cancelled (b1f3377f)
    await prisma.invoice.create({
      data: {
        direction: "OUTBOUND",
        source: "MANUAL",
        invoiceNumber: `${INVOICE_PREFIX}-2026-6`,
        partnerName: "Kitalalt Vevo",
        grossAmount: 500,
        currency: "HUF",
      },
    });
    await prisma.externalBillingDocument.create({
      data: {
        externalId: `${INVOICE_PREFIX}-6`,
        feedMessageId: `${INVOICE_PREFIX}-6`,
        feedReceivedAt: new Date("2026-08-15T10:00:00Z"),
        kindCode: "SZ",
        cancelled: true,
        documentNumber: `${INVOICE_PREFIX}-2026-6`,
        electronic: true,
        issueDate: new Date("2026-08-15T00:00:00Z"),
        currency: "HUF",
        customerName: "Kitalalt Vevo",
        netAmount: 394,
        vatAmount: 106,
        grossAmount: 500,
        lines: [],
      },
    });
    // a sztornózott számla (az összege a soré, 500 Ft) és a sztornó bizonylata: egyik sem jelölhető kifizetettnek (barracuda, 2026-12-01)
    const cancelled = await prisma.invoice.create({
      data: {
        direction: "OUTBOUND",
        source: "MANUAL",
        invoiceNumber: `${INVOICE_PREFIX}-2026-4`,
        partnerName: "Kitalalt Vevo",
        grossAmount: 500,
        currency: "HUF",
      },
      select: { id: true },
    });
    await prisma.invoice.create({
      data: {
        direction: "OUTBOUND",
        source: "MANUAL",
        invoiceNumber: `${INVOICE_PREFIX}-2026-5`,
        partnerName: "Kitalalt Vevo",
        documentType: "STORNO",
        referencedInvoiceId: cancelled.id,
        grossAmount: -500,
        currency: "HUF",
      },
    });
  });

  after(async () => {
    if (gate.mode !== "run") return;
    await removeLeftovers();
    nincsMaradek([
      {
        nev: "GlsCodReportLine by parcel prefix",
        darab: await prisma.glsCodReportLine.count({
          where: { parcelNumber: { startsWith: PARCEL_PREFIX } },
        }),
      },
      {
        nev: "Invoice by number prefix",
        darab: await prisma.invoice.count({
          where: { invoiceNumber: { startsWith: `${INVOICE_PREFIX}-` } },
        }),
      },
      {
        nev: "GlsCompensationLetter by file name prefix",
        darab: await prisma.glsCompensationLetter.count({
          where: { fileName: { startsWith: `${INVOICE_PREFIX}-` } },
        }),
      },
      {
        nev: "User by test domain",
        darab: await prisma.user.count({
          where: { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } },
        }),
      },
    ]);
  });

  async function removeLeftovers() {
    const reports = await prisma.glsCodReportLine.findMany({
      where: { parcelNumber: { startsWith: PARCEL_PREFIX } },
      select: { reportId: true },
    });
    await prisma.glsCodReport.deleteMany({
      where: { id: { in: [...new Set(reports.map((r) => r.reportId))] } },
    });
    await prisma.externalBillingDocument.deleteMany({
      where: { externalId: { startsWith: `${INVOICE_PREFIX}-` } },
    });
    await prisma.invoice.deleteMany({
      where: { invoiceNumber: { startsWith: `${INVOICE_PREFIX}-` } },
    });
    const orders = await prisma.salesOrder.findMany({
      where: { orderNumber: { startsWith: `${INVOICE_PREFIX}-ORDER-` } },
      select: { id: true },
    });
    await prisma.externalReference.deleteMany({
      where: { entityId: { in: orders.map((order) => order.id) } },
    });
    await prisma.salesOrder.deleteMany({
      where: { id: { in: orders.map((order) => order.id) } },
    });
    await prisma.glsCompensationLetter.deleteMany({
      where: { fileName: { startsWith: `${INVOICE_PREFIX}-` } },
    });
    await prisma.user.deleteMany({
      where: { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } },
    });
  }

  let reportId: string;

  it("stores a report, resolves the invoice number, sends the bare one to review", async () => {
    const result = await service.upload(
      codReport("GLS General Logistics Systems Hungary Kft."),
      "report.xlsx",
      userId,
    );
    assert.equal(result.kind, "COD_REPORT");
    assert.equal(result.duplicate, false);
    assert.equal(result.newlyResolvedLineCount, 1);
    reportId = result.id;
    const detail = await service.reportDetail(reportId);
    assert.equal(detail.status, "NEEDS_REVIEW");
    assert.deepEqual(
      detail.lines.map((line) => [
        line.status,
        line.invoiceNumbers,
        line.errorCode,
        line.suggestedInvoiceNumber,
      ]),
      [
        ["RESOLVED", [invoiceNumber], undefined, undefined],
        ["NEEDS_REVIEW", [], "PREFIX_MISSING", "ACRW-2026/00002"],
      ],
    );
  });

  it("stores a report that arrives again with other bytes only once", async () => {
    const again = await service.upload(
      codReport("GLS General Logistics Systems Hungary Kft. (ujrakuldve)"),
      "report-again.xlsx",
      userId,
    );
    assert.deepEqual([again.id, again.duplicate], [reportId, true]);
    assert.equal(
      await prisma.glsCodReport.count({ where: { id: reportId } }),
      1,
    );
  });

  it("refuses a manual approval whose invoices do not add up to the line or do not exist, and leaves the line open", async () => {
    const open = (await service.reportDetail(reportId)).lines[1]!;
    for (const [number, message] of [
      [`${INVOICE_PREFIX}-2026-1`, /200 Ft.*500 Ft/],
      [`${INVOICE_PREFIX}-2026-3`, /700 Ft.*500 Ft/],
      [
        `${INVOICE_PREFIX}-2026-1, 9`,
        /Nincs ilyen kimenő számla: GLSIT-2026-9/,
      ],
      // a sztornózott számla összege a soré, mégsem jelölhető; a sztornó bizonylata sem
      [`${INVOICE_PREFIX}-2026-4`, /GLSIT-2026-4 számla sztornózott/],
      [`${INVOICE_PREFIX}-2026-5`, /GLSIT-2026-5 számla sztornózott/],
      // cancelled at Számlázz.hu, with no storno of ours beside it (b1f3377f)
      [`${INVOICE_PREFIX}-2026-6`, /GLSIT-2026-6 számla sztornózott/],
    ] as const)
      await assert.rejects(
        service.approveLine(
          reportId,
          open.id,
          { invoiceNumber: number, expectedUpdatedAt: open.updatedAt },
          userId,
        ),
        (error: unknown) =>
          error instanceof BadRequestException && message.test(error.message),
      );
    const after = (await service.reportDetail(reportId)).lines[1]!;
    assert.equal(after.status, "NEEDS_REVIEW");
    assert.deepEqual(after.invoiceNumbers, []);
  });

  it("refuses an approval against a stale line, then keeps the person's decision (two invoices, the shorthand)", async () => {
    const open = (await service.reportDetail(reportId)).lines[1]!;
    const numbers = `${INVOICE_PREFIX}-2026-1, 2`;
    await assert.rejects(
      service.approveLine(
        reportId,
        open.id,
        {
          invoiceNumber: numbers,
          expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
        },
        userId,
      ),
      ConflictException,
    );
    const approved = await service.approveLine(
      reportId,
      open.id,
      { invoiceNumber: numbers, expectedUpdatedAt: open.updatedAt },
      userId,
    );
    assert.equal(approved.status, "COMPLETED");
    assert.equal(approved.lines[1]!.resolutionSource, "MANUAL");
    assert.deepEqual(approved.lines[1]!.invoiceNumbers, [
      `${INVOICE_PREFIX}-2026-1`,
      `${INVOICE_PREFIX}-2026-2`,
    ]);

    const reprocessed = await service.reprocess(reportId);
    assert.deepEqual(reprocessed.lines[1]!.invoiceNumbers, [
      `${INVOICE_PREFIX}-2026-1`,
      `${INVOICE_PREFIX}-2026-2`,
    ]);
    assert.equal(reprocessed.lines[1]!.resolutionSource, "MANUAL");
    assert.equal(
      reprocessed.lines[1]!.manualApprovedByDisplayName,
      "GLS Integration",
    );
  });

  it("the automatic resolution knows only live invoices: not a stornoed one, not the storno document", async () => {
    const known = await new GlsSettlementRepository().existingInvoiceNumbers([
      `${INVOICE_PREFIX}-2026-1`,
      `${INVOICE_PREFIX}-2026-4`,
      `${INVOICE_PREFIX}-2026-5`,
      `${INVOICE_PREFIX}-2026-404`,
    ]);
    assert.deepEqual([...known], [`${INVOICE_PREFIX}-2026-1`]);
  });

  it("an order key gives only the order's live invoices: invoice, storno and new invoice give the new one", async () => {
    const order = async (name: string) => {
      const created = await prisma.salesOrder.create({
        data: {
          orderNumber: `${INVOICE_PREFIX}-ORDER-${name}`,
          channel: "UNAS",
          totalGross: 500,
        },
      });
      await prisma.externalReference.create({
        data: {
          system: "UNAS",
          entityType: "SalesOrder",
          entityId: created.id,
          externalId: `${INVOICE_PREFIX}-ORDER-${name}`,
          externalKey: `${INVOICE_PREFIX}-KEY-${name}`,
        },
      });
      return created.id;
    };
    const document = async (
      salesOrderId: string,
      number: string,
      over: { documentType?: "STORNO" | "PROFORMA"; of?: string } = {},
    ) =>
      (
        await prisma.invoice.create({
          data: {
            direction: "OUTBOUND",
            source: "MANUAL",
            invoiceNumber: `${INVOICE_PREFIX}-${number}`,
            partnerName: "Kitalalt Vevo",
            salesOrderId,
            documentType: over.documentType ?? "INVOICE",
            referencedInvoiceId: over.of,
          },
        })
      ).id;
    const reissued = await order("A");
    await document(reissued, "PF-1", { documentType: "PROFORMA" });
    const first = await document(reissued, "A-1");
    await document(reissued, "A-2", { documentType: "STORNO", of: first });
    await document(reissued, "A-3");
    const stornoed = await order("B");
    const only = await document(stornoed, "B-1");
    await document(stornoed, "B-2", { documentType: "STORNO", of: only });

    const found = await new GlsSettlementRepository().orderInvoiceNumbers([
      `${INVOICE_PREFIX}-KEY-A`,
      `${INVOICE_PREFIX}-KEY-B`,
    ]);
    assert.deepEqual(found.get(`${INVOICE_PREFIX}-KEY-A`), [
      `${INVOICE_PREFIX}-A-3`,
    ]);
    // the order is found, with nothing to settle: the line goes to a person
    assert.deepEqual(found.get(`${INVOICE_PREFIX}-KEY-B`), []);
  });

  it("puts the month's transfer and its invoice into the accountant's file, and not the next month's", async () => {
    const september = await service.monthlyReport(2026, 9);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(september.buffer as unknown as ExcelJS.Buffer);
    const column: unknown[] = [];
    workbook
      .getWorksheet("GLS")!
      .eachRow((row) => column.push(row.getCell(2).value));
    assert.ok(column.includes(invoiceNumber));

    const october = await service.monthlyReport(2026, 10);
    const empty = new ExcelJS.Workbook();
    await empty.xlsx.load(october.buffer as unknown as ExcelJS.Buffer);
    const none: unknown[] = [];
    empty
      .getWorksheet("GLS")!
      .eachRow((row) => none.push(row.getCell(2).value));
    assert.ok(!none.includes(invoiceNumber));
  });

  it("stores a compensation letter once, and sets it off in its day's block", async () => {
    const repository = new GlsSettlementRepository();
    const source = {
      fileName: `${INVOICE_PREFIX}-${suffix}.pdf`,
      sha256: `${INVOICE_PREFIX}-${suffix}`,
      content: Buffer.from("%PDF"),
      uploadedByUserId: userId,
    };
    const letter = {
      // the day of the stored COD report above, whose total is 1 500
      date: "2026-09-03",
      clientNumber: "3480031291",
      cod: 1500,
      compensated: 500,
      transferred: 1000,
      references: [`HU${suffix}00`],
      debt: 700,
      remaining: 200,
    };
    const first = await repository.createCompensationLetter(source, letter);
    const again = await repository.createCompensationLetter(source, letter);
    assert.deepEqual(
      [first.duplicate, again.duplicate, again.id],
      [false, true, first.id],
    );

    const september = await service.monthlyReport(2026, 9);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(september.buffer as unknown as ExcelJS.Buffer);
    const gls = workbook.getWorksheet("GLS")!;
    let collectedRow = 0;
    gls.eachRow((row, number) => {
      if (row.getCell(4).value === "Beszedett" && row.getCell(5).value === 1500)
        collectedRow = number;
    });
    assert.ok(collectedRow > 0, "the day's block is in the file");
    const cell = (row: number, column: number) => {
      const value = gls.getCell(row, column).value as
        { result?: unknown } | unknown;
      return value && typeof value === "object" && "result" in value
        ? value.result
        : value;
    };
    assert.deepEqual(
      [
        cell(collectedRow + 1, 4),
        cell(collectedRow + 1, 5),
        cell(collectedRow + 2, 4),
        cell(collectedRow + 2, 5),
      ],
      ["Kompenzáció", 500, "Utalt", 1000],
    );
    assert.match(String(cell(collectedRow + 2, 6)), /^Egyezik az értesítővel/);
  });
});
